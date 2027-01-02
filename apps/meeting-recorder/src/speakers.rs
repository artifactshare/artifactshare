//! Tells the voices in a recording apart.

use std::fs::File;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail, ensure};

use crate::folder::keep;
use crate::transcript::Running;

/// In seconds.
const SHORTEST_TURN: f64 = 1.0;

pub const SPEAKER_MODEL: &str = "Nemotron-3-Diarization.q8_0.gguf";

/// Turns overlap where people talk at the same time.
#[derive(Debug, Clone, PartialEq)]
pub struct Turn {
    /// Seconds since the start of the recording.
    pub start: f64,
    pub end: f64,
    /// Counts from 0, in the order in which the voices are first heard.
    pub speaker: usize,
}

/// Who speaks when. `runtime` holds a release of NeMo-Speech.cpp, and `work` is a folder for files,
/// where the answer stays for the next call.
/// `waiting` hears again and again how long this has taken so far.
pub fn find(
    audio: &Path,
    runtime: &Path,
    device: &str,
    models: &Path,
    work: &Path,
    waiting: impl Fn(Duration) -> Result<()>,
) -> Result<Vec<Turn>> {
    let (turns, log) = (work.join("voices.rttm"), work.join("speakers.txt"));
    if turns.exists() {
        return parse(&std::fs::read_to_string(&turns)?);
    }
    let partial = turns.with_extension("partial");
    let mut command = program(runtime);
    command
        .arg("diarize")
        .arg(audio)
        .arg("--model")
        .arg(models.join(SPEAKER_MODEL))
        // The default is made for live audio and takes ten times as long.
        .args(["--device", device, "--preset", "v3-offline", "--format", "rttm", "--force"])
        .arg("--output")
        .arg(&partial);
    run(command, &log, waiting)?;
    keep(&partial, &turns)?;
    parse(&std::fs::read_to_string(&turns)?)
}

pub fn program(runtime: &Path) -> Command {
    Command::new(runtime.join("bin").join("nemo-speech"))
}

/// Returns once the program of NeMo-Speech.cpp is done. `waiting` hears again and again how long this has
/// taken so far.
pub fn run(mut command: Command, log: &Path, waiting: impl Fn(Duration) -> Result<()>) -> Result<()> {
    let since = Instant::now();
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(File::create(log)?);
    let mut program = Running(command.spawn().context("cannot start nemo-speech")?);
    let status = loop {
        if let Some(status) = program.0.try_wait()? {
            break status;
        }
        waiting(since.elapsed())?;
        std::thread::sleep(Duration::from_millis(200));
    };
    ensure!(
        status.success(),
        "nemo-speech stopped with {status}: {}",
        String::from_utf8_lossy(&std::fs::read(log)?).trim()
    );
    Ok(())
}

/// Reads lines such as `SPEAKER system 1 54.411 0.998 <NA> <NA> speaker_1 <NA> <NA>`.
fn parse(rttm: &str) -> Result<Vec<Turn>> {
    let mut names: Vec<&str> = Vec::new();
    let mut turns = Vec::new();
    for line in rttm.lines().filter(|line| line.starts_with("SPEAKER ")) {
        // The name of the file comes second and may contain spaces, so count from the end.
        let fields: Vec<&str> = line.rsplit(' ').collect();
        let [_, _, name, _, _, length, start, ..] = fields[..] else { bail!("unexpected line: {line}") };
        let start: f64 = start.parse().with_context(|| format!("unexpected line: {line}"))?;
        let length: f64 = length.parse().with_context(|| format!("unexpected line: {line}"))?;
        let known = names.iter().position(|known| *known == name);
        let speaker = known.unwrap_or_else(|| {
            names.push(name);
            names.len() - 1
        });
        turns.push(Turn { start, end: start + length, speaker });
    }
    Ok(turns)
}

/// The voice that speaks for most of the time between `start` and `end`, if there is one.
pub fn main_speaker(turns: &[Turn], start: f64, end: f64) -> Option<usize> {
    let mut seconds: Vec<f64> = Vec::new();
    for turn in turns {
        let shared = turn.end.min(end) - turn.start.max(start);
        if shared > 0.0 {
            seconds.resize(seconds.len().max(turn.speaker + 1), 0.0);
            seconds[turn.speaker] += shared;
        }
    }
    let most = seconds.iter().copied().enumerate().max_by(|a, b| a.1.total_cmp(&b.1));
    most.filter(|(_, seconds)| *seconds > 0.0).map(|(speaker, _)| speaker)
}

/// The moments at which another voice takes over, or none is heard any more. Someone who only says
/// "うん" while another goes on does not take over.
pub fn changes(turns: &[Turn]) -> Vec<f64> {
    /// The model misses a voice now and then. What follows must not count for the last speaker.
    const NOBODY: f64 = 3.0;
    let mut changes = Vec::new();
    let mut last: Option<&Turn> = None;
    for turn in turns.iter().filter(|turn| turn.end - turn.start >= SHORTEST_TURN) {
        match last {
            Some(last) if turn.end <= last.end => continue,
            Some(last) if turn.start - last.end >= NOBODY => changes.extend([last.end, turn.start]),
            Some(last) if turn.speaker != last.speaker => changes.push((last.end + turn.start) / 2.0),
            _ => {}
        }
        last = Some(turn);
    }
    changes.extend(last.map(|last| last.end));
    changes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(start: f64, end: f64, speaker: usize) -> Turn {
        Turn { start, end, speaker }
    }

    #[test]
    fn voices_are_numbered_as_they_are_first_heard() {
        let turns = parse(
            "SPEAKER my file 1 0.500 1.500 <NA> <NA> speaker_2 <NA> <NA>\n\
             SPEAKER my file 1 1.800 3.000 <NA> <NA> speaker_1 <NA> <NA>\n\
             SPEAKER my file 1 5.000 1.000 <NA> <NA> speaker_2 <NA> <NA>\n",
        )
        .unwrap();
        assert_eq!(turns.iter().map(|turn| turn.speaker).collect::<Vec<_>>(), [0, 1, 0]);
        assert_eq!((turns[1].start, turns[1].end), (1.8, 4.8));
        assert!(parse("SPEAKER broken").is_err());
    }

    #[test]
    fn the_main_speaker_fills_most_of_the_time() {
        let turns = [turn(0.0, 2.0, 0), turn(1.5, 6.0, 1), turn(6.0, 6.5, 0)];
        assert_eq!(main_speaker(&turns, 0.0, 3.0), Some(0));
        assert_eq!(main_speaker(&turns, 1.0, 6.5), Some(1));
        assert_eq!(main_speaker(&turns, 7.0, 9.0), None);
    }

    #[test]
    fn only_someone_who_goes_on_takes_over() {
        let turns = [
            turn(0.0, 9.0, 0),
            turn(3.0, 5.0, 1),
            turn(8.0, 14.0, 1),
            turn(14.2, 14.8, 0),
            turn(15.0, 20.0, 1),
        ];
        assert_eq!(changes(&turns), [8.5, 20.0]);
        assert_eq!(changes(&[turn(0.0, 5.0, 0), turn(9.0, 12.0, 0)]), [5.0, 9.0, 12.0]);
    }
}
