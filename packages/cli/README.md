# Artifact Share CLI

Copyright © TechTalk, Inc.

The official CLI to open, share, and update files, folders, and static sites on [Artifact Share](https://artifactshare.com) from terminals, AI agents, and automation. Share HTML, Markdown, PDF, MP4 video, and exported sites to stable URLs, update existing files, and emit `--json` for scripts and agents.

Artifact Share hosts AI-built reports, documents, and static sites so you can share them with teammates and clients. This CLI shares a single file (HTML, Markdown, PDF, or MP4 video) or a whole folder (HTML, Markdown, exported SPAs, images included), updates versions, opens shared URLs for agents, reads content and comments back, and works the same for humans, terminal agents (Claude Code, Codex, Cursor Agent), and automation.

Targets accept artifact IDs, app share URLs, per-ID `artifactshare.link` viewer URLs, and `a-<id>--v-<hex-version>.artifactshareusercontent.com` or `l-<id>--v-<hex-version>.artifactshareusercontent.com` execution URLs. Legacy sandbox and link-content URLs still resolve to IDs through the API; they no longer serve file content. Public share URLs are unchanged.

## PDF files

`share ./deck.pdf` shares one PDF as its original file; `update` and `share --key`
add PDF versions the same way. A single file is a PDF only when its name ends in
`.pdf` (any case) and its bytes start with `%PDF-`; a `.pdf` without that header
fails locally with `validation_failed` before any upload, and the MIME type alone
never selects PDF. The 25 MiB per-artifact limit applies (`file_too_large`).
`download` saves the original `.pdf` bytes. PDFs have no text source:
`artifacts get` returns `unsupported_kind` (use `download` instead), and `append`,
local `preview`, and MCP uploads do not accept PDFs. Static-site folders still do
not accept `.pdf` files.

## Video files

`share ./demo.mp4` shares one MP4 video as its original file; `update` and
`share --key` add video versions the same way. A single file is a video only
when its name ends in `.mp4` (any case) and its bytes have an ISO base media
`ftyp` box at byte 4; a `.mp4` without it fails locally with
`validation_failed` before any upload, and the MIME type alone never selects
video. Other video formats are not accepted. The 25 MiB per-artifact limit
applies (`file_too_large`). Readers play the video in the viewer; `download`
saves the original `.mp4` bytes. Videos have no text source: `artifacts get`
returns `unsupported_kind` (use `download` instead), and `append`, local
`preview`, and MCP uploads do not accept videos. An `.mp4` inside a static-site
folder stays an ordinary site asset.

## WebAssembly dashboards

Static sites can run WebAssembly and workers, such as DuckDB-WASM loaded from jsDelivr, and folder uploads accept `.wasm` and `.parquet`; extensions such as `parquet` load from `extensions.duckdb.org`, and the bundled skill describes the setup.

## Quick start

Requires Node.js 22 or later.

```sh
npx --yes @artifactshare/cli share ./report.html
```

`--yes` lets agents and CI fetch the package without stopping for an npm install prompt.

On the first run in an interactive terminal, the CLI prints a sign-in link — open it in your browser, and the share completes and prints the share URL. Folders work too:

```sh
npx --yes @artifactshare/cli open <artifact-id-or-url> --json
npx --yes @artifactshare/cli share ./dist --project 'Weekly Reports'
npx --yes @artifactshare/cli projects create 'Client reports' --json
npx --yes @artifactshare/cli projects edit <id> --add-email viewer@example.com --json
npx --yes @artifactshare/cli edit <artifact-id-or-url> --project-id <id> --json
npx --yes @artifactshare/cli edit <artifact-id-or-url> --visibility private --grant-email viewer@example.com --json
npx --yes @artifactshare/cli share ./report.html --visibility link --link-expires-at '2026-08-01T00:00:00Z' --json
npx --yes @artifactshare/cli edit <artifact-id-or-url> --visibility link --no-link-expiry --json
npx --yes @artifactshare/cli update <artifact-id-or-url> ./dist
npx --yes @artifactshare/cli append <artifact-id-or-url> ./new-section.md
npx --yes @artifactshare/cli delete <artifact-id-or-url> --json
npx --yes @artifactshare/cli logout --profile default --json
npx --yes @artifactshare/cli config set home_audience private --scope user --json
npx --yes @artifactshare/cli config get home_audience --scope effective --json
```

To keep an existing share URL, update it with
`npx --yes @artifactshare/cli update <artifact-id-or-url> <path>` instead of
sharing again. For CI, scheduled reports, or other repeat jobs, use
`share <path> --key <key>`: the first run creates the shared file, and later
runs add versions to the same file.
Pass `--expected-version <version-id>` to reject an update when another version
became current first. Project-scoped agent profiles must pass it to `update`
and to repeat `share --key` updates; initial key creation does not require it.
After `login --preset agent`, updates require `--expected-version <version-id>` using `data.version.id` from the previous successful `share` or `update` output. If omitted, `expected_version_required` reports `recovery.kind: change_input`; retry with that value. `artifacts get` without `--version` returns the current version as `data.version_id`.

Unknown options fail locally with `unknown_option` before authentication, requests,
or writes. Correct `details.option`; the hint suggests a nearby option when one
exists. Use the selected command’s `--help` to see accepted options.
A digits-only `--expected-version` fails with `invalid_expected_version`: pass a
version id from `data.version.id` in the previous share or update output, or
`data.version_id` from `artifacts get <target> --json` for a single-file artifact.
Both errors have `recovery.kind: change_input` and are agent-recoverable.
`unsupported_node_version` requires upgrading Node.js to 22.19.0 or newer;
it reports the current version and uses `recovery.kind: ask_human` with
`agent_recoverable: false` and `requires_human: true`.
People outside the artifact's workspace can view an artifact shared with
their email but cannot update it. Link access alone does not grant update
access.

## Authentication

- **Interactive person**: run `npx --yes @artifactshare/cli login`.
- **Attended local agent**: use `login` on the user's own machine and ask the user to approve the browser request. Add `--preset agent` only when the user wants to limit the credential to one project. Add `--project <exact-name-or-id>` to make the browser confirm that fixed project; omit it to use the project picker. Device-login profiles renew expired CLI sessions automatically during normal use, and `login` / `whoami` distinguish the session expiry from the rotating refresh-credential expiry.
- **CI / non-interactive**: issue a token at `https://artifactshare.com/settings/tokens`, then inject `ARTIFACTSHARE_TOKEN` (or pass `--token`). Without a token, non-interactive runs fail with `error.code: "auth_required"` instead of hanging.
- **Shared agent platform**: use a workspace-managed bot credential in a trusted host service outside the model sandbox. Do not store a user's device-login profile or expose the bot credential to model shell commands.

Running `share`, `update`, or `download` directly also starts interactive sign-in when unauthenticated (the CLI prints a link and code to open in your browser).

- Multiple accounts: keep one local profile per account (`profiles list` / `profiles use <name>`). In non-interactive agents, pipe an issued token into `profiles import-token --profile <name> --json` to create a saved API-token profile without browser login; API-token profiles are not renewed by the CLI. Workspace-issued bot tokens (`asb_` prefix) are imported the same way: the CLI detects the prefix, performs the first rotating refresh (which consumes the displayed token), and stores the rotated credential; replacing an existing profile credential with a bot token requires `--force` (a no-op for API tokens), and a rejected bot token reports `bot_token_invalid` (recovery is an admin reissue). A bot token set directly in `ARTIFACTSHARE_TOKEN` or `--token` is never sent. Commands stop with `bot_token_not_imported`, so import it once and then pass `--profile <name>`. Use `logout --profile <name>` to revoke a device-login credential before removing it locally while keeping profile metadata, or `profiles delete <name>` to remove the profile entry too. API-token profiles are only removed locally.

Successful `share --json` output may include `data.warnings`. Surface each
warning to the user. `slack_reauthorization_required` means the destination
project's Slack channel must be reauthorized.

Where the workspace has skills turned on, `share`, `update`, and `append`
output may include `data.skill_check`, which compares the skill the agent read
in the two hours before with the skill the file's previous version followed,
else the destination's default skill. A skill the agent read by ID or `--name`
reports `chosen` and is not questioned. The share is saved either way. For
`different_skill`, `older_version`, or `not_read`, its
`message` says how to re-read the default skill and update the same URL. Human
output prints it on stderr; JSON output also prints it on stderr as one line,
`{ "schema_version": 2, "warning": { "code": "skill_check_not_read", "message": ... } }`.
When the working folder holds a CLI-managed agent skill older than the one this
CLI bundles (for example `.claude/skills/artifactshare` in a repository), the
CLI leaves it in place, lists it in `data.skills.auto_update.targets` with
`action: "update_recommended"` and an `update_command`, and prints a
`skill_update_recommended` warning line on stderr.

## Commands

| Command                                                                                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open <target>`                                                                        | First command for agents opening a share or artifactshareusercontent.com execution URL; ensures skills, then reads or suggests download                                                                                                                                                                                                                                                                                                                                                 |
| `share <path>`                                                                         | Share an HTML, Markdown, PDF, or MP4 video file (up to 25 MiB; a `.pdf` must start with `%PDF-`, a `.mp4` needs an `ftyp` box) or a static-site folder; unspecified Home audiences use workspace when available, otherwise private (`--project`, `--home`, `--visibility`, `--key`, link expiry options)                                                                                                                                                                                |
| `update <target> <path>`                                                               | Add a new version to an existing file (ID or share URL); optional `--label` adds a version note                                                                                                                                                                                                                                                                                                                                                                                         |
| `append <target> <path>`                                                               | Append a non-empty UTF-8 file without a separator: at Markdown source end or before `</body>` in HTML, falling back to source end; not for PDFs, videos, or static sites                                                                                                                                                                                                                                                                                                                |
| `edit <target>`                                                                        | Change title, sharing, link expiry, explicit viewers, or project placement                                                                                                                                                                                                                                                                                                                                                                                                              |
| `delete <target>`                                                                      | Permanently delete a file you shared                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `artifacts delete <target>`                                                            | Alias of delete; permanently delete a file you shared                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `resolve <value>`                                                                      | Find files by URL, ID, title, or project name                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `artifacts get <target>`                                                               | Read file source or static-site metadata and version totals; PDFs and videos have no text source, so use download                                                                                                                                                                                                                                                                                                                                                                       |
| `artifacts versions <target>`                                                          | List retained versions and logical byte totals; continue with --cursor                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `download <target>`                                                                    | Save a file (a PDF or video as its original `.pdf` or `.mp4` bytes) or a whole static site locally                                                                                                                                                                                                                                                                                                                                                                                      |
| `comments list / post / edit / resolve / reopen / delete <target>`                     | Read, write, edit, resolve, reopen, and permanently delete comments                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `projects list / create / edit`                                                        | List eligible destinations, including all approved bot projects with the primary first; create and edit projects and audience                                                                                                                                                                                                                                                                                                                                                           |
| `move <target>`                                                                        | Move an existing file into a project or back home; `edit` is preferred for new automation                                                                                                                                                                                                                                                                                                                                                                                               |
| `preview <file>` (alias of `preview start`)                                            | Serve a local Markdown or HTML file with the product viewer look for browser annotation; local only, no sign-in, nothing uploaded; PDFs and videos cannot be previewed                                                                                                                                                                                                                                                                                                                  |
| `preview next` / `preview done` / `preview reply` / `preview history` / `preview stop` | Agent loop for a live preview: poll submitted annotation batches (oversized element text uses ownTextHash and a reader-only ownTextExcerpt above 16,000 UTF-16 code units), report fixed/skipped outcomes from stdin, reply into a thread, read local review history, and stop the session                                                                                                                                                                                              |
| `login` / `logout` / `whoami`                                                          | Sign in, revoke a device-login credential before removing it locally, and check who you are                                                                                                                                                                                                                                                                                                                                                                                             |
| `doctor`                                                                               | Diagnose token storage, auth, destination, network, and upload readiness; bot diagnostics distinguish approved_project_ids from live publishable_project_ids while project_id remains the primary                                                                                                                                                                                                                                                                                       |
| `changelog`                                                                            | Show the installed version, this release's notes, and the public updates page                                                                                                                                                                                                                                                                                                                                                                                                           |
| `profiles list / use / import-token / delete`                                          | Switch between local account profiles, import an issued token from stdin, and delete profile entries                                                                                                                                                                                                                                                                                                                                                                                    |
| `init`                                                                                 | Set up this directory: detect Claude Code, Codex, or Cursor and install the full skill folder in user scope (migrating managed legacy Cursor project rules), then show next steps; or save defaults with `--profile` / `--project-id`                                                                                                                                                                                                                                                   |
| `skill init <name>`                                                                    | Create a skill folder to fill in: `SKILL.md` with frontmatter `name` and `description`, sections for steps, rules, and what to change, and `references/example.md` (`--dir`). Works offline without signing in, and refuses a folder that already has files                                                                                                                                                                                                                             |
| `skill publish <folder>`                                                               | Publish a skill folder whose `SKILL.md` frontmatter names and describes it; publishing the same name again adds a version at the same URL (`--project`, `--to`; `--follow` or `--pin` for a GitHub folder). Works only where the workspace has skills turned on                                                                                                                                                                                                                         |
| `skill get [skill]`                                                                    | Read the skill to follow before writing: with no skill, the default skill of `--project` (else the directory's default project), else your own, else the workspace's; `--name` reads the skill the user named by name or title, `--artifact` the skill a file you update followed, and `--none` records that the user asked for no skill. `data.skill` is null when there is none, and `data.candidates` lists skills you can open. Works only where the workspace has skills turned on |
| `skill file <path>`                                                                    | Read one file of a skill, such as a reference its `SKILL.md` points to (`--skill`, `--project`, `--skill-version`)                                                                                                                                                                                                                                                                                                                                                                      |
| `skill path [skill]`                                                                   | Download a skill version into a local folder, check every file against its hash (downloading again when the folder changed), and print the folder so its scripts run on this machine                                                                                                                                                                                                                                                                                                    |
| `skill default show / set <skill> / clear`                                             | Show the defaults your AI looks through for a project (`--project`) or a post outside a project, and which one applies (`data.effective`); set or clear a project's default skill (`--project`; its managers or a workspace admin) or your own, or the workspace's (`--workspace`; workspace admins)                                                                                                                                                                                    |
| `skill maintainers list / add / remove <skill>`                                        | Show who can update a skill: its owner, its maintainers, and workspace admins; add or remove a maintainer by email or user ID (the owner or a workspace admin; the person must be able to open the skill)                                                                                                                                                                                                                                                                               |
| `skill transfer <skill> --to <email or user ID>`                                       | Hand a skill to another member or bot of its workspace who can open it (the owner or a workspace admin). The previous owner stays a maintainer unless `--no-keep`; the skill's defaults, versions, sharing, and GitHub following stay                                                                                                                                                                                                                                                   |
| `skill restore <skill> --skill-version <n>`                                            | Put an earlier version of a skill back as a new version (its owner, maintainers, or a workspace admin). Every AI that uses the skill reads it from its next request; a skill that follows GitHub is pinned to it (`data.stopped_following`)                                                                                                                                                                                                                                             |
| `skill copy <skill>`                                                                   | Make your own copy of a skill you can open, from its current version: only you can open it (or a project's members, with `--project`), and later versions of the original do not reach it. Copying again returns the same copy (`data.created: false`)                                                                                                                                                                                                                                  |
| `skill list`                                                                           | List the skills you can open, with who can use each, where it is a default, how many files you can open were made with it, and the skill your AI uses when the project you post to has no default (`data.default_chain`). Works only where the workspace has skills turned on                                                                                                                                                                                                           |
| `skill show <skill>`                                                                   | Describe one skill: the instructions to give your AI (`data.asks`), who can use it, where it is a default, and the latest files made with it that you can open (`data.made`)                                                                                                                                                                                                                                                                                                            |
| `ai-tools ensure / install / list / update / remove`                                   | Install or update the bundled usage guide; shared directory aliases are handled once, unmanaged folders are skipped, protected links refused for mutations, and newer installed versions preserved unless forced; Claude user scope follows CLAUDE_CONFIG_DIR (blank values are unavailable)                                                                                                                                                                                            |

Public command paths covered by this reference:

`ai-tools`, `ai-tools ensure`, `ai-tools install`, `ai-tools list`, `ai-tools remove`, `ai-tools update`, `append`, `artifacts`, `artifacts delete`, `artifacts get`, `artifacts list`, `changelog`, `comments`, `comments delete`, `comments edit`, `comments list`, `comments post`, `comments reopen`, `comments resolve`, `config`, `config get`, `config set`, `config unset`, `delete`, `doctor`, `download`, `edit`, `init`, `login`, `logout`, `move`, `open`, `preview`, `preview done`, `preview next`, `preview reply`, `preview start`, `preview stop`, `profiles`, `profiles delete`, `profiles import-token`, `profiles list`, `profiles use`, `projects`, `projects create`, `projects edit`, `projects list`, `resolve`, `share`, `skill`, `skill copy`, `skill default`, `skill file`, `skill get`, `skill init`, `skill list`, `skill maintainers`, `skill path`, `skill publish`, `skill restore`, `skill show`, `skill transfer`, `update`, `whoami`.

`artifacts delete <artifact-id-or-url>` is an alias of top-level `delete`, with the same options and output. Both paths use JSON `command: "delete"` and schema version `2`.

A skill's scripts declare nothing about where they run. AIs without a shell run
any script on the server first, in a sandbox without network access. When
a script needs the network, another package, a command, or a file it was not
given, the server says which, and the AI runs it on the user's machine from the
folder `skill path` gives.

Saved credentials use macOS Keychain, Linux Secret Service, or Windows
Credential Manager. If no native store is available, the explicit
`--allow-plaintext-token-store` fallback writes under the resolved user config
directory with mode `0600` on POSIX systems. It is unavailable on Windows,
where saved profiles require Credential Manager. Run `doctor --json` to inspect
the resolved config home, available native store, and plaintext credential
count.

## Local preview and annotation

A comment can also rewrite the wording. Click a heading or paragraph made only
of text and edit it right on the page: Enter adds, Esc cancels, and Tab moves
to an optional comment. Other elements and selected text show the current
wording in the editor, ready to change. The page returns to its original text
once editing ends. `preview next` returns the change as `rewrite: {original,
proposed}` for the agent to apply to the source file, and `preview history`
keeps it with the batch. The browser never writes the file itself.

Interactive documents stay usable in comment mode: Alt/Option+click operates
links, buttons, checkboxes and slide controls, and a plain click comments. Each
comment remembers the URL screen it was made on (a `#/` or `#!/` route hash, or
a History API path) as `screen`; plain fragments such as `#section` are not
screens. Comments from another
screen are shown as such instead of attaching to a similar element; selecting
one returns to its screen, and one whose screen can no longer be shown needs a
check without being offered for bulk discard. Screens that exist only in script
state, such as an open modal, are not tracked. Firefox ignores Alt+click on a
`<label>`; use the mode switch there. WebKit does not allow the History API in the opaque-origin sandbox.

The editor keeps its text and target during resizing and failed saves. Finish or
cancel the current entry before choosing another target or loading a queued
update. A failed operation can be retried; a lost acknowledgement does not prove
that nothing was saved. If Preview ends, copy any unconfirmed comment from the
surviving page before closing it, then use the displayed restart command.
Never-saved text is not restored from disk after restarting. Oversized element
anchors use UTF-8 SHA-256 with a pair-safe excerpt of at most 16,000 UTF-16 code
units. Candidates containing lone surrogates or U+FFFD cannot hash-attach,
including ambiguous legacy hashes; their comments remain stored and visible as
needs-check. Short raw-text and unambiguous legacy anchors remain supported.

For HTML with unreadable colors on a transparent canvas, the local **Document
background** control offers light (the default) and dark backgrounds. It changes
only the iframe background behind transparent content; authored backgrounds and
colors, browser theme/media detection, Markdown and the shared Web Viewer are
unchanged. It is a manual readability recovery, not automatic theme correction.

`preview <file>` serves one local `.md` or `.html` file at a `127.0.0.1` URL
with the same rendering as the product viewer. It is a local feature: it works
without signing in, and previewing uploads nothing. In the browser, you select
an element or a text range, write a note, and send your notes to the agent as
one explicit batch. Saving the file reloads the page.

```sh
npx --yes @artifactshare/cli preview ./report.html
npx --yes @artifactshare/cli preview next ./report.html --wait 90
npx --yes @artifactshare/cli preview stop ./report.html
```

The first command prints one ready JSON line (`url`, `session`,
`share_origin`, `reused`, and a sanitized `agent` notification projection) and keeps serving; pass `--no-open` to skip opening
the browser. The agent collects submitted batches with `preview next`
(long-polling with `--wait <sec>`; `timed_out` and `session_ended` are normal
results, while `preview_session_not_found` means no session is live), fixes
the file, and reports outcomes by piping
`{"items":[{"thread":...,"generation":...,"outcome":"fixed"|"skipped","note":...}]}`
into `preview done --stdin`. Reporting is idempotent per thread generation.
Only one long-poll may reserve a preview session at a time. The CLI returns
`preview_wait_conflict` to a competing poll; use the existing wait or
retry after it returns. Successful `next` and `done` results include the same
sanitized `agent` projection as the ready result. Submitted comments
stay in the local mode-`0600` store when notification fails or no waiter is
connected, and a later `preview next` retrieves the same batch. Provider
notifications carry only the event kind, preview session id, and batch id;
comment text and anchors are read through `preview next` instead.
When preview starts inside a current Codex session with a valid trusted thread
UUID, the ready and command results report `provider: codex`,
`transport: codex_queue`, and `capability: push`. Submitting a batch queues the
fixed notice to that thread. Queue acceptance remains `queued` until the agent
actually calls `preview next`; if the session has ended, reopen it with
`codex resume` and the saved batch remains available.

Inside Claude Code, the default transport is one background
`preview next --wait 3600` task. The bundled skill checks that Bash exposes
`run_in_background` and that starting the wait returns a task ID. It re-arms
after processing a batch and reporting `preview done`, but does not re-arm a
timed-out wait. Setting `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS` to `1` or
`true` selects manual pickup.

For an Artifact Share-managed Cursor conversation, start the preview with
`npx --yes @artifactshare/cli-preview-cursor <file>`.
The launcher uses the existing Cursor CLI login, creates an ACP session on the
first run, and loads that same session for the workspace after a bridge
restart. Run one managed launcher per workspace. It sends only a fixed
batch-ready prompt to an idle managed session;
the agent reads comments with `preview next`. Keep the launcher attended:
Cursor tool permissions are rejected unless you explicitly approve them in
its terminal. A busy or unavailable session keeps the batch saved. In a normal
Cursor Agent CLI turn, explicitly set `ARTIFACTSHARE_CURSOR_FOREGROUND_WAIT=1`
when starting preview and keep one `preview next --wait 90` command in the
foreground. Ordinary Cursor IDE chats are manual pickup and are never reported
as automatically resumable.

`preview reply --thread <id> --body <text>` adds a reply without changing
thread state, and `preview stop` ends the session while keeping annotations
saved on disk. Sharing a snapshot happens only from the page's own share
dialog, and local annotations are not included in what is shared.

Each submitted batch is also kept as local review history: the comments and
anchors, the document when the batch was sent, and the document at each agent
report. `preview history <file>` lists batches and `--batch <id>` returns one
in full, also after the preview has stopped. `fixed` and `skipped` are the
agent's report, not a person's approval. History stays on this machine.

## Where shared files are delivered

Destination lists include only active projects you can post into. A private project permits its creator, a current workspace owner/admin on the team plan, or a verified contributor/manager. On free and plus, admin status alone does not permit placement in another member’s private project. Viewer access and individual artifact grants do not authorize placement. Human agents remain limited to their fixed approved project. Ordinary workspace bots may select any destination in their administrator-approved set. Both require a verified contributor/manager grant for private projects; publisher credentials cannot select projects.

Posting to a project delivers to the audience defined by that project. With no destination, `share` posts to home. Choose the home audience by purpose:

```sh
npx --yes @artifactshare/cli config set home_audience private --scope user --json
npx --yes @artifactshare/cli config set home_audience workspace --scope repository --json
npx --yes @artifactshare/cli share ./report.html --visibility private --json
npx --yes @artifactshare/cli config get home_audience --scope effective --json
```

Use `--scope repository` only for a policy agreed by all repository participants, and pass `--visibility private|workspace|link` for a one-time home override. For link sharing, pass exactly one of `--link-expires-at <RFC3339 UTC>` or `--no-link-expiry`; omit both to use the workspace default. For project creation, pass `projects create <name> --visibility private|workspace`; persistent project defaults are documented in `projects create --help`. Pass `--no-slack-notify` to suppress the project Slack notification for one post.

edit accepts --visibility private|workspace|project|link. Project visibility requires the artifact to be in a project after the edit; use --project-id <id> in the same request if needed. An explicit --visibility project at home (including --home) is refused without changes. Moving a project-visible artifact home makes it private only when project visibility is not explicitly requested.

Owners can run `edit <target> --retain-versions 24 --json` to keep the latest 24 eligible published versions, or `--retain-versions all` to clear the limit. For files created by or assigned to a publisher client, this counts only published publisher versions (including earlier clients) and keeps every version people added, even when an unrestricted owner changes the setting. Other files keep counting all published versions. The current version is always kept. Setting or lowering the limit immediately deletes older eligible versions and releases their storage. The response includes `retain_versions` and `deleted_versions`. Owners can also change this setting in the file history panel, with confirmation before removing existing versions. Authorized history managers opening a version removed by retention see an explanation and a latest-version link (HTTP 410). Other signed-in readers receive the same 404 as for unknown versions; anonymous app-host requests use the normal link redirect for either ID. Clearing the limit never restores deleted content. Comments and surviving version numbers remain. Unrestricted owner credentials can edit retention; publisher credentials can edit only retention on artifacts their client created or was assigned through the API. Agent credentials cannot change retention. The edit API accepts the same setting as `retain_versions` (a positive integer or `null`) at `POST /api/cli/shareables/:id/edit`.

Link sharing is available on every plan; Team workspaces can turn it off. A workspace policy may allow a finite expiry from 1 to 365 days or no expiration; the initial default is 30 days and the initial maximum is no limit. Share and edit results include the confirmed `link_expires_at` UTC timestamp or `null`. If a link command fails, use `link_sharing_plan_required` as a legacy code (no plan limit applies today), `link_sharing_disabled` to ask the workspace owner or a Team owner or admin to enable the workspace setting, or `link_expiry_invalid` to correct the timestamp or choose `--no-link-expiry` when allowed. Under the default thresholds, `link_publish_rate_limited` means the service observed 20 counted files before a publication in a Free workspace less than 14 days old during its rolling 24-hour window. A file counts once for its most recent change to link visibility, or for creation with link visibility while it remains link-shared. Share with specific people. `error.recovery` indicates `retry_later`; use `error.message` and `error.hint` for when to retry. Retry the link publication later instead of retrying immediately with unchanged input.

For the complete settings reference, `home_audience` is the canonical home key. `default_artifact_visibility` remains a compatibility alias, and `default_project_visibility` is the advanced default for `projects create`. User and repository settings are resolved with repository taking precedence, followed by user and the account-aware product default; home also checks the compatibility alias at each scope. Use `config get home_audience --scope effective --json` to inspect the audience policy. Home without an explicit or configured audience defaults to workspace when the account supports it, otherwise private. Explicit or configured workspace still fails when unavailable; sharing never automatically switches to link. Choose --visibility link deliberately. Config inspection is offline: value workspace with source product_default is an unresolved policy placeholder. Share and preview resolve it against the account. Older servers without workspace.visibility_available retain workspace and its existing rejection. When the server confirms the private fallback, share JSON includes `visibility_source: "product_default_private"` and `visibility_hint`. Keyless `config get --json` returns only `home_audience`; pass an explicit key to read either other setting. These settings only affect new home posts and project creation; update, edit, Web, and MCP defaults are unchanged.

## For AI agents

For first-time setup in a project, start here:

```sh
npx --yes @artifactshare/cli init --json
```

`init` detects Claude Code, Codex, or Cursor in the working directory (and Claude Code at its resolved user root when CLAUDE_CONFIG_DIR is nonblank), installs or updates the bundled skill in user scope, and reports the next steps (sign in, then share). With no agent detected, it installs user-scope Codex, Claude Code, and Cursor skills. Cursor project scope is not auto-installed; use `ai-tools install --tool cursor --scope project`. Existing project-scope skills are not modified, except managed legacy Cursor rules migrate to .cursor/skills/artifactshare/. Add `--dry-run` to preview without writing.

When an agent receives an Artifact Share URL instead, start with `open`:

```sh
npx --yes @artifactshare/cli open <artifact-id-or-url> --json
```

This installs or updates the local skill first, then reads single-file artifacts. Static sites and multi-file artifacts return a `download` next command.

Claude Code user skills use CLAUDE_CONFIG_DIR when set, otherwise ~/.claude. Relative values resolve against the CLI working directory without tilde expansion; surrounding spaces are preserved. Empty or whitespace-only values disable Claude user-scope writes: automatic setup skips them. Mutations explicitly selecting --tool claude --scope user fail with validation_failed. With --tool claude and no --scope, ai-tools update and ai-tools remove process the project target and report the user target as skipped. Set CLAUDE_CONFIG_DIR to a non-empty path or unset it to use ~/.claude. ai-tools list and doctor report unavailable targets with path: null and the recovery hint. When CLAUDE_CONFIG_DIR is set to a nonblank value, an existing resolved root also detects Claude Code for automatic setup. Old ~/.claude skills are left untouched; project scope, Codex and Cursor paths are unchanged. The skill file is `<root>/skills/artifactshare/SKILL.md`. The variable must reach the CLI process; settings confined to another launcher are not visible.

To target a specific tool manually, use `ai-tools install --tool <codex|claude|cursor|antigravity> [--scope project|user]`; project scope is opt-in for team commits. `ai-tools ensure --tool auto` is the same user-scope detection `init` and `open` use (omit `--scope` or pass `--scope user`; `--scope project` fails). Regular successful commands also update outdated managed user-scope Codex, Claude Code, and Cursor skills when they are already installed, but do not create a missing Cursor user-scope skill.

Antigravity reads the same `.agents/skills` folders as Codex. `--tool antigravity` therefore writes the Codex target and reports `tool: "codex"`. When another agent is detected and Antigravity is set up in the home directory (`~/.gemini/config`, `~/.gemini/antigravity`, or `~/.gemini/antigravity-cli`), automatic setup also installs `~/.agents/skills`.

Comment deletion is permanent. Use `comments delete <target> --thread-id <id> --message-id <id> --json` for one message, or omit `--message-id` only when deleting the whole thread.

All commands emit stable JSON when run non-interactively, piped, or with `--json`: success on stdout as `{ "schema_version": 2, "ok": true, "command": ..., "data": ... }`, failures on stderr as `{ "schema_version": 2, "ok": false, "command": ..., "error": ... }` with exit code 1. The `error` object carries a machine-readable `code`, a `hint`, and a structured `recovery` field (for example `{ "kind": "run_command", ... }`), so agents and scripts can branch and recover without parsing prose.

```sh
npx --yes @artifactshare/cli share ./dist --json
```

Quote paths and free-form text before passing them through a shell. Artifact Share route files and user files can contain `$`, spaces, or glob characters, so prefer single quotes such as `'apps/web/app/routes/a.$id/index.tsx'` and `--body 'Looks good'`.

## Links

- Setup guide for AI tools and terminals: https://artifactshare.com/connect
- Public updates (Web, CLI, Agent, MCP): https://artifactshare.com/updates
- Artifact Share: https://artifactshare.com

## License

The npm package through version 0.9.0 is licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). From version 0.10.0 onward, `@artifactshare/cli` is covered by the [source-available license](LICENSE). Version 0.10.0 was intentionally not published; version 0.10.1 is the first npm release under the new license.

### Images in Markdown

`share` and `update` send the PNG, JPEG, GIF, and WebP files that a Markdown file refers to by a relative path, such as `![Chart](images/chart.png)`, when they sit in its folder or below. Symbolic links, hidden files, and paths outside the folder are not read. The limits are 50 images, 10 MiB each, and 25 MiB together with the text. After an update, an image stays as long as the text keeps its path, even when the file is no longer on your machine.

`data.images.sent` lists the paths that were sent. `data.images.missing` lists the referenced images Artifact Share does not have, each with a `reason` (`not_found`, `not_allowed`, `unsupported_type`, `too_large`, `too_many`, `unreadable`, or `not_sent`); the command still succeeds and also prints an `images_missing` warning on stderr. `append` sends no images, so use `update` when the added text needs a new one. `download` saves a Markdown artifact with its images, and `preview` shows them.

### Version labels

Successful update API responses include `number`, a positive integer matching the
Viewer’s `v{number}` for the created version. CLI JSON exposes it as
`data.version.number`, with or without a label. Older server responses may omit
`number`; the CLI accepts them and omits `data.version.number`.

The optional `--label <label>` option on `npx --yes @artifactshare/cli update <target> <path>`
attaches an immutable note to the new version of an HTML file, Markdown file, or static-site
bundle. Labels are normalized to Unicode NFC, then leading and trailing Unicode
space separators (Zs) are trimmed. Internal spacing and case are preserved.
The result must contain 1–80 Unicode code points (not bytes or UTF-16 units).
Letters, marks, numbers, punctuation, symbols, space separators, and U+200D
(joined emoji) are allowed. Empty values, tabs, newlines, controls, bidi formatting
controls, and unpaired surrogates are rejected; labels are never truncated.
CLI validation happens before authentication or upload. For a value beginning
with a known flag, use `--label=--text` to pass it explicitly.

The update API accepts one optional `label` query parameter on
`POST /api/shareables/:id/versions`, including `artifact_kind=static_site` uploads.
Invalid or repeated labels return HTTP 400 `validation-failed` before upload work.
Omission stores NULL and never inherits a prior label. Successful update API responses include `label`, and CLI JSON includes
`data.version.label`: the normalized, stored label or `null` when omitted.
Existing unlabeled rows are unchanged. Authorized history at
`GET /api/cli/artifacts/:id?include=versions` includes `label` only when present;
`artifacts get <target> --include versions --json` preserves it. The viewer's
version menu and full history show the label as plain text.
`GET /api/shareables/:id/versions` remains a current-version lookup.
Labels are update-only: initial uploads, `share --key`, `append`, preview,
and MCP update inputs do not accept them.

### Quoted comment positions

Quoted comments are resolved in the viewer using the exact quote and surrounding context, never the nearest repeated words. `--quote-before` and `--quote-after` accept up to 400 characters per side; preserve spaces next to the quote. Creation does not search the artifact. Optional `anchor.position_state` is `unchecked` until that version is viewed, then `attached` or `needs-check`. Only `attached` maps to `anchor.state: attached`; both other states map to `orphaned`. Older responses may omit `position_state`. Local preview uses the same strict resolution on every reload and preserves the original quote when its position needs checking.

Older comments may have lost spaces at the edges of their saved context. The viewer tries those boundary spaces only and attaches only at one unique position. It cannot reconstruct missing separators inside old context (for example, `ab` saved across list items now measured as `a b`); those comments need a position check.

### API-only static-site inheritance

`POST /api/shareables/:id/versions?artifact_kind=static_site` accepts one
`base_version` and repeated `delete_path` query parameters. For example,
`?artifact_kind=static_site&base_version=v1&delete_path=data/old.parquet&delete_path=old.js`
with multipart `file` parts for `data/a.parquet` replaces that data file, removes
the two listed paths, and inherits all other files without copying their objects.
The base must be the current published version; a stale base returns HTTP 409
`version_conflict`. It also supplies the expected version for agent credentials.
If `expected_version` is supplied, it must equal the base (otherwise HTTP 400
`validation-failed`). Neither parameter changes write permissions.

Deletion paths use the same normalization and validation as uploaded paths.
Sending and deleting the same path is invalid. A case-only addition requires
explicitly deleting the old spelling. An absent deletion path is harmless.
A base permits zero sent files, provided the resulting manifest still includes
`index.html` or `index.md`. Entrypoint precedence, file-count, total-size, and
case-collision checks apply to the complete resulting manifest. Without a base,
the existing full replacement behavior applies. Empty or repeated bases,
deletion without a base, and inheritance parameters on other artifact kinds
return HTTP 400 `validation-failed`.

Version size is the logical sum of that version's files. Workspace quota counts
physical objects once across retained versions; only sent files add bytes.
Pruning keeps objects referenced by remaining versions. Version URLs retain
immutable manifests. This is a REST API feature: there are no CLI `update`
flags or MCP inputs for inheritance.

### Publisher device credentials (API only)

Publisher version appends return a stable app /a/:id shareUrl for HTML, Markdown and static sites, independent of current visibility. Opening it uses normal viewer authorization and host routing; human update URLs retain their existing visibility behavior.

Versions added with publisher credentials are scheduled updates: content and live viewers refresh, but list order, feeds, unread indicators, and human update labels do not change. Browser history marks Scheduled update without exposing client names. API `updated_at` remains the actual mutation time; internal `activity_at` controls human activity ordering. Initial creation and versions published through other credentials keep their existing behavior.

The device API accepts `preset: "publisher"` with a required `device_name`.
Names are trimmed, NFC-normalized, case-sensitive, and limited to 1–100 Unicode
letters, marks, numbers, ASCII spaces, or `._-()`. The browser approver explicitly
creates a new client or continues one of their existing clients in that workspace.
Names cannot be edited on the approval screen: if a name already exists, continue
that client or request login again with a different name. Only explicit continuation
restores access to earlier files; `device_id` never selects a client.

A publisher can create private HTML, Markdown, or static-site artifacts in the
approver's home. Static sites use `POST /api/shareables/uploads?artifact_kind=static_site`.
It can manage only artifacts created by or assigned to its client, still owned by
that approver in the same workspace, including after the owner shares or moves them.
Single-file versions require `expected_version`. Static-site versions accept
`artifact_kind=static_site` with either `expected_version` for replacement or
`base_version` for changed-files uploads and repeated `delete_path` removals.
The base must be current. Version uploads preserve audience, location and retention.

On artifacts created by or assigned to a publisher client, retention counts only published versions added with publisher credentials, including earlier clients, and keeps every other version. This also applies to unrestricted owner edits. The newest N publisher versions and every current version are kept; drafts do not count. Unmanaged artifacts continue to count all published versions.

The exact `GET /api/cli/artifacts/:id/download` returns raw source bytes for
single files and a JSON manifest with version id, paths and SHA-256 hashes for
static sites. Individual `download/*` requests are denied. `GET /api/cli/artifacts/:id`
includes visibility; static-site readback contains metadata only. No `include`
expansions are allowed. `DELETE /api/cli/artifacts/:id` deletes the artifact.
POST or PATCH `/api/cli/shareables/:id/edit` accepts only `retain_versions`, a
positive integer or null. Setting a limit prunes older versions immediately;
clearing it never restores deleted content. Other presets remain POST-only.

The owner can assign an existing artifact using an unrestricted credential or
browser session: `POST /api/cli/artifacts/:id/adopt` with
`{"publisher_client_id":"client1"}`. Obtain the verified client id from whoami or
doctor. Assignment replaces the previous client's access and is audited even when
repeated; historical creation attribution stays unchanged. Publisher credentials
cannot adopt. There is no adoption UI or CLI command.

Other clients' artifacts, list, resolve, comments, audience/title/expiry edits,
move, projects, append and upsert remain denied. Existing presets' download and
readback responses are unchanged. CLI publisher login/resume and publishing/download
workflows remain unsupported; use the API. Credentials retain their client across
rotation and can be revoked from Settings → CLI sessions.

## Comment windows and posting limits

Text-anchor JSON may include `quote_before` and `quote_after`: the saved rendered
text on either side, with whitespace collapsed and adjacent spaces retained.
When searching HTML source, remove tags and collapse whitespace first. An empty
side from a viewer selection denotes the start or end of the document; for an
agent-created comment it means that side was not supplied. `version_id` names
the version where the comment originated, or is null if that version was deleted.
The attachment fields describe the displayed version instead: `unchecked`
means no browser has inspected that version, and `needs-check` means it has been
opened but the position could not be uniquely located. Viewer selections also
carry `ambiguous_at_creation` (including false), describing ambiguity at creation,
not attachment today. Agent and legacy anchors omit that key. Older servers may
omit all these additional fields. Artifact-level anchors are unchanged.

Text anchors also return `target_path`, the page the text is on. Single-file
artifacts return their entry page. On a multi-file site it is the file path
(for example `/docs/setup.html`), or for a single-page app the route path
(`/settings`) plus a hash route that starts with `#/` or `#!/`
(`/index.html#/billing`). Other fragments, such as `#intro`, are in-page anchors
and are not part of the path. Agents cannot post quoted-text comments on
multi-file sites; post whole-artifact comments there.

PDF comments that readers post from the comment panel carry the page that was
open. Their anchor keeps `kind: "artifact"` (with `quoted_text` and `state`
null) and adds `page_number`, plus `version_id` and `version_number` for the
version it was posted on. Both are null once that version is deleted, and
`version_number` is null for a version without a number. Other whole-artifact
anchors omit all three. Agents cannot post page comments.

`comments list <target> --json` returns at most 50 threads, open first. Each
thread contains its current first message and latest three replies, plus
`message_count`, `reply_count` and `older_cursor`. These are partial histories.
Use `comments list <target> --thread-id <id> --before <older_cursor> --limit 50
--json` for older replies. Repeat with the returned cursor until it is null;
merge by message ID and display in `(created_at, message_id)` order. Each page
also includes the current first message. Cursors remain usable after their
boundary message is deleted. `--around-message-id <id>` selects a bounded page
containing a message; do not combine it with `--before`.

A thread holds 500 currently stored messages, including its first message.
`thread_capacity` means start a new thread. Existing excess messages are kept;
deletions can restore space. Deleting the first message promotes the next
earliest message; deleting the last removes the thread and anchor. Resolved
threads still refuse replies.

Creation and replies share 20 admissions per authenticated user and artifact
per fixed UTC minute across browser, CLI, MCP and API tokens. Adjacent minute
boundaries can admit 40 posts within a sliding 60 seconds. `rate_limited`
includes `retry_after_seconds` and UTC `retry_at`; HTTP also sends `Retry-After`.
Keep unsent content and retry after that time. Invalid requests, capacity refusals
and closed-thread refusals observed before admission consume nothing. Rate
refusals do not increment the counter; quota storage failures refuse the post.
Once admitted, commit failures and status/version/capacity races consume the admission without a
refund. Edits, deletions, resolve/reopen and anchor reports consume nothing.
Mutation readback contains only the affected thread window and changed message.
`refresh_required: true` means the write committed but advisory readback failed:
read that thread by ID; do not replay the write automatically.

## Local upload boundaries

`share`, `append`, and `update` validate and read local content before credential
resolution or refresh, project lookup, or upload. Authentication retries reuse the
verified bytes; they do not reopen source paths. Append still accepts only a
nonempty UTF-8 file, and checks emptiness after the verified read.

Every literal `..` component is rejected, including absolute paths and Windows
separator or drive-relative forms. Pass a direct absolute path instead. Relative
paths stay within the physical current directory: each component is inspected
with `lstat`, links are rejected, and device/inode identity determines containment.
Case, Unicode normalization, trailing dot/space aliases, and a current directory
reached through an alias work when the filesystem resolves them to the same file.
Absolute paths (including Windows `C:report.html` and `D:report.html`, resolved by
the platform) trust their parents, but the selection itself must not be a link.
To select a link target, copy it into the selection or pass its absolute path.

Selected trees reject included symlinks, junctions, app execution aliases, dangling
links, and special files. Names starting with `.`, `__MACOSX`, `node_modules`,
`.git`, `.artifactshare`, `.turbo`, `.DS_Store`, `Thumbs.db`, and `desktop.ini` are
excluded before inspection. `build` and `dist` remain included. Remaining entries
are classified with `lstat`, not directory-entry link flags; cloud placeholders
serving their own content remain supported when stable identities are available.
Each included entry's physical parent must have the identity of the directory
it was reached from, catching redirects that `lstat` reports as ordinary
directories. Physical paths are resolved once per entry; repeated parent-chain
checks use `lstat` identities. This comparison uses device/inode identity, not
canonical path spelling. Absolute selections still trust their parent paths.

On POSIX, files are opened once with `O_NOFOLLOW` and `O_NONBLOCK` where available.
Nonblocking opens prevent a replacement FIFO from stalling before the handle
is checked to be a regular file. On Windows,
`lstat` link rejection and the same handle identity checks protect reads without
requiring POSIX no-follow support. Both compare handle device, inode, mode, and
size against the recorded file and recheck parent identities before/after entry
inspection, around opening, and after reading. Missing stable identities or an
available no-follow guarantee that cannot be provided fail closed. Device zero
alone is allowed. ctime and mtime are not compared: cloud hydration may change
ctime. Same-identity, same-size in-place edits are not detected. Node has no
directory-relative `openat`, so a transient swap-and-restore entirely between
checks cannot always be detected.

Boundary errors use `validation_failed`, name the offending `details.path`
(descendants are relative to the selection), and provide `details.reason`:

| Reason                  | Recovery                                                                  |
| ----------------------- | ------------------------------------------------------------------------- |
| `parent_traversal`      | Pass a direct absolute path without `..`.                                 |
| `link`                  | Copy into the selection or pass the target by absolute path.              |
| `outside_cwd`           | Pass an absolute path.                                                    |
| `not_found`             | Check the path.                                                           |
| `changed`               | Retry after the selection stops changing (`retry_later`).                 |
| `unsupported_guarantee` | Use a filesystem providing the named stable identity/no-follow guarantee. |
| `invalid_type`          | Select a regular file or directory.                                       |

Other filesystem failures, including EACCES, EMFILE, EIO, and EPERM, use
`upload_read_failed` with `details.errno` and `retry_later`. Check availability and
permissions, then retry. Raw exceptions remain internal; errors never include
credentials or file contents. Empty included directories report
“Directory has no shareable files.”

### Local download and init writes

Download artifact IDs must match `^[a-z0-9]{10}$`. Invalid, duplicate, or
case-colliding IDs in any list page or previous `index.json` are fatal before
writes. Single-download targets and manifest identities must agree.

Output parents may be links; their resolved directory identities are rechecked.
Linked output roots, indexes, and listed artifact trees are refused,
even with `--force`. Recorded directory identities are checked again before
writes and cleanup. Project preflight inspects every listed artifact tree,
including unchanged versions, and `index.json`; unrelated content is not walked.
Network failures and invalid manifest paths, bodies, or identities are recorded per artifact. Every boundary
violation stops further publication, including later artifacts and the final index.
Artifact IDs with surrounding whitespace are rejected, not trimmed, including
single-download targets. Remove the whitespace before retrying. Share URLs use
the usual URL-to-ID resolution; list and index IDs are never normalized.

Replacements do not merge stale files. Staging and backups share one private
directory inside the output root for project downloads, or in its parent for
single downloads. This keeps project publication on the output filesystem.
Displaced originals and previous indexes
remain there after success and are reported in `data.backup_paths` and human
output. Inspect those paths before manual cleanup. Failed recovery also names
retained paths in the error. Cleanup removes only CLI-created temporary entries
and never removes a container holding originals. Files use exclusive creation
and indexes use temporary-file publication.
Manifest path conflict checks fold case on macOS and Windows; Linux keeps
case-distinct names. New downloaded files, config files, and Git excludes use
the default file mode masked by the umask. Replaced config and exclude files
preserve their existing permission bits.
Identity checks detect observed swaps at operation checkpoints; Node path-based
operations cannot guarantee atomic confinement against arbitrary concurrent changes.

`init --profile` / `init --project-id` preserve unknown local config keys and
refuse linked or changed `.artifactshare` / `config.local.json` paths. Only a
real repository `.git` directory without redirect metadata or linked `info` /
`exclude` is eligible for an exclude update. Worktrees and submodules still save
config and return `git_exclude_warning` with the path and exact line to add
manually. Running `init` without config arguments still installs user-scope skills.

Upload aliases use the stored filename for artifact kind, multipart name, and
content type. An enumerated entry disappearing is `changed` (retry); a relative
path through a regular file is `not_found` (correct the path). `share --help`
and `append --help` list all upload boundary reasons and fixes.

### Local preview isolation

Local HTML and Markdown previews run scripts inside a frame with `sandbox="allow-scripts"`. Preview isolation cannot be disabled. `localStorage`, IndexedDB, and other same-origin features are unavailable; the review shell always shows this restriction. Reporter observations are bounded, document-scoped display data. Saving or submitting feedback requires an explicit action in the review shell.

Local preview and share-dialog HTTP routes still lack per-session authentication. Loopback binding, Host checks and fixed mutation headers do not authenticate other local clients. Do not treat knowledge of the local port as an access-control boundary. Session authentication and private browser launchers are deferred; the existing ready `url` and `--no-open` behavior are unchanged.

Skills are installed as folders: `.claude/skills/artifactshare/`, `.agents/skills/artifactshare/`, and `.cursor/skills/artifactshare/` at project or user scope (Claude user scope honors CLAUDE_CONFIG_DIR). Each folder contains SKILL.md and the bundled references tree. `.artifactshare-managed.json` records owned paths and SHA-256 hashes. Updates repair missing owned files and retire unchanged owned files. User additions and hash-detected edits, including retained bundled paths, are preserved unless an explicit force operation authorizes replacement. Use `ai-tools update --force` to replace edited managed files. Unowned path collisions require explicit `ai-tools install --force`; `ai-tools update --force` never takes over an unmanaged entry. Invalid ownership metadata requires inspection before reinstalling.

Writes stage files in a private directory, replace references, retire owned files, commit the manifest, then replace SKILL.md last. Readers may briefly see mixed references during this bounded operation. Interrupted manifest/version mismatches are conflicts. Removal deletes only owned files and prunes empty directories.

`ai-tools list --json` and `doctor --json` retain entry-file `path` and add `folder_path`, `complete`, `current`, `older_version`, sorted `missing_files`, `different_files`, `modified_files`, and `ownership_manifest` (valid/absent/invalid). Missing/different paths compare the current bundle; modified paths compare installed manifest hashes. Complete means every bundled file is regular. Current also requires matching managed version, bytes, and a valid manifest. Missing folders report all bundled paths missing; unavailable targets have null folder paths, false booleans and empty arrays. Unverified ownership has an empty modified list. Existing update_available retains version comparison semantics.

Project Cursor targets also report `legacy_rule` with path, present, managed, coexistence and hint. Managed `.cursor/rules/artifactshare.mdc` files migrate only after the skill folder succeeds, including during automatic setup/update. This is the only project-scope automatic migration; a user-owned rule never authorizes installation. User-owned rules remain with inspection/manual-removal guidance. Actions add folder_path and optional legacy_rule action (removed/would_remove/kept_unmanaged/remove_failed). Dry runs do not write; failed cleanup includes retry guidance. Project removal handles both managed forms.

Skill folders and their configured ancestors may be directory symlinks. The CLI resolves the folder with realpath and handles each shared destination once, in Codex, Claude, Cursor order (project before user); the first selected alias supplies the legacy fields. JSON target rows include `aliases` (tool, scope, path, folder_path) and `resolved_folder_path`. Explicit filters include only selected aliases. User-added links outside bundled, manifest-listed, pending-intent-listed and reserved CLI paths are ignored without following them; doctor and ai-tools list report their sorted folder-relative paths in `user_links`. For managed folders and forced installs, links at protected paths, including SKILL.md, references and CLI metadata, are refused even with force. Folders without ownership records or a managed skill or legacy rule remain unmanaged: update and remove report `skipped_unmanaged`, even with SKILL.md or references links. List and doctor report them as unmanaged without reading link referents. Replace the named link with a regular file or directory or remove it before retrying. A missing skill beneath a dangling ancestor is reported as not installed, with the broken ancestor path, and does not block other targets. Link and layout conflicts provide repair hints without a force command. Removal preserves configured links, ignored user links and their containing directory.

Without tool filters, update/remove continue healthy targets after a conflict. Partial failures keep the `ok: true` stdout envelope with `data.targets`, report `action: "failed"`, `code: "skill_update_conflict"` and `hint` for the failed target, and exit with status 1. Explicit unsafe target selections retain the `ok: false` error envelope.

When a newer CLI installed the managed version, list/doctor report `update_available: false` and a `hint` containing "A newer CLI installed", with no update recommendation. Unforced ai-tools install and ai-tools update preserve the entire target, including temporary files and legacy rules. Explicit `--force` permits a downgrade, reported with both versions in `hint`; `--dry-run --force` reports the same intent without writing. Protected links and newer pending intents still refuse force.

Writes prefer a private sibling `.artifactshare-staging-<uuid>` directory. If the parent is not writable or a commit crosses filesystems, the CLI stages inside the skill folder instead and still commits files by rename. Real install, update, ensure and automatic updates clean reserved staging directories and exact UUID-shaped `.artifactshare-<uuid>.tmp` regular files only when their modification times are more than ten minutes old before checking conflicts, including no-op selections except newer installed versions skipped by ai-tools install or ai-tools update. Diagnostics and dry runs never clean files. Unrelated names and symlink referents are never deleted. Failed writes roll back committed paths and remove staging; interrupted processes leave debris for the next mutation.

## Read the source of an earlier version

Use `artifacts get <target> --version <version-id> --json`, or MCP
`get_artifact` with `version_id`, to read a published single-file version you
can access. There is no age limit. Omitting the parameter reads current content.
Only `artifacts get` accepts a value for `--version`; `-v` still prints the CLI
package version, as do root `--version` and root `-v`.
The returned `version_id` and `format` describe the source actually read.
Repeat the same selection with `offset` / `--offset` set to `next_offset` until
`truncated` is false. Static sites are unsupported; publisher credentials reject
version selection.

For an orphaned text comment, pass its non-null `anchor.version_id` to inspect
what the commenter saw. A null anchor id cannot select the original source.
Retention removal returns `version_removed` in CLI output or `version-removed`
in MCP/API (HTTP 410); omit the selection to inspect current content. Unknown, foreign, or
unpublished ids return not-found. Before updating, read again without a
version selection and use that current id for `--expected-version`.

Keyed `share` resends preserve visibility. A different explicit `--visibility` fails before a version is created, with an `edit <id> --visibility <value> --json` recovery command. The same value or no flag resends normally. Home normalizes `project` to `private` for comparison, matching creation.

Use `artifacts get <id> --json` to check `data.visibility` and `data.title` for HTML/Markdown artifacts. These describe the current artifact even when reading historical source.

## Retained versions and logical storage

Run `artifacts versions <target> --json` for HTML, Markdown, or static sites. Each entry includes `version_id`, `created_at`, `size_bytes`, and `is_current`, plus available labels and creator metadata. Pages contain up to 50 entries, newest first. While `has_more` is true, pass `next_cursor` as `--cursor`; an invalid or wrong-artifact cursor requires restarting without it. Publication or pruning between pages is not a snapshot.

For human and agent credentials, updated servers return `retain_versions` (null means unlimited), `version_count`, and `total_size_bytes` in `artifacts get`, legacy `artifacts list` rows (without search filters), and history pages. Human search rows also include these fields; restricted agent and bot search rows omit all three. Counts and byte totals cover versions the caller can list, independently of the history page or source `--version`. Static-site history and totals include only published versions with a publication timestamp for every caller, including owners. Publisher credentials do not receive `version_count` or `total_size_bytes` and cannot list artifacts or read history. Publisher-created static-site versions may have a null `creator`. Static-site bytes sum all files in each version, including inherited files. Reused files count in each version. These are logical bytes, not physical storage, billing, or proof of object cleanup. Publisher-managed histories may exceed the policy because human-created and current versions are protected. Combine list pages and compare `total_size_bytes` client-side to find the largest artifacts.

Static-site `artifacts get` now succeeds with metadata only, without `content` or `format`; `--include`, `--version`, and `--offset` remain unsupported for sites. Updated CLI get explicitly requests metadata. Released source-only clients retain unsupported-kind, so open still suggests download. Publisher credentials can read their scoped current metadata and, for sites, retain_versions, without version counts or total sizes but cannot list history or use `get --include versions`. Existing human/agent access rules apply; unreadable artifacts return `target_not_found` (API 404), with failure JSON on stderr, empty stdout, and exit 1. Shared viewers retain history access with creator email redaction. All shared flags and supported target URL forms work with `artifacts versions`.

## Full-text search

Use `artifacts list --q <text>` (MCP: `list_artifacts` with `q`) to search body text and titles. `query` / `--query` matches titles only; combining it with full-text, owner, or period filters returns `validation_failed`. API `q: ""` browses discoverable files; the CLI requires nonblank `--q`, or omit it for owner/period browsing.

Filter by repeatable `--owner-user-ids` (MCP array `owner_user_ids`, user IDs, not email addresses), `--project-id` / `project_id`, or `--home` / empty `project_id`. Periods require `--date-field updated|viewed` (`date_field`) and either `--days 7|30|90` or ISO `--from` / `--to`. Date-only upper bounds include that UTC day; timestamp upper bounds are exclusive.

Search returns up to 50 grouped representatives per page, excerpts, `group_size` and `group_size_relation`, and `total` matching groups capped at 1000. `eq` means exact; `gte` means a lower bound. Group sizes count allowed matching documents with the same normalized title across the search, not just this page. Repeat normalized filters with `next_cursor`; restart without cursor after changing filters or credentials. Relative periods stay anchored to the first page.

Human CLI and MCP OAuth use person discovery. Restricted agents and bots search only its intersection with their readable project range; search omits their version/retention summaries. Publisher and bootstrap credentials cannot list/search. MCP OAuth does not accept bots.

Rephrase the query and search again before concluding that nothing exists.
A completed zero-result search succeeds with this `search_hint`; errors and capacity failures are not empty results. Retry with fewer or different words before concluding absence. For a query with two or more normalized terms and no matches for all terms, search automatically retries for any of the terms. No additional flag or OR syntax is needed. Results from this fallback carry the hint: "No documents matched all query terms. These results match any of the terms. Rephrase the query and search again." If search fails because search capacity was exceeded (the CLI reports `service_error` with `details.api_code` `search_capacity_exceeded`; the API answers HTTP 503), narrow the query or filters and search again; this error is not a zero-result search.

Full-text search shares 1,000 requests per authenticated actor per UTC day across all plans and clients. HTTP 429 and CLI JSON use `search_daily_limit_exceeded`; CLI `error.details.retry_at` is the exact UTC ISO reset, and `retry_after_seconds` mirrors HTTP `Retry-After`. Wait until reset before searching again. Title-only listing is unaffected.
