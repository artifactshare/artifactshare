#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod antigravity;
mod artifact_share;
mod assistant;
mod browser;
mod calendar;
mod calls;
mod finisher;
mod grok;
mod language;
#[cfg(target_os = "macos")]
mod menu;
mod model;
#[cfg(any(target_os = "macos", test))]
mod old_name;
mod opencode;
mod player;
mod skill;
mod tools;
mod updates;

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::Context;
use meeting_recorder::audio_use;
use meeting_recorder::folder::Status;
use meeting_recorder::language::Spoken;
use meeting_recorder::transcript::Segment;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, RunEvent, State, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_opener::open_url;

use crate::artifact_share::{ArtifactShare, Company, Moved, PageContent, Places, Shared, Written};
use crate::assistant::{Assistant, Desk, Revision, Ways, Work};
use crate::calendar::{Calendar, Event, Google, Identity};
use crate::calls::{Calls, Notice};
use crate::finisher::Finisher;
use crate::language::{Choice, Language};
use crate::model::{ModelState, Models};
use crate::skill::Skill;
use crate::tools::Speech;
use crate::updates::Updates;
use meeting_recorder::library::{
    Account, Library, Meeting, MeetingId, Minutes, Notes, PlannedMeeting, SharedText, Todo,
};

/// Which meeting of the calendar the user records.
#[derive(Deserialize)]
#[serde(tag = "is", rename_all = "snake_case")]
enum Planned {
    /// The one that takes place now, if there is one.
    Current,
    Event {
        id: String,
    },
    Not,
}

struct App {
    language: Choice,
    library: Library,
    trials: Library,
    finisher: Finisher,
    speech: Speech,
    models: Models,
    updates: Updates,
    share: ArtifactShare,
    /// Left by a version with a single sign-in.
    old_sign_in: PathBuf,
    desk: Arc<Desk>,
    calls: Calls,
    calendar: Calendar,
    /// How often the user started or stopped signing in to the calendar. A new one ends the last.
    calendar_sign_ins: AtomicU64,
    /// The same for Artifact Share.
    sign_ins: AtomicU64,
    /// Exists once the microphone was heard.
    mic_heard: PathBuf,
    /// Held while a recording starts, so that a double click starts one, and while the app is replaced.
    starting: Mutex<()>,
}

impl App {
    fn active_recording(&self) -> anyhow::Result<Option<MeetingId>> {
        let meetings = self.library.meetings()?;
        Ok(meetings.into_iter().find(|m| matches!(m.status, Status::Recording { .. })).map(|m| m.id))
    }

    /// Answers the recording that already runs, if there is one.
    fn start(&self, planned: Option<Event>) -> anyhow::Result<MeetingId> {
        let _starting = self.starting.lock().unwrap();
        match self.active_recording()? {
            Some(id) => Ok(id),
            None => {
                let uploads = self.companies().iter().any(|company| company.has_pages);
                let title = planned.as_ref().map(|event| event.title.clone()).unwrap_or_default();
                let planned = planned.as_ref().map(PlannedMeeting::from);
                let notes = Notes { title, planned, uploads, ..Notes::default() };
                let id = tools::record(&self.library, &notes, None)?;
                if uploads && let Err(error) = self.share.claim(&self.minutes_record(id)) {
                    eprintln!("cannot tell whose meeting {id} is: {error:#}");
                }
                Ok(id)
            }
        }
    }

    /// The assistant was given what the minutes take over.
    fn ensure_not_writing(&self, id: MeetingId) -> Answer<()> {
        if self.desk.work(id).is_busy() {
            return Err("an assistant is writing the minutes".into());
        }
        Ok(())
    }

    fn minutes_record(&self, id: MeetingId) -> PathBuf {
        self.library.shared_path(id, SharedText::Minutes)
    }

    fn companies(&self) -> Vec<Company> {
        self.share.companies().unwrap_or_else(|error| {
            eprintln!("cannot read the accounts: {error:#}");
            Vec::new()
        })
    }

    /// Learns for as long as the app runs whether the workspaces of the user have pages for meetings.
    fn watch_pages(&self) {
        const PERIOD: Duration = Duration::from_secs(60 * 60);
        loop {
            if let Err(error) = self.adopt_old_sign_in() {
                eprintln!("cannot take over the earlier sign-in: {error:#}");
            }
            for company in self.companies().iter().filter(|company| company.signed_in) {
                self.look_for_pages(&company.id);
            }
            std::thread::sleep(PERIOD);
        }
    }

    fn look_for_pages(&self, company: &str) {
        if let Err(error) = self.share.look_for_pages(company) {
            eprintln!("cannot ask for the pages of meetings: {error:#}");
        }
    }

    /// Versions with a single sign-in did not always note whose a meeting was.
    fn adopt_old_sign_in(&self) -> anyhow::Result<()> {
        let meetings = self.library.meetings()?;
        self.share.adopt(&self.old_sign_in, |claim| {
            for Meeting { id, .. } in meetings {
                let claimed = self
                    .goes_to_artifact_share(id)
                    .and_then(|goes| if goes { claim(&self.minutes_record(id)) } else { Ok(()) });
                if let Err(error) = claimed {
                    eprintln!("cannot tell whose meeting {id} is: {error:#}");
                }
            }
        })
    }

    fn english(&self, meeting: &Meeting) -> Option<English> {
        let has_unread = matches!(meeting.status, Status::Transcribed)
            && self.library.has_unread(meeting.id).inspect_err(|error| eprintln!("{error:#}")).ok()?;
        has_unread.then(|| match self.models.english() {
            _ if self.finisher.is_unreadable(meeting.id) => English::Failed,
            ModelState::Missing => English::Downloading { share: 0.0 },
            ModelState::Downloading { share } => English::Downloading { share },
            ModelState::Waiting { .. } => English::Waiting,
            ModelState::Ready => English::Reading,
        })
    }

    fn goes_to_artifact_share(&self, id: MeetingId) -> anyhow::Result<bool> {
        Ok(self.has_files(id) || self.library.notes(id)?.uploads)
    }

    /// Whether the meeting may have files on Artifact Share.
    fn has_files(&self, id: MeetingId) -> bool {
        [SharedText::Transcript, SharedText::Minutes].iter().any(|text| {
            let record = self.library.shared_path(id, *text);
            record.exists() || artifact_share::is_unsure(&record)
        })
    }

    fn upload(&self, id: MeetingId, companies: &[Company]) -> anyhow::Result<Upload> {
        let stamp = self.library.stamp(id)?;
        let record = self.minutes_record(id);
        let page = match artifact_share::shared(&record)? {
            None if artifact_share::is_unsure(&record) => Page::Unsure,
            None => Page::None,
            Some(shared) if shared.gone => Page::Gone,
            Some(shared) if shared.stamp == stamp && shared.edited => Page::Edited,
            Some(shared) if shared.stamp == stamp => Page::Current,
            Some(_) => Page::Old,
        };
        let company = self.library.account(id)?.map(|account| company_of(account, companies));
        Ok(Upload {
            on: self.library.notes(id)?.uploads,
            page,
            stamp,
            has_files: self.has_files(id),
            company,
        })
    }

    /// Looks for meetings in other apps for as long as the app runs.
    fn watch_calls(&self, tauri: &AppHandle) {
        const PERIOD: Duration = Duration::from_secs(2);
        loop {
            if let Err(error) = self.look_for_calls(tauri) {
                eprintln!("cannot look for meetings: {error:#}");
            }
            std::thread::sleep(PERIOD);
        }
    }

    fn look_for_calls(&self, tauri: &AppHandle) -> anyhow::Result<()> {
        let recording = self.active_recording()?;
        let stop = self.calls.observe(Instant::now(), &audio_use::now()?, recording.is_some());
        if let Some(id) = recording.filter(|_| stop) {
            self.library.recording(id).request_stop()?;
        }
        match (self.calls.notice(), tauri.get_webview_window(NOTICE)) {
            (Some(_), None) => show_notice(tauri)?,
            (None, Some(window)) => window.close()?,
            _ => {}
        }
        Ok(())
    }
}

/// With the state of the sign-in, if there is one.
fn company_of(account: Account, companies: &[Company]) -> Company {
    let known = companies.iter().find(|company| company.id == account.id);
    known.cloned().unwrap_or_else(|| account.into())
}

const MAIN: &str = "main";
const NOTICE: &str = "notice";

/// The link that a web page opens the app with.
const RECORD_LINK: &str = "artifact-share://record";

fn show_main(tauri: &AppHandle) -> tauri::Result<()> {
    let Some(window) = tauri.get_webview_window(MAIN) else { return Ok(()) };
    window.unminimize()?;
    window.set_focus()
}

/// Shows where a recording starts. Any web page can open the link, so it never starts one itself.
fn follow_link(tauri: &AppHandle, urls: &[Url]) {
    if !urls.iter().any(is_record_link) {
        return;
    }
    if let Err(error) = show_main(tauri).and_then(|()| tauri.emit_to(MAIN, "new-meeting", ())) {
        eprintln!("cannot follow the link: {error}");
    }
}

/// Browsers may add a slash at the end.
fn is_record_link(url: &Url) -> bool {
    url.as_str().trim_end_matches('/') == RECORD_LINK
}

/// A small window in the corner, over the meeting. Unlike a notification of the system, it needs no
/// permission and has buttons on every system.
fn show_notice(tauri: &AppHandle) -> tauri::Result<()> {
    const WIDTH: f64 = 376.0;
    const HEIGHT: f64 = 168.0;
    const MARGIN: f64 = 16.0;
    let window = WebviewWindowBuilder::new(tauri, NOTICE, WebviewUrl::App("index.html#notice".into()))
        .title("Artifact Share Meetings")
        .inner_size(WIDTH, HEIGHT)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
        .accept_first_mouse(true)
        .visible(false)
        .build()?;
    if let Some(monitor) = tauri.primary_monitor()? {
        let (area, scale) = (monitor.work_area(), monitor.scale_factor());
        window.set_position(PhysicalPosition::new(
            area.position.x + area.size.width as i32 - ((WIDTH + MARGIN) * scale) as i32,
            area.position.y + (MARGIN * scale) as i32,
        ))?;
    }
    window.show()
}

/// Where the page of a meeting on Artifact Share stands.
#[derive(Serialize)]
struct Upload {
    /// The user lets the meeting go there.
    on: bool,
    page: Page,
    /// `Library::stamp` of the texts on this PC.
    stamp: String,
    has_files: bool,
    /// The account that the meeting belongs to, once that is known.
    company: Option<Company>,
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum Page {
    None,
    /// It was sent, but the answer never came.
    Unsure,
    /// The texts on this PC changed since.
    Old,
    Current,
    /// The page was changed there, so the minutes on this PC were not sent.
    Edited,
    /// The user deleted it there or gave it away.
    Gone,
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum English {
    Downloading {
        share: f64,
    },
    /// The download stopped. The next try comes by itself.
    Waiting,
    Reading,
    Failed,
}

#[derive(Serialize)]
struct MeetingView {
    #[serde(flatten)]
    meeting: Meeting,
    remaining_seconds: Option<f64>,
    /// Why there is no transcript.
    failure: Option<String>,
    /// What becomes of the utterances in English that the transcript still lacks.
    english: Option<English>,
    /// The transcript is being made anew, and the previous one can be taken back.
    has_previous: bool,
    /// A part of the transcript is done, and it goes on from there.
    has_begun: bool,
    /// What becomes of the minutes.
    work: Work,
    /// Not there when the files could not be read.
    upload: Option<Upload>,
}

#[derive(Serialize)]
struct Detail {
    notes: Notes,
    segments: Vec<Segment>,
    /// Whether the texts were saved to Artifact Share.
    transcript_shared: bool,
    minutes_shared: bool,
}

#[derive(Serialize)]
struct MinutesView {
    work: Work,
    minutes: Option<Minutes>,
}

/// What is left to do before the first transcript.
#[derive(Serialize)]
struct Setup {
    model: ModelState,
    english_model: ModelState,
    mic_heard: bool,
    version: String,
    update: updates::State,
    /// The accounts on Artifact Share that the user signed in to.
    companies: Vec<Company>,
}

type Answer<T> = Result<T, String>;

fn text(error: anyhow::Error) -> String {
    format!("{error:#}")
}

#[tauri::command(async)]
fn meetings(app: State<Arc<App>>) -> Answer<Vec<MeetingView>> {
    let meetings = app.library.meetings().map_err(text)?;
    let companies = app.companies();
    let view = |meeting: Meeting| MeetingView {
        remaining_seconds: match meeting.status {
            Status::Transcribing { progress } => app.finisher.remaining(meeting.id, progress),
            _ => None,
        },
        failure: app.finisher.failure(meeting.id),
        english: app.english(&meeting),
        work: app.desk.work(meeting.id),
        has_previous: app.library.recording(meeting.id).has_previous_transcript(),
        has_begun: app.library.recording(meeting.id).has_begun_transcript(),
        upload: app.upload(meeting.id, &companies).inspect_err(|error| eprintln!("{error:#}")).ok(),
        meeting,
    };
    Ok(meetings.into_iter().map(view).collect())
}

#[tauri::command(async)]
fn setup(app: State<Arc<App>>, tauri: AppHandle) -> Setup {
    Setup {
        model: app.models.state(),
        english_model: app.models.english(),
        mic_heard: app.mic_heard.exists(),
        version: tauri.package_info().version.to_string(),
        update: app.updates.state(app.finisher.is_idle() && app.desk.is_idle()),
        companies: app.companies(),
    }
}

/// Returns at once. `setup` tells how the download goes.
#[tauri::command(async)]
fn download_english(app: State<Arc<App>>) {
    app.models.want_english();
}

/// Returns at once. `setup` tells how the check goes.
#[tauri::command(async)]
fn check_update(app: State<Arc<App>>, tauri: AppHandle) {
    start_update_check(&app, &tauri);
}

fn start_update_check(app: &Arc<App>, tauri: &AppHandle) {
    if app.updates.begin() {
        let (app, tauri) = (app.clone(), tauri.clone());
        std::thread::spawn(move || app.updates.finish(&tauri));
    }
}

/// Checks from the menu bar. The settings show how it goes.
#[cfg(target_os = "macos")]
fn follow_menu(tauri: &AppHandle, item: &str) {
    if item != menu::CHECK_UPDATE {
        return;
    }
    start_update_check(&tauri.state::<Arc<App>>(), tauri);
    if let Err(error) = show_main(tauri).and_then(|()| tauri.emit_to(MAIN, "update-check", ())) {
        eprintln!("cannot show the update check: {error}");
    }
}

/// Does not return when it worked, because the new version starts.
#[tauri::command(async)]
fn update(app: State<Arc<App>>, tauri: AppHandle) -> Answer<()> {
    let _starting = app.starting.lock().unwrap();
    if app.active_recording().map_err(text)?.is_some() || !app.finisher.pause() {
        return Err("a meeting is being worked on".into());
    }
    let installed = app.updates.install();
    if let Err(error) = installed {
        app.finisher.resume();
        return Err(text(error));
    }
    tauri.restart()
}

/// Answers whether the microphone delivers sound.
#[tauri::command(async)]
fn try_recording(app: State<Arc<App>>) -> Answer<bool> {
    let _starting = app.starting.lock().unwrap();
    let try_it = || -> anyhow::Result<bool> {
        let heard = tools::try_recording(&app.trials)?;
        if heard {
            std::fs::write(&app.mic_heard, "")?;
        }
        Ok(heard)
    };
    try_it().map_err(text)
}

/// Where the user allows the app to use the microphone.
#[tauri::command(async)]
fn open_mic_settings() -> Answer<()> {
    const PAGE: &str = if cfg!(windows) {
        "ms-settings:privacy-microphone"
    } else {
        "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Microphone"
    };
    open_url(PAGE, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn language(app: State<Arc<App>>) -> Language {
    app.language.now()
}

#[tauri::command(async)]
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
fn choose_language(app: State<Arc<App>>, tauri: AppHandle, language: Language) -> Answer<()> {
    app.language.choose(language).map_err(text)?;
    #[cfg(target_os = "macos")]
    if let Err(error) = menu::show(&tauri, language) {
        eprintln!("cannot change the language of the menu: {error}");
    }
    Ok(())
}

#[tauri::command(async)]
fn start(app: State<Arc<App>>, planned: Planned) -> Answer<MeetingId> {
    let event = match planned {
        Planned::Current => app.calendar.current(),
        Planned::Event { id } => app.calendar.event(&id),
        Planned::Not => None,
    };
    app.start(event).map_err(text)
}

/// What is left of today in the calendar.
#[tauri::command(async)]
fn calendar(app: State<Arc<App>>) -> Answer<calendar::View> {
    app.calendar.view().map_err(text)
}

/// Returns once the user has agreed in the browser.
#[tauri::command(async)]
fn connect_calendar(app: State<Arc<App>>) -> Answer<()> {
    let turn = app.calendar_sign_ins.fetch_add(1, Ordering::Relaxed) + 1;
    let cancelled = || app.calendar_sign_ins.load(Ordering::Relaxed) != turn;
    app.calendar
        .connect(app.language.now(), |page| Ok(open_url(page, None::<&str>)?), cancelled)
        .map_err(text)
}

#[tauri::command]
fn cancel_calendar(app: State<Arc<App>>) {
    app.calendar_sign_ins.fetch_add(1, Ordering::Relaxed);
}

#[tauri::command(async)]
fn disconnect_calendar(app: State<Arc<App>>) -> Answer<()> {
    app.calendar.disconnect().map_err(text)
}

#[tauri::command(async)]
fn notice(app: State<Arc<App>>) -> Option<Notice> {
    app.calls.notice()
}

/// Does what the notice offers, or not.
#[tauri::command(async)]
fn answer_notice(app: State<Arc<App>>, tauri: AppHandle, accept: bool) -> Answer<()> {
    match app.calls.notice() {
        Some(Notice::Started { .. }) if accept => {
            app.start(app.calendar.current()).map_err(text)?;
            // The recording runs, so a window that does not come up is no failure.
            let _ = show_main(&tauri);
        }
        Some(Notice::Ending) if accept => {
            if let Some(id) = app.active_recording().map_err(text)? {
                app.library.recording(id).request_stop().map_err(text)?;
            }
        }
        _ => {}
    }
    app.calls.decline();
    if let Some(window) = tauri.get_webview_window(NOTICE) {
        window.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command(async)]
fn stop(app: State<Arc<App>>, id: MeetingId) -> Answer<()> {
    app.library.recording(id).request_stop().map_err(text)
}

#[tauri::command(async)]
fn notes(app: State<Arc<App>>, id: MeetingId) -> Answer<Notes> {
    app.library.notes(id).map_err(text)
}

#[tauri::command(async)]
fn save_notes(app: State<Arc<App>>, id: MeetingId, notes: Notes) -> Answer<()> {
    app.library.save_notes(id, &notes).map_err(text)
}

#[tauri::command(async)]
fn detail(app: State<Arc<App>>, id: MeetingId) -> Answer<Detail> {
    let is_shared =
        |text| artifact_share::shared(&app.library.shared_path(id, text)).map(|shared| shared.is_some());
    Ok(Detail {
        notes: app.library.notes(id).map_err(text)?,
        segments: app.library.segments(id).map_err(text)?,
        transcript_shared: is_shared(SharedText::Transcript).map_err(text)?,
        minutes_shared: is_shared(SharedText::Minutes).map_err(text)?,
    })
}

#[tauri::command(async)]
fn retry(app: State<Arc<App>>, id: MeetingId) {
    app.finisher.retry(id);
}

/// Makes the transcript anew. The previous one stays until that is done.
#[tauri::command(async)]
fn redo(app: State<Arc<App>>, id: MeetingId, spoken: Spoken) -> Answer<()> {
    app.finisher.redo(&app.library, id, spoken).map_err(text)
}

#[tauri::command(async)]
fn go_back(app: State<Arc<App>>, id: MeetingId) -> Answer<()> {
    app.finisher.go_back(&app.library, id).map_err(text)
}

#[tauri::command(async)]
fn delete(app: State<Arc<App>>, id: MeetingId) -> Answer<()> {
    app.desk.stop(id);
    app.finisher.delete(&app.library, id).map_err(text)
}

/// Returns once the user has answered in the browser, with nothing when they refused.
#[tauri::command(async)]
fn sign_in(app: State<Arc<App>>) -> Answer<Option<Company>> {
    let turn = app.sign_ins.fetch_add(1, Ordering::Relaxed) + 1;
    let cancelled = || app.sign_ins.load(Ordering::Relaxed) != turn;
    let open = |page: &str| Ok(open_url(page, None::<&str>)?);
    app.share.sign_in(&computer_name(), app.language.now(), open, cancelled).map_err(text)
}

/// Ends the sign-in to one company. Its meetings stay on this PC.
#[tauri::command(async)]
fn sign_out(app: State<Arc<App>>, company: String) -> Answer<()> {
    app.share.sign_out(&company).map_err(text)
}

/// Lets a meeting belong to a company, also when it belonged to another one.
#[tauri::command(async)]
fn choose_company(app: State<Arc<App>>, id: MeetingId, company: String) -> Answer<()> {
    app.ensure_not_writing(id)?;
    let owner = |id| app.library.account(id).map(|account| account.map(|account| account.id)).map_err(text);
    if owner(id)?.as_ref() != Some(&company) {
        let records =
            [SharedText::Minutes, SharedText::Transcript].map(|kind| app.library.shared_path(id, kind));
        app.share.hand_over(&records, &company).map_err(text)?;
    }
    app.library.settle_company(id).map_err(text)
}

/// Tells which meeting came before this one, whose company, name and open to-dos it takes over.
#[tauri::command(async)]
fn follow(app: State<Arc<App>>, id: MeetingId, earlier: Option<MeetingId>) -> Answer<()> {
    app.ensure_not_writing(id)?;
    app.library.follow(id, earlier).map_err(text)
}

/// Deletes the meetings of a company from this PC, as many as possible.
#[tauri::command(async)]
fn delete_meetings(app: State<Arc<App>>, company: String) -> Answer<()> {
    let delete = |id| {
        if app.library.account(id)?.is_some_and(|account| account.id == company) {
            app.desk.stop(id);
            app.finisher.delete(&app.library, id)?;
        }
        anyhow::Ok(())
    };
    let meetings = app.library.meetings().map_err(text)?;
    let results: Vec<_> = meetings.into_iter().map(|Meeting { id, .. }| delete(id)).collect();
    results.into_iter().collect::<anyhow::Result<()>>().map_err(text)
}

#[tauri::command]
fn cancel_sign_in(app: State<Arc<App>>) {
    app.sign_ins.fetch_add(1, Ordering::Relaxed);
}

#[derive(Serialize)]
struct Saved {
    url: String,
    /// The file was changed there and keeps that text.
    edited: bool,
}

/// Saves the text where only the user can open it.
#[tauri::command(async)]
fn save_shared(app: State<Arc<App>>, id: MeetingId, text: SharedText, markdown: String) -> Answer<Saved> {
    let name = match text {
        SharedText::Transcript => "transcript.md",
        SharedText::Minutes => "minutes.md",
    };
    let shared = app.share.save_file(&app.library.shared_path(id, text), name, &markdown);
    shared.map(|Shared { url, edited, .. }| Saved { url, edited }).map_err(self::text)
}

/// Brings the page of a meeting on Artifact Share up to date.
#[tauri::command(async)]
fn save_page(
    app: State<Arc<App>>,
    id: MeetingId,
    markdown: String,
    meeting: Value,
    stamp: String,
    again: bool,
) -> Answer<()> {
    let record = app.minutes_record(id);
    let page = PageContent { markdown: &markdown, meeting: &meeting, stamp: &stamp };
    // The user may have changed their mind since the texts were read.
    let is_wanted = || Ok(again || app.library.notes(id)?.uploads);
    app.share.save_page(&record, &page, again, is_wanted).map_err(text)
}

/// Notices when the user deleted the page of a meeting.
#[tauri::command(async)]
fn look_for_page(app: State<Arc<App>>, id: MeetingId) -> Answer<()> {
    app.share.look_for_page(&app.minutes_record(id)).map_err(text)
}

#[derive(Serialize)]
struct PlacesView {
    #[serde(flatten)]
    places: Places,
    /// The project that the user last shared this meeting or the ones before it with.
    usual: Option<String>,
}

/// Where the minutes of a meeting can be shared, and where they are now.
#[tauri::command(async)]
fn places(app: State<Arc<App>>, id: MeetingId) -> Answer<PlacesView> {
    let usual = app.library.usual_project(id).map_err(text)?;
    Ok(PlacesView { places: app.share.places(&app.minutes_record(id)).map_err(text)?, usual })
}

/// Opens the browser, where the user chooses the projects that the app can share with.
#[tauri::command(async)]
fn choose_projects(app: State<Arc<App>>, id: MeetingId) -> Answer<()> {
    open(&app.share.choose_url(&app.minutes_record(id)).map_err(text)?)
}

/// Shares the minutes with a project, which the next one then offers. Without a
/// project, only the user can open them again.
#[tauri::command(async)]
fn share_with(app: State<Arc<App>>, id: MeetingId, project: Option<String>, notify: bool) -> Answer<Moved> {
    let moved = app.share.share_with(&app.minutes_record(id), project.as_deref(), notify).map_err(text)?;
    if moved == Moved::Done
        && let Some(project) = project
        && let Err(error) = app.library.remember_project(id, &project)
    {
        eprintln!("cannot keep the project of the meeting: {error:#}");
    }
    Ok(moved)
}

/// The minutes that an assistant in the browser wrote on Artifact Share, as Markdown.
#[tauri::command(async)]
fn minutes_there(app: State<Arc<App>>, id: MeetingId) -> Answer<Option<Written>> {
    app.share.written_there(&app.minutes_record(id)).map_err(text)
}

/// Keeps what `minutes_there` answered, as `minutes`, unless this PC has minutes by now.
#[tauri::command(async)]
fn take_minutes(
    app: State<Arc<App>>,
    id: MeetingId,
    minutes: Minutes,
    carried: Vec<Todo>,
    version: String,
    markdown: String,
) -> Answer<()> {
    if app.desk.work(id).is_busy() || app.library.minutes(id).map_err(text)?.is_some() {
        return Err("the meeting has minutes".into());
    }
    app.library.replace_minutes(id, &minutes, &carried).map_err(text)?;
    app.share.take_over(&app.minutes_record(id), version, &markdown).map_err(text)
}

#[tauri::command(async)]
fn page_stamp(app: State<Arc<App>>, id: MeetingId) -> Answer<String> {
    app.library.stamp(id).map_err(text)
}

/// Without minutes, the page of a meeting opens at its transcript. `has_minutes` tells that there are
/// some that this PC could not read.
#[tauri::command(async)]
fn open_shared(app: State<Arc<App>>, id: MeetingId, text: SharedText, has_minutes: bool) -> Answer<()> {
    let shared = artifact_share::shared(&app.library.shared_path(id, text)).map_err(self::text)?;
    let mut url = shared.ok_or("the text was not saved")?.url;
    if !has_minutes
        && matches!(text, SharedText::Minutes)
        && app.library.minutes(id).map_err(self::text)?.is_none()
    {
        url += "?panel=transcript";
    }
    open(&url)
}

/// The assistants on this PC that the user is signed in to.
#[tauri::command(async)]
fn assistants() -> Vec<Assistant> {
    assistant::ready()
}

/// How the app asks them, for the user who wants to know.
#[tauri::command(async)]
fn assistant_ways(app: State<Arc<App>>) -> Ways {
    app.desk.ways()
}

#[tauri::command(async)]
fn open_assistant_guide(assistant: Assistant) -> Answer<()> {
    open(assistant::guide(assistant))
}

/// `is_queued` tells that they start by themselves, as the user asked for when the recording ended.
#[tauri::command(async)]
fn write_minutes(
    app: State<Arc<App>>,
    id: MeetingId,
    assistant: Assistant,
    request: String,
    carried: Vec<Todo>,
    is_queued: bool,
) -> Answer<()> {
    let (asker, keeper) = (app.inner().clone(), app.inner().clone());
    let is_wanted = move || Ok(!is_queued || asker.library.notes(id)?.minutes_by.is_some());
    // After a stop, the user may already have asked an assistant by hand, whose work goes on.
    if !is_wanted().map_err(text)? {
        return Ok(());
    }
    let seen = carried.clone();
    let save = move |minutes: &Minutes| keeper.library.replace_minutes(id, minutes, &seen);
    app.desk.start(id, assistant, request, carried, is_wanted, save);
    Ok(())
}

/// Has the assistant change the minutes as the user told it to. Answers what it says about that, or
/// nothing if it was stopped.
#[tauri::command(async)]
fn revise_minutes(
    app: State<Arc<App>>,
    id: MeetingId,
    assistant: Assistant,
    request: String,
) -> Answer<Option<String>> {
    let save = |revision: Revision| {
        let minutes = app.library.minutes(id)?.context("the meeting has no minutes")?;
        app.library.save_minutes(id, &revision.change(minutes))
    };
    app.desk.revise(id, assistant, &request, save).map_err(text)
}

#[tauri::command(async)]
fn stop_minutes(app: State<Arc<App>>, id: MeetingId) {
    app.desk.stop(id);
}

#[tauri::command(async)]
fn minutes(app: State<Arc<App>>, id: MeetingId) -> Answer<MinutesView> {
    // In this order, so that minutes that are finished in between are not missed.
    let work = app.desk.work(id);
    Ok(MinutesView { work, minutes: app.library.minutes(id).map_err(text)? })
}

/// What the meeting `id` takes over from `earlier`.
#[tauri::command(async)]
fn open_todos(app: State<Arc<App>>, earlier: MeetingId, id: MeetingId) -> Answer<Vec<Todo>> {
    app.library.open_todos(earlier, id).map_err(text)
}

/// Keeps what the user changed in the minutes, whose to-dos were on the screen as `seen`.
#[tauri::command(async)]
fn save_minutes(app: State<Arc<App>>, id: MeetingId, minutes: Minutes, seen: Vec<Todo>) -> Answer<()> {
    if app.desk.work(id).is_busy() {
        return Err("an assistant is writing the minutes".into());
    }
    app.library.edit_minutes(id, &minutes, &seen).map_err(text)
}

/// Whether the AI agents on this PC can read the meetings.
#[tauri::command(async)]
fn agent_skill() -> Skill {
    skill::state()
}

#[tauri::command(async)]
fn install_agent_skill() -> Answer<()> {
    skill::install().map_err(text)
}

#[tauri::command(async)]
fn remove_agent_skill() -> Answer<()> {
    skill::remove().map_err(text)
}

/// Opens a new chat in the browser with `prompt` in its input field.
#[tauri::command(async)]
fn ask_assistant(assistant: Assistant, prompt: String) -> Answer<()> {
    let page = match assistant {
        Assistant::Claude => "https://claude.ai/new",
        Assistant::ChatGpt => "https://chatgpt.com/",
        Assistant::Antigravity | Assistant::Grok | Assistant::OpenCode => {
            return Err("it has no page for a new chat".into());
        }
    };
    open(Url::parse_with_params(page, [("q", prompt)]).map_err(|e| e.to_string())?.as_str())
}

fn open(url: &str) -> Answer<()> {
    if !url.starts_with("https://") {
        return Err(format!("not a web page: {url}"));
    }
    open_url(url, None::<&str>).map_err(|e| e.to_string())
}

fn computer_name() -> String {
    sysinfo::System::host_name().unwrap_or_default()
}

fn main() {
    #[cfg(target_os = "macos")]
    if old_name::reopen_as_new() {
        return;
    }
    let builder = tauri::Builder::default();
    // Has to come first. A second start, such as by a link, ends there and shows the first app.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|tauri, _, _| {
        let _ = show_main(tauri);
    }));
    let app = builder
        .register_asynchronous_uri_scheme_protocol(player::SCHEME, |context, request, responder| {
            let app = context.app_handle().state::<Arc<App>>().inner().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(player::answer(&app.library, &request));
            });
        })
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            meetings,
            setup,
            download_english,
            check_update,
            update,
            try_recording,
            open_mic_settings,
            language,
            choose_language,
            start,
            calendar,
            connect_calendar,
            cancel_calendar,
            disconnect_calendar,
            stop,
            notice,
            answer_notice,
            notes,
            save_notes,
            detail,
            retry,
            redo,
            go_back,
            delete,
            sign_in,
            cancel_sign_in,
            sign_out,
            choose_company,
            follow,
            delete_meetings,
            save_shared,
            minutes_there,
            take_minutes,
            save_page,
            look_for_page,
            places,
            choose_projects,
            share_with,
            page_stamp,
            open_shared,
            assistants,
            assistant_ways,
            open_assistant_guide,
            minutes,
            write_minutes,
            revise_minutes,
            save_minutes,
            open_todos,
            stop_minutes,
            ask_assistant,
            agent_skill,
            install_agent_skill,
            remove_agent_skill
        ])
        .setup(|tauri| {
            let data = tauri.path().app_local_data_dir()?;
            let models = data.join("models");
            let app = Arc::new(App {
                language: Choice(data.join("language.json")),
                library: Library::new(data.join("meetings")),
                trials: Library::new(data.join("trials")),
                finisher: Finisher::default(),
                models: Models::new(&models),
                updates: Updates::default(),
                share: ArtifactShare::new(artifact_share::SERVER, data.join("accounts")),
                old_sign_in: data.join("artifact-share.json"),
                desk: Arc::new(Desk::new(data.join("assistant-runs"))),
                calls: Calls::default(),
                calendar: Calendar::new(
                    Identity::of_this_build(),
                    Google::default(),
                    data.join("google-calendar.json"),
                ),
                calendar_sign_ins: AtomicU64::new(0),
                sign_ins: AtomicU64::new(0),
                speech: Speech {
                    runtimes: tauri.path().resource_dir()?.join("runtimes"),
                    speakers: tauri.path().resource_dir()?.join("speakers"),
                    models,
                },
                mic_heard: data.join("mic-heard"),
                starting: Mutex::new(()),
            });
            app.library.prepare()?;
            if let Err(error) = app.library.link_series() {
                eprintln!("cannot link the meetings of a series: {error:#}");
            }
            if let Err(error) = skill::refresh() {
                eprintln!("cannot bring the skill for agents up to date: {error:#}");
            }
            tauri.manage(app.clone());
            #[cfg(target_os = "macos")]
            {
                menu::show(tauri.handle(), app.language.now())?;
                tauri.on_menu_event(|tauri, event| follow_menu(tauri, event.id().as_ref()));
            }
            let handle = tauri.handle().clone();
            tauri.deep_link().on_open_url(move |event| follow_link(&handle, &event.urls()));
            let downloader = app.clone();
            std::thread::spawn(move || downloader.models.download());
            if !cfg!(debug_assertions) {
                let (updater, tauri) = (app.clone(), tauri.handle().clone());
                std::thread::spawn(move || updater.updates.run(&tauri));
            }
            let asker = app.clone();
            std::thread::spawn(move || asker.watch_pages());
            let (watcher, handle) = (app.clone(), tauri.handle().clone());
            std::thread::spawn(move || watcher.watch_calls(&handle));
            std::thread::spawn(move || app.finisher.run(&app.library, &app.speech, &app.models));
            Ok(())
        })
        .on_window_event(|window, event| {
            let WindowEvent::CloseRequested { api, .. } = event else { return };
            let app = window.state::<Arc<App>>();
            if window.label() == NOTICE {
                app.calls.decline();
            } else if app.active_recording().is_ok_and(|id| id.is_some()) {
                // Closing the window must not end a meeting's recording by accident.
                api.prevent_close();
                let _ = window.minimize();
            } else {
                // Otherwise an open notice would keep the app running.
                window.app_handle().exit(0);
            }
        })
        .build(tauri::generate_context!())
        .expect("cannot start the app");
    app.run(|tauri, event| {
        if let RunEvent::Exit = event {
            let app = tauri.state::<Arc<App>>();
            // Nothing would show a recording that goes on without the app.
            if let Ok(Some(id)) = app.active_recording() {
                let _ = app.library.recording(id).request_stop();
            }
            app.finisher.stop();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_record_link_is_followed() {
        let is_followed = |url: &str| is_record_link(&Url::parse(url).unwrap());
        assert!(is_followed("artifact-share://record"));
        assert!(is_followed("artifact-share://record/"));
        assert!(!is_followed("artifact-share://delete"));
        assert!(!is_followed("https://record/"));
    }
}
