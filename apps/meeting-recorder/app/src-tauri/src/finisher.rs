//! Brings every recording to its transcript, one at a time and never during a meeting. What a meeting
//! interrupts goes on afterwards, before anything else.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::process::Child;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::Result;
use meeting_recorder::folder::Status;
use meeting_recorder::job;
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
    /// The share that an earlier try had finished, which is the lowest seen in this one.
    begun: f64,
}

impl State {
    /// Stops the work on a meeting, if there is any.
    fn interrupt(&mut self, id: MeetingId) -> Result<()> {
        if let Some(running) = self.running.as_mut().filter(|running| running.id == id) {
            job::kill(&mut running.transcriber)?;
            self.running = None;
        }
        Ok(())
    }
}

/// What was interrupted comes first, then the meetings in the order they were held.
fn in_turn(library: &Library) -> Result<Vec<Meeting>> {
    let mut meetings = library.meetings()?;
    meetings
        .sort_by_cached_key(|meeting| (!library.recording(meeting.id).has_begun_transcript(), meeting.id));
    Ok(meetings)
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
        let meetings = in_turn(library)?;
        let model_ready = model.state() == ModelState::Ready;
        let recording = meetings.iter().any(|m| matches!(m.status, Status::Recording { .. }));
        if let Some(running) = &mut state.running {
            if recording {
                // The meeting needs the PC more. The work done so far stays in the folder.
                job::kill(&mut running.transcriber)?;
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
            if let Status::Transcribing { progress } = status
                && let Some(running) = state.running.as_mut().filter(|running| running.id == id)
            {
                running.begun = running.begun.min(progress);
            }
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
                        state.running = Some(Running { id, transcriber, since: Instant::now(), begun: 1.0 });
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
        let gained = (progress - running.begun) / (1.0 - running.begun);
        (gained >= MIN_PROGRESS).then(|| running.since.elapsed().as_secs_f64() * (1.0 / gained - 1.0))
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
            let _ = job::kill(&mut running.transcriber);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_meeting_interrupted_comes_first_and_then_the_oldest() {
        let root = std::env::temp_dir().join(format!("meeting-finisher-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::new(root.clone());
        for id in [1, 2, 3] {
            let folder = library.recording(id);
            drop(folder.start().unwrap());
            folder.recover().unwrap();
        }
        let turns = || in_turn(&library).unwrap().iter().map(|meeting| meeting.id).collect::<Vec<_>>();
        let before = turns();
        std::fs::create_dir(library.recording(2).scratch_path()).unwrap();
        let after = turns();
        std::fs::remove_dir_all(root).unwrap();
        assert_eq!((before, after), (vec![1, 2, 3], vec![2, 1, 3]));
    }

    #[test]
    fn the_time_left_is_judged_by_the_speed_of_this_try() {
        let running = Running {
            id: 1,
            transcriber: std::process::Command::new(std::env::current_exe().unwrap())
                .arg("--list")
                .stdout(std::process::Stdio::null())
                .spawn()
                .unwrap(),
            since: Instant::now() - Duration::from_secs(60),
            begun: 0.8,
        };
        let finisher = Finisher { state: Mutex::new(State { running: Some(running), ..State::default() }) };
        // An earlier try did 80%. This one did half of the rest in a minute, and needs another.
        let left = finisher.remaining(1, 0.9).unwrap();
        assert!((left - 60.0).abs() < 1.0, "{left}");
        assert_eq!(finisher.remaining(1, 0.81), None);
        finisher.stop();
    }
}
