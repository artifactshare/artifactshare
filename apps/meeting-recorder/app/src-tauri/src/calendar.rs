//! Reads the meetings of today from the user's Google calendar, to name a recording and to link it to the
//! one before it. Reads only the calendars that the user owns, and never changes them.
//!
//! The user signs in to Google in the browser, which hands the answer to a port of this PC (RFC 8252).

use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail, ensure};
use base64::Engine;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use jiff::{Timestamp, ToSpan, ZonedDateTime};
use meeting_recorder::library::PlannedMeeting;
use reqwest::blocking::Client;
use reqwest::{StatusCode, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::artifact_share::{read, remove, write_private};

const SCOPE: &str = "https://www.googleapis.com/auth/calendar.events.owned.readonly";
const FRESH: Duration = Duration::from_secs(45);
const PATIENCE: Duration = Duration::from_secs(300);
/// People start a recording a little before the meeting.
const EARLY_MS: i64 = 10 * 60 * 1000;
/// Tells where the user works or what they do all day, so it is no meeting.
const WHOLE_SHIFT_MS: i64 = 4 * 60 * 60 * 1000;

/// What Google knows the app by. A program that everyone can download keeps no secret, so Google does not
/// treat this one as such. It is not in the source because others would then use it as their own.
#[derive(Clone)]
pub struct Identity {
    pub id: String,
    pub secret: String,
}

impl Identity {
    /// Only the released app has one.
    pub fn of_this_build() -> Option<Self> {
        let given = |value: Option<&str>| value.filter(|value| !value.is_empty()).map(String::from);
        Some(Self {
            id: given(option_env!("GOOGLE_CALENDAR_CLIENT_ID"))?,
            secret: given(option_env!("GOOGLE_CALENDAR_CLIENT_SECRET"))?,
        })
    }
}

/// Where Google answers.
pub struct Google {
    pub sign_in: String,
    pub token: String,
    pub revoke: String,
    pub events: String,
}

impl Default for Google {
    fn default() -> Self {
        Self {
            sign_in: "https://accounts.google.com/o/oauth2/v2/auth".into(),
            token: "https://oauth2.googleapis.com/token".into(),
            revoke: "https://oauth2.googleapis.com/revoke".into(),
            events: "https://www.googleapis.com/calendar/v3/calendars/primary/events".into(),
        }
    }
}

pub struct Calendar {
    identity: Option<Identity>,
    google: Google,
    credential: PathBuf,
    client: Client,
    state: Mutex<State>,
    /// Apart from the rest, since a recording must not wait until Google answers.
    events: Mutex<Vec<Event>>,
}

#[derive(Default)]
struct State {
    access: Option<(String, Instant)>,
    asked: Option<Instant>,
    failed: bool,
    account: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Credential {
    /// Gone once Google does not accept it any more.
    refresh_token: Option<String>,
}

/// A meeting in the calendar.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Event {
    pub id: String,
    /// The same for all that repeat.
    #[serde(skip)]
    pub series: String,
    pub title: String,
    /// In milliseconds, as the ids of the recorded ones.
    pub start: i64,
    pub end: i64,
}

impl From<&Event> for PlannedMeeting {
    fn from(event: &Event) -> Self {
        Self { id: event.id.clone(), series: event.series.clone() }
    }
}

/// The calendar for the screen.
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum View {
    /// This build cannot sign in to Google.
    Unavailable,
    Off {
        /// The user has to sign in again.
        expired: bool,
    },
    On {
        account: Option<String>,
        events: Vec<Event>,
        /// The last try to read it failed, so the events may be old.
        failed: bool,
    },
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    expires_in: u64,
    refresh_token: Option<String>,
    #[serde(default)]
    scope: String,
}

impl Calendar {
    pub fn new(identity: Option<Identity>, google: Google, credential: PathBuf) -> Self {
        let client = Client::builder().timeout(Duration::from_secs(15)).build().unwrap_or_default();
        Self { identity, google, credential, client, state: Mutex::default(), events: Mutex::default() }
    }

    /// What is left of today, read anew when it is older than a moment.
    pub fn view(&self) -> Result<View> {
        if self.identity.is_none() {
            return Ok(View::Unavailable);
        }
        let mut state = self.state.lock().unwrap();
        let Some(credential) = read::<Credential>(&self.credential)? else {
            return Ok(View::Off { expired: false });
        };
        let Some(token) = credential.refresh_token else { return Ok(View::Off { expired: true }) };
        if state.asked.is_none_or(|asked| asked.elapsed() > FRESH) {
            state.asked = Some(Instant::now());
            match self.read_day(&mut state, &token) {
                Ok(true) => state.failed = false,
                Ok(false) => {
                    *state = State::default();
                    self.events.lock().unwrap().clear();
                    write_private(&self.credential, &Credential { refresh_token: None })?;
                    return Ok(View::Off { expired: true });
                }
                Err(error) => {
                    eprintln!("cannot read the calendar: {error:#}");
                    state.failed = true;
                }
            }
        }
        let now = Timestamp::now().as_millisecond();
        let events = self.events.lock().unwrap().iter().filter(|event| event.end > now).cloned().collect();
        Ok(View::On { account: state.account.clone(), events, failed: state.failed })
    }

    pub fn event(&self, id: &str) -> Option<Event> {
        self.events.lock().unwrap().iter().find(|event| event.id == id).cloned()
    }

    /// The meeting that takes place at this time, unless there are several.
    pub fn current(&self) -> Option<Event> {
        only_at(&self.events.lock().unwrap(), Timestamp::now().as_millisecond())
    }

    /// Lets the user sign in. `open` shows a page in the browser.
    pub fn connect(&self, open: impl FnOnce(&str) -> Result<()>, cancelled: impl Fn() -> bool) -> Result<()> {
        let identity = self.identity.as_ref().context("this build cannot sign in to Google")?;
        let door = TcpListener::bind("127.0.0.1:0")?;
        let redirect = format!("http://127.0.0.1:{}", door.local_addr()?.port());
        let (verifier, state) = (secret() + &secret(), secret());
        let challenge = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(&verifier));
        let page = Url::parse_with_params(
            &self.google.sign_in,
            [
                ("client_id", identity.id.as_str()),
                ("redirect_uri", &redirect),
                ("response_type", "code"),
                ("scope", SCOPE),
                ("code_challenge", &challenge),
                ("code_challenge_method", "S256"),
                ("state", &state),
                ("access_type", "offline"),
                // Without it, Google gives no lasting token to who signed in before.
                ("prompt", "consent"),
            ],
        )?;
        open(page.as_str())?;
        let code = wait_for_code(&door, &state, cancelled)?;
        let tokens = self
            .tokens(&[
                ("grant_type", "authorization_code"),
                ("code", &code),
                ("code_verifier", &verifier),
                ("redirect_uri", &redirect),
            ])?
            .context("Google did not accept the sign-in")?;
        ensure!(tokens.scope.split(' ').any(|scope| scope == SCOPE), "the user did not allow the calendar");
        let refresh_token = tokens.refresh_token.context("Google gave no lasting token")?;
        let mut known = self.state.lock().unwrap();
        write_private(&self.credential, &Credential { refresh_token: Some(refresh_token) })?;
        *known = State { access: Some(lasting(tokens.access_token, tokens.expires_in)), ..State::default() };
        Ok(())
    }

    /// Forgets the calendar. Google hears of it when there is a network.
    pub fn disconnect(&self) -> Result<()> {
        let mut state = self.state.lock().unwrap();
        let credential = read::<Credential>(&self.credential)?;
        remove(&self.credential)?;
        *state = State::default();
        self.events.lock().unwrap().clear();
        if let Some(token) = credential.and_then(|credential| credential.refresh_token) {
            let told = self.client.post(&self.google.revoke).form(&[("token", token)]).send();
            if let Err(error) = told.and_then(|response| response.error_for_status()) {
                eprintln!("cannot tell Google that the calendar is not used any more: {error:#}");
            }
        }
        Ok(())
    }

    /// Answers false when the user has to sign in again.
    fn read_day(&self, state: &mut State, refresh_token: &str) -> Result<bool> {
        if state.access.as_ref().is_none_or(|(_, until)| *until <= Instant::now()) {
            let asked = [("grant_type", "refresh_token"), ("refresh_token", refresh_token)];
            let Some(tokens) = self.tokens(&asked)? else { return Ok(false) };
            state.access = Some(lasting(tokens.access_token, tokens.expires_in));
        }
        let (access, _) = state.access.as_ref().context("no access")?;
        let today = ZonedDateTime::now().start_of_day()?;
        let response = self
            .client
            .get(&self.google.events)
            .bearer_auth(access)
            .query(&[
                ("timeMin", today.timestamp().to_string().as_str()),
                ("timeMax", today.checked_add(1.day())?.timestamp().to_string().as_str()),
                ("singleEvents", "true"),
                ("orderBy", "startTime"),
                ("maxResults", "100"),
                (
                    "fields",
                    "summary,items(id,recurringEventId,summary,status,eventType,start,end,\
                     attendees(self,responseStatus))",
                ),
            ])
            .send()?;
        if response.status() == StatusCode::UNAUTHORIZED {
            state.access = None;
        }
        let day: Day = response.error_for_status()?.json()?;
        state.account = day.summary;
        *self.events.lock().unwrap() = day.items.into_iter().filter_map(Item::into_event).collect();
        Ok(true)
    }

    /// Answers none when Google does not accept what the user gave the app.
    fn tokens(&self, asked: &[(&str, &str)]) -> Result<Option<Tokens>> {
        #[derive(Deserialize)]
        struct Refusal {
            error: String,
        }
        let identity = self.identity.as_ref().context("this build cannot sign in to Google")?;
        let own = [("client_id", identity.id.as_str()), ("client_secret", &identity.secret)];
        let form: Vec<_> = own.iter().chain(asked).collect();
        let response = self.client.post(&self.google.token).form(&form).send()?;
        if response.status() == StatusCode::BAD_REQUEST {
            let Refusal { error } = response.json()?;
            ensure!(error == "invalid_grant", "Google refused: {error}");
            return Ok(None);
        }
        Ok(Some(response.error_for_status()?.json()?))
    }
}

fn secret() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

fn lasting(access: String, seconds: u64) -> (String, Instant) {
    (access, Instant::now() + Duration::from_secs(seconds.saturating_sub(60)))
}

fn only_at(events: &[Event], now: i64) -> Option<Event> {
    let running = |early| {
        let runs = move |event: &&Event| event.start - early <= now && now < event.end;
        events.iter().filter(|event| event.end - event.start < WHOLE_SHIFT_MS).filter(runs)
    };
    // Of two in a row, the one that has begun is not meant by who starts early for the next.
    let mut next = running(EARLY_MS).filter(|event| event.start + EARLY_MS > now);
    match (next.next(), next.next()) {
        (Some(event), None) => Some(event.clone()),
        (Some(_), Some(_)) => None,
        (None, _) => {
            let mut all = running(0);
            all.next().filter(|_| all.next().is_none()).cloned()
        }
    }
}

#[derive(Deserialize)]
struct Day {
    summary: Option<String>,
    #[serde(default)]
    items: Vec<Item>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: String,
    recurring_event_id: Option<String>,
    #[serde(default)]
    summary: String,
    status: Option<String>,
    event_type: Option<String>,
    start: Option<Moment>,
    end: Option<Moment>,
    #[serde(default)]
    attendees: Vec<Attendee>,
}

/// Without a time, it lasts whole days.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Moment {
    date_time: Option<Timestamp>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Attendee {
    #[serde(default, rename = "self")]
    is_user: bool,
    response_status: Option<String>,
}

impl Item {
    /// Leaves out what is no meeting of the user.
    fn into_event(self) -> Option<Event> {
        let declined = |a: &Attendee| a.is_user && a.response_status.as_deref() == Some("declined");
        if self.status.as_deref() == Some("cancelled")
            || self.event_type.is_some_and(|kind| kind != "default")
            || self.attendees.iter().any(declined)
        {
            return None;
        }
        let series = self.recurring_event_id.as_deref().unwrap_or(&self.id);
        // Google splits a series in two when the user changes all that follow.
        let series = series.split_once("_R").map_or(series, |(first, _)| first).into();
        Some(Event {
            series,
            title: self.summary.trim().into(),
            start: self.start?.date_time?.as_millisecond(),
            end: self.end?.date_time?.as_millisecond(),
            id: self.id,
        })
    }
}

fn wait_for_code(door: &TcpListener, state: &str, cancelled: impl Fn() -> bool) -> Result<String> {
    door.set_nonblocking(true)?;
    let until = Instant::now() + PATIENCE;
    while Instant::now() < until {
        ensure!(!cancelled(), "the user stopped the sign-in");
        match door.accept() {
            // Other pages and programs may knock too.
            Ok((stream, _)) => match answer(stream, state) {
                Ok(Some(code)) => return code.context("the user did not allow the calendar"),
                Ok(None) => {}
                Err(error) => eprintln!("cannot answer the browser: {error:#}"),
            },
            Err(error) if error.kind() == ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(error) => return Err(error.into()),
        }
    }
    bail!("the sign-in took too long")
}

/// Answers none when it was not Google that sent the browser, and no code when the user refused.
fn answer(mut stream: TcpStream, state: &str) -> Result<Option<Option<String>>> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    let mut request = Vec::new();
    let mut part = [0; 2048];
    while !request.windows(4).any(|end| end == b"\r\n\r\n") && request.len() < 16_384 {
        match stream.read(&mut part)? {
            0 => break,
            read => request.extend_from_slice(&part[..read]),
        }
    }
    let request = String::from_utf8_lossy(&request);
    let target = request.split(' ').nth(1).unwrap_or("/");
    let url = Url::parse("http://127.0.0.1")?.join(target)?;
    let value =
        |name: &str| url.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned());
    let is_ours = value("state").as_deref() == Some(state);
    let code = value("code");
    let (status, text) = match (is_ours, &code) {
        (true, Some(_)) => {
            ("200 OK", "カレンダーを読めるようになりました。このページを閉じて、アプリに戻ってください。")
        }
        (true, None) => {
            ("200 OK", "カレンダーにはつないでいません。このページを閉じて、アプリに戻ってください。")
        }
        _ => ("404 Not Found", ""),
    };
    let page = format!(
        "<!doctype html><html lang=ja><meta charset=utf-8><meta name=viewport content='width=device-width'>\
         <title>Artifact Share</title><body style='font:16px/1.8 system-ui;max-width:32em;margin:20vh auto;padding:0 24px'>\
         <p>{text}</p>"
    );
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Referrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{page}",
        page.len()
    )?;
    Ok(is_ours.then_some(code))
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, mpsc};

    use serde_json::{Value, json};

    use super::*;

    fn event(id: &str, start: i64, end: i64) -> Event {
        Event { id: id.into(), series: id.into(), title: id.into(), start, end }
    }

    #[test]
    fn a_recording_belongs_to_the_meeting_that_begins() {
        const MIN: i64 = 60_000;
        let day = [event("a", 0, 30 * MIN), event("b", 30 * MIN, 60 * MIN)];
        let at = |minutes: i64| only_at(&day, minutes * MIN).map(|event| event.id);
        assert_eq!(at(-11), None);
        assert_eq!(at(-5), Some("a".into()));
        assert_eq!(at(15), Some("a".into()));
        assert_eq!(at(25), Some("b".into()));
        assert_eq!(at(60), None);
        let both = [event("a", 0, 30 * MIN), event("b", 0, 30 * MIN)];
        assert_eq!(only_at(&both, 0), None);
        let shift = [event("office", -60 * MIN, 480 * MIN), event("a", 0, 30 * MIN)];
        assert_eq!(only_at(&shift, 15 * MIN).map(|event| event.id), Some("a".into()));
        assert_eq!(only_at(&shift, 60 * MIN), None);
    }

    #[test]
    fn only_meetings_of_the_user_count() {
        let read = |change: Value| {
            let mut item = json!({
                "id": "x_20261230", "recurringEventId": "x_R20261201T010000", "summary": " 朝会 ",
                "start": { "dateTime": "2026-12-30T10:00:00+09:00" },
                "end": { "dateTime": "2026-12-30T10:30:00+09:00" },
            });
            item.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
            serde_json::from_value::<Item>(item).unwrap().into_event()
        };
        let event = read(json!({})).unwrap();
        assert_eq!((event.title.as_str(), event.series.as_str()), ("朝会", "x"));
        assert_eq!(event.end - event.start, 30 * 60 * 1000);
        for other in [
            json!({ "status": "cancelled" }),
            json!({ "eventType": "focusTime" }),
            json!({ "start": { "date": "2026-12-30" }, "end": { "date": "2026-12-31" } }),
            json!({ "attendees": [{ "self": true, "responseStatus": "declined" }] }),
        ] {
            assert_eq!(read(other.clone()), None, "{other}");
        }
        assert!(read(json!({ "attendees": [{ "responseStatus": "declined" }] })).is_some());
    }

    /// Answers each request in turn and tells what it got.
    fn google(answers: Vec<(u16, Value)>) -> (Google, mpsc::Receiver<String>) {
        let door = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = format!("http://{}", door.local_addr().unwrap());
        let (tell, told) = mpsc::channel();
        std::thread::spawn(move || {
            for (status, body) in answers {
                let (mut stream, _) = door.accept().unwrap();
                let mut request = String::new();
                let mut part = [0; 4096];
                loop {
                    let read = stream.read(&mut part).unwrap();
                    request += &String::from_utf8_lossy(&part[..read]);
                    let Some((head, body)) = request.split_once("\r\n\r\n") else { continue };
                    let length = head
                        .lines()
                        .find_map(|line| line.to_lowercase().strip_prefix("content-length: ")?.parse().ok())
                        .unwrap_or(0);
                    if body.len() >= length {
                        break;
                    }
                }
                tell.send(request).unwrap();
                let body = body.to_string();
                write!(
                    stream,
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\
                     Connection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        let urls = Google {
            sign_in: format!("{at}/sign-in"),
            token: format!("{at}/token"),
            revoke: format!("{at}/revoke"),
            events: format!("{at}/events"),
        };
        (urls, told)
    }

    fn calendar(name: &str, google: Google) -> Calendar {
        let folder = std::env::temp_dir().join(format!("calendar-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        let identity = Identity { id: "app".into(), secret: "known".into() };
        Calendar::new(Some(identity), google, folder.join("calendar.json"))
    }

    fn visit(url: &str) -> StatusCode {
        reqwest::blocking::get(url).unwrap().status()
    }

    #[test]
    fn signs_in_reads_the_day_and_forgets_it() {
        let soon = Timestamp::now().checked_add(1.hour()).unwrap();
        let later = soon.checked_add(1.hour()).unwrap();
        let (google, told) = google(vec![
            (200, json!({ "access_token": "a", "expires_in": 3600, "refresh_token": "r", "scope": SCOPE })),
            (
                200,
                json!({ "summary": "sato@example.com", "items": [{
                    "id": "e", "summary": "打ち合わせ",
                    "start": { "dateTime": soon.to_string() }, "end": { "dateTime": later.to_string() },
                }] }),
            ),
            (200, json!({})),
        ]);
        let calendar = calendar("whole", google);
        assert_eq!(calendar.view().unwrap(), View::Off { expired: false });
        let open = |page: &str| {
            let page = Url::parse(page)?;
            let get = |name: &str| page.query_pairs().find(|(key, _)| key == name).unwrap().1.into_owned();
            let (back, state) = (get("redirect_uri"), get("state"));
            assert_eq!(get("scope"), SCOPE);
            std::thread::spawn(move || {
                assert_eq!(visit(&format!("{back}/?code=stolen&state=other")), StatusCode::NOT_FOUND);
                assert_eq!(visit(&format!("{back}/?code=c&state={state}")), StatusCode::OK);
            });
            Ok(())
        };
        calendar.connect(open, || false).unwrap();
        let asked = told.recv().unwrap();
        assert!(asked.contains("code=c&") && asked.contains("code_verifier="), "{asked}");
        let View::On { account, events, failed } = calendar.view().unwrap() else { panic!("not connected") };
        assert_eq!((account.as_deref(), events.len(), failed), (Some("sato@example.com"), 1, false));
        assert_eq!(calendar.event("e").unwrap().title, "打ち合わせ");
        assert!(told.recv().unwrap().to_lowercase().contains("authorization: bearer a"));
        // Asks only once in a moment.
        calendar.view().unwrap();
        calendar.disconnect().unwrap();
        assert!(told.recv().unwrap().ends_with("token=r"));
        assert_eq!(calendar.view().unwrap(), View::Off { expired: false });
        assert!(calendar.event("e").is_none());
    }

    #[test]
    fn the_user_can_refuse_stop_or_take_it_back() {
        let (google, _told) = google(vec![(400, json!({ "error": "invalid_grant" }))]);
        let calendar = Arc::new(calendar("refused", google));
        let refuse = |page: &str| {
            let page = Url::parse(page)?;
            let get = |name: &str| page.query_pairs().find(|(key, _)| key == name).unwrap().1.into_owned();
            let url = format!("{}/?error=access_denied&state={}", get("redirect_uri"), get("state"));
            std::thread::spawn(move || visit(&url));
            Ok(())
        };
        assert!(calendar.connect(refuse, || false).is_err());
        assert!(calendar.connect(|_| Ok(()), || true).is_err());
        assert_eq!(calendar.view().unwrap(), View::Off { expired: false });
        write_private(&calendar.credential, &Credential { refresh_token: Some("old".into()) }).unwrap();
        assert_eq!(calendar.view().unwrap(), View::Off { expired: true });
        assert_eq!(calendar.view().unwrap(), View::Off { expired: true });
    }

    #[test]
    fn without_an_identity_there_is_no_calendar() {
        let calendar = Calendar::new(None, Google::default(), "nowhere".into());
        assert_eq!(calendar.view().unwrap(), View::Unavailable);
        assert!(calendar.current().is_none());
    }
}
