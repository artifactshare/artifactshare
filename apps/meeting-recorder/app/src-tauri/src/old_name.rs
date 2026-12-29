//! The app was called Meeting Recorder at first. An update on macOS replaces what is in the app's
//! folder and keeps the name of the folder, which is the name that Finder shows. So the first start
//! after such an update renames it.

use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::process::Command;

const OLD: &str = "Meeting Recorder.app";
const NEW: &str = "Artifact Share Meetings.app";

/// Whether the app now starts from the renamed folder, so that this process has to end.
#[cfg(target_os = "macos")]
pub fn reopen_as_new() -> bool {
    let Some((old, new)) = std::env::current_exe().ok().and_then(|program| rename(&program)) else {
        return false;
    };
    let is_open =
        Command::new("/usr/bin/open").arg("-n").arg(&new).status().is_ok_and(|status| status.success());
    if !is_open {
        let _ = std::fs::rename(new, old);
    }
    is_open
}

/// Answers the folder of the app before and after, if it had the old name.
fn rename(program: &Path) -> Option<(PathBuf, PathBuf)> {
    let old = program.ancestors().find(|folder| folder.ends_with(OLD))?;
    let new = old.with_file_name(NEW);
    if new.exists() {
        return None;
    }
    std::fs::rename(old, &new).ok()?;
    Some((old.into(), new))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn installed(name: &str) -> (PathBuf, PathBuf) {
        let folder = std::env::temp_dir().join(format!("old-name-{}", uuid::Uuid::new_v4()));
        let programs = folder.join(name).join("Contents/MacOS");
        std::fs::create_dir_all(&programs).unwrap();
        (folder, programs.join("meeting-recorder-app"))
    }

    #[test]
    fn an_app_with_the_old_name_gets_the_new_one() {
        let (folder, program) = installed(OLD);
        assert_eq!(rename(&program), Some((folder.join(OLD), folder.join(NEW))));
        assert!(folder.join(NEW).join("Contents/MacOS").is_dir());
        assert!(!folder.join(OLD).exists());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn other_apps_keep_their_names() {
        let (folder, program) = installed(OLD);
        std::fs::create_dir(folder.join(NEW)).unwrap();
        assert_eq!(rename(&program), None);
        assert!(folder.join(OLD).exists());
        std::fs::remove_dir_all(folder).unwrap();

        let (folder, program) = installed("My meetings.app");
        assert_eq!(rename(&program), None);
        std::fs::remove_dir_all(folder).unwrap();
    }
}
