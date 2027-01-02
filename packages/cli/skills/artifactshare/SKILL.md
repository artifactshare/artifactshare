---
name: artifactshare
description: Share, publish, upload, host, update, open, or read back existing files and Artifact Share URLs; or show a local file in the browser for review before sharing. Use when the user wants a browser link for an HTML/Markdown report, PDF, MP4 video, folder, static site, or generated file; wants to update the same URL; wants to look at, check, preview, or comment on a file you just generated before it is shared; says Artifact Share, artifactshare, or contextual "as"; or asks to read comments from a shared URL.
---

<!-- artifactshare-skill
version: 88
managed: true
-->

# Artifact Share CLI

Artifact Share is for the last step after a file already exists: share,
publish, upload, or host HTML pages, Markdown documents, PDFs, MP4 videos,
folders, and static sites; return a browser link; update the same URL; open or read back an
Artifact Share URL; and read or post comments. The CLI is designed for agents:
every command supports `--json` with a stable contract.

Use this skill for Artifact Share, artifactshare, and contextual "as" requests.
Japanese requests such as `as でアップして` or `as に上げて` are strong
Artifact Share intents. In English, treat "as" as a user shorthand only when
the surrounding request is about sharing, publishing, updating, opening, or
reading a shared URL; bare English "as" alone is not an Artifact Share trigger.

Do not use this skill just because the user says "artifact". Claude Artifact is
for creating or designing an artifact inside the chat. Artifact Share is for
sharing, updating, opening, or reading back existing files, folders, static
sites, and Artifact Share URLs.

Run commands with `npx --yes @artifactshare/cli`. When unsure about a
command or flag, run `npx --yes @artifactshare/cli <command> --help` first.

Honor an explicit user request to use CLI or MCP before selecting the default
below. Use the CLI when a coding agent can access a user-controlled workspace,
install the CLI package, and reach Artifact Share, even when MCP tools are also
available. Use remote MCP for source text in chat or a temporary sandbox when
CLI network access is unavailable or uncertain; a temporary file alone is not
enough to try `npx`. MCP OAuth is not CLI authentication: follow the CLI
`auth_required` recovery for first setup, then reuse the saved CLI profile.

When passing paths or free-form text through a shell, quote them. Paths may
contain `$`, spaces, `*`, or `?`; use single quotes such as
`'apps/web/app/routes/a.$id/index.tsx'` so the shell does not expand them.

## Output contract

- Always pass `--json`. Success prints
  `{"schema_version":2,"ok":true,"command":...,"data":...}` to stdout; failure
  prints `{"schema_version":2,"ok":false,"error":...}` to stderr with exit
  code 1.
- On failure, read `error.code`, `error.hint`, and `error.recovery`.
  `recovery.kind` is one of `change_input`, `run_command`, `retry_later`,
  `ask_human`, `report_issue`. When `error.requires_human` is true, report to
  the user instead of retrying.

Workspace administrators can approve multiple destination projects for an ordinary bot in Settings → Bots. Keep the existing primary for old clients, and select another approved destination with `--project-id`. Existing imported credentials and sessions use the live approved set; no reimport is needed. `projects list` lists publishable approvals and `doctor` adds `approved_project_ids` and live `publishable_project_ids` while keeping `project_id` as primary. An approved default that is archived or has lost its private contributor grant reports `agent_destination_unavailable` with destination and upload readiness false; authentication remains valid. Older servers may omit the live array, in which case doctor retains approval-based diagnostics; without either array it uses the singular primary. `whoami` keeps its existing response and does not expose bot approvals. Human agent approvals remain limited to one project. For reports intended only for a private project audience, explicitly pass `--visibility project`: the destination alone does not prevent workspace-visible posts. Removing an approval revokes posting but retains project audience grants and their quota usage until an administrator removes them through project membership management.

## First-time setup

`npx --yes @artifactshare/cli init --json` detects the agent, installs or updates
this skill, and reports the next steps (sign in, then share). When you receive
a share URL instead, start with `open <artifact-id-or-url> --json`. It ensures
this skill is installed or updated, then reads single-file artifacts or returns
a `download` next command for static sites, multi-file artifacts, PDFs, and
videos.

For attended setup, run `login --profile <name> --json` and ask the user to
approve the browser request. Add `--preset agent` only when the user wants to
limit the credential to one project. Check `whoami --json` or `doctor --json`;
follow `auth_required` recovery.

Read [authentication, profiles and skills](references/authentication-profiles-skills.md)
when choosing credentials, importing tokens, changing profiles, or managing installations.

## Skills to follow before writing

Where a workspace has skills turned on, a project, or the user, can have a
default skill: instructions for writing documents there. Before writing a
document you will share, run `skill get --project <destination> --json` and
follow `data.skill.skill_md`. Without `--project`, it reads the directory's
default project's skill, else the user's own, else the workspace's. When
`data.skill` is null or the command fails with `feature_disabled`, write as
usual.

- When the user names a skill, run `skill get --name "<name or title>" --json`
  instead; it is used as it is, without asking to rewrite with the default.
  `data.name_match` `none` or `many` means no skill or several matched: ask the
  user which of `data.candidates` to use.
- When updating a file, run `skill get --artifact <file-id> --json`: it reads
  the skill the file's latest version followed, so the update stays on it.
- When the user says to write without a skill, run `skill get --none --json`
  and write without one.
- When you share, update, or append what you wrote with a skill, pass
  `--skill <data.skill.id>`. Without it, the file is tied to the skill read
  last, which is wrong when you read others in between.
- When the user asks which skills there are or which one their AI uses, run
  `skill list --json`; `data.default_chain` names the skill used when the
  project has no default. `skill show <skill> --json` describes one skill.
  A skill's `url` is its page in the skills menu (`/skills/<id>`): give the
  user that URL. A skill is not a file, so do not `open` or `download` it.
- When the user wants to make a new skill, run `skill init <name>` to create a
  folder with a `SKILL.md` to fill in, then `skill publish <folder> --json`.

- Read only the reference files SKILL.md asks for:
  `skill file <path> --skill <data.skill.id> --json`.
- To run a script the skill names, run `skill path <data.skill.id> --json` and
  run it from `data.path` on this machine. `skill_not_approved` means the skill
  comes from another workspace: continue without the script.

## Share

Use `share` for new files. Use `update` to replace an existing artifact. Use
`append` to add a non-empty UTF-8 file exactly as-is to a single-file artifact;
Markdown is appended at source end, while HTML is inserted before an ASCII
case-insensitive `</body>` when present, or at source end otherwise. It adds no
newline or separator and does not support sites, PDFs, or videos.

```bash
npx --yes @artifactshare/cli share ./report.html --json
npx --yes @artifactshare/cli share ./site-dir --project-id <id> --json
```

- `share` and `update` send the images a Markdown file refers to by a relative
  path (such as `images/chart.png`) from its folder or below, so keep the
  files beside the Markdown instead of embedding base64. If
  `data.images.missing` is not empty, the page shows a broken image there: put
  the file at that path and run `update`, or tell the user.
- `share` accepts a single `.html` / `.md` / `.pdf` / `.mp4` file or a static-site directory.
  A `.pdf` (any case) must start with `%PDF-`; it is stored as the original
  file, up to 25 MiB. `update` and `share --key` accept PDFs the same way.
  `append`, local `preview`, and static-site folders do not accept PDFs.
  A `.mp4` (any case) must have an ISO base media `ftyp` box at byte 4; it is
  stored as the original video, up to 25 MiB, and plays in the viewer. Other
  video formats are not accepted. `append` and local `preview` refuse MP4s;
  an `.mp4` inside a static-site folder stays a site asset.
  If a successful result contains `data.warnings`, tell the user each warning
  explicitly. `slack_reauthorization_required` means project Slack
  notifications are not being delivered until the channel is reauthorized.
  `share`, `update`, and `append` results can contain `data.skill_check`,
  comparing the skill you read with the skill the file's previous version
  followed, else the destination's default skill. The share is saved either
  way. When its `status` is `different_skill`,
  `older_version`, or `not_read`, tell the user its `message`, and only if
  they agree, read that skill and `update` the same artifact as it says.
  JSON output also prints each such notice as one line on stderr,
  `{"schema_version":2,"warning":{"code":...,"message":...}}`, so read stderr
  and do not filter it away. `skill_update_recommended` means the copy of
  this skill you read is older than the CLI's: run the command in its
  `message`, then read this skill again.
  In JSON output, give the user `data.artifact.url`; the artifact ID is
  `data.artifact.id`.
  Do not rerun `share` just to inspect the JSON shape: without `--key`, each
  successful run creates a new artifact.
- Pick the destination with `--project-id <id>`, `--project <name>` (by exact
  name, no prior `resolve` needed), the saved default from `init`, or `--home`.
  Posting to a project delivers to the audience defined by that project.
  Without any destination it posts to home.
- Choose `home_audience` by purpose: use `config set home_audience private
  --scope user --json` for a personal safe default in this CLI environment,
  use `--scope repository` only for a policy agreed by all participants, and
  use `--visibility private|workspace|link` for one home post.
- Inspect the home audience policy before posting with
  `config get home_audience --scope effective --json`.
- An unconfigured Home share checks the server: workspace-capable accounts use workspace; personal accounts use private. Keep explicit/configured values, including workspace rejections. Never retry as link without the user choosing --visibility link.
  Offline config output leaves the product_default workspace policy unresolved. The account determines the audience during share or preview; an older server that omits visibility_available keeps the legacy workspace behavior.
  Private fallback results include `data.share.visibility_source: "product_default_private"` and `visibility_hint`.
- Set visibility at share time with `--visibility private|workspace|project|link`.
  This is a per-post override; `--grant-email` does not change the resolved
  default visibility.
- For link sharing, pass exactly one of `--link-expires-at <RFC3339 UTC>` or
  `--no-link-expiry`. Omit both to use the workspace default.
- Pass `--no-slack-notify` only when the user explicitly does not want the
  project Slack notification for this post.
- A workspace policy may allow a finite expiry from 1 to 365 days or unlimited
  expiry. The initial default is 30 days and the initial maximum is unlimited.
  `link_expires_at` in the result is the confirmed UTC timestamp or `null`.
- For repeat jobs with a stable caller-owned name, use
  `share <path> --key <key> --json`: the first run creates the artifact, later
  runs add versions to the same artifact.
- Run `share --help` for all flags.

Read [upload path safety](references/upload-path-safety.md) when selecting linked paths or recovering from upload filesystem errors.
Read [static-site scripts and data](references/static-sites.md) when a folder uses workers, WebAssembly, fonts, or data files.

## Update

Use `update` to add a new version to an existing artifact while keeping its URL.

```bash
npx --yes @artifactshare/cli update <artifact-id-or-url> ./report.html --json
```

- Pass `--expected-version <version-id>` to reject an update when another
  version became current first. Project-scoped agent profiles must pass it.
  Repeat `share --key` updates accept the same option; initial creation does
  not require it.
- After `login --preset agent`, updates require `--expected-version <version-id>` using `data.version.id` from the previous successful `share` or `update` output. If omitted, `expected_version_required` reports `recovery.kind: change_input`; retry with that value. `artifacts get` instead returns the current version as `data.version_id`.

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

- People outside the artifact's workspace can view an artifact shared with
  their email but cannot update it. Link access alone does not grant update
  access.

- Do not `update` or `append` to the page of a recorded meeting that the
  Artifact Share Meetings app saved: later changes to the minutes in the app
  then no longer reach the page. Ask the user to change the minutes in the app.
  To read a meeting recorded on this computer, follow the
  `artifactshare-meetings` skill when it is installed.

- To keep an existing share URL, do not run `share --artifact-id`; use `update`.
- Pass the same kind of input (single file vs directory) it was created with.
- `update` does not change title, visibility, viewers, or placement. Use `edit`
  for those.
- Run `update --help` for all flags.

Use `--label <label>` for an immutable version note. Read [version labels](references/version-labels.md) when adding labels or interpreting version history.

## Read back and download

Use `artifacts get` for HTML and Markdown sources. Use `download` for static
sites, PDFs and videos: a PDF or video has no text source (`artifacts get`
returns `unsupported_kind`), and `download` saves its original `.pdf` or
`.mp4` bytes.

```bash
npx --yes @artifactshare/cli artifacts get <artifact-id-or-url> --json
npx --yes @artifactshare/cli artifacts get <artifact-id-or-url> --include versions --include comments --json
npx --yes @artifactshare/cli download <artifact-id-or-url> --output ./out --json
npx --yes @artifactshare/cli download --project-id <id> --output ./out --json
```

- In the successful JSON response, read the source from `data.content` and the current version from `data.version_id`.
- If `artifacts get` returns `truncated: true`, call again with `--offset` set
  to `next_offset`.
- `--include versions` and `--include comments` fetch version history or
  inline comments in one call.
- `download` saves static-site bundles. Pass `--force` to overwrite an existing
  output directory.
- To fetch every document in a project (for example to feed a whole project
  into an editor as context), run
  `download --project-id <id> --output <dir> --json`. It saves each artifact
  under `<dir>/<artifactId>/` and writes `<dir>/index.json` mapping ids to
  titles, owners, and statuses. The listing covers all artifacts you can view
  in the project, including ones uploaded by other members; `spa` and
  `workspace_app` artifacts are skipped. Pass `--force` to replace previously
  downloaded artifact directories. A partial failure prints `ok: true` with
  the failure list on stdout and exits 1 — check both `index.json` and the
  exit code. Re-running against the same `<dir>` is an incremental sync:
  artifacts whose version is unchanged are reported as `unchanged` and not
  fetched again.
- Find artifact IDs with `artifacts list --json`. Filter with `--project-id`,
  `--home`, or `--query <text>` (titles only). To find text inside artifacts,
  use `--q <text>` (see [Full-text search](#full-text-search)). With `--project-id`, the list includes other
  members' artifacts you can view (with `owner_email`); when `has_more` is
  true, continue with `--cursor <next_cursor>`.
- When the user gives a title, project name, or URL instead of an ID, run
  `resolve <value> --json` first and use the returned ID.
- Run `artifacts get --help` or `download --help` for all flags.

The browser share page opens HTML, Markdown, and static sites with its URL fragment (`#…`) and follows fragment changes inside the frame. Copy link includes the current fragment, so filtered views and Markdown headings can be shared. For static sites, only the entrypoint updates the share fragment; subpages leave it unchanged. This does not change CLI local preview.

Targets accept artifact IDs, app share URLs, per-ID `artifactshare.link` viewer URLs, and `a-<id>--v-<hex-version>.artifactshareusercontent.com` or `l-<id>--v-<hex-version>.artifactshareusercontent.com` execution URLs. Legacy sandbox and link-content URLs also resolve to IDs through the API.

Read [local write recovery](references/local-write-recovery.md) before overwriting downloads or recovering from filesystem or config-write failures.

## Comments

Use `comments list <target> --json` to pick up feedback and
`comments post <target> --body '<text>' --json` to respond. List results contain
partial thread histories. Read [comments](references/comments.md) when reading
older replies, anchoring feedback, editing or resolving threads, or handling posting limits.

## Preview (local annotate-and-fix loop)

Preview serves one local HTML or Markdown file without sign-in or uploading.
Read [preview](references/preview.md) before starting: it explains process ownership,
agent-specific notifications, manual pickup, recovery, and local isolation.

Start `preview <file> --json` once using the environment's long-running task
mechanism. Keep the process handle. Wait for the ready JSON line with `url` and
`session` before telling the user it opened; a running task alone is not readiness.
Do not launch duplicates while startup is indeterminate.

When the user submits feedback, read the whole batch with `preview next --json`,
fix it in one editing pass, save once, and report the batch with
`preview done --stdin --json`. Skip orphaned anchors with an explanatory note.
Saving reloads the preview after an open comment is added or cancelled. Failed
operations keep the draft available for retry; if the session ends, copy any
unconfirmed comment before closing the page, then use its restart command.
Oversized element hashes with lone-surrogate or U+FFFD candidates stay
orphaned/needs-check, including ambiguous legacy hashes; never infer a target
from their selector alone. The local Document background choice can recover
transparent HTML readability without changing authored styles, browser media
queries, or the shared viewer. Sharing happens only when the user opens its
share dialog.

## Changing and checking visibility

`update` and `share --key` resends do not change visibility. A keyed resend
with an explicit, different `--visibility` fails with `key_visibility_mismatch`
before creating a version. The error provides an `edit` recovery command;
with an agent credential, ask a person with a human credential to run the edit.
The same value, or no flag, adds a version with the existing audience.
Home treats `project` as `private` for this comparison, just as on creation.

Change the audience intentionally, then check it:

```sh
npx --yes @artifactshare/cli edit <id> --visibility private --json
npx --yes @artifactshare/cli artifacts get <id> --json
```

For HTML/Markdown artifacts, `data.visibility` is the current stored audience
and `data.title` is the display title, including historical and continuation reads.

## Audience and visibility settings

Project posts use the project's audience; without a destination, share posts to home.
Use `--visibility private|workspace|project|link` for a per-post override.
Use `config set home_audience private --scope user --json` for a personal default;
use repository scope only for an agreed policy. Confirm with
`config get home_audience --scope effective --json` before posting.

Use `edit` to change title, audience, expiry or placement without creating a version.
Read [organize and settings](references/organize-settings.md) when managing projects,
access, expiry, retention, deletion, or persistent defaults. Delete only on explicit request.

## Skills and profiles

`ai-tools ensure --tool auto --json` prepares user-scope skills;
`ai-tools update --json` updates managed installations, preserving versions installed by a newer CLI unless `--force` explicitly requests a downgrade. User-added links are ignored; protected-path links are refused. Project installation is opt-in.
`profiles list --json` shows saved profiles; `profiles use <name> --json` switches
selection. Use `logout --profile <name> --json` to revoke a device-login credential.
The authentication, profiles and skills reference above covers tools, scopes, storage,
removal and unattended token imports.

## REST API integrations

Read [REST API only](references/rest-api-only.md) when working directly with
static-site inheritance or publisher device credentials. These have no supported
CLI workflows; do not invent flags for them. Publisher version append responses
use a stable app viewer URL regardless of visibility; opening it still checks access.

## Quick reference

| Task                                   | Command                                                                             |
| -------------------------------------- | ----------------------------------------------------------------------------------- |
| Share a file or folder                 | `share <path> --json`                                                               |
| Share a link with expiry               | `share <path> --visibility link --link-expires-at '<RFC3339 UTC>' --json`           |
| Replace with same URL                  | `update <target> <path> --json`                                                     |
| Append to same URL                     | `append <target> <path> --json`                                                     |
| Read back source, title and visibility | `artifacts get <target> --json`                                                     |
| Download a site bundle                 | `download <target> --output ./out --json`                                           |
| Download a whole project               | `download --project-id <id> --output ./out --json`                                  |
| Inspect retained versions and bytes    | `artifacts versions <target> --json`                                                |
| List your artifacts                    | `artifacts list --json`                                                             |
| Search titles and body text            | `artifacts list --q '<text>' --json`                                                |
| Post a comment                         | `comments post <target> --body '<text>' --json`                                     |
| Read comments                          | `comments list <target> --json`                                                     |
| Read older replies                     | `comments list <target> --thread-id <id> --before <older_cursor> --limit 50 --json` |
| Change title or sharing                | `edit <target> --title 'New' --json`                                                |
| Move to a project                      | `edit <target> --project-id <id> --json`                                            |
| Create a project                       | `projects create 'Name' --json`                                                     |
| Find an ID from a title                | `resolve <value> --json`                                                            |
| Open a share URL                       | `open <url> --json`                                                                 |
| Preview a local file                   | `preview <file> --json` (local, no sign-in)                                         |
| List approved bot destinations         | `projects list --json`                                                              |
| Log out                                | `logout --profile <name> --json`                                                    |

For an orphaned comment, read its original source with `artifacts get <target> --version <anchor.version_id> --json` or MCP `get_artifact` `version_id`. See [comments](references/comments.md) for null anchors, removed versions and continuation. Historical ids are not the current id required for safe updates.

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
