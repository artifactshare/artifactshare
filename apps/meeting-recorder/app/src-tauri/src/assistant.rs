//! Has Claude Code, Codex, Antigravity, Grok Build, or OpenCode write the minutes, if one of them is ready on this PC.
//!
//! They run as their makers publish them, with the user's own sign-in, which the app never sees. The
//! transcript may contain anything, so they get no tools and an empty folder: all they can do is
//! answer.

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use anyhow::{Context, Result, anyhow, bail, ensure};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::tools::hide_console;
use crate::{antigravity, grok, opencode};
use meeting_recorder::folder::write_whole;
use meeting_recorder::library::{AskedTodo, Decision, MeetingId, Minutes, Question, Todo, TodoPart, Topic};

/// Long enough for a meeting of several hours.
const PATIENCE: Duration = Duration::from_secs(15 * 60);

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Assistant {
    Claude,
    ChatGpt,
    Antigravity,
    Grok,
    OpenCode,
}

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Work {
    Idle,
    Writing {
        assistant: Assistant,
    },
    /// Changes the minutes as the user told it to.
    Revising {
        assistant: Assistant,
    },
    Failed {
        assistant: Assistant,
    },
}

impl Work {
    pub fn is_busy(self) -> bool {
        matches!(self, Self::Writing { .. } | Self::Revising { .. })
    }
}

/// How an assistant answered, as far as its program tells. The app leaves the choice to the program.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Run {
    pub model: Option<String>,
    pub effort: Option<String>,
}

/// How the app asks an assistant.
#[derive(Serialize)]
pub struct Way {
    assistant: Assistant,
    command: String,
    /// What the user set in the program, when that decides where the transcript goes.
    model: Option<String>,
    last: Option<Run>,
}

/// What the user has to do before an assistant can write.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Need {
    Install,
    Update,
    SignIn,
    Model,
}

#[derive(Serialize)]
pub struct Missing {
    assistant: Assistant,
    need: Need,
    /// What does it in a terminal.
    command: Option<String>,
}

#[derive(Serialize)]
pub struct Ways {
    ready: Vec<Way>,
    missing: Vec<Missing>,
}

/// The minutes that are being written, at most one for each meeting.
pub struct Desk {
    works: Mutex<HashMap<MeetingId, (u64, Work)>>,
    /// Holds the last run of each assistant.
    runs: PathBuf,
}

impl Desk {
    pub fn new(runs: PathBuf) -> Self {
        Self { works: Mutex::default(), runs }
    }

    pub fn ways(&self) -> Ways {
        let mut ways = Ways { ready: Vec::new(), missing: Vec::new() };
        for (assistant, call) in calls() {
            match call {
                Ok(call) => ways.ready.push(Way {
                    assistant,
                    command: call.shown(name(assistant)),
                    model: call.model,
                    last: std::fs::read(self.run_path(assistant))
                        .ok()
                        .and_then(|run| serde_json::from_slice(&run).ok()),
                }),
                Err(need) => {
                    ways.missing.push(Missing { assistant, need, command: remedy(assistant, need) });
                }
            }
        }
        ways
    }

    fn run_path(&self, assistant: Assistant) -> PathBuf {
        self.runs.join(format!("{}.json", name(assistant)))
    }

    fn ask(&self, assistant: Assistant, request: &str, given_up: impl Fn() -> bool) -> Result<String> {
        let program = program(assistant).context("the assistant is not installed")?;
        let call =
            call(assistant, &program).map_err(|need| anyhow!("the assistant is not ready: {need:?}"))?;
        let Reply { text, run } = write(assistant, &program, &call, request, given_up)?;
        // The answer is good without it.
        if let Err(error) = self.keep(assistant, &run) {
            eprintln!("cannot keep how the assistant ran: {error:#}");
        }
        Ok(text)
    }

    fn keep(&self, assistant: Assistant, run: &Run) -> Result<()> {
        std::fs::create_dir_all(&self.runs)?;
        write_whole(&self.run_path(assistant), &serde_json::to_vec(run)?)
    }

    pub fn work(&self, id: MeetingId) -> Work {
        self.works.lock().unwrap().get(&id).map_or(Work::Idle, |(_, work)| *work)
    }

    pub fn is_idle(&self) -> bool {
        !self.works.lock().unwrap().values().any(|(_, work)| work.is_busy())
    }

    /// Returns at once. Once the minutes are written, `save` keeps them in place of older ones.
    /// They start with the `carried` to-dos of the meeting before. Nothing is sent unless `is_wanted`,
    /// which is asked only once `stop` can end the work, so that no stop falls in between.
    pub fn start(
        self: &Arc<Self>,
        id: MeetingId,
        assistant: Assistant,
        request: String,
        carried: Vec<Todo>,
        is_wanted: impl FnOnce() -> Result<bool> + Send + 'static,
        save: impl FnOnce(&Minutes) -> Result<()> + Send + 'static,
    ) {
        let turn = self.enter(id, Work::Writing { assistant });
        let desk = self.clone();
        std::thread::spawn(move || {
            let given_up = || !desk.is_current(id, turn);
            let written = is_wanted().and_then(|is_wanted| {
                if !is_wanted {
                    return Ok(None);
                }
                let answer = desk.ask(assistant, &request, given_up)?;
                parse(&answer, carried).map(Some)
            });
            let mut works = desk.works.lock().unwrap();
            if works.get(&id).is_none_or(|(current, _)| *current != turn) {
                return;
            }
            let saved = written.and_then(|minutes| minutes.as_ref().map_or(Ok(()), save));
            let work = match saved {
                Ok(()) => Work::Idle,
                Err(error) => {
                    eprintln!("cannot write the minutes: {error:#}");
                    Work::Failed { assistant }
                }
            };
            works.insert(id, (turn, work));
        });
    }

    /// Answers once the assistant did, or `None` if it was stopped. `save` keeps what it changed.
    pub fn revise(
        &self,
        id: MeetingId,
        assistant: Assistant,
        request: &str,
        save: impl FnOnce(Revision) -> Result<()>,
    ) -> Result<Option<String>> {
        ensure!(!self.work(id).is_busy(), "an assistant is at work on the minutes");
        let turn = self.enter(id, Work::Revising { assistant });
        let revision = self
            .ask(assistant, request, || !self.is_current(id, turn))
            .and_then(|answer| from_json::<Revision>(&answer));
        let mut works = self.works.lock().unwrap();
        if works.get(&id).is_none_or(|(current, _)| *current != turn) {
            return Ok(None);
        }
        works.insert(id, (turn, Work::Idle));
        let revision = revision?;
        let say = revision.say.clone();
        if revision.has_changes() {
            save(revision)?;
        }
        Ok(Some(say))
    }

    /// Ends the work on this meeting.
    pub fn stop(&self, id: MeetingId) {
        self.enter(id, Work::Idle);
    }

    fn enter(&self, id: MeetingId, work: Work) -> u64 {
        let mut works = self.works.lock().unwrap();
        let turn = works.get(&id).map_or(0, |(turn, _)| turn + 1);
        works.insert(id, (turn, work));
        turn
    }

    fn is_current(&self, id: MeetingId, turn: u64) -> bool {
        self.works.lock().unwrap().get(&id).is_some_and(|(current, _)| *current == turn)
    }
}

/// The assistants that can write on this PC.
pub fn ready() -> Vec<Assistant> {
    calls().into_iter().filter(|(_, call)| call.is_ok()).map(|(assistant, _)| assistant).collect()
}

/// Asks all of them at once, and only what they answer without the internet.
fn calls() -> Vec<(Assistant, Result<Call, Need>)> {
    let all =
        [Assistant::Claude, Assistant::ChatGpt, Assistant::Antigravity, Assistant::Grok, Assistant::OpenCode];
    let look = |assistant: Assistant| {
        let program = program(assistant).ok_or(Need::Install)?;
        let status: &[&str] = match assistant {
            Assistant::Claude => &["auth", "status"],
            Assistant::ChatGpt => &["login", "status"],
            // `call` looks at what they need.
            Assistant::Antigravity | Assistant::Grok | Assistant::OpenCode => &[],
        };
        if !status.is_empty() && brief_answer(&program, status).is_none() {
            // A terminal does not find the program inside the desktop app.
            return Err(if installed(name(assistant)).is_some() { Need::SignIn } else { Need::Install });
        }
        call(assistant, &program)
    };
    std::thread::scope(|scope| {
        let asked = all.map(|assistant| (assistant, scope.spawn(move || look(assistant))));
        asked.into_iter().map(|(assistant, asked)| (assistant, asked.join().unwrap())).collect()
    })
}

fn remedy(assistant: Assistant, need: Need) -> Option<String> {
    let arguments = match (need, assistant) {
        (Need::Install | Need::Model, _) => return None,
        (Need::SignIn, Assistant::Claude) => "auth login",
        (Need::SignIn, _) => "login",
        (Need::Update, Assistant::OpenCode) => "upgrade",
        (Need::Update, _) => "update",
    };
    Some(format!("{} {arguments}", name(assistant)))
}

/// The page of its maker that tells how to get it ready.
pub fn guide(assistant: Assistant) -> &'static str {
    match assistant {
        Assistant::Claude => "https://code.claude.com/docs/",
        Assistant::ChatGpt => "https://developers.openai.com/codex/cli",
        Assistant::Antigravity => "https://antigravity.google/docs/cli/overview",
        Assistant::Grok => "https://docs.grok.com/build/overview",
        Assistant::OpenCode => "https://opencode.ai/docs/config",
    }
}

/// What a program says at once, or `None` if it fails.
fn brief_answer(program: &Path, arguments: &[impl AsRef<OsStr>]) -> Option<String> {
    let mut command = command(program);
    command.args(arguments).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut asked = command.spawn().ok()?;
    let answer = read_all(asked.stdout.take()?);
    let until = Instant::now() + Duration::from_secs(10);
    while Instant::now() < until {
        match asked.try_wait() {
            Ok(Some(status)) => return answer.join().ok()?.ok().filter(|_| status.success()),
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => break,
        }
    }
    let _ = asked.kill();
    let _ = asked.wait();
    None
}

/// How a program is started so that it can only answer.
#[derive(Default)]
pub struct Call {
    pub arguments: Vec<String>,
    pub variables: Vec<(&'static str, String)>,
    /// Goes into the folder the program runs in.
    pub file: Option<(&'static str, &'static str)>,
    /// The file in that folder that gets the request, if the program does not read the standard input.
    pub request: Option<&'static str>,
    pub model: Option<String>,
}

impl Call {
    fn shown(&self, name: &str) -> String {
        let variables = self.variables.iter().map(|(name, value)| format!("{name}='{value}'"));
        let arguments =
            self.arguments.iter().map(|argument| if argument.is_empty() { "\"\"" } else { argument });
        variables.chain([name.into()]).chain(arguments.map(String::from)).collect::<Vec<_>>().join(" ")
    }
}

fn call(assistant: Assistant, program: &Path) -> Result<Call, Need> {
    let arguments: &[&str] = match assistant {
        Assistant::Claude => &[
            "-p",
            "--tools",
            "",
            "--strict-mcp-config",
            "--setting-sources",
            "",
            "--no-session-persistence",
            "--output-format",
            "stream-json",
            "--verbose",
        ],
        Assistant::ChatGpt => &[
            "exec",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--ephemeral",
            "--ignore-user-config",
            "--disable",
            "shell_tool",
            "--disable",
            "apps",
            "--disable",
            "plugins",
            "--color",
            "never",
            "-",
        ],
        Assistant::Antigravity => {
            let version = brief_answer(program, &["--version"]).ok_or(Need::Install)?;
            return antigravity::call(&version).ok_or(Need::Update);
        }
        Assistant::Grok => {
            let version = brief_answer(program, &["--version"]).ok_or(Need::Install)?;
            if !grok::is_known(&version) {
                return Err(Need::Update);
            }
            return Ok(grok::call(&grok::sign_in().ok_or(Need::SignIn)?));
        }
        Assistant::OpenCode => {
            let model = opencode::model().ok_or(Need::Model)?;
            let version = brief_answer(program, &["--version"]).ok_or(Need::Install)?;
            return opencode::call(model, &version).ok_or(Need::Update);
        }
    };
    Ok(Call { arguments: arguments.iter().map(|&argument| argument.into()).collect(), ..Call::default() })
}

/// Whether `version`, as in "1.6.7", is not older.
pub fn is_at_least(version: &str, oldest: [u32; 3]) -> bool {
    let numbers: Option<Vec<u32>> = version.trim().split('.').map(|number| number.parse().ok()).collect();
    numbers.is_some_and(|numbers| numbers.as_slice() >= oldest.as_slice())
}

#[derive(Debug)]
struct Reply {
    text: String,
    run: Run,
}

fn reply(assistant: Assistant, call: &Call, answer: String, log: &str) -> Result<Reply> {
    match assistant {
        Assistant::Claude => claude_reply(&answer),
        Assistant::ChatGpt => Ok(Reply { text: answer, run: codex_run(log) }),
        Assistant::Antigravity => Ok(Reply { text: antigravity::text(&answer)?, run: antigravity::run(log) }),
        // Grok tells what happens in the same form as Claude Code.
        Assistant::Grok => {
            grok::ensure_no_tools(&answer)?;
            claude_reply(&answer)
        }
        Assistant::OpenCode => {
            let run = Run { model: call.model.clone(), effort: None };
            Ok(Reply { text: opencode::text(&answer)?, run })
        }
    }
}

/// Claude Code tells what happens in lines of JSON. The last answer names the model, and the result
/// has the text.
fn claude_reply(events: &str) -> Result<Reply> {
    #[derive(Deserialize)]
    #[serde(tag = "type", rename_all = "lowercase")]
    enum Event {
        Assistant {
            message: Message,
        },
        Result {
            #[serde(default)]
            is_error: bool,
            result: Option<String>,
        },
        #[serde(other)]
        Other,
    }
    #[derive(Deserialize)]
    struct Message {
        model: Option<String>,
    }
    let (mut run, mut text) = (Run::default(), None);
    for event in events.lines().filter_map(|line| serde_json::from_str(line).ok()) {
        match event {
            Event::Assistant { message } => run.model = message.model.or(run.model),
            Event::Result { is_error, result } => {
                let result = result.unwrap_or_default();
                ensure!(!is_error, "the assistant failed: {result}");
                text = Some(result);
            }
            Event::Other => {}
        }
    }
    Ok(Reply { text: text.context("the assistant ended without a result")?, run })
}

/// Codex writes its settings at the top of its log, between two lines of dashes.
fn codex_run(log: &str) -> Run {
    let settings = || log.lines().skip_while(|line| !is_rule(line)).skip(1).take_while(|line| !is_rule(line));
    let value = |name: &str| {
        settings()
            .find_map(|line| line.strip_prefix(name)?.strip_prefix(": "))
            .map(|value| value.trim().into())
    };
    // It writes "none" when nothing was set, and the model then takes its own default.
    Run {
        model: value("model"),
        effort: value("reasoning effort").filter(|effort: &String| effort != "none"),
    }
}

fn is_rule(line: &str) -> bool {
    line.len() >= 3 && line.bytes().all(|byte| byte == b'-')
}

fn write(
    assistant: Assistant,
    program: &Path,
    call: &Call,
    request: &str,
    given_up: impl Fn() -> bool,
) -> Result<Reply> {
    let folder = Scratch::new()?;
    if let Some((path, text)) = call.file {
        let path = folder.0.join(path);
        std::fs::create_dir_all(path.parent().unwrap())?;
        std::fs::write(path, text)?;
    }
    if let Some(path) = call.request {
        std::fs::write(folder.0.join(path), request)?;
    }
    let mut command = command(program);
    command.args(&call.arguments).envs(call.variables.clone());
    command.current_dir(&folder.0);
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    ensure!(!given_up(), "the assistant was stopped");
    let mut child = command.spawn().with_context(|| format!("cannot start {}", program.display()))?;

    // Each pipe has its own thread, since a full one would stop the assistant.
    let mut input = child.stdin.take().unwrap();
    let request = match assistant {
        Assistant::Antigravity => antigravity::messages(request),
        _ if call.request.is_some() => String::new(),
        _ => request.to_owned(),
    };
    std::thread::spawn(move || input.write_all(request.as_bytes()));
    let answer = read_all(child.stdout.take().unwrap());
    let complaint = read_all(child.stderr.take().unwrap());

    let until = Instant::now() + PATIENCE;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if given_up() || Instant::now() > until {
            child.kill()?;
            child.wait()?;
            bail!("the assistant was stopped");
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let (answer, complaint) = (answer.join().unwrap()?, complaint.join().unwrap()?);
    if let Err(error) = forget(assistant, program, call, &answer) {
        eprintln!("cannot delete what the assistant kept: {error:#}");
    }
    if !status.success() {
        bail!("the assistant failed with {status}: {} {}", complaint.trim(), answer.trim());
    }
    let log = match assistant {
        Assistant::Antigravity => {
            std::fs::read_to_string(folder.0.join(antigravity::LOG)).unwrap_or_default()
        }
        _ => complaint,
    };
    reply(assistant, call, answer, &log)
}

/// Deletes the transcript from the history of a program that cannot do without one.
fn forget(assistant: Assistant, program: &Path, call: &Call, answer: &str) -> Result<()> {
    let (command, folder) = match assistant {
        Assistant::Claude | Assistant::ChatGpt | Assistant::Grok => return Ok(()),
        Assistant::Antigravity => {
            antigravity::traces(answer).map(|(command, folder)| (command, Some(folder))).unzip()
        }
        Assistant::OpenCode => (opencode::forgetting(call, answer), None),
    };
    if let Some(command) = command {
        brief_answer(program, &command).context("the program did not delete it")?;
    }
    if let Some(folder) = folder.flatten().filter(|folder| folder.exists()) {
        std::fs::remove_dir_all(folder)?;
    }
    Ok(())
}

/// What the assistant answers to the words of the user. A part that is left out stays as it is.
#[derive(Deserialize)]
pub struct Revision {
    say: String,
    overview: Option<String>,
    decisions: Option<Vec<Decision>>,
    todos: Option<Vec<RevisedTodo>>,
    topics: Option<Vec<Topic>>,
}

#[derive(Deserialize)]
struct RevisedTodo {
    /// Its place in the list of the request, from 1. A new one has none.
    number: Option<usize>,
    what: String,
    who: String,
    due: String,
    at: Option<String>,
    done: Option<bool>,
}

impl Revision {
    fn has_changes(&self) -> bool {
        self.overview.is_some() || self.decisions.is_some() || self.todos.is_some() || self.topics.is_some()
    }

    pub fn change(self, minutes: Minutes) -> Minutes {
        let mut known: Vec<_> = minutes.todos.iter().cloned().map(Some).collect();
        let todo = |RevisedTodo { number, what, who, due, at, done }: RevisedTodo| {
            let same = number.and_then(|number| known.get_mut(number.checked_sub(1)?)?.take());
            let is_done = done.unwrap_or(same.as_ref().is_some_and(|todo| todo.done));
            match same {
                Some(todo) => Todo { what, who, due, done: is_done, ..todo },
                None => {
                    let key = uuid::Uuid::new_v4().to_string();
                    Todo { what, who, due, at, key, done: is_done, done_in: None, since: None }
                }
            }
        };
        let todos = self.todos.map(|todos| todos.into_iter().map(todo).collect());
        Minutes {
            overview: self.overview.unwrap_or(minutes.overview),
            decisions: self.decisions.unwrap_or(minutes.decisions),
            todos: todos.unwrap_or(minutes.todos),
            topics: self.topics.unwrap_or(minutes.topics),
            edited: true,
            ..minutes
        }
    }
}

/// Assistants like to put a sentence or a code fence around the JSON.
fn from_json<T: DeserializeOwned>(answer: &str) -> Result<T> {
    let json = answer.find('{').zip(answer.rfind('}')).and_then(|(start, end)| answer.get(start..=end));
    let json = json.with_context(|| format!("there is no JSON in the answer: {answer}"))?;
    serde_json::from_str(json).with_context(|| format!("the answer is not in the right form: {json}"))
}

/// The assistant only tells which of the `carried` to-dos are finished, by their numbers from 1, so it
/// cannot lose or change one.
fn parse(answer: &str, carried: Vec<Todo>) -> Result<Minutes> {
    #[derive(Deserialize)]
    struct Answer {
        #[serde(flatten)]
        minutes: Minutes,
        #[serde(default)]
        finished: Vec<usize>,
        #[serde(default)]
        questions: Vec<serde_json::Value>,
    }
    let Answer { mut minutes, finished, questions } = from_json(answer)?;
    minutes.questions =
        questions.into_iter().filter_map(|question| asked(question, &mut minutes.todos)).collect();
    let checked = (1..)
        .zip(carried)
        .map(|(number, todo)| Todo { done: todo.done || finished.contains(&number), ..todo });
    minutes.todos = checked.chain(minutes.todos).collect();
    Ok(minutes)
}

/// A question in the wrong form is left out, since the minutes are good without it.
fn asked(question: serde_json::Value, todos: &mut [Todo]) -> Option<Question> {
    #[derive(Deserialize)]
    struct Asked {
        ask: String,
        at: Option<String>,
        text: Option<String>,
        todo: Option<usize>,
        part: Option<TodoPart>,
        answers: Vec<String>,
    }
    let Asked { ask, at, text, todo, part, mut answers } = serde_json::from_value(question).ok()?;
    let (was, todo) = match (todo, part) {
        (Some(number), Some(part)) => {
            let todo = todos.get_mut(number.checked_sub(1)?)?;
            if todo.key.is_empty() {
                todo.key = uuid::Uuid::new_v4().to_string();
            }
            let was = match part {
                TodoPart::Who => &todo.who,
                TodoPart::Due => &todo.due,
            };
            (was.clone(), Some(AskedTodo { key: todo.key.clone(), part }))
        }
        _ => (text?, None),
    };
    answers.retain(|answer| !answer.trim().is_empty());
    let is_clear = !ask.trim().is_empty() && !was.trim().is_empty() && !answers.is_empty();
    is_clear.then_some(Question { ask, at, was, todo, answers })
}

fn read_all(mut pipe: impl Read + Send + 'static) -> std::thread::JoinHandle<std::io::Result<String>> {
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        pipe.read_to_end(&mut bytes)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    })
}

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Result<Self> {
        let path = std::env::temp_dir().join(format!("meeting-minutes-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path)?;
        Ok(Self(path))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn command(program: &Path) -> Command {
    let mut command = Command::new(program);
    // An assistant installed with npm looks for Node.js in the PATH.
    command.env("PATH", std::env::join_paths(folders()).unwrap_or_default());
    hide_console(&mut command);
    command
}

/// What its command line program is called.
fn name(assistant: Assistant) -> &'static str {
    match assistant {
        Assistant::Claude => "claude",
        Assistant::ChatGpt => "codex",
        Assistant::Antigravity => "agy",
        Assistant::Grok => "grok",
        Assistant::OpenCode => "opencode",
    }
}

fn program(assistant: Assistant) -> Option<PathBuf> {
    installed(name(assistant)).or_else(|| inside_desktop_app(assistant))
}

/// The command line program of this name.
pub fn installed(name: &str) -> Option<PathBuf> {
    let names: Vec<String> =
        if cfg!(windows) { vec![format!("{name}.exe"), format!("{name}.cmd")] } else { vec![name.into()] };
    folders()
        .into_iter()
        .flat_map(|folder| names.iter().map(move |name| folder.join(name)).collect::<Vec<_>>())
        .find(|path| path.is_file())
}

/// Where command line programs are. An app that was not started from a terminal gets a short PATH on
/// macOS.
fn folders() -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> =
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
    if let Some(home) = std::env::home_dir() {
        folders.extend(
            [
                ".local/bin",
                ".claude/local",
                ".grok/bin",
                ".opencode/bin",
                ".npm-global/bin",
                ".local/share/mise/shims",
            ]
            .map(|folder| home.join(folder)),
        );
    }
    if cfg!(target_os = "macos") {
        folders.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    }
    if let Some(roaming) = variable("APPDATA") {
        folders.push(roaming.join("npm"));
    }
    if let Some(local) = variable("LOCALAPPDATA") {
        folders.push(local.join("agy").join("bin"));
    }
    folders
}

/// The desktop apps of both makers bring the program along. Its place changes with their versions,
/// so this looks through the folders that are known to have held it.
fn inside_desktop_app(assistant: Assistant) -> Option<PathBuf> {
    let mut roots = Vec::new();
    match assistant {
        Assistant::Claude => {
            if let Some(home) = std::env::home_dir().filter(|_| cfg!(target_os = "macos")) {
                roots.push(home.join("Library/Application Support/Claude/claude-code"));
            }
            roots.extend(variable("APPDATA").map(|folder| folder.join("Claude").join("claude-code")));
            roots.extend(variable("LOCALAPPDATA").map(|folder| folder.join("Claude-Data")));
        }
        Assistant::ChatGpt => {
            if cfg!(target_os = "macos") {
                let home = std::env::home_dir().map(|home| home.join("Applications"));
                for folder in [Some(PathBuf::from("/Applications")), home].into_iter().flatten() {
                    for app in ["ChatGPT.app", "Codex.app"] {
                        let resources = folder.join(app).join("Contents/Resources");
                        roots.extend([resources.join("codex-cli/bin/codex"), resources.join("codex")]);
                    }
                }
            }
            roots.extend(variable("LOCALAPPDATA").map(|folder| folder.join("OpenAI/Codex/bin")));
        }
        Assistant::Antigravity | Assistant::Grok | Assistant::OpenCode => return None,
    }
    let name = format!("{}{}", name(assistant), std::env::consts::EXE_SUFFIX);
    roots.iter().find_map(|root| newest(root, &name))
}

fn variable(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|_| cfg!(windows)).filter(|value| !value.is_empty()).map(PathBuf::from)
}

/// The newest file called `name` at `root` or not far below it.
fn newest(root: &Path, name: &str) -> Option<PathBuf> {
    fn collect(path: &Path, name: &OsString, depth: u32, found: &mut Vec<(SystemTime, PathBuf)>) {
        let Ok(metadata) = std::fs::metadata(path) else { return };
        if metadata.is_file() && path.file_name() == Some(name) {
            found.push((metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH), path.into()));
        } else if metadata.is_dir() && depth > 0 {
            for entry in std::fs::read_dir(path).into_iter().flatten().flatten() {
                collect(&entry.path(), name, depth - 1, found);
            }
        }
    }
    let mut found = Vec::new();
    collect(root, &name.into(), 6, &mut found);
    found.into_iter().max().map(|(_, path)| path)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ANSWER: &str = r#"{"overview":"見積もりを送る","decisions":[{"text":"前回と同じ条件","at":"00:13"}],"todos":[{"what":"送る","who":"自分","due":"明日の昼","at":null}],"topics":[{"title":"A 社","points":["年内に返事"]}]}"#;

    #[test]
    fn minutes_are_found_in_a_chatty_answer() {
        let minutes = parse(&format!("できました。\n```json\n{ANSWER}\n```\n"), vec![]).unwrap();
        assert_eq!(minutes.decisions[0].at.as_deref(), Some("00:13"));
        assert_eq!(minutes.todos[0].at, None);
        assert_eq!(minutes.topics[0].points, ["年内に返事"]);
    }

    #[test]
    fn an_answer_without_minutes_is_an_error() {
        assert!(parse("ログインしてください", vec![]).is_err());
        assert!(parse("} {", vec![]).is_err());
        assert!(parse(r#"{"overview":"半分だけ"}"#, vec![]).is_err());
    }

    #[test]
    fn carried_todos_come_first_and_only_their_state_changes() {
        let todo = |what: &str| Todo {
            what: what.into(),
            who: "自分".into(),
            due: "未定".into(),
            at: None,
            key: what.into(),
            done: false,
            done_in: None,
            since: Some(5),
        };
        let answer = ANSWER.replacen('{', r#"{"finished":[2,9],"#, 1);
        let todos = parse(&answer, vec![todo("前の 1"), todo("前の 2")]).unwrap().todos;
        let facts: Vec<_> = todos.iter().map(|t| (t.what.as_str(), t.done, t.since)).collect();
        assert_eq!(facts, [("前の 1", false, Some(5)), ("前の 2", true, Some(5)), ("送る", false, None)]);
    }

    #[test]
    fn minutes_that_are_no_longer_wanted_are_not_asked_for() {
        let desk = Arc::new(Desk::new(std::env::temp_dir()));
        let (done, is_done) = std::sync::mpsc::channel::<()>();
        let (enterer, assistant) = (desk.clone(), Assistant::Claude);
        let is_wanted = move || {
            // A stop that comes now ends this work.
            assert_eq!(enterer.work(1), Work::Writing { assistant });
            drop(done);
            Ok(false)
        };
        desk.start(1, assistant, String::new(), vec![], is_wanted, |_| panic!("nothing was asked"));
        assert!(is_done.recv().is_err());
        while desk.work(1).is_busy() {
            std::thread::yield_now();
        }
        assert_eq!(desk.work(1), Work::Idle);
    }

    #[test]
    fn a_stop_before_the_assistant_starts_sends_nothing() {
        let error = write(Assistant::Claude, Path::new("no-such-program"), &Call::default(), "", || true);
        assert_eq!(error.unwrap_err().to_string(), "the assistant was stopped");
    }

    #[test]
    fn questions_point_at_what_they_ask_about() {
        let questions = r#"{"questions":[
            {"ask":"いつですか","at":"00:20","todo":1,"part":"due","answers":["明日の昼","金曜"]},
            {"ask":"条件は同じですか","at":null,"text":"同じ条件","answers":["同じ条件",""]},
            {"ask":"どれですか","todo":7,"part":"who","answers":["自分"]},
            {"ask":"答えがない","text":"年内","answers":[]},
            "これは質問ではない"
        ],"#;
        let minutes = parse(&ANSWER.replacen('{', questions, 1), vec![]).unwrap();
        let [due, words] = minutes.questions.as_slice() else { panic!("{:?}", minutes.questions) };
        assert_eq!(due.was, "明日の昼");
        assert_eq!(due.todo, Some(AskedTodo { key: minutes.todos[0].key.clone(), part: TodoPart::Due }));
        assert!(!minutes.todos[0].key.is_empty());
        assert_eq!((words.was.as_str(), &words.todo), ("同じ条件", &None));
        assert_eq!(words.answers, ["同じ条件"]);
    }

    #[test]
    fn a_revision_changes_only_what_it_names() {
        let mut before = parse(ANSWER, vec![]).unwrap();
        before.todos[0].key = "送る".into();
        before.todos[0].since = Some(5);
        let answer = r#"直しました。{"say":"担当を変えました","todos":[
            {"number":1,"what":"送る","who":"佐藤","due":"金曜","at":null},
            {"number":1,"what":"同じ番号","who":"自分","due":"未定","at":null},
            {"what":"電話する","who":"自分","due":"未定","at":"00:20","done":true}
        ]}"#;
        let after = from_json::<Revision>(answer).unwrap().change(before.clone());
        assert_eq!((&after.overview, &after.topics), (&before.overview, &before.topics));
        assert!(after.edited);
        let facts: Vec<_> =
            after.todos.iter().map(|t| (t.who.as_str(), t.key == "送る", t.since, t.done)).collect();
        assert_eq!(
            facts,
            [("佐藤", true, Some(5), false), ("自分", false, None, false), ("自分", false, None, true)]
        );
        assert!(!from_json::<Revision>(r#"{"say":"金曜です"}"#).unwrap().has_changes());
    }

    #[test]
    fn claude_tells_its_answer_and_model() {
        let events = r#"{"type":"system","subtype":"init","model":"claude-first"}
{"type":"assistant","message":{"model":"claude-second","content":[]}}
not JSON
{"type":"result","subtype":"success","is_error":false,"result":"{}"}"#;
        let Reply { text, run } = claude_reply(events).unwrap();
        assert_eq!(text, "{}");
        assert_eq!(run, Run { model: Some("claude-second".into()), effort: None });
        let failed = events.replace("false", "true").replace("{}", "usage limit reached");
        assert!(format!("{:#}", claude_reply(&failed).unwrap_err()).contains("usage limit reached"));
        assert!(claude_reply(r#"{"type":"system"}"#).is_err());
    }

    #[test]
    fn codex_tells_its_model_and_effort() {
        let log = "WARNING: x\nmodel: no\n--------\nworkdir: /tmp\nmodel: gpt-x\nreasoning effort: medium\n--------\nuser\nmodel: no\n";
        let run = codex_run(log);
        assert_eq!(run, Run { model: Some("gpt-x".into()), effort: Some("medium".into()) });
        assert_eq!(codex_run(&log.replace("medium", "none")).effort, None);
        assert_eq!(codex_run("something else"), Run::default());
    }

    #[test]
    fn a_missing_assistant_tells_what_to_run() {
        for (assistant, need, command) in [
            (Assistant::Claude, Need::SignIn, Some("claude auth login")),
            (Assistant::ChatGpt, Need::SignIn, Some("codex login")),
            (Assistant::Grok, Need::SignIn, Some("grok login")),
            (Assistant::Antigravity, Need::Update, Some("agy update")),
            (Assistant::OpenCode, Need::Update, Some("opencode upgrade")),
            (Assistant::OpenCode, Need::Model, None),
            (Assistant::Grok, Need::Install, None),
        ] {
            assert_eq!(remedy(assistant, need).as_deref(), command);
        }
    }

    #[test]
    fn the_last_run_is_kept() {
        let folder = Scratch::new().unwrap();
        let desk = Desk::new(folder.0.join("runs"));
        let run = Run { model: Some("m".into()), effort: None };
        desk.keep(Assistant::Claude, &Run::default()).unwrap();
        desk.keep(Assistant::Claude, &run).unwrap();
        let kept = std::fs::read(desk.run_path(Assistant::Claude)).unwrap();
        assert_eq!(serde_json::from_slice::<Run>(&kept).unwrap(), run);
    }

    #[test]
    fn the_newest_program_is_taken() {
        let folder = Scratch::new().unwrap();
        for (version, age) in [("2.1.9", 100), ("2.1.10", 50)] {
            // As deep as inside the Claude app on macOS.
            let path = folder.0.join(version).join("build/claude.app/Contents/MacOS");
            std::fs::create_dir_all(&path).unwrap();
            let file = std::fs::File::create(path.join("claude")).unwrap();
            file.set_modified(SystemTime::now() - Duration::from_secs(age)).unwrap();
        }
        let found = newest(&folder.0, "claude").unwrap();
        assert!(found.starts_with(folder.0.join("2.1.10")), "{}", found.display());
        assert_eq!(newest(&folder.0, "codex"), None);
    }

    #[cfg(unix)]
    mod programs {
        use std::os::unix::fs::PermissionsExt;

        use super::*;

        fn script(folder: &Scratch, text: &str) -> PathBuf {
            let path = folder.0.join("assistant");
            std::fs::write(&path, format!("#!/bin/sh\n{text}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        }

        #[test]
        fn a_long_request_reaches_the_assistant() {
            let folder = Scratch::new().unwrap();
            let request = "あ".repeat(200_000);
            let result = serde_json::json!({"type": "result", "is_error": false, "result": ANSWER});
            let part = serde_json::json!({"type": "text", "part": {"text": ANSWER}});
            for (assistant, output) in [
                (Assistant::Claude, result.to_string()),
                (Assistant::ChatGpt, ANSWER.into()),
                (Assistant::OpenCode, part.to_string()),
            ] {
                let program =
                    script(&folder, &format!("[ $(wc -c) = {} ] && echo '{output}'", request.len()));
                let reply = write(assistant, &program, &Call::default(), &request, || false).unwrap();
                assert_eq!(reply.text.trim(), ANSWER);
            }
        }

        #[test]
        fn a_failure_tells_what_the_assistant_said() {
            let folder = Scratch::new().unwrap();
            let program = script(&folder, "cat > /dev/null; echo 'usage limit reached' >&2; exit 1");
            let error = write(Assistant::Claude, &program, &Call::default(), "x", || false).unwrap_err();
            assert!(format!("{error:#}").contains("usage limit reached"), "{error:#}");
        }

        #[test]
        fn giving_up_ends_the_assistant() {
            let folder = Scratch::new().unwrap();
            let program = script(&folder, "exec sleep 60");
            let start = Instant::now();
            assert!(write(Assistant::Claude, &program, &Call::default(), "x", || true).is_err());
            assert!(start.elapsed() < Duration::from_secs(10));
        }
    }
}
