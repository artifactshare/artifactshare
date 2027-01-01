//! Downloads the models in the background, going on where an earlier try stopped.

use std::fs::File;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use anyhow::{Context, Result, bail, ensure};
use meeting_recorder::language::LANGUAGE_MODEL;
use meeting_recorder::speakers::SPEAKER_MODEL;
use meeting_recorder::transcript::{ENGLISH_MODEL, FINAL_MODEL};
use reqwest::StatusCode;
use reqwest::header::RANGE;
use serde::Serialize;
use sha2::{Digest, Sha256};

struct Source {
    name: &'static str,
    url: &'static str,
    sha256: &'static str,
    bytes: u64,
}

// The scripts that try an installer read the addresses and checksums from here.
const SOURCES: [Source; 3] = [
    Source {
        name: FINAL_MODEL,
        url: "https://huggingface.co/third-intelligence/Haas-ja-v1.5-GGUF/resolve/eee41edbda83f73f995d07d05a6e4444dbb32255/haas-ja-v1.5-q4_k.gguf",
        sha256: "fe234ae245c963b980c11db1a4f77bac202442d73224baa2846b5e2748f1a820",
        bytes: 360_813_344,
    },
    Source {
        name: SPEAKER_MODEL,
        url: "https://huggingface.co/nvidia/Nemotron-3-Diarization/resolve/52a432672732425e4c19765b9fec9b5810e6f4ba/Nemotron-3-Diarization.q8_0.gguf",
        sha256: "08456d9e22cd9a323c0364d98375f3746d6e68507ebb705cd46438c534c7a3a1",
        bytes: 107_012_128,
    },
    Source {
        name: LANGUAGE_MODEL,
        url: "https://huggingface.co/lmz/candle-whisper/resolve/02d8350e5402f18725eadb6101b4963d181b0b5e/model-tiny-q80.gguf",
        sha256: "edcc907db61aef092f1244dc1e53c55056b472be343e9bbb4dc12ebd4740392f",
        bytes: 41_841_632,
    },
];
/// Downloaded once a meeting holds English.
const ENGLISH: Source = Source {
    name: ENGLISH_MODEL,
    url: "https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3/resolve/541d1f99c6b0c3cd0b11a95167540bb8edefd82b/parakeet-tdt-0.6b-v3.q8_0.gguf",
    sha256: "e3880d0aaaaf2c308ea2c35016b2b895c423eb3fda924c1b463d1c19b7f4d32e",
    bytes: 713_975_456,
};
const RETRY_AFTER: Duration = Duration::from_secs(15);

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ModelState {
    /// Nobody wanted it yet.
    Missing,
    /// `share` is 0 to 1.
    Downloading {
        share: f64,
    },
    /// The download stopped. The next try comes by itself.
    Waiting {
        share: f64,
    },
    Ready,
}

pub struct Models {
    folder: PathBuf,
    state: Mutex<ModelState>,
    english: Mutex<ModelState>,
    english_wanted: AtomicBool,
}

impl Models {
    pub fn new(folder: &Path) -> Self {
        let state = |sources: &[Source], otherwise| {
            let ready = sources.iter().all(|source| folder.join(source.name).exists());
            Mutex::new(if ready { ModelState::Ready } else { otherwise })
        };
        let begun = ModelState::Downloading { share: 0.0 };
        // It was wanted before the app was closed.
        let wanted = partial(&folder.join(ENGLISH.name)).exists();
        Self {
            folder: folder.into(),
            state: state(&SOURCES, begun),
            english: state(&[ENGLISH], if wanted { begun } else { ModelState::Missing }),
            english_wanted: AtomicBool::new(wanted),
        }
    }

    pub fn state(&self) -> ModelState {
        *self.state.lock().unwrap()
    }

    pub fn english(&self) -> ModelState {
        *self.english.lock().unwrap()
    }

    pub fn want_english(&self) {
        let mut state = self.english.lock().unwrap();
        if *state == ModelState::Missing {
            *state = ModelState::Downloading { share: 0.0 };
        }
        self.english_wanted.store(true, Ordering::Relaxed);
    }

    /// Returns once all models are ready. The one for English only comes when it is wanted.
    pub fn download(&self) {
        self.bring(&SOURCES, &self.state);
        let current: Vec<&str> = SOURCES.iter().chain([&ENGLISH]).map(|source| source.name).collect();
        if let Err(error) = delete_others(&self.folder, &current) {
            eprintln!("cannot delete the previous models: {error:#}");
        }
        while self.english() != ModelState::Ready {
            if self.english_wanted.load(Ordering::Relaxed) {
                self.bring(&[ENGLISH], &self.english);
            } else {
                std::thread::sleep(Duration::from_secs(1));
            }
        }
    }

    /// Tries until all `sources` are there, and tells `state` how it goes.
    fn bring(&self, sources: &[Source], state: &Mutex<ModelState>) {
        let mut share = 0.0;
        while *state.lock().unwrap() != ModelState::Ready {
            let progress = |now| {
                share = now;
                *state.lock().unwrap() = ModelState::Downloading { share };
            };
            let next = match self.fetch_missing(sources, progress) {
                Ok(()) => ModelState::Ready,
                Err(error) => {
                    eprintln!("cannot download the models: {error:#}");
                    ModelState::Waiting { share }
                }
            };
            *state.lock().unwrap() = next;
            if next != ModelState::Ready {
                std::thread::sleep(RETRY_AFTER);
            }
        }
    }

    /// `progress` hears the finished share of all `sources` together.
    fn fetch_missing(&self, sources: &[Source], mut progress: impl FnMut(f64)) -> Result<()> {
        let total: u64 = sources.iter().map(|source| source.bytes).sum();
        let mut before = 0;
        for source in sources {
            let path = self.folder.join(source.name);
            if !path.exists() {
                fetch(source.url, source.sha256, &path, |share| {
                    progress((before as f64 + share * source.bytes as f64) / total as f64);
                })?;
            }
            before += source.bytes;
        }
        Ok(())
    }
}

/// Deletes the models of earlier versions of the app, but not the unfinished downloads of this one.
fn delete_others(folder: &Path, current: &[&str]) -> io::Result<()> {
    for file in std::fs::read_dir(folder)? {
        let path = file?.path();
        if !current.iter().any(|name| path.file_stem() == Path::new(name).file_stem()) {
            std::fs::remove_file(path)?;
        }
    }
    Ok(())
}

/// Where the download of `path` grows.
fn partial(path: &Path) -> PathBuf {
    path.with_extension("part")
}

/// Downloads to a file next to `path` and moves it there when it is complete and correct.
fn fetch(url: &str, sha256: &str, path: &Path, mut progress: impl FnMut(f64)) -> Result<()> {
    let partial = partial(path);
    std::fs::create_dir_all(path.parent().context("the model has no folder")?)?;
    let mut file = File::options().create(true).append(true).open(&partial)?;
    let mut done = file.metadata()?.len();

    // Gives up when nothing arrives for 30 seconds, the default.
    let client = reqwest::blocking::Client::new();
    let mut response = client.get(url).header(RANGE, format!("bytes={done}-")).send()?;
    match response.status() {
        StatusCode::PARTIAL_CONTENT => {}
        StatusCode::OK => {
            file.set_len(0)?;
            done = 0;
        }
        // Everything had arrived, but the last try ended before the check.
        StatusCode::RANGE_NOT_SATISFIABLE => {}
        status => bail!("the server answered {status}"),
    }
    if response.status().is_success() {
        let total = done + response.content_length().context("the server did not give the size")?;
        let mut buffer = vec![0; 1 << 20];
        progress(done as f64 / total as f64);
        while done < total {
            let read = response.read(&mut buffer)?;
            ensure!(read > 0, "the connection ended early");
            file.write_all(&buffer[..read])?;
            done += read as u64;
            progress(done as f64 / total as f64);
        }
    }
    file.sync_all()?;
    drop(file);

    let mut hash = Sha256::new();
    io::copy(&mut File::open(&partial)?, &mut HashWriter(&mut hash))?;
    if hex(&hash.finalize()) != sha256 {
        std::fs::remove_file(&partial)?;
        bail!("the downloaded model is damaged");
    }
    Ok(std::fs::rename(&partial, path)?)
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

struct HashWriter<'a>(&'a mut Sha256);

impl Write for HashWriter<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.update(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    use super::*;

    /// Serves `content` to one request after another, but hangs up after `limit` bytes of each.
    fn serve(content: &'static [u8], limit: usize) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/model", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut start = 0;
                for line in BufReader::new(&stream).lines().map_while(Result::ok) {
                    if let Some(range) = line.to_lowercase().strip_prefix("range: bytes=") {
                        start = range.trim_end_matches('-').parse().unwrap();
                    }
                    if line.is_empty() {
                        break;
                    }
                }
                let rest = &content[start..];
                let head = if rest.is_empty() { "416 Range Not Satisfiable" } else { "206 Partial Content" };
                let head =
                    format!("HTTP/1.1 {head}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n", rest.len());
                stream.write_all(head.as_bytes()).unwrap();
                stream.write_all(&rest[..rest.len().min(limit)]).unwrap();
            }
        });
        url
    }

    fn temp(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("meeting-model-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        folder.join("model.gguf")
    }

    const CONTENT: &[u8] = b"hello world";
    const SHA256: &str = "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9";

    #[test]
    fn a_broken_download_goes_on_where_it_stopped() {
        let (url, path) = (serve(CONTENT, 5), temp("resume"));
        let mut shares = Vec::new();
        for _ in 0..2 {
            assert!(fetch(&url, SHA256, &path, |share| shares.push(share)).is_err());
            assert!(!path.exists());
        }
        fetch(&url, SHA256, &path, |share| shares.push(share)).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), CONTENT);
        assert!(shares.is_sorted() && shares.last() == Some(&1.0), "{shares:?}");
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_complete_download_is_only_checked() {
        let (url, path) = (serve(CONTENT, 100), temp("complete"));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path.with_extension("part"), CONTENT).unwrap();
        fetch(&url, SHA256, &path, |_| {}).unwrap();
        assert!(path.exists());
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn english_waits_until_it_is_wanted_and_goes_on_after_a_restart() {
        let path = temp("wanted");
        let folder = path.parent().unwrap();
        let models = Models::new(folder);
        assert_eq!(models.english(), ModelState::Missing);
        models.want_english();
        assert_eq!(models.english(), ModelState::Downloading { share: 0.0 });

        std::fs::create_dir_all(folder).unwrap();
        std::fs::write(partial(&folder.join(ENGLISH.name)), CONTENT).unwrap();
        let restarted = Models::new(folder);
        assert!(restarted.english_wanted.load(Ordering::Relaxed));
        assert_eq!(restarted.english(), ModelState::Downloading { share: 0.0 });

        std::fs::write(folder.join(ENGLISH.name), CONTENT).unwrap();
        assert_eq!(Models::new(folder).english(), ModelState::Ready);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn only_the_current_models_stay() {
        let path = temp("others");
        let folder = path.parent().unwrap();
        std::fs::create_dir_all(folder).unwrap();
        std::fs::write(&path, CONTENT).unwrap();
        std::fs::write(folder.join("old.gguf"), CONTENT).unwrap();
        std::fs::write(folder.join("english.v3.part"), CONTENT).unwrap();
        delete_others(folder, &["model.gguf", "english.v3.gguf"]).unwrap();
        assert!(path.exists() && !folder.join("old.gguf").exists());
        assert!(folder.join("english.v3.part").exists());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_damaged_download_starts_over() {
        let (url, path) = (serve(CONTENT, 100), temp("damaged"));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path.with_extension("part"), b"HELLO").unwrap();
        assert!(fetch(&url, SHA256, &path, |_| {}).is_err());
        fetch(&url, SHA256, &path, |_| {}).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), CONTENT);
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
