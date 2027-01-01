//! Brings every recording to its transcript, one at a time and never during a meeting.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::process::Child;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::Result;
use meeting_recorder::folder::Status;
use meeting_recorder::language::Spoken;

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
    /// The English in these could not be read. The rest of the transcript is there.
    unreadable: HashSet<MeetingId>,
    paused: bool,
}

struct Running {
    id: MeetingId,
    transcriber: Child,
    since: Instant,
}

impl State {
    /// Stops the work on a meeting, if there is any.
    fn interrupt(&mut self, id: MeetingId) -> Result<()> {
        if let Some(running) = self.running.as_mut().filter(|running| running.id == id) {
            running.transcriber.kill()?;
            running.transcriber.wait()?;
            self.running = None;
        }
        Ok(())
    }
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
                    if matches!(library.recording(id).status()?, Status::Transcribed) {
                        eprintln!("cannot read the English of {id}: {}", error.trim());
                        state.unreadable.insert(id);
                    } else {
                        state.failures.insert(id, error.trim().to_owned());
                    }
                }
            }
        }
        for Meeting { id, status, .. } in meetings {
            if state.failures.contains_key(&id) {
                continue;
            }
            let waits = match status {
                Status::Recorded => model_ready,
                Status::Transcribed if !state.unreadable.contains(&id) && library.has_unread(id)? => {
                    model.want_english();
                    model.english() == ModelState::Ready
                }
                _ => false,
            };
            let step = match status {
                Status::Interrupted => library.recording(id).recover().map(drop),
                _ if waits && !recording && state.running.is_none() => {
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

    pub fn is_unreadable(&self, id: MeetingId) -> bool {
        self.state.lock().unwrap().unreadable.contains(&id)
    }

    pub fn retry(&self, id: MeetingId) {
        let mut state = self.state.lock().unwrap();
        state.failures.remove(&id);
        state.unreadable.remove(&id);
    }

    /// Makes the transcript of a meeting anew.
    pub fn redo(&self, library: &Library, id: MeetingId, spoken: Spoken) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        state.interrupt(id)?;
        state.unreadable.remove(&id);
        library.recording(id).redo_transcript(spoken)
    }

    pub fn delete(&self, library: &Library, id: MeetingId) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        // A meeting without a transcript waits for it, and the library refuses.
        if matches!(library.recording(id).status()?, Status::Transcribed) {
            state.interrupt(id)?;
        }
        library.delete(id)
    }

    /// Gives up on a new transcript and takes the previous one back.
    pub fn go_back(&self, library: &Library, id: MeetingId) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        state.interrupt(id)?;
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
