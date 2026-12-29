//! Teaches the AI agents on this PC to read the meetings, by a skill in the folders where they look
//! for them. The skill names the command by its full path, so nothing else has to be set up.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, ensure};
use meeting_recorder::folder::write_whole;
use serde::Serialize;

use crate::assistant::installed;
use crate::tools;

const NAME: &str = "meeting-recorder";
const TEXT: &str = include_str!("skill.md");
/// Only files with this line are the app's to replace or delete.
const MARK: &str = "<!-- Meeting Recorder が書いたファイル。";

#[derive(Serialize, Debug, PartialEq)]
pub struct Skill {
    /// The agents on this PC, by the names their users know.
    agents: Vec<&'static str>,
    /// All of them can use the skill.
    installed: bool,
}

/// A folder of skills, and the agents on this PC that read it.
struct Shelf {
    folder: PathBuf,
    agents: Vec<&'static str>,
}

pub fn state() -> Skill {
    let shelves = shelves();
    Skill {
        installed: !shelves.is_empty() && shelves.iter().all(|shelf| is_ours(&shelf.file())),
        agents: shelves.into_iter().flat_map(|shelf| shelf.agents).collect(),
    }
}

pub fn install() -> Result<()> {
    let text = text(&command()?);
    shelves().iter().try_for_each(|shelf| shelf.put(&text))
}

pub fn remove() -> Result<()> {
    shelves().iter().try_for_each(Shelf::clear)
}

/// Brings the installed skills up to date, because the app was updated or moved.
pub fn refresh() -> Result<()> {
    let text = text(&command()?);
    let outdated = |shelf: &Shelf| {
        is_ours(&shelf.file()) && std::fs::read_to_string(shelf.file()).is_ok_and(|now| now != text)
    };
    shelves().iter().filter(|shelf| outdated(shelf)).try_for_each(|shelf| shelf.put(&text))
}

impl Shelf {
    fn file(&self) -> PathBuf {
        self.folder.join(NAME).join("SKILL.md")
    }

    fn put(&self, text: &str) -> Result<()> {
        let file = self.file();
        ensure!(!file.exists() || is_ours(&file), "{} belongs to someone else", file.display());
        std::fs::create_dir_all(file.parent().context("a skill has a folder")?)?;
        write_whole(&file, text.as_bytes())
    }

    fn clear(&self) -> Result<()> {
        let file = self.file();
        if is_ours(&file) {
            std::fs::remove_file(&file)?;
            // Stays if the user put something else there.
            let _ = std::fs::remove_dir(self.folder.join(NAME));
        }
        Ok(())
    }
}

fn is_ours(file: &Path) -> bool {
    std::fs::read_to_string(file).is_ok_and(|text| text.contains(MARK))
}

fn shelves() -> Vec<Shelf> {
    let Some(home) = std::env::home_dir() else { return Vec::new() };
    let shelf = |folder: &str, agents: &[(&'static str, bool)]| Shelf {
        folder: home.join(folder),
        agents: agents.iter().filter(|(_, is_here)| *is_here).map(|(name, _)| *name).collect(),
    };
    let has = |program: &str, folder: &str| installed(program).is_some() || home.join(folder).is_dir();
    let all = [
        shelf(".claude/skills", &[("Claude Code", has("claude", ".claude"))]),
        shelf(
            ".agents/skills",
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
        shelf.put(&text(Path::new("/old/meeting-recorder"))).unwrap();
        shelf.put(&text(Path::new("/new place/meeting-recorder"))).unwrap();
        let written = std::fs::read_to_string(shelf.file()).unwrap();
        assert!(written.starts_with("---\nname: meeting-recorder\ndescription: "));
        assert!(written.contains("\"/new place/meeting-recorder\"`"));
        assert!(!written.contains("{command}"));
        shelf.clear().unwrap();
        assert!(!folder.join(NAME).exists());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_skill_of_the_user_is_left_alone() {
        let folder = std::env::temp_dir().join(format!("skills-{}", uuid::Uuid::new_v4()));
        let shelf = Shelf { folder: folder.clone(), agents: vec![] };
        std::fs::create_dir_all(folder.join(NAME)).unwrap();
        std::fs::write(shelf.file(), "mine").unwrap();
        assert!(shelf.put(&text(Path::new("/x"))).is_err());
        shelf.clear().unwrap();
        assert_eq!(std::fs::read_to_string(shelf.file()).unwrap(), "mine");
        std::fs::remove_dir_all(folder).unwrap();
    }
}
