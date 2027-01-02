//! Writes the transcript of a finished recording.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::str::FromStr;

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};

use crate::folder::{RecordingFolder, Source, keep, write_whole};
use crate::language::{self, Detector, LANGUAGE_MODEL, Spoken};
use crate::speakers::{self, Turn};
use crate::track::{SAMPLE_RATE, read_wav, write_wav};
use crate::{echo, macos_speech, speech};

pub const FINAL_MODEL: &str = "haas-ja-v1.5-q4_k.gguf";
/// It is large, so the app downloads it once a meeting needs it.
pub const ENGLISH_MODEL: &str = "parakeet-tdt-0.6b-v3.q8_0.gguf";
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
    /// This is in English, and nobody has read it with the model for English yet. `text` holds what the
    /// model for Japanese made of it, which is of little use.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unread: bool,
}

impl Transcript {
    pub fn has_unread(&self) -> bool {
        self.segments.iter().any(|segment| segment.unread)
    }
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

/// What tells the voices of the system audio apart and reads English: the device and folder of a
/// NeMo-Speech.cpp release, such as `cpu=/opt/nemo-speech`.
#[derive(Clone, Debug, PartialEq)]
pub struct NemoSpeech {
    device: String,
    runtime: PathBuf,
}

impl FromStr for NemoSpeech {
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

impl NemoSpeech {
    /// How much of the whole work it is to tell the voices apart, measured on 4 cores and on an M5 Pro.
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

    /// Writes the text of each WAV file in `pieces` into a file of its own in `texts`. Once `texts` holds
    /// `count` files, the work is done.
    fn read_english(
        &self,
        pieces: &Path,
        texts: &Path,
        work: &Path,
        models: &Path,
        count: usize,
        progress: impl Fn(f64) -> Result<()>,
    ) -> Result<()> {
        let mut command = speakers::program(&self.runtime);
        command
            .arg("transcribe")
            .arg(pieces)
            .arg("--model")
            .arg(models.join(ENGLISH_MODEL))
            .args(["--device", &self.device, "--force", "--output-dir"])
            .arg(texts);
        speakers::run(command, &work.join("english.txt"), |_| {
            let done = std::fs::read_dir(texts).map_or(0, Iterator::count);
            progress(done as f64 / count as f64)
        })
    }
}

/// Who speaks when in the system audio, and the share of the whole work that took. Without an answer,
/// the transcript is written all the same.
fn voices(
    folder: &RecordingFolder,
    work: &Scratch,
    runtimes: &[NemoSpeech],
    models: &Path,
) -> (Vec<Turn>, f64) {
    for runtime in runtimes {
        match runtime.turns(folder, work, models) {
            Ok(turns) => return (turns, runtime.share()),
            Err(error) => eprintln!("cannot tell the voices apart on {}: {error:#}", runtime.device),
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

    fn transcribe(
        &self,
        progress: &Progress,
        work: &Scratch,
        models: &Path,
        sound: &Sound,
        turns: &[Turn],
    ) -> Result<Vec<Segment>> {
        match self {
            Self::Macos => with_macos(progress, work, sound, turns),
            Self::Haas { device, runtime } => {
                with_haas(progress, work, runtime, device, models, sound, turns)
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

/// Both sides of the recording. The microphone also hears the speakers of the PC, and that is removed.
struct Sound {
    mic: Vec<f32>,
    system: Vec<f32>,
}

impl Sound {
    fn read(
        folder: &RecordingFolder,
        work: &Scratch,
        removed: impl FnMut(f64) -> Result<()>,
    ) -> Result<Self> {
        let system = read_wav(&folder.audio(Source::System))?;
        let clean = work.clean_mic();
        if !clean.exists() {
            let mut mic = read_wav(&folder.audio(Source::Mic))?;
            echo::remove(&mut mic, &system, removed)?;
            let partial = clean.with_extension("partial");
            write_wav(&partial, &mic)?;
            keep(&partial, &clean)?;
        }
        // Always from the file, so that the utterances are cut at the same samples after an interruption.
        Ok(Self { mic: read_wav(&clean)?, system })
    }

    fn of(&self, source: Source) -> &[f32] {
        match source {
            Source::Mic => &self.mic,
            Source::System => &self.system,
        }
    }

    /// The talk of a segment, with a moment around it for soft beginnings and endings.
    fn around(&self, segment: &Segment) -> &[f32] {
        const MARGIN: f64 = 0.2;
        within(self.of(segment.source), segment.start - MARGIN, segment.end + MARGIN)
    }
}

/// Transcribes the recording unless that is already done, and goes on where an earlier call was killed.
/// Uses the first of `engines` that works, and the first of `runtimes` for the voices and for English.
/// Without the model for English, the utterances in it stay unread, and the next call reads them once the
/// model is there.
pub fn transcribe(
    folder: &RecordingFolder,
    engines: &[Engine],
    models: &Path,
    runtimes: &[NemoSpeech],
) -> Result<Transcript> {
    let _lock = folder.lock_transcript()?;
    let has_english = models.join(ENGLISH_MODEL).exists();
    let done = folder.transcript()?;
    if let Some(transcript) = done {
        if !transcript.has_unread() || !has_english {
            return Ok(transcript);
        }
        let work = Scratch::open(folder.scratch_path())?;
        let sound = Sound::read(folder, &work, |_| Ok(()))?;
        let segments = read_english(&work, models, runtimes, &sound, transcript.segments, |_| Ok(()))?;
        let transcript = Transcript { engine: transcript.engine, segments };
        folder.save_transcript(&transcript)?;
        return Ok(transcript);
    }
    let work = Scratch::open(folder.scratch_path())?;
    let previous = folder.previous_transcript()?.map(turns_of).unwrap_or_default();
    let (mut turns, begun) = voices(folder, &work, runtimes, models);
    if turns.is_empty() {
        turns.clone_from(&previous);
    }
    let spoken = folder.spoken()?;
    let engine = engines.first().context("no engine was given")?;
    let mut progress = Progress {
        folder,
        begun,
        echo_share: engine.echo_share(),
        // Most meetings are in Japanese, and then the rest takes no time.
        read_share: if has_english && spoken != Spoken::Japanese { 0.6 } else { 0.95 },
    };
    let sound = Sound::read(folder, &work, |share| progress.echo_removed(share))?;
    if spoken == Spoken::English {
        progress.read_share = 0.0;
    }
    let heard = work.0.join("heard.json");
    if !heard.exists() {
        let (engine, segments) = if spoken == Spoken::English {
            ("english".to_owned(), unread_utterances(&sound, &turns))
        } else {
            let (name, mut segments) = read_japanese(engines, &progress, &work, models, &sound, &turns)?;
            if spoken == Spoken::Auto
                && let Err(error) = find_english(models, &sound, &mut segments)
            {
                eprintln!("cannot tell the languages apart: {error:#}");
            }
            (name, segments)
        };
        write_whole(&heard, &serde_json::to_vec(&Transcript { engine, segments })?)?;
    }
    let Transcript { engine, mut segments } = serde_json::from_slice(&std::fs::read(&heard)?)?;
    if has_english && segments.iter().any(|segment| segment.unread) {
        let read = |share| progress.english_read(share);
        match read_english(&work, models, runtimes, &sound, segments.clone(), read) {
            Ok(read) => segments = read,
            // The Japanese is worth keeping, and the English can be read later.
            Err(error) => eprintln!("cannot read the English: {error:#}"),
        }
    }
    segments.retain(|segment| segment.unread || says_something(&segment.text));
    segments.sort_by(|a, b| a.start.total_cmp(&b.start));
    renumber(&mut segments, &previous);
    let transcript = Transcript { engine, segments };
    folder.save_transcript(&transcript)?;
    Ok(transcript)
}

/// Reads everything as Japanese with the first engine that works, and names that one.
fn read_japanese(
    engines: &[Engine],
    progress: &Progress,
    work: &Scratch,
    models: &Path,
    sound: &Sound,
    turns: &[Turn],
) -> Result<(String, Vec<Segment>)> {
    let mut failures = Vec::new();
    for engine in engines {
        match engine.transcribe(progress, work, models, sound, turns) {
            Ok(segments) => return Ok((engine.name().into(), segments)),
            Err(error) => failures.push(format!("{}: {error:#}", engine.name())),
        }
    }
    bail!("no engine could transcribe the recording\n{}", failures.join("\n"))
}

fn find_english(models: &Path, sound: &Sound, segments: &mut [Segment]) -> Result<()> {
    let mut detector = Detector::load(&models.join(LANGUAGE_MODEL))?;
    language::mark_english(segments, |segment| detector.hear(sound.around(segment)))
}

/// Everything that is said, for a meeting that the user calls English.
fn unread_utterances(sound: &Sound, turns: &[Turn]) -> Vec<Segment> {
    let segment = |(source, range): (Source, Range<usize>)| {
        let talk = speech::talk(&sound.of(source)[range.clone()]);
        let talk = range.start + talk.start..range.start + talk.end;
        Segment {
            source,
            start: seconds(talk.start),
            end: seconds(talk.end),
            speaker: voice(source, &talk, turns),
            text: String::new(),
            unread: true,
        }
    };
    utterances(sound, turns).into_iter().map(segment).collect()
}

/// Reads the unread segments with the model for English, on the first of `runtimes` that works. What an
/// earlier run has read is not read again.
fn read_english(
    work: &Scratch,
    models: &Path,
    runtimes: &[NemoSpeech],
    sound: &Sound,
    mut segments: Vec<Segment>,
    progress: impl Fn(f64) -> Result<()>,
) -> Result<Vec<Segment>> {
    join_fragments(&mut segments);
    let unread: Vec<usize> = (0..segments.len()).filter(|i| segments[*i].unread).collect();
    // By its place in the recording, so that a text never lands on another utterance.
    let name = |segment: &Segment| {
        format!("{:?}-{:010}-{:010}.wav", segment.source, at(segment.start), at(segment.end))
    };
    let mut failures = Vec::new();
    for runtime in runtimes {
        let texts = work.0.join(format!("english-{}", runtime.device));
        let text_of = |segment: &Segment| texts.join(name(segment)).with_extension("txt");
        // A program that was killed may leave an empty file behind.
        let is_read =
            |segment: &Segment| std::fs::metadata(text_of(segment)).is_ok_and(|text| text.len() > 0);
        let pieces = work.empty("english")?;
        for segment in unread.iter().map(|i| &segments[*i]).filter(|segment| !is_read(segment)) {
            write_wav(&pieces.join(name(segment)), sound.around(segment))?;
        }
        match runtime.read_english(&pieces, &texts, &work.0, models, unread.len(), &progress) {
            Ok(()) => {
                for i in &unread {
                    let text = std::fs::read_to_string(text_of(&segments[*i]))?;
                    let segment = &mut segments[*i];
                    segment.unread = false;
                    // A cough sounds English, too. The model for Japanese knows more of those.
                    if says_something(&text) {
                        segment.text = text.trim().into();
                    }
                }
                segments.retain(|segment| segment.unread || says_something(&segment.text));
                return Ok(segments);
            }
            Err(error) => failures.push(format!("{}: {error:#}", runtime.device)),
        }
    }
    bail!("no device could read the English\n{}", failures.join("\n"))
}

/// Gives a short unread piece back to the one it was cut from without a pause. The voices are not always
/// told apart where they change, and the model for English makes up a "Thank you." for the end of a word.
fn join_fragments(segments: &mut Vec<Segment>) {
    const FRAGMENT: f64 = 1.5;
    const PAUSE: f64 = 0.1;
    let mut joined: Vec<Segment> = Vec::new();
    for segment in segments.drain(..) {
        let before = joined.iter_mut().rfind(|before| before.source == segment.source);
        match before {
            Some(before)
                if before.unread
                    && segment.unread
                    && segment.end - segment.start < FRAGMENT
                    && segment.start - before.end < PAUSE =>
            {
                before.end = segment.end;
                before.text.push_str(&segment.text);
            }
            _ => joined.push(segment),
        }
    }
    *segments = joined;
}

/// The utterances of both sides, each of one voice.
fn utterances(sound: &Sound, turns: &[Turn]) -> Vec<(Source, Range<usize>)> {
    let mic = speech::utterances(&sound.mic);
    let system = cut_between_voices(&sound.system, speech::utterances(&sound.system), turns);
    let on = |source| move |range| (source, range);
    mic.into_iter().map(on(Source::Mic)).chain(system.into_iter().map(on(Source::System))).collect()
}

/// Lets the runtime read the utterances.
fn with_haas(
    progress: &Progress,
    scratch @ Scratch(work): &Scratch,
    runtime: &Path,
    device: &str,
    models: &Path,
    sound: &Sound,
    turns: &[Turn],
) -> Result<Vec<Segment>> {
    let utterances: Vec<Utterance> = utterances(sound, turns)
        .into_iter()
        .map(|(source, range)| {
            let talk = speech::talk(&sound.of(source)[range.clone()]);
            Utterance { source, talk: range.start + talk.start..range.start + talk.end, range }
        })
        .collect();
    let total: usize = utterances.iter().map(|utterance| utterance.talk.len()).sum();
    let mut read = ReadSoFar::open(work.join(format!("{device}.jsonl")), |i, piece| {
        utterances
            .get(i)
            .is_some_and(|utterance| utterance.source == piece.source && utterance.talk == piece.range)
    })?;
    let mut done: usize = read.pieces.iter().map(|piece| piece.range.len()).sum();
    progress.recognized(done as f64 / total.max(1) as f64)?;

    let folder = scratch.empty("japanese")?;
    let left = &utterances[read.pieces.len()..];
    for (i, Utterance { source, range, .. }) in left.iter().enumerate() {
        write_wav(&folder.join(piece(i)), &sound.of(*source)[range.clone()])?;
    }
    let log = work.join("log.txt");
    for (run, utterances) in left.chunks(UTTERANCES_PER_RUN).enumerate() {
        let first = run * UTTERANCES_PER_RUN;
        let mut runtime = Running(
            Command::new(std::path::absolute(runtime)?.join("haas-gguf"))
                .current_dir(&folder)
                .arg("--model")
                .arg(std::path::absolute(models)?.join(FINAL_MODEL))
                // `intended` leaves out fillers and restarts.
                .args(["--backend", device, "--threads", "4", "--mode", "intended"])
                .args((first..first + utterances.len()).map(piece))
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(File::create(&log)?)
                .spawn()
                .context("cannot start haas-gguf")?,
        );
        let mut waiting = utterances.iter();
        for line in BufReader::new(runtime.0.stdout.take().context("haas-gguf has no output")?).lines() {
            let line = line?;
            let Utterance { source, talk, .. } = waiting.next().context("haas-gguf wrote too much")?;
            // With several files, each text follows the name of its file.
            let text = line.split_once('\t').map_or(line.as_str(), |(_, text)| text);
            read.add(Piece { source: *source, range: talk.clone(), text: text.trim().into() })?;
            done += talk.len();
            progress.recognized(done as f64 / total as f64)?;
        }
        ensure!(runtime.0.wait()?.success(), "haas-gguf stopped: {}", last_line(&std::fs::read(&log)?));
        ensure!(
            waiting.len() == 0,
            "haas-gguf left out {} of {} utterances",
            waiting.len(),
            utterances.len()
        );
    }
    Ok(read.segments(turns))
}

struct Utterance {
    source: Source,
    range: Range<usize>,
    /// The part of it in which someone talks.
    talk: Range<usize>,
}

/// What an engine made of a stretch of one side, given in samples.
#[derive(Serialize, Deserialize)]
struct Piece {
    source: Source,
    range: Range<usize>,
    text: String,
}

/// The work of an engine, kept as it goes. Each piece is a line of JSON.
struct ReadSoFar {
    file: File,
    pieces: Vec<Piece>,
}

impl ReadSoFar {
    /// Takes up what an earlier run left in the file, as far as each piece `fits` at its place.
    fn open(path: PathBuf, fits: impl Fn(usize, &Piece) -> bool) -> Result<Self> {
        let left = if path.exists() { std::fs::read(&path)? } else { Vec::new() };
        let mut whole = Vec::new();
        let mut pieces = Vec::new();
        for line in left.split_inclusive(|byte| *byte == b'\n') {
            // A run that was killed may leave half a line at the end.
            let Ok(piece) = serde_json::from_slice(line) else { break };
            if !line.ends_with(b"\n") || !fits(pieces.len(), &piece) {
                break;
            }
            whole.extend_from_slice(line);
            pieces.push(piece);
        }
        write_whole(&path, &whole)?;
        Ok(Self { file: File::options().append(true).open(path)?, pieces })
    }

    fn add(&mut self, piece: Piece) -> Result<()> {
        let mut line = serde_json::to_vec(&piece)?;
        line.push(b'\n');
        self.file.write_all(&line)?;
        self.pieces.push(piece);
        Ok(())
    }

    fn segments(self, turns: &[Turn]) -> Vec<Segment> {
        let segment = |Piece { source, range, text }| Segment {
            source,
            start: seconds(range.start),
            end: seconds(range.end),
            speaker: voice(source, &range, turns),
            text,
            unread: false,
        };
        self.pieces.into_iter().map(segment).collect()
    }
}

/// Joins the progress of the three steps. Each hears its own finished share, 0 to 1.
struct Progress<'a> {
    folder: &'a RecordingFolder,
    /// The share of the whole work that was done before.
    begun: f64,
    echo_share: f64,
    /// How much of what follows the echo it is to read everything as Japanese.
    read_share: f64,
}

impl Progress<'_> {
    fn echo_removed(&self, share: f64) -> Result<()> {
        self.save(share * self.echo_share)
    }

    fn recognized(&self, share: f64) -> Result<()> {
        self.after_echo(share * self.read_share)
    }

    fn after_echo(&self, share: f64) -> Result<()> {
        self.save(self.echo_share + share * (1.0 - self.echo_share))
    }

    fn english_read(&self, share: f64) -> Result<()> {
        self.after_echo(self.read_share + share * (1.0 - self.read_share))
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
    sound: &Sound,
    turns: &[Turn],
) -> Result<Vec<Segment>> {
    let mut read = ReadSoFar::open(work.join("macos.jsonl"), |_, _| true)?;
    let rest = work.join("rest.wav");
    let total = sound.mic.len() + sound.system.len();
    let mut before = 0;
    for source in [Source::Mic, Source::System] {
        let samples = sound.of(source);
        // An earlier run got to the end of its last phrase.
        let last = read.pieces.iter().rfind(|piece| piece.source == source);
        let begin = last.map_or(0, |piece| piece.range.end.min(samples.len()));
        let reached = |sample: usize| progress.recognized((before + sample) as f64 / total as f64);
        reached(begin)?;
        write_wav(&rest, &samples[begin..])?;
        macos_speech::transcribe(&rest, |phrase| {
            let range = begin + at(phrase.start)..begin + at(phrase.end);
            reached(range.end)?;
            // It makes up a word now and then for complete silence.
            let sound = &samples[range.start.min(samples.len())..range.end.min(samples.len())];
            if speech::is_silent(sound) {
                return Ok(());
            }
            read.add(Piece { source, range, text: phrase.text.trim().into() })
        })?;
        before += samples.len();
        progress.recognized(before as f64 / total as f64)?;
    }
    Ok(read.segments(turns))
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

/// A folder for the work on a transcript. It goes away at the end, with success or an error, but stays when
/// the process is killed. Then the next one goes on with what is there, so a file with a final name is whole.
struct Scratch(PathBuf);

impl Scratch {
    fn open(path: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&path)?;
        Ok(Self(path))
    }

    /// The microphone without the other side's voice.
    fn clean_mic(&self) -> PathBuf {
        self.0.join("clean-mic.wav")
    }

    /// A folder in it that holds nothing yet.
    fn empty(&self, name: &str) -> Result<PathBuf> {
        let path = self.0.join(name);
        if path.exists() {
            std::fs::remove_dir_all(&path)?;
        }
        std::fs::create_dir(&path)?;
        Ok(path)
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
    fn only_an_unread_fragment_goes_back_to_the_utterance_before_it() {
        let segment = |start, end, unread| Segment {
            source: Source::System,
            start,
            end,
            speaker: None,
            text: "a".into(),
            unread,
        };
        let joined = |segments: [Segment; 2]| {
            let mut segments = segments.to_vec();
            join_fragments(&mut segments);
            segments.iter().map(|segment| (segment.start, segment.end)).collect::<Vec<_>>()
        };
        let sentence = || segment(0.0, 5.0, true);
        assert_eq!(joined([sentence(), segment(5.02, 6.1, true)]), [(0.0, 6.1)]);
        // A pause, a whole sentence, and Japanese.
        assert_eq!(joined([sentence(), segment(5.5, 6.1, true)]), [(0.0, 5.0), (5.5, 6.1)]);
        assert_eq!(joined([sentence(), segment(5.02, 8.0, true)]), [(0.0, 5.0), (5.02, 8.0)]);
        assert_eq!(joined([sentence(), segment(5.02, 6.1, false)]), [(0.0, 5.0), (5.02, 6.1)]);
    }

    #[test]
    fn voices_without_a_segment_leave_no_gap() {
        let segment = |speaker| Segment {
            source: Source::System,
            start: 0.0,
            end: 1.0,
            speaker,
            text: "はい".into(),
            unread: false,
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
            unread: false,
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
