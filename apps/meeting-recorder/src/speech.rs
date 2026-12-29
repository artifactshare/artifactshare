//! Tells speech from silence, so that the speech models rest while nobody talks.

use std::collections::VecDeque;
use std::ops::Range;

use crate::live::CHUNK;
use crate::track::{SAMPLE_RATE, split_at_quiet_moments};

/// 20 ms, short enough to see the pauses between words.
const STEP: usize = SAMPLE_RATE as usize / 50;
/// A chunk holds speech once this many steps are loud (100 ms). Clicks and key strokes are shorter.
const MIN_LOUD_STEPS: usize = 5;
/// Quieter than this (-60 dBFS), a step is never speech. Some people arrive barely louder.
const MIN_LEVEL: f32 = 0.001;
/// Speech stands out from the background noise by this factor (about 10 dB).
const ABOVE_NOISE: f32 = 3.0;
/// The background noise is the quietest level heard in this many chunks.
const NOISE_MEMORY: usize = 27;

/// Judges the chunks of one stream in order.
pub struct SpeechDetector {
    noise: VecDeque<f32>,
}

impl Default for SpeechDetector {
    /// Starts as in a silent room: until the real noise is known, sound counts as speech.
    fn default() -> Self {
        Self { noise: VecDeque::from([0.0]) }
    }
}

impl SpeechDetector {
    pub fn hears_speech(&mut self, chunk: &[f32]) -> bool {
        let mut levels = levels(chunk);
        levels.sort_by(f32::total_cmp);
        let Some(quiet) = levels.get(levels.len() / 10) else { return false };
        self.noise.push_back(*quiet);
        if self.noise.len() > NOISE_MEMORY {
            self.noise.pop_front();
        }
        let noise = self.noise.iter().copied().fold(f32::INFINITY, f32::min);
        let threshold = MIN_LEVEL.max(ABOVE_NOISE * noise);
        levels.iter().filter(|level| **level > threshold).count() >= MIN_LOUD_STEPS
    }
}

/// Whether `samples` hold nothing that could be speech, however quiet the room is.
pub fn is_silent(samples: &[f32]) -> bool {
    levels(samples).iter().filter(|level| **level > MIN_LEVEL).count() < MIN_LOUD_STEPS
}

/// The stretches of `samples` worth transcribing: chunks with speech and one chunk on either side,
/// which keeps soft beginnings and endings.
pub fn spoken_ranges(samples: &[f32], chunk: usize) -> Vec<Range<usize>> {
    let mut detector = SpeechDetector::default();
    let mut ranges: Vec<Range<usize>> = Vec::new();
    for (i, piece) in samples.chunks(chunk).enumerate() {
        if !detector.hears_speech(piece) {
            continue;
        }
        let start = i.saturating_sub(1) * chunk;
        let end = ((i + 2) * chunk).min(samples.len());
        match ranges.last_mut() {
            Some(last) if start <= last.end => last.end = end,
            _ => ranges.push(start..end),
        }
    }
    ranges
}

/// The utterances in a whole recording. The speech model does not say when a word was spoken, so
/// the start of its utterance has to do. Short ones place the text well, long ones give the model
/// more context.
pub fn utterances(samples: &[f32]) -> Vec<Range<usize>> {
    let mut utterances = Vec::new();
    for spoken in spoken_ranges(samples, CHUNK) {
        let mut start = spoken.start;
        for piece in cut_in_pauses(&samples[spoken]) {
            for part in split_at_quiet_moments(piece) {
                utterances.push(start..start + part.len());
                start += part.len();
            }
        }
    }
    utterances
}

/// Cuts in the middle of the pauses. Every piece holds some seconds of speech, because the model
/// makes up words for a piece of mere noise.
fn cut_in_pauses(samples: &[f32]) -> Vec<&[f32]> {
    /// 0.4 s, longer than the gaps inside a sentence.
    const MIN_PAUSE_STEPS: usize = 20;
    const MIN_SPEECH_STEPS: usize = 2 * SAMPLE_RATE as usize / STEP;

    let levels = levels(samples);
    let threshold = speech_level(&levels);
    let mut cuts = vec![0];
    let (mut speech, mut quiet) = (0, 0);
    for (i, level) in levels.iter().enumerate() {
        if *level > threshold {
            speech += 1;
            quiet = 0;
            continue;
        }
        quiet += 1;
        if quiet >= MIN_PAUSE_STEPS && speech >= MIN_SPEECH_STEPS {
            cuts.push((i - quiet / 2) * STEP);
            (speech, quiet) = (0, 0);
        }
    }
    if speech < MIN_SPEECH_STEPS && cuts.len() > 1 {
        cuts.pop();
    }
    cuts.push(samples.len());
    cuts.windows(2).map(|cut| &samples[cut[0]..cut[1]]).collect()
}

/// Where the talk begins and ends in an utterance, without the silence around it.
pub fn talk(utterance: &[f32]) -> Range<usize> {
    let levels = levels(utterance);
    let threshold = speech_level(&levels);
    // A click is louder than the threshold, but short.
    let talks = |steps: &[f32]| steps.iter().filter(|level| **level > threshold).count() >= MIN_LOUD_STEPS;
    let mut windows = levels.windows(2 * MIN_LOUD_STEPS);
    let Some(first) = windows.position(talks) else { return 0..utterance.len() };
    let last = windows.rposition(talks).map_or(first, |after| first + 1 + after);
    first * STEP..(last + 2 * MIN_LOUD_STEPS) * STEP
}

/// Whether `part` of an utterance holds enough speech to stand alone. The model makes up words for a
/// piece of mere noise.
pub fn holds_speech(utterance: &[f32], part: Range<usize>) -> bool {
    /// Half a second, a short answer.
    const ENOUGH: usize = SAMPLE_RATE as usize / 2 / STEP;
    let threshold = speech_level(&levels(utterance));
    levels(&utterance[part]).iter().filter(|level| **level > threshold).count() >= ENOUGH
}

/// Steps louder than this are speech, judged by the other steps of the same recording.
fn speech_level(levels: &[f32]) -> f32 {
    let mut sorted = levels.to_vec();
    sorted.sort_by(f32::total_cmp);
    let level_above = |share: f32| sorted.get((sorted.len() as f32 * share) as usize).copied().unwrap_or(0.0);
    // Someone who hardly pauses leaves no background noise to measure.
    (ABOVE_NOISE * level_above(0.05)).min(level_above(0.9) / ABOVE_NOISE).max(MIN_LEVEL)
}

/// The root mean square of each step.
fn levels(samples: &[f32]) -> Vec<f32> {
    let level = |step: &[f32; STEP]| (step.iter().map(|s| s * s).sum::<f32>() / STEP as f32).sqrt();
    samples.as_chunks().0.iter().map(level).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECOND: usize = SAMPLE_RATE as usize;

    /// `level` of noise, with a louder tone in `talk`.
    fn audio(seconds: usize, level: f32, talk: Range<usize>) -> Vec<f32> {
        (0..seconds * SECOND)
            .map(|i| {
                let noise = if i % 2 == 0 { level } else { -level };
                let tone = (i as f32 * 0.1).sin() * 0.2;
                if talk.contains(&(i / SECOND)) { noise + tone } else { noise }
            })
            .collect()
    }

    #[test]
    fn only_the_talk_and_its_edges_are_kept() {
        for noise in [0.0, 0.001, 0.01] {
            let ranges = spoken_ranges(&audio(60, noise, 40..45), SECOND);
            assert_eq!(ranges.last(), Some(&(39 * SECOND..46 * SECOND)), "{noise}");
        }
    }

    #[test]
    fn utterances_are_cut_in_the_pauses_and_lose_nothing_between_them() {
        let mut samples = audio(30, 0.001, 0..30);
        for pause in [5, 12, 13, 20, 29] {
            samples[pause * SECOND..pause * SECOND + SECOND / 2].fill(0.001);
        }
        let utterances = utterances(&samples);
        let starts: Vec<f64> = utterances.iter().map(|u| u.start as f64 / SECOND as f64).collect();
        // The words between 12.5 and 13 s, and after 29.5 s, are too few to stand alone.
        assert_eq!(starts.len(), 4, "{starts:?}");
        for (start, expected) in starts.iter().zip([0.0, 5.2, 12.2, 20.2]) {
            assert!((start - expected).abs() < 0.1, "{starts:?}");
        }
        assert!(utterances.windows(2).all(|pair| pair[0].end == pair[1].start));
        assert_eq!(utterances.last().unwrap().end, samples.len());
    }

    #[test]
    fn the_talk_is_found_inside_the_silence_around_it() {
        let mut samples = audio(12, 0.001, 5..9);
        samples[2 * SECOND..2 * SECOND + 400].fill(0.9);
        let talk = talk(&samples);
        assert!(talk.start.abs_diff(5 * SECOND) < SECOND / 5, "{talk:?}");
        assert!(talk.end.abs_diff(9 * SECOND) < SECOND / 5, "{talk:?}");
    }

    #[test]
    fn a_quiet_voice_is_speech() {
        let samples: Vec<f32> = audio(20, 0.001, 5..10).iter().map(|s| s * 0.03).collect();
        assert_eq!(spoken_ranges(&samples, SECOND).last(), Some(&(4 * SECOND..11 * SECOND)));
    }

    #[test]
    fn a_click_is_not_speech() {
        let mut samples = vec![0.0; 10 * SECOND];
        samples[5 * SECOND..5 * SECOND + 400].fill(0.9);
        assert!(spoken_ranges(&samples, SECOND).is_empty());
    }

    #[test]
    fn talk_that_runs_to_the_end_is_kept_to_the_last_sample() {
        let samples = &audio(10, 0.001, 8..10)[..9 * SECOND + 700];
        assert_eq!(spoken_ranges(samples, SECOND).last(), Some(&(7 * SECOND..samples.len())));
    }
}
