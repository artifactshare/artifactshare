//! The parts of the recorder that the command line and the app share.

pub mod audio_use;
pub mod capture;
pub mod check;
pub mod document;
mod echo;
pub mod folder;
pub mod job;
pub mod library;
mod live;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod macos_speech;
mod power;
pub mod series;
pub mod speakers;
mod speech;
pub mod todos;
mod track;
pub mod transcript;
