//! A transcription stops whenever a meeting begins. The next one goes on where it stopped.
#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use meeting_recorder::folder::{RecordingFolder, Source, Status};
use meeting_recorder::transcript::Transcript;

/// Notes every file it reads. Where `stuck` exists, it never gets beyond the third.
const HAAS: &str = r#"#!/bin/sh
here=$(dirname "$0")
n=0
for file; do
  case $file in *.wav) ;; *) continue ;; esac
  n=$((n + 1))
  if [ -e "$here/stuck" ] && [ $n -gt 3 ]; then sleep 60; fi
  sum=$(cksum < "$file" | tr -d ' ')
  echo "$sum" >> "$here/read"
  printf '%s\t文%s\n' "$file" "$sum"
done
"#;

const NEMO: &str = r#"#!/bin/sh
echo run >> "$(dirname "$0")/runs"
while [ $# -gt 0 ]; do
  if [ "$1" = --output ]; then out=$2; fi
  shift
done
echo 'SPEAKER system 1 0.000 20.000 <NA> <NA> speaker_0 <NA> <NA>' > "$out"
echo 'SPEAKER system 1 20.000 60.000 <NA> <NA> speaker_1 <NA> <NA>' >> "$out"
"#;

struct Meeting(PathBuf);

impl Meeting {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("meeting-resume-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let meeting = Self(root);
        for folder in ["haas", "nemo/bin", "models"] {
            fs::create_dir_all(meeting.0.join(folder)).unwrap();
        }
        for (program, script) in [("haas/haas-gguf", HAAS), ("nemo/bin/nemo-speech", NEMO)] {
            let path = meeting.0.join(program);
            fs::write(&path, script).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let folder = meeting.folder();
        drop(folder.start().unwrap());
        let samples = Path::new(env!("CARGO_MANIFEST_DIR")).join("samples");
        fs::copy(samples.join("mic.wav"), folder.audio(Source::Mic)).unwrap();
        fs::copy(samples.join("remote.wav"), folder.audio(Source::System)).unwrap();
        folder.recover().unwrap();
        meeting
    }

    fn folder(&self) -> RecordingFolder {
        RecordingFolder::new(self.0.join("recording"))
    }

    fn start(&self) -> Child {
        Command::new(env!("CARGO_BIN_EXE_meeting-recorder"))
            .arg("transcribe")
            .arg(self.0.join("recording"))
            .arg("--engine")
            .arg(format!("cpu={}", self.0.join("haas").display()))
            .arg("--speakers")
            .arg(format!("cpu={}", self.0.join("nemo").display()))
            .arg("--models")
            .arg(self.0.join("models"))
            .stdout(Stdio::null())
            .spawn()
            .unwrap()
    }

    fn finish(&self) -> Transcript {
        assert!(self.start().wait().unwrap().success());
        self.folder().transcript().unwrap().unwrap()
    }

    /// The programs of the speech runtimes write a line here for each piece of work.
    fn lines(&self, file: &str) -> Vec<String> {
        let text = fs::read_to_string(self.0.join(file)).unwrap_or_default();
        text.lines().map(str::to_owned).collect()
    }
}

impl Drop for Meeting {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn an_interrupted_transcription_goes_on_where_it_stopped() {
    let whole = Meeting::new("whole");
    let expected = whole.finish();
    let all = whole.lines("haas/read");
    assert!(all.len() > 6, "the sample is too short: {}", all.len());

    let meeting = Meeting::new("interrupted");
    fs::write(meeting.0.join("haas/stuck"), "").unwrap();
    // It stops twice, as when one meeting follows another.
    for read in [3, 6] {
        let mut transcriber = meeting.start();
        let since = Instant::now();
        let reached = read as f64 / all.len() as f64 / 2.0;
        while meeting.lines("haas/read").len() < read
            || !matches!(meeting.folder().status().unwrap(), Status::Transcribing { progress } if progress > reached)
        {
            assert!(since.elapsed() < Duration::from_secs(60), "it does not get on");
            std::thread::sleep(Duration::from_millis(20));
        }
        // The third text may still be on its way from the runtime.
        std::thread::sleep(Duration::from_millis(300));
        transcriber.kill().unwrap();
        transcriber.wait().unwrap();
        assert!(matches!(meeting.folder().status().unwrap(), Status::Recorded));
    }
    fs::remove_file(meeting.0.join("haas/stuck")).unwrap();
    let transcript = meeting.finish();

    assert_eq!(meeting.lines("haas/read"), all, "every utterance is read once, and in order");
    assert_eq!(meeting.lines("nemo/bin/runs").len(), 1, "the voices are told apart once");
    assert_eq!(transcript.segments, expected.segments);
    assert!(!meeting.folder().scratch_path().exists());
}
