//! Which meeting came before another one, such as that of last week. A meeting takes over the open to-dos,
//! the company and, if it has none, the name of the one before. All that go on from one to the next
//! belong to one company.

use std::collections::HashMap;
use std::io::ErrorKind;
use std::path::PathBuf;

use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::Value;

use crate::folder::write_whole;
use crate::library::{Account, Library, Meeting, MeetingId, Notes, account_path};

impl Library {
    /// Lets the meeting go on from `earlier`, or from none.
    pub fn follow(&self, id: MeetingId, earlier: Option<MeetingId>) -> Result<()> {
        let mut notes = self.notes(id)?;
        if notes.follows == earlier {
            return Ok(());
        }
        // What came along with the one before goes with it.
        if std::mem::take(&mut notes.title_of_earlier)
            && let Some(left) = notes.follows
            && self.notes(left)?.title == notes.title
        {
            notes.title.clear();
        }
        let known = self.account(id)?;
        let leaves_company = std::mem::take(&mut notes.company_of_earlier) && !self.has_shared(id)?;
        let mut account = known.clone().filter(|_| !leaves_company);
        if let Some(earlier) = earlier {
            ensure!(earlier < id && self.path(earlier).exists(), "there is no such earlier meeting");
            let company = self.company_among(std::iter::once(earlier).chain(self.connected(earlier)?))?;
            let later = self.company_among(self.connected(id)?.into_iter().filter(|other| *other > id))?;
            ensure!(
                fits(&account, &company) && fits(&later, &company),
                "the meetings belong to two companies"
            );
            if account.is_none() && company.is_some() {
                account = company;
                notes.company_of_earlier = true;
            }
            if notes.title.trim().is_empty() {
                notes.title = self.notes(earlier)?.title;
                notes.title_of_earlier = true;
            }
        }
        notes.follows = earlier;
        let path = account_path(&self.minutes_path(id));
        match &account {
            _ if account == known => {}
            Some(account) => write_whole(&path, &serde_json::to_vec_pretty(account)?)?,
            None => std::fs::remove_file(path)?,
        }
        self.save_notes(id, &notes)?;
        self.carry_todos(id, earlier)
    }

    /// Lets a meeting that repeats in the calendar go on from the last one of it.
    pub fn follow_planned(&self, id: MeetingId) -> Result<()> {
        let Some(planned) = self.notes(id)?.planned else { return Ok(()) };
        for Meeting { id: earlier, .. } in self.meetings()?.into_iter().filter(|meeting| meeting.id < id) {
            if self.notes(earlier)?.planned.is_some_and(|other| other.series == planned.series) {
                return self.follow(id, Some(earlier));
            }
        }
        Ok(())
    }

    /// The user chose the company of the meeting. It leaves the meetings that belong to another one.
    pub fn settle_company(&self, id: MeetingId) -> Result<()> {
        let mut notes = self.notes(id)?;
        if std::mem::take(&mut notes.company_of_earlier) {
            self.save_notes(id, &notes)?;
        }
        let own = self.account(id)?;
        for other in self.connected(id)? {
            if !fits(&own, &self.account(other)?) {
                self.close_gap(id)?;
                return self.follow(id, None);
            }
        }
        Ok(())
    }

    /// What followed the meeting `id` now follows the one before it.
    pub(crate) fn close_gap(&self, id: MeetingId) -> Result<()> {
        let before = self.notes(id)?.follows;
        let project = self.own_project(id)?;
        for meeting in self.meetings()?.iter().filter(|meeting| meeting.follows == Some(id)) {
            self.save_notes(meeting.id, &Notes { follows: before, ..self.notes(meeting.id)? })?;
            if let Some(project) = &project
                && self.own_project(meeting.id)?.is_none()
            {
                self.remember_project(meeting.id, project)?;
            }
        }
        Ok(())
    }

    /// Keeps where the user shared the meeting, to offer it for the next one.
    pub fn remember_project(&self, id: MeetingId, project: &str) -> Result<()> {
        write_whole(&self.project_path(id), &serde_json::to_vec(project)?)
    }

    /// Where the user last shared the meeting, or else the nearest one before it.
    pub fn usual_project(&self, id: MeetingId) -> Result<Option<String>> {
        let mut at = Some(id);
        while let Some(id) = at {
            if let Some(project) = self.own_project(id)? {
                return Ok(Some(project));
            }
            at = self.notes(id)?.follows.filter(|earlier| *earlier < id);
        }
        Ok(None)
    }

    /// The other meetings that go on from one to the next together with this one.
    pub(crate) fn connected(&self, id: MeetingId) -> Result<Vec<MeetingId>> {
        let meetings = self.meetings()?;
        let earlier: HashMap<_, _> = meetings
            .iter()
            .filter_map(|meeting| {
                Some((meeting.id, meeting.follows.filter(|follows| *follows < meeting.id)?))
            })
            .collect();
        let first = |mut id: MeetingId| {
            while let Some(before) = earlier.get(&id) {
                id = *before;
            }
            id
        };
        let own = first(id);
        Ok(meetings.iter().map(|m| m.id).filter(|other| *other != id && first(*other) == own).collect())
    }

    /// Versions before this one kept a list of the meetings that belong together. Links each of them to the
    /// one before it, and puts the list aside.
    pub fn link_series(&self) -> Result<()> {
        #[derive(Deserialize)]
        struct Series {
            id: u64,
            name: String,
            #[serde(default)]
            project: Option<String>,
        }
        let path = self.root.join("series.json");
        let all: Vec<Series> = match std::fs::read(&path) {
            Ok(json) => serde_json::from_slice(&json)?,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error.into()),
        };
        let mut meetings = Vec::new();
        for meeting in self.meetings()?.into_iter().rev() {
            // Not as `Notes`, which would drop what this reads if the app stops halfway.
            let path = self.path(meeting.id).join("notes.json");
            if path.exists() {
                meetings.push((
                    meeting.id,
                    path.clone(),
                    serde_json::from_slice::<Value>(&std::fs::read(path)?)?,
                ));
            }
        }
        for Series { id: series, name, project } in all {
            let mut before = None;
            for (id, path, notes) in meetings.iter_mut().filter(|(.., notes)| notes["series"] == series) {
                let was = notes.clone();
                if notes["follows"].as_u64().is_none_or(|earlier| !self.path(earlier).exists()) {
                    notes["follows"] = before.into();
                }
                if notes["title"].as_str().is_none_or(|title| title.trim().is_empty())
                    // The name that the app gave when there was none.
                    && name != "名前のない定例"
                {
                    notes["title"] = name.as_str().into();
                }
                if *notes != was {
                    write_whole(path, &serde_json::to_vec_pretty(notes)?)?;
                }
                before = Some(*id);
                if let Some(project) = &project
                    && self.own_project(*id)?.is_none()
                {
                    self.remember_project(*id, project)?;
                }
            }
        }
        std::fs::rename(&path, self.root.join("series.old.json")).context("cannot put the list aside")
    }

    /// The company of the first meeting that has one.
    fn company_among(&self, ids: impl IntoIterator<Item = MeetingId>) -> Result<Option<Account>> {
        for id in ids {
            if let Some(account) = self.account(id)? {
                return Ok(Some(account));
            }
        }
        Ok(None)
    }

    /// Whether a text of the meeting was sent to Artifact Share, so that its company is settled.
    fn has_shared(&self, id: MeetingId) -> Result<bool> {
        let mut has = false;
        for entry in std::fs::read_dir(self.path(id))? {
            has |= entry?.file_name().to_string_lossy().starts_with("shared-");
        }
        Ok(has)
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

    fn own_project(&self, id: MeetingId) -> Result<Option<String>> {
        match std::fs::read(self.project_path(id)) {
            Ok(json) => Ok(Some(serde_json::from_slice(&json)?)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    fn project_path(&self, id: MeetingId) -> PathBuf {
        self.path(id).join("project.json")
    }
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
    use crate::library::PlannedMeeting;
    use crate::transcript::Transcript;

    struct Temp(Library);

    impl Temp {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!("meeting-follows-{}-{name}", std::process::id()));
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
            if let Some(company) = company {
                self.give(id, company);
            }
        }

        fn give(&self, id: MeetingId, company: &str) {
            let json = serde_json::to_vec(&account(company)).unwrap();
            std::fs::write(account_path(&self.0.minutes_path(id)), json).unwrap();
        }

        fn write_todo(&self, id: MeetingId, what: &str, since: Option<MeetingId>) {
            let todo =
                serde_json::json!({ "what": what, "who": "自分", "due": "未定", "at": null, "since": since });
            let minutes =
                serde_json::json!({ "overview": "", "decisions": [], "topics": [], "todos": [todo] });
            std::fs::write(self.0.minutes_path(id), minutes.to_string()).unwrap();
        }

        /// As a version with a list of series wrote it.
        fn write_old(&self, id: MeetingId, title: &str, follows: Option<MeetingId>, series: Option<u64>) {
            let notes =
                serde_json::json!({ "title": title, "memo": "議題", "follows": follows, "series": series });
            std::fs::write(self.0.path(id).join("notes.json"), notes.to_string()).unwrap();
        }

        fn title(&self, id: MeetingId) -> String {
            self.0.notes(id).unwrap().title
        }

        fn company(&self, id: MeetingId) -> Option<String> {
            self.0.account(id).unwrap().map(|account| account.id)
        }

        fn follows(&self, id: MeetingId) -> Option<MeetingId> {
            self.0.notes(id).unwrap().follows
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
    fn a_planned_meeting_goes_on_from_the_last_of_its_kind() {
        let temp = Temp::new("planned");
        let plan = |id: MeetingId, title: &str, series: Option<&str>| {
            temp.meeting(id, title, None);
            let planned =
                series.map(|series| PlannedMeeting { id: format!("{series}-{id}"), series: series.into() });
            let notes = Notes { planned, ..temp.0.notes(id).unwrap() };
            temp.0.save_notes(id, &notes).unwrap();
            temp.0.follow_planned(id).unwrap();
        };
        plan(1, "朝会", Some("a"));
        plan(2, "見積もり", Some("b"));
        plan(3, "", Some("a"));
        plan(4, "朝会", None);
        plan(5, "朝会 12月", Some("a"));
        assert_eq!([1, 2, 3, 4, 5].map(|id| temp.follows(id)), [None, None, Some(1), None, Some(3)]);
        assert_eq!((temp.title(3), temp.title(5)), ("朝会".into(), "朝会 12月".into()));
    }

    #[test]
    fn a_meeting_takes_over_the_company_the_name_and_the_open_todos_of_the_one_before() {
        let temp = Temp::new("take");
        let library = &temp.0;
        temp.meeting(10, "週次", Some("a"));
        temp.write_todo(10, "送る", None);
        temp.meeting(20, "", None);
        temp.write_todo(20, "作る", None);
        library.follow(20, Some(10)).unwrap();
        assert_eq!((temp.title(20), temp.company(20)), ("週次".into(), Some("a".into())));
        assert_eq!(temp.todos(20), ["送る", "作る"]);
        temp.meeting(30, "今週", None);
        library.follow(30, Some(20)).unwrap();
        assert_eq!((temp.title(30), temp.follows(30)), ("今週".into(), Some(20)));
        assert!(library.follow(10, Some(20)).is_err());
    }

    #[test]
    fn what_came_along_by_mistake_goes_again() {
        let temp = Temp::new("mistake");
        let library = &temp.0;
        temp.meeting(10, "週次", Some("a"));
        temp.write_todo(10, "送る", None);
        temp.meeting(15, "面談", Some("b"));
        temp.meeting(20, "", None);
        temp.write_todo(20, "作る", None);
        library.follow(20, Some(10)).unwrap();
        library.follow(20, Some(15)).unwrap();
        assert_eq!((temp.title(20), temp.company(20)), ("面談".into(), Some("b".into())));
        library.follow(20, None).unwrap();
        assert_eq!((temp.title(20), temp.company(20)), (String::new(), None));
        assert_eq!(temp.todos(20), ["作る"]);
    }

    #[test]
    fn what_the_user_gave_stays() {
        let temp = Temp::new("given");
        let library = &temp.0;
        temp.meeting(10, "週次", Some("a"));
        temp.meeting(20, "週次", None);
        library.follow(20, Some(10)).unwrap();
        // It went to Artifact Share, so its company is settled.
        std::fs::write(library.path(20).join("shared-minutes.sending"), "").unwrap();
        library.follow(20, None).unwrap();
        assert_eq!((temp.title(20), temp.company(20)), ("週次".into(), Some("a".into())));
    }

    #[test]
    fn two_companies_never_mix() {
        let temp = Temp::new("company");
        let library = &temp.0;
        temp.meeting(10, "", Some("a"));
        temp.meeting(20, "", Some("b"));
        assert!(library.follow(20, Some(10)).is_err());
        assert_eq!(temp.follows(20), None);
        // Neither through a meeting in between that has no company.
        temp.meeting(15, "", None);
        library.follow(20, Some(15)).unwrap();
        assert!(library.follow(15, Some(10)).is_err());
        assert_eq!((temp.follows(15), temp.company(15)), (None, None));
    }

    #[test]
    fn a_meeting_that_moves_to_another_company_leaves_no_gap() {
        let temp = Temp::new("move");
        let library = &temp.0;
        for id in [10, 20, 30] {
            temp.meeting(id, "", Some("a"));
        }
        library.follow(20, Some(10)).unwrap();
        library.follow(30, Some(20)).unwrap();
        temp.write_todo(20, "古い", Some(10));
        library.settle_company(20).unwrap();
        assert_eq!(temp.follows(20), Some(10));
        temp.give(20, "b");
        library.settle_company(20).unwrap();
        assert_eq!((temp.follows(20), temp.follows(30)), (None, Some(10)));
        assert!(temp.todos(20).is_empty());
    }

    #[test]
    fn a_deleted_meeting_leaves_no_gap_and_its_project_is_still_offered() {
        let temp = Temp::new("delete");
        let library = &temp.0;
        for id in [10, 20, 30] {
            temp.meeting(id, "", None);
        }
        library.follow(20, Some(10)).unwrap();
        library.follow(30, Some(20)).unwrap();
        library.remember_project(10, "old").unwrap();
        assert_eq!(library.usual_project(30).unwrap().as_deref(), Some("old"));
        library.remember_project(20, "weekly").unwrap();
        library.delete(20).unwrap();
        assert_eq!(temp.follows(30), Some(10));
        assert_eq!(library.usual_project(30).unwrap().as_deref(), Some("weekly"));
        assert_eq!(library.usual_project(10).unwrap().as_deref(), Some("old"));
    }

    #[test]
    fn the_meetings_of_a_series_are_linked_once() {
        let temp = Temp::new("series");
        let library = &temp.0;
        library.link_series().unwrap();
        for id in [10, 20, 30, 40, 50] {
            temp.meeting(id, "", None);
        }
        temp.write_old(10, "週次 1", None, Some(7));
        // The one before it was deleted.
        temp.write_old(20, "", Some(15), Some(7));
        temp.write_old(30, "他社", None, None);
        temp.write_old(40, "週次 3", Some(20), Some(7));
        temp.write_old(50, "面談", None, Some(8));
        let list = r#"[{"id":7,"name":"週次","account":null,"project":"weekly"},{"id":8,"name":"面談"}]"#;
        std::fs::write(library.root.join("series.json"), list).unwrap();
        library.link_series().unwrap();
        assert_eq!([10, 20, 30, 40, 50].map(|id| temp.follows(id)), [None, Some(10), None, Some(20), None]);
        assert_eq!((temp.title(20), temp.title(40)), ("週次".into(), "週次 3".into()));
        assert_eq!(library.notes(20).unwrap().memo, "議題");
        let projects = [10, 20, 30, 40, 50].map(|id| library.usual_project(id).unwrap());
        assert_eq!(
            projects.each_ref().map(Option::as_deref),
            [Some("weekly"), Some("weekly"), None, Some("weekly"), None]
        );
        assert!(library.root.join("series.old.json").exists());
        library.follow(40, None).unwrap();
        library.link_series().unwrap();
        assert_eq!(temp.follows(40), None);
    }
}
