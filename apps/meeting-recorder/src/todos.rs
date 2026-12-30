//! A to-do goes on from one meeting to the next until it is done. Every meeting keeps a copy, so that its
//! folder holds all there is to know, and a change of one copy changes them all.

use std::collections::{HashMap, HashSet};

use anyhow::Result;

use crate::folder::write_whole;
use crate::library::{Library, MeetingId, Minutes, Todo};

impl Library {
    /// Keeps the minutes. What changed in a to-do since then changes in the other meetings that have it.
    pub fn save_minutes(&self, id: MeetingId, minutes: &Minutes) -> Result<()> {
        let _saving = self.saving.lock().unwrap();
        let before = match self.minutes(id)? {
            Some(minutes) => minutes.todos,
            None => match self.notes(id)?.follows {
                Some(earlier) => self.open_todos(earlier, id)?,
                None => Vec::new(),
            },
        };
        let mut minutes = minutes.clone();
        name(id, &mut minutes.todos);
        for todo in &mut minutes.todos {
            todo.done_in = todo.done.then(|| todo.done_in.unwrap_or(id));
        }
        self.write_minutes(id, &minutes)?;
        let was: HashMap<_, _> = before.iter().map(|todo| (&todo.key, state(todo))).collect();
        let is_changed = |todo: &&Todo| was.get(&todo.key).is_some_and(|was| *was != state(todo));
        let changed: Vec<_> = minutes.todos.iter().filter(is_changed).collect();
        if changed.is_empty() { Ok(()) } else { self.change_copies(id, &changed) }
    }

    /// What the meeting `id` takes over from `earlier`: what was open when it began. Empty if `earlier` is
    /// gone or has no minutes.
    pub fn open_todos(&self, earlier: MeetingId, id: MeetingId) -> Result<Vec<Todo>> {
        let todos = self.minutes(earlier)?.map(|minutes| minutes.todos).unwrap_or_default();
        let was_open = |todo: &Todo| !todo.done || todo.done_in.is_some_and(|done_in| done_in >= id);
        // The time is one in the recording of the earlier meeting. Whether `id` finished it is told anew.
        let carry = |todo: Todo| {
            let done_in = todo.done_in.filter(|done_in| *done_in > id);
            Todo { at: None, since: todo.since.or(Some(earlier)), done: done_in.is_some(), done_in, ..todo }
        };
        Ok(todos.into_iter().filter(was_open).map(carry).collect())
    }

    fn change_copies(&self, id: MeetingId, changed: &[&Todo]) -> Result<()> {
        for other in self.connected(id)? {
            let Some(mut minutes) = self.minutes(other)? else { continue };
            let mut is_new = false;
            for copy in &mut minutes.todos {
                let Some(todo) = changed.iter().find(|todo| todo.key == copy.key) else { continue };
                let Todo { what, who, due, done, done_in, .. } = (*todo).clone();
                let next = Todo { what, who, due, done, done_in, ..copy.clone() };
                is_new |= next != *copy;
                *copy = next;
            }
            if is_new {
                self.write_minutes(other, &minutes)?;
            }
        }
        Ok(())
    }

    /// The other meetings that go on from one to the next together with this one.
    fn connected(&self, id: MeetingId) -> Result<Vec<MeetingId>> {
        let meetings = self.meetings()?;
        let mut earlier = HashMap::new();
        for meeting in &meetings {
            if let Some(follows) = self.notes(meeting.id)?.follows.filter(|follows| *follows < meeting.id) {
                earlier.insert(meeting.id, follows);
            }
        }
        let first = |mut id: MeetingId| {
            while let Some(before) = earlier.get(&id) {
                id = *before;
            }
            id
        };
        let own = first(id);
        Ok(meetings.iter().map(|m| m.id).filter(|other| *other != id && first(*other) == own).collect())
    }

    fn write_minutes(&self, id: MeetingId, minutes: &Minutes) -> Result<()> {
        write_whole(&self.minutes_path(id), &serde_json::to_vec_pretty(minutes)?)
    }
}

/// Gives a key to those without one, such as those of an assistant or of an earlier version. Copies with
/// the same text get the same one.
pub(crate) fn name(id: MeetingId, todos: &mut [Todo]) {
    let mut taken: HashSet<String> = todos.iter().map(|todo| todo.key.clone()).collect();
    for todo in todos.iter_mut().filter(|todo| todo.key.is_empty()) {
        let mut key = format!("{}:{}", todo.since.unwrap_or(id), todo.what.trim());
        while !taken.insert(key.clone()) {
            key.push('+');
        }
        todo.key = key;
    }
}

/// What is the same in every copy.
fn state(todo: &Todo) -> (&str, &str, &str, bool) {
    (&todo.what, &todo.who, &todo.due, todo.done)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::Notes;

    struct Temp(Library);

    impl Temp {
        /// The meetings 10, 20 and 30, each going on from the one before.
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!("meeting-todos-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            let library = Library::new(root);
            for (id, follows) in [(10, None), (20, Some(10)), (30, Some(20))] {
                drop(library.recording(id).start().unwrap());
                library.save_notes(id, &Notes { follows, ..Notes::default() }).unwrap();
            }
            Self(library)
        }

        /// As a version from before the keys wrote it.
        fn write_old(&self, id: MeetingId, todos: &str) {
            let json = format!(r#"{{"overview":"","decisions":[],"topics":[],"todos":[{todos}]}}"#);
            std::fs::write(self.0.minutes_path(id), json).unwrap();
        }

        fn change(&self, id: MeetingId, change: impl FnOnce(&mut Vec<Todo>)) {
            let mut minutes = self.0.minutes(id).unwrap().unwrap();
            change(&mut minutes.todos);
            self.0.save_minutes(id, &minutes).unwrap();
        }

        fn states(&self, id: MeetingId) -> Vec<(String, bool)> {
            let todos = self.0.minutes(id).unwrap().unwrap().todos;
            todos.into_iter().map(|todo| (todo.what, todo.done)).collect()
        }

        fn carried(&self, earlier: MeetingId, id: MeetingId) -> Vec<(String, bool)> {
            let todos = self.0.open_todos(earlier, id).unwrap();
            todos.into_iter().map(|todo| (todo.what, todo.done)).collect()
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0.root);
        }
    }

    const SEND: &str = r#"{"what":"送る","who":"自分","due":"未定","at":"00:10"}"#;
    const SEND_SINCE: &str = r#"{"what":"送る","who":"自分","due":"未定","at":null,"since":10}"#;

    fn is(what: &str, done: bool) -> (String, bool) {
        (what.into(), done)
    }

    #[test]
    fn open_todos_are_carried_from_meeting_to_meeting() {
        let temp = Temp::new("carry");
        assert!(temp.0.open_todos(20, 30).unwrap().is_empty());
        temp.write_old(
            20,
            r#"{"what":"送る","who":"自分","due":"未定","at":"00:10"},
               {"what":"古い","who":"相手","due":"未定","at":null,"since":10},
               {"what":"済んだ","who":"自分","due":"未定","at":null,"done":true}"#,
        );
        let open = temp.0.open_todos(20, 30).unwrap();
        let facts: Vec<_> = open.iter().map(|t| (t.what.as_str(), t.at.as_deref(), t.since)).collect();
        assert_eq!(facts, [("送る", None, Some(20)), ("古い", None, Some(10))]);
    }

    #[test]
    fn a_change_in_one_meeting_changes_the_todo_in_all_of_them() {
        let temp = Temp::new("change");
        temp.write_old(10, SEND);
        temp.write_old(20, SEND_SINCE);
        temp.write_old(30, SEND_SINCE);
        temp.change(20, |todos| todos[0].what = "見積もりを送る".into());
        temp.change(30, |todos| todos[0].done = true);
        for id in [10, 20, 30] {
            assert_eq!(temp.states(id), [is("見積もりを送る", true)]);
        }
        let first = temp.0.minutes(10).unwrap().unwrap().todos.remove(0);
        assert_eq!((first.at.as_deref(), first.since, first.done_in), (Some("00:10"), None, Some(30)));
        temp.change(10, |todos| todos[0].done = false);
        assert_eq!(temp.states(30), [is("見積もりを送る", false)]);
    }

    #[test]
    fn a_change_of_something_else_keeps_the_other_copies() {
        let temp = Temp::new("else");
        temp.write_old(10, SEND);
        temp.write_old(20, &SEND_SINCE.replace("null", r#"null,"done":true"#));
        temp.change(10, |todos| todos.push(Todo { key: "new".into(), ..todos[0].clone() }));
        assert_eq!(temp.states(20), [is("送る", true)]);
    }

    #[test]
    fn a_removed_todo_stays_in_the_other_meetings() {
        let temp = Temp::new("remove");
        temp.write_old(10, SEND);
        temp.write_old(20, SEND_SINCE);
        temp.change(20, Vec::clear);
        assert_eq!(temp.states(10), [is("送る", false)]);
    }

    #[test]
    fn minutes_that_are_written_anew_still_know_what_was_open_when_the_meeting_began() {
        let temp = Temp::new("anew");
        temp.write_old(10, SEND);
        // The assistant found it finished.
        let mut minutes = temp.0.minutes(10).unwrap().unwrap();
        minutes.todos = temp.0.open_todos(10, 20).unwrap();
        minutes.todos[0].done = true;
        temp.0.save_minutes(20, &minutes).unwrap();
        assert_eq!(temp.states(10), [is("送る", true)]);
        assert_eq!(temp.carried(10, 20), [is("送る", false)]);
        assert!(temp.carried(10, 30).is_empty() && temp.carried(20, 30).is_empty());
    }

    #[test]
    fn a_todo_that_a_later_meeting_finished_stays_done_in_one_that_is_written_anew() {
        let temp = Temp::new("later");
        temp.write_old(10, SEND);
        temp.write_old(20, SEND_SINCE);
        temp.write_old(30, SEND_SINCE);
        temp.change(30, |todos| todos[0].done = true);
        assert_eq!(temp.carried(10, 20), [is("送る", true)]);
    }

    #[test]
    fn todos_with_the_same_text_are_told_apart() {
        let temp = Temp::new("same");
        temp.write_old(10, &format!("{SEND},{SEND}"));
        temp.change(10, |todos| todos[1].done = true);
        assert_eq!(temp.states(10), [is("送る", false), is("送る", true)]);
    }
}
