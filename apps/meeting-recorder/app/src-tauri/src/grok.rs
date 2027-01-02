//! What only Grok Build needs. It keeps what it reads in its folder, even after its own command to
//! delete a conversation, and it starts the hooks and MCP servers it finds on the PC. So it gets a
//! folder of its own, which goes away with the one it runs in, and only the sign-in of the user.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, ensure};
use serde_json::Value;

use crate::assistant::{Call, is_at_least};

/// The first version that is known to keep the tools away.
const OLDEST: [u32; 3] = [1, 0, 122];

const FOLDER: &str = "grok";
const CONFIG_PATH: &str = "grok/config.toml";

/// Grok does not read the standard input.
const REQUEST: &str = "request.txt";

/// Without the summary, the answer does not go to a model once more. The rules are for the day when
/// a tool gets past the arguments.
const CONFIG: &str = r#"[features]
telemetry = false
feedback = false
turn_summary = false

[telemetry]
trace_upload = false

[workflows]
enabled = false

[compat.claude]
agents = false
hooks = false
mcps = false
rules = false
skills = false

[compat.codex]
hooks = false
skills = false

[compat.cursor]
agents = false
hooks = false
mcps = false
rules = false
skills = false

[permission]
deny = ["Bash", "Read", "Edit", "Write", "Grep", "WebFetch", "MCPTool"]
"#;

pub fn call(version: &str, sign_in: &Path) -> Result<Call> {
    let number = version.split_whitespace().nth(1).context("Grok does not tell its version")?;
    ensure!(is_at_least(number, OLDEST), "Grok {number} is too old");
    let arguments = [
        "--prompt-file",
        REQUEST,
        // Grok cuts a long request without it.
        "--verbatim",
        // An empty list would leave all tools. This leaves one, and the next line takes it away.
        "--tools",
        "read_file",
        "--disallowed-tools",
        "read_file,search_tool,use_tool",
        "--disable-web-search",
        "--no-subagents",
        "--no-memory",
        "--no-plan",
        "--permission-mode",
        "dontAsk",
        "--max-turns",
        "1",
        "--no-auto-update",
        "--output-format",
        "streaming-messages-json",
    ];
    Ok(Call {
        arguments: arguments.map(String::from).into(),
        variables: vec![
            ("GROK_HOME", FOLDER.into()),
            ("GROK_AUTH_PATH", sign_in.to_str().context("the folder of Grok has an odd name")?.into()),
        ],
        file: Some((CONFIG_PATH, CONFIG)),
        request: Some(REQUEST),
        ..Call::default()
    })
}

/// The file with the sign-in of the user, if there is one.
pub fn sign_in() -> Option<PathBuf> {
    let set = |name| std::env::var_os(name).filter(|path| !path.is_empty()).map(PathBuf::from);
    let path = set("GROK_AUTH_PATH").or_else(|| {
        let folder = set("GROK_HOME").or_else(|| Some(std::env::home_dir()?.join(".grok")))?;
        Some(folder.join("auth.json"))
    })?;
    is_signed_in(&std::fs::read_to_string(&path).ok()?).then_some(path)
}

/// Grok keeps an entry for each account.
fn is_signed_in(accounts: &str) -> bool {
    serde_json::from_str::<Value>(accounts)
        .ok()
        .and_then(|accounts| Some(accounts.as_object()?.values().any(|account| account["key"].is_string())))
        .unwrap_or(false)
}

/// Grok leaves all tools, with only a warning, when it does not know a name in the arguments.
pub fn ensure_no_tools(answer: &str) -> Result<()> {
    let start = answer
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|event| event["type"] == "system" && event["subtype"] == "init")
        .context("Grok does not tell its tools")?;
    ensure!(start["tools"].as_array().is_some_and(Vec::is_empty), "Grok had tools: {}", start["tools"]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grok_gets_no_tools_and_its_own_folder() {
        let Call { arguments, variables, file, request, .. } =
            call("grok 1.0.122 (6601fc1d2a9d)\n", Path::new("/home/a/.grok/auth.json")).unwrap();
        for pair in [
            ["--tools", "read_file"],
            ["--disallowed-tools", "read_file,search_tool,use_tool"],
            ["--permission-mode", "dontAsk"],
            ["--prompt-file", request.unwrap()],
        ] {
            assert!(arguments.windows(2).any(|own| own == pair), "{pair:?}");
        }
        assert!(arguments.iter().any(|argument| argument == "--verbatim"));
        assert!(variables.contains(&("GROK_AUTH_PATH", "/home/a/.grok/auth.json".into())));
        let (_, home) = variables.iter().find(|(name, _)| *name == "GROK_HOME").unwrap();
        assert_eq!(file.unwrap().0, format!("{home}/config.toml"));
    }

    #[test]
    fn only_versions_that_keep_the_tools_away_are_used() {
        for (version, is_used) in
            [("grok 1.0.122 (a)", true), ("grok 1.1.0", true), ("grok 1.0.121 (a)", false), ("grok", false)]
        {
            assert_eq!(call(version, Path::new("auth.json")).is_ok(), is_used, "{version}");
        }
    }

    #[test]
    fn a_sign_in_needs_an_account() {
        assert!(is_signed_in(r#"{"https://auth.x.ai::1":{"key":"token","auth_mode":"oidc"}}"#));
        for none in ["", "{}", "[]", r#"{"https://auth.x.ai::1":{}}"#] {
            assert!(!is_signed_in(none), "{none}");
        }
    }

    #[test]
    fn an_answer_that_had_tools_is_refused() {
        let start = |tools: &str| format!("warning\n{{\"type\":\"system\",\"subtype\":\"init\",{tools}}}\n");
        assert!(ensure_no_tools(&start(r#""tools":[]"#)).is_ok());
        for answer in [start(r#""tools":["read_file"]"#), start(r#""model":"a""#), String::new()] {
            assert!(ensure_no_tools(&answer).is_err(), "{answer}");
        }
    }
}
