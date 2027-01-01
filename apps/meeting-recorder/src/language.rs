//! Finds the utterances in English, which the model for Japanese leaves out or mishears.

use std::path::Path;

use anyhow::{Context, Result};
use candle_core::{D, Device, IndexOp, Tensor};
use candle_transformers::models::whisper::{self, Config, audio, quantized_model};
use serde::{Deserialize, Serialize};

use crate::track::SAMPLE_RATE;
use crate::transcript::Segment;

pub const LANGUAGE_MODEL: &str = "model-tiny-q80.gguf";

/// What the user says about the language of a meeting.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Spoken {
    /// Every utterance is in the language that it sounds like.
    #[default]
    Auto,
    Japanese,
    English,
}

/// How likely an utterance is in each language, 0 to 1. The rest goes to other languages.
#[derive(Clone, Copy, Debug)]
pub struct Likely {
    pub japanese: f32,
    pub english: f32,
}

/// Marks the utterances that are in English. `hear` judges the sound of one, which takes a third of a
/// second on a slow PC, so a meeting in Japanese gets by with few of them.
pub fn mark_english(
    segments: &mut [Segment],
    mut hear: impl FnMut(&Segment) -> Result<Likely>,
) -> Result<()> {
    /// Coughs and laughter sound like English for a moment.
    const MIN_SECONDS: f64 = 1.5;
    const CLEARLY: f32 = 0.8;
    /// One may be a name or a mistake, and the model for English is a large download.
    const ENOUGH: usize = 2;

    let mut heard: Vec<Option<Likely>> = vec![None; segments.len()];
    let mut clear = 0;
    for (segment, heard) in segments.iter().zip(&mut heard) {
        if clear < ENOUGH && japanese_per_second(segment) < 3.0 && segment.end - segment.start >= MIN_SECONDS
        {
            let likely = hear(segment)?;
            clear += usize::from(likely.english > CLEARLY);
            *heard = Some(likely);
        }
    }
    if clear < ENOUGH {
        return Ok(());
    }
    for (segment, heard) in segments.iter_mut().zip(heard) {
        let likely = match heard {
            Some(likely) => likely,
            None if is_surely_japanese(segment) => continue,
            None => hear(segment)?,
        };
        segment.unread = likely.english > likely.japanese;
    }
    Ok(())
}

fn japanese_per_second(segment: &Segment) -> f64 {
    let is_japanese = |c: &char| matches!(c, '\u{3041}'..='\u{30ff}' | '\u{4e00}'..='\u{9fff}');
    segment.text.chars().filter(is_japanese).count() as f64 / (segment.end - segment.start).max(0.1)
}

/// The model writes English as nothing, or as a few words in katakana. It only writes fluent Japanese
/// for a sentence in Japanese.
fn is_surely_japanese(segment: &Segment) -> bool {
    let is_native = |c: &char| matches!(c, '\u{3041}'..='\u{309f}' | '\u{4e00}'..='\u{9fff}');
    let seconds = segment.end - segment.start;
    seconds >= 2.0 && segment.text.chars().filter(is_native).count() as f64 / seconds >= 4.0
}

/// Whisper tiny, which is used for nothing but the language.
pub struct Detector {
    model: quantized_model::Whisper,
    config: Config,
    filters: Vec<f32>,
}

impl Detector {
    pub fn load(path: &Path) -> Result<Self> {
        let config = Config {
            num_mel_bins: MELS,
            max_source_positions: 1500,
            d_model: 384,
            encoder_attention_heads: 6,
            encoder_layers: 4,
            vocab_size: 51865,
            max_target_positions: 448,
            decoder_attention_heads: 6,
            decoder_layers: 4,
            suppress_tokens: Vec::new(),
        };
        let weights = quantized_model::VarBuilder::from_gguf(path, &Device::Cpu)
            .with_context(|| format!("cannot read {}", path.display()))?;
        let model = quantized_model::Whisper::load(&weights, config.clone())?;
        Ok(Self { model, config, filters: mel_filters() })
    }

    pub fn hear(&mut self, samples: &[f32]) -> Result<Likely> {
        /// The model knows 30 seconds. With less, it is faster and errs as rarely.
        const LENGTHS: [usize; 2] = [5 * SAMPLE_RATE as usize, 10 * SAMPLE_RATE as usize];
        const START: u32 = 50258;
        /// The tokens of the languages follow: English first, Japanese eighth.
        const LANGUAGES: (usize, usize) = (START as usize + 1, 99);

        let length = LENGTHS[usize::from(samples.len() > LENGTHS[0])];
        let mut samples = samples[..samples.len().min(length)].to_vec();
        samples.resize(length, 0.0);
        let mel = audio::pcm_to_mel(&self.config, &samples, &self.filters);
        let shape = (1, MELS, mel.len() / MELS);
        let mel = Tensor::from_vec(mel, shape, &Device::Cpu)?.narrow(2, 0, length / whisper::HOP_LENGTH)?;
        let sound = self.model.encoder.forward(&mel, true)?;
        let start = Tensor::new(&[[START]], &Device::Cpu)?;
        let next = self.model.decoder.forward(&start, &sound, true)?;
        let next = self.model.decoder.final_linear(&next)?.i((0, 0))?;
        let languages = next.narrow(0, LANGUAGES.0, LANGUAGES.1)?;
        let likely = candle_nn::ops::softmax(&languages, D::Minus1)?.to_vec1::<f32>()?;
        Ok(Likely { english: likely[0], japanese: likely[7] })
    }
}

const MELS: usize = 80;

/// The filters that Whisper was trained with: triangles of equal area on the mel scale of Slaney, over the
/// frequencies of a Fourier transform. By bands, then by frequencies.
fn mel_filters() -> Vec<f32> {
    const FREQUENCIES: usize = whisper::N_FFT / 2 + 1;
    const STEP: f64 = SAMPLE_RATE as f64 / whisper::N_FFT as f64;
    /// The scale is linear up to here, and logarithmic from here on.
    const KNEE: (f64, f64) = (15.0, 1000.0);
    let growth = 6.4f64.ln() / 27.0;
    let hertz = |mel: f64| match mel {
        mel if mel < KNEE.0 => mel * KNEE.1 / KNEE.0,
        mel => KNEE.1 * ((mel - KNEE.0) * growth).exp(),
    };
    let highest = KNEE.0 + (SAMPLE_RATE as f64 / 2.0 / KNEE.1).ln() / growth;
    let corner = |i: usize| hertz(highest * i as f64 / (MELS + 1) as f64);
    (0..MELS)
        .flat_map(|band| {
            let (low, middle, high) = (corner(band), corner(band + 1), corner(band + 2));
            (0..FREQUENCIES).map(move |i| {
                let frequency = i as f64 * STEP;
                let rise = (frequency - low) / (middle - low);
                let fall = (high - frequency) / (high - middle);
                (rise.min(fall).max(0.0) * 2.0 / (high - low)) as f32
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::folder::Source;

    fn segment(at: f64, seconds: f64, text: &str) -> Segment {
        Segment {
            source: Source::Mic,
            start: at,
            end: at + seconds,
            speaker: None,
            text: text.into(),
            unread: false,
        }
    }

    const ENGLISH: Likely = Likely { japanese: 0.01, english: 0.9 };
    const JAPANESE: Likely = Likely { japanese: 0.9, english: 0.01 };

    /// Which segments are marked, and how many were listened to. Those that start at or after `english`
    /// sound English.
    fn marked(mut segments: Vec<Segment>, english: f64) -> (Vec<bool>, usize) {
        let mut listened = 0;
        mark_english(&mut segments, |segment| {
            listened += 1;
            Ok(if segment.start >= english { ENGLISH } else { JAPANESE })
        })
        .unwrap();
        (segments.iter().map(|segment| segment.unread).collect(), listened)
    }

    const FLUENT: &str = "来週の火曜日までに見積もりを送ります。";

    #[test]
    fn a_meeting_in_japanese_is_hardly_listened_to() {
        let segments = vec![segment(0.0, 3.0, FLUENT), segment(3.0, 0.5, "はい"), segment(4.0, 3.0, "うん")];
        assert_eq!(marked(segments, 9.0), (vec![false; 3], 1));
    }

    #[test]
    fn one_english_utterance_is_not_enough() {
        let segments = vec![segment(0.0, 3.0, FLUENT), segment(3.0, 3.0, ""), segment(6.0, 0.5, "はい")];
        assert_eq!(marked(segments, 3.0).0, [false; 3]);
    }

    #[test]
    fn short_and_misheard_utterances_are_found_once_there_is_english() {
        let segments = vec![
            segment(0.0, 3.0, FLUENT),
            segment(3.0, 3.0, ""),
            segment(6.0, 0.5, "いや"),
            segment(7.0, 2.0, "アイナウイザンライフ"),
            segment(9.0, 2.0, ""),
        ];
        assert_eq!(marked(segments, 3.0).0, [false, true, true, true, true]);
    }

    #[test]
    fn the_filters_are_those_of_whisper() {
        let filters = mel_filters();
        // From the file that comes with Whisper.
        for (band, frequency, weight) in
            [(0, 1, 0.024_862_59), (40, 43, 0.014_735_566), (79, 195, 0.002_243_8)]
        {
            let filter = filters[band * 201 + frequency];
            assert!((filter - weight).abs() < 1e-6, "{band} {frequency} {filter}");
        }
    }
}
