//! Starts the recorder, which runs as a program of its own: if the app crashes, the recording goes on.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use anyhow::{Context, Result, bail};
use meeting_recorder::folder::Status;
use meeting_recorder::job;

use meeting_recorder::library::{Library, MeetingId, Notes};

/// Where the programs that read speech and tell voices apart are, and their models.
pub struct Speech {
    pub runtimes: PathBuf,
    pub speakers: PathBuf,
    pub models: PathBuf,
}

/// Records for a moment, which makes macOS ask for its permissions, and tells whether the
/// microphone delivers sound. Waits for as long as someone may take to answer. `trials` is a
/// library of its own, so that the trial never shows up as a meeting.
pub fn try_recording(trials: &Library) -> Result<bool> {
    const PATIENCE: Duration = Duration::from_secs(30);
    let id = record(trials, &Notes::default(), Some(PATIENCE))?;
    let folder = trials.recording(id);
    let mut heard = false;
    while !heard {
        std::thread::sleep(Duration::from_millis(200));
        match folder.status()? {
            Status::Recording { mic_level, .. } => heard = mic_level > 0.0,
            _ => break,
        }
    }
    folder.request_stop()?;
    while matches!(folder.status()?, Status::Recording { .. }) {
        std::thread::sleep(Duration::from_millis(50));
    }
    trials.delete(id)?;
    Ok(heard)
}

/// Starts a recording and returns once audio reaches the disk. It ends after `limit`, if any, even
/// without the app. The meeting begins with `notes`.
pub fn record(library: &Library, notes: &Notes, limit: Option<Duration>) -> Result<MeetingId> {
    let id = library.create()?;
    library.save_notes(id, notes)?;
    // Before the recording shows, since the screen saves the notes as it first read them.
    if let Err(error) = library.follow_planned(id) {
        eprintln!("cannot tell what came before {id}: {error:#}");
    }
    // Not a pipe: the recorder may outlive the app, and writing to a closed pipe would end it.
    let log = library.path(id).join("recorder.log");
    let mut command = tool()?;
    command.arg("record").arg("--out").arg(library.path(id));
    if let Some(limit) = limit {
        command.arg("--seconds").arg(limit.as_secs().to_string());
    }
    let mut recorder = command.stderr(File::create(&log)?).spawn().context("cannot start the recorder")?;
    loop {
        if matches!(library.recording(id).status()?, Status::Recording { .. }) {
            return Ok(id);
        }
        if recorder.try_wait()?.is_some() {
            let error = std::fs::read(&log)?;
            library.delete(id)?;
            bail!("the recorder stopped: {}", String::from_utf8_lossy(&error).trim());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

pub fn transcribe(folder: &Path, speech: &Speech) -> Result<Child> {
    let mut command = tool()?;
    command.arg("transcribe").arg(folder).arg("--models").arg(&speech.models);
    let on = |device: &str, folder: &Path| format!("{device}={}", folder.display());
    if cfg!(target_os = "macos") {
        let app = std::env::current_exe()?;
        let programs = app.parent().context("the app has no folder")?;
        let speakers = speech.speakers.join("metal");
        command.args(["--engine", &on("metal", programs), "--engine", "macos"]);
        command.args(["--speakers", &on("metal", &speakers), "--speakers", &on("cpu", &speakers)]);
    } else {
        for device in if cfg!(windows) { &["vulkan", "cpu"][..] } else { &["cpu"] } {
            command.arg("--engine").arg(on(device, &speech.runtimes.join(device)));
            command.arg("--speakers").arg(on(device, &speech.speakers.join(device)));
        }
    }
    job::spawn(command.stderr(Stdio::piped())).context("cannot start the transcriber")
}

/// The program next to the app.
pub fn recorder() -> Result<PathBuf> {
    let name = if cfg!(windows) { "meeting-recorder.exe" } else { "meeting-recorder" };
    Ok(std::env::current_exe()?.with_file_name(name))
}

fn tool() -> Result<Command> {
    let mut command = Command::new(recorder()?);
    command.stdin(Stdio::null()).stdout(Stdio::null());
    hide_console(&mut command);
    Ok(command)
}

/// Without it, a black console window opens on Windows.
pub fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}
