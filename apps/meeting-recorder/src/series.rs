//! Meetings that go on from one to the next, such as those of every week. A series belongs to one
//! company, and a meeting takes over only from its own series.

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};

use crate::folder::{Status, write_whole};
use crate::library::{Account, Library, Meeting, MeetingId, account_path};

/// The time when it was made in milliseconds since 1970.
pub type SeriesId = u64;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Series {
    pub id: SeriesId,
    pub name: String,
    /// The one that all its meetings belong to, once that is known.
    #[serde(default)]
    pub account: Option<Account>,
    /// The project on Artifact Share that the user last shared one of its meetings with.
    #[serde(default)]
    pub project: Option<String>,
}

impl Library {
    /// In the order of their names.
    pub fn series(&self) -> Result<Vec<Series>> {
        let mut all = self.stored_series()?.unwrap_or_default();
        if all.iter().any(|series| series.account.is_none()) {
            let meetings = self.meetings()?;
            for series in all.iter_mut().filter(|series| series.account.is_none()) {
                series.account = self.account_of(&meetings, series.id)?;
            }
        }
        all.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(all)
    }

    /// Makes a series that starts with `earlier`, if there is one, and goes on with the meeting `id`.
    pub fn create_series(&self, id: MeetingId, name: &str, earlier: Option<MeetingId>) -> Result<()> {
        let name = name.trim();
        if let Some(earlier) = earlier {
            ensure!(
                fits(&self.account(id)?, &self.account(earlier)?),
                "the meetings belong to two companies"
            );
            ensure!(self.notes(earlier)?.series.is_none(), "the earlier meeting has a series");
        }
        let mut all = self.series()?;
        ensure_free(name, &self.account(id)?, &all)?;
        let now = u64::try_from(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis())?;
        let new = all.iter().map(|series| series.id + 1).max().unwrap_or(0).max(now);
        all.push(Series { id: new, name: name.into(), account: None, project: None });
        self.store_series(&all)?;
        if let Some(earlier) = earlier {
            let mut notes = self.notes(earlier)?;
            notes.series = Some(new);
            self.save_notes(earlier, &notes)?;
        }
        self.join_series(id, Some(new))
    }

    pub fn rename_series(&self, id: SeriesId, name: &str) -> Result<()> {
        let name = name.trim();
        let mut all = self.series()?;
        let at = all.iter().position(|series| series.id == id).context("there is no such series")?;
        let mut series = all.remove(at);
        ensure_free(name, &series.account, &all)?;
        series.name = name.into();
        all.push(series);
        self.store_series(&all)
    }

    /// Keeps where the user shared a meeting of the series, to offer it for the next one.
    pub fn remember_project(&self, id: SeriesId, project: &str) -> Result<()> {
        let mut all = self.series()?;
        let series = all.iter_mut().find(|series| series.id == id).context("there is no such series")?;
        series.project = Some(project.into());
        self.store_series(&all)
    }

    /// Lets the meeting belong to a series, or to none. It then belongs to the company of the series, and
    /// takes over from the meeting before it there instead of from the one that it followed.
    pub fn join_series(&self, id: MeetingId, series: Option<SeriesId>) -> Result<()> {
        let mut notes = self.notes(id)?;
        if notes.series == series {
            return Ok(());
        }
        let (left, followed) = (notes.series, notes.follows);
        notes.follows = None;
        if let Some(left) = left {
            let known = self.series()?.into_iter().find(|known| known.id == left);
            if known.is_some_and(|known| known.name == notes.title) {
                notes.title.clear();
            }
        }
        if std::mem::take(&mut notes.company_of_series) && !self.has_shared(id)? {
            std::fs::remove_file(account_path(&self.minutes_path(id)))?;
        }
        if let Some(series) = series {
            let all = self.series()?;
            let Series { name, account, .. } =
                all.into_iter().find(|known| known.id == series).context("there is no such series")?;
            notes.company_of_series = self.belong_to(id, account)?;
            let is_before = |m: &Meeting| {
                m.series == Some(series) && m.id < id && matches!(m.status, Status::Transcribed)
            };
            notes.follows = self.meetings()?.into_iter().find(is_before).map(|meeting| meeting.id);
            if notes.title.trim().is_empty() {
                notes.title = name;
            }
        }
        notes.series = series;
        self.save_notes(id, &notes)?;
        if series.is_some() {
            // Keeps the company, which else goes with the last recording.
            self.store_series(&self.series()?)?;
        }
        self.carry_todos(id, notes.follows)?;
        match left {
            Some(left) => self.close_gap(id, followed, left),
            None => Ok(()),
        }
    }

    /// Forgets the series of a company that have no meeting left on this PC.
    pub fn forget_series(&self, of: &[SeriesId]) -> Result<()> {
        let meetings = self.meetings()?;
        let mut all = self.series()?;
        let is_used = |id| meetings.iter().any(|meeting| meeting.series == Some(id));
        all.retain(|series| !of.contains(&series.id) || is_used(series.id));
        self.store_series(&all)
    }

    /// Versions before the series only knew which meeting another one continues. Does nothing once there
    /// is a list of series.
    pub fn gather_series(&self) -> Result<()> {
        if self.stored_series()?.is_some() {
            return Ok(());
        }
        let mut all: Vec<Series> = Vec::new();
        for Meeting { id, title, .. } in self.meetings()?.into_iter().rev() {
            let mut notes = self.notes(id)?;
            let Some(earlier) = notes.follows.filter(|earlier| self.path(*earlier).exists()) else {
                continue;
            };
            let mut before = self.notes(earlier)?;
            let first = before.series.unwrap_or(earlier);
            let account = self.account(id)?;
            let known = match all.iter_mut().find(|series| series.id == first) {
                Some(series) => series,
                None => {
                    let account = self.account(earlier)?;
                    all.push(Series { id: first, name: before.title.trim().into(), account, project: None });
                    all.last_mut().unwrap()
                }
            };
            if !fits(&account, &known.account) {
                notes.follows = None;
                self.save_notes(id, &notes)?;
                continue;
            }
            known.account = known.account.take().or(account);
            if !title.trim().is_empty() {
                known.name = title.trim().into();
            }
            if before.series.is_none() {
                before.series = Some(first);
                self.save_notes(earlier, &before)?;
            }
            notes.series = Some(first);
            self.save_notes(id, &notes)?;
        }
        for series in all.iter_mut().filter(|series| series.name.is_empty()) {
            series.name = "名前のない定例".into();
        }
        self.store_series(&all)
    }

    /// The user chose the company of the meeting. `stays` in its series only if that is of the same one.
    pub fn settle_company(&self, id: MeetingId, stays: bool) -> Result<()> {
        let mut notes = self.notes(id)?;
        if std::mem::take(&mut notes.company_of_series) {
            self.save_notes(id, &notes)?;
        }
        if stays { Ok(()) } else { self.join_series(id, None) }
    }

    /// Whether a text of the meeting was sent to Artifact Share, so that its company is settled.
    fn has_shared(&self, id: MeetingId) -> Result<bool> {
        let mut has = false;
        for entry in std::fs::read_dir(self.path(id))? {
            has |= entry?.file_name().to_string_lossy().starts_with("shared-");
        }
        Ok(has)
    }

    /// Answers whether the meeting belonged to nobody before.
    fn belong_to(&self, id: MeetingId, account: Option<Account>) -> Result<bool> {
        let own = self.account(id)?;
        ensure!(fits(&own, &account), "the series belongs to another company");
        match account {
            Some(account) if own.is_none() => {
                write_whole(&account_path(&self.minutes_path(id)), &serde_json::to_vec_pretty(&account)?)?;
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    /// Puts what `earlier` left open in the place of what the minutes took over before.
    fn carry_todos(&self, id: MeetingId, earlier: Option<MeetingId>) -> Result<()> {
        let Some(mut minutes) = self.minutes(id)? else { return Ok(()) };
        let mut todos = earlier.map(|earlier| self.open_todos(earlier, id)).transpose()?.unwrap_or_default();
        todos.extend(minutes.todos.iter().filter(|todo| todo.since.is_none()).cloned());
        if todos == minutes.todos {
            return Ok(());
        }
        minutes.todos = todos;
        self.save_minutes(id, &minutes)
    }

    /// The meeting `id` left. What followed it now follows the one before, and a series without meetings
    /// was a mistake.
    fn close_gap(&self, id: MeetingId, before: Option<MeetingId>, series: SeriesId) -> Result<()> {
        for meeting in self.meetings()?.iter().filter(|meeting| meeting.series == Some(series)) {
            let mut notes = self.notes(meeting.id)?;
            if notes.follows == Some(id) {
                notes.follows = before;
                self.save_notes(meeting.id, &notes)?;
            }
        }
        self.forget_series(&[series])
    }

    fn account_of(&self, meetings: &[Meeting], series: SeriesId) -> Result<Option<Account>> {
        for meeting in meetings.iter().filter(|meeting| meeting.series == Some(series)) {
            if let Some(account) = self.account(meeting.id)? {
                return Ok(Some(account));
            }
        }
        Ok(None)
    }

    fn stored_series(&self) -> Result<Option<Vec<Series>>> {
        match std::fs::read(self.series_path()) {
            Ok(json) => Ok(Some(serde_json::from_slice(&json)?)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    fn store_series(&self, all: &[Series]) -> Result<()> {
        write_whole(&self.series_path(), &serde_json::to_vec_pretty(all)?)
    }

    fn series_path(&self) -> PathBuf {
        self.root.join("series.json")
    }
}

/// Two series of one company with the same name could not be told apart.
fn ensure_free(name: &str, account: &Option<Account>, all: &[Series]) -> Result<()> {
    ensure!(!name.is_empty(), "a series needs a name");
    let is_taken = all.iter().any(|series| series.name == name && fits(&series.account, account));
    ensure!(!is_taken, "there is a series with this name");
    Ok(())
}

/// Whether both can be of the same company.
fn fits(a: &Option<Account>, b: &Option<Account>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => a.id == b.id,
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::Notes;
    use crate::transcript::Transcript;

    struct Temp(Library);

    impl Temp {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!("meeting-series-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            Self(Library::new(root))
        }

        fn meeting(&self, id: MeetingId, title: &str, company: Option<&str>) {
            let library = &self.0;
            let folder = library.recording(id);
            drop(folder.start().unwrap());
            let transcript = Transcript { engine: "cpu".into(), segments: Vec::new() };
            std::fs::write(folder.transcript_path(), serde_json::to_vec(&transcript).unwrap()).unwrap();
            library.save_notes(id, &Notes { title: title.into(), ..Notes::default() }).unwrap();
            library.belong_to(id, company.map(account)).unwrap();
        }

        fn write_todo(&self, id: MeetingId, what: &str, since: Option<MeetingId>) {
            let todo =
                serde_json::json!({ "what": what, "who": "自分", "due": "未定", "at": null, "since": since });
            let minutes =
                serde_json::json!({ "overview": "", "decisions": [], "topics": [], "todos": [todo] });
            std::fs::write(self.0.minutes_path(id), minutes.to_string()).unwrap();
        }

        fn state(&self, id: MeetingId) -> (Option<SeriesId>, Option<MeetingId>) {
            let notes = self.0.notes(id).unwrap();
            (notes.series, notes.follows)
        }

        fn todos(&self, id: MeetingId) -> Vec<String> {
            self.0.minutes(id).unwrap().unwrap().todos.into_iter().map(|todo| todo.what).collect()
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0.root);
        }
    }

    fn account(id: &str) -> Account {
        Account { id: id.into(), email: format!("{id}@example.com"), domain: None }
    }

    #[test]
    fn a_meeting_takes_over_its_company_its_name_and_the_open_todos_of_its_series() {
        let temp = Temp::new("join");
        let library = &temp.0;
        temp.meeting(10, "先週", Some("a"));
        temp.write_todo(10, "送る", None);
        temp.meeting(20, "", Some("a"));
        temp.write_todo(20, "作る", None);
        library.create_series(20, " 週次 ", Some(10)).unwrap();
        let [series] = &library.series().unwrap()[..] else { panic!("one series") };
        assert_eq!((series.name.as_str(), &series.account), ("週次", &Some(account("a"))));
        assert_eq!((temp.state(10), temp.state(20)), ((Some(series.id), None), (Some(series.id), Some(10))));
        assert_eq!(temp.todos(20), ["送る", "作る"]);
        assert_eq!(library.notes(20).unwrap().title, "週次");

        temp.meeting(30, "今週", None);
        library.join_series(30, Some(series.id)).unwrap();
        assert_eq!(temp.state(30), (Some(series.id), Some(20)));
        assert_eq!(library.account(30).unwrap(), Some(account("a")));
        assert_eq!(library.notes(30).unwrap().title, "今週");
        assert!(library.create_series(30, "週次", None).is_err());
    }

    #[test]
    fn a_series_that_was_chosen_by_mistake_takes_its_company_and_its_name_back() {
        let temp = Temp::new("mistake");
        let library = &temp.0;
        temp.meeting(10, "", Some("a"));
        library.create_series(10, "週次", None).unwrap();
        let series = library.series().unwrap()[0].id;
        temp.meeting(20, "", None);
        library.join_series(20, Some(series)).unwrap();
        library.join_series(20, None).unwrap();
        assert_eq!((library.account(20).unwrap(), library.notes(20).unwrap().title), (None, String::new()));

        library.join_series(20, Some(series)).unwrap();
        std::fs::write(library.path(20).join("shared-minutes.sending"), "").unwrap();
        library.join_series(20, None).unwrap();
        assert_eq!(library.account(20).unwrap(), Some(account("a")));

        temp.meeting(30, "", None);
        library.join_series(30, Some(series)).unwrap();
        library.settle_company(30, true).unwrap();
        library.join_series(30, None).unwrap();
        assert_eq!(library.account(30).unwrap(), Some(account("a")));
    }

    #[test]
    fn a_meeting_of_another_company_stays_out() {
        let temp = Temp::new("company");
        let library = &temp.0;
        temp.meeting(10, "", Some("a"));
        temp.meeting(20, "", Some("b"));
        assert!(library.create_series(20, "週次", Some(10)).is_err());
        assert!(library.series().unwrap().is_empty());
        library.create_series(10, "週次", None).unwrap();
        let series = library.series().unwrap()[0].id;
        assert!(library.join_series(20, Some(series)).is_err());
        assert_eq!(temp.state(20), (None, None));
    }

    #[test]
    fn a_meeting_that_leaves_takes_nothing_along_and_leaves_no_gap() {
        let temp = Temp::new("leave");
        let library = &temp.0;
        for id in [10, 20, 30] {
            temp.meeting(id, "", None);
        }
        library.create_series(20, "週次", Some(10)).unwrap();
        let series = library.series().unwrap()[0].id;
        library.join_series(30, Some(series)).unwrap();
        temp.write_todo(20, "古い", Some(10));
        library.join_series(20, None).unwrap();
        assert_eq!((temp.state(20), temp.state(30)), ((None, None), (Some(series), Some(10))));
        assert!(temp.todos(20).is_empty());
        library.join_series(30, None).unwrap();
        library.join_series(10, None).unwrap();
        assert!(library.series().unwrap().is_empty());
    }

    #[test]
    fn a_series_outlives_its_recordings_until_its_company_goes() {
        let temp = Temp::new("outlive");
        let library = &temp.0;
        temp.meeting(10, "", Some("a"));
        library.create_series(10, "週次", None).unwrap();
        std::fs::remove_dir_all(library.path(10)).unwrap();
        library.rename_series(library.series().unwrap()[0].id, "毎週").unwrap();
        let [series] = &library.series().unwrap()[..] else { panic!("one series") };
        assert_eq!((series.name.as_str(), &series.account), ("毎週", &Some(account("a"))));
        library.remember_project(series.id, "weekly").unwrap();
        assert_eq!(library.series().unwrap()[0].project.as_deref(), Some("weekly"));
        library.forget_series(&[series.id]).unwrap();
        assert!(library.series().unwrap().is_empty());
    }

    #[test]
    fn meetings_that_followed_each_other_become_a_series_once() {
        let temp = Temp::new("gather");
        let library = &temp.0;
        let follow = |id, title, company, follows| {
            temp.meeting(id, title, company);
            let notes = library.notes(id).unwrap();
            library.save_notes(id, &Notes { follows, ..notes }).unwrap();
        };
        follow(10, "週次 1", None, None);
        follow(20, "週次 2", Some("a"), Some(10));
        follow(30, "", Some("a"), Some(20));
        follow(40, "他社", Some("b"), Some(30));
        follow(50, "単発", Some("a"), None);
        library.gather_series().unwrap();
        let all = library.series().unwrap();
        assert_eq!(
            all,
            [Series { id: 10, name: "週次 2".into(), account: Some(account("a")), project: None }]
        );
        assert_eq!(
            [10, 20, 30, 40, 50].map(|id| temp.state(id).0),
            [Some(10), Some(10), Some(10), None, None]
        );
        assert_eq!((temp.state(30).1, temp.state(40).1), (Some(20), None));
        library.join_series(30, None).unwrap();
        library.gather_series().unwrap();
        assert_eq!(temp.state(30), (None, None));
    }
}
