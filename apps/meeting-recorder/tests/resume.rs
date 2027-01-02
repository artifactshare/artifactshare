//! A transcription stops whenever a meeting begins. The next one goes on where it stopped.
#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use meeting_recorder::folder::{RecordingFolder, Source, Status};
use meeting_recorder::job;
use meeting_recorder::transcript::{ENGLISH_MODEL, Transcript};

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

/// Tells two voices apart, or reads English as the runtime above reads Japanese.
const NEMO: &str = r#"#!/bin/sh
here=$(dirname "$0")
if [ "$1" = transcribe ]; then
  pieces=$2
  while [ "$1" != --output-dir ]; do shift; done
  mkdir -p "$2"
  n=0
  for file in "$pieces"/*.wav; do
    [ -e "$file" ] || continue
    text=$2/$(basename "$file" .wav).txt
    : > "$text"
    n=$((n + 1))
    if [ -e "$here/stuck" ] && [ $n -gt 3 ]; then sleep 60; fi
    sum=$(cksum < "$file" | tr -d ' ')
    echo "text $sum" > "$text"
    echo "$sum" >> "$here/read"
  done
  exit
fi
echo run >> "$(dirname "$0")/runs"
while [ $# -gt 0 ]; do
  if [ "$1" = --output ]; then out=$2; fi
  shift
done
echo 'SPEAKER system 1 0.000 20.000 <NA> <NA> speaker_0 <NA> <NA>' > "$out"
echo 'SPEAKER system 1 20.000 60.000 <NA> <NA> speaker_1 <NA> <NA>' >> "$out"
"#;

/// Hears something in every two seconds. Where `stuck` exists, it never gets beyond the third.
const MACOS: &str = r#"#!/bin/sh
here=$(dirname "$0")
seconds=$((($(wc -c < "$2") - 44) / 32000))
echo "$seconds" >> "$here/read"
at=0
while [ $at -lt $seconds ]; do
  if [ -e "$here/stuck" ] && [ $at -ge 6 ]; then sleep 60; fi
  echo "{\"start\":$at,\"end\":$((at + 2)),\"text\":\"文\"}"
  at=$((at + 2))
done
"#;

struct Meeting(PathBuf);

impl Meeting {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("meeting-resume-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let meeting = Self(root);
        for folder in ["haas", "nemo/bin", "macos", "models"] {
            fs::create_dir_all(meeting.0.join(folder)).unwrap();
        }
        for (program, script) in
            [("haas/haas-gguf", HAAS), ("nemo/bin/nemo-speech", NEMO), ("macos/macos-speech", MACOS)]
        {
            let path = meeting.0.join(program);
            fs::write(&path, script).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        fs::copy(env!("CARGO_BIN_EXE_meeting-recorder"), meeting.0.join("macos/meeting-recorder")).unwrap();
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

    fn start(&self, engine: &str) -> Child {
        // The program looks for the helper of macOS next to itself.
        let mut command = Command::new(self.0.join("macos/meeting-recorder"));
        command
            .arg("transcribe")
            .arg(self.0.join("recording"))
            .arg("--engine")
            .arg(engine.replace("DIR", self.0.join("haas").to_str().unwrap()))
            .arg("--speakers")
            .arg(format!("cpu={}", self.0.join("nemo").display()))
            .arg("--models")
            .arg(self.0.join("models"))
            .stdout(Stdio::null());
        job::spawn(&mut command).unwrap()
    }

    fn finish(&self, engine: &str) -> Transcript {
        assert!(self.start(engine).wait().unwrap().success());
        self.folder().transcript().unwrap().unwrap()
    }

    /// Kills a transcription as soon as `is_far` says so and it has nothing more to do but to hang.
    fn interrupt(&self, engine: &str, is_far: impl Fn(f64) -> bool) {
        let mut transcriber = self.start(engine);
        let since = Instant::now();
        loop {
            if matches!(self.folder().status().unwrap(), Status::Transcribing { progress } if is_far(progress))
            {
                break;
            }
            assert!(since.elapsed() < Duration::from_secs(60), "it does not get on");
            std::thread::sleep(Duration::from_millis(20));
        }
        // The last text may still be on its way from the runtime.
        std::thread::sleep(Duration::from_millis(300));
        job::kill(&mut transcriber).unwrap();
        assert!(matches!(self.folder().status().unwrap(), Status::Recorded));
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

const HAAS_ENGINE: &str = "cpu=DIR";

#[test]
fn an_interrupted_transcription_goes_on_where_it_stopped() {
    let whole = Meeting::new("whole");
    let expected = whole.finish(HAAS_ENGINE);
    let all = whole.lines("haas/read");
    assert!(all.len() > 6, "the sample is too short: {}", all.len());

    let meeting = Meeting::new("interrupted");
    fs::write(meeting.0.join("haas/stuck"), "").unwrap();
    // It stops twice, as when one meeting follows another.
    for read in [3, 6] {
        meeting.interrupt(HAAS_ENGINE, |_| meeting.lines("haas/read").len() == read);
    }
    fs::remove_file(meeting.0.join("haas/stuck")).unwrap();
    let transcript = meeting.finish(HAAS_ENGINE);

    assert_eq!(meeting.lines("haas/read"), all, "every utterance is read once, and in order");
    assert_eq!(meeting.lines("nemo/bin/runs").len(), 1, "the voices are told apart once");
    assert_eq!(transcript.segments, expected.segments);
    assert!(!meeting.folder().scratch_path().exists());
}

#[test]
fn half_a_line_from_a_killed_run_is_read_again() {
    let whole = Meeting::new("whole-line");
    let expected = whole.finish(HAAS_ENGINE);

    let meeting = Meeting::new("half-line");
    fs::write(meeting.0.join("haas/stuck"), "").unwrap();
    meeting.interrupt(HAAS_ENGINE, |_| meeting.lines("haas/read").len() == 3);
    fs::remove_file(meeting.0.join("haas/stuck")).unwrap();
    let work = meeting.folder().scratch_path().join("cpu.jsonl");
    let text = fs::read(&work).unwrap();
    fs::write(&work, &text[..text.len() - 5]).unwrap();

    assert_eq!(meeting.finish(HAAS_ENGINE).segments, expected.segments);
    assert_eq!(meeting.lines("haas/read").len(), expected.segments.len() + 1);
}

#[test]
fn an_interrupted_transcription_of_english_goes_on_where_it_stopped() {
    let english = |name| {
        let meeting = Meeting::new(name);
        fs::write(meeting.0.join("models").join(ENGLISH_MODEL), "").unwrap();
        fs::write(meeting.0.join("recording/language.json"), "\"english\"").unwrap();
        meeting
    };
    let whole = english("whole-english");
    let expected = whole.finish(HAAS_ENGINE);
    let all = whole.lines("nemo/bin/read");
    assert!(all.len() > 3, "the sample is too short: {}", all.len());

    let meeting = english("interrupted-english");
    fs::write(meeting.0.join("nemo/bin/stuck"), "").unwrap();
    meeting.interrupt(HAAS_ENGINE, |_| meeting.lines("nemo/bin/read").len() == 3);
    fs::remove_file(meeting.0.join("nemo/bin/stuck")).unwrap();
    let transcript = meeting.finish(HAAS_ENGINE);

    assert_eq!(meeting.lines("nemo/bin/read"), all, "every utterance is read once");
    assert_eq!(transcript.segments, expected.segments);
}

#[test]
fn the_recognizer_of_macos_goes_on_after_its_last_phrase() {
    let whole = Meeting::new("whole-macos");
    let expected = whole.finish("macos");

    let meeting = Meeting::new("interrupted-macos");
    fs::write(meeting.0.join("macos/stuck"), "").unwrap();
    let phrases = || meeting.lines("recording/transcribing/macos.jsonl").len();
    meeting.interrupt("macos", |_| phrases() == 3);
    fs::remove_file(meeting.0.join("macos/stuck")).unwrap();
    let transcript = meeting.finish("macos");

    let seconds = meeting.lines("macos/read");
    let seconds: Vec<u32> = seconds.iter().map(|line| line.parse().unwrap()).collect();
    assert!(seconds[1] + 6 <= seconds[0], "it reads only the rest: {seconds:?}");
    assert_eq!(transcript.segments, expected.segments);
}

#[test]
fn nothing_goes_on_once_a_transcription_is_killed() {
    let meeting = Meeting::new("group");
    fs::write(meeting.0.join("haas/stuck"), "").unwrap();
    meeting.interrupt(HAAS_ENGINE, |_| meeting.lines("haas/read").len() == 3);
    std::thread::sleep(Duration::from_millis(200));
    let running = Command::new("ps").args(["-A", "-o", "args"]).output().unwrap().stdout;
    let running = String::from_utf8_lossy(&running);
    assert!(!running.contains(meeting.0.to_str().unwrap()), "{running}");
}
