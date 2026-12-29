//! Brings every recording to its transcript, one at a time and never during a meeting.

use std::collections::HashMap;
use std::io::Read;
use std::process::Child;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::Result;
use meeting_recorder::folder::Status;

use crate::model::{ModelState, Models};
use crate::tools::{self, Speech};
use meeting_recorder::library::{Library, Meeting, MeetingId};

const TICK: Duration = Duration::from_millis(500);
/// The first pieces include loading the model, so an earlier estimate would be far off.
const MIN_PROGRESS: f64 = 0.1;

#[derive(Default)]
pub struct Finisher {
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    running: Option<Running>,
    /// Why the last try failed. The next one waits for the user or a restart of the app.
    failures: HashMap<MeetingId, String>,
    paused: bool,
}

struct Running {
    id: MeetingId,
    transcriber: Child,
    since: Instant,
}

impl Finisher {
    /// Runs for as long as the app.
    pub fn run(&self, library: &Library, speech: &Speech, model: &Models) {
        loop {
            if let Err(error) = self.tick(library, speech, model) {
                eprintln!("{error:#}");
            }
            std::thread::sleep(TICK);
        }
    }

    fn tick(&self, library: &Library, speech: &Speech, model: &Models) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        if state.paused {
            return Ok(());
        }
        let meetings = library.meetings()?;
        let model_ready = model.state() == ModelState::Ready;
        let recording = meetings.iter().any(|m| matches!(m.status, Status::Recording { .. }));
        if let Some(running) = &mut state.running {
            if recording {
                // The meeting needs the PC more. The transcript starts over afterwards.
                running.transcriber.kill()?;
                running.transcriber.wait()?;
                state.running = None;
            } else if let Some(status) = running.transcriber.try_wait()? {
                let id = running.id;
                let mut error = String::new();
                if let Some(stderr) = &mut running.transcriber.stderr {
                    stderr.read_to_string(&mut error)?;
                }
                state.running = None;
                if !status.success() {
                    state.failures.insert(id, error.trim().to_owned());
                }
            }
        }
        for Meeting { id, status, .. } in meetings {
            if state.failures.contains_key(&id) {
                continue;
            }
            let step = match status {
                Status::Interrupted => library.recording(id).recover().map(drop),
                Status::Recorded if model_ready && !recording && state.running.is_none() => {
                    tools::transcribe(&library.path(id), speech).map(|transcriber| {
                        state.running = Some(Running { id, transcriber, since: Instant::now() });
                    })
                }
                _ => Ok(()),
            };
            if let Err(error) = step {
                state.failures.insert(id, format!("{error:#}"));
            }
        }
        Ok(())
    }

    /// Seconds until the transcript is ready, judged by the speed so far.
    pub fn remaining(&self, id: MeetingId, progress: f64) -> Option<f64> {
        let state = self.state.lock().unwrap();
        let running = state.running.as_ref().filter(|running| running.id == id)?;
        (progress >= MIN_PROGRESS).then(|| running.since.elapsed().as_secs_f64() * (1.0 / progress - 1.0))
    }

    pub fn failure(&self, id: MeetingId) -> Option<String> {
        self.state.lock().unwrap().failures.get(&id).cloned()
    }

    pub fn retry(&self, id: MeetingId) {
        self.state.lock().unwrap().failures.remove(&id);
    }

    /// Makes the transcript of a meeting anew.
    pub fn redo(&self, library: &Library, id: MeetingId) -> Result<()> {
        let _state = self.state.lock().unwrap();
        library.recording(id).redo_transcript()
    }

    /// Gives up on a new transcript and takes the previous one back.
    pub fn go_back(&self, library: &Library, id: MeetingId) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        if let Some(running) = state.running.as_mut().filter(|running| running.id == id) {
            running.transcriber.kill()?;
            running.transcriber.wait()?;
            state.running = None;
        }
        state.failures.remove(&id);
        library.recording(id).restore_transcript()
    }

    pub fn is_idle(&self) -> bool {
        self.state.lock().unwrap().running.is_none()
    }

    /// Starts nothing more until `resume`. Answers false when a transcription is under way.
    pub fn pause(&self) -> bool {
        let mut state = self.state.lock().unwrap();
        state.paused = state.running.is_none();
        state.paused
    }

    pub fn resume(&self) {
        self.state.lock().unwrap().paused = false;
    }

    pub fn stop(&self) {
        if let Some(mut running) = self.state.lock().unwrap().running.take() {
            let _ = running.transcriber.kill();
            let _ = running.transcriber.wait();
        }
    }
}
