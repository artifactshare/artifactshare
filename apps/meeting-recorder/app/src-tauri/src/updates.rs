//! Fetches newer versions of the app in the background. The user decides when to change to one.

use std::sync::Mutex;
use std::time::Duration;

use anyhow::{Context, Result};
use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};

const CHECK_EVERY: Duration = Duration::from_secs(60 * 60);
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);

#[derive(Default)]
pub struct Updates {
    ready: Mutex<Option<Ready>>,
}

struct Ready {
    update: Update,
    installer: Vec<u8>,
}

impl Updates {
    /// Runs for as long as the app.
    pub fn run(&self, tauri: &AppHandle) {
        loop {
            // Most failures mean that the PC is offline, and the next check comes by itself.
            if let Err(error) = tauri::async_runtime::block_on(self.fetch(tauri)) {
                eprintln!("{error:#}");
            }
            std::thread::sleep(CHECK_EVERY);
        }
    }

    async fn fetch(&self, tauri: &AppHandle) -> Result<()> {
        let updater = tauri.updater_builder().timeout(CHECK_TIMEOUT).build()?;
        let Some(mut update) = updater.check().await? else { return Ok(()) };
        if self.ready.lock().unwrap().as_ref().is_some_and(|ready| ready.update.version == update.version) {
            return Ok(());
        }
        update.timeout = Some(DOWNLOAD_TIMEOUT);
        // This also checks the signature.
        let installer = update.download(|_, _| {}, || {}).await?;
        *self.ready.lock().unwrap() = Some(Ready { update, installer });
        Ok(())
    }

    pub fn is_ready(&self) -> bool {
        self.ready.lock().unwrap().is_some()
    }

    /// Replaces the app. On Windows the app ends in here, and the installer starts the new one.
    pub fn install(&self) -> Result<()> {
        let ready = self.ready.lock().unwrap();
        let Ready { update, installer } = ready.as_ref().context("no update is ready")?;
        Ok(update.install(installer)?)
    }
}
