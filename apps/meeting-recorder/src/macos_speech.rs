//! The recognizer built into macOS, through the `macos-speech` helper next to this program.

use std::io::{BufRead, BufReader, read_to_string};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

use anyhow::{Context, Result, ensure};
use serde::Deserialize;

use crate::live::StreamReport;
use crate::track::SAMPLE_RATE;

/// The helper reports one lag for each of these.
const STEP: usize = SAMPLE_RATE as usize / 10;
/// Quieter than this (about -40 dBFS on average), a step is a pause between words or sentences.
const MIN_SPEECH_LEVEL: f32 = 0.01;

#[derive(Deserialize)]
struct Stream {
    updates: usize,
    lags: Vec<f64>,
    transcript: String,
}

/// `start` and `end` are seconds from the start of the file.
#[derive(Deserialize)]
pub struct Phrase {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

/// Feeds each file, given with its samples, in a loop at speaking speed for `length`, all at once.
pub fn live(files: &[(&Path, &[f32])], length: Duration) -> Result<Vec<StreamReport>> {
    let paths = files.iter().map(|(path, _)| path);
    let output =
        helper()?.arg("live").arg(length.as_secs().to_string()).args(paths).output().context(NO_HELPER)?;
    ensure!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr).trim());
    let streams: Vec<Stream> = serde_json::from_slice(&output.stdout)?;
    streams
        .into_iter()
        .zip(files)
        .map(|(s, (_, samples))| StreamReport::new(s.updates, spoken_lags(&s.lags, samples), s.transcript))
        .collect()
}

/// Nothing arrives during a pause, so its lag would only measure how long the pause is.
fn spoken_lags(lags: &[f64], samples: &[f32]) -> Vec<f64> {
    let spoken = samples
        .as_chunks::<STEP>()
        .0
        .iter()
        .map(|step| (step.iter().map(|s| s * s).sum::<f32>() / STEP as f32).sqrt() >= MIN_SPEECH_LEVEL);
    lags.iter().zip(spoken.cycle()).filter(|(_, spoken)| *spoken).map(|(lag, _)| *lag).collect()
}

/// Transcribes a whole file, as fast as possible. `reached` hears after each phrase how many
/// seconds of the file are done.
pub fn transcribe(audio: &Path, mut reached: impl FnMut(f64) -> Result<()>) -> Result<Vec<Phrase>> {
    let mut child = helper()?
        .arg("file")
        .arg(audio)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context(NO_HELPER)?;
    let mut phrases = Vec::new();
    for line in BufReader::new(child.stdout.take().context("macos-speech has no output")?).lines() {
        let phrase: Phrase = serde_json::from_str(&line?)?;
        reached(phrase.end)?;
        phrases.push(phrase);
    }
    let error = read_to_string(child.stderr.take().context("macos-speech has no output")?)?;
    ensure!(child.wait()?.success(), "{}", error.trim());
    Ok(phrases)
}

const NO_HELPER: &str = "cannot start macos-speech";

fn helper() -> Result<Command> {
    Ok(Command::new(std::env::current_exe()?.with_file_name("macos-speech")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pause_does_not_count_as_a_late_transcript() {
        let sample = [vec![0.1; STEP], vec![0.001; 2 * STEP], vec![0.1; STEP]].concat();
        let two_loops = [0.5, 4.0, 3.9, 0.6, 0.7, 5.0, 4.9, 0.8];
        assert_eq!(spoken_lags(&two_loops, &sample), [0.5, 0.6, 0.7, 0.8]);
    }
}
