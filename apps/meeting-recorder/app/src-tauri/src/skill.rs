//! Teaches the AI agents on this PC to read the meetings, by a skill in the folders where they look
//! for them. The skill names the command by its full path, so nothing else has to be set up.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, ensure};
use meeting_recorder::folder::write_whole;
use serde::Serialize;

use crate::assistant::installed;
use crate::tools;

/// Next to `artifactshare`, the skill that the CLI of Artifact Share installs in the same folders.
const NAME: &str = "artifactshare-meetings";
const TEXT: &str = include_str!("skill.md");
/// Only files with this line are the app's to replace or delete.
const MARK: &str = "<!-- Artifact Share Meetings が書いたファイル。";
/// The same from when the app was called Meeting Recorder.
const OLD_NAME: &str = "meeting-recorder";
const OLD_MARK: &str = "<!-- Meeting Recorder が書いたファイル。";

#[derive(Serialize, Debug, PartialEq)]
pub struct Skill {
    /// The agents on this PC that can have the skill, by the names their users know.
    agents: Vec<&'static str>,
    /// All of them can use the skill.
    installed: bool,
    places: Vec<Place>,
    /// The file as it is there, or as it would be written.
    text: String,
}

/// Where the skill is or would be, for Settings.
#[derive(Serialize, Debug, PartialEq)]
struct Place {
    agents: Vec<&'static str>,
    file: PathBuf,
    holds: Holds,
}

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Holds {
    Nothing,
    Ours,
    /// A file of the user with the same name.
    Other,
}

/// A folder of skills, and the agents on this PC that read it.
struct Shelf {
    folder: PathBuf,
    agents: Vec<&'static str>,
}

pub fn state() -> Skill {
    of(shelves().iter().map(Shelf::place).collect())
}

fn of(places: Vec<Place>) -> Skill {
    let open = || places.iter().filter(|place| place.holds != Holds::Other);
    let ours = || places.iter().filter(|place| place.holds == Holds::Ours);
    let written = ours().find_map(|place| std::fs::read_to_string(&place.file).ok());
    // Shown even where the app cannot install it yet, so a command that will move is fine.
    let planned = || text(&tools::recorder().unwrap_or_else(|_| "meeting-recorder".into()));
    Skill {
        agents: open().flat_map(|place| place.agents.clone()).collect(),
        installed: ours().next().is_some() && ours().count() == open().count(),
        text: written.unwrap_or_else(planned),
        places,
    }
}

pub fn install() -> Result<()> {
    let text = text(&command()?);
    let shelves = shelves();
    shelves.iter().filter(|shelf| shelf.place().holds != Holds::Other).try_for_each(|shelf| shelf.put(&text))
}

pub fn remove() -> Result<()> {
    shelves().iter().try_for_each(Shelf::clear)
}

/// Brings the installed skills up to date, because the app was updated or moved.
pub fn refresh() -> Result<()> {
    let text = text(&command()?);
    shelves().iter().try_for_each(|shelf| shelf.refresh(&text))
}

impl Shelf {
    fn file(&self) -> PathBuf {
        self.folder.join(NAME).join("SKILL.md")
    }

    fn place(&self) -> Place {
        let file = self.file();
        let holds = match file.exists() {
            false => Holds::Nothing,
            true if has_mark(&file, MARK) => Holds::Ours,
            true => Holds::Other,
        };
        Place { agents: self.agents.clone(), file, holds }
    }

    fn put(&self, text: &str) -> Result<()> {
        let file = self.file();
        ensure!(self.place().holds != Holds::Other, "{} belongs to someone else", file.display());
        std::fs::create_dir_all(file.parent().context("a skill has a folder")?)?;
        write_whole(&file, text.as_bytes())?;
        // Only now, so that the agents have one of them if the app stops halfway.
        self.delete(OLD_NAME, OLD_MARK)
    }

    fn refresh(&self, text: &str) -> Result<()> {
        let has_old = has_mark(&self.folder.join(OLD_NAME).join("SKILL.md"), OLD_MARK);
        let is_outdated = match self.place().holds {
            Holds::Nothing => has_old,
            Holds::Ours => has_old || std::fs::read_to_string(self.file())? != text,
            Holds::Other => false,
        };
        if is_outdated { self.put(text) } else { Ok(()) }
    }

    fn clear(&self) -> Result<()> {
        self.delete(NAME, MARK)?;
        self.delete(OLD_NAME, OLD_MARK)
    }

    /// Deletes the skill `name` if the app wrote it.
    fn delete(&self, name: &str, mark: &str) -> Result<()> {
        let folder = self.folder.join(name);
        let file = folder.join("SKILL.md");
        if has_mark(&file, mark) {
            std::fs::remove_file(file)?;
            // Stays if the user put something else there.
            let _ = std::fs::remove_dir(folder);
        }
        Ok(())
    }
}

fn has_mark(file: &Path, mark: &str) -> bool {
    std::fs::read_to_string(file).is_ok_and(|text| text.contains(mark))
}

fn shelves() -> Vec<Shelf> {
    let Some(home) = std::env::home_dir() else { return Vec::new() };
    let shelf = |folder: &str, agents: &[(&'static str, bool)]| Shelf {
        folder: home.join(folder).join("skills"),
        agents: agents.iter().filter(|(_, is_here)| *is_here).map(|(name, _)| *name).collect(),
    };
    let has = |program: &str, folder: &str| installed(program).is_some() || home.join(folder).is_dir();
    let all = [
        shelf(".claude", &[("Claude Code", has("claude", ".claude"))]),
        shelf(
            ".agents",
            &[("Codex", has("codex", ".codex")), ("Antigravity", has("agy", ".gemini/antigravity-cli"))],
        ),
    ];
    all.into_iter().filter(|shelf| !shelf.agents.is_empty()).collect()
}

/// The recorder that came with this app.
fn command() -> Result<PathBuf> {
    let command = tools::recorder()?;
    // macOS runs an app that was never moved out of the downloads from a place that changes.
    let is_passing = ["/Volumes/", "/private/var/folders/"].iter().any(|place| command.starts_with(place));
    ensure!(!is_passing, "the app has to be in the applications folder");
    Ok(command)
}

fn text(command: &Path) -> String {
    let command = command.display();
    let lines = if cfg!(windows) {
        format!("- PowerShell: `& \"{command}\"`\n- Git Bash: `\"{command}\"`")
    } else {
        format!("`\"{command}\"`")
    };
    TEXT.replace("{command}", &lines)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_skill_is_put_replaced_and_cleared() {
        let folder = std::env::temp_dir().join(format!("skills-{}", uuid::Uuid::new_v4()));
        let shelf = Shelf { folder: folder.clone(), agents: vec![] };
        assert_eq!(shelf.place().holds, Holds::Nothing);
        shelf.put(&text(Path::new("/old/meeting-recorder"))).unwrap();
        assert_eq!(shelf.place().holds, Holds::Ours);
        shelf.put(&text(Path::new("/new place/meeting-recorder"))).unwrap();
        let written = std::fs::read_to_string(shelf.file()).unwrap();
        assert!(written.starts_with("---\nname: artifactshare-meetings\ndescription: "));
        assert!(written.contains("\"/new place/meeting-recorder\"`"));
        assert!(!written.contains("{command}"));
        shelf.clear().unwrap();
        assert!(!folder.join(NAME).exists());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_place_that_the_user_took_does_not_count() {
        let place = |agent, holds| Place { agents: vec![agent], file: PathBuf::new(), holds };
        let skill = of(vec![place("Claude Code", Holds::Ours), place("Codex", Holds::Other)]);
        assert!(skill.installed);
        assert_eq!(skill.agents, ["Claude Code"]);
        let skill = of(vec![place("Claude Code", Holds::Nothing), place("Codex", Holds::Ours)]);
        assert!(!skill.installed);
        let skill = of(vec![place("Codex", Holds::Other)]);
        assert!(!skill.installed && skill.agents.is_empty());
    }

    #[test]
    fn a_skill_with_the_old_name_gives_way_to_the_new_one() {
        let folder = std::env::temp_dir().join(format!("skills-{}", uuid::Uuid::new_v4()));
        let shelf = Shelf { folder: folder.clone(), agents: vec![] };
        let text = text(Path::new("/x"));
        shelf.refresh(&text).unwrap();
        assert_eq!(shelf.place().holds, Holds::Nothing, "nobody asked for it");

        let old = folder.join("meeting-recorder/SKILL.md");
        std::fs::create_dir_all(old.parent().unwrap()).unwrap();
        std::fs::write(&old, "mine").unwrap();
        shelf.refresh(&text).unwrap();
        assert!(old.exists() && !shelf.file().exists());

        // The second time, the new one is there already, as when the app stopped halfway.
        for _ in 0..2 {
            std::fs::create_dir_all(old.parent().unwrap()).unwrap();
            std::fs::write(&old, "<!-- Meeting Recorder が書いたファイル。アプリが").unwrap();
            shelf.refresh(&text).unwrap();
            assert_eq!(std::fs::read_to_string(shelf.file()).unwrap(), text);
            assert!(!old.parent().unwrap().exists());
        }
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_skill_of_the_user_is_left_alone() {
        let folder = std::env::temp_dir().join(format!("skills-{}", uuid::Uuid::new_v4()));
        let shelf = Shelf { folder: folder.clone(), agents: vec![] };
        std::fs::create_dir_all(folder.join(NAME)).unwrap();
        std::fs::write(shelf.file(), "mine").unwrap();
        assert_eq!(shelf.place().holds, Holds::Other);
        assert!(shelf.put(&text(Path::new("/x"))).is_err());
        shelf.clear().unwrap();
        assert_eq!(std::fs::read_to_string(shelf.file()).unwrap(), "mine");
        std::fs::remove_dir_all(folder).unwrap();
    }
}
