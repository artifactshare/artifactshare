//! The folder of one recording. Its files alone say how far the recording got, so that the app can
//! close, crash or start again without asking the recorder.
//!
//! | file | meaning |
//! | --- | --- |
//! | `recording.lock` | locked by the recorder for as long as it runs |
//! | `mic.wav`, `system.wav` | the audio, readable while it grows |
//! | `stop` | someone asked the recorder to stop |
//! | `record.json` | the recording is complete, and what happened during it |
//! | `transcript.lock` | locked by the transcriber for as long as it runs |
//! | `transcribing/` | its unfinished work, with which the next one goes on |
//! | `transcript.json` | the transcript is complete |
//! | `language.json` | the language that the user gave for the meeting, if any |
//! | `previous.json` | the transcript to go back to until the new one is made and its English is read |

use std::fs::{File, OpenOptions, TryLockError};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, Result, ensure};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::language::Spoken;
use crate::track::{self, Track, TrackStats};
use crate::transcript::Transcript;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    Mic,
    System,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Recording {
    /// The recorder died. The audio up to that moment was kept.
    #[serde(default)]
    pub interrupted: bool,
    pub mic: SourceReport,
    pub system: SourceReport,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct SourceReport {
    /// Every device used, in order. More than one means the default device changed.
    pub devices: Vec<String>,
    pub errors: Vec<String>,
    #[serde(flatten)]
    pub track: TrackStats,
}

#[derive(Serialize, Debug)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Status {
    /// Nothing has been recorded here.
    Empty,
    /// Levels are root mean square, 0 to 1.
    Recording {
        seconds: f64,
        mic_level: f32,
        system_level: f32,
    },
    /// The recorder died. [`RecordingFolder::recover`] completes the recording.
    Interrupted,
    /// The recording is complete, and nobody is transcribing it.
    Recorded,
    /// `progress` is the finished share, 0 to 1.
    Transcribing {
        progress: f64,
    },
    Transcribed,
}

pub struct RecordingFolder {
    path: PathBuf,
}

/// Held by the one process that may write the recording.
#[must_use]
pub struct Session<'a> {
    folder: &'a RecordingFolder,
    _lock: File,
}

impl RecordingFolder {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    pub fn audio(&self, source: Source) -> PathBuf {
        self.path.join(match source {
            Source::Mic => "mic.wav",
            Source::System => "system.wav",
        })
    }

    pub fn status(&self) -> Result<Status> {
        if is_locked(&self.lock_path()) && !self.record_path().exists() {
            // The files appear just after the lock.
            let read = |source| track::length_and_level(&self.audio(source)).unwrap_or_default();
            let ((mic_seconds, mic_level), (system_seconds, system_level)) =
                (read(Source::Mic), read(Source::System));
            return Ok(Status::Recording {
                seconds: mic_seconds.max(system_seconds),
                mic_level,
                system_level,
            });
        }
        if is_locked(&self.transcript_lock_path()) && !self.transcript_path().exists() {
            let progress = std::fs::read_to_string(self.progress_path()).ok();
            let progress = progress.and_then(|text| text.parse().ok()).unwrap_or(0.0);
            return Ok(Status::Transcribing { progress });
        }
        // Each program writes its file before it lets go of its lock, so an unlocked folder without
        // the file means that the program died.
        Ok(if self.transcript_path().exists() {
            Status::Transcribed
        } else if self.record_path().exists() {
            Status::Recorded
        } else if self.lock_path().exists() {
            Status::Interrupted
        } else {
            Status::Empty
        })
    }

    /// Asks the recorder to stop. It notices within a fraction of a second.
    pub fn request_stop(&self) -> Result<()> {
        ensure!(self.path.is_dir(), "{} does not exist", self.path.display());
        File::create(self.stop_path())?;
        Ok(())
    }

    pub fn stop_requested(&self) -> bool {
        self.stop_path().exists()
    }

    /// Claims an empty folder for a new recording.
    pub fn start(&self) -> Result<Session<'_>> {
        std::fs::create_dir_all(&self.path)?;
        let session = self.lock()?;
        for file in [self.record_path(), self.audio(Source::Mic), self.audio(Source::System)] {
            ensure!(!file.exists(), "{} already holds a recording", self.path.display());
        }
        Ok(session)
    }

    /// Completes a recording whose recorder died. Does nothing to a complete one.
    pub fn recover(&self) -> Result<Recording> {
        let session = self.lock()?;
        if let Some(recording) = self.recording()? {
            return Ok(recording);
        }
        let report = |source| -> Result<SourceReport> {
            let path = self.audio(source);
            if !path.exists() {
                Track::create(&path)?;
            }
            let track = track::repair(&path).with_context(|| format!("cannot repair {}", path.display()))?;
            Ok(SourceReport { devices: Vec::new(), errors: Vec::new(), track })
        };
        let recording =
            Recording { interrupted: true, mic: report(Source::Mic)?, system: report(Source::System)? };
        session.finish(&recording)?;
        Ok(recording)
    }

    /// Claims the transcript until the result is dropped.
    pub fn lock_transcript(&self) -> Result<File> {
        ensure!(self.record_path().exists(), "{} holds no complete recording", self.path.display());
        lock(&self.transcript_lock_path())?
            .with_context(|| format!("{} is being transcribed", self.path.display()))
    }

    pub fn transcript(&self) -> Result<Option<Transcript>> {
        read_json(&self.transcript_path())
    }

    pub fn save_transcript(&self, transcript: &Transcript) -> Result<()> {
        write_whole(&self.transcript_path(), &serde_json::to_vec_pretty(transcript)?)?;
        if !transcript.has_unread() {
            let _ = std::fs::remove_file(self.previous_path());
        }
        Ok(())
    }

    /// Puts the transcript aside, so that the recording waits for a new one.
    pub fn redo_transcript(&self, spoken: Spoken) -> Result<()> {
        let _lock = self.lock_transcript()?;
        write_whole(&self.spoken_path(), &serde_json::to_vec(&spoken)?)?;
        // The user wants everything anew.
        self.discard_work()?;
        if self.has_previous_transcript() {
            // What is put aside already is complete, unlike this one.
            return Ok(std::fs::remove_file(self.transcript_path())?);
        }
        Ok(std::fs::rename(self.transcript_path(), self.previous_path())?)
    }

    /// The language that the user gave for the meeting.
    pub fn spoken(&self) -> Result<Spoken> {
        Ok(read_json(&self.spoken_path())?.unwrap_or_default())
    }

    fn spoken_path(&self) -> PathBuf {
        self.path.join("language.json")
    }

    /// Takes the transcript back that was put aside, unless the new one is complete.
    pub fn restore_transcript(&self) -> Result<()> {
        let _lock = self.lock_transcript()?;
        // The one who made the new one may have been stopped in the middle.
        self.discard_work()?;
        if self.has_previous_transcript() {
            std::fs::rename(self.previous_path(), self.transcript_path())?;
        }
        Ok(())
    }

    /// Whether a transcript was put aside, and the new one is not complete or lacks utterances in English.
    pub fn has_previous_transcript(&self) -> bool {
        let is_whole = || self.transcript().is_ok_and(|new| new.is_some_and(|new| !new.has_unread()));
        self.previous_path().exists() && !is_whole()
    }

    pub fn previous_transcript(&self) -> Result<Option<Transcript>> {
        read_json(&self.previous_path())
    }

    /// Where the transcriber keeps its work until the transcript is complete.
    pub fn scratch_path(&self) -> PathBuf {
        self.path.join("transcribing")
    }

    /// Whether a transcriber has work to go on with, or is at it.
    pub fn has_begun_transcript(&self) -> bool {
        self.scratch_path().exists()
    }

    fn discard_work(&self) -> Result<()> {
        let mut tries = 0..10;
        // The programs of a transcriber that was just killed take a moment to end and let go of their files.
        while self.has_begun_transcript() {
            match std::fs::remove_dir_all(self.scratch_path()) {
                Err(_) if tries.next().is_some() => std::thread::sleep(Duration::from_millis(50)),
                removed => removed?,
            }
        }
        Ok(())
    }

    /// Notes the finished share of the transcript, 0 to 1.
    pub fn save_progress(&self, share: f64) -> Result<()> {
        // Every share is as long as the last and overwrites it, so a reader never finds the file empty.
        let mut file =
            OpenOptions::new().write(true).create(true).truncate(false).open(self.progress_path())?;
        Ok(file.write_all(format!("{:.4}", share.clamp(0.0, 1.0)).as_bytes())?)
    }

    fn progress_path(&self) -> PathBuf {
        self.scratch_path().join("progress")
    }

    fn lock(&self) -> Result<Session<'_>> {
        let lock =
            lock(&self.lock_path())?.with_context(|| format!("{} is being recorded", self.path.display()))?;
        Ok(Session { folder: self, _lock: lock })
    }

    pub fn recording(&self) -> Result<Option<Recording>> {
        read_json(&self.record_path())
    }

    fn transcript_lock_path(&self) -> PathBuf {
        self.path.join("transcript.lock")
    }

    pub fn transcript_path(&self) -> PathBuf {
        self.path.join("transcript.json")
    }

    fn previous_path(&self) -> PathBuf {
        self.path.join("previous.json")
    }

    fn lock_path(&self) -> PathBuf {
        self.path.join("recording.lock")
    }

    fn stop_path(&self) -> PathBuf {
        self.path.join("stop")
    }

    fn record_path(&self) -> PathBuf {
        self.path.join("record.json")
    }
}

impl Session<'_> {
    /// Marks the recording as complete.
    pub fn finish(self, recording: &Recording) -> Result<()> {
        write_whole(&self.folder.record_path(), &serde_json::to_vec_pretty(recording)?)?;
        let _ = std::fs::remove_file(self.folder.stop_path());
        Ok(())
    }
}

fn is_locked(path: &Path) -> bool {
    File::open(path).is_ok_and(|file| matches!(file.try_lock_shared(), Err(TryLockError::WouldBlock)))
}

/// `None` means that another program holds the lock.
fn lock(path: &Path) -> Result<Option<File>> {
    // Windows does not lock a file that is open only for appending.
    let file = File::options().create(true).write(true).truncate(false).open(path)?;
    // `is_locked` holds the lock for an instant. A recorder or a transcriber holds it for good.
    for _ in 0..10 {
        match file.try_lock() {
            Ok(()) => return Ok(Some(file)),
            Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(20)),
            Err(TryLockError::Error(error)) => return Err(error.into()),
        }
    }
    Ok(None)
}

fn read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    match std::fs::read(path) {
        Ok(json) => Ok(Some(serde_json::from_slice(&json)?)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

/// Writes a file so that it is either absent or complete, even if the PC loses power.
pub fn write_whole(path: &Path, bytes: &[u8]) -> Result<()> {
    let partial = path.with_extension("partial");
    let mut file = File::create(&partial)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    std::fs::rename(&partial, path)?;
    Ok(())
}

/// Gives a file that another program wrote as `partial` its final name, with the same promise.
pub fn keep(partial: &Path, path: &Path) -> Result<()> {
    File::options().write(true).open(partial)?.sync_all()?;
    Ok(std::fs::rename(partial, path)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::track::read_wav;
    use crate::transcript::Segment;

    struct Temp(RecordingFolder);

    impl Temp {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!("meeting-folder-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            Self(RecordingFolder::new(path))
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0.path);
        }
    }

    /// Writes a second of audio and leaves the header as it was at the start.
    fn record_without_finishing(folder: &RecordingFolder) {
        for source in [Source::Mic, Source::System] {
            let mut track = Track::create(&folder.audio(source)).unwrap();
            track.put(0, &[0.5; 16_000]).unwrap();
            track.flush().unwrap();
        }
    }

    #[test]
    fn a_recording_in_progress_shows_its_length_and_levels() {
        let Temp(folder) = &Temp::new("progress");
        assert!(matches!(folder.status().unwrap(), Status::Empty));
        let _session = folder.start().unwrap();
        record_without_finishing(folder);
        let Status::Recording { seconds, mic_level, system_level } = folder.status().unwrap() else {
            panic!("not recording")
        };
        assert_eq!(seconds, 1.0);
        assert!((mic_level - 0.5).abs() < 0.01 && (system_level - 0.5).abs() < 0.01);
    }

    #[test]
    fn a_recording_whose_recorder_died_keeps_its_audio() {
        let Temp(folder) = &Temp::new("died");
        drop(folder.start().unwrap());
        record_without_finishing(folder);
        assert!(matches!(folder.status().unwrap(), Status::Interrupted));
        for _ in 0..2 {
            let recording = folder.recover().unwrap();
            assert!(recording.interrupted);
            assert_eq!(recording.mic.track.seconds, 1.0);
        }
        assert!(matches!(folder.status().unwrap(), Status::Recorded));
        assert_eq!(read_wav(&folder.audio(Source::Mic)).unwrap().len(), 16_000);
    }

    #[test]
    fn a_transcriber_that_died_leaves_the_recording_ready_for_another_try() {
        let Temp(folder) = &Temp::new("transcriber");
        drop(folder.start().unwrap());
        assert!(folder.lock_transcript().is_err());
        folder.recover().unwrap();
        let lock = folder.lock_transcript().unwrap();
        std::fs::create_dir(folder.scratch_path()).unwrap();
        folder.save_progress(0.125).unwrap();
        folder.save_progress(0.25).unwrap();
        assert!(matches!(folder.status().unwrap(), Status::Transcribing { progress: 0.25 }));
        assert!(folder.lock_transcript().is_err());
        drop(lock);
        assert!(matches!(folder.status().unwrap(), Status::Recorded));

        let _lock = folder.lock_transcript().unwrap();
        folder.save_transcript(&Transcript { engine: "cpu".into(), segments: Vec::new() }).unwrap();
        assert!(matches!(folder.status().unwrap(), Status::Transcribed));
    }

    #[test]
    fn a_transcript_stays_until_the_english_of_the_new_one_is_read() {
        let Temp(folder) = &Temp::new("unread");
        drop(folder.start().unwrap());
        folder.recover().unwrap();
        let save = |engine: &str, unread| {
            let (source, text) = (Source::Mic, engine.into());
            let segment = Segment { source, start: 0.0, end: 1.0, speaker: None, text, unread };
            folder.save_transcript(&Transcript { engine: engine.into(), segments: vec![segment] }).unwrap();
        };
        let engine = || folder.transcript().unwrap().unwrap().engine;
        save("old", false);
        for _ in 0..2 {
            folder.redo_transcript(Spoken::English).unwrap();
            save("new", true);
            assert!(folder.has_previous_transcript());
        }
        folder.restore_transcript().unwrap();
        assert_eq!((engine().as_str(), folder.has_previous_transcript()), ("old", false));

        folder.redo_transcript(Spoken::English).unwrap();
        save("new", true);
        save("new", false);
        assert!(!folder.has_previous_transcript());
        folder.restore_transcript().unwrap();
        assert_eq!(engine(), "new");
    }

    #[test]
    fn a_transcript_stays_until_the_new_one_is_complete() {
        let Temp(folder) = &Temp::new("redo");
        let save = |engine: &str| {
            folder.save_transcript(&Transcript { engine: engine.into(), segments: Vec::new() }).unwrap();
        };
        let engine = || folder.transcript().unwrap().map(|transcript| transcript.engine);
        drop(folder.start().unwrap());
        folder.recover().unwrap();
        assert!(folder.redo_transcript(Spoken::Auto).is_err());
        save("old");
        folder.redo_transcript(Spoken::Auto).unwrap();
        assert!(matches!(folder.status().unwrap(), Status::Recorded) && folder.has_previous_transcript());
        std::fs::create_dir(folder.scratch_path()).unwrap();
        folder.restore_transcript().unwrap();
        assert_eq!(engine().as_deref(), Some("old"));
        assert!(!folder.scratch_path().exists());

        std::fs::create_dir(folder.scratch_path()).unwrap();
        folder.redo_transcript(Spoken::Auto).unwrap();
        assert!(!folder.scratch_path().exists(), "a new transcript does not go on with old work");
        save("new");
        assert!(!folder.has_previous_transcript());
        folder.restore_transcript().unwrap();
        assert_eq!(engine().as_deref(), Some("new"));
    }

    #[test]
    fn a_recorder_that_died_before_any_audio_leaves_an_empty_recording() {
        let Temp(folder) = &Temp::new("early");
        drop(folder.start().unwrap());
        assert_eq!(folder.recover().unwrap().system.track.seconds, 0.0);
    }

    #[test]
    fn one_folder_holds_one_recording() {
        let Temp(folder) = &Temp::new("one");
        let session = folder.start().unwrap();
        assert!(folder.start().is_err() && folder.recover().is_err());
        drop(session);
        record_without_finishing(folder);
        assert!(folder.start().is_err());
    }
}
