//! Brings every recording to its transcript, one at a time and never during a meeting. What a meeting
//! interrupts goes on afterwards, before anything else.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::process::Child;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::Result;
use meeting_recorder::folder::Status;
use meeting_recorder::job;
use meeting_recorder::language::Spoken;

use crate::model::{ModelState, Models};
use crate::tools::{self, Speech};
use meeting_recorder::library::{Library, Meeting, MeetingId};

const TICK: Duration = Duration::from_millis(500);
/// The first pieces include loading the model, so an earlier estimate would be far off.
const MIN_PROGRESS: f64 = 0.1;

#[derive(Default)]
pub struct Finisher {
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    running: Option<Running>,
    /// Why the last try failed. The next one waits for the user or a restart of the app.
    failures: HashMap<MeetingId, String>,
    /// The English in these could not be read. The rest of the transcript is there.
    unreadable: HashSet<MeetingId>,
    paused: bool,
}

struct Running {
    id: MeetingId,
    transcriber: Child,
    since: Instant,
    /// The share that an earlier try had finished, which is the lowest seen in this one.
    begun: f64,
}

impl State {
    /// Keeps the next try from starting by itself. Of a meeting that has a transcript, only the English
    /// failed.
    fn fail(&mut self, id: MeetingId, is_transcribed: bool, error: String) {
        if is_transcribed {
            eprintln!("cannot read the English of {id}: {error}");
            self.unreadable.insert(id);
        } else {
            self.failures.insert(id, error);
        }
    }

    /// Stops the work on a meeting, if there is any.
    fn interrupt(&mut self, id: MeetingId) -> Result<()> {
        if let Some(running) = self.running.as_mut().filter(|running| running.id == id) {
            job::kill(&mut running.transcriber)?;
            self.running = None;
        }
        Ok(())
    }
}

/// What was interrupted comes first, then the meetings in the order they were held.
fn in_turn(library: &Library) -> Result<Vec<Meeting>> {
    let mut meetings = library.meetings()?;
    meetings
        .sort_by_cached_key(|meeting| (!library.recording(meeting.id).has_begun_transcript(), meeting.id));
    Ok(meetings)
}

impl Finisher {
    /// Runs for as long as the app.
    pub fn run(&self, library: &Library, speech: &Speech, model: &Models) {
        loop {
            if let Err(error) = self.tick(library, speech, model) {
                eprintln!("{error:#}");
            }
            std::thread::sleep(TICK);
        }
    }

    fn tick(&self, library: &Library, speech: &Speech, model: &Models) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        if state.paused {
            return Ok(());
        }
        let meetings = in_turn(library)?;
        let model_ready = model.state() == ModelState::Ready;
        let recording = meetings.iter().any(|m| matches!(m.status, Status::Recording { .. }));
        if let Some(running) = &mut state.running {
            if recording {
                // The meeting needs the PC more. The work done so far stays in the folder.
                job::kill(&mut running.transcriber)?;
                state.running = None;
            } else if let Some(status) = running.transcriber.try_wait()? {
                let id = running.id;
                let mut error = String::new();
                if let Some(stderr) = &mut running.transcriber.stderr {
                    stderr.read_to_string(&mut error)?;
                }
                state.running = None;
                if !status.success() {
                    let is_transcribed = matches!(library.recording(id).status()?, Status::Transcribed);
                    state.fail(id, is_transcribed, error.trim().to_owned());
                }
            }
        }
        for Meeting { id, status, .. } in meetings {
            if let Status::Transcribing { progress } = status
                && let Some(running) = state.running.as_mut().filter(|running| running.id == id)
            {
                running.begun = running.begun.min(progress);
            }
            if state.failures.contains_key(&id) {
                continue;
            }
            let is_transcribed = matches!(status, Status::Transcribed);
            let waits = match status {
                Status::Recorded => Ok(model_ready),
                Status::Transcribed if !state.unreadable.contains(&id) => {
                    library.has_unread(id).map(|has_unread| {
                        if has_unread {
                            model.want_english();
                        }
                        has_unread && model.english() == ModelState::Ready
                    })
                }
                _ => Ok(false),
            };
            let step = waits.and_then(|waits| match status {
                Status::Interrupted => library.recording(id).recover().map(drop),
                _ if waits && !recording && state.running.is_none() => {
                    tools::transcribe(&library.path(id), speech).map(|transcriber| {
                        state.running = Some(Running { id, transcriber, since: Instant::now(), begun: 1.0 });
                    })
                }
                _ => Ok(()),
            });
            if let Err(error) = step {
                state.fail(id, is_transcribed, format!("{error:#}"));
            }
        }
        Ok(())
    }

    /// Seconds until the transcript is ready, judged by the speed so far.
    pub fn remaining(&self, id: MeetingId, progress: f64) -> Option<f64> {
        let state = self.state.lock().unwrap();
        let running = state.running.as_ref().filter(|running| running.id == id)?;
        let gained = (progress - running.begun) / (1.0 - running.begun);
        (gained >= MIN_PROGRESS).then(|| running.since.elapsed().as_secs_f64() * (1.0 / gained - 1.0))
    }

    pub fn failure(&self, id: MeetingId) -> Option<String> {
        self.state.lock().unwrap().failures.get(&id).cloned()
    }

    pub fn is_unreadable(&self, id: MeetingId) -> bool {
        self.state.lock().unwrap().unreadable.contains(&id)
    }

    pub fn retry(&self, id: MeetingId) {
        let mut state = self.state.lock().unwrap();
        state.failures.remove(&id);
        state.unreadable.remove(&id);
    }

    /// Makes the transcript of a meeting anew.
    pub fn redo(&self, library: &Library, id: MeetingId, spoken: Spoken) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        state.interrupt(id)?;
        state.failures.remove(&id);
        state.unreadable.remove(&id);
        library.recording(id).redo_transcript(spoken)
    }

    pub fn delete(&self, library: &Library, id: MeetingId) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        // A meeting without a transcript waits for it, and the library refuses.
        if matches!(library.recording(id).status()?, Status::Transcribed) {
            state.interrupt(id)?;
        }
        library.delete(id)
    }

    /// Gives up on a new transcript and takes the previous one back.
    pub fn go_back(&self, library: &Library, id: MeetingId) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        state.interrupt(id)?;
        state.failures.remove(&id);
        state.unreadable.remove(&id);
        library.recording(id).restore_transcript()
    }

    pub fn is_idle(&self) -> bool {
        self.state.lock().unwrap().running.is_none()
    }

    /// Starts nothing more until `resume`. Answers false when a transcription is under way.
    pub fn pause(&self) -> bool {
        let mut state = self.state.lock().unwrap();
        state.paused = state.running.is_none();
        state.paused
    }

    pub fn resume(&self) {
        self.state.lock().unwrap().paused = false;
    }

    pub fn stop(&self) {
        if let Some(mut running) = self.state.lock().unwrap().running.take() {
            let _ = job::kill(&mut running.transcriber);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use meeting_recorder::language::LANGUAGE_MODEL;
    use meeting_recorder::speakers::SPEAKER_MODEL;
    use meeting_recorder::transcript::{ENGLISH_MODEL, FINAL_MODEL};

    use super::*;

    const UNREAD: &str =
        r#"{"engine":"cpu","segments":[{"source":"mic","start":0.0,"end":1.0,"text":"x","unread":true}]}"#;

    struct Temp {
        root: PathBuf,
        library: Library,
        models: Models,
        speech: Speech,
    }

    impl Temp {
        /// The recorded meetings 10 and 20, all models, and no transcriber that could start.
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!("meeting-finisher-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            let models = root.join("models");
            std::fs::create_dir_all(&models).unwrap();
            for model in [FINAL_MODEL, SPEAKER_MODEL, LANGUAGE_MODEL, ENGLISH_MODEL] {
                std::fs::write(models.join(model), "").unwrap();
            }
            let library = Library::new(root.join("meetings"));
            for id in [10, 20] {
                drop(library.recording(id).start().unwrap());
                library.recording(id).recover().unwrap();
            }
            let speech = Speech {
                runtimes: root.join("runtimes"),
                speakers: root.join("speakers"),
                models: models.clone(),
            };
            Self { models: Models::new(&models), root, library, speech }
        }

        fn write(&self, id: MeetingId, transcript: &str) {
            std::fs::write(self.library.recording(id).transcript_path(), transcript).unwrap();
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn english_that_cannot_start_fails_without_the_rest_of_the_transcript() {
        let temp = Temp::new("english");
        temp.write(10, UNREAD);
        let finisher = Finisher::default();
        finisher.tick(&temp.library, &temp.speech, &temp.models).unwrap();
        assert!(finisher.is_unreadable(10));
        assert_eq!(finisher.failure(10), None);
    }

    #[test]
    fn a_damaged_transcript_does_not_hold_up_the_other_meetings() {
        let temp = Temp::new("damaged");
        temp.write(10, "{");
        let finisher = Finisher::default();
        finisher.tick(&temp.library, &temp.speech, &temp.models).unwrap();
        // It was tried, and there is no transcriber.
        assert!(finisher.failure(20).is_some());
        assert_eq!(finisher.failure(10), None);
    }

    #[test]
    fn what_a_meeting_interrupted_comes_first_and_then_the_oldest() {
        let root = std::env::temp_dir().join(format!("meeting-finisher-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::new(root.clone());
        for id in [1, 2, 3] {
            let folder = library.recording(id);
            drop(folder.start().unwrap());
            folder.recover().unwrap();
        }
        let turns = || in_turn(&library).unwrap().iter().map(|meeting| meeting.id).collect::<Vec<_>>();
        let before = turns();
        std::fs::create_dir(library.recording(2).scratch_path()).unwrap();
        let after = turns();
        std::fs::remove_dir_all(root).unwrap();
        assert_eq!((before, after), (vec![1, 2, 3], vec![2, 1, 3]));
    }

    #[test]
    fn the_time_left_is_judged_by_the_speed_of_this_try() {
        let running = Running {
            id: 1,
            transcriber: std::process::Command::new(std::env::current_exe().unwrap())
                .arg("--list")
                .stdout(std::process::Stdio::null())
                .spawn()
                .unwrap(),
            since: Instant::now() - Duration::from_secs(60),
            begun: 0.8,
        };
        let finisher = Finisher { state: Mutex::new(State { running: Some(running), ..State::default() }) };
        // An earlier try did 80%. This one did half of the rest in a minute, and needs another.
        let left = finisher.remaining(1, 0.9).unwrap();
        assert!((left - 60.0).abs() < 1.0, "{left}");
        assert_eq!(finisher.remaining(1, 0.81), None);
        finisher.stop();
    }
}
