//! Notices when a meeting starts and ends in a meeting app or the browser, by who uses the
//! microphone. Offers to record it, and ends a recording after the meeting.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use meeting_recorder::audio_use::AudioUse;
use serde::Serialize;

/// A shorter use of the microphone is a voice search or a test of the devices.
const STARTED: Duration = Duration::from_secs(6);
/// The app neither listened nor played for this long. In a meeting, it plays even while nobody
/// speaks and the user is muted.
const SEEMS_OVER: Duration = Duration::from_secs(20);
const OVER: Duration = Duration::from_secs(50);

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum MeetingApp {
    Zoom,
    Teams,
    Browser,
}

impl MeetingApp {
    fn of(program: &str) -> Option<Self> {
        const PROGRAMS: [(MeetingApp, &[&str]); 3] = [
            (MeetingApp::Zoom, &["us.zoom.", "zoom.exe"]),
            (MeetingApp::Teams, &["com.microsoft.teams", "ms-teams", "teams.exe"]),
            (
                MeetingApp::Browser,
                &[
                    "com.google.chrome",
                    "com.microsoft.edgemac",
                    "com.apple.webkit",
                    "com.apple.safari",
                    "org.mozilla.firefox",
                    "company.thebrowser.",
                    "com.brave.browser",
                    "chrome.exe",
                    "msedge.exe",
                    "firefox.exe",
                    "arc.exe",
                    "brave.exe",
                ],
            ),
        ];
        let program = program.to_lowercase();
        let is_named = |names: &[&str]| names.iter().any(|name| program.starts_with(name));
        PROGRAMS.into_iter().find(|(_, names)| is_named(names)).map(|(app, _)| app)
    }
}

/// What the app asks the user.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Notice {
    Started {
        app: MeetingApp,
    },
    /// The recording stops soon.
    Ending,
}

struct Call {
    app: MeetingApp,
    started: Instant,
    last_heard: Instant,
    /// The user decided whether to record it.
    offered: bool,
    /// The user wants to record on after it.
    keeps_recording: bool,
}

impl Call {
    fn new(app: MeetingApp, now: Instant) -> Self {
        Self { app, started: now, last_heard: now, offered: false, keeps_recording: false }
    }

    fn is_established(&self) -> bool {
        self.last_heard - self.started >= STARTED
    }

    fn is_heard(&self, uses: &[AudioUse]) -> bool {
        uses.iter().any(|u| {
            MeetingApp::of(&u.program) == Some(self.app) && (u.listens || u.plays && self.is_established())
        })
    }
}

#[derive(Default)]
pub struct Calls(Mutex<State>);

#[derive(Default)]
struct State {
    /// At most one for each app, in the order they began. The next meeting can begin in another app
    /// before the one before it is over.
    calls: Vec<Call>,
    notice: Option<Notice>,
}

impl Calls {
    /// Takes in who uses audio at `now`. Answers whether to stop the recording, which goes on until all
    /// calls are over.
    pub fn observe(&self, now: Instant, uses: &[AudioUse], is_recording: bool) -> bool {
        let State { calls, notice } = &mut *self.0.lock().unwrap();
        for app in uses.iter().filter(|u| u.listens).filter_map(|u| MeetingApp::of(&u.program)) {
            if !calls.iter().any(|call| call.app == app) {
                calls.push(Call::new(app, now));
            }
        }
        for call in calls.iter_mut() {
            if call.is_heard(uses) {
                call.last_heard = now;
            }
            call.offered |= is_recording;
        }
        calls.retain(|call| call.is_established() || call.last_heard == now);

        let over_after = if is_recording { OVER } else { SEEMS_OVER };
        let is_over = |call: &Call| now - call.last_heard >= over_after;
        let all_over = calls.iter().all(is_over);
        let stop = is_recording && all_over && calls.iter().any(|call| !call.keeps_recording);
        // What just began may be no meeting. Until that is clear, the last meeting can still stop the
        // recording.
        let is_next_unclear = !all_over && calls.iter().all(|call| is_over(call) || !call.is_established());
        if !(is_recording && is_next_unclear) {
            calls.retain(|call| !is_over(call));
        }

        *notice = if is_recording {
            let all_seem_over = calls.iter().all(|call| now - call.last_heard >= SEEMS_OVER);
            (all_seem_over && calls.iter().any(|call| !call.keeps_recording)).then_some(Notice::Ending)
        } else {
            let first = calls.iter().find(|call| call.is_established());
            first.filter(|call| !call.offered).map(|call| Notice::Started { app: call.app })
        };
        stop
    }

    pub fn notice(&self) -> Option<Notice> {
        self.0.lock().unwrap().notice
    }

    /// The user does not want what the notice offers.
    pub fn decline(&self) {
        let mut state = self.0.lock().unwrap();
        match state.notice.take() {
            Some(Notice::Started { app }) => {
                state.calls.iter_mut().filter(|call| call.app == app).for_each(|call| call.offered = true);
            }
            Some(Notice::Ending) => state.calls.iter_mut().for_each(|call| call.keeps_recording = true),
            None => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ZOOM: MeetingApp = MeetingApp::Zoom;

    struct Pc {
        calls: Calls,
        now: Instant,
        is_recording: bool,
    }

    impl Pc {
        fn new() -> Self {
            Self { calls: Calls::default(), now: Instant::now(), is_recording: false }
        }

        /// Lets time pass, and stops the recording when told to.
        fn pass(&mut self, seconds: u64, uses: &[AudioUse]) -> Option<Notice> {
            for _ in 0..seconds / 2 {
                self.now += Duration::from_secs(2);
                if self.calls.observe(self.now, uses, self.is_recording) {
                    self.is_recording = false;
                }
            }
            self.calls.notice()
        }
    }

    fn program(name: &str, listens: bool, plays: bool) -> AudioUse {
        AudioUse { program: name.into(), listens, plays }
    }

    fn zoom() -> AudioUse {
        program("us.zoom.xos", true, true)
    }

    #[test]
    fn a_meeting_is_offered_until_it_is_over() {
        let mut pc = Pc::new();
        assert_eq!(pc.pass(4, &[zoom()]), None);
        assert_eq!(pc.pass(6, &[zoom()]), Some(Notice::Started { app: ZOOM }));
        assert_eq!(pc.pass(30, &[]), None);
        assert_eq!(pc.pass(10, &[zoom()]), Some(Notice::Started { app: ZOOM }));
    }

    #[test]
    fn a_declined_meeting_is_not_offered_again_but_the_next_one_is() {
        let mut pc = Pc::new();
        pc.pass(10, &[zoom()]);
        pc.calls.decline();
        assert_eq!(pc.pass(60, &[zoom()]), None);
        pc.pass(30, &[]);
        assert_eq!(pc.pass(10, &[zoom()]), Some(Notice::Started { app: ZOOM }));
    }

    #[test]
    fn music_a_voice_search_and_other_programs_are_no_meeting() {
        let mut pc = Pc::new();
        assert_eq!(pc.pass(60, &[program("com.google.Chrome.helper", false, true)]), None);
        assert_eq!(pc.pass(4, &[program("chrome.exe", true, false)]), None);
        assert_eq!(pc.pass(60, &[program("chrome.exe", false, true)]), None);
        assert_eq!(pc.pass(60, &[program("meeting-recorder.exe", true, false)]), None);
        // Other apps show their windows with this part of Edge.
        assert_eq!(pc.pass(60, &[program("msedgewebview2.exe", true, true)]), None);
    }

    #[test]
    fn a_recording_stops_some_time_after_the_meeting() {
        let mut pc = Pc::new();
        pc.pass(10, &[zoom()]);
        pc.is_recording = true;
        assert_eq!(pc.pass(600, &[zoom()]), None);
        assert_eq!(pc.pass(30, &[]), Some(Notice::Ending));
        assert!(pc.is_recording);
        assert_eq!(pc.pass(30, &[]), None);
        assert!(!pc.is_recording);
    }

    #[test]
    fn a_muted_user_and_a_lost_connection_do_not_end_the_recording() {
        let mut pc = Pc::new();
        pc.is_recording = true;
        pc.pass(10, &[zoom()]);
        assert_eq!(pc.pass(600, &[program("us.zoom.xos", false, true)]), None);
        assert_eq!(pc.pass(40, &[]), Some(Notice::Ending));
        assert_eq!(pc.pass(10, &[zoom()]), None);
        assert_eq!(pc.pass(10, &[]), None);
        assert!(pc.is_recording);
    }

    #[test]
    fn the_user_can_record_on() {
        let mut pc = Pc::new();
        pc.is_recording = true;
        pc.pass(10, &[zoom()]);
        pc.pass(30, &[]);
        pc.calls.decline();
        assert_eq!(pc.pass(600, &[]), None);
        assert!(pc.is_recording);
    }

    #[test]
    fn the_next_meeting_in_another_app_is_recorded_to_its_end() {
        let teams = || program("com.microsoft.teams2", true, true);
        let mut pc = Pc::new();
        pc.pass(10, &[zoom()]);
        pc.is_recording = true;
        pc.pass(600, &[zoom()]);
        pc.pass(20, &[]);
        assert_eq!(pc.pass(600, &[teams()]), None);
        assert!(pc.is_recording);
        assert_eq!(pc.pass(30, &[]), Some(Notice::Ending));
        pc.pass(30, &[]);
        assert!(!pc.is_recording);
    }

    #[test]
    fn a_meeting_that_overlaps_the_one_before_is_recorded_to_its_end() {
        let teams = || program("ms-teams.exe", true, true);
        let mut pc = Pc::new();
        pc.is_recording = true;
        pc.pass(600, &[zoom()]);
        pc.pass(60, &[zoom(), teams()]);
        assert_eq!(pc.pass(600, &[teams()]), None);
        assert!(pc.is_recording);
        pc.pass(60, &[]);
        assert!(!pc.is_recording);
    }

    #[test]
    fn a_voice_search_after_the_meeting_does_not_keep_the_recording_going() {
        let chrome = |listens| program("chrome.exe", listens, true);
        let mut pc = Pc::new();
        pc.is_recording = true;
        pc.pass(600, &[zoom()]);
        pc.pass(48, &[]);
        pc.pass(4, &[chrome(true)]);
        assert!(pc.is_recording);
        pc.pass(2, &[chrome(false)]);
        assert!(!pc.is_recording);
    }

    #[test]
    fn a_recording_without_a_meeting_app_goes_on() {
        let mut pc = Pc::new();
        pc.is_recording = true;
        pc.pass(600, &[]);
        assert!(pc.is_recording);
    }
}
