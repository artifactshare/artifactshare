//! The parts of the recorder that the command line and the app share.

pub mod audio_use;
pub mod capture;
pub mod check;
pub mod document;
mod echo;
pub mod folder;
mod follows;
pub mod job;
pub mod language;
pub mod library;
mod live;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod macos_speech;
pub mod mixed;
mod power;
pub mod speakers;
mod speech;
pub mod todos;
mod track;
pub mod transcript;
