//! The meetings on this PC, one folder each. The files hold all there is to know, so the app shows
//! the right state after a crash or a restart.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::folder::{RecordingFolder, Status, write_whole};
use crate::todos;
use crate::transcript::Segment;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};

pub struct Library {
    pub(crate) root: PathBuf,
    /// Held while minutes are saved, because a to-do changes the files of several meetings.
    pub(crate) saving: Mutex<()>,
    /// Whether the transcript of this time has unread segments. The app asks every second.
    unread: Mutex<HashMap<MeetingId, (SystemTime, bool)>>,
}

/// The time of the start in milliseconds since 1970, which is also the name of the folder.
pub type MeetingId = u64;

#[derive(Serialize)]
pub struct Meeting {
    pub id: MeetingId,
    /// Empty until the user gives one.
    pub title: String,
    /// Known once the recording is complete.
    pub seconds: Option<f64>,
    pub status: Status,
    /// The one before it, such as that of last week.
    pub follows: Option<MeetingId>,
    /// The assistant that writes the minutes as soon as there is a transcript.
    pub minutes_by: Option<String>,
    pub has_minutes: bool,
    /// The id of the meeting in the calendar that this one records.
    pub planned: Option<String>,
}

/// A meeting in the user's calendar.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PlannedMeeting {
    pub id: String,
    /// The same for all that repeat.
    pub series: String,
}

/// An account of one company on Artifact Share. A person has one for each company they work with.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Account {
    pub id: String,
    pub email: String,
    /// The one of the company, if the workspace belongs to one.
    #[serde(default)]
    pub domain: Option<String>,
}

impl Account {
    /// How the user tells the companies apart.
    pub fn name(&self) -> &str {
        self.domain.as_ref().unwrap_or(&self.email)
    }
}

/// Holds the account that a meeting belongs to. `file` is any file of its folder.
pub fn account_path(file: &Path) -> PathBuf {
    file.with_file_name("account.json")
}

/// What the user wrote.
#[derive(Serialize, Deserialize, Default)]
pub struct Notes {
    pub title: String,
    pub memo: String,
    /// The names of the voices in the system audio, by their number. Empty where there is none.
    #[serde(default)]
    pub speakers: Vec<String>,
    /// The one before this one, such as that of last week.
    #[serde(default)]
    pub follows: Option<MeetingId>,
    /// The name and the company came with that one, so they go with it when the user chose it by mistake.
    #[serde(default)]
    pub title_of_earlier: bool,
    #[serde(default, alias = "company_of_series")]
    pub company_of_earlier: bool,
    /// The user asked this assistant for the minutes when the recording ended.
    #[serde(default)]
    pub minutes_by: Option<String>,
    #[serde(default)]
    pub planned: Option<PlannedMeeting>,
    /// The meeting goes to its page on Artifact Share. No meeting from before that existed does so by
    /// itself.
    #[serde(default)]
    pub uploads: bool,
}

/// What the assistant answers. The app draws it, and makes the text for Artifact Share from it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Minutes {
    pub overview: String,
    pub decisions: Vec<Decision>,
    pub todos: Vec<Todo>,
    pub topics: Vec<Topic>,
    /// What the assistant was not sure of. The text holds its best guess until the user answers.
    #[serde(default)]
    pub questions: Vec<Question>,
    /// The user changed what the assistant wrote.
    #[serde(default)]
    pub edited: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Decision {
    pub text: String,
    /// The time in the recording as the transcript writes it, such as 12:31. An assistant may leave
    /// it out.
    pub at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Todo {
    pub what: String,
    pub who: String,
    pub due: String,
    pub at: Option<String>,
    /// The same for every copy of the to-do, however many meetings it goes through.
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub done: bool,
    /// The meeting in which it was finished.
    #[serde(default)]
    pub done_in: Option<MeetingId>,
    /// The earlier meeting that it comes from, if it was carried over.
    #[serde(default)]
    pub since: Option<MeetingId>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Topic {
    pub title: String,
    pub points: Vec<String>,
    pub at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Question {
    pub ask: String,
    pub at: Option<String>,
    /// What the minutes say now. Once they no longer do, the question is settled.
    pub was: String,
    /// The to-do that says it. Without one, the words may be anywhere in the minutes.
    pub todo: Option<AskedTodo>,
    /// Each takes the place of `was`.
    pub answers: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AskedTodo {
    pub key: String,
    pub part: TodoPart,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum TodoPart {
    Who,
    Due,
}

/// What the app can put on Artifact Share.
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum SharedText {
    Transcript,
    Minutes,
}

impl Library {
    pub fn new(root: PathBuf) -> Self {
        Self { root, saving: Mutex::default(), unread: Mutex::default() }
    }

    /// The library of the installed app.
    pub fn of_the_app() -> Result<Self> {
        let data = if cfg!(windows) {
            std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
        } else {
            std::env::home_dir().map(|home| home.join("Library/Application Support"))
        };
        let data = data.context("this user has no folder for the data of apps")?;
        Ok(Self::new(data.join("com.artifactshare.meeting-recorder").join("meetings")))
    }

    pub fn path(&self, id: MeetingId) -> PathBuf {
        self.root.join(id.to_string())
    }

    pub fn recording(&self, id: MeetingId) -> RecordingFolder {
        RecordingFolder::new(self.path(id))
    }

    /// Makes the folder of a meeting that starts now.
    pub fn create(&self) -> Result<MeetingId> {
        let id = u64::try_from(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis())?;
        std::fs::create_dir_all(self.path(id))?;
        Ok(id)
    }

    /// Newest first, without folders that hold no recording yet. A folder that cannot be read does
    /// not hide the others.
    pub fn meetings(&self) -> Result<Vec<Meeting>> {
        let entries = match std::fs::read_dir(&self.root) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error.into()),
        };
        let mut ids: Vec<MeetingId> =
            entries.filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok()).collect();
        ids.sort_unstable_by(|a, b| b.cmp(a));
        let read = |id| self.meeting(id).inspect_err(|error| eprintln!("{error:#}")).ok();
        let started = |meeting: &Meeting| !matches!(meeting.status, Status::Empty);
        Ok(ids.into_iter().filter_map(read).filter(started).collect())
    }

    /// Makes the folder, so that a program which does not see it knows that something hides it.
    pub fn prepare(&self) -> Result<()> {
        Ok(std::fs::create_dir_all(&self.root)?)
    }

    /// Fails where `meetings` would only find none, because the folder does not exist or is hidden, as
    /// in the sandbox of an AI agent.
    pub fn ensure_visible(&self) -> Result<()> {
        std::fs::read_dir(&self.root).map(drop).with_context(|| {
            format!(
                "cannot see the folder of the meetings, so this does not tell whether there are any. \
                 In a sandbox, run this again outside of it. Otherwise, start the Artifact Share Meetings app once. \
                 The folder is {}",
                self.root.display()
            )
        })
    }

    pub fn meeting(&self, id: MeetingId) -> Result<Meeting> {
        let folder = self.recording(id);
        let read = || -> Result<Meeting> {
            let status = folder.status()?;
            let recording = folder.recording()?;
            let seconds = recording.map(|r| r.mic.track.seconds.max(r.system.track.seconds));
            let Notes { title, follows, minutes_by, planned, .. } = self.notes(id)?;
            let has_minutes = self.minutes_path(id).exists();
            Ok(Meeting {
                id,
                title,
                seconds,
                status,
                follows,
                minutes_by,
                has_minutes,
                planned: planned.map(|planned| planned.id),
            })
        };
        read().with_context(|| format!("cannot read {}", self.path(id).display()))
    }

    pub fn notes(&self, id: MeetingId) -> Result<Notes> {
        match std::fs::read(self.notes_path(id)) {
            Ok(json) => Ok(serde_json::from_slice(&json)?),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Notes::default()),
            Err(error) => Err(error.into()),
        }
    }

    pub fn save_notes(&self, id: MeetingId, notes: &Notes) -> Result<()> {
        write_whole(&self.notes_path(id), &serde_json::to_vec_pretty(notes)?)
    }

    /// The account that the meeting belongs to, once that is known.
    pub fn account(&self, id: MeetingId) -> Result<Option<Account>> {
        match std::fs::read(account_path(&self.notes_path(id))) {
            Ok(json) => Ok(Some(serde_json::from_slice(&json)?)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub fn segments(&self, id: MeetingId) -> Result<Vec<Segment>> {
        let transcript = self.recording(id).transcript()?;
        Ok(transcript.context("the meeting has no transcript yet")?.segments)
    }

    /// Whether the transcript lacks utterances in English.
    pub fn has_unread(&self, id: MeetingId) -> Result<bool> {
        let folder = self.recording(id);
        let written = std::fs::metadata(folder.transcript_path())?.modified()?;
        let mut known = self.unread.lock().unwrap();
        if let Some((_, answer)) = known.get(&id).filter(|(time, _)| *time == written) {
            return Ok(*answer);
        }
        let answer = folder.transcript()?.is_some_and(|transcript| transcript.has_unread());
        known.insert(id, (written, answer));
        Ok(answer)
    }

    /// Deletes the audio, the text and the notes for good. What followed the meeting then follows the one
    /// before it.
    pub fn delete(&self, id: MeetingId) -> Result<()> {
        let status = self.recording(id).status()?;
        ensure!(
            !matches!(status, Status::Recording { .. } | Status::Transcribing { .. }),
            "the meeting is still being worked on"
        );
        self.close_gap(id)?;
        Ok(std::fs::remove_dir_all(self.path(id))?)
    }

    /// What the assistant wrote, if it did.
    pub fn minutes(&self, id: MeetingId) -> Result<Option<Minutes>> {
        match std::fs::read(self.minutes_path(id)) {
            Ok(json) => {
                let mut minutes: Minutes = serde_json::from_slice(&json)?;
                todos::name(id, &mut minutes.todos);
                Ok(Some(minutes))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub fn minutes_path(&self, id: MeetingId) -> PathBuf {
        self.path(id).join("minutes.json")
    }

    /// Remembers the file on Artifact Share that holds this text.
    pub fn shared_path(&self, id: MeetingId, text: SharedText) -> PathBuf {
        self.path(id).join(match text {
            SharedText::Transcript => "shared-transcript.json",
            SharedText::Minutes => "shared-minutes.json",
        })
    }

    /// The address of the page with the minutes on Artifact Share, unless the user deleted it there.
    pub fn page(&self, id: MeetingId) -> Result<Option<String>> {
        #[derive(Deserialize)]
        struct Page {
            url: String,
            #[serde(default)]
            gone: bool,
        }
        match std::fs::read(self.shared_path(id, SharedText::Minutes)) {
            Ok(json) => {
                let page: Page = serde_json::from_slice(&json)?;
                Ok((!page.gone).then_some(page.url))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// Changes with every text that the page on Artifact Share is made from, and with what the app sends
    /// of them, which the number at the start counts.
    pub fn stamp(&self, id: MeetingId) -> Result<String> {
        let changed = |path: PathBuf| match std::fs::metadata(path) {
            Ok(file) => Ok(file.modified()?.duration_since(UNIX_EPOCH)?.as_nanos()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(0),
            Err(error) => Err(anyhow::Error::from(error)),
        };
        let transcript = changed(self.recording(id).transcript_path())?;
        Ok(format!("2-{transcript}-{}-{}", changed(self.notes_path(id))?, changed(self.minutes_path(id))?))
    }

    fn notes_path(&self, id: MeetingId) -> PathBuf {
        self.path(id).join("notes.json")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(Library);

    impl Temp {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!("meeting-library-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            Self(Library::new(root))
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0.root);
        }
    }

    #[test]
    fn meetings_are_listed_newest_first_with_their_titles() {
        let Temp(library) = &Temp::new("list");
        assert!(library.meetings().unwrap().is_empty());
        assert!(library.ensure_visible().is_err());
        library.prepare().unwrap();
        library.ensure_visible().unwrap();
        for id in [900, 1000] {
            drop(library.recording(id).start().unwrap());
        }
        library.create().unwrap();
        library
            .save_notes(900, &Notes { title: "定例".into(), memo: "議題".into(), ..Notes::default() })
            .unwrap();
        let meetings = library.meetings().unwrap();
        assert_eq!(meetings.iter().map(|m| m.id).collect::<Vec<_>>(), [1000, 900]);
        assert_eq!(meetings[1].title, "定例");
    }

    #[test]
    fn minutes_keep_what_the_user_changed() {
        let Temp(library) = &Temp::new("minutes");
        let id = library.create().unwrap();
        // As written by an assistant, or by a version from before minutes could be changed.
        let written = r#"{"overview":"見積もり","decisions":[],"todos":[],"topics":[]}"#;
        std::fs::write(library.minutes_path(id), written).unwrap();
        let mut minutes = library.minutes(id).unwrap().unwrap();
        assert!(!minutes.edited);
        minutes.overview = "展示会".into();
        minutes.edited = true;
        library.save_minutes(id, &minutes).unwrap();
        assert_eq!(library.minutes(id).unwrap(), Some(minutes));
    }

    #[test]
    fn every_change_of_a_text_changes_the_stamp() {
        let Temp(library) = &Temp::new("stamp");
        let id = library.create().unwrap();
        let empty = library.stamp(id).unwrap();
        library.save_notes(id, &Notes::default()).unwrap();
        let noted = library.stamp(id).unwrap();
        std::fs::write(library.minutes_path(id), "{}").unwrap();
        let written = library.stamp(id).unwrap();
        assert!(empty != noted && noted != written, "{empty} {noted} {written}");
        assert_eq!(library.stamp(id).unwrap(), written);
    }

    #[test]
    fn a_page_is_known_until_it_is_deleted_there() {
        let Temp(library) = &Temp::new("page");
        let id = library.create().unwrap();
        assert_eq!(library.page(id).unwrap(), None);
        let path = library.shared_path(id, SharedText::Minutes);
        std::fs::write(&path, r#"{"id":"a1","url":"https://example.com/p/1"}"#).unwrap();
        assert_eq!(library.page(id).unwrap().as_deref(), Some("https://example.com/p/1"));
        std::fs::write(&path, r#"{"id":"a1","url":"https://example.com/p/1","gone":true}"#).unwrap();
        assert_eq!(library.page(id).unwrap(), None);
    }

    #[test]
    fn notes_from_before_the_pages_stay_on_this_pc() {
        let Temp(library) = &Temp::new("uploads");
        let id = library.create().unwrap();
        assert!(!library.notes(id).unwrap().uploads);
        std::fs::write(library.path(id).join("notes.json"), r#"{"title":"定例","memo":""}"#).unwrap();
        assert!(!library.notes(id).unwrap().uploads);
    }

    #[test]
    fn a_meeting_that_is_being_recorded_is_not_deleted() {
        let Temp(library) = &Temp::new("delete");
        let id = library.create().unwrap();
        let folder = library.recording(id);
        let session = folder.start().unwrap();
        assert!(library.delete(id).is_err());
        drop(session);
        library.delete(id).unwrap();
        assert!(!library.path(id).exists());
    }
}
