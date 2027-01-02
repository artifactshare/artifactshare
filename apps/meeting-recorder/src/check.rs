//! Runs the recorder and the speech models together, the way a meeting would, and reports
//! whether this PC keeps up.

use std::fmt::Write as _;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, ensure};
use serde::Serialize;
use sysinfo::{ProcessesToUpdate, System};

use crate::capture::play_loop;
use crate::folder::{Recording, SourceReport};
use crate::live::{CHUNK, LiveReport, PERIOD, Recognizer, StreamReport};
use crate::power;
use crate::speech::spoken_ranges;
use crate::track::{SAMPLE_RATE, read_wav, split_at_quiet_moments, write_wav};

const FINAL_MODEL: &str = "parakeet-tdt_ctc-0.6b-ja-dialogue-q8_0.gguf";
/// Text that arrives later than this no longer follows the conversation.
const MAX_LAG_SECONDS: f64 = 3.0;
/// Processing after the meeting may take this share of the meeting time.
const MAX_AFTER_RATIO: f64 = 0.5;
/// Quieter than this, the recording holds no usable sound.
const MIN_PEAK: f32 = 0.005;
/// The two sides of the conversation take turns: the remote side talks for 18 of every 30 seconds,
/// the user for 13, and both at once for the second in between.
const TURNS: usize = 30;
const REMOTE_TURN: Range<usize> = 0..18;
const MIC_TURN: Range<usize> = 17..30;
/// The recorder is already measured under the heavier load of the bundled models.
#[cfg(target_os = "macos")]
const MACOS_SPEECH_LIVE: Duration = Duration::from_secs(60);

#[derive(clap::Args)]
pub struct Options {
    /// Unpacked NeMo-Speech.cpp folder that holds bin/ and, except on Windows, lib/.
    #[arg(long, default_value = "runtime")]
    runtime: PathBuf,
    #[arg(long, default_value = "models")]
    models: PathBuf,
    #[arg(long, default_value = "samples")]
    samples: PathBuf,
    /// Receives the report and the recorded audio.
    #[arg(long, default_value = "results")]
    out: PathBuf,
    #[arg(long, default_value_t = 180, value_parser = clap::value_parser!(u64).range(10..))]
    seconds: u64,
    /// cpu, metal or vulkan. The runtime folder must support it.
    #[arg(long, default_value = "cpu")]
    device: String,
    /// Skip the recording and measure speech recognition only.
    #[arg(long)]
    no_record: bool,
}

#[derive(Serialize)]
struct Report {
    version: &'static str,
    os: String,
    cpu: String,
    cores: usize,
    memory_gb: f64,
    device: String,
    seconds: u64,
    recording: Option<Recording>,
    live: LiveReport,
    during: Load,
    after: AfterReport,
    macos_speech: Option<MacosSpeech>,
}

/// The recognizer built into macOS, measured after the bundled models on the same audio.
#[derive(Serialize)]
#[serde(untagged)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
enum MacosSpeech {
    Measured { live_seconds: u64, streams: Vec<StreamReport>, cpu_percent: f32, transcription_seconds: f64 },
    Unavailable { reason: String },
}

/// What the PC did during the live part. Shares are of all processors together.
#[derive(Serialize)]
struct Load {
    /// The whole PC, other applications included.
    cpu_percent: f32,
    /// Live transcription alone.
    speech_cpu_percent: f32,
    /// `cpu_percent` in each [`PERIOD`].
    cpu_percent_by_period: Vec<f32>,
    speech_memory_gb: f64,
    /// Whether the PC ran on its battery at any time. Unknown outside Windows.
    on_battery: Option<bool>,
}

#[derive(Serialize)]
struct AfterReport {
    transcription_seconds: f64,
    /// The share of the two recordings that held speech.
    transcribed_share: f64,
    diarization_seconds: f64,
}

pub fn run(options: &Options) -> Result<()> {
    let sample =
        |name: &str| read_wav(&options.samples.join(name)).with_context(|| format!("cannot read {name}"));
    let (mic_sample, remote_sample) = (sample("mic.wav")?, sample("remote.wav")?);
    let mic = conversation(&mic_sample, options.seconds, MIC_TURN);
    let remote = conversation(&remote_sample, options.seconds, REMOTE_TURN);
    let audio = options.out.join("audio");
    std::fs::create_dir_all(&audio)?;
    let length = Duration::from_secs(options.seconds);

    println!("音声認識モデルを読み込んでいます…");
    let live_model = options.models.join("nemotron-3.5-asr-streaming-0.6b-ja-dialogue-q8_0.gguf");
    let recognizer = Recognizer::load(&options.runtime, &live_model, options.device != "cpu")?;

    println!("{} 秒間、会議中と同じ負荷をかけます…", options.seconds);
    let (live, during, recording) = if options.no_record {
        write_wav(&audio.join("mic.wav"), &mic)?;
        write_wav(&audio.join("system.wav"), &remote)?;
        let (live, during) = measure(|| recognizer.run(&[&mic, &remote], length));
        (live?, during, None)
    } else {
        let _playing = play_loop(&remote).context("cannot play the sample audio")?;
        let mut recorder = Command::new(std::env::current_exe()?)
            .arg("record")
            .args(["--seconds", &options.seconds.to_string(), "--out"])
            .arg(&audio)
            .stdout(Stdio::null())
            .spawn()?;
        let (live, during) = measure(|| recognizer.run(&[&mic, &remote], length));
        ensure!(recorder.wait()?.success(), "the recorder stopped with an error");
        let recording = serde_json::from_slice(&std::fs::read(audio.join("record.json"))?)?;
        (live?, during, Some(recording))
    };
    drop(recognizer);

    println!("会議後の処理（清書と話者分離）を測っています…");
    let after = process_after(options, &audio)?;
    let macos_speech = measure_macos_speech(options, &audio, &mic_sample, &remote_sample);

    let system = System::new_all()?;
    let report = Report {
        version: env!("CARGO_PKG_VERSION"),
        os: System::long_os_version().unwrap_or_default(),
        cpu: system.cpus().first().map(|c| c.brand().trim().to_owned()).unwrap_or_default(),
        cores: system.cpus().len(),
        memory_gb: gigabytes(system.total_memory()),
        device: options.device.clone(),
        seconds: options.seconds,
        recording,
        live,
        during: during?,
        after,
        macos_speech,
    };
    std::fs::write(options.out.join("report.json"), serde_json::to_string_pretty(&report)?)?;
    let summary = summarize(&report);
    std::fs::write(options.out.join("summary.txt"), &summary)?;
    println!("\n{summary}");
    Ok(())
}

fn measure<T>(work: impl FnOnce() -> T) -> (T, Result<Load>) {
    let done = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let sampler = scope.spawn(|| sample_load(&done));
        let result = work();
        done.store(true, Ordering::Relaxed);
        (result, sampler.join().expect("load sampler panicked"))
    })
}

fn sample_load(done: &AtomicBool) -> Result<Load> {
    let mut system = System::new()?;
    system.refresh_cpu_usage();
    let own = sysinfo::get_current_pid().ok();
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get()) as f32;
    let (mut whole, mut speech) = (Vec::new(), Vec::new());
    let (mut memory, mut on_battery) = (0, None);
    while !done.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_secs(1));
        system.refresh_cpu_usage();
        whole.push(system.global_cpu_usage());
        if let Some(pid) = own {
            system.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
            if let Some(process) = system.process(pid) {
                memory = memory.max(process.memory());
                speech.push(process.cpu_usage() / cores);
            }
        }
        on_battery = on_battery.max(power::on_battery());
    }
    Ok(Load {
        cpu_percent: mean(&whole),
        speech_cpu_percent: mean(&speech),
        cpu_percent_by_period: whole.chunks(PERIOD.as_secs() as usize).map(mean).collect(),
        speech_memory_gb: gigabytes(memory),
        on_battery,
    })
}

fn mean(values: &[f32]) -> f32 {
    values.iter().sum::<f32>() / values.len().max(1) as f32
}

fn process_after(options: &Options, audio: &Path) -> Result<AfterReport> {
    let text = options.out.join("text");
    let (mut transcription_seconds, mut spoken, mut recorded) = (0.0, 0, 0);
    for track in ["mic", "system"] {
        let samples = read_wav(&audio.join(format!("{track}.wav")))?;
        let ranges = spoken_ranges(&samples, CHUNK);
        spoken += ranges.iter().map(Range::len).sum::<usize>();
        recorded += samples.len();
        let pieces = ranges.into_iter().flat_map(|range| split_at_quiet_moments(&samples[range]));
        transcription_seconds += transcribe(options, pieces, &text.join(track))?;
    }
    let transcribed_share = spoken as f64 / recorded.max(1) as f64;
    // Only the remote side holds several speakers. The microphone track is the user.
    let diarization_seconds = run_tool(
        options,
        Command::new(tool(options))
            .arg("diarize")
            .arg(audio.join("system.wav"))
            .arg("--model")
            .arg(options.models.join("Nemotron-3-Diarization.q8_0.gguf"))
            .args(["--preset", "v3-offline", "--format", "rttm", "--force", "--output"])
            .arg(text.join("system.rttm")),
    )?;
    Ok(AfterReport { transcription_seconds, transcribed_share, diarization_seconds })
}

#[cfg(not(target_os = "macos"))]
fn measure_macos_speech(_: &Options, _: &Path, _: &[f32], _: &[f32]) -> Option<MacosSpeech> {
    None
}

#[cfg(target_os = "macos")]
fn measure_macos_speech(options: &Options, audio: &Path, mic: &[f32], remote: &[f32]) -> Option<MacosSpeech> {
    use crate::macos_speech;

    println!("macOS 標準の音声認識を測っています…");
    let run = || -> Result<MacosSpeech> {
        let paths = ["mic.wav", "remote.wav"].map(|name| options.samples.join(name));
        let files = [(paths[0].as_path(), mic), (paths[1].as_path(), remote)];
        let length = MACOS_SPEECH_LIVE.min(Duration::from_secs(options.seconds));
        let (streams, load) = measure(|| macos_speech::live(&files, length));
        let mut transcription_seconds = 0.0;
        for track in ["mic", "system"] {
            let started = Instant::now();
            let mut text = String::new();
            macos_speech::transcribe(&audio.join(format!("{track}.wav")), |phrase| {
                text.push_str(&phrase.text);
                Ok(())
            })?;
            transcription_seconds += started.elapsed().as_secs_f64();
            std::fs::write(options.out.join("text").join(format!("{track}.macos.txt")), text)?;
        }
        Ok(MacosSpeech::Measured {
            live_seconds: length.as_secs(),
            streams: streams?,
            cpu_percent: load?.cpu_percent,
            transcription_seconds,
        })
    };
    Some(run().unwrap_or_else(|error| MacosSpeech::Unavailable { reason: format!("{error:#}") }))
}

/// Writes the text of each piece of a track into `out`, then joins them next to it.
fn transcribe<'a>(options: &Options, samples: impl Iterator<Item = &'a [f32]>, out: &Path) -> Result<f64> {
    let started = Instant::now();
    let pieces = out.with_extension("pieces");
    std::fs::create_dir_all(&pieces)?;
    let mut count = 0;
    for piece in samples {
        write_wav(&pieces.join(format!("{count:04}.wav")), piece)?;
        count += 1;
    }
    if count == 0 {
        std::fs::write(out.with_extension("txt"), "")?;
        std::fs::remove_dir_all(&pieces)?;
        return Ok(0.0);
    }
    run_tool(
        options,
        Command::new(tool(options))
            .arg("bench")
            .arg("asr")
            .arg(&pieces)
            .arg("--model")
            .arg(options.models.join(FINAL_MODEL))
            .args(["--mode", "offline", "--concurrency", "1", "--repetitions", "1", "--warmup", "0"])
            .arg("--save")
            .arg(out),
    )?;
    let mut files = std::fs::read_dir(out)?.map(|e| Ok(e?.path())).collect::<Result<Vec<_>>>()?;
    files.sort();
    let lines = files.iter().map(std::fs::read_to_string).collect::<std::io::Result<Vec<_>>>()?;
    std::fs::write(out.with_extension("txt"), lines.join("\n"))?;
    std::fs::remove_dir_all(&pieces)?;
    std::fs::remove_dir_all(out)?;
    Ok(started.elapsed().as_secs_f64())
}

fn tool(options: &Options) -> PathBuf {
    options.runtime.join("bin").join(if cfg!(windows) { "nemo-speech.exe" } else { "nemo-speech" })
}

fn run_tool(options: &Options, command: &mut Command) -> Result<f64> {
    let started = Instant::now();
    let output = command.args(["--device", &options.device]).output().context("cannot start nemo-speech")?;
    ensure!(output.status.success(), "nemo-speech failed: {}", String::from_utf8_lossy(&output.stderr));
    Ok(started.elapsed().as_secs_f64())
}

/// One side of a conversation: `sample` in a loop, silent outside its turn.
fn conversation(sample: &[f32], seconds: u64, turn: Range<usize>) -> Vec<f32> {
    let second = SAMPLE_RATE as usize;
    let samples = sample.iter().copied().cycle().take(seconds as usize * second);
    samples.enumerate().map(|(i, s)| if turn.contains(&(i / second % TURNS)) { s } else { 0.0 }).collect()
}

fn gigabytes(bytes: u64) -> f64 {
    bytes as f64 / (1u64 << 30) as f64
}

fn summarize(report: &Report) -> String {
    let mark = |ok: bool| if ok { "○" } else { "×" };
    let mut out = String::new();
    let _ = writeln!(
        out,
        "{} / {} スレッド / {:.0} GB / {}",
        report.cpu, report.cores, report.memory_gb, report.os
    );
    let _ = writeln!(out, "処理方法: {}、測定 {} 秒\n", report.device, report.seconds);
    if let Some(recording) = &report.recording {
        for (name, source) in [("自分のマイク", &recording.mic), ("相手の音声", &recording.system)]
        {
            let _ = writeln!(out, "{} {name}の録音: {}", mark(recorded(source)), describe(source));
        }
    }
    let lag = worst_lag(&report.live.streams);
    let _ = writeln!(
        out,
        "{} 会議中の文字起こし（2 系統同時）: 遅れは 95% が {lag:.1} 秒以内（目安 {MAX_LAG_SECONDS:.0} 秒以内）",
        mark(lag <= MAX_LAG_SECONDS)
    );
    let after = report.after.transcription_seconds + report.after.diarization_seconds;
    let ratio = after / report.seconds as f64;
    let _ = writeln!(
        out,
        "{} 会議後の処理: {after:.0} 秒（会議時間の {:.0}%、目安 {:.0}% 以内）",
        mark(ratio <= MAX_AFTER_RATIO),
        ratio * 100.0,
        MAX_AFTER_RATIO * 100.0
    );
    let _ = writeln!(
        out,
        "  測定中の CPU 使用率: PC 全体 {:.0}%、うち文字起こし {:.0}%。音声認識のメモリ {:.1} GB{}",
        report.during.cpu_percent,
        report.during.speech_cpu_percent,
        report.during.speech_memory_gb,
        if report.during.on_battery == Some(true) { "。バッテリー駆動" } else { "" }
    );
    match &report.macos_speech {
        None => {}
        Some(MacosSpeech::Unavailable { reason }) => {
            let _ = writeln!(out, "\nmacOS 標準の音声認識: 測れませんでした（{reason}）");
        }
        Some(MacosSpeech::Measured { streams, cpu_percent, transcription_seconds, .. }) => {
            let lag = worst_lag(streams);
            let _ = writeln!(out, "\nmacOS 標準の音声認識");
            let _ = writeln!(
                out,
                "{} 会議中の文字起こし（2 系統同時）: 遅れは 95% が {lag:.1} 秒以内",
                mark(lag <= MAX_LAG_SECONDS)
            );
            let _ = writeln!(
                out,
                "  会議後の文字起こし: {transcription_seconds:.0} 秒、測定中の PC 全体の CPU 使用率 {cpu_percent:.0}%"
            );
        }
    }
    out
}

fn worst_lag(streams: &[StreamReport]) -> f64 {
    streams.iter().map(|s| s.lag_p95.max(s.lag_at_end)).fold(0.0, f64::max)
}

fn recorded(source: &SourceReport) -> bool {
    source.errors.is_empty() && source.track.gaps == 0 && source.track.peak >= MIN_PEAK
}

fn describe(source: &SourceReport) -> String {
    let track = &source.track;
    if let Some(error) = source.errors.first() {
        return format!("エラー（{error}）");
    }
    if track.first_audio_seconds.is_none() || track.peak < MIN_PEAK {
        return "音が入っていません。録音の許可と音量を確認してください".into();
    }
    if track.gaps > 0 {
        return format!("{} 回、合計 {:.1} 秒途切れました", track.gaps, track.gap_seconds);
    }
    format!("途切れなし（{}）", source.devices.join("、"))
}
