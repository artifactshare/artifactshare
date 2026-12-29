//! Writes the transcript of a finished recording.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::str::FromStr;

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};

use crate::folder::{RecordingFolder, Source};
use crate::speakers::{self, Turn};
use crate::track::{SAMPLE_RATE, read_wav, write_wav};
use crate::{echo, macos_speech, speech};

pub const FINAL_MODEL: &str = "haas-ja-v1.5-q4_k.gguf";
/// The runtime keeps all audio of a run in memory, and Windows limits the length of a command line.
const UTTERANCES_PER_RUN: usize = 100;

#[derive(Serialize, Deserialize, Debug)]
pub struct Transcript {
    /// What produced the text, as given on the command line.
    pub engine: String,
    /// Both sides in the order they were spoken.
    pub segments: Vec<Segment>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct Segment {
    pub source: Source,
    /// Seconds since the start of the recording.
    pub start: f64,
    pub end: f64,
    /// Which voice of the system audio this is, from 0. `None` if nobody told them apart.
    #[serde(default)]
    pub speaker: Option<usize>,
    pub text: String,
}

/// `macos`, or the device and folder of a Haas runtime, such as `vulkan=C:\haas`.
#[derive(Clone, Debug, PartialEq)]
pub enum Engine {
    Macos,
    Haas { device: String, runtime: PathBuf },
}

impl FromStr for Engine {
    type Err = String;

    fn from_str(text: &str) -> Result<Self, String> {
        match text.split_once('=') {
            None if text == "macos" => Ok(Self::Macos),
            Some((device @ ("cpu" | "vulkan" | "metal"), runtime)) => {
                Ok(Self::Haas { device: device.into(), runtime: runtime.into() })
            }
            _ => Err("expected macos, cpu=DIR, vulkan=DIR or metal=DIR".into()),
        }
    }
}

/// What tells the voices of the system audio apart: the device and folder of a NeMo-Speech.cpp
/// release, such as `cpu=/opt/nemo-speech`.
#[derive(Clone, Debug, PartialEq)]
pub struct Diarizer {
    device: String,
    runtime: PathBuf,
}

impl FromStr for Diarizer {
    type Err = String;

    fn from_str(text: &str) -> Result<Self, String> {
        match text.split_once('=') {
            Some((device @ ("cpu" | "vulkan" | "metal"), runtime)) => {
                Ok(Self { device: device.into(), runtime: runtime.into() })
            }
            _ => Err("expected cpu=DIR, vulkan=DIR or metal=DIR".into()),
        }
    }
}

impl Diarizer {
    /// How much of the whole work this is, measured on 4 cores and on an M5 Pro.
    fn share(&self) -> f64 {
        if self.device == "cpu" { 0.4 } else { 0.1 }
    }

    fn turns(&self, folder: &RecordingFolder, Scratch(work): &Scratch, models: &Path) -> Result<Vec<Turn>> {
        /// Seconds of audio that a CPU gets through in a second.
        const SPEED: f64 = 20.0;
        let recording = folder.recording()?.context("the recording is not complete")?;
        let length = recording.system.track.seconds;
        speakers::find(&folder.audio(Source::System), &self.runtime, &self.device, models, work, |elapsed| {
            // The program does not tell how far it is. This guess slows down before the end, so that
            // the bar neither stands still nor runs ahead.
            let share = 1.0 - (-elapsed.as_secs_f64() * SPEED / length).exp();
            folder.save_progress(share * self.share())
        })
    }
}

/// Who speaks when in the system audio, and the share of the whole work that took. Without an answer,
/// the transcript is written all the same.
fn voices(
    folder: &RecordingFolder,
    work: &Scratch,
    diarizers: &[Diarizer],
    models: &Path,
) -> (Vec<Turn>, f64) {
    for diarizer in diarizers {
        match diarizer.turns(folder, work, models) {
            Ok(turns) => return (turns, diarizer.share()),
            Err(error) => eprintln!("cannot tell the voices apart on {}: {error:#}", diarizer.device),
        }
    }
    (Vec::new(), 0.0)
}

/// Numbers the voices as they appear in the transcript. Some never got a segment of their own. A
/// voice that was heard in `previous` keeps its number, because the user gives names to numbers.
fn renumber(segments: &mut [Segment], previous: &[Turn]) {
    let mut shared: BTreeMap<(usize, usize), f64> = BTreeMap::new();
    for Segment { start, end, speaker, .. } in segments.iter() {
        let Some(voice) = speaker else { continue };
        for turn in previous {
            let seconds = turn.end.min(*end) - turn.start.max(*start);
            if seconds > 0.0 {
                *shared.entry((*voice, turn.speaker)).or_default() += seconds;
            }
        }
    }
    let mut pairs: Vec<_> = shared.into_iter().collect();
    pairs.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut numbers: BTreeMap<usize, usize> = BTreeMap::new();
    for ((voice, number), _) in pairs {
        if !numbers.contains_key(&voice) && !numbers.values().any(|taken| *taken == number) {
            numbers.insert(voice, number);
        }
    }
    let mut next = previous.iter().map(|turn| turn.speaker + 1).max().unwrap_or(0);
    for speaker in segments.iter_mut().filter_map(|segment| segment.speaker.as_mut()) {
        *speaker = *numbers.entry(*speaker).or_insert_with(|| {
            next += 1;
            next - 1
        });
    }
}

/// Who spoke when, as an earlier transcript tells it.
fn turns_of(transcript: Transcript) -> Vec<Turn> {
    let turn = |s: Segment| s.speaker.map(|speaker| Turn { start: s.start, end: s.end, speaker });
    transcript.segments.into_iter().filter_map(turn).collect()
}

/// The recognizers answer a noise or a cut-off breath with an empty text or a lone "。".
fn says_something(text: &str) -> bool {
    text.contains(char::is_alphanumeric)
}

impl Engine {
    fn name(&self) -> &str {
        match self {
            Self::Macos => "macos",
            Self::Haas { device, .. } => device,
        }
    }

    /// `begun` is the share of the whole work that is done already.
    fn transcribe(
        &self,
        folder: &RecordingFolder,
        work: &Scratch,
        models: &Path,
        turns: &[Turn],
        begun: f64,
    ) -> Result<Vec<Segment>> {
        folder.save_progress(begun)?;
        let system = read_wav(&folder.audio(Source::System))?;
        let mut mic = read_wav(&folder.audio(Source::Mic))?;
        let progress = Progress { folder, begun, echo_share: self.echo_share() };
        echo::remove(&mut mic, &system, |share| progress.echo_removed(share))?;
        match self {
            Self::Macos => with_macos(&progress, work, mic, system, turns),
            Self::Haas { device, runtime } => {
                with_haas(&progress, work, runtime, device, models, mic, system, turns)
            }
        }
    }

    /// How much of the work it is to remove the echo, measured on an M5 Pro. The CPU does that on
    /// every machine, and the faster the recognizer, the more it counts.
    fn echo_share(&self) -> f64 {
        match self {
            Self::Haas { device, .. } if device == "metal" => 0.5,
            Self::Haas { .. } => 0.05,
            Self::Macos => 0.3,
        }
    }
}

/// Transcribes the recording unless that is already done. Uses the first of `engines` that works.
pub fn transcribe(
    folder: &RecordingFolder,
    engines: &[Engine],
    models: &Path,
    diarizers: &[Diarizer],
) -> Result<Transcript> {
    let _lock = folder.lock_transcript()?;
    if let Some(transcript) = folder.transcript()? {
        return Ok(transcript);
    }
    // An earlier run may have died here.
    let work = Scratch::new(folder.scratch_path())?;
    folder.save_progress(0.0)?;
    let previous = folder.previous_transcript()?.map(turns_of).unwrap_or_default();
    let (mut turns, begun) = voices(folder, &work, diarizers, models);
    if turns.is_empty() {
        turns.clone_from(&previous);
    }
    let mut failures = Vec::new();
    for engine in engines {
        match engine.transcribe(folder, &work, models, &turns, begun) {
            Ok(mut segments) => {
                segments.retain(|segment| says_something(&segment.text));
                segments.sort_by(|a, b| a.start.total_cmp(&b.start));
                renumber(&mut segments, &previous);
                let transcript = Transcript { engine: engine.name().into(), segments };
                folder.save_transcript(&transcript)?;
                return Ok(transcript);
            }
            Err(error) => failures.push(format!("{}: {error:#}", engine.name())),
        }
    }
    bail!("no engine could transcribe the recording\n{}", failures.join("\n"))
}

/// Cuts both sides into utterances and lets the runtime read them.
#[expect(clippy::too_many_arguments)]
fn with_haas(
    progress: &Progress,
    Scratch(work): &Scratch,
    runtime: &Path,
    device: &str,
    models: &Path,
    mic: Vec<f32>,
    system: Vec<f32>,
    turns: &[Turn],
) -> Result<Vec<Segment>> {
    let mut utterances: Vec<(Source, Range<usize>)> = Vec::new();
    for (source, samples) in [(Source::Mic, mic), (Source::System, system)] {
        let mut ranges = speech::utterances(&samples);
        if source == Source::System {
            ranges = cut_between_voices(&samples, ranges, turns);
        }
        for range in ranges {
            let utterance = &samples[range.clone()];
            let talk = speech::talk(utterance);
            let talk = range.start + talk.start..range.start + talk.end;
            write_wav(&work.join(piece(utterances.len())), utterance)?;
            utterances.push((source, talk));
        }
    }
    let total: usize = utterances.iter().map(|(_, range)| range.len()).sum();
    let (mut segments, mut done) = (Vec::new(), 0);
    let mut say = |text: &str| -> Result<()> {
        let (source, range) = utterances.get(segments.len()).context("haas-gguf wrote too much")?;
        segments.push(Segment {
            source: *source,
            start: seconds(range.start),
            end: seconds(range.end),
            speaker: voice(*source, range, turns),
            text: text.trim().into(),
        });
        done += range.len();
        progress.recognized(done as f64 / total as f64)
    };

    let log = work.join("log.txt");
    let pieces: Vec<String> = (0..utterances.len()).map(piece).collect();
    for pieces in pieces.chunks(UTTERANCES_PER_RUN) {
        let mut runtime = Running(
            Command::new(std::path::absolute(runtime)?.join("haas-gguf"))
                .current_dir(work)
                .arg("--model")
                .arg(std::path::absolute(models)?.join(FINAL_MODEL))
                // `intended` leaves out fillers and restarts.
                .args(["--backend", device, "--threads", "4", "--mode", "intended"])
                .args(pieces)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(File::create(&log)?)
                .spawn()
                .context("cannot start haas-gguf")?,
        );
        let mut read = 0;
        for line in BufReader::new(runtime.0.stdout.take().context("haas-gguf has no output")?).lines() {
            let line = line?;
            // With several files, each text follows the name of its file.
            say(line.split_once('\t').map_or(line.as_str(), |(_, text)| text))?;
            read += 1;
        }
        ensure!(runtime.0.wait()?.success(), "haas-gguf stopped: {}", last_line(&std::fs::read(&log)?));
        ensure!(read == pieces.len(), "haas-gguf read {read} of {} utterances", pieces.len());
    }
    Ok(segments)
}

/// Joins the progress of the two steps. Each hears its own finished share, 0 to 1.
struct Progress<'a> {
    folder: &'a RecordingFolder,
    begun: f64,
    echo_share: f64,
}

impl Progress<'_> {
    fn echo_removed(&self, share: f64) -> Result<()> {
        self.save(share * self.echo_share)
    }

    fn recognized(&self, share: f64) -> Result<()> {
        self.save(self.echo_share + share * (1.0 - self.echo_share))
    }

    fn save(&self, share: f64) -> Result<()> {
        self.folder.save_progress(self.begun + share * (1.0 - self.begun))
    }
}

fn seconds(samples: usize) -> f64 {
    samples as f64 / SAMPLE_RATE as f64
}

fn at(seconds: f64) -> usize {
    (seconds * SAMPLE_RATE as f64) as usize
}

fn voice(source: Source, range: &Range<usize>, turns: &[Turn]) -> Option<usize> {
    let main = || speakers::main_speaker(turns, seconds(range.start), seconds(range.end));
    (source == Source::System).then(main).flatten()
}

/// Cuts where another voice takes over, but not into pieces too short to understand.
fn cut_between_voices(samples: &[f32], ranges: Vec<Range<usize>>, turns: &[Turn]) -> Vec<Range<usize>> {
    const SHORTEST: usize = SAMPLE_RATE as usize;
    let changes: Vec<usize> = speakers::changes(turns).into_iter().map(at).collect();
    let mut pieces = Vec::new();
    for Range { start: first, end } in ranges {
        let utterance = &samples[first..end];
        let speaks = |part: Range<usize>| {
            part.len() >= SHORTEST && speech::holds_speech(utterance, part.start - first..part.end - first)
        };
        let mut start = first;
        for change in changes.iter().copied().filter(|change| (first..end).contains(change)) {
            if change > start && speaks(start..change) && speaks(change..end) {
                pieces.push(start..change);
                start = change;
            }
        }
        pieces.push(start..end);
    }
    pieces
}

fn piece(index: usize) -> String {
    format!("{index:06}.wav")
}

/// The recognizer of macOS finds the utterances by itself, so it gets the whole tracks.
fn with_macos(
    progress: &Progress,
    Scratch(work): &Scratch,
    mic: Vec<f32>,
    system: Vec<f32>,
    turns: &[Turn],
) -> Result<Vec<Segment>> {
    let clean_mic = work.join("mic.wav");
    write_wav(&clean_mic, &mic)?;
    let mut segments = Vec::new();
    let total = seconds(mic.len() + system.len());
    let mut done = 0.0;
    for (source, audio, samples) in
        [(Source::Mic, clean_mic, mic), (Source::System, progress.folder.audio(Source::System), system)]
    {
        let phrases =
            macos_speech::transcribe(&audio, |position| progress.recognized((done + position) / total))?;
        done += seconds(samples.len());
        progress.recognized(done / total)?;
        for phrase in phrases {
            // It makes up a word now and then for complete silence.
            if speech::is_silent(within(&samples, phrase.start, phrase.end)) {
                continue;
            }
            segments.push(Segment {
                source,
                start: phrase.start,
                end: phrase.end,
                speaker: voice(source, &(at(phrase.start)..at(phrase.end)), turns),
                text: phrase.text.trim().into(),
            });
        }
    }
    Ok(segments)
}

/// The samples between two times in seconds, as far as there are any.
fn within(samples: &[f32], start: f64, end: f64) -> &[f32] {
    let start = at(start).min(samples.len());
    &samples[start..at(end).clamp(start, samples.len())]
}

/// Stops the program when this one gives up on it.
pub struct Running(pub Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A folder that starts empty and goes away at the end.
struct Scratch(PathBuf);

impl Scratch {
    fn new(path: PathBuf) -> Result<Self> {
        if path.exists() {
            std::fs::remove_dir_all(&path)?;
        }
        std::fs::create_dir(&path)?;
        Ok(Self(path))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn last_line(log: &[u8]) -> String {
    let log = String::from_utf8_lossy(log);
    log.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("no message").to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utterances_are_cut_where_the_voice_changes() {
        let second = SAMPLE_RATE as usize;
        let turn = |start, end, speaker| Turn { start, end, speaker };
        let turns = [turn(0.0, 4.0, 0), turn(4.0, 9.0, 1), turn(9.6, 12.0, 0)];
        // Someone talks all the time, except for the last seconds of the first utterance.
        let samples: Vec<f32> =
            (0..14 * second)
                .map(|at| {
                    if (8 * second..11 * second).contains(&at) { 0.0 } else { 0.1 * (at as f32 * 0.3).sin() }
                })
                .collect();
        let pieces = cut_between_voices(&samples, vec![0..11 * second, 11 * second..14 * second], &turns);
        let ends = [0, 4, 11, 12, 14].map(|at| at * second);
        // Nobody was heard after 12 seconds. The silence from 8 seconds on is no piece of its own.
        assert_eq!(pieces, [ends[0]..ends[1], ends[1]..ends[2], ends[2]..ends[3], ends[3]..ends[4]]);
    }

    #[test]
    fn voices_without_a_segment_leave_no_gap() {
        let segment =
            |speaker| Segment {
                source: Source::System, start: 0.0, end: 1.0, speaker, text: "はい".into()
            };
        let mut segments = [Some(2), None, Some(0), Some(2)].map(segment);
        renumber(&mut segments, &[]);
        assert_eq!(segments.map(|segment| segment.speaker), [Some(0), None, Some(1), Some(0)]);
    }

    #[test]
    fn a_voice_keeps_its_number_in_a_new_transcript() {
        let segment = |start, end, speaker| Segment {
            source: Source::System,
            start,
            end,
            speaker: Some(speaker),
            text: "はい".into(),
        };
        let previous = [segment(0.0, 5.0, 0), segment(5.0, 9.0, 1)].to_vec();
        let previous = turns_of(Transcript { engine: "cpu".into(), segments: previous });
        // The voices come in another order, and one more is told apart.
        let mut segments = [segment(0.0, 1.0, 0), segment(1.0, 5.5, 1), segment(5.5, 9.0, 2)];
        renumber(&mut segments, &previous);
        assert_eq!(segments.map(|segment| segment.speaker), [Some(2), Some(0), Some(1)]);
    }

    #[test]
    fn only_a_phrase_with_sound_under_it_counts() {
        let second = SAMPLE_RATE as usize;
        let samples = [vec![0.0; second], vec![0.002; second]].concat();
        assert!(speech::is_silent(within(&samples, 0.0, 1.0)));
        assert!(!speech::is_silent(within(&samples, 0.5, 1.5)));
        assert!(speech::is_silent(within(&samples, 2.0, 9.0)));
    }

    #[test]
    fn a_text_of_punctuation_says_nothing() {
        assert!(["", "。", "、。", "…"].iter().all(|text| !says_something(text)));
        assert!(["はい。", "ー1", "OK"].iter().all(|text| says_something(text)));
    }

    #[test]
    fn an_engine_is_macos_or_a_device_with_its_runtime() {
        assert_eq!("macos".parse(), Ok(Engine::Macos));
        let haas = Engine::Haas { device: "vulkan".into(), runtime: r"C:\haas".into() };
        assert_eq!(r"vulkan=C:\haas".parse(), Ok(haas));
        assert!("vulkan".parse::<Engine>().is_err() && "tpu=x".parse::<Engine>().is_err());
    }
}
