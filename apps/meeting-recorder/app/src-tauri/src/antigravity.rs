//! What only Antigravity needs. It has no option that takes all tools away, and rules that deny them
//! leave the web search. An agent of the app's own has neither the standard tools nor those of the
//! user's MCP servers.

use std::path::PathBuf;

use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::assistant::Call;

const AGENT: &str = "artifact-share-minutes";

/// Where Antigravity looks for agents in the folder it runs in.
const AGENT_PATH: &str = ".agents/agents/artifact-share-minutes.md";

const AGENT_FILE: &str = "---
name: artifact-share-minutes
description: Writes the minutes of a meeting.
tools: []
excludeDefaultComponents: true
inheritMcp: false
inheritCustomizations: false
mainAgent: true
subagent: false
---
You do what the request asks for, with nothing but the text in it.
";

/// The first version that is known to keep the tools away. An older one may not know all the fields
/// of the agent, and would not say so.
const OLDEST: [u32; 3] = [1, 6, 7];

/// Antigravity cuts a longer message off at 192,000 bytes.
const LONGEST: usize = 180_000;

/// Answered from the settings, and only after a sign-in.
pub const MODEL_QUESTION: [&str; 5] = ["--no-server", "--output-format", "json", "-p", "/model"];

pub fn call(version: &str, model_answer: &str) -> Result<Call> {
    ensure!(is_known(version), "Antigravity {} is too old", version.trim());
    let answer: Value = serde_json::from_str(model_answer)?;
    let model = answer["command"]["data"]["id"].as_str().context("Antigravity does not tell its model")?;
    // The server in the background could have read the agents before this one was there.
    let arguments = ["--no-server", "--agent", AGENT, "--model", model];
    let formats = ["--input-format", "stream-json", "--output-format", "stream-json"];
    Ok(Call {
        arguments: arguments.into_iter().chain(formats).map(String::from).collect(),
        file: Some((AGENT_PATH, AGENT_FILE)),
        model: Some(model.into()),
        ..Call::default()
    })
}

fn is_known(version: &str) -> bool {
    let numbers: Option<Vec<u32>> = version.trim().split('.').map(|number| number.parse().ok()).collect();
    numbers.is_some_and(|numbers| numbers.as_slice() >= OLDEST.as_slice())
}

/// The request as messages that are short enough. Antigravity answers each of them.
pub fn messages(request: &str) -> String {
    let parts = parts(request);
    let message = |(number, part): (usize, &str)| {
        let content = match parts.len() {
            1 => part.into(),
            count if number == count => {
                format!("(Part {number} of {count}, the last one. Now do what the request says.)\n\n{part}")
            }
            count => format!(
                "(Part {number} of {count} of the request. Only answer \"OK\" until the last one.)\n\n{part}"
            ),
        };
        format!("{}\n", json!({ "event": "user", "message": { "content": content } }))
    };
    (1..).zip(parts.iter().copied()).map(message).collect()
}

/// Splits after a line if it can.
fn parts(mut text: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    while text.len() > LONGEST {
        let most = &text[..text.floor_char_boundary(LONGEST)];
        let (part, rest) = text.split_at(most.rfind('\n').map_or(most.len(), |end| end + 1));
        parts.push(part);
        text = rest;
    }
    parts.push(text);
    parts
}

fn events(answer: &str) -> impl Iterator<Item = Value> {
    answer.lines().filter_map(|line| serde_json::from_str(line).ok())
}

/// The answer to the last message.
pub fn text(answer: &str) -> Result<String> {
    #[derive(Deserialize)]
    struct Outcome {
        status: String,
        #[serde(default)]
        response: String,
        #[serde(default)]
        error: String,
    }
    let mut text = None;
    for mut event in events(answer).filter(|event| event["event"] == "result") {
        let Outcome { status, response, error } = serde_json::from_value(event["result"].take())?;
        ensure!(status == "SUCCESS", "the assistant failed: {status} {error}");
        text = Some(response);
    }
    text.context("the assistant ended without a result")
}

/// What this answer left on the PC, which has the transcript: how to delete it from the history, and
/// the folder that stays even then.
pub fn traces(answer: &str) -> Option<(Vec<String>, PathBuf)> {
    let conversation = events(answer)
        .find_map(|event| event["conversation_id"].as_str().and_then(|id| uuid::Uuid::parse_str(id).ok()))?
        .to_string();
    let folder = std::env::home_dir()?.join(".gemini/antigravity-cli/brain").join(&conversation);
    Some((vec!["conversations".into(), "clean".into(), "--yes".into(), conversation], folder))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MODEL: &str = r#"{"status":"SUCCESS","command":{"name":"model","data":{"id":"gemini-x"}}}"#;

    #[test]
    fn the_agent_has_no_tools() {
        let Call { arguments, file, model, .. } = call("1.6.7\n", MODEL).unwrap();
        assert!(arguments.windows(2).any(|pair| pair == ["--agent", AGENT]));
        assert!(arguments.windows(2).any(|pair| pair == ["--model", "gemini-x"]));
        assert_eq!(model.as_deref(), Some("gemini-x"));
        let (path, text) = file.unwrap();
        assert!(path.ends_with(&format!("/{AGENT}.md")));
        for line in
            [&format!("name: {AGENT}"), "tools: []", "excludeDefaultComponents: true", "inheritMcp: false"]
        {
            assert!(text.lines().any(|own| own == line), "{line}");
        }
    }

    #[test]
    fn only_versions_that_keep_the_tools_away_are_used() {
        for (version, is_used) in [
            ("1.6.7", true),
            ("1.6.10", true),
            ("2.0.0", true),
            ("1.6.6", false),
            ("1.5.30", false),
            ("dev", false),
        ] {
            assert_eq!(call(version, MODEL).is_ok(), is_used, "{version}");
        }
        assert!(call("1.6.7", r#"{"status":"ERROR"}"#).is_err());
    }

    #[test]
    fn a_long_request_is_split_without_loss() {
        let content = |line: &str| {
            let message: Value = serde_json::from_str(line).unwrap();
            message["message"]["content"].as_str().unwrap().to_owned()
        };
        assert_eq!(messages("短い\n依頼").lines().map(content).collect::<Vec<_>>(), ["短い\n依頼"]);
        for request in ["佐藤: 在庫を確認しました。\n".repeat(12_000), "あ".repeat(130_000)] {
            let contents: Vec<_> = messages(&request).lines().map(content).collect();
            assert_eq!(contents.len(), 3);
            assert!(contents.iter().all(|content| content.len() < 190_000));
            let parts = contents.iter().map(|content| content.split_once("\n\n").unwrap().1);
            assert_eq!(parts.collect::<String>(), request);
        }
    }

    #[test]
    fn the_last_result_is_the_answer() {
        let id = "4c0a46a7-b1be-4c94-9c39-7024411be367";
        let result = |status: &str, response: &str| json!({ "event": "result", "result": { "status": status, "response": response, "error": "quota" } });
        let init = json!({ "event": "init", "conversation_id": id });
        let answer = format!("{init}\nnot JSON\n{}\n{}", result("SUCCESS", "OK"), result("SUCCESS", "{}"));
        assert_eq!(text(&answer).unwrap(), "{}");
        let (command, folder) = traces(&answer).unwrap();
        assert_eq!(command.join(" "), format!("conversations clean --yes {id}"));
        assert!(folder.ends_with(format!("brain/{id}")));
        let failed = format!("{}\n{}", result("ERROR", ""), result("SUCCESS", "{}"));
        assert!(format!("{:#}", text(&failed).unwrap_err()).contains("quota"));
        assert!(text("").is_err());
        assert!(traces(r#"{"conversation_id":"../.."}"#).is_none());
    }
}
