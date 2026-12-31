//! Keeps transcripts and minutes on Artifact Share, in files that only the user can open until the user
//! shares them.
//!
//! The app signs in under its own name and works only on the files that it made, on any PC of the user. So
//! whoever steals its credential reads nothing but texts that lie unprotected next to it anyway. It can
//! share them only with the projects that the user allowed on the site.

use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail, ensure};
use meeting_recorder::folder::write_whole;
use meeting_recorder::library::{Account, account_path};
use reqwest::StatusCode;
use reqwest::blocking::{Client, RequestBuilder, Response};
use reqwest::header::RETRY_AFTER;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::browser::{Grant, Question};
use crate::calendar::lasting;
use crate::language::Language;
use crate::model::hex;

pub const SERVER: &str = "https://artifactshare.com";
const APP_ID: &str = "artifactshare-meetings";
const SCOPE: &str = "offline_access files:app meetings:write";
const MAX_REST: Duration = Duration::from_secs(10 * 60);

pub struct ArtifactShare {
    server: String,
    /// Holds one file for each account that the user signed in to.
    accounts: PathBuf,
    /// Each use of a credential replaces it, so only one may happen at a time.
    online: Mutex<Online>,
}

#[derive(Default)]
struct Online {
    client: Client,
    /// The keys of the accounts, for as long as they last.
    keys: HashMap<String, (String, Instant)>,
    /// The server asked to be left alone until then.
    rests: Option<Instant>,
}

impl Online {
    fn send(&mut self, request: RequestBuilder) -> Result<Response> {
        ensure!(self.rests.is_none_or(|until| until <= Instant::now()), "the server asked to wait");
        let response = request.send()?;
        if matches!(response.status(), StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE) {
            let seconds =
                response.headers().get(RETRY_AFTER).and_then(|value| value.to_str().ok()?.parse().ok());
            self.rests = seconds.map(|seconds| Instant::now() + Duration::from_secs(seconds).min(MAX_REST));
        }
        Ok(response)
    }
}

#[derive(Serialize, Deserialize)]
struct Credential {
    /// Gone once it expired or the user revoked it. The account stays, so that the meetings from then on
    /// still belong to it.
    #[serde(default)]
    grant: Option<String>,
    /// Of a version that signed in as the command line tool. It ends when the user signs in anew.
    #[serde(default, rename = "refresh_token", skip_serializing_if = "Option::is_none")]
    old: Option<String>,
    account: Account,
    /// The workspace of the account has pages for meetings.
    #[serde(default)]
    has_pages: bool,
}

/// The one credential that versions before the accounts kept.
#[derive(Deserialize)]
struct OldCredential {
    refresh_token: Option<String>,
    #[serde(default)]
    account: Option<Account>,
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: String,
    expires_in: u64,
}

#[derive(Deserialize)]
struct Connection {
    person: Person,
    workspace: Workspace,
    features: Features,
}

#[derive(Deserialize)]
struct Person {
    id: String,
    email: String,
}

#[derive(Deserialize)]
struct Workspace {
    domain: Option<String>,
}

#[derive(Deserialize)]
struct Features {
    meetings: bool,
}

/// The server understood the request and said no.
#[derive(Debug)]
struct Refused {
    status: StatusCode,
    code: String,
    text: String,
}

impl fmt::Display for Refused {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "the server answered {}: {}", self.status, self.text)
    }
}

impl std::error::Error for Refused {}

impl Refused {
    fn is(&self, code: &str) -> bool {
        self.code == code
    }
}

/// An account for the screen.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Company {
    pub id: String,
    pub name: String,
    pub email: String,
    pub signed_in: bool,
    /// The user signed in with a version whose way to do so is gone.
    pub outdated: bool,
    pub has_pages: bool,
}

impl From<Credential> for Company {
    fn from(Credential { grant, old, account, has_pages }: Credential) -> Self {
        Self { signed_in: grant.is_some(), outdated: old.is_some(), has_pages, ..Self::from(account) }
    }
}

impl From<Account> for Company {
    fn from(account: Account) -> Self {
        let name = account.name().into();
        Self {
            id: account.id,
            name,
            email: account.email,
            signed_in: false,
            outdated: false,
            has_pages: false,
        }
    }
}

/// A file on Artifact Share, as the meeting's folder remembers it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Shared {
    id: String,
    version: String,
    pub url: String,
    /// Of the text, which spares sending the same one again.
    sha256: String,
    /// The same for what lies beside the text.
    #[serde(default)]
    meeting_sha256: String,
    /// `Library::stamp` when all of it was sent.
    #[serde(default)]
    pub stamp: String,
    /// The user deleted the file there or gave it away.
    #[serde(default)]
    pub gone: bool,
    /// Someone changed the file there, so the text on this PC was not sent.
    #[serde(default)]
    pub edited: bool,
    /// The texts whose answer never came. One of them may be in the file.
    #[serde(default)]
    unanswered: Vec<String>,
}

/// What became of an update.
enum Update {
    Done(Artifact),
    Gone,
    Edited,
}

/// A meeting for its page.
pub struct PageContent<'a> {
    pub markdown: &'a str,
    /// What only the user sees beside the text, as `PUT /artifacts/{id}/meeting` takes it.
    pub meeting: &'a Value,
    pub stamp: &'a str,
}

/// A file as the server describes it.
#[derive(Deserialize)]
struct Artifact {
    id: String,
    version_id: String,
    url: String,
    visibility: String,
    project_id: Option<String>,
}

impl From<Artifact> for Place {
    fn from(Artifact { visibility, project_id, .. }: Artifact) -> Self {
        Self { visibility, project_id }
    }
}

/// What the file on Artifact Share holds now.
struct Current {
    version: String,
    text: String,
    sha256: String,
}

/// A text that someone else wrote into a file of this app.
#[derive(Serialize)]
pub struct Written {
    version: String,
    text: String,
}

/// A project that the user lets the app share with.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Destination {
    #[serde(rename(deserialize = "id"))]
    project_id: String,
    name: String,
    base_visibility: String,
    has_guests: bool,
    slack_channel: Option<String>,
    can_post: bool,
}

/// Where a file is, and who can open it.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Place {
    visibility: String,
    project_id: Option<String>,
}

#[derive(Serialize)]
pub struct Places {
    destinations: Vec<Destination>,
    /// Not there without a file.
    place: Option<Place>,
}

#[derive(Deserialize)]
struct Destinations {
    choose_url: String,
    items: Vec<Destination>,
}

/// What became of sharing a file or taking it back.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum Moved {
    Done,
    /// The user does not let the app share with the project any more, or cannot post there.
    NotAllowed,
    /// The user shared the file on the site, where the app may not change it.
    Elsewhere,
    Gone,
}

impl ArtifactShare {
    pub fn new(server: &str, accounts: PathBuf) -> Self {
        Self { server: server.into(), accounts, online: Mutex::default() }
    }

    /// The accounts that the user signed in to, also those whose sign-in expired.
    pub fn companies(&self) -> Result<Vec<Company>> {
        let entries = match std::fs::read_dir(&self.accounts) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error.into()),
        };
        let mut companies = Vec::new();
        for entry in entries {
            let path = entry?.path();
            if path.extension().is_some_and(|extension| extension == "json")
                && let Some(credential) = read::<Credential>(&path)?
            {
                companies.push(Company::from(credential));
            }
        }
        companies.sort_by(|a, b| (&a.name, &a.email).cmp(&(&b.name, &b.email)));
        Ok(companies)
    }

    /// Lets a meeting that starts now belong to the account of the user. With several, only the user
    /// knows which one it is.
    pub fn claim(&self, record: &Path) -> Result<()> {
        match self.only_account()? {
            Some(account) => claim(record, &account).map(drop),
            None => Ok(()),
        }
    }

    fn only_account(&self) -> Result<Option<Account>> {
        let [company] = &self.companies()?[..] else { return Ok(None) };
        Ok(Some(self.account(&company.id)?))
    }

    fn account(&self, id: &str) -> Result<Account> {
        Ok(read::<Credential>(&self.path(id))?.context("not signed in")?.account)
    }

    fn path(&self, id: &str) -> PathBuf {
        self.accounts.join(hex(&Sha256::digest(id))).with_extension("json")
    }

    /// Takes over the account that a version before the accounts left in `old`. `claim_earlier` lets the
    /// meetings from then belong to it, before anything else can happen to them.
    pub fn adopt(&self, old: &Path, claim_earlier: impl FnOnce(&dyn Fn(&Path) -> Result<()>)) -> Result<()> {
        let _online = self.online.lock().unwrap();
        let Some(credential) = read::<OldCredential>(old)? else { return Ok(()) };
        let pages = old.with_extension("pages");
        if let Some(account) = credential.account {
            claim_earlier(&|record| claim(record, &account).map(drop));
            let (old, has_pages) = (credential.refresh_token, pages.exists());
            self.save(&Credential { grant: None, old, account, has_pages })?;
        }
        remove(&pages)?;
        remove(old)
    }

    /// Asks whether the workspace of an account has pages for meetings.
    pub fn look_for_pages(&self, id: &str) -> Result<()> {
        let mut online = self.online.lock().unwrap();
        let connection: Connection =
            self.ask(&mut online, id, |client| client.get(self.api("/connection")))??;
        let credential = read::<Credential>(&self.path(id))?.context("not signed in")?;
        self.save(&Credential {
            account: connection.account(),
            has_pages: connection.features.meetings,
            ..credential
        })
    }

    /// Ends the sign-in to one account. The meetings stay on this PC and still belong to it.
    pub fn sign_out(&self, id: &str) -> Result<()> {
        let mut online = self.online.lock().unwrap();
        let Some(credential) = read::<Credential>(&self.path(id))? else { return Ok(()) };
        if let Some(token) = credential.grant {
            let form = [("client_id", APP_ID), ("token", &token), ("token_type_hint", "refresh_token")];
            let request = online.client.post(self.url("/api/auth/oauth2/revoke")).form(&form);
            let response = online.send(request)?;
            // It had ended already.
            if response.status() != StatusCode::BAD_REQUEST {
                response.error_for_status()?;
            }
        }
        online.keys.remove(id);
        remove(&self.path(id))
    }

    /// Lets the meeting of `records` belong to another account. Its files are deleted where they were,
    /// because one that stays there would never be brought up to date again.
    pub fn hand_over(&self, records: &[PathBuf], id: &str) -> Result<()> {
        let mut online = self.online.lock().unwrap();
        let account = self.account(id)?;
        let first = records.first().context("the meeting has no files")?;
        if account_path(first).exists() {
            self.delete_files(&mut online, records)?;
        }
        write_whole(&account_path(first), &serde_json::to_vec_pretty(&account)?)
    }

    fn delete_files(&self, online: &mut Online, records: &[PathBuf]) -> Result<()> {
        ensure!(!records.iter().any(|record| is_unsure(record)), "it is not known whether a file was saved");
        for record in records {
            let Some(known) = read::<Shared>(record)? else { continue };
            if !known.gone {
                let owner = self.owner_online(online, record)?;
                match self
                    .ask::<Value>(online, &owner, |client| client.delete(self.artifact(&known.id, "")))?
                {
                    Err(refused) if !refused.is("not-found") => return Err(refused.into()),
                    _ => {}
                }
            }
            remove(record)?;
        }
        Ok(())
    }

    /// Brings the page of a meeting up to date. One that the user deleted stays away, unless the user
    /// asks for it with `again`. Stops before the next request once `is_wanted` says no.
    pub fn save_page(
        &self,
        record: &Path,
        page: &PageContent,
        again: bool,
        is_wanted: impl Fn() -> Result<bool>,
    ) -> Result<()> {
        let known = read::<Shared>(record)?;
        if let Some(known) = known.filter(|known| known.gone) {
            if !again {
                return Ok(());
            }
            std::fs::remove_file(record).with_context(|| format!("cannot forget {}", known.url))?;
        }
        let mut online = self.online.lock().unwrap();
        let owner = self.owner_online(&mut online, record)?;
        if !is_wanted()? {
            return Ok(());
        }
        let mut shared =
            match self.save_text(&mut online, &owner, record, "minutes.md", page.markdown, again)? {
                Some(shared) => shared,
                None => return forget(record),
            };
        let json = serde_json::to_vec(page.meeting)?;
        let sha256 = hex(&Sha256::digest(&json));
        if shared.meeting_sha256 != sha256 {
            if !is_wanted()? {
                return Ok(());
            }
            let url = self.artifact(&shared.id, "/meeting");
            match self.ask::<Value>(&mut online, &owner, |client| client.put(&url).json(page.meeting))? {
                Err(refused) if refused.is("not-found") => return forget(record),
                saved => saved?,
            };
            shared.meeting_sha256 = sha256;
        }
        shared.stamp = page.stamp.into();
        write_whole(record, &serde_json::to_vec_pretty(&shared)?)
    }

    /// Notices when the user deleted the file that `record` remembers, or gave it away.
    pub fn look_for_page(&self, record: &Path) -> Result<()> {
        let Some(known) = read::<Shared>(record)?.filter(|known| !known.gone) else { return Ok(()) };
        let mut online = self.online.lock().unwrap();
        let owner = self.owner_online(&mut online, record)?;
        self.look_for(&mut online, &owner, record, &known).map(drop)
    }

    /// Answers `None`, and remembers it, when the file is gone.
    fn look_for(
        &self,
        online: &mut Online,
        owner: &str,
        record: &Path,
        known: &Shared,
    ) -> Result<Option<Artifact>> {
        match self.ask(online, owner, |client| client.get(self.artifact(&known.id, "")))? {
            Err(refused) if refused.is("not-found") => forget(record).map(|()| None),
            found => Ok(Some(found?)),
        }
    }

    /// Where the file of `record` can go, and where it is now.
    pub fn places(&self, record: &Path) -> Result<Places> {
        let mut online = self.online.lock().unwrap();
        let owner = self.owner(record)?.id;
        let destinations = self.destinations(&mut online, &owner)?.items;
        let place = match read::<Shared>(record)?.filter(|known| !known.gone) {
            Some(known) => self.look_for(&mut online, &owner, record, &known)?.map(Place::from),
            None => None,
        };
        Ok(Places { destinations, place })
    }

    /// The page where the user chooses the projects that the app can share with.
    pub fn choose_url(&self, record: &Path) -> Result<String> {
        let mut online = self.online.lock().unwrap();
        let owner = self.owner(record)?.id;
        let Destinations { choose_url, .. } = self.destinations(&mut online, &owner)?;
        ensure!(choose_url.starts_with(&self.url("/")), "the page is not on Artifact Share");
        Ok(choose_url)
    }

    fn destinations(&self, online: &mut Online, owner: &str) -> Result<Destinations> {
        Ok(self.ask(online, owner, |client| client.get(self.api("/projects")))??)
    }

    /// Shares the file of `record` with a project, or lets only the user open it again.
    pub fn share_with(&self, record: &Path, project: Option<&str>, notify: bool) -> Result<Moved> {
        let Some(known) = read::<Shared>(record)?.filter(|known| !known.gone) else {
            return Ok(Moved::Gone);
        };
        let mut online = self.online.lock().unwrap();
        let owner = self.owner_online(&mut online, record)?;
        let (url, place) =
            (self.artifact(&known.id, "/location"), json!({ "project_id": project, "notify": notify }));
        match self.ask::<Value>(&mut online, &owner, |client| client.put(&url).json(&place))? {
            Ok(_) => Ok(Moved::Done),
            Err(refused) if refused.is("not-found") => forget(record).map(|()| Moved::Gone),
            Err(refused) if refused.is("shared-elsewhere") => Ok(Moved::Elsewhere),
            Err(refused) if refused.is("project-not-allowed") => Ok(Moved::NotAllowed),
            Err(refused) => Err(refused.into()),
        }
    }

    /// What the file that `record` remembers holds, if this app did not send it.
    pub fn written_there(&self, record: &Path) -> Result<Option<Written>> {
        let Some(known) = read::<Shared>(record)?.filter(|known| !known.gone) else { return Ok(None) };
        let mut online = self.online.lock().unwrap();
        let owner = self.owner_online(&mut online, record)?;
        let Some(Current { version, text, sha256 }) = self.current(&mut online, &owner, &known.id)? else {
            forget(record)?;
            return Ok(None);
        };
        let is_ours = sha256 == known.sha256 || known.unanswered.contains(&sha256);
        Ok((!is_ours).then_some(Written { version, text }))
    }

    /// Lets the next save replace what `written_there` found, now that this PC has it.
    pub fn take_over(&self, record: &Path, version: String, text: &str) -> Result<()> {
        let _online = self.online.lock().unwrap();
        let known = read::<Shared>(record)?.context("the file is not known")?;
        let sha256 = hex(&Sha256::digest(text));
        let taken = Shared { version, sha256, edited: false, unanswered: Vec::new(), ..known };
        write_whole(record, &serde_json::to_vec_pretty(&taken)?)
    }

    /// Returns once the user has answered in the browser, with nothing when they refused. `open` shows a
    /// page there, and `cancelled` is asked again and again.
    pub fn sign_in(
        &self,
        computer: &str,
        language: Language,
        open: impl FnOnce(&str) -> Result<()>,
        cancelled: impl Fn() -> bool,
    ) -> Result<Option<Company>> {
        let question = Question {
            page: &self.url("/api/auth/oauth2/authorize"),
            params: &[("client_id", APP_ID), ("scope", SCOPE)],
            path: "/callback",
            agreed: language.pick(
                "ログインしました。このページを閉じて、アプリに戻ってください。",
                "You are signed in. Close this page and go back to the app.",
            ),
            refused: language.pick(
                "ログインをキャンセルしました。このページを閉じて、アプリに戻ってください。",
                "Sign-in was cancelled. Close this page and go back to the app.",
            ),
            language,
        };
        let Some(Grant { code, verifier, redirect }) = question.ask(open, cancelled)? else {
            return Ok(None);
        };
        let mut online = self.online.lock().unwrap();
        let tokens = self
            .tokens(
                &mut online,
                &[
                    ("grant_type", "authorization_code"),
                    ("code", &code),
                    ("code_verifier", &verifier),
                    ("redirect_uri", &redirect),
                    ("device_name", computer),
                ],
            )?
            .context("the server did not accept the sign-in")?;
        let request = online.client.get(self.api("/connection")).bearer_auth(&tokens.access_token);
        let connection: Connection = read_answer(online.send(request)?)??;
        let account = connection.account();
        let earlier = read::<Credential>(&self.path(&account.id))?;
        online.keys.insert(account.id.clone(), lasting(tokens.access_token, tokens.expires_in));
        let credential = Credential {
            grant: Some(tokens.refresh_token),
            old: None,
            account,
            has_pages: connection.features.meetings,
        };
        self.save(&credential)?;
        if let Some(token) = earlier.and_then(|earlier| earlier.old) {
            self.end_old(&mut online, &token);
        }
        Ok(Some(credential.into()))
    }

    /// It would end by itself, only later.
    fn end_old(&self, online: &mut Online, token: &str) {
        let request = online.client.post(self.url("/api/cli/auth/revoke"));
        let told = online.send(request.json(&json!({ "refresh_token": token })));
        if let Err(error) = told.and_then(|response| Ok(response.error_for_status()?)) {
            eprintln!("cannot end the earlier sign-in: {error:#}");
        }
    }

    /// Puts `markdown` into the file that `record` remembers, or into a new one.
    pub fn save_file(&self, record: &Path, name: &str, markdown: &str) -> Result<Shared> {
        let known = read::<Shared>(record)?;
        if known.as_ref().is_some_and(|known| known.gone) {
            remove(record)?;
        } else if let Some(known) = known
            && known.sha256 == hex(&Sha256::digest(markdown))
            && known.unanswered.is_empty()
        {
            return Ok(known);
        }
        let mut online = self.online.lock().unwrap();
        let owner = self.owner_online(&mut online, record)?;
        let shared = self.save_text(&mut online, &owner, record, name, markdown, true)?;
        shared.context("the file is gone")
    }

    /// Answers `None` when the file is gone and `again` does not ask for a new one.
    fn save_text(
        &self,
        online: &mut Online,
        owner: &str,
        record: &Path,
        name: &str,
        markdown: &str,
        again: bool,
    ) -> Result<Option<Shared>> {
        let sha256 = hex(&Sha256::digest(markdown));
        let known = read::<Shared>(record)?;
        if let Some(known) = &known
            && known.sha256 == sha256
            && known.unanswered.is_empty()
        {
            return Ok(Some(Shared { edited: false, ..known.clone() }));
        }
        let updated = match &known {
            Some(known) => {
                let mut known = known.clone();
                let earlier = known.unanswered.clone();
                if !known.unanswered.contains(&sha256) {
                    known.unanswered.push(sha256.clone());
                }
                write_whole(record, &serde_json::to_vec_pretty(&known)?)?;
                match self.update(online, owner, &known, markdown)? {
                    Update::Done(uploaded) => Some(uploaded),
                    Update::Gone => None,
                    Update::Edited => {
                        let shared = Shared { edited: true, unanswered: earlier, ..known };
                        write_whole(record, &serde_json::to_vec_pretty(&shared)?)?;
                        return Ok(Some(shared));
                    }
                }
            }
            None => None,
        };
        let is_update = updated.is_some();
        let (made, is_earlier) = match updated {
            Some(updated) => (updated, false),
            None if known.is_some() && !again => return Ok(None),
            None => self.create(online, owner, record, name, markdown)?,
        };
        let sha256 = if is_earlier {
            // It may hold another text.
            let current = self.current(online, owner, &made.id)?.context("the file is gone")?;
            ensure!(current.version == made.version_id, "the file changed while it was read");
            current.sha256
        } else {
            sha256
        };
        let beside = known.filter(|_| is_update).map(|known| known.meeting_sha256);
        let shared = Shared {
            id: made.id,
            version: made.version_id,
            url: made.url,
            sha256,
            meeting_sha256: beside.unwrap_or_default(),
            stamp: String::new(),
            gone: false,
            edited: false,
            unanswered: Vec::new(),
        };
        write_whole(record, &serde_json::to_vec_pretty(&shared)?)?;
        remove(&sending(record))?;
        if is_earlier {
            return self.save_text(online, owner, record, name, markdown, again);
        }
        Ok(Some(shared))
    }

    /// Makes a file. The key stays on disk until its answer was kept, so that the next try finds the
    /// file instead of making a second one. Answers whether an earlier try may have made it.
    fn create(
        &self,
        online: &mut Online,
        owner: &str,
        record: &Path,
        name: &str,
        markdown: &str,
    ) -> Result<(Artifact, bool)> {
        let path = sending(record);
        let earlier = read::<String>(&path)?;
        let is_first = earlier.is_none();
        let key = earlier.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        write_whole(&path, &serde_json::to_vec(&key)?)?;
        let body = json!({ "name": name, "format": "markdown", "content": markdown });
        let made = self.ask(online, owner, |client| {
            client.post(self.api("/artifacts")).header("Idempotency-Key", &key).json(&body)
        })?;
        if let Err(refused) = &made
            && (is_first && refused.status.is_client_error() || refused.is("idempotency-key-used"))
        {
            // Nothing was made, or the user deleted it since.
            remove(&path)?;
        }
        Ok((made?, !is_first))
    }

    /// Leaves the file alone when it holds a text that this app did not send.
    fn update(&self, online: &mut Online, owner: &str, known: &Shared, markdown: &str) -> Result<Update> {
        let mut version = known.version.clone();
        let url = self.artifact(&known.id, "/versions");
        loop {
            let body = json!({ "expected_version": version, "content": markdown });
            let refused = match self.ask(online, owner, |client| client.post(&url).json(&body))? {
                Ok(updated) => return Ok(Update::Done(updated)),
                Err(refused) => refused,
            };
            if refused.is("not-found") {
                return Ok(Update::Gone);
            }
            if !refused.is("version-conflict") {
                return Err(refused.into());
            }
            let Some(current) = self.current(online, owner, &known.id)? else { return Ok(Update::Gone) };
            ensure!(current.version != version, "the file cannot be updated: {refused}");
            if current.sha256 != known.sha256 && !known.unanswered.contains(&current.sha256) {
                return Ok(Update::Edited);
            }
            version = current.version;
        }
    }

    /// Answers `None` when the file is gone.
    fn current(&self, online: &mut Online, owner: &str, id: &str) -> Result<Option<Current>> {
        #[derive(Deserialize)]
        struct Content {
            version_id: String,
            content: String,
        }
        match self.ask(online, owner, |client| client.get(self.artifact(id, "/content")))? {
            Err(refused) if refused.is("not-found") => Ok(None),
            found => {
                let Content { version_id: version, content: text } = found?;
                let sha256 = hex(&Sha256::digest(&text));
                Ok(Some(Current { version, text, sha256 }))
            }
        }
    }

    /// The account that the meeting of `record` belongs to, once it is signed in. No other one may see its
    /// text, and its page would look deleted from there.
    fn owner_online(&self, online: &mut Online, record: &Path) -> Result<String> {
        let owner = self.owner(record)?;
        self.key(online, &owner.id)?;
        claim(record, &owner)?;
        Ok(owner.id)
    }

    fn owner(&self, record: &Path) -> Result<Account> {
        match read::<Account>(&account_path(record))? {
            Some(owner) => Ok(owner),
            None => self.only_account()?.context("the meeting belongs to no account yet"),
        }
    }

    /// Asks the server as an account. The inner error is what the server refused.
    fn ask<T: DeserializeOwned>(
        &self,
        online: &mut Online,
        id: &str,
        request: impl Fn(&Client) -> RequestBuilder,
    ) -> Result<Result<T, Refused>> {
        let key = self.key(online, id)?;
        let mut response = online.send(request(&online.client).bearer_auth(key))?;
        if response.status() == StatusCode::UNAUTHORIZED {
            online.keys.remove(id);
            let key = self.key(online, id)?;
            response = online.send(request(&online.client).bearer_auth(key))?;
        }
        read_answer(response)
    }

    /// A key that lasts a while longer. Fails when the user has to sign in again.
    fn key(&self, online: &mut Online, id: &str) -> Result<String> {
        if let Some((key, until)) = online.keys.get(id)
            && *until > Instant::now()
        {
            return Ok(key.clone());
        }
        let credential = read::<Credential>(&self.path(id))?.context("not signed in")?;
        let grant = credential.grant.as_ref().context("not signed in")?;
        let tokens = self.tokens(online, &[("grant_type", "refresh_token"), ("refresh_token", grant)])?;
        let Some(tokens) = tokens else {
            self.save(&Credential { grant: None, ..credential })?;
            bail!("the sign-in expired");
        };
        self.save(&Credential { grant: Some(tokens.refresh_token), ..credential })?;
        online.keys.insert(id.into(), lasting(tokens.access_token.clone(), tokens.expires_in));
        Ok(tokens.access_token)
    }

    /// Answers `None` when the server does not accept what the user gave the app.
    fn tokens(&self, online: &mut Online, asked: &[(&str, &str)]) -> Result<Option<Tokens>> {
        let form: Vec<_> = [("client_id", APP_ID)].iter().chain(asked).copied().collect();
        let request = online.client.post(self.url("/api/auth/oauth2/token")).form(&form);
        let response = online.send(request)?;
        let status = response.status();
        if status.is_success() {
            return Ok(Some(response.json()?));
        }
        let text = response.text().unwrap_or_default();
        let answer: Value = serde_json::from_str(&text).unwrap_or_default();
        ensure!(answer["error"] == "invalid_grant", "the server answered {status}: {text}");
        Ok(None)
    }

    fn save(&self, credential: &Credential) -> Result<()> {
        std::fs::create_dir_all(&self.accounts)?;
        write_private(&self.path(&credential.account.id), credential)
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.server)
    }

    fn api(&self, path: &str) -> String {
        self.url("/api/v1") + path
    }

    fn artifact(&self, id: &str, path: &str) -> String {
        self.api("/artifacts/") + id + path
    }
}

pub fn write_private(path: &Path, value: &impl Serialize) -> Result<()> {
    write_whole(path, &serde_json::to_vec(value)?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

impl Connection {
    fn account(&self) -> Account {
        let Person { id, email } = &self.person;
        Account { id: id.clone(), email: email.clone(), domain: self.workspace.domain.clone() }
    }
}

fn read_answer<T: DeserializeOwned>(response: Response) -> Result<Result<T, Refused>> {
    let status = response.status();
    if status.is_success() {
        return Ok(Ok(response.json()?));
    }
    let text = response.text().unwrap_or_default();
    let answer: Value = serde_json::from_str(&text).unwrap_or_default();
    let code = answer["error"]["code"].as_str().unwrap_or_default().into();
    Ok(Err(Refused { status, code, text }))
}

pub fn read<T: DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    match std::fs::read(path) {
        Ok(json) => Ok(Some(serde_json::from_slice(&json)?)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

/// The file that `record` remembers, if there is one.
pub fn shared(record: &Path) -> Result<Option<Shared>> {
    read(record)
}

/// Answers whom the meeting of `record` belongs to, which is `account` if it was nobody's.
fn claim(record: &Path, account: &Account) -> Result<Account> {
    let path = account_path(record);
    if let Some(owner) = read(&path)? {
        return Ok(owner);
    }
    write_whole(&path, &serde_json::to_vec_pretty(account)?)?;
    Ok(account.clone())
}

/// Holds the key of an upload whose answer is not known yet.
fn sending(record: &Path) -> PathBuf {
    record.with_extension("sending")
}

/// Whether an upload was sent whose answer never came, so that the file may be there or not.
pub fn is_unsure(record: &Path) -> bool {
    !record.exists() && sending(record).exists()
}

pub fn remove(path: &Path) -> Result<()> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

fn forget(record: &Path) -> Result<()> {
    let Some(shared) = read::<Shared>(record)? else { return Ok(()) };
    write_whole(record, &serde_json::to_vec_pretty(&Shared { gone: true, ..shared })?)
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::Arc;

    use super::*;

    /// Gives `answers` to one request after another, and notes the requests.
    fn serve(answers: Vec<(&'static str, Value)>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = requests.clone();
        std::thread::spawn(move || {
            for (status, body) in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let (mut head, mut length) = (String::new(), 0);
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap();
                    }
                    if line.trim().is_empty() {
                        break;
                    }
                    head += &line;
                }
                let mut content = vec![0; length];
                reader.read_exact(&mut content).unwrap();
                let first = head.lines().next().unwrap();
                let key = head.lines().find(|line| line.to_lowercase().starts_with("idempotency-key"));
                let content = String::from_utf8_lossy(&content);
                seen.lock().unwrap().push(format!("{first}\n{}\n{content}", key.unwrap_or_default()));
                let body = body.to_string();
                write!(
                    stream,
                    "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        (url, requests)
    }

    struct Temp(PathBuf);

    impl Temp {
        fn new(name: &str) -> Self {
            let folder = std::env::temp_dir().join(format!("meeting-share-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&folder);
            std::fs::create_dir_all(&folder).unwrap();
            Self(folder)
        }

        fn record(&self) -> PathBuf {
            self.0.join("shared.json")
        }

        fn signed_in(&self, server: &str) -> ArtifactShare {
            let share = ArtifactShare::new(server, self.0.join("accounts"));
            share.sign_in_as("a");
            share
        }
    }

    impl ArtifactShare {
        fn sign_in_as(&self, id: &str) {
            self.save(&Credential {
                grant: Some("first".into()),
                old: None,
                account: account(id),
                has_pages: false,
            })
            .unwrap();
        }

        fn company(&self, id: &str) -> Company {
            self.companies().unwrap().into_iter().find(|company| company.id == id).unwrap()
        }
    }

    fn account(id: &str) -> Account {
        Account { id: id.into(), email: format!("{id}@example.com"), domain: Some(format!("{id}.example")) }
    }

    fn i_am(id: &str, meetings: bool) -> (&'static str, Value) {
        let Account { id, email, domain } = account(id);
        let person = json!({ "id": id, "email": email });
        let workspace = json!({ "domain": domain });
        ("200 OK", json!({ "person": person, "workspace": workspace, "features": { "meetings": meetings } }))
    }

    fn refused(status: &'static str, code: &str) -> (&'static str, Value) {
        (status, json!({ "error": { "code": code, "message": "no", "request_id": "r" } }))
    }

    fn gone() -> (&'static str, Value) {
        refused("404 Not Found", "not-found")
    }

    fn conflict() -> (&'static str, Value) {
        refused("409 Conflict", "version-conflict")
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn refreshed(next: &str) -> (&'static str, Value) {
        ("200 OK", json!({ "access_token": "access", "refresh_token": next, "expires_in": 900 }))
    }

    fn uploaded(id: &str, version: &str) -> (&'static str, Value) {
        placed(id, version, None)
    }

    fn placed(id: &str, version: &str, project: Option<&str>) -> (&'static str, Value) {
        let visibility = if project.is_some() { "project" } else { "private" };
        (
            "200 OK",
            json!({
                "id": id, "version_id": version, "url": format!("https://as.test/a/{id}"),
                "visibility": visibility, "project_id": project,
            }),
        )
    }

    /// The answer to a request for the text of a file.
    fn holds(version: &str, text: &str) -> (&'static str, Value) {
        ("200 OK", json!({ "version_id": version, "content": text }))
    }

    #[test]
    fn a_transcript_gets_one_file_and_then_new_versions_of_it() {
        let temp = Temp::new("versions");
        let (server, requests) = serve(vec![refreshed("second"), uploaded("a1", "v1"), uploaded("a1", "v2")]);
        let share = temp.signed_in(&server);
        for text in ["# 定例", "# 定例", "# 定例 2"] {
            let shared = share.save_file(&temp.record(), "transcript.md", text).unwrap();
            assert_eq!(shared.url, "https://as.test/a/a1");
        }
        let requests = requests.lock().unwrap();
        assert!(requests[0].starts_with("POST /api/auth/oauth2/token "));
        assert!(requests[0].contains("client_id=artifactshare-meetings&grant_type=refresh_token"));
        assert!(requests[0].ends_with("refresh_token=first"));
        assert!(requests[1].starts_with("POST /api/v1/artifacts ") && requests[1].contains("# 定例"));
        assert!(!key(&requests[1]).is_empty());
        assert!(requests[2].starts_with("POST /api/v1/artifacts/a1/versions "));
        assert!(requests[2].contains(r#""expected_version":"v1""#));
        assert_eq!(requests.len(), 3);
    }

    #[test]
    fn a_key_that_ended_early_is_renewed_and_a_lost_answer_keeps_the_sign_in() {
        let temp = Temp::new("keys");
        let (server, requests) = serve(vec![
            ("502 Bad Gateway", json!({})),
            refreshed("second"),
            refused("401 Unauthorized", "unauthenticated"),
            refreshed("third"),
            uploaded("a1", "v1"),
        ]);
        let share = temp.signed_in(&server);
        let save = || share.save_file(&temp.record(), "transcript.md", "1");
        assert!(save().is_err());
        assert!(share.company("a").signed_in);
        save().unwrap();
        let requests = requests.lock().unwrap();
        assert!(
            requests[1].ends_with("refresh_token=first") && requests[3].ends_with("refresh_token=second")
        );
        assert_eq!(key(&requests[2]), key(&requests[4]));
    }

    #[test]
    fn a_server_that_asks_to_wait_is_left_alone() {
        let temp = Temp::new("wait");
        let (server, requests) =
            serve(vec![refreshed("b"), ("429 Too Many Requests\r\nRetry-After: 60", json!({}))]);
        let share = temp.signed_in(&server);
        for _ in 0..3 {
            assert!(share.save_file(&temp.record(), "transcript.md", "1").is_err());
        }
        assert!(share.company("a").signed_in);
        assert_eq!(requests.lock().unwrap().len(), 2);
    }

    #[test]
    fn a_file_with_the_text_of_the_app_gets_a_version_and_a_deleted_one_is_replaced() {
        let temp = Temp::new("changed");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            conflict(),
            // Someone put the text of the app back.
            holds("v7", "1"),
            uploaded("a1", "v8"),
            gone(),
            uploaded("a2", "v1"),
        ]);
        let share = temp.signed_in(&server);
        let save = |text| share.save_file(&temp.record(), "transcript.md", text).unwrap();
        save("1");
        assert_eq!(save("2").version, "v8");
        assert_eq!(save("3").id, "a2");
        assert!(requests.lock().unwrap()[4].contains(r#""expected_version":"v7""#));
    }

    #[test]
    fn a_page_gets_the_meeting_beside_the_minutes_and_sends_only_what_changed() {
        let temp = Temp::new("page");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            ("200 OK", json!({ "id": "a1" })),
            uploaded("a1", "v2"),
            ("200 OK", json!({ "id": "a1" })),
        ]);
        let share = temp.signed_in(&server);
        let save = |markdown, notes: &str, stamp| {
            let meeting = json!({ "notes": notes });
            share
                .save_page(&temp.record(), &PageContent { markdown, meeting: &meeting, stamp }, false, || {
                    Ok(true)
                })
                .unwrap();
            let shared = shared(&temp.record()).unwrap().unwrap();
            assert_eq!((shared.stamp.as_str(), shared.gone), (stamp, false));
        };
        save("# 1", "a", "s1");
        save("# 2", "a", "s2");
        save("# 2", "b", "s3");
        let requests = requests.lock().unwrap();
        assert!(
            requests[2].starts_with("PUT /api/v1/artifacts/a1/meeting ")
                && requests[2].contains(r#"{"notes":"a"}"#)
        );
        assert!(requests[3].starts_with("POST /api/v1/artifacts/a1/versions"));
        assert!(requests[4].contains(r#"{"notes":"b"}"#));
        assert_eq!(requests.len(), 5);
    }

    #[test]
    fn a_page_that_the_user_deleted_stays_away_until_asked_for() {
        let temp = Temp::new("page-gone");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            gone(),
            uploaded("a2", "v1"),
            ("200 OK", json!({})),
        ]);
        let share = temp.signed_in(&server);
        let meeting = json!({});
        let save = |markdown, again| {
            share
                .save_page(
                    &temp.record(),
                    &PageContent { markdown, meeting: &meeting, stamp: "s" },
                    again,
                    || Ok(true),
                )
                .unwrap();
            shared(&temp.record()).unwrap().unwrap()
        };
        save("1", false);
        assert!(save("2", false).gone);
        assert!(save("3", false).gone);
        assert_eq!(requests.lock().unwrap().len(), 4);
        let back = save("3", true);
        assert_eq!((back.id.as_str(), back.gone), ("a2", false));
    }

    /// The key of a request that makes a file.
    fn key(request: &str) -> &str {
        request.lines().nth(1).unwrap().split_once(": ").unwrap().1
    }

    fn save_once(share: &ArtifactShare, record: &Path, markdown: &str, again: bool) -> Result<()> {
        let page = PageContent { markdown, meeting: &json!({}), stamp: "s" };
        share.save_page(record, &page, again, || Ok(true))
    }

    #[test]
    fn a_page_whose_answer_was_lost_is_found_again_and_gets_the_new_text() {
        let temp = Temp::new("page-lost");
        let (server, requests) = serve(vec![
            refreshed("b"),
            ("502 Bad Gateway", json!({})),
            uploaded("a1", "v1"),
            holds("v1", "1"),
            uploaded("a1", "v2"),
            ("200 OK", json!({})),
        ]);
        let share = temp.signed_in(&server);
        assert!(save_once(&share, &temp.record(), "1", false).is_err());
        assert!(is_unsure(&temp.record()));
        save_once(&share, &temp.record(), "2", false).unwrap();
        assert!(!is_unsure(&temp.record()) && !sending(&temp.record()).exists());
        assert_eq!(shared(&temp.record()).unwrap().unwrap().version, "v2");
        let requests = requests.lock().unwrap();
        assert_eq!(key(&requests[1]), key(&requests[2]));
        assert!(requests[4].starts_with("POST /api/v1/artifacts/a1/versions "));
        assert_eq!(requests.len(), 6);
    }

    #[test]
    fn a_page_whose_answer_was_lost_and_that_was_deleted_is_made_anew() {
        let temp = Temp::new("page-lost-deleted");
        let (server, requests) = serve(vec![
            refreshed("b"),
            ("502 Bad Gateway", json!({})),
            refused("409 Conflict", "idempotency-key-used"),
            uploaded("a2", "v1"),
            ("200 OK", json!({})),
        ]);
        let share = temp.signed_in(&server);
        let save = || save_once(&share, &temp.record(), "1", false);
        assert!(save().is_err() && save().is_err());
        save().unwrap();
        let requests = requests.lock().unwrap();
        assert_eq!(key(&requests[1]), key(&requests[2]));
        assert_ne!(key(&requests[2]), key(&requests[3]));
    }

    #[test]
    fn a_refused_page_is_not_in_doubt_and_a_new_one_gets_a_new_key() {
        let temp = Temp::new("page-refused");
        let (server, requests) = serve(vec![
            refreshed("b"),
            ("413 Payload Too Large", json!({})),
            uploaded("a1", "v1"),
            gone(),
            uploaded("a2", "v1"),
            ("200 OK", json!({})),
        ]);
        let share = temp.signed_in(&server);
        assert!(save_once(&share, &temp.record(), "1", false).is_err());
        assert!(!is_unsure(&temp.record()));
        save_once(&share, &temp.record(), "1", false).unwrap();
        save_once(&share, &temp.record(), "1", true).unwrap();
        let requests = requests.lock().unwrap();
        assert_ne!(key(&requests[2]), key(&requests[4]));
    }

    #[test]
    fn a_page_that_is_no_longer_wanted_is_not_sent() {
        let temp = Temp::new("page-unwanted");
        let (server, requests) = serve(vec![refreshed("b"), uploaded("a1", "v1")]);
        let share = temp.signed_in(&server);
        let page = PageContent { markdown: "1", meeting: &json!({}), stamp: "s" };
        share.save_page(&temp.record(), &page, false, || Ok(false)).unwrap();
        assert_eq!(requests.lock().unwrap().len(), 1);
        assert!(!is_unsure(&temp.record()) && shared(&temp.record()).unwrap().is_none());

        let asked = std::cell::Cell::new(0);
        let is_wanted = || Ok(asked.replace(asked.get() + 1) == 0);
        share.save_page(&temp.record(), &page, false, is_wanted).unwrap();
        assert_eq!(requests.lock().unwrap().len(), 2);
        assert_eq!(shared(&temp.record()).unwrap().unwrap().stamp, "");
    }

    #[test]
    fn a_page_that_was_edited_there_is_left_alone() {
        let temp = Temp::new("page-edited");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            conflict(),
            holds("v2", "edited"),
            // What only the user sees beside the text still goes there.
            ("200 OK", json!({})),
            conflict(),
            holds("v3", "1"),
            uploaded("a1", "v4"),
        ]);
        let share = temp.signed_in(&server);
        let state = || shared(&temp.record()).unwrap().unwrap();
        save_once(&share, &temp.record(), "1", false).unwrap();
        let page = PageContent { markdown: "2", meeting: &json!({ "notes": "a" }), stamp: "s2" };
        share.save_page(&temp.record(), &page, true, || Ok(true)).unwrap();
        assert!(state().edited && !state().gone);
        assert_eq!((state().version.as_str(), state().stamp.as_str()), ("v1", "s2"));
        // The app has nothing newer than what it once sent.
        let page = PageContent { markdown: "1", ..page };
        share.save_page(&temp.record(), &page, false, || Ok(true)).unwrap();
        assert!(!state().edited);
        // The text of the app came back there.
        let page = PageContent { markdown: "3", ..page };
        share.save_page(&temp.record(), &page, false, || Ok(true)).unwrap();
        assert_eq!((state().edited, state().version.as_str()), (false, "v4"));
        let requests = requests.lock().unwrap();
        assert!(requests[4].starts_with("GET /api/v1/artifacts/a1/content "));
        assert!(requests[5].starts_with("PUT /api/v1/artifacts/a1/meeting "));
        assert!(requests[8].contains(r#""expected_version":"v3""#));
        assert_eq!(requests.len(), 9);
    }

    #[test]
    fn a_text_that_an_assistant_wrote_there_is_found_and_then_replaced() {
        let temp = Temp::new("written-there");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            holds("v1", "empty"),
            holds("v2", "minutes"),
            uploaded("a1", "v3"),
        ]);
        let share = temp.signed_in(&server);
        let record = temp.record();
        share.save_file(&record, "minutes.md", "empty").unwrap();
        assert!(share.written_there(&record).unwrap().is_none());
        let written = share.written_there(&record).unwrap().unwrap();
        assert_eq!(written.text, "minutes");
        share.take_over(&record, written.version, &written.text).unwrap();
        assert_eq!(share.save_file(&record, "minutes.md", "tidied").unwrap().version, "v3");
        assert!(requests.lock().unwrap()[4].contains(r#""expected_version":"v2""#));
    }

    #[test]
    fn a_file_that_was_deleted_there_is_made_anew_when_asked_for() {
        let temp = Temp::new("deleted-there");
        let (server, _) = serve(vec![refreshed("b"), uploaded("a1", "v1"), gone(), uploaded("a2", "v1")]);
        let share = temp.signed_in(&server);
        let record = temp.record();
        share.save_file(&record, "minutes.md", "empty").unwrap();
        assert!(share.written_there(&record).unwrap().is_none());
        assert!(share.written_there(&record).unwrap().is_none());
        assert_eq!(share.save_file(&record, "minutes.md", "empty").unwrap().id, "a2");
    }

    #[test]
    fn an_update_whose_answer_was_lost_is_not_taken_for_an_edit() {
        let temp = Temp::new("update-lost");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            ("502 Bad Gateway", json!({})),
            conflict(),
            holds("v2", "2"),
            uploaded("a1", "v3"),
        ]);
        let share = temp.signed_in(&server);
        save_once(&share, &temp.record(), "1", false).unwrap();
        assert!(save_once(&share, &temp.record(), "2", false).is_err());
        save_once(&share, &temp.record(), "3", false).unwrap();
        let state = shared(&temp.record()).unwrap().unwrap();
        assert_eq!((state.edited, state.version.as_str()), (false, "v3"));
        assert!(state.unanswered.is_empty());
        assert_eq!(requests.lock().unwrap().len(), 7);
    }

    #[test]
    fn a_page_that_was_deleted_is_noticed_without_a_change() {
        let temp = Temp::new("page-look");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            uploaded("a1", "v1"),
            // A server that does not know the address says nothing about the file.
            refused("404 Not Found", "unknown-operation"),
            gone(),
        ]);
        let share = temp.signed_in(&server);
        let is_gone = || shared(&temp.record()).unwrap().unwrap().gone;
        share.look_for_page(&temp.record()).unwrap();
        save_once(&share, &temp.record(), "1", false).unwrap();
        share.look_for_page(&temp.record()).unwrap();
        assert!(share.look_for_page(&temp.record()).is_err());
        assert!(!is_gone());
        share.look_for_page(&temp.record()).unwrap();
        assert!(is_gone());
        share.look_for_page(&temp.record()).unwrap();
        let requests = requests.lock().unwrap();
        assert!(requests[3].starts_with("GET /api/v1/artifacts/a1 "));
        assert_eq!(requests.len(), 6);
    }

    fn project(id: &str) -> Value {
        json!({
            "id": id, "name": "開発", "base_visibility": "workspace", "has_guests": false,
            "slack_channel": "dev", "can_post": true,
        })
    }

    #[test]
    fn a_page_goes_to_a_project_and_back() {
        let temp = Temp::new("share");
        let choices = json!({ "choose_url": "u", "items": [project("p1")], "next_cursor": null });
        let (server, requests) = serve(vec![
            refreshed("b"),
            ("200 OK", choices.clone()),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            placed("a1", "v1", Some("p1")),
            ("200 OK", choices),
            placed("a1", "v1", Some("p1")),
            uploaded("a1", "v1"),
        ]);
        let share = temp.signed_in(&server);
        let record = temp.record();
        let before = share.places(&record).unwrap();
        assert_eq!((before.destinations[0].project_id.as_str(), before.place), ("p1", None));
        assert_eq!(share.share_with(&record, Some("p1"), true).unwrap(), Moved::Gone);
        save_once(&share, &record, "1", false).unwrap();
        assert_eq!(share.share_with(&record, Some("p1"), false).unwrap(), Moved::Done);
        let place = Place { visibility: "project".into(), project_id: Some("p1".into()) };
        assert_eq!(share.places(&record).unwrap().place, Some(place));
        assert_eq!(share.share_with(&record, None, true).unwrap(), Moved::Done);
        let requests = requests.lock().unwrap();
        assert!(requests[4].starts_with("PUT /api/v1/artifacts/a1/location "));
        assert!(requests[4].contains(r#""notify":false"#) && requests[4].contains(r#""project_id":"p1""#));
        assert!(requests[7].contains(r#""project_id":null"#));
    }

    #[test]
    fn a_page_that_cannot_be_shared_tells_why() {
        let temp = Temp::new("share-refused");
        let (server, _) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            refused("403 Forbidden", "project-not-allowed"),
            refused("409 Conflict", "shared-elsewhere"),
            refused("403 Forbidden", "insufficient-scope"),
            gone(),
        ]);
        let share = temp.signed_in(&server);
        save_once(&share, &temp.record(), "1", false).unwrap();
        let try_it = || share.share_with(&temp.record(), Some("p1"), true);
        assert_eq!(try_it().unwrap(), Moved::NotAllowed);
        assert_eq!(try_it().unwrap(), Moved::Elsewhere);
        assert!(try_it().is_err());
        assert!(!shared(&temp.record()).unwrap().unwrap().gone);
        assert_eq!(try_it().unwrap(), Moved::Gone);
        assert!(shared(&temp.record()).unwrap().unwrap().gone);
    }

    #[test]
    fn only_a_page_of_the_site_is_opened_to_choose_projects() {
        let temp = Temp::new("share-choose");
        let (server, _) = serve(vec![
            refreshed("b"),
            ("200 OK", json!({ "choose_url": "https://other.test/", "items": [] })),
        ]);
        assert!(temp.signed_in(&server).choose_url(&temp.record()).is_err());
    }

    #[test]
    fn the_app_remembers_whether_there_are_pages() {
        let temp = Temp::new("pages");
        let (server, _) = serve(vec![
            refreshed("b"),
            i_am("a", true),
            ("500 Internal Server Error", json!({})),
            i_am("a", false),
        ]);
        let share = temp.signed_in(&server);
        assert!(!share.company("a").has_pages);
        share.look_for_pages("a").unwrap();
        assert!(share.company("a").has_pages);
        assert!(share.look_for_pages("a").is_err());
        assert!(share.company("a").has_pages);
        share.look_for_pages("a").unwrap();
        assert!(!share.company("a").has_pages);
    }

    #[test]
    fn a_revoked_sign_in_is_forgotten_and_its_account_stays() {
        let temp = Temp::new("revoked");
        let (server, _) = serve(vec![("400 Bad Request", json!({ "error": "invalid_grant" }))]);
        let share = temp.signed_in(&server);
        assert!(share.company("a").signed_in);
        assert!(share.save_file(&temp.record(), "transcript.md", "1").is_err());
        assert!(!share.company("a").signed_in);
        share.claim(&temp.record()).unwrap();
        assert_eq!(owner(&temp.record()).as_deref(), Some("a"));
    }

    fn owner(record: &Path) -> Option<String> {
        read::<Account>(&account_path(record)).unwrap().map(|account| account.id)
    }

    #[test]
    fn with_several_accounts_a_meeting_waits_for_the_choice_and_goes_only_there() {
        let temp = Temp::new("several");
        let (server, requests) = serve(vec![refreshed("b2"), uploaded("b1", "v1"), ("200 OK", json!({}))]);
        let share = temp.signed_in(&server);
        share.sign_in_as("b");
        let record = temp.record();
        share.claim(&record).unwrap();
        assert_eq!(owner(&record), None);
        assert!(save_once(&share, &record, "1", true).is_err());
        assert!(requests.lock().unwrap().is_empty());

        share.hand_over(std::slice::from_ref(&record), "b").unwrap();
        save_once(&share, &record, "1", false).unwrap();
        assert_eq!(owner(&record).as_deref(), Some("b"));
        assert_eq!(read::<Credential>(&share.path("b")).unwrap().unwrap().grant.unwrap(), "b2");
        assert_eq!(read::<Credential>(&share.path("a")).unwrap().unwrap().grant.unwrap(), "first");
    }

    #[test]
    fn a_meeting_that_goes_to_another_account_leaves_nothing_at_the_first() {
        let temp = Temp::new("hand-over");
        let (server, requests) = serve(vec![
            refreshed("a2"),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            ("500 Internal Server Error", json!({})),
            ("200 OK", json!({ "id": "a1" })),
            refreshed("b2"),
            uploaded("b1", "v1"),
            ("200 OK", json!({})),
        ]);
        let share = temp.signed_in(&server);
        let record = temp.record();
        let records = [temp.0.join("other.json"), record.clone()];
        save_once(&share, &record, "1", false).unwrap();
        share.sign_in_as("b");
        // The page is still there, so the meeting stays with it.
        assert!(share.hand_over(&records, "b").is_err());
        assert_eq!((owner(&record).as_deref(), record.exists()), (Some("a"), true));

        share.hand_over(&records, "b").unwrap();
        assert!(!record.exists());
        save_once(&share, &record, "1", false).unwrap();
        assert_eq!(shared(&record).unwrap().unwrap().id, "b1");
        let requests = requests.lock().unwrap();
        assert!(requests[4].starts_with("DELETE /api/v1/artifacts/a1 "), "{}", requests[4]);
        assert!(requests[6].starts_with("POST /api/v1/artifacts "));
    }

    #[test]
    fn a_meeting_whose_page_may_exist_stays_where_it_is() {
        let temp = Temp::new("hand-over-unsure");
        let (server, _) = serve(vec![refreshed("a2"), ("502 Bad Gateway", json!({}))]);
        let share = temp.signed_in(&server);
        assert!(save_once(&share, &temp.record(), "1", false).is_err());
        share.sign_in_as("b");
        assert!(share.hand_over(&[temp.record()], "b").is_err());
        assert_eq!(owner(&temp.record()).as_deref(), Some("a"));
    }

    #[test]
    fn signing_out_of_one_account_keeps_the_other_and_what_belongs_to_whom() {
        let temp = Temp::new("sign-out");
        let (server, requests) = serve(vec![
            ("503 Service Unavailable", json!({})),
            ("200 OK", Value::Null),
            ("400 Bad Request", json!({ "error": "invalid_request" })),
        ]);
        let share = temp.signed_in(&server);
        let record = temp.record();
        share.claim(&record).unwrap();
        share.sign_in_as("b");
        assert!(share.sign_out("a").is_err());
        assert!(share.company("a").signed_in);
        share.sign_out("a").unwrap();
        assert_eq!(share.companies().unwrap(), [share.company("b")]);
        assert_eq!(owner(&record).as_deref(), Some("a"));
        // Only one account is left, but the meeting is not its own.
        assert!(save_once(&share, &record, "1", true).is_err());
        assert_eq!(requests.lock().unwrap().len(), 2);
        assert!(requests.lock().unwrap()[1].starts_with("POST /api/auth/oauth2/revoke "));
        share.sign_out("b").unwrap();
        assert!(share.companies().unwrap().is_empty());
    }

    #[test]
    fn the_sign_in_of_an_earlier_version_becomes_an_account() {
        let temp = Temp::new("adopt");
        let share = ArtifactShare::new("http://unused", temp.0.join("accounts"));
        let old = temp.0.join("artifact-share.json");
        std::fs::write(
            &old,
            r#"{"refresh_token":"first","rotation_request_id":"r","account":{"id":"a","email":"a@example.com"}}"#,
        )
        .unwrap();
        std::fs::write(old.with_extension("pages"), "").unwrap();
        share.adopt(&old, |claim| claim(&temp.record()).unwrap()).unwrap();
        assert_eq!(owner(&temp.record()).as_deref(), Some("a"));
        let company = share.company("a");
        assert_eq!(
            (company.name.as_str(), company.signed_in, company.has_pages),
            ("a@example.com", false, true)
        );
        assert!(!old.exists() && !old.with_extension("pages").exists());
        share.adopt(&old, |_| panic!("there is nothing left")).unwrap();
    }

    /// Agrees in the browser, or not.
    fn answer_with(answer: &'static str) -> impl Fn(&str) -> Result<()> {
        move |page| {
            let page = reqwest::Url::parse(page)?;
            let get = |name: &str| page.query_pairs().find(|(key, _)| key == name).unwrap().1.into_owned();
            assert!(page.path() == "/api/auth/oauth2/authorize" && get("client_id") == APP_ID);
            assert_eq!(get("scope"), SCOPE);
            let url = format!("{}?{answer}&state={}", get("redirect_uri"), get("state"));
            std::thread::spawn(move || reqwest::blocking::get(url));
            Ok(())
        }
    }

    #[test]
    fn a_sign_in_waits_for_the_browser() {
        let temp = Temp::new("sign-in");
        let (server, requests) = serve(vec![refreshed("first"), i_am("a", true), uploaded("a1", "v1")]);
        let share = ArtifactShare::new(&server, temp.0.join("accounts"));
        assert!(share.sign_in("PC", Language::En, |_| Ok(()), || true).is_err());
        assert!(
            share
                .sign_in("PC", Language::En, answer_with("error=access_denied"), || false)
                .unwrap()
                .is_none()
        );
        assert!(share.companies().unwrap().is_empty() && requests.lock().unwrap().is_empty());
        let company =
            share.sign_in("Dana’s PC", Language::En, answer_with("code=c"), || false).unwrap().unwrap();
        assert_eq!((company.name.as_str(), company.signed_in, company.has_pages), ("a.example", true, true));
        assert_eq!(share.companies().unwrap(), [company]);
        share.save_file(&temp.record(), "transcript.md", "1").unwrap();
        let requests = requests.lock().unwrap();
        assert!(requests[0].contains("code=c&code_verifier=") && requests[0].contains("device_name=Dana"));
        assert!(requests[1].starts_with("GET /api/v1/connection "));
    }

    #[test]
    fn the_sign_in_of_an_older_version_ends_once_the_user_signs_in_anew() {
        let temp = Temp::new("sign-in-anew");
        let (server, requests) =
            serve(vec![refreshed("first"), i_am("a", true), ("200 OK", json!({ "revoked": true }))]);
        let share = ArtifactShare::new(&server, temp.0.join("accounts"));
        std::fs::create_dir_all(&share.accounts).unwrap();
        std::fs::write(
            share.path("a"),
            r#"{"refresh_token":"old","rotation_request_id":"r","account":{"id":"a","email":"a@example.com"},"has_pages":true}"#,
        )
        .unwrap();
        let before = share.company("a");
        assert!(!before.signed_in && before.outdated && before.has_pages);
        assert!(share.save_file(&temp.record(), "transcript.md", "1").is_err());
        let company = share.sign_in("PC", Language::En, answer_with("code=c"), || false).unwrap().unwrap();
        assert!(company.signed_in && !company.outdated);
        let requests = requests.lock().unwrap();
        assert!(requests[2].starts_with("POST /api/cli/auth/revoke ") && requests[2].contains("\"old\""));
        assert_eq!(read::<Credential>(&share.path("a")).unwrap().unwrap().old, None);
    }
}
