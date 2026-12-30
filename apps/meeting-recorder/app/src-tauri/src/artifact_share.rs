//! Keeps transcripts and minutes on Artifact Share, in files that only the user can open until the user
//! shares them.
//!
//! The app signs in as a "publisher". Such a client works only on the files it made, so whoever steals
//! its credential reads nothing but texts that lie unprotected next to it anyway. It can share them only
//! with the projects that the user allowed on the site.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail, ensure};
use meeting_recorder::folder::write_whole;
use meeting_recorder::library::{Account, account_path};
use reqwest::StatusCode;
use reqwest::blocking::multipart::{Form, Part};
use reqwest::blocking::{Client, RequestBuilder, Response};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::model::hex;

pub const SERVER: &str = "https://artifactshare.com";
const CLIENT_ID: &str = "artifactshare-cli";

pub struct ArtifactShare {
    server: String,
    /// Holds one file for each account that the user signed in to.
    accounts: PathBuf,
    /// Each use of a credential replaces it, so only one may happen at a time.
    client: Mutex<Client>,
}

/// A sign-in that waits for the user in the browser.
#[derive(Deserialize)]
pub struct SignIn {
    device_code: String,
    /// The browser shows the same code.
    pub user_code: String,
    pub verification_uri_complete: String,
    expires_in: u64,
    interval: u64,
}

#[derive(Serialize, Deserialize)]
struct Credential {
    /// Gone once it expired or the user revoked it. The account stays, so that the meetings from then on
    /// still belong to it.
    refresh_token: Option<String>,
    /// Repeating a request with the same id gets the same answer, in case the first one was lost.
    rotation_request_id: String,
    account: Account,
    /// The workspace of the account has pages for meetings.
    #[serde(default)]
    has_pages: bool,
}

/// The one credential that versions before the accounts kept.
#[derive(Serialize, Deserialize)]
struct OldCredential {
    refresh_token: Option<String>,
    rotation_request_id: String,
    #[serde(default)]
    account: Option<Account>,
}

/// An account for the screen.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Company {
    pub id: String,
    pub name: String,
    pub email: String,
    pub signed_in: bool,
    pub has_pages: bool,
}

impl From<Credential> for Company {
    fn from(Credential { refresh_token, account, has_pages, .. }: Credential) -> Self {
        Self { signed_in: refresh_token.is_some(), has_pages, ..Self::from(account) }
    }
}

impl From<Account> for Company {
    fn from(account: Account) -> Self {
        let name = account.name().into();
        Self { id: account.id, name, email: account.email, signed_in: false, has_pages: false }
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
    Done(Uploaded),
    Gone,
    Edited,
}

/// A meeting for its page.
pub struct PageContent<'a> {
    pub markdown: &'a str,
    /// What only the user sees beside the text, as `PUT /api/meetings/{id}` takes it.
    pub meeting: &'a Value,
    pub stamp: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Uploaded {
    id: String,
    version_id: String,
    share_url: String,
    /// False when an earlier upload with the same key had arrived. Nothing was written then.
    #[serde(default)]
    created: Option<bool>,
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
    project_id: String,
    name: String,
    base_visibility: String,
    has_guests: bool,
    slack_channel: Option<String>,
    can_post: bool,
}

/// Where a file is, and who can open it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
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
    destinations: Vec<Destination>,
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
        Self { server: server.into(), accounts, client: Mutex::default() }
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

    /// Takes over the sign-in that a version before the accounts left in `old`. `claim_earlier` lets the
    /// meetings from then belong to its account, before anything else can happen to them.
    pub fn adopt(&self, old: &Path, claim_earlier: impl FnOnce(&dyn Fn(&Path) -> Result<()>)) -> Result<()> {
        let client = self.client.lock().unwrap();
        let Some(mut credential) = read::<OldCredential>(old)? else { return Ok(()) };
        let pages = old.with_extension("pages");
        if credential.account.is_none()
            && let Some(token) = &credential.refresh_token
        {
            let (access, next) = match self.refresh(&client, token, &credential.rotation_request_id)? {
                Some(tokens) => tokens,
                None => return remove(&pages).and_then(|()| remove(old)),
            };
            credential = OldCredential {
                refresh_token: Some(next),
                rotation_request_id: uuid::Uuid::new_v4().to_string(),
                account: None,
            };
            write_private(old, &credential)?;
            credential.account = Some(self.whoami(&client, &access)?);
        }
        if let Some(account) = credential.account {
            claim_earlier(&|record| claim(record, &account).map(drop));
            self.save(&Credential {
                refresh_token: credential.refresh_token,
                rotation_request_id: credential.rotation_request_id,
                account,
                has_pages: pages.exists(),
            })?;
        }
        remove(&pages)?;
        remove(old)
    }

    /// Asks whether the workspace of an account has pages for meetings.
    pub fn look_for_pages(&self, id: &str) -> Result<()> {
        #[derive(Deserialize)]
        struct Pages {
            enabled: bool,
        }
        let client = self.client.lock().unwrap();
        let token = self.access_token(&client, id)?;
        let response = client.get(self.url("/api/meetings")).bearer_auth(&token).send()?;
        // A server from before the pages knows no such address.
        let gone = matches!(response.status(), StatusCode::NOT_FOUND | StatusCode::FORBIDDEN);
        let has_pages = !gone && read_answer::<Pages>(response)?.enabled;
        let mut credential = read::<Credential>(&self.path(id))?.context("not signed in")?;
        if credential.account.domain.is_none() {
            // A version before the accounts did not ask for it.
            credential.account = self.whoami(&client, &token)?;
        }
        self.save(&Credential { has_pages, ..credential })
    }

    /// Ends the sign-in to one account. The meetings stay on this PC and still belong to it.
    pub fn sign_out(&self, id: &str) -> Result<()> {
        let client = self.client.lock().unwrap();
        let Some(credential) = read::<Credential>(&self.path(id))? else { return Ok(()) };
        if let Some(token) = credential.refresh_token {
            let request = client.post(self.url("/api/cli/auth/revoke"));
            let response = request.json(&json!({ "refresh_token": token })).send()?;
            if response.status() != StatusCode::UNAUTHORIZED {
                read_answer::<Value>(response)?;
            }
        }
        remove(&self.path(id))
    }

    /// Lets the meeting of `records` belong to another account. Its files are deleted where they were,
    /// because one that stays there would never be brought up to date again.
    pub fn hand_over(&self, records: &[PathBuf], id: &str) -> Result<()> {
        let client = self.client.lock().unwrap();
        let account = self.account(id)?;
        let first = records.first().context("the meeting has no files")?;
        if account_path(first).exists() {
            self.delete_files(&client, records)?;
        }
        write_whole(&account_path(first), &serde_json::to_vec_pretty(&account)?)
    }

    fn delete_files(&self, client: &Client, records: &[PathBuf]) -> Result<()> {
        ensure!(!records.iter().any(|record| is_unsure(record)), "it is not known whether a file was saved");
        let mut token = None;
        for record in records {
            let Some(known) = read::<Shared>(record)? else { continue };
            if !known.gone {
                if token.is_none() {
                    token = Some(self.token_for(client, record)?);
                }
                let request = client.delete(self.url(&format!("/api/cli/artifacts/{}", known.id)));
                let response = request.bearer_auth(token.as_ref().unwrap()).send()?;
                if response.status() != StatusCode::NOT_FOUND {
                    read_answer::<Value>(response)?;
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
        let client = self.client.lock().unwrap();
        let token = self.token_for(&client, record)?;
        if !is_wanted()? {
            return Ok(());
        }
        let mut shared = match self.save_text(&client, &token, record, "minutes.md", page.markdown, again)? {
            Some(shared) => shared,
            None => return forget(record),
        };
        let json = serde_json::to_vec(page.meeting)?;
        let sha256 = hex(&Sha256::digest(&json));
        if shared.meeting_sha256 != sha256 {
            if !is_wanted()? {
                return Ok(());
            }
            let request = client.put(self.url(&format!("/api/meetings/{}", shared.id)));
            let request = request.bearer_auth(&token).header("Content-Type", "application/json");
            let response = request.body(json).send()?;
            if response.status() == StatusCode::NOT_FOUND {
                return forget(record);
            }
            read_answer::<Value>(response)?;
            shared.meeting_sha256 = sha256;
        }
        shared.stamp = page.stamp.into();
        write_whole(record, &serde_json::to_vec_pretty(&shared)?)
    }

    /// Notices when the user deleted the file that `record` remembers, or gave it away.
    pub fn look_for_page(&self, record: &Path) -> Result<()> {
        let Some(known) = read::<Shared>(record)?.filter(|known| !known.gone) else { return Ok(()) };
        let client = self.client.lock().unwrap();
        let token = self.token_for(&client, record)?;
        let request = client.get(self.url(&format!("/api/cli/artifacts/{}", known.id)));
        let response = request.bearer_auth(token).send()?;
        if response.status() == StatusCode::NOT_FOUND {
            return forget(record);
        }
        read_answer::<Value>(response).map(drop)
    }

    /// Where the file of `record` can go, and where it is now.
    pub fn places(&self, record: &Path) -> Result<Places> {
        let client = self.client.lock().unwrap();
        let token = self.access_token(&client, &self.owner(record)?.id)?;
        let Destinations { destinations, .. } = self.destinations(&client, &token)?;
        let Some(known) = read::<Shared>(record)?.filter(|known| !known.gone) else {
            return Ok(Places { destinations, place: None });
        };
        let request = client.get(self.url(&format!("/api/cli/artifacts/{}", known.id)));
        let response = request.bearer_auth(token).send()?;
        if response.status() == StatusCode::NOT_FOUND {
            forget(record)?;
            return Ok(Places { destinations, place: None });
        }
        Ok(Places { destinations, place: Some(read_answer(response)?) })
    }

    /// The page where the user chooses the projects that the app can share with.
    pub fn choose_url(&self, record: &Path) -> Result<String> {
        let client = self.client.lock().unwrap();
        let token = self.access_token(&client, &self.owner(record)?.id)?;
        let Destinations { choose_url, .. } = self.destinations(&client, &token)?;
        ensure!(choose_url.starts_with(&self.url("/")), "the page is not on Artifact Share");
        Ok(choose_url)
    }

    fn destinations(&self, client: &Client, token: &str) -> Result<Destinations> {
        answer(client.get(self.url("/api/cli/destinations")).bearer_auth(token))
    }

    /// Shares the file of `record` with a project, or lets only the user open it again.
    pub fn share_with(&self, record: &Path, project: Option<&str>, notify: bool) -> Result<Moved> {
        let Some(known) = read::<Shared>(record)?.filter(|known| !known.gone) else {
            return Ok(Moved::Gone);
        };
        let client = self.client.lock().unwrap();
        let token = self.token_for(&client, record)?;
        let request = client.put(self.url(&format!("/api/cli/shareables/{}/destination", known.id)));
        let request = request.json(&json!({ "project_id": project, "notify": notify }));
        let response = request.bearer_auth(token).send()?;
        match response.status() {
            StatusCode::NOT_FOUND => forget(record).map(|()| Moved::Gone),
            StatusCode::CONFLICT => Ok(Moved::Elsewhere),
            StatusCode::BAD_REQUEST if project.is_some() => Ok(Moved::NotAllowed),
            _ => read_answer::<Value>(response).map(|_| Moved::Done),
        }
    }

    /// What the file that `record` remembers holds, if this app did not send it.
    pub fn written_there(&self, record: &Path) -> Result<Option<Written>> {
        let Some(known) = read::<Shared>(record)?.filter(|known| !known.gone) else { return Ok(None) };
        let client = self.client.lock().unwrap();
        let token = self.token_for(&client, record)?;
        let Some(Current { version, text, sha256 }) = self.current(&client, &token, &known.id)? else {
            forget(record)?;
            return Ok(None);
        };
        let is_ours = sha256 == known.sha256 || known.unanswered.contains(&sha256);
        Ok((!is_ours).then_some(Written { version, text }))
    }

    /// Lets the next save replace what `written_there` found, now that this PC has it.
    pub fn take_over(&self, record: &Path, version: String, text: &str) -> Result<()> {
        let _client = self.client.lock().unwrap();
        let known = read::<Shared>(record)?.context("the file is not known")?;
        let sha256 = hex(&Sha256::digest(text));
        let taken = Shared { version, sha256, edited: false, unanswered: Vec::new(), ..known };
        write_whole(record, &serde_json::to_vec_pretty(&taken)?)
    }

    /// With an `account`, the browser agrees only as that one.
    pub fn start_sign_in(&self, computer: &str, account: Option<&str>) -> Result<SignIn> {
        let request = self.client.lock().unwrap().post(self.url("/api/auth/device/code"));
        let name = client_name(computer);
        let request =
            request.json(&json!({ "client_id": CLIENT_ID, "preset": "publisher", "device_name": name }));
        let mut sign_in: SignIn = answer(request)?;
        if let Some(account) = account {
            let page = &sign_in.verification_uri_complete;
            sign_in.verification_uri_complete =
                reqwest::Url::parse_with_params(page, [("account", account)])?.into();
        }
        Ok(sign_in)
    }

    /// Returns once the user has agreed in the browser. `cancelled` is asked again and again.
    pub fn finish_sign_in(
        &self,
        sign_in: &SignIn,
        computer: &str,
        cancelled: impl Fn() -> bool,
    ) -> Result<Company> {
        #[derive(Deserialize)]
        struct Token {
            access_token: String,
        }
        #[derive(Deserialize)]
        struct Refresh {
            refresh_token: String,
        }
        let until = Instant::now() + Duration::from_secs(sign_in.expires_in);
        let mut interval = Duration::from_secs(sign_in.interval.max(1));
        let token: Token = loop {
            let next = Instant::now() + interval;
            while Instant::now() < next {
                if cancelled() {
                    bail!("the sign-in was cancelled");
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            if Instant::now() > until {
                bail!("the sign-in took too long");
            }
            let request = self.client.lock().unwrap().post(self.url("/api/auth/device/token"));
            let request = request.json(&json!({
                "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
                "device_code": sign_in.device_code,
                "client_id": CLIENT_ID,
            }));
            // The network may be away for a moment.
            let Ok(response) = request.send() else { continue };
            let status = response.status();
            if status.is_success() {
                break response.json()?;
            }
            let body: Value = response.json().unwrap_or_default();
            match body["error"].as_str() {
                Some("authorization_pending") => {}
                Some("slow_down") => interval += Duration::from_secs(5),
                Some("access_denied") => bail!("the sign-in was refused"),
                _ if status == StatusCode::TOO_MANY_REQUESTS || status.is_server_error() => {}
                error => bail!("the server answered {status} {}", error.unwrap_or_default()),
            }
        };
        let client = self.client.lock().unwrap();
        let account = self.whoami(&client, &token.access_token)?;
        let request = client.post(self.url("/api/cli/auth/refresh-credentials"));
        let request = request.bearer_auth(token.access_token);
        let refresh: Refresh = answer(request.json(&json!({ "device_name": client_name(computer) })))?;
        let had_pages = read::<Credential>(&self.path(&account.id))?.is_some_and(|known| known.has_pages);
        let credential = Credential {
            refresh_token: Some(refresh.refresh_token),
            rotation_request_id: uuid::Uuid::new_v4().to_string(),
            account,
            has_pages: had_pages,
        };
        self.save(&credential)?;
        Ok(credential.into())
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
        let client = self.client.lock().unwrap();
        let token = self.token_for(&client, record)?;
        let shared = self.save_text(&client, &token, record, name, markdown, true)?;
        shared.context("the file is gone")
    }

    /// Answers `None` when the file is gone and `again` does not ask for a new one.
    fn save_text(
        &self,
        client: &Client,
        token: &str,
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
                match self.update(client, token, &known, name, markdown)? {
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
        let uploaded = match updated {
            Some(uploaded) => uploaded,
            None if known.is_some() && !again => return Ok(None),
            None => self.create(client, token, record, name, markdown)?,
        };
        // The earlier upload may have held another text.
        let is_earlier = uploaded.created == Some(false);
        let beside = known.filter(|_| is_update).map(|known| known.meeting_sha256);
        let shared = Shared {
            id: uploaded.id,
            version: uploaded.version_id,
            url: uploaded.share_url,
            sha256: if is_earlier { String::new() } else { sha256 },
            meeting_sha256: beside.unwrap_or_default(),
            stamp: String::new(),
            gone: false,
            edited: false,
            unanswered: Vec::new(),
        };
        write_whole(record, &serde_json::to_vec_pretty(&shared)?)?;
        remove(&sending(record))?;
        if is_earlier {
            return self.save_text(client, token, record, name, markdown, again);
        }
        Ok(Some(shared))
    }

    /// Makes a file. The key stays on disk until its answer was kept, so that the next try finds the
    /// file instead of making a second one.
    fn create(
        &self,
        client: &Client,
        token: &str,
        record: &Path,
        name: &str,
        markdown: &str,
    ) -> Result<Uploaded> {
        let path = sending(record);
        let earlier = read::<String>(&path)?;
        let is_first = earlier.is_none();
        let key = earlier.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        write_whole(&path, &serde_json::to_vec(&key)?)?;
        let form = file(name, markdown)?.text("visibility", "private");
        let request = client.post(self.url("/api/shareables/uploads")).query(&[("publish_key", &key)]);
        let response = request.bearer_auth(token).multipart(form).send()?;
        if is_first && response.status().is_client_error() {
            // Nothing was made.
            remove(&path)?;
        }
        read_answer(response)
    }

    /// Leaves the file alone when it holds a text that this app did not send.
    fn update(
        &self,
        client: &Client,
        token: &str,
        known: &Shared,
        name: &str,
        markdown: &str,
    ) -> Result<Update> {
        let mut version = known.version.clone();
        loop {
            let request = client
                .post(self.url(&format!("/api/shareables/{}/versions", known.id)))
                .query(&[("expected_version", &version)])
                .bearer_auth(token);
            let response = request.multipart(file(name, markdown)?).send()?;
            match response.status() {
                StatusCode::NOT_FOUND => return Ok(Update::Gone),
                StatusCode::CONFLICT => {
                    let Some(current) = self.current(client, token, &known.id)? else {
                        return Ok(Update::Gone);
                    };
                    if current.version == version {
                        bail!("the file cannot be updated: {}", response.text().unwrap_or_default());
                    }
                    if current.sha256 != known.sha256 && !known.unanswered.contains(&current.sha256) {
                        return Ok(Update::Edited);
                    }
                    version = current.version;
                }
                _ => return read_answer(response).map(Update::Done),
            }
        }
    }

    /// Answers `None` when the file is gone.
    fn current(&self, client: &Client, token: &str, id: &str) -> Result<Option<Current>> {
        #[derive(Deserialize)]
        struct Part {
            version_id: String,
            content: String,
            next_offset: Option<u64>,
        }
        let mut offset = 0;
        let mut version = None;
        let mut text = String::new();
        loop {
            let request = client.get(self.url(&format!("/api/cli/artifacts/{id}")));
            let response = request.query(&[("offset", offset)]).bearer_auth(token).send()?;
            if response.status() == StatusCode::NOT_FOUND {
                return Ok(None);
            }
            let part: Part = read_answer(response)?;
            if version.get_or_insert_with(|| part.version_id.clone()) != &part.version_id {
                bail!("the file changed while it was read");
            }
            text += &part.content;
            match part.next_offset {
                Some(next) => offset = next,
                None => {
                    let sha256 = hex(&Sha256::digest(&text));
                    return Ok(Some(Current { version: part.version_id, text, sha256 }));
                }
            }
        }
    }

    /// A token of the account that the meeting of `record` belongs to. No other one may see its text,
    /// and its page would look deleted from there.
    fn token_for(&self, client: &Client, record: &Path) -> Result<String> {
        let owner = self.owner(record)?;
        let token = self.access_token(client, &owner.id)?;
        claim(record, &owner)?;
        Ok(token)
    }

    fn owner(&self, record: &Path) -> Result<Account> {
        match read::<Account>(&account_path(record))? {
            Some(owner) => Ok(owner),
            None => self.only_account()?.context("the meeting belongs to no account yet"),
        }
    }

    fn access_token(&self, client: &Client, id: &str) -> Result<String> {
        let credential = read::<Credential>(&self.path(id))?.context("not signed in")?;
        let token = credential.refresh_token.as_ref().context("not signed in")?;
        let tokens = self.refresh(client, token, &credential.rotation_request_id)?;
        let (access, next) = tokens.unzip();
        let rotation_request_id = uuid::Uuid::new_v4().to_string();
        self.save(&Credential { refresh_token: next, rotation_request_id, ..credential })?;
        access.context("the sign-in expired")
    }

    /// Answers an access token and the next refresh token, or `None` when the sign-in expired or the user
    /// revoked it.
    fn refresh(&self, client: &Client, token: &str, request_id: &str) -> Result<Option<(String, String)>> {
        #[derive(Deserialize)]
        struct Refreshed {
            access_token: String,
            refresh_token: String,
        }
        let request = client
            .post(self.url("/api/cli/auth/refresh"))
            .json(&json!({ "refresh_token": token, "rotation_request_id": request_id }));
        let response = request.send()?;
        if response.status() == StatusCode::UNAUTHORIZED {
            return Ok(None);
        }
        let Refreshed { access_token, refresh_token } = read_answer(response)?;
        Ok(Some((access_token, refresh_token)))
    }

    fn whoami(&self, client: &Client, token: &str) -> Result<Account> {
        #[derive(Deserialize)]
        struct User {
            id: String,
            email: String,
        }
        #[derive(Deserialize)]
        struct Workspace {
            hosted_domain: Option<String>,
        }
        #[derive(Deserialize)]
        struct Whoami {
            user: User,
            workspace: Workspace,
        }
        let request = client.get(self.url("/api/cli/whoami")).bearer_auth(token);
        let Whoami { user, workspace } = answer(request)?;
        Ok(Account { id: user.id, email: user.email, domain: workspace.hosted_domain })
    }

    fn save(&self, credential: &Credential) -> Result<()> {
        std::fs::create_dir_all(&self.accounts)?;
        write_private(&self.path(&credential.account.id), credential)
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.server)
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

/// How the browser and the settings of Artifact Share name this app. Only some characters are allowed.
fn client_name(computer: &str) -> String {
    let computer: String =
        computer.chars().filter(|c| c.is_alphanumeric() || " ._-".contains(*c)).take(70).collect();
    format!("Artifact Share Meetings {}", computer.trim()).trim_end().into()
}

fn file(name: &str, markdown: &str) -> Result<Form> {
    let part = Part::text(markdown.to_owned()).file_name(name.to_owned()).mime_str("text/markdown")?;
    Ok(Form::new().part("file", part))
}

fn answer<T: DeserializeOwned>(request: RequestBuilder) -> Result<T> {
    read_answer(request.send()?)
}

fn read_answer<T: DeserializeOwned>(response: Response) -> Result<T> {
    let status = response.status();
    if !status.is_success() {
        bail!("the server answered {status}: {}", response.text().unwrap_or_default());
    }
    Ok(response.json()?)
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
                seen.lock().unwrap().push(format!("{first}\n{}", String::from_utf8_lossy(&content)));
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
                refresh_token: Some("first".into()),
                rotation_request_id: "r".into(),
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

    fn i_am(id: &str) -> (&'static str, Value) {
        let Account { id, email, domain } = account(id);
        ("200 OK", json!({ "user": { "id": id, "email": email }, "workspace": { "hosted_domain": domain } }))
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn refreshed(next: &str) -> (&'static str, Value) {
        ("200 OK", json!({ "access_token": "access", "refresh_token": next }))
    }

    fn uploaded(id: &str, version: &str) -> (&'static str, Value) {
        ("200 OK", json!({ "id": id, "versionId": version, "shareUrl": format!("https://as.test/a/{id}") }))
    }

    /// The answer to a request for the text of a file.
    fn holds(version: &str, text: &str) -> (&'static str, Value) {
        ("200 OK", json!({ "version_id": version, "content": text, "next_offset": null }))
    }

    #[test]
    fn a_transcript_gets_one_file_and_then_new_versions_of_it() {
        let temp = Temp::new("versions");
        let (server, requests) =
            serve(vec![refreshed("second"), uploaded("a1", "v1"), refreshed("third"), uploaded("a1", "v2")]);
        let share = temp.signed_in(&server);
        for text in ["# 定例", "# 定例", "# 定例 2"] {
            let shared = share.save_file(&temp.record(), "transcript.md", text).unwrap();
            assert_eq!(shared.url, "https://as.test/a/a1");
        }
        let requests = requests.lock().unwrap();
        assert!(requests[0].contains("\"first\"") && requests[2].contains("\"second\""), "{requests:?}");
        assert!(requests[1].starts_with("POST /api/shareables/uploads?publish_key="));
        assert!(requests[1].contains("# 定例") && requests[1].contains("private"));
        assert!(requests[3].starts_with("POST /api/shareables/a1/versions?expected_version=v1 "));
        assert_eq!(requests.len(), 4);
    }

    #[test]
    fn a_file_with_the_text_of_the_app_gets_a_version_and_a_deleted_one_is_replaced() {
        let temp = Temp::new("changed");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            refreshed("c"),
            ("409 Conflict", json!({})),
            // Someone put the text of the app back.
            holds("v7", "1"),
            uploaded("a1", "v8"),
            refreshed("d"),
            ("404 Not Found", json!({})),
            uploaded("a2", "v1"),
        ]);
        let share = temp.signed_in(&server);
        let save = |text| share.save_file(&temp.record(), "transcript.md", text).unwrap();
        save("1");
        assert_eq!(save("2").version, "v8");
        assert_eq!(save("3").id, "a2");
        assert!(requests.lock().unwrap()[5].contains("expected_version=v7"));
    }

    #[test]
    fn a_page_gets_the_meeting_beside_the_minutes_and_sends_only_what_changed() {
        let temp = Temp::new("page");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            ("200 OK", json!({ "id": "a1" })),
            refreshed("c"),
            uploaded("a1", "v2"),
            refreshed("d"),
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
        assert!(requests[2].starts_with("PUT /api/meetings/a1 ") && requests[2].contains(r#"{"notes":"a"}"#));
        assert!(requests[4].starts_with("POST /api/shareables/a1/versions"));
        assert!(requests[6].contains(r#"{"notes":"b"}"#));
        assert_eq!(requests.len(), 7);
    }

    #[test]
    fn a_page_that_the_user_deleted_stays_away_until_asked_for() {
        let temp = Temp::new("page-gone");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            refreshed("c"),
            ("404 Not Found", json!({})),
            refreshed("d"),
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
        assert_eq!(requests.lock().unwrap().len(), 5);
        let back = save("3", true);
        assert_eq!((back.id.as_str(), back.gone), ("a2", false));
    }

    /// The key in the address of an upload.
    fn key(request: &str) -> &str {
        request.split_once("publish_key=").unwrap().1.split_once(' ').unwrap().0
    }

    fn save_once(share: &ArtifactShare, record: &Path, markdown: &str, again: bool) -> Result<()> {
        let page = PageContent { markdown, meeting: &json!({}), stamp: "s" };
        share.save_page(record, &page, again, || Ok(true))
    }

    #[test]
    fn a_page_whose_answer_was_lost_is_found_again_and_gets_the_new_text() {
        let temp = Temp::new("page-lost");
        let mut found = uploaded("a1", "v1");
        found.1["created"] = json!(false);
        let (server, requests) = serve(vec![
            refreshed("b"),
            ("502 Bad Gateway", json!({})),
            refreshed("c"),
            found,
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
        assert_eq!(key(&requests[1]), key(&requests[3]));
        assert!(requests[4].starts_with("POST /api/shareables/a1/versions?expected_version=v1 "));
        assert_eq!(requests.len(), 6);
    }

    #[test]
    fn a_refused_page_is_not_in_doubt_and_a_new_one_gets_a_new_key() {
        let temp = Temp::new("page-refused");
        let (server, requests) = serve(vec![
            refreshed("b"),
            ("413 Payload Too Large", json!({})),
            refreshed("c"),
            uploaded("a1", "v1"),
            ("404 Not Found", json!({})),
            refreshed("d"),
            uploaded("a2", "v1"),
            ("200 OK", json!({})),
        ]);
        let share = temp.signed_in(&server);
        assert!(save_once(&share, &temp.record(), "1", false).is_err());
        assert!(!is_unsure(&temp.record()));
        save_once(&share, &temp.record(), "1", false).unwrap();
        save_once(&share, &temp.record(), "1", true).unwrap();
        let requests = requests.lock().unwrap();
        assert_ne!(key(&requests[3]), key(&requests[6]));
    }

    #[test]
    fn a_page_that_is_no_longer_wanted_is_not_sent() {
        let temp = Temp::new("page-unwanted");
        let (server, requests) = serve(vec![refreshed("b"), refreshed("c"), uploaded("a1", "v1")]);
        let share = temp.signed_in(&server);
        let page = PageContent { markdown: "1", meeting: &json!({}), stamp: "s" };
        share.save_page(&temp.record(), &page, false, || Ok(false)).unwrap();
        assert_eq!(requests.lock().unwrap().len(), 1);
        assert!(!is_unsure(&temp.record()) && shared(&temp.record()).unwrap().is_none());

        let asked = std::cell::Cell::new(0);
        let is_wanted = || Ok(asked.replace(asked.get() + 1) == 0);
        share.save_page(&temp.record(), &page, false, is_wanted).unwrap();
        assert_eq!(requests.lock().unwrap().len(), 3);
        assert_eq!(shared(&temp.record()).unwrap().unwrap().stamp, "");
    }

    #[test]
    fn a_page_that_was_edited_there_is_left_alone() {
        let temp = Temp::new("page-edited");
        let mut first = holds("v2", "edi");
        first.1["next_offset"] = json!(3);
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            refreshed("c"),
            ("409 Conflict", json!({})),
            first,
            holds("v2", "ted"),
            // What only the user sees beside the text still goes there.
            ("200 OK", json!({})),
            refreshed("d"),
            refreshed("e"),
            ("409 Conflict", json!({})),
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
        assert!(requests[6].contains("offset=3") && requests[7].starts_with("PUT /api/meetings/a1 "));
        assert!(requests[12].contains("expected_version=v3"));
        assert_eq!(requests.len(), 13);
    }

    #[test]
    fn a_text_that_an_assistant_wrote_there_is_found_and_then_replaced() {
        let temp = Temp::new("written-there");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            refreshed("c"),
            holds("v1", "empty"),
            refreshed("d"),
            holds("v2", "minutes"),
            refreshed("e"),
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
        assert!(requests.lock().unwrap()[7].contains("expected_version=v2"));
    }

    #[test]
    fn a_file_that_was_deleted_there_is_made_anew_when_asked_for() {
        let temp = Temp::new("deleted-there");
        let (server, _) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            refreshed("c"),
            ("404 Not Found", json!({})),
            refreshed("d"),
            uploaded("a2", "v1"),
        ]);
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
            refreshed("c"),
            ("502 Bad Gateway", json!({})),
            refreshed("d"),
            ("409 Conflict", json!({})),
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
        assert_eq!(requests.lock().unwrap().len(), 9);
    }

    #[test]
    fn a_page_that_was_deleted_is_noticed_without_a_change() {
        let temp = Temp::new("page-look");
        let (server, requests) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            refreshed("c"),
            ("200 OK", json!({})),
            refreshed("d"),
            ("500 Internal Server Error", json!({})),
            refreshed("e"),
            ("404 Not Found", json!({})),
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
        assert!(requests[4].starts_with("GET /api/cli/artifacts/a1 "));
        assert_eq!(requests.len(), 9);
    }

    fn project(id: &str) -> Value {
        json!({
            "project_id": id, "name": "開発", "base_visibility": "workspace", "has_guests": false,
            "slack_channel": "dev", "can_post": true,
        })
    }

    #[test]
    fn a_page_goes_to_a_project_and_back() {
        let temp = Temp::new("share");
        let choices = json!({ "choose_url": "u", "destinations": [project("p1")] });
        let (server, requests) = serve(vec![
            refreshed("b"),
            ("200 OK", choices.clone()),
            refreshed("c"),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            refreshed("d"),
            ("200 OK", json!({ "id": "a1" })),
            refreshed("e"),
            ("200 OK", choices),
            ("200 OK", json!({ "id": "a1", "visibility": "project", "project_id": "p1" })),
            refreshed("f"),
            ("200 OK", json!({ "id": "a1" })),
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
        assert!(requests[6].starts_with("PUT /api/cli/shareables/a1/destination "));
        assert!(requests[6].contains(r#""notify":false"#) && requests[6].contains(r#""project_id":"p1""#));
        assert!(requests[11].contains(r#""project_id":null"#));
    }

    #[test]
    fn a_page_that_cannot_be_shared_tells_why() {
        let temp = Temp::new("share-refused");
        let (server, _) = serve(vec![
            refreshed("b"),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            refreshed("c"),
            ("400 Bad Request", json!({ "error": "invalid-destination" })),
            refreshed("d"),
            ("409 Conflict", json!({ "error": "location-changed" })),
            refreshed("e"),
            ("500 Internal Server Error", json!({})),
            refreshed("f"),
            ("404 Not Found", json!({})),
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
            ("200 OK", json!({ "choose_url": "https://other.test/", "destinations": [] })),
        ]);
        assert!(temp.signed_in(&server).choose_url(&temp.record()).is_err());
    }

    #[test]
    fn the_app_remembers_whether_there_are_pages() {
        let temp = Temp::new("pages");
        let (server, _) = serve(vec![
            refreshed("b"),
            ("200 OK", json!({ "enabled": true })),
            refreshed("c"),
            ("500 Internal Server Error", json!({})),
            refreshed("d"),
            ("403 Forbidden", json!({})),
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
        let (server, _) = serve(vec![("401 Unauthorized", json!({}))]);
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
        assert_eq!(read::<Credential>(&share.path("b")).unwrap().unwrap().refresh_token.unwrap(), "b2");
        assert_eq!(read::<Credential>(&share.path("a")).unwrap().unwrap().refresh_token.unwrap(), "first");
    }

    #[test]
    fn a_meeting_that_goes_to_another_account_leaves_nothing_at_the_first() {
        let temp = Temp::new("hand-over");
        let (server, requests) = serve(vec![
            refreshed("a2"),
            uploaded("a1", "v1"),
            ("200 OK", json!({})),
            refreshed("a3"),
            ("500 Internal Server Error", json!({})),
            refreshed("a4"),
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
        assert!(requests[6].starts_with("DELETE /api/cli/artifacts/a1 "), "{}", requests[6]);
        assert!(requests[8].starts_with("POST /api/shareables/uploads"));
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
            ("200 OK", json!({ "revoked": true })),
            ("401 Unauthorized", json!({})),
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
            ("a@example.com", true, true)
        );
        assert!(!old.exists() && !old.with_extension("pages").exists());
        share.adopt(&old, |_| panic!("there is nothing left")).unwrap();
    }

    #[test]
    fn an_earlier_sign_in_without_an_account_asks_for_it() {
        let temp = Temp::new("adopt-unknown");
        let (server, requests) =
            serve(vec![refreshed("b"), ("502 Bad Gateway", json!({})), refreshed("c"), i_am("a")]);
        let share = ArtifactShare::new(&server, temp.0.join("accounts"));
        let old = temp.0.join("artifact-share.json");
        std::fs::write(&old, r#"{"refresh_token":"first","rotation_request_id":"r"}"#).unwrap();
        assert!(share.adopt(&old, |_| ()).is_err());
        share.adopt(&old, |_| ()).unwrap();
        assert_eq!(share.company("a").name, "a.example");
        let requests = requests.lock().unwrap();
        assert!(requests[2].contains("\"b\""));
        assert!(!old.exists());
    }

    #[test]
    fn a_sign_in_waits_for_the_browser() {
        let temp = Temp::new("sign-in");
        let code = json!({
            "device_code": "d", "user_code": "ABCD", "verification_uri_complete": "https://as.test/device?user_code=ABCD",
            "expires_in": 60, "interval": 1,
        });
        let (server, requests) = serve(vec![
            ("200 OK", code),
            ("400 Bad Request", json!({ "error": "authorization_pending" })),
            ("200 OK", json!({ "access_token": "access" })),
            i_am("a"),
            ("200 OK", json!({ "refresh_token": "first" })),
        ]);
        let share = ArtifactShare::new(&server, temp.0.join("accounts"));
        let sign_in = share.start_sign_in("Dana’s PC/1", Some("a")).unwrap();
        assert_eq!(sign_in.verification_uri_complete, "https://as.test/device?user_code=ABCD&account=a");
        assert!(share.finish_sign_in(&sign_in, "PC", || true).is_err());
        assert!(share.companies().unwrap().is_empty());
        let company = share.finish_sign_in(&sign_in, "PC", || false).unwrap();
        assert_eq!((company.name.as_str(), company.signed_in), ("a.example", true));
        assert_eq!(share.companies().unwrap(), [company]);
        assert!(requests.lock().unwrap()[0].contains("Artifact Share Meetings Danas PC1"));
    }
}
