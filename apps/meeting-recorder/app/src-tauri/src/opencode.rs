//! What only OpenCode needs. Its user decides which company or server its model runs at, so the app
//! offers it only when a model is set, and names that model. Without one, OpenCode takes any model it
//! finds, and some of the free ones learn from what they read.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::assistant::Call;

/// Rules for all agents come before those of an agent, so the user's rules for the standard agent
/// would win. An agent that only the app knows has no other rules.
const AGENT: &str = "artifact-share-minutes";

/// Keeps version 2 from starting the server that stays in the background.
const STANDALONE: &str = "--standalone";

pub fn call(model: String, version: &str) -> Result<Call> {
    let (agent, own) = match major(version).context("OpenCode does not tell its version")? {
        0 | 1 => {
            let agent = json!({ "mode": "primary", "permission": { "*": "deny" } });
            (json!({ "agent": { AGENT: agent } }), ["--pure"].as_slice())
        }
        _ => {
            let deny = json!({ "action": "*", "resource": "*", "effect": "deny" });
            let agent = json!({ "mode": "primary", "permissions": [deny] });
            // The server in the background would not read the variable.
            (json!({ "agents": { AGENT: agent } }), [STANDALONE, "--archived"].as_slice())
        }
    };
    // Without a title, OpenCode sends the request to a second model to get one.
    let common = ["run", "--format", "json", "--title", "minutes", "--agent", AGENT, "--model", &model];
    Ok(Call {
        arguments: common.iter().chain(own).map(|&argument| argument.into()).collect(),
        variable: Some(("OPENCODE_CONFIG_CONTENT", agent.to_string())),
        model: Some(model),
        ..Call::default()
    })
}

/// Version 1 answers "1.19.6", and version 2 "opencode v2.7.0".
fn major(version: &str) -> Option<u32> {
    version.split_whitespace().last()?.trim_start_matches('v').split('.').next()?.parse().ok()
}

/// The model that the user set for all folders.
pub fn model() -> Option<String> {
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|folder| !folder.is_empty())
        .map(PathBuf::from)
        .or_else(|| Some(std::env::home_dir()?.join(".config")))?;
    model_in(&config.join("opencode"))
}

/// A later file wins over an earlier one.
fn model_in(folder: &Path) -> Option<String> {
    #[derive(Deserialize)]
    struct Config {
        model: Option<String>,
    }
    ["opencode.jsonc", "opencode.json", "config.json"]
        .iter()
        .find_map(|name| {
            let text = std::fs::read_to_string(folder.join(name)).ok()?;
            serde_json::from_str::<Config>(&plain_json(&text)).ok()?.model
        })
        // A name that OpenCode fills in from elsewhere cannot be shown.
        .filter(|model| model.contains('/') && !model.contains('{'))
}

/// Takes out the comments and the commas before a closing bracket.
fn plain_json(text: &str) -> String {
    let mut plain = String::with_capacity(text.len());
    let mut rest = text.trim_start_matches('\u{feff}');
    while let Some(next) = rest.chars().next() {
        let length = match next {
            '"' => {
                let mut is_escaped = false;
                let end = rest[1..].find(|c| {
                    let ends = c == '"' && !is_escaped;
                    is_escaped = c == '\\' && !is_escaped;
                    ends
                });
                end.map_or(rest.len(), |end| end + 2)
            }
            '/' if rest.starts_with("//") => {
                rest = &rest[rest.find('\n').unwrap_or(rest.len())..];
                continue;
            }
            '/' if rest.starts_with("/*") => {
                rest = rest.split_once("*/").map_or("", |(_, after)| after);
                continue;
            }
            '}' | ']' => {
                let kept = plain.trim_end();
                if kept.ends_with(',') {
                    plain.truncate(kept.len() - 1);
                }
                1
            }
            _ => next.len_utf8(),
        };
        plain.push_str(&rest[..length]);
        rest = &rest[length..];
    }
    plain
}

fn events(answer: &str) -> impl Iterator<Item = Value> {
    answer.lines().filter_map(|line| serde_json::from_str(line).ok())
}

pub fn text(answer: &str) -> Result<String> {
    let mut text = String::new();
    for event in events(answer) {
        match event["type"].as_str() {
            Some("text") => text.push_str(event["part"]["text"].as_str().unwrap_or_default()),
            Some("error") => bail!("the assistant failed: {}", event["error"]),
            _ => {}
        }
    }
    Ok(text)
}

/// How to delete what this answer left in the history of OpenCode, which has the transcript.
pub fn forgetting(call: &Call, answer: &str) -> Option<Vec<String>> {
    let session = events(answer).find_map(|event| event["sessionID"].as_str().map(String::from))?;
    let own = call.arguments.iter().filter(|argument| *argument == STANDALONE).cloned();
    Some(["session".into(), "delete".into(), session].into_iter().chain(own).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_version_gets_an_agent_without_tools() {
        for (version, rule, own) in [
            ("1.19.6\n", r#""permission":{"*":"deny"}"#, "--pure"),
            (
                "opencode v2.7.0\n",
                r#""permissions":[{"action":"*","effect":"deny","resource":"*"}]"#,
                "--standalone",
            ),
        ] {
            let Call { arguments, variable, model, .. } = call("a/b".into(), version).unwrap();
            assert!(variable.unwrap().1.contains(rule));
            assert!(arguments.iter().any(|argument| argument == own));
            assert!(arguments.windows(2).any(|pair| pair == ["--model", "a/b"]));
            assert!(arguments.windows(2).any(|pair| pair == ["--agent", AGENT]));
            assert_eq!(model.as_deref(), Some("a/b"));
        }
        assert!(call("a/b".into(), "dev").is_err());
    }

    #[test]
    fn the_model_is_read_from_the_settings() {
        let folder = std::env::temp_dir().join(format!("opencode-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&folder).unwrap();
        let write = |name: &str, text: &str| std::fs::write(folder.join(name), text).unwrap();
        assert_eq!(model_in(&folder), None);
        write("opencode.json", r#"{"model":"plain/one"}"#);
        assert_eq!(model_in(&folder).as_deref(), Some("plain/one"));
        write(
            "opencode.jsonc",
            "{\n  // \"model\": \"old/one\",\n  \"url\": \"https://x/\\\"//\", /* 日本語 */\n  \"list\": [1, 2,],\n  \"model\": \"own/two\",\n}",
        );
        assert_eq!(model_in(&folder).as_deref(), Some("own/two"));
        write("opencode.jsonc", r#"{"model":"{env:MODEL}"}"#);
        assert_eq!(model_in(&folder).as_deref(), None);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn the_answer_is_put_together_from_its_parts() {
        let events = r#"{"type":"step_start","sessionID":"ses_1","part":{}}
not JSON
{"type":"text","sessionID":"ses_1","part":{"text":"{\"a\":"}}
{"type":"text","sessionID":"ses_1","part":{"text":"1}"}}"#;
        assert_eq!(text(events).unwrap(), r#"{"a":1}"#);
        for (version, forgetting_it) in
            [("1.0.0", "session delete ses_1"), ("2.0.0", "session delete ses_1 --standalone")]
        {
            let call = call("a/b".into(), version).unwrap();
            assert_eq!(forgetting(&call, events).unwrap().join(" "), forgetting_it);
        }
        let failed = r#"{"type":"error","error":{"data":{"message":"Expired Key"}}}"#;
        assert!(format!("{:#}", text(failed).unwrap_err()).contains("Expired Key"));
    }
}
