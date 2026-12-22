## Authentication

- `login --profile <name> --json` is for attended setup on the user's own
  machine, including a coding agent the user is watching. The user approves
  the browser request, and the profile gets the user's unrestricted access. It
  may open the OS browser. The pending event on stderr includes
  `browser_open`. Do not pass tokens to `login`. Device-login profiles renew
  expired CLI sessions automatically.
- Add `--preset agent` only when the user wants to limit the credential to one
  project. Add `--project <exact-name-or-id>` to confirm one fixed eligible
  project; omit it to select a project in the browser.
- In unattended CI or scripts without browser approval, ask the user to issue
  an API token at `https://artifactshare.com/settings/tokens`, then inject it
  with `ARTIFACTSHARE_TOKEN` or `--token`. A shared agent platform uses a
  workspace-managed bot credential in a trusted host service outside the model
  sandbox; never expose it to model shell commands.
- `logout --profile <name> --json` revokes a device-login refresh credential
  before removing it locally and leaves profile metadata in `config.json`.
  If remote revoke fails, the local credential is kept and logout fails.
  API-token profiles are removed locally only and are not revoked on the server.
- To keep using an issued token as a named profile without TTY or browser
  login, pipe it on standard input:
  `printf '%s' "$TOKEN" | npx --yes @artifactshare/cli profiles import-token --profile <name> --json`.
  Bot tokens (`asb_` prefix, issued by a workspace admin) use the same command; the first
  refresh consumes the displayed token, overwriting an existing profile credential requires
  `--force`, and a revoked or superseded bot token fails with `bot_token_invalid` (ask the
  admin to reissue). Never put a bot token in `ARTIFACTSHARE_TOKEN` or `--token`. Commands
  refuse it with `bot_token_not_imported` and send nothing. Import it once, then unset
  `ARTIFACTSHARE_TOKEN`, drop `--token`, and pass `--profile <name>`.
  Administrators can edit an ordinary bot’s approved destinations in Settings → Bots without reimport. `doctor` checks `approved_project_ids` when available, falling back to the singular primary from older servers. Human agent approvals remain single-project.
  Imported API-token profiles are not renewed by the CLI.
  Use `--allow-plaintext-token-store` only on a trusted machine without a native token store.
  That fallback is mode `0600` on POSIX and unavailable on Windows, where saved profiles require Credential Manager.
- Check the current state with `whoami --json`, or `doctor --json` for token
  storage, authentication, destination, network, upload access, and skill update status.

## Profiles

```bash
npx --yes @artifactshare/cli profiles list --json
npx --yes @artifactshare/cli profiles use <name> --json
npx --yes @artifactshare/cli profiles delete <name> --json
```

- `profiles list` shows saved profiles and the default.
- `profiles use` switches the default profile.
- `profiles delete` removes the profile entry and its saved credential. Use
  `logout --profile <name>` when you only want to remove the credential.
- To create a profile, use `login --profile <name>` (interactive) or
  `profiles import-token` (non-interactive, see Authentication).

## Skills

```bash
npx --yes @artifactshare/cli ai-tools ensure --tool auto --json
npx --yes @artifactshare/cli ai-tools update --json
npx --yes @artifactshare/cli ai-tools list --json
```

- `open`, flag-less `init`, and `ai-tools ensure --tool auto` detect Claude Code,
  Codex, or Cursor in the working directory (also Claude at its resolved user
  root when CLAUDE_CONFIG_DIR is nonblank) and install or update this skill in user scope
  (`$CLAUDE_CONFIG_DIR/skills/` or `~/.claude/skills/` when unset, `~/.agents/skills/`, or
  `~/.cursor/skills/artifactshare/`). With no agent detected,
  user-scope Codex, Claude Code, and Cursor skills are prepared.
  Antigravity reads the same `.agents/skills` folders as Codex: when it is set up in
  `~/.gemini`, `~/.agents/skills/` is installed too, and `--tool antigravity` writes the
  Codex target and reports `tool: "codex"`.
  Claude Code user-scope skills go to `$CLAUDE_CONFIG_DIR/skills` when set, otherwise `~/.claude/skills`. A blank value skips automatic writes; `doctor` explains why. Mutations explicitly selecting `--tool claude --scope user` fail with `validation_failed`. With `--tool claude` and no `--scope`, `ai-tools update` and `ai-tools remove` process the project target and report the user target as skipped.

- Cursor project scope is not auto-installed. Install the Cursor skill folder at `.cursor/skills/artifactshare/` explicitly
  with `ai-tools install --tool cursor --scope project`; managed legacy rules migrate automatically.
- Use `ai-tools install --tool cursor --scope user` to install or manage the
  Cursor user-scope skill explicitly.
- `ai-tools ensure --tool auto` accepts omitted `--scope` or `--scope user`;
  `--scope project` fails with `validation_failed`. Project-scope skills are
  opt-in via `ai-tools install --tool <tool> --scope project`.
- `ai-tools update` updates installed managed skills to the bundled version. Edits to owned files require `ai-tools update --force`; additions are preserved.
- `--force` overwrites an unmanaged file on install.
- Run `skills --help` for all subcommands.

Skill folders and their configured ancestors may be directory symlinks. The CLI resolves the folder with realpath and handles each shared destination once, in Codex, Claude, Cursor order (project before user); the first selected alias supplies the legacy fields. JSON target rows include `aliases` (tool, scope, path, folder_path) and `resolved_folder_path`. Explicit filters include only selected aliases. User-added links outside bundled, manifest-listed, pending-intent-listed and reserved CLI paths are ignored without following them; doctor and ai-tools list report their sorted folder-relative paths in `user_links`. For managed folders and forced installs, links at protected paths, including SKILL.md, references and CLI metadata, are refused even with force. Folders without ownership records or a managed skill or legacy rule remain unmanaged: update and remove report `skipped_unmanaged`, even with SKILL.md or references links. List and doctor report them as unmanaged without reading link referents. Replace the named link with a regular file or directory or remove it before retrying. A missing skill beneath a dangling ancestor is reported as not installed, with the broken ancestor path, and does not block other targets. Link and layout conflicts provide repair hints without a force command. Removal preserves configured links, ignored user links and their containing directory.

Without tool filters, update/remove continue healthy targets after a conflict. Partial failures keep the `ok: true` stdout envelope with `data.targets`, report `action: "failed"`, `code: "skill_update_conflict"` and `hint` for the failed target, and exit with status 1. Explicit unsafe target selections retain the `ok: false` error envelope.

When a newer CLI installed the managed version, list/doctor report `update_available: false` and a `hint` containing "A newer CLI installed", with no update recommendation. Unforced ai-tools install and ai-tools update preserve the entire target, including temporary files and legacy rules. Explicit `--force` permits a downgrade, reported with both versions in `hint`; `--dry-run --force` reports the same intent without writing. Protected links and newer pending intents still refuse force.

Writes prefer a private sibling `.artifactshare-staging-<uuid>` directory. If the parent is not writable or a commit crosses filesystems, the CLI stages inside the skill folder instead and still commits files by rename. Real install, update, ensure and automatic updates clean reserved staging directories and exact UUID-shaped `.artifactshare-<uuid>.tmp` regular files only when their modification times are more than ten minutes old before checking conflicts, including no-op selections except newer installed versions skipped by ai-tools install or ai-tools update. Diagnostics and dry runs never clean files. Unrelated names and symlink referents are never deleted. Failed writes roll back committed paths and remove staging; interrupted processes leave debris for the next mutation.
