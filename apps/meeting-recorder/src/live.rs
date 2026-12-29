//! Transcribes two streams in real time with one shared model, through the C API of
//! NVIDIA NeMo-Speech.cpp 0.3.1.

use std::ffi::{CStr, CString, c_char};
use std::path::Path;
use std::ptr;
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use libloading::Library;
use serde::Serialize;

use crate::speech::SpeechDetector;
use crate::track::SAMPLE_RATE;

/// The model sees this many 80 ms frames after the current one.
const RIGHT_CONTEXT: i32 = 13;
pub const CHUNK: usize = 1280 * (RIGHT_CONTEXT as usize + 1);
/// Length of one entry in the figures that show how a measurement developed.
pub const PERIOD: Duration = Duration::from_secs(30);

#[derive(Serialize, Debug)]
pub struct LiveReport {
    pub load_seconds: f64,
    pub streams: Vec<StreamReport>,
    /// For each stream, the share of the audio that held speech and went to the model.
    pub transcribed_share: Vec<f64>,
    /// The longest lag of any stream in each [`PERIOD`].
    pub lag_max_by_period: Vec<f64>,
}

/// Lag is the time from the end of a spoken chunk to its text.
#[derive(Serialize, Debug, PartialEq)]
pub struct StreamReport {
    pub updates: usize,
    pub lag_p50: f64,
    pub lag_p95: f64,
    pub lag_max: f64,
    pub lag_at_end: f64,
    pub transcript: String,
}

impl StreamReport {
    pub fn new(updates: usize, mut lags: Vec<f64>, transcript: String) -> Result<Self> {
        let lag_at_end = *lags.last().context("no text arrived")?;
        lags.sort_by(f64::total_cmp);
        let percentile = |p: usize| lags[(lags.len() * p / 100).min(lags.len() - 1)];
        Ok(Self {
            updates,
            lag_p50: percentile(50),
            lag_p95: percentile(95),
            lag_max: percentile(100),
            lag_at_end,
            transcript,
        })
    }
}

pub struct Recognizer {
    api: Api,
    handle: *mut Opaque,
    load_seconds: f64,
}

// The library serves concurrent streams of one recognizer; each stream stays on one thread.
unsafe impl Sync for Recognizer {}

impl Recognizer {
    pub fn load(runtime: &Path, model: &Path, gpu: bool) -> Result<Self> {
        let started = Instant::now();
        let api = Api::load(runtime)?;
        let model = CString::new(model.to_str().context("the model path is not valid UTF-8")?)?;
        let backend = BackendConfig { size: size_of::<BackendConfig>(), gpu: if gpu { 0 } else { -1 } };
        let model = ModelConfig { size: size_of::<ModelConfig>(), path: model.as_ptr(), name: ptr::null() };
        let streaming = StreamingConfig {
            size: size_of::<StreamingConfig>(),
            chunk_seconds: 0.16,
            left_context_seconds: 1.92,
            right_context_seconds: 1.92,
            rnnt_right_context: RIGHT_CONTEXT,
        };
        let config = RecognizerConfig {
            size: size_of::<RecognizerConfig>(),
            backend: &backend,
            model: &model,
            streaming: &streaming,
            unused: [ptr::null(); 7],
        };
        let mut handle = ptr::null_mut();
        let status = unsafe { (api.create)(&config, &mut handle) };
        api.check(status)?;
        let mut recognizer = Self { api, handle, load_seconds: 0.0 };
        // The model file is read from disk on first use. Without this, the start of a meeting
        // waits for the disk.
        let stream = recognizer.open_stream()?;
        for _ in 0..3 {
            recognizer.transcribe(&stream, &[0.0; CHUNK], &mut String::new())?;
        }
        drop(stream);
        recognizer.load_seconds = started.elapsed().as_secs_f64();
        Ok(recognizer)
    }

    /// Feeds each sample in a loop at speaking speed for `length`, all streams at once.
    pub fn run(&self, samples: &[&[f32]], length: Duration) -> Result<LiveReport> {
        let start = Instant::now();
        let streams = thread::scope(|scope| {
            let workers: Vec<_> = samples
                .iter()
                .map(|sample| scope.spawn(move || self.run_stream(sample, start, length)))
                .collect();
            workers.into_iter().map(|w| w.join().expect("stream thread panicked")).collect::<Result<Vec<_>>>()
        })?;
        let mut lag_max_by_period = vec![0.0f64; length.as_secs().div_ceil(PERIOD.as_secs()) as usize];
        for (spoken, lag) in streams.iter().flat_map(|s| &s.lags) {
            let period = (spoken / PERIOD.as_secs_f64()) as usize;
            if let Some(max) = lag_max_by_period.get_mut(period) {
                *max = max.max(*lag);
            }
        }
        Ok(LiveReport {
            load_seconds: self.load_seconds,
            transcribed_share: streams.iter().map(|s| s.lags.len() as f64 / s.chunks as f64).collect(),
            streams: streams
                .into_iter()
                .map(|s| {
                    let lags = s.lags.into_iter().map(|(_, lag)| lag).collect::<Vec<_>>();
                    StreamReport::new(lags.len(), lags, s.transcript)
                })
                .collect::<Result<_>>()?,
            lag_max_by_period,
        })
    }

    /// Transcribes the chunks that hold speech and their neighbours. The model rests otherwise.
    fn run_stream(&self, sample: &[f32], start: Instant, length: Duration) -> Result<Heard> {
        let stream = self.open_stream()?;
        let mut audio = sample.iter().copied().cycle();
        let mut out = Heard { chunks: 0, lags: Vec::new(), transcript: String::new() };
        let mut detector = SpeechDetector::default();
        let mut skipped: Option<Vec<f32>> = None;
        let mut was_speech = false;
        loop {
            let spoken = Duration::from_secs_f64(((out.chunks + 1) * CHUNK) as f64 / SAMPLE_RATE as f64);
            if spoken > length {
                break;
            }
            out.chunks += 1;
            let chunk: Vec<f32> = audio.by_ref().take(CHUNK).collect();
            thread::sleep((start + spoken).saturating_duration_since(Instant::now()));
            let is_speech = detector.hears_speech(&chunk);
            if is_speech && let Some(before) = skipped.take() {
                self.transcribe(&stream, &before, &mut out.transcript)?;
            }
            if is_speech || was_speech {
                self.transcribe(&stream, &chunk, &mut out.transcript)?;
                let lag = start.elapsed().saturating_sub(spoken);
                out.lags.push((spoken.as_secs_f64(), lag.as_secs_f64()));
            } else {
                skipped = Some(chunk);
            }
            was_speech = is_speech;
        }
        Ok(out)
    }

    fn open_stream(&self) -> Result<Stream<'_>> {
        let mut options = unsafe { (self.api.default_options)() };
        options.language_code = c"ja-JP".as_ptr();
        options.interim_results = true;
        let mut handle = ptr::null_mut();
        self.api.check(unsafe { (self.api.open)(self.handle, &options, &mut handle) })?;
        Ok(Stream { api: &self.api, handle })
    }

    fn transcribe(&self, stream: &Stream, chunk: &[f32], transcript: &mut String) -> Result<()> {
        let api = &self.api;
        api.check(unsafe { (api.push)(stream.handle, chunk.as_ptr(), chunk.len(), SAMPLE_RATE as i32) })?;
        // Decoding happens inside `next`, which returns null once it needs more audio.
        loop {
            let mut result = ptr::null_mut();
            api.check(unsafe { (api.next)(stream.handle, &mut result) })?;
            if result.is_null() {
                return Ok(());
            }
            unsafe {
                if (api.alternatives)(result) > 0 {
                    *transcript = CStr::from_ptr((api.transcript)(result, 0)).to_string_lossy().into();
                }
                (api.free_result)(result);
            }
        }
    }
}

/// What one stream produced.
struct Heard {
    chunks: usize,
    /// When each transcribed chunk was spoken, and its lag.
    lags: Vec<(f64, f64)>,
    transcript: String,
}

impl Drop for Recognizer {
    fn drop(&mut self) {
        unsafe { (self.api.destroy)(self.handle) }
    }
}

struct Stream<'a> {
    api: &'a Api,
    handle: *mut Opaque,
}

impl Drop for Stream<'_> {
    fn drop(&mut self) {
        unsafe { (self.api.close)(self.handle) }
    }
}

#[repr(C)]
struct Opaque {
    _private: [u8; 0],
}

#[repr(C)]
struct BackendConfig {
    size: usize,
    gpu: i32,
}

#[repr(C)]
struct ModelConfig {
    size: usize,
    path: *const c_char,
    name: *const c_char,
}

#[repr(C)]
struct StreamingConfig {
    size: usize,
    chunk_seconds: f32,
    left_context_seconds: f32,
    right_context_seconds: f32,
    rnnt_right_context: i32,
}

#[repr(C)]
struct RecognizerConfig {
    size: usize,
    backend: *const BackendConfig,
    model: *const ModelConfig,
    streaming: *const StreamingConfig,
    /// decoder, vad, endpointing, postproc, diar, batching and salm.
    unused: [*const Opaque; 7],
}

#[repr(C)]
struct RecognitionOptions {
    size: usize,
    request_id: *const c_char,
    language_code: *const c_char,
    interim_results: bool,
    word_time_offsets: bool,
    automatic_punctuation: bool,
    verbatim: bool,
    profanity_filter: bool,
    stop_history_eou_ms: i32,
    speech_contexts: *const Opaque,
    speech_context_count: usize,
    max_alternatives: i32,
    speaker_diarization: bool,
    max_speaker_count: i32,
}

type Status = i32;

struct Api {
    create: unsafe extern "C" fn(*const RecognizerConfig, *mut *mut Opaque) -> Status,
    destroy: unsafe extern "C" fn(*mut Opaque),
    default_options: unsafe extern "C" fn() -> RecognitionOptions,
    open: unsafe extern "C" fn(*mut Opaque, *const RecognitionOptions, *mut *mut Opaque) -> Status,
    push: unsafe extern "C" fn(*mut Opaque, *const f32, usize, i32) -> Status,
    next: unsafe extern "C" fn(*mut Opaque, *mut *mut Opaque) -> Status,
    close: unsafe extern "C" fn(*mut Opaque),
    alternatives: unsafe extern "C" fn(*const Opaque) -> usize,
    transcript: unsafe extern "C" fn(*const Opaque, usize) -> *const c_char,
    free_result: unsafe extern "C" fn(*mut Opaque),
    last_error: unsafe extern "C" fn() -> *const c_char,
    _library: Library,
}

impl Api {
    fn load(runtime: &Path) -> Result<Self> {
        let path = runtime.join(if cfg!(windows) {
            "bin/nemo_speech_asr_c.dll"
        } else if cfg!(target_os = "macos") {
            "lib/libnemo_speech_asr_c.dylib"
        } else {
            "lib/libnemo_speech_asr_c.so"
        });
        let path = std::path::absolute(path)?;
        let library = open_library(&path).with_context(|| format!("cannot load {}", path.display()))?;
        macro_rules! symbol {
            ($name:literal) => {
                *unsafe { library.get(concat!("nemo_speech_asr_", $name)) }?
            };
        }
        Ok(Self {
            create: symbol!("create"),
            destroy: symbol!("destroy"),
            default_options: symbol!("recognition_options_default"),
            open: symbol!("streaming_recognize"),
            push: symbol!("stream_push_f32"),
            next: symbol!("stream_next"),
            close: symbol!("stream_close"),
            alternatives: symbol!("result_alternative_count"),
            transcript: symbol!("result_transcript"),
            free_result: symbol!("result_destroy"),
            last_error: symbol!("last_error"),
            _library: library,
        })
    }

    fn check(&self, status: Status) -> Result<()> {
        if status == 0 {
            return Ok(());
        }
        let message = unsafe { CStr::from_ptr((self.last_error)()) };
        bail!("speech runtime error {status}: {}", message.to_string_lossy())
    }
}

#[cfg(not(windows))]
fn open_library(path: &Path) -> Result<Library, libloading::Error> {
    unsafe { Library::new(path) }
}

/// Finds the DLLs that the runtime depends on in its own folder.
#[cfg(windows)]
fn open_library(path: &Path) -> Result<Library, libloading::Error> {
    use libloading::os::windows::{LOAD_WITH_ALTERED_SEARCH_PATH, Library as WindowsLibrary};
    unsafe { WindowsLibrary::load_with_flags(path, LOAD_WITH_ALTERED_SEARCH_PATH) }.map(Into::into)
}
