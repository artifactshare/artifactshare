//! Fetches newer versions of the app in the background. The user decides when to change to one.

use std::sync::Mutex;
use std::time::Duration;

use anyhow::{Context, Result};
use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};

const CHECK_EVERY: Duration = Duration::from_secs(60 * 60);
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);

#[derive(Default)]
pub struct Updates {
    /// What the last check came to. Says nothing about `ready`.
    check: Mutex<State>,
    ready: Mutex<Option<Ready>>,
}

#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum State {
    #[default]
    Unchecked,
    Checking,
    Downloading,
    Latest,
    Failed,
    /// A newer version is there, but it would interrupt the work on a meeting.
    Waiting,
    Ready,
}

struct Ready {
    update: Update,
    installer: Vec<u8>,
}

impl Updates {
    /// Runs for as long as the app.
    pub fn run(&self, tauri: &AppHandle) {
        loop {
            if self.begin() {
                self.finish(tauri);
            }
            std::thread::sleep(CHECK_EVERY);
        }
    }

    /// Answers false when a check is already under way. Otherwise `finish` has to follow.
    pub fn begin(&self) -> bool {
        let mut check = self.check.lock().unwrap();
        if matches!(*check, State::Checking | State::Downloading) {
            return false;
        }
        *check = State::Checking;
        true
    }

    pub fn finish(&self, tauri: &AppHandle) {
        let outcome = tauri::async_runtime::block_on(self.fetch(tauri));
        *self.check.lock().unwrap() = match outcome {
            Ok(()) => State::Latest,
            // Mostly the PC is offline, and the next check comes by itself.
            Err(error) => {
                eprintln!("{error:#}");
                State::Failed
            }
        };
    }

    async fn fetch(&self, tauri: &AppHandle) -> Result<()> {
        let updater = tauri.updater_builder().timeout(CHECK_TIMEOUT).build()?;
        let Some(mut update) = updater.check().await? else { return Ok(()) };
        if self.ready.lock().unwrap().as_ref().is_some_and(|ready| ready.update.version == update.version) {
            return Ok(());
        }
        *self.check.lock().unwrap() = State::Downloading;
        update.timeout = Some(DOWNLOAD_TIMEOUT);
        // This also checks the signature.
        let installer = update.download(|_, _| {}, || {}).await?;
        *self.ready.lock().unwrap() = Some(Ready { update, installer });
        Ok(())
    }

    /// `is_idle` tells whether the app could be replaced now.
    pub fn state(&self, is_idle: bool) -> State {
        match self.ready.lock().unwrap().is_some() {
            true if is_idle => State::Ready,
            true => State::Waiting,
            false => *self.check.lock().unwrap(),
        }
    }

    /// Replaces the app. On Windows the app ends in here, and the installer starts the new one.
    pub fn install(&self) -> Result<()> {
        let ready = self.ready.lock().unwrap();
        let Ready { update, installer } = ready.as_ref().context("no update is ready")?;
        Ok(update.install(installer)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_check_runs_at_a_time() {
        let updates = Updates::default();
        assert_eq!(updates.state(true), State::Unchecked);
        assert!(updates.begin());
        assert_eq!(updates.state(true), State::Checking);
        assert!(!updates.begin());
        *updates.check.lock().unwrap() = State::Downloading;
        assert!(!updates.begin());
        *updates.check.lock().unwrap() = State::Failed;
        assert!(updates.begin());
    }
}
