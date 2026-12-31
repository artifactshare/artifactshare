//! A 16 kHz mono WAV file that grows while the meeting runs.

use std::fs::File;
use std::io::{self, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::Path;

pub const SAMPLE_RATE: u32 = 16_000;

pub(crate) const HEADER_BYTES: u64 = 44;

/// Packets this close to the end of the track are treated as contiguous. Capture timestamps
/// jitter, and padding every small difference would insert clicks.
const JITTER_FRAMES: u64 = SAMPLE_RATE as u64 / 10;

pub struct Track {
    file: BufWriter<File>,
    frames: u64,
    last_was_silence: bool,
    first_audio: Option<u64>,
    gaps: u64,
    silent_frames: u64,
    peak: f32,
}

#[derive(serde::Serialize, serde::Deserialize, Debug, PartialEq)]
pub struct TrackStats {
    pub seconds: f64,
    /// When the device delivered its first audio. The gaps are counted from here.
    pub first_audio_seconds: Option<f64>,
    /// How many times the device delivered nothing and silence was written instead.
    pub gaps: u64,
    pub gap_seconds: f64,
    pub peak: f32,
}

impl Track {
    pub fn create(path: &Path) -> io::Result<Self> {
        let mut file = BufWriter::new(File::create(path)?);
        file.write_all(&header(0))?;
        Ok(Self {
            file,
            frames: 0,
            last_was_silence: false,
            first_audio: None,
            gaps: 0,
            silent_frames: 0,
            peak: 0.0,
        })
    }

    /// Appends samples captured at frame `at`, counted from the start of the recording.
    pub fn put(&mut self, at: u64, samples: &[f32]) -> io::Result<()> {
        if at > self.frames + JITTER_FRAMES {
            self.pad_to(at)?;
        }
        let late = self.frames.saturating_sub(at);
        let skip = if late > JITTER_FRAMES { (late as usize).min(samples.len()) } else { 0 };
        let samples = &samples[skip..];
        if samples.is_empty() {
            return Ok(());
        }
        self.first_audio.get_or_insert(self.frames);
        for sample in samples {
            self.peak = self.peak.max(sample.abs());
            self.file.write_all(&((sample.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes())?;
        }
        self.frames += samples.len() as u64;
        self.last_was_silence = false;
        Ok(())
    }

    /// Fills the track with silence up to `frame`.
    pub fn pad_to(&mut self, frame: u64) -> io::Result<()> {
        let missing = frame.saturating_sub(self.frames);
        if missing == 0 {
            return Ok(());
        }
        io::copy(&mut io::Read::take(io::repeat(0), missing * 2), &mut self.file)?;
        self.frames += missing;
        if self.first_audio.is_some() {
            self.gaps += u64::from(!self.last_was_silence);
            self.silent_frames += missing;
            self.last_was_silence = true;
        }
        Ok(())
    }

    /// Hands the audio so far to the operating system, where other programs can read it.
    pub fn flush(&mut self) -> io::Result<()> {
        self.file.flush()
    }

    /// Writes the current length into the header, so that a crash leaves a playable file.
    pub fn checkpoint(&mut self) -> io::Result<()> {
        self.file.flush()?;
        let file = self.file.get_mut();
        file.seek(SeekFrom::Start(0))?;
        file.write_all(&header(self.frames))?;
        file.seek(SeekFrom::End(0))?;
        file.sync_data()
    }

    /// Fills the track up to its end. The last packet rarely lands exactly there, so only a longer
    /// stretch is a gap.
    pub fn pad_end(&mut self, end: u64) -> io::Result<()> {
        if end > self.frames + JITTER_FRAMES { self.pad_to(end) } else { Ok(()) }
    }

    pub fn finish(mut self) -> io::Result<TrackStats> {
        self.checkpoint()?;
        let seconds = |frames: u64| frames as f64 / SAMPLE_RATE as f64;
        Ok(TrackStats {
            seconds: seconds(self.frames),
            first_audio_seconds: self.first_audio.map(seconds),
            gaps: self.gaps,
            gap_seconds: seconds(self.silent_frames),
            peak: self.peak,
        })
    }
}

pub(crate) fn header(frames: u64) -> [u8; HEADER_BYTES as usize] {
    let data = (frames * 2).min(u32::MAX as u64 - 36) as u32;
    let mut h = [0; HEADER_BYTES as usize];
    h[0..4].copy_from_slice(b"RIFF");
    h[4..8].copy_from_slice(&(36 + data).to_le_bytes());
    h[8..16].copy_from_slice(b"WAVEfmt ");
    h[16..20].copy_from_slice(&16u32.to_le_bytes());
    h[20..22].copy_from_slice(&1u16.to_le_bytes());
    h[22..24].copy_from_slice(&1u16.to_le_bytes());
    h[24..28].copy_from_slice(&SAMPLE_RATE.to_le_bytes());
    h[28..32].copy_from_slice(&(SAMPLE_RATE * 2).to_le_bytes());
    h[32..34].copy_from_slice(&2u16.to_le_bytes());
    h[34..36].copy_from_slice(&16u16.to_le_bytes());
    h[36..40].copy_from_slice(b"data");
    h[40..44].copy_from_slice(&data.to_le_bytes());
    h
}

pub fn write_wav(path: &Path, samples: &[f32]) -> io::Result<()> {
    let mut track = Track::create(path)?;
    track.put(0, samples)?;
    track.finish()?;
    Ok(())
}

/// Makes a file whose recorder died complete again: the header gets the length of the audio that
/// reached the disk.
pub fn repair(path: &Path) -> anyhow::Result<TrackStats> {
    let mut file = File::options().read(true).write(true).open(path)?;
    let frames = file.metadata()?.len().saturating_sub(HEADER_BYTES) / 2;
    file.set_len(HEADER_BYTES + frames * 2)?;
    file.write_all(&header(frames))?;
    file.sync_data()?;
    let samples = read_wav(path)?;
    let first_audio = samples.iter().position(|s| *s != 0.0);
    Ok(TrackStats {
        seconds: frames as f64 / SAMPLE_RATE as f64,
        first_audio_seconds: first_audio.map(|at| at as f64 / SAMPLE_RATE as f64),
        gaps: 0,
        gap_seconds: 0.0,
        peak: samples.iter().fold(0.0, |peak, s| s.abs().max(peak)),
    })
}

/// Seconds of audio in a file that may still be growing, and the level of its last tenth of a
/// second (root mean square, 0 to 1).
pub fn length_and_level(path: &Path) -> io::Result<(f64, f32)> {
    const TAIL: u64 = SAMPLE_RATE as u64 / 10;
    let mut file = File::open(path)?;
    let frames = file.metadata()?.len().saturating_sub(HEADER_BYTES) / 2;
    file.seek(SeekFrom::Start(HEADER_BYTES + frames.saturating_sub(TAIL) * 2))?;
    let mut bytes = Vec::new();
    io::Read::take(file, TAIL * 2).read_to_end(&mut bytes)?;
    let samples = bytes.as_chunks().0;
    let power: f32 = samples.iter().map(|b| (i16::from_le_bytes(*b) as f32 / 32768.0).powi(2)).sum();
    Ok((frames as f64 / SAMPLE_RATE as f64, (power / samples.len().max(1) as f32).sqrt()))
}

/// Reads a WAV file written by [`Track`], or any 16 kHz mono 16-bit file with a plain header.
pub fn read_wav(path: &Path) -> anyhow::Result<Vec<f32>> {
    let bytes = std::fs::read(path)?;
    anyhow::ensure!(
        bytes.len() as u64 >= HEADER_BYTES && bytes[8..36] == header(0)[8..36],
        "{} is not a 16 kHz mono 16-bit WAV file",
        path.display()
    );
    Ok(bytes[HEADER_BYTES as usize..]
        .as_chunks()
        .0
        .iter()
        .map(|b| i16::from_le_bytes(*b) as f32 / 32768.0)
        .collect())
}

/// Cuts audio into pieces of at most `MAX_PIECE` samples, at the quietest moment available.
///
/// The final speech model drops whole sentences from longer audio: on 207 seconds of joined
/// Japanese utterances it lost 22% of the characters in one pass and 0.6% one utterance at a time.
pub fn split_at_quiet_moments(samples: &[f32]) -> Vec<&[f32]> {
    const MAX_PIECE: usize = 25 * SAMPLE_RATE as usize;
    const MIN_PIECE: usize = 8 * SAMPLE_RATE as usize;
    const WINDOW: usize = SAMPLE_RATE as usize * 3 / 10;

    let energy = |window: &[f32]| window.iter().map(|s| s * s).sum::<f32>();
    let mut pieces = Vec::new();
    let mut rest = samples;
    while rest.len() > MAX_PIECE {
        let cut = (MIN_PIECE..MAX_PIECE - WINDOW)
            .step_by(WINDOW / 4)
            .min_by(|a, b| energy(&rest[*a..a + WINDOW]).total_cmp(&energy(&rest[*b..b + WINDOW])))
            .expect("the search range is not empty")
            + WINDOW / 2;
        let (piece, tail) = rest.split_at(cut);
        pieces.push(piece);
        rest = tail;
    }
    pieces.push(rest);
    pieces
}

/// Streaming windowed-sinc sample rate conversion.
pub struct Resampler {
    step: f64,
    cutoff: f64,
    half_width: f64,
    /// Input samples not yet consumed. `position` is measured from the first of them.
    input: Vec<f32>,
    position: f64,
}

impl Resampler {
    const ZERO_CROSSINGS: f64 = 12.0;

    pub fn new(from: u32, to: u32) -> Self {
        let step = from as f64 / to as f64;
        let cutoff = (1.0 / step).min(1.0) * 0.94;
        let half_width = Self::ZERO_CROSSINGS / cutoff;
        // Leading silence lets the first output sample sit at the first input sample.
        let lead = half_width.ceil() as usize;
        Self { step, cutoff, half_width, input: vec![0.0; lead], position: lead as f64 }
    }

    pub fn push(&mut self, samples: &[f32]) -> Vec<f32> {
        if self.step == 1.0 {
            return samples.to_vec();
        }
        self.input.extend_from_slice(samples);
        let mut out = Vec::with_capacity((samples.len() as f64 / self.step) as usize + 1);
        while self.position + self.half_width < self.input.len() as f64 {
            let first = (self.position - self.half_width).ceil() as usize;
            let last = (self.position + self.half_width).floor() as usize;
            let sum: f64 =
                (first..=last).map(|i| self.input[i] as f64 * self.kernel(i as f64 - self.position)).sum();
            out.push(sum as f32);
            self.position += self.step;
        }
        let done = ((self.position - self.half_width).floor() as usize).min(self.input.len());
        self.input.drain(..done);
        self.position -= done as f64;
        out
    }

    fn kernel(&self, x: f64) -> f64 {
        use std::f64::consts::PI;
        let window = 0.5 + 0.5 * (PI * x / self.half_width).cos();
        let t = PI * x * self.cutoff;
        let sinc = if t.abs() < 1e-9 { 1.0 } else { t.sin() / t };
        sinc * window * self.cutoff
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("meeting-recorder-{}-{name}.wav", std::process::id()))
    }

    #[test]
    fn a_silent_stretch_keeps_later_audio_at_its_own_time() {
        let path = temp("gap");
        let mut track = Track::create(&path).unwrap();
        track.put(0, &[0.5; 1600]).unwrap();
        track.put(1650, &[0.5; 1600]).unwrap();
        track.put(32_000, &[0.5; 1600]).unwrap();
        let stats = track.finish().unwrap();
        let audio = read_wav(&path).unwrap();
        std::fs::remove_file(path).unwrap();
        assert_eq!(audio.len(), 33_600);
        assert!(audio[3199] > 0.4 && audio[3200] == 0.0 && audio[31_999] == 0.0 && audio[32_000] > 0.4);
        assert_eq!((stats.first_audio_seconds, stats.gaps), (Some(0.0), 1));
    }

    #[test]
    fn audio_that_arrives_after_its_time_was_filled_is_not_added_twice() {
        let path = temp("late");
        let mut track = Track::create(&path).unwrap();
        track.pad_to(16_000).unwrap();
        track.put(8_000, &[0.5; 16_000]).unwrap();
        let stats = track.finish().unwrap();
        assert_eq!((stats.first_audio_seconds, stats.gaps), (Some(1.0), 0));
        let audio = read_wav(&path).unwrap();
        std::fs::remove_file(path).unwrap();
        assert_eq!(audio.len(), 24_000);
    }

    #[test]
    fn only_a_device_that_stopped_early_leaves_a_gap_at_the_end() {
        for (recorded, gaps) in [(15_954, 0), (8_000, 1)] {
            let path = temp("end");
            let mut track = Track::create(&path).unwrap();
            track.put(0, &vec![0.5; recorded]).unwrap();
            track.pad_end(16_000).unwrap();
            let stats = track.finish().unwrap();
            std::fs::remove_file(path).unwrap();
            assert_eq!(stats.gaps, gaps, "{recorded}");
        }
    }

    #[test]
    fn a_file_is_readable_before_the_recording_ends() {
        let path = temp("crash");
        let mut track = Track::create(&path).unwrap();
        track.put(0, &[0.25; 16_000]).unwrap();
        track.checkpoint().unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()), 32_000);
        assert_eq!(read_wav(&path).unwrap().len(), 16_000);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn long_audio_is_cut_in_the_pauses() {
        let second = SAMPLE_RATE as usize;
        let mut audio = vec![0.3; 60 * second];
        audio[14 * second..15 * second].fill(0.0);
        audio[33 * second..34 * second].fill(0.0);
        let pieces = split_at_quiet_moments(&audio);
        let mut end = 0;
        let ends: Vec<f64> = pieces
            .iter()
            .map(|p| {
                end += p.len();
                end as f64 / second as f64
            })
            .collect();
        assert!((14.0..15.0).contains(&ends[0]) && (33.0..34.0).contains(&ends[1]), "{ends:?}");
        assert!(pieces.iter().all(|p| p.len() <= 25 * second));
        assert_eq!(pieces.concat(), audio);
    }

    fn tone_level_after_resampling(rate: u32, hz: f64) -> (usize, f64) {
        let input: Vec<f32> =
            (0..rate).map(|i| (i as f64 * hz * std::f64::consts::TAU / rate as f64).sin() as f32).collect();
        let mut resampler = Resampler::new(rate, SAMPLE_RATE);
        let out: Vec<f32> = input.chunks(441).flat_map(|c| resampler.push(c)).collect();
        let middle = &out[2000..14_000];
        let power = middle.iter().map(|s| (*s as f64).powi(2)).sum::<f64>() / middle.len() as f64;
        (out.len(), (power * 2.0).sqrt())
    }

    #[test]
    fn resampling_keeps_speech_and_removes_what_16_khz_cannot_hold() {
        for rate in [44_100, 48_000] {
            let (len, speech) = tone_level_after_resampling(rate, 1_000.0);
            assert!((len as i64 - 16_000).abs() < 40, "{rate}: {len}");
            assert!((speech - 1.0).abs() < 0.02, "{rate}: {speech}");
            let (_, too_high) = tone_level_after_resampling(rate, 12_000.0);
            assert!(too_high < 0.01, "{rate}: {too_high}");
        }
    }
}
