//! Records the microphone and the system audio at the same time.
//!
//! Opening an output device for input makes cpal capture what that device plays: WASAPI loopback
//! on Windows, a Core Audio process tap on macOS 14.6 and later. Neither needs a virtual device or
//! screen recording permission.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample, StreamInstant};

use crate::folder::{Recording, RecordingFolder, Source, SourceReport};
use crate::track::{Resampler, SAMPLE_RATE, Track};

/// Silence is written only this far behind the clock, so that a late packet still finds its place.
const SETTLE: Duration = Duration::from_secs(1);
const CHECKPOINT: Duration = Duration::from_secs(5);
/// How often new audio reaches the files, where the app reads the levels, and how often a request
/// to stop is noticed.
const FLUSH: Duration = Duration::from_millis(200);
const DEVICE_POLL: Duration = Duration::from_secs(2);

/// Mono samples at the device rate, with the time of the first one since the recording started.
struct Packet {
    at: Duration,
    samples: Vec<f32>,
}

struct OpenDevice {
    id: String,
    failed: Arc<AtomicBool>,
    resampler: Resampler,
    packets: mpsc::Receiver<Packet>,
    _stream: cpal::Stream,
}

struct Recorder {
    source: Source,
    track: Track,
    device: Option<OpenDevice>,
    devices: Vec<String>,
    errors: Vec<String>,
}

/// Records until someone asks the folder to stop, or for `limit`.
pub fn record(folder: &RecordingFolder, limit: Option<Duration>) -> Result<Recording> {
    let session = folder.start()?;
    let host = cpal::default_host();
    let start = Instant::now();
    let mut mic = Recorder::new(Source::Mic, folder)?;
    let mut system = Recorder::new(Source::System, folder)?;
    let mut next_poll = Duration::ZERO;
    let mut next_flush = FLUSH;
    let mut next_checkpoint = CHECKPOINT;
    let end = loop {
        let now = start.elapsed();
        if let Some(limit) = limit.filter(|limit| now >= *limit) {
            break limit;
        }
        if now >= next_flush && folder.stop_requested() {
            break now;
        }
        for recorder in [&mut mic, &mut system] {
            if now >= next_poll {
                recorder.follow_default_device(&host, start);
            }
            recorder.write_pending()?;
            recorder.track.pad_to(frame_at(now.saturating_sub(SETTLE)))?;
            if now >= next_checkpoint {
                recorder.track.checkpoint()?;
            } else if now >= next_flush {
                recorder.track.flush()?;
            }
        }
        for (next, period) in
            [(&mut next_poll, DEVICE_POLL), (&mut next_flush, FLUSH), (&mut next_checkpoint, CHECKPOINT)]
        {
            if now >= *next {
                *next = now + period;
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let recording = Recording { interrupted: false, mic: mic.finish(end)?, system: system.finish(end)? };
    session.finish(&recording)?;
    Ok(recording)
}

impl Recorder {
    fn new(source: Source, folder: &RecordingFolder) -> Result<Self> {
        let path = folder.audio(source);
        let track = Track::create(&path).with_context(|| format!("cannot write {}", path.display()))?;
        Ok(Self { source, track, device: None, devices: Vec::new(), errors: Vec::new() })
    }

    fn follow_default_device(&mut self, host: &cpal::Host, start: Instant) {
        let default = match self.source {
            Source::Mic => host.default_input_device(),
            Source::System => host.default_output_device(),
        };
        let Some(device) = default else {
            self.device = None;
            self.note_error(anyhow!("no default device"));
            return;
        };
        let id = device.id().map_or_else(|_| name_of(&device), |id| id.to_string());
        if self.device.as_ref().is_some_and(|d| d.id == id && !d.failed.load(Ordering::Relaxed)) {
            return;
        }
        self.device = None;
        match OpenDevice::open(&device, id, self.source, start) {
            Ok(open) => {
                self.device = Some(open);
                self.devices.push(name_of(&device));
            }
            Err(e) => self.note_error(e),
        }
    }

    fn note_error(&mut self, error: anyhow::Error) {
        let text = format!("{error:#}");
        if self.errors.last() != Some(&text) {
            eprintln!("{text}");
            self.errors.push(text);
        }
    }

    fn write_pending(&mut self) -> Result<()> {
        let Some(device) = &mut self.device else { return Ok(()) };
        while let Ok(packet) = device.packets.try_recv() {
            let samples = device.resampler.push(&packet.samples);
            self.track.put(frame_at(packet.at), &samples)?;
        }
        Ok(())
    }

    fn finish(mut self, end: Duration) -> Result<SourceReport> {
        self.write_pending()?;
        self.track.pad_end(frame_at(end))?;
        Ok(SourceReport { devices: self.devices, errors: self.errors, track: self.track.finish()? })
    }
}

impl OpenDevice {
    fn open(device: &cpal::Device, id: String, source: Source, start: Instant) -> Result<Self> {
        let name = name_of(device);
        let config = match source {
            Source::Mic => device.default_input_config(),
            Source::System => device.default_output_config(),
        }
        .with_context(|| format!("cannot read the format of {name}"))?;
        let (tx, packets) = mpsc::channel();
        let failed = Arc::new(AtomicBool::new(false));
        let stream = match config.sample_format() {
            SampleFormat::F32 => stream::<f32>(device, &config, start, tx, failed.clone()),
            SampleFormat::I16 => stream::<i16>(device, &config, start, tx, failed.clone()),
            SampleFormat::I24 => stream::<cpal::I24>(device, &config, start, tx, failed.clone()),
            SampleFormat::I32 => stream::<i32>(device, &config, start, tx, failed.clone()),
            other => Err(anyhow!("unsupported sample format {other}")),
        }
        .with_context(|| format!("cannot capture from {name}"))?;
        stream.play().with_context(|| format!("cannot start {name}"))?;
        Ok(Self {
            id,
            failed,
            resampler: Resampler::new(config.sample_rate(), SAMPLE_RATE),
            packets,
            _stream: stream,
        })
    }
}

fn stream<T>(
    device: &cpal::Device,
    config: &cpal::SupportedStreamConfig,
    start: Instant,
    tx: mpsc::Sender<Packet>,
    failed: Arc<AtomicBool>,
) -> Result<cpal::Stream>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let channels = config.channels().max(1) as usize;
    let rate = config.sample_rate() as f64;
    let mut first: Option<(StreamInstant, Duration)> = None;
    let on_data = move |data: &[T], info: &cpal::InputCallbackInfo| {
        let samples: Vec<f32> = data
            .chunks_exact(channels)
            .map(|frame| frame.iter().map(|s| s.to_sample::<f32>()).sum::<f32>() / channels as f32)
            .collect();
        // The device clock spaces the packets. Arrival times would turn a busy CPU into gaps.
        let captured = info.timestamp().capture;
        let (first_captured, first_at) = *first.get_or_insert_with(|| {
            let length = Duration::from_secs_f64(samples.len() as f64 / rate);
            (captured, start.elapsed().saturating_sub(length))
        });
        let at = first_at + captured.duration_since(&first_captured).unwrap_or_default();
        let _ = tx.send(Packet { at, samples });
    };
    let on_error = move |e| {
        eprintln!("audio device error: {e}");
        failed.store(true, Ordering::Relaxed);
    };
    Ok(device.build_input_stream(&config.config(), on_data, on_error, None)?)
}

/// Plays 16 kHz mono audio in a loop on the default output until the stream is dropped.
pub fn play_loop(samples: &[f32]) -> Result<cpal::Stream> {
    let device = cpal::default_host().default_output_device().context("no default output device")?;
    let config = device.default_output_config()?;
    anyhow::ensure!(
        config.sample_format() == SampleFormat::F32,
        "cannot play audio in the {} format",
        config.sample_format()
    );
    let channels = config.channels().max(1) as usize;
    let mut audio = Resampler::new(SAMPLE_RATE, config.sample_rate()).push(samples).into_iter().cycle();
    let on_data = move |data: &mut [f32], _: &cpal::OutputCallbackInfo| {
        for frame in data.chunks_mut(channels) {
            frame.fill(audio.next().unwrap_or(0.0));
        }
    };
    let on_error = |e| eprintln!("playback error: {e}");
    let stream = device.build_output_stream(&config.config(), on_data, on_error, None)?;
    stream.play()?;
    Ok(stream)
}

fn name_of(device: &cpal::Device) -> String {
    device.description().map_or_else(|_| "unknown device".into(), |d| d.name().to_owned())
}

fn frame_at(time: Duration) -> u64 {
    (time.as_secs_f64() * SAMPLE_RATE as f64) as u64
}
