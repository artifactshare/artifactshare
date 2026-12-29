//! Removes the other side's voice from the microphone, where it lands when the user listens on
//! speakers. Otherwise the transcript has the same words twice, once as the user's own.

use std::collections::VecDeque;

use anyhow::Result;
use sonora::config::{EchoCanceller, EchoCanceller3Config};
use sonora::{AudioProcessing, Config, StreamConfig};

use crate::track::SAMPLE_RATE;

/// The canceller works on 10 ms at a time.
const FRAME: usize = SAMPLE_RATE as usize / FRAMES_PER_SECOND;
const FRAMES_PER_SECOND: usize = 100;
/// The canceller expects an echo to come after its sound, but the clocks of the two recordings may
/// disagree by some milliseconds. The microphone is fed this much later (100 ms).
const LEAD_FRAMES: usize = 10;
/// The strong canceller lets the user's voice pass at more than this share of its level,
const MIN_VOICE_SHARE: f32 = 0.08;
/// and the voice is this much louder than what is left when nobody talks,
const ABOVE_NOISE: f32 = 4.0;
/// which is the quietest frame of the last 3 seconds.
const NOISE_FRAMES: usize = 300;
/// This many frames around one that must hold a voice for it to be kept (200 ms on each side),
/// and how many of them.
const NEIGHBOURS: usize = 20;
const MIN_VOICE_FRAMES: usize = 5;

/// What the two cancellers make of one frame.
struct Pair {
    strong: [f32; FRAME],
    gentle: [f32; FRAME],
    voice: bool,
}

/// Cleans `mic` in place.
///
/// Two cancellers run side by side. The strong one removes the echo almost completely, but also
/// takes words away when both sides talk at once. So it only decides when the user speaks, and the
/// sound comes from the gentle one, which leaves the user's voice as it is and some echo below it.
/// In between, the strong one leaves the background noise, by which speech is told from silence.
///
/// `progress` hears the finished share, 0 to 1, once for each second of sound.
pub fn remove(mic: &mut [f32], system: &[f32], mut progress: impl FnMut(f64) -> Result<()>) -> Result<()> {
    let (mut strong, mut gentle) = (canceller(strong_config()), canceller(gentle_config()));
    let silence = [0.0; FRAME];
    let mut waiting: VecDeque<Pair> = VecDeque::new();
    let mut levels: VecDeque<f32> = VecDeque::new();
    let frames = mic.len() / FRAME;
    // The gentle output is written back `NEIGHBOURS` frames after it was read.
    let steps = frames + LEAD_FRAMES + NEIGHBOURS;
    for i in 0..steps {
        if i % FRAMES_PER_SECOND == 0 {
            progress(i as f64 / steps as f64)?;
        }
        let far = system.as_chunks().0.get(i).unwrap_or(&silence);
        let near = i.checked_sub(LEAD_FRAMES).and_then(|i| mic.as_chunks().0.get(i)).unwrap_or(&silence);
        let (strong, gentle) = (cancel(&mut strong, far, near), cancel(&mut gentle, far, near));
        if i < LEAD_FRAMES {
            continue;
        }
        let loudness = level(&strong);
        levels.push_back(loudness);
        if levels.len() > NOISE_FRAMES {
            levels.pop_front();
        }
        let noise = levels.iter().copied().fold(f32::INFINITY, f32::min);
        let voice = loudness > MIN_VOICE_SHARE * level(&gentle) && loudness > ABOVE_NOISE * noise;
        waiting.push_back(Pair { strong, gentle, voice });
        let Some(at) = (i - LEAD_FRAMES).checked_sub(NEIGHBOURS) else { continue };
        let speaks = waiting.iter().filter(|pair| pair.voice).count() >= MIN_VOICE_FRAMES;
        let pair = &waiting[waiting.len() - 1 - NEIGHBOURS];
        let sound = if speaks { &pair.gentle } else { &pair.strong };
        mic[at * FRAME..(at + 1) * FRAME].copy_from_slice(sound);
        if waiting.len() > 2 * NEIGHBOURS {
            waiting.pop_front();
        }
    }
    Ok(())
}

fn canceller(tuning: EchoCanceller3Config) -> AudioProcessing {
    let config = Config { echo_canceller: Some(EchoCanceller::default()), ..Default::default() };
    let stream = StreamConfig::new(SAMPLE_RATE, 1);
    AudioProcessing::builder()
        .config(config)
        .echo_canceller3_config(tuning)
        .capture_config(stream)
        .render_config(stream)
        .build()
}

fn strong_config() -> EchoCanceller3Config {
    EchoCanceller3Config::default()
}

/// Subtracts the echo it can predict and suppresses nothing after that.
fn gentle_config() -> EchoCanceller3Config {
    const NEVER: f32 = 1e6;
    let mut config = EchoCanceller3Config::default();
    for tuning in [&mut config.suppressor.normal_tuning, &mut config.suppressor.nearend_tuning] {
        for mask in [&mut tuning.mask_lf, &mut tuning.mask_hf] {
            mask.enr_transparent *= NEVER;
            mask.enr_suppress *= NEVER;
            mask.emr_transparent *= NEVER;
        }
    }
    config
}

fn cancel(canceller: &mut AudioProcessing, far: &[f32; FRAME], near: &[f32; FRAME]) -> [f32; FRAME] {
    let mut out = [0.0; FRAME];
    canceller.process_render_f32(&[far], &mut [&mut out]).expect("the frame has the size it asked for");
    canceller.process_capture_f32(&[near], &mut [&mut out]).expect("the frame has the size it asked for");
    out
}

fn level(frame: &[f32; FRAME]) -> f32 {
    (frame.iter().map(|s| s * s).sum::<f32>() / FRAME as f32).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::track::read_wav;

    const SECOND: usize = SAMPLE_RATE as usize;

    fn sample(name: &str) -> Vec<f32> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("samples").join(name);
        // The first seconds of the remote sample are very quiet.
        read_wav(&path).unwrap()[18 * SECOND..38 * SECOND].to_vec()
    }

    fn power(samples: &[f32]) -> f32 {
        samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32
    }

    #[test]
    fn the_other_side_disappears_from_the_microphone() {
        let system = sample("remote.wav");
        for delay in [0, SECOND / 20, SECOND / 5] {
            let mut mic = vec![0.0; system.len()];
            for (i, sample) in system[..system.len() - delay].iter().enumerate() {
                mic[i + delay] += 0.3 * sample;
            }
            let before = power(&mic[5 * SECOND..]);
            remove(&mut mic, &system, |_| Ok(())).unwrap();
            assert!(power(&mic[5 * SECOND..]) < before / 1000.0, "{delay}");
        }
    }

    #[test]
    fn a_microphone_without_echo_keeps_the_voice_even_when_both_talk() {
        let before = sample("mic.wav");
        for system in [vec![0.0; before.len()], sample("remote.wav")] {
            for volume in [1.0, 0.02] {
                let mut mic: Vec<f32> = before.iter().map(|s| s * volume).collect();
                let original = power(&mic);
                remove(&mut mic, &system, |_| Ok(())).unwrap();
                let kept = power(&mic) / original;
                assert!((0.7..1.1).contains(&kept), "{kept} at {volume}");
            }
        }
    }
}
