//! What an AI on this PC reads of the meetings: short text, or JSON for a program.

use std::fmt::{Display, Formatter, Result as Written};
use std::str::FromStr;

use anyhow::{Result, ensure};
use serde::Serialize;

use crate::folder::{Source, Status};
use crate::library::{Account, Library, Meeting, MeetingId, Minutes, Notes, Todo};
use crate::transcript::Segment;

#[derive(Serialize, Debug)]
pub struct Document {
    pub id: MeetingId,
    /// In the time zone of this PC.
    pub started: String,
    pub seconds: Option<f64>,
    /// Empty until the user gives one.
    pub title: String,
    /// The one that the meeting belongs to on Artifact Share, if that is known.
    pub company: Option<String>,
    /// The address of its page on Artifact Share, if it has one.
    pub page: Option<String>,
    pub memo: String,
    /// Written by an assistant, if the user asked for it.
    pub minutes: Option<Minutes>,
    pub transcript: Vec<Line>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Line {
    /// The time in the recording, such as 12:31 or 1:02:31.
    pub at: Clock,
    /// 自分 is the person at this PC. The others were heard from the PC.
    pub who: String,
    pub text: String,
}

/// What to print of a document. A meeting of two hours is more than an agent takes in at once.
pub enum Part {
    All,
    /// The minutes and the memo.
    Minutes,
    /// The transcript from the first time up to the second.
    Span(Clock, Clock),
}

/// Whole seconds since the start of the recording, written as 12:31 or 1:02:31.
#[derive(Clone, Copy, Debug, PartialEq, PartialOrd)]
pub struct Clock(pub u64);

/// The meetings, one on each line.
pub struct Overview(pub Vec<Entry>);

#[derive(Serialize)]
pub struct Entry {
    id: MeetingId,
    started: String,
    seconds: Option<f64>,
    title: String,
    company: Option<String>,
    status: Status,
}

impl Document {
    pub fn read(library: &Library, id: MeetingId) -> Result<Self> {
        library.ensure_visible()?;
        ensure!(library.path(id).exists(), "there is no meeting {id}");
        let Meeting { title, seconds, .. } = library.meeting(id)?;
        let Notes { memo, speakers, .. } = library.notes(id)?;
        let transcript = lines(&library.segments(id)?, &speakers);
        Ok(Self {
            id,
            started: started(id)?,
            seconds,
            title,
            company: company(library, id)?,
            page: library.page(id)?,
            memo,
            minutes: library.minutes(id)?,
            transcript,
        })
    }

    /// A time after every line.
    pub fn end(&self) -> Clock {
        Clock(self.transcript.last().map_or(0, |line| line.at.0 + 1))
    }

    pub fn text(&self, part: &Part) -> String {
        let mut blocks = vec![format!(
            "# {}\nid: {}\n開始: {}\n長さ: {}\nワークスペース: {}",
            titled(&self.title),
            self.id,
            self.started,
            length(self.seconds),
            named(&self.company)
        )];
        if let Some(page) = &self.page {
            blocks[0] += &format!("\nArtifact Share のページ: {page}");
        }
        if !matches!(part, Part::Span(..)) {
            blocks.push(match &self.minutes {
                Some(minutes) => format!("## 議事録\n{minutes}"),
                None => "## 議事録\nまだ作られていない".into(),
            });
            if !self.memo.trim().is_empty() {
                blocks.push(format!("## メモ\n{}", self.memo.trim()));
            }
        }
        let (heading, lines) = match part {
            Part::Minutes => return blocks.join("\n\n") + "\n",
            Part::All => ("## 文字起こし".into(), self.transcript.iter().collect::<Vec<_>>()),
            Part::Span(from, to) => (
                format!("## 文字起こし {from} から {to} の前まで"),
                self.transcript.iter().filter(|line| (*from..*to).contains(&line.at)).collect(),
            ),
        };
        let mut transcript = vec![heading];
        transcript.extend(lines.iter().map(|Line { at, who, text }| format!("[{at}] {who}: {text}")));
        if lines.is_empty() {
            transcript.push("発言はない".into());
        }
        blocks.push(transcript.join("\n"));
        blocks.join("\n\n") + "\n"
    }
}

impl Overview {
    /// Only the meetings of `of`, if it is given.
    pub fn read(library: &Library, of: Option<&str>) -> Result<Self> {
        library.ensure_visible()?;
        let entry = |Meeting { id, title, seconds, status, .. }| {
            Ok(Entry { id, started: started(id)?, seconds, title, company: company(library, id)?, status })
        };
        let mut entries: Vec<Entry> = library.meetings()?.into_iter().map(entry).collect::<Result<_>>()?;
        entries.retain(|entry| of.is_none() || entry.company.as_deref() == of);
        Ok(Self(entries))
    }
}

impl Display for Overview {
    fn fmt(&self, out: &mut Formatter) -> Written {
        if self.0.is_empty() {
            return writeln!(out, "録音した会議は 0 件");
        }
        writeln!(out, "id\t開始\t長さ\t状態\tワークスペース\t題名")?;
        for Entry { id, started, seconds, title, company, status } in &self.0 {
            let state = match status {
                Status::Transcribed => "読める",
                Status::Recording { .. } => "録音中",
                _ => "文字起こし待ち",
            };
            let (length, company, title) = (length(*seconds), named(company), titled(title));
            writeln!(out, "{id}\t{started}\t{length}\t{state}\t{company}\t{title}")?;
        }
        Ok(())
    }
}

impl Display for Minutes {
    fn fmt(&self, out: &mut Formatter) -> Written {
        let at = |at: &Option<String>| at.as_ref().map_or(String::new(), |at| format!("[{at}] "));
        writeln!(out, "{}\n\n### 決まったこと", self.overview)?;
        for decision in &self.decisions {
            writeln!(out, "- {}{}", at(&decision.at), decision.text)?;
        }
        writeln!(out, "\n### やること")?;
        for todo in &self.todos {
            let carried = if todo.since.is_some() { "、前の会議から" } else { "" };
            let done = if todo.done { "、済み" } else { "" };
            let Todo { what, who, due, .. } = todo;
            writeln!(out, "- {}{what}（担当: {who}、期限: {due}{carried}{done}）", at(&todo.at))?;
        }
        write!(out, "\n### 話したこと")?;
        for topic in &self.topics {
            write!(out, "\n- {}{}", at(&topic.at), topic.title)?;
            for point in &topic.points {
                write!(out, "\n  - {point}")?;
            }
        }
        if !self.questions.is_empty() {
            write!(out, "\n\n### 本人に確認していないこと")?;
        }
        for question in &self.questions {
            write!(out, "\n- {}{}（議事録では「{}」）", at(&question.at), question.ask, question.was)?;
        }
        Ok(())
    }
}

impl Display for Clock {
    fn fmt(&self, out: &mut Formatter) -> Written {
        let (hours, minutes, seconds) = (self.0 / 3600, self.0 / 60 % 60, self.0 % 60);
        if hours > 0 {
            write!(out, "{hours}:{minutes:02}:{seconds:02}")
        } else {
            write!(out, "{minutes:02}:{seconds:02}")
        }
    }
}

impl Serialize for Clock {
    fn serialize<S: serde::Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
        to.collect_str(self)
    }
}

impl FromStr for Clock {
    type Err = String;

    fn from_str(text: &str) -> Result<Self, String> {
        let wrong = || "expected a time in the recording, such as 12:31 or 1:02:31".to_owned();
        let parts: Vec<u64> =
            text.split(':').map(|part| part.parse().map_err(|_| wrong())).collect::<Result<_, _>>()?;
        match parts[..] {
            [minutes, seconds] if seconds < 60 && minutes < 6000 => Ok(Self(minutes * 60 + seconds)),
            [hours, minutes, seconds] if minutes < 60 && seconds < 60 && hours < 100 => {
                Ok(Self(hours * 3600 + minutes * 60 + seconds))
            }
            _ => Err(wrong()),
        }
    }
}

fn titled(title: &str) -> &str {
    if title.trim().is_empty() { "（題名なし）" } else { title.trim() }
}

fn company(library: &Library, id: MeetingId) -> Result<Option<String>> {
    Ok(library.account(id)?.as_ref().map(Account::name).map(Into::into))
}

fn named(company: &Option<String>) -> &str {
    company.as_deref().unwrap_or("（未設定）")
}

fn length(seconds: Option<f64>) -> String {
    seconds.map_or("不明".into(), |seconds| Clock(seconds as u64).to_string())
}

/// Such as 2026-12-25T10:00:00+09:00.
fn started(id: MeetingId) -> Result<String> {
    let time = jiff::Timestamp::from_millisecond(i64::try_from(id)?)?;
    Ok(time.to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%Y-%m-%dT%H:%M:%S%:z").to_string())
}

/// Stands for what the app has not transcribed yet, so that nobody takes the transcript for complete.
const UNREAD: &str = "（英語：まだ文字起こしされていません）";

/// Names the voices as the app does in `format.ts`.
fn lines(segments: &[Segment], names: &[String]) -> Vec<Line> {
    let from_pc = || segments.iter().filter(|segment| segment.source == Source::System);
    let several = from_pc().any(|segment| segment.speaker.is_some_and(|speaker| speaker > 0));
    let who = |segment: &Segment| {
        if segment.source == Source::Mic {
            return "自分".to_owned();
        }
        let Some(speaker) = segment.speaker.or((!several).then_some(0)) else { return "相手".into() };
        match names.get(speaker).map(|name| name.trim()).filter(|name| !name.is_empty()) {
            Some(name) => name.into(),
            None if several => format!("相手 {}", speaker + 1),
            None => "相手".into(),
        }
    };
    let line = |segment: &Segment| Line {
        at: Clock(segment.start as u64),
        who: who(segment),
        text: if segment.unread { UNREAD.into() } else { segment.text.clone() },
    };
    segments.iter().map(line).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{Decision, Question, Topic};

    fn segment(source: Source, start: f64, speaker: Option<usize>) -> Segment {
        Segment { source, start, end: start + 1.0, speaker, text: "はい".into(), unread: false }
    }

    fn document() -> Document {
        let segments = [
            segment(Source::Mic, 0.0, None),
            segment(Source::System, 751.9, Some(0)),
            segment(Source::System, 3751.0, Some(1)),
        ];
        Document {
            id: 1,
            started: "2026-12-25T10:00:00+09:00".into(),
            seconds: Some(3760.0),
            title: "定例".into(),
            company: Some("example.com".into()),
            page: None,
            memo: "議題\n".into(),
            minutes: None,
            transcript: lines(&segments, &[]),
        }
    }

    #[test]
    fn lines_carry_the_names_that_the_user_gave() {
        let who = |segments: &[Segment], names: &[&str]| {
            let names: Vec<String> = names.iter().map(|name| (*name).into()).collect();
            lines(segments, &names).into_iter().map(|line| line.who).collect::<Vec<_>>()
        };
        let several = [
            segment(Source::Mic, 0.0, None),
            segment(Source::System, 1.0, Some(0)),
            segment(Source::System, 2.0, Some(1)),
            segment(Source::System, 3751.9, None),
        ];
        assert_eq!(who(&several, &["", "田中"]), ["自分", "相手 1", "田中", "相手"]);
        assert_eq!(who(&several[3..], &[]), ["相手"]);
        assert_eq!(who(&several[3..], &["佐藤"]), ["佐藤"]);
    }

    #[test]
    fn a_meeting_reads_as_short_text() {
        let head =
            "# 定例\nid: 1\n開始: 2026-12-25T10:00:00+09:00\n長さ: 1:02:40\nワークスペース: example.com\n\n";
        let memo = "## 議事録\nまだ作られていない\n\n## メモ\n議題\n";
        assert_eq!(document().text(&Part::Minutes), format!("{head}{memo}"));
        assert_eq!(
            document().text(&Part::All),
            format!(
                "{head}{memo}\n## 文字起こし\n[00:00] 自分: はい\n[12:31] 相手 1: はい\n[1:02:31] 相手 2: はい\n"
            )
        );
    }

    #[test]
    fn a_meeting_with_a_page_tells_its_address() {
        let page = Some("https://example.com/p/1".into());
        let text = Document { page, ..document() }.text(&Part::Minutes);
        assert!(text.contains("\nArtifact Share のページ: https://example.com/p/1\n\n## 議事録"));
    }

    #[test]
    fn spans_that_follow_each_other_hold_every_line_once() {
        let span = |from, to| document().text(&Part::Span(Clock(from), Clock(to)));
        // The second line starts in the middle of the second that the times share.
        assert!(!span(0, 751).contains("相手 1"));
        assert!(span(751, 3751).contains("[12:31] 相手 1: はい"));
        assert!(!span(751, 3751).contains("相手 2"));
        assert!(!span(751, 3751).contains("議題"));
        assert!(span(10, 20).ends_with("発言はない\n"));
    }

    #[test]
    fn minutes_read_as_lists_with_their_times() {
        let minutes = Minutes {
            overview: "見積もりを送る。".into(),
            decisions: vec![Decision { text: "前回と同じ".into(), at: Some("12:31".into()) }],
            todos: vec![Todo {
                what: "送る".into(),
                who: "自分".into(),
                due: "未定".into(),
                at: None,
                done: false,
                key: String::new(),
                done_in: None,
                since: None,
            }],
            topics: vec![Topic { title: "A 社".into(), points: vec!["年内".into()], at: None }],
            questions: vec![Question {
                ask: "いつ送りますか".into(),
                at: Some("12:40".into()),
                was: "未定".into(),
                todo: None,
                answers: vec!["金曜".into()],
            }],
            edited: false,
        };
        assert_eq!(
            minutes.to_string(),
            "見積もりを送る。\n\n### 決まったこと\n- [12:31] 前回と同じ\n\n### やること\n\
             - 送る（担当: 自分、期限: 未定）\n\n### 話したこと\n- A 社\n  - 年内\n\n\
             ### 本人に確認していないこと\n- [12:40] いつ送りますか（議事録では「未定」）"
        );
    }

    #[test]
    fn times_are_read_as_they_are_written() {
        for text in ["00:00", "12:31", "1:02:31"] {
            assert_eq!(text.parse::<Clock>().unwrap().to_string(), text);
        }
        assert_eq!("90:00".parse(), Ok(Clock(5400)));
        for text in ["", "12", "12:60", "1:2:3:4", "-1:00", "99999999999999999999:00"] {
            assert!(text.parse::<Clock>().is_err(), "{text}");
        }
    }
}
