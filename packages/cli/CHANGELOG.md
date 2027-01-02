# Changelog

All notable changes to `@artifactshare/cli` are documented here.
For user-facing announcements, see https://artifactshare.com/updates?product=cli.

## 0.39.3 - 2027-01-02

- The bundled skill tells agents to leave the page of a recorded meeting to the Artifact Share Meetings app, and names `artifactshare-meetings`, the skill of that app, for reading a meeting. It is now version 88.

## 0.39.2 - 2027-01-02

- `--help` shows which arguments each command takes in the command list, and the help of a parent command such as `comments` names that command in its usage line.
- Updated dependencies, including `gunshi` 1.0.1. Commands, options, and JSON output behave as before.

## 0.39.1 - 2026-12-30

- The bundled skill's REST notes describe the simpler approval of an app: the approval screen continues the app with exactly the same name, and any other name starts a new one. The bundled skill is now version 87.
- `preview` uses more natural Japanese in its notices and share dialog.

## 0.39.0 - 2026-12-28

- `share`, `update`, and `append` accept `--skill <id>`, the skill the version was written with (`data.skill.id` from `skill get`). The version is tied to your latest read of that skill, however long ago it was. Without `--skill`, it is still tied to the skill read last in the 2 hours before. The bundled skill tells agents to pass it; it is now version 86.
- `update --without-skill` works. Before, `update` listed the option in its help but refused it.

## 0.38.0 - 2026-12-27

- `share` and `update` send the PNG, JPEG, GIF, and WebP files that a Markdown file refers to by a relative path, such as `![Chart](images/chart.png)`, when they sit in its folder or below: up to 50 images, 10 MiB each, and 25 MiB together with the text. Before, only the Markdown was sent and those images were broken. The file stays Markdown. An update keeps images the artifact already has when the new Markdown still refers to them by the same path.
- `data.images.sent` lists the images that were sent, and `data.images.missing` lists the referenced images Artifact Share does not have, each with a `reason`. The command still succeeds and prints an `images_missing` warning on stderr.
- `download` saves a Markdown artifact together with its images, and `preview` shows local images and sends them from its share dialog. The bundled skill tells agents to keep image files beside the Markdown; it is now version 85.

## 0.37.1 - 2026-12-25

- Updated dependencies, including `undici` 8.14.1. Commands behave as before.

## 0.37.0 - 2026-12-22

- `init`, `open`, and `ai-tools ensure --tool auto` set up Google Antigravity. It reads the `~/.agents/skills` folder that Codex uses, so when another agent is detected in the working directory and Antigravity is set up in your home directory (`~/.gemini/config`, `~/.gemini/antigravity`, or `~/.gemini/antigravity-cli`), the skill is installed there as well. Before, a folder with only `.claude` got the Claude Code skill and Antigravity found none.
- `ai-tools` subcommands accept `--tool antigravity`. It selects the Codex target, so results report `tool: "codex"`. The bundled skill is now version 84.

## 0.36.1 - 2026-12-21

- `preview` accepts the viewer's new `media-permission-request` message shape in its shared message validator. Preview behavior does not change: the local preview ignores the message.

## 0.36.0 - 2026-12-19

- A `skill_check` that needs the user (`not_read`, `different_skill`, or `older_version`) now also prints on stderr in JSON output, as one line `{"schema_version":2,"warning":{"code":"skill_check_not_read","message":...}}`, so an agent that filters stdout still sees it. Its `message` already says to read the skill with `skill get` and `update` the same URL, which links the file to the skill.
- `share`, `update`, `append`, and the other commands that keep skills current now report a CLI-managed agent skill in the working folder (project scope, such as `.claude/skills/artifactshare` in a repository) that is older than the bundled one. The CLI does not rewrite it; it lists it in `data.skills.auto_update.targets` with `action: "update_recommended"` and the `ai-tools update` command, and prints a `skill_update_recommended` warning line on stderr. The bundled skill, now version 83, tells agents to read stderr and act on these warnings.

## 0.35.0 - 2026-12-16

- `skill publish github:<owner>/<repository>/<path>` also reads a private repository, through the Artifact Share GitHub App when a workspace admin has linked it for the repository's owner in Settings > Integrations, and `--follow` keeps following it. Without the App, a private repository still fails with `skill_source_unavailable`, and its hint now says how to link the App.
- A skill's `url` in `skill list`, `skill show`, `skill get`, `skill publish`, `skill restore`, and `skill copy` is now its page in the skills menu, `https://<app>/skills/<id>`. Skill commands take that URL as well as the ID; an older `/a/<id>` URL still works. A skill no longer opens as a file: `/a/<id>` sends people to the skill page.
- A skill cannot be shared by link. `edit <skill> --visibility link` fails with `validation_failed` (server code `skill-link-unavailable`); share it with the workspace, a project, or people by name with `--grant-email`. Skills that were shared by link are now shared with the workspace, and `audience` no longer has the `link` kind. Update the bundled skill to version 82.

## 0.34.0 - 2026-12-13

- Make your own copy of a skill you can open with `skill copy <skill>`. The copy is a new skill you own, with the name in its SKILL.md, and starts with the files of the original's current version; nothing is uploaded again, so `data.folder_sha256` matches. It goes in your own space, where only you can open it, or in a project you can post to with `--project <id|name>`. `data.copied_from` names the original and the version copied. The copy does not follow GitHub, and later versions of the original do not reach it. Copying the same skill again returns the copy you already made (`data.created: false`). When you already have a different skill with that name there, the command fails with `skill_name_taken` and `details.skill`. Agent credentials are refused with `scope-denied`.

## 0.33.0 - 2026-12-13

- Put an earlier version of a skill back with `skill restore <skill> --skill-version <n>`. Its files become a new version at the same URL, so version numbers keep going up and no version is deleted; nothing is uploaded again. Every AI that uses the skill reads it from its next `skill get`. Restoring the files the current version already has changes nothing (`data.changed: false`). A skill that follows a GitHub folder is pinned to the restored version so the next commit does not replace it (`data.stopped_following: true`); follow again from the skill page or with `skill publish github:<repository>/<path> --to <skill> --follow`. Only the skill's owner, its maintainers, and workspace admins can restore it. New error code: `skill_version_not_found`.

## 0.32.0 - 2026-12-13

- Hand a skill to another member or bot of its workspace with `skill transfer <skill> --to <email or user ID>`. Only the owner and workspace admins can, and the new owner must be able to open the skill. The previous owner stays a maintainer unless you pass `--no-keep`. The skill's defaults, versions, and sharing stay, a skill that follows a GitHub folder keeps following it under the new owner, and the new owner's `skill publish` of the same name adds a version to it. `--json` returns what `skill maintainers list` returns, plus `data.changed`, `data.previous_owner`, and `data.kept_previous`. New error codes: `skill_recipient_not_found`, `skill_recipient_cannot_open`, and `skill_recipient_needs_project` (a bot cannot own a skill kept only for its owner).

## 0.31.0 - 2026-12-13

- See and manage who can update a skill. `skill maintainers list <skill>` shows its owner, its maintainers, and that workspace admins can update it too; `--json` returns `data.owner`, `data.maintainers` (each with `added_at`), and `data.can_manage`. The owner and workspace admins can run `skill maintainers add <skill> <email or user ID>` and `skill maintainers remove <skill> <email or user ID>`. A maintainer must be an active member or bot of the skill's workspace (`skill_maintainer_not_found` otherwise) who can open the skill (`skill_maintainer_cannot_open` otherwise). Adding someone who is already a maintainer, or removing someone who is not, changes nothing and reports `data.changed: false`.
- The hint for `skill_write_forbidden` now points to `skill maintainers list`, and skill errors now pass on the server's `details`, so `skill_write_forbidden` carries `details.owner_name` as 0.30.1 described.

## 0.30.1 - 2026-12-13

- `skill publish --to` reports `skill_write_forbidden` when you can open the skill but may not add a version to it: only its owner, its maintainers, and workspace admins can. The message names the owner to ask, also in `details.owner_name`.

## 0.30.0 - 2026-12-12

- See which skills there are. `skill list` lists the skills of the workspace you can open, with who can use each (`audience`), where it is a default (`defaults`: the workspace, your own, and the projects you can see), how many files you can open were made with it (`made_count`), and whether it has scripts. It ends with the skill your AI uses when the project you post to has no default (`data.default_chain`).
- `skill show <skill>` describes one skill: the instructions to give your AI (`data.asks`), who can use it, where it is a default, and the latest files made with it that you can open (`data.made`). Update the bundled skill to version 80.
- See which default skill applies. `skill default show --project <project>` prints the defaults your AI looks through when you post to that project, in order (the project's, your own, the workspace's), and which one applies; without `--project` it does the same for a post outside a project. `--json` returns `data.project`, `data.user`, and `data.workspace` (each the skill set there that you can open, or null), `data.effective`, and `data.destination`. `data.default_chain` in `skill list` and `skill show` now also has `project`, always null there.
- Start a skill without copying one. `skill init <name>` creates `<name>/` with a `SKILL.md` to fill in (frontmatter `name` and `description`, sections for steps and rules, and a note on what to change) and `references/example.md`, then prints the `skill publish` command for the folder. `--dir` creates it elsewhere. It works offline without signing in and refuses a folder that already has files (`output_exists`).

## 0.29.0 - 2026-12-12

- Rename `skills` to `ai-tools`, so it no longer reads like `skill`. `ai-tools ensure`, `install`, `list`, `update`, and `remove` install the Artifact Share skill into Codex, Claude Code, and Cursor; `skill` reads, publishes, and sets defaults for your workspace's skills. `skills` still runs the same commands and is no longer listed in help. `--json` output, hints, and `update_command` now name `ai-tools`, so the envelope's `command` is `ai-tools <subcommand>` even when you type `skills`. Update the bundled skill to version 80.

## 0.28.0 - 2026-12-12

- Read the skill the user names. `skill get --name <name>` (also `skill file` and `skill path`) finds a skill by its name or its title, ignoring case and full-width letters. A skill read this way is used as it is: the check after `share`, `update`, and `append` reports `chosen` and no longer asks to rewrite it with the destination's default. When no skill or several match, `data.skill` is null, `data.name_match` is `none` or `many`, and `data.candidates` lists the skills to ask the user about, now with each skill's `title`.
- Keep an update on the skill its file followed. `skill get --artifact <file>` reads the skill the file's latest version followed (`source: "artifact"`), else the defaults of the file's project. The check after `update` and `append` now compares with the skill the previous version followed before the destination's default.
- `skill get --none` records that the user asked to write without any skill, so the next share is not tied to a skill and not checked, even without `--without-skill`.
- A skill given by ID reads as chosen by the user, so the check no longer asks to rewrite it with the default. Update the bundled skill to version 79.

## 0.27.0 - 2026-12-11

- Read the workspace's default skill. `skill get`, `skill file`, and `skill path` without a skill follow the project's default, then your own, then the workspace's (`source: "workspace"`). When none is set, `skill get --json` lists skills of the workspace you can open in `data.candidates` (`id` / `name` / `description`, up to 20; `more_candidates` says whether more exist).
- `skill default set <skill> --workspace` and `skill default clear --workspace` set and clear the workspace's default skill. Only workspace admins can, and the skill must be shared with the whole workspace.
- `skill publish github:...` takes `--follow` or `--pin`. Without either, the workspace setting decides, and `source.follows` says which applies. A pinned skill stays on its version: `skill get --json` names a newer commit in `data.skill.following.newer_commit`, and publishing the same GitHub folder again updates it.
- `share`, `update`, and `append` take `--without-skill` when the user asked for the version to be written without any skill, so it is not tied to a skill read earlier.
- A skill can hold up to 500 files and 25 MB in all.

## 0.26.1 - 2026-12-11

- Read skills from servers that mark scripts with `executable: true`. `skill get --json` lists a script with `executable: true` in `data.skill.files[]` instead of `script: true`, so CLI 0.25.0 and 0.26.0 can keep reading skills. When the skill follows a GitHub folder, `data.skill.following` says which commit waits because it changes scripts (`waiting_commit` / `waiting_scripts`) and which commit was rolled back because its scripts failed far more often (`rolled_back_commit`). A skill can now hold up to 1000 files and 25 MB in all.

## 0.26.0 - 2026-12-10

- Stop asking skill authors to declare where scripts run. `metadata.artifactshare.scripts` is no longer read: any script in a skill runs on the server first, and when it needs the network, a package, a command, or a file the sandbox does not have, the server names it and the AI runs it on the user's machine from the folder `skill path` gives. `skill get` marks scripts with `script: true` instead of a kind, and `skill path` lists each script's `path`.
- Publish a skill from a GitHub folder and keep it up to date. `skill publish github:owner/repo/path[@ref]` (or a `https://github.com/owner/repo/tree/<ref>/<path>` URL) publishes the folder at its current commit without reading local files, and the server then checks the folder about once an hour and adds a version for each new commit. Publishing the same content again adds no version (`result.changed: false`). Publishing the skill from a local folder stops following (`result.stopped_following: true`). `--json` returns `data.source` (`repository` / `path` / `ref` / `commit` / `url`). A source that cannot be read stops with `skill_source_invalid` or `skill_source_unavailable`.

## 0.25.0 - 2026-12-10

- Publish and read skills. A skill is a folder whose `SKILL.md` frontmatter gives its `name`, `description`, and, under `metadata.artifactshare.scripts`, each script with its kind (`pure`, `network`, or `local`). `skill publish <folder>` publishes it, and publishing the same name again adds a version at the same URL (`--project`, `--to`). `skill get`, `skill file`, and `skill path` read a skill, and `skill path` downloads it to a local folder with its scripts executable. `skill default` sets your own default skill or a project's. These commands work only where the workspace has skills turned on; elsewhere they stop with `feature_disabled`.
- Say when a document did not follow the destination's default skill. Where skills are turned on, `share`, `update`, and `append` compare the skill you read in the two hours before with the destination's default skill. The share is saved either way; for `different_skill`, `older_version`, or `not_read`, human output prints how to re-read the skill and update the same URL on stderr, and `--json` returns it under `data.skill_check`. Update the bundled skill to version 78, which reads the destination's skill before writing.

## 0.24.8 - 2026-12-09

- Share a private artifact with the project it moves into. `move --project-id` and `edit --project-id` now make a private artifact visible to the project's members when the project is members-only and has no members outside your organization, the same as moving it in the web app. Existing grants stay. `move --keep-visibility`, or `edit --visibility private` in the same call, keeps it private. `data.share.audience` reports `unchanged`, `adopted_project`, or `kept_private` with a reason and a `hint` that names the command to share it with the project. The bundled skill describes the rule. Update the bundled skill to version 76.

## 0.24.7 - 2026-12-02

- Say that people outside an artifact's workspace can view an artifact shared with their email but cannot update it. External posting has been removed, so `update --help`, the README, and the bundled skill no longer describe an external viewer updating a shared artifact. Update the bundled skill to version 75.

## 0.24.6 - 2026-12-02

- Explain a workspace bot token that has not been imported. A bot token (`asb_` prefix) set directly in `ARTIFACTSHARE_TOKEN` or `--token` used to be sent as is, so `whoami`, `doctor`, and every other command failed with a bare 401 and no next step. The CLI now stops before sending it, with `bot_token_not_imported` and the command to run: `printf '%s' "$ARTIFACTSHARE_TOKEN" | npx --yes @artifactshare/cli profiles import-token --profile bot`, then unset `ARTIFACTSHARE_TOKEN` and pass `--profile bot`. The import consumes the displayed token, so run it once. The server gives the same guidance to a raw bot token sent as a bearer. Update the bundled skill to version 74.

## 0.24.5 - 2026-12-01

- Never lose profiles when `config.json` cannot be read. A truncated or hand-edited file used to read as empty, so the next `login`, `profiles use`, or `profiles delete` rewrote it with one profile and silently dropped every other profile, the default profile, and the home audience. These commands now stop with `config_corrupt` and name the file to fix, and every reader of the file applies the same check.

- Keep every change when two CLI processes update `config.json`, the plaintext token file, or a pending device login at the same time. Each command read the file, changed it, and wrote it back, so the later write erased the earlier one. Updates now take a lock file next to the file they change, and `config.json` and the pending device login are written to a new file and moved into place, as the token file already was.

## 0.24.4 - 2026-11-29

- Recommend plain `login` when a person is present to approve the browser request, including for a coding agent the person is watching. The `auth_required` hint, `--help`, README, and bundled skill used to send every attended agent to `login --preset agent`, which forced a project choice the person did not ask for. `--preset agent` remains available to limit a credential to one project, and unattended runs still use an issued API token. Update the bundled skill to version 73.

## 0.24.3 - 2026-11-27

- Keep a profile signed in when two CLI processes refresh its session at the same time. A process that found the session expired refreshed with the refresh token it had read at start, even when the other process had already used that token and saved a newer one, so it failed with `auth_required` and asked for a new login although the profile held a valid session. The CLI now refreshes with the token saved in the profile, and retries once when another process replaces it during the refresh.

- Keep a profile signed in when one CLI process reads the plaintext token file while another saves it. The file was rewritten in place, so a reader could find it empty and report the profile as signed out. The CLI now writes a new file and moves it into place, so a reader sees the old tokens or the new ones.

## 0.24.2 - 2026-11-27

- Point the bundled skill at full-text search when looking for an artifact by its contents. `--query` matches titles only; `artifacts list --q <text>` searches titles and body text, and the quick-reference table now lists it. Update the bundled skill to version 72.

## 0.24.1 - 2026-11-26

- Shorten the canonical zero-install CLI invocation from `npm exec --yes --package=@artifactshare/cli -- artifactshare` to `npx --yes @artifactshare/cli` across help text, onboarding prompts, recovery hints, README, and bundled skill guidance. Update the bundled skill to version 71.

- Send requests through the proxy named in `HTTPS_PROXY` or `HTTP_PROXY`, and reach hosts listed in `NO_PROXY` directly. The CLI used to connect directly even when a proxy was set, so behind a corporate or sandbox proxy every command failed with a network error or an authentication error.

## 0.24.0 - 2026-11-26

- Accept an id that begins with `-` wherever a command takes one positionally, such as `projects edit <id> --archive`. About one project id in 64 begins with a dash, and those ids were rejected as an unknown option. A mistyped option still fails as one.

- Update bundled skill guidance: shared HTML and folder shares now load font files from cdnjs and unpkg as well as jsDelivr, so icon and font packages served from those CDNs display. Update the bundled skill to version 70.

- Search artifact body text with `artifacts list --q`, owner/project/period filters, grouped counts and excerpts. Restricted credentials retain their read scope; empty searches suggest rephrasing.

- Let local Preview comments rewrite the wording. Clicking a heading or paragraph made only of text edits it right on the page (Enter adds, Esc cancels, Tab moves to an optional comment); keys typed there never reach the document's own handlers, and the page returns to its original text when editing ends. Other elements and selected text show the current wording in the editor, ready to change. `preview next` returns `rewrite: {original, proposed}` for the agent to apply, `preview history` keeps it, and the comment list shows before and after. The browser never writes the file. Update the bundled skill to version 68.

- Let local Preview comment on interactive documents: in comment mode Alt/Option+click operates the page while a plain click comments, with a hint beside the mode switch. Comments record the URL screen they were made on (`screen` on element and text anchors; `#/` and `#!/` route hashes and History API paths), show comments from other screens without attaching them to look-alike elements, return to a comment's screen when it is selected, mark an unrestorable screen as needing a check, and return to the current screen after a document update. Fix WebKit dropping annotation messages after a same-document hash change. Update the bundled skill to version 67.

- Keep local review history for Preview: each submitted batch saves its comments and anchors, the document when it was sent, and the document at each agent report, in the local previews directory with private file modes. `preview history <file>` lists batches and `--batch <id>` returns one in full, including after the preview stops. Agent `fixed`/`skipped` reports are kept as reports, not approval; documents over 2 MiB keep only revision and size. Nothing is uploaded. Update the bundled skill to version 66.

- Keep local Preview annotation drafts reachable during resizing and failed saves, preserve unconfirmed text after shutdown, and explain queued document updates. Stage all annotation mutations before atomic persistence, restore failure focus, improve share labels and offer snapshot retry. Reject ambiguous oversized element hash matches without deleting comments, preserve surrogate pairs in excerpts, and add a local canvas-background choice for transparent HTML. Update bundled Preview guidance to managed skill version 65.

- Clarify that publisher API version appends return a stable app viewer URL without exposing current visibility. Viewer authorization still applies.

- Workspace bot credentials can post to administrator-approved destination projects without reimport. `projects list` shows the approved destinations; `doctor` accepts a publishable approved secondary default and diagnoses archived or grant-revoked destinations while retaining the singular primary contract. Private-project reports must explicitly use project visibility. Update the bundled skill to version 64 with this guidance.

## 0.23.0 - 2026-11-09

- `comments list` and comment readback include the PDF page a reader commented on. Such anchors keep `kind: "artifact"` and add `page_number` with `version_id` and `version_number` of the version it was posted on (null once deleted); released CLIs ignore the added fields. Agents cannot post page comments. Update the bundled skill to version 63 with this guidance.

- `comments list` text anchors now include `target_path`, the page the quoted text is on. On multi-file sites, where readers can now comment on selected text, it is the file or route path plus any `#/` or `#!/` hash route. Quoted-text posting by agents on multi-file sites remains unsupported. Update the bundled skill to version 62 with this guidance.

- Share PDF files with `share`, keyed resend and `update`. A file is a PDF only when its name ends in `.pdf` (any case) and it starts with `%PDF-`; the 25 MiB per-artifact limit is unchanged. `download` saves the original PDF bytes. `append`, `preview` and `artifacts get` text readback do not support PDFs. Update the bundled skill to version 60 with PDF guidance.
- Send `X-ArtifactShare-Artifact-Kinds: pdf` with every request, so the server reports PDF artifacts to this CLI while earlier releases keep receiving lists and resolve results they can parse.
- Share MP4 videos with `share`, keyed resend and `update`. A file is a video only when its name ends in `.mp4` (any case) and it has an ISO base media `ftyp` box at byte 4; otherwise `share` fails with `validation_failed` before any upload. The 25 MiB per-artifact limit is unchanged, and an `.mp4` inside a static-site folder stays a site asset. Readers play the video in the viewer. `download` saves the original MP4 bytes; `append`, `preview` and `artifacts get` text readback do not support videos. The CLI now sends `X-ArtifactShare-Artifact-Kinds: pdf, video`. Update the bundled skill to version 61 with video guidance.

- Fix local Markdown preview on phones showing the full outline list before the compact contents row. Markdown is labelled Japanese only when its body contains kana, so English or Chinese text with kanji stays English unless frontmatter `lang` says otherwise.
- Fix local preview dark-mode contrast, document backgrounds, truncated labels and narrow headers. Preserve failed annotation drafts with a retry message and keep Share sign-in, upload and result state when reopened. Oversized element anchors use bounded hash/excerpt fields while normal and legacy anchors remain compatible.
- Update the bundled skill to version 59 with oversized preview anchor and retry guidance.

- Add `artifacts versions <target> --json` with cursor pagination for files and static sites. Get/list now report `retain_versions`, `version_count`, and `total_size_bytes`. Static-site get opts into metadata without source; released source-only clients keep their existing unsupported-kind response and open download guidance. Publisher history restrictions and retention behavior are unchanged.

- Reject keyed resends with a different effective explicit visibility before creating a version, with an edit command for recovery. Home treats project as private, matching creation.
- Include current visibility and display title in artifacts get JSON output.
- Update the bundled skill to version 55 with visibility, readback, retained-version pagination and logical storage guidance.

## 0.22.0 - 2026-10-30

- Text comment readback optionally includes page-derived creation context in `anchor.locus`: heading labels and the surrounding text block. Older and agent-posted comments omit it.

- Read earlier published source with `artifacts get --version <version-id>` or MCP `get_artifact` `version_id`, including the version recorded on a comment. Retention-removed versions return a distinct error. Publisher credentials reject version selection.

- Return stored quote context, original version and viewer creation ambiguity in text comment readback.

## 0.21.0 - 2026-10-29

- Default unspecified Home shares to private for accounts without workspace visibility, using the server-reported capability before a single upload. Preserve explicit and configured audiences, report private fallback provenance, and resolve preview defaults after sign-in.

## 0.20.3 - 2026-10-28

- Preserve newer managed legacy Cursor rules during install, update and ensure unless force explicitly requests a downgrade, and keep doctor from recommending a combined forced update that would downgrade them.
- Restore forced-install recovery commands and collision hints for unowned skill folders blocked by regular files or directories, while keeping user links untouched.

## 0.20.2 - 2026-10-28

- Preserve newer managed skills during install unless force explicitly requests a downgrade.
- Skip unmanaged folders with protected-path links during update and removal (`skipped_unmanaged`), without reading their referents or reporting a list/doctor conflict.
- Preserve user-added skill links and report them in list/doctor; isolate protected-link conflicts so other selected targets finish.
- Never recommend downgrading newer installed skills; require explicit force and describe the downgrade.
- Clarify Japanese interrupted-update cleanup guidance and skill JSON partial failures.

## 0.20.1 - 2026-10-28

- Support skill folder and ancestor directory symlinks, deduplicate shared destinations, and expose selected aliases and resolved folder paths in JSON. Internal file and directory links remain refused, including SKILL.md.
- Prefer sibling staging for skill writes, falling back to private staging inside the skill folder when permissions or filesystem boundaries require it. Clean reserved debris only after ten minutes, including on no-op updates. Preserve configured links on removal and roll back failed writes.
- Skip absent skills beneath dangling ancestor links without blocking other targets. Recommend force updates for managed edits, and show repair hints without force commands for unsafe links or layouts.
- Preserve edits to retained managed files during normal updates; explicit `skills update --force` can replace those edits. User additions remain protected.
- Clarify bundled setup guidance for shared skill folder links and edited files, and bump the skill marker version so existing installations update automatically.

## 0.20.0 - 2026-10-28

- Shorten the bundled skill entrypoint and load task-specific details from directly linked references.
- Install and manage complete skill folders, including nested references, for Claude Code, Codex and Cursor at both scopes.
- Track owned files in a manifest, preserve user additions, repair same-version drift, and expose folder diagnostics in list and doctor JSON.
- Migrate managed project Cursor rules to `.cursor/skills/artifactshare/`; preserve user-owned rules with recovery guidance.

## 0.19.2 - 2026-10-26

- Respect `CLAUDE_CONFIG_DIR` for Claude Code user skills, including automatic detection and updates. Blank settings skip automatic writes and report recovery guidance in diagnostics.

## 0.19.1 - 2026-10-26

- Reword the local preview's Japanese messages: the reopen button now reads 「下書きに戻す」, and pending-delivery notices name the agent that has yet to receive the comments.

## 0.19.0 - 2026-10-25

- Reject unknown command options locally with spelling hints, explain numeric `--expected-version` mistakes, and report unsupported Node.js versions before loading command dependencies.

## 0.18.0 - 2026-10-23

- Isolate local preview artifacts with a scripts-only sandbox and a permanent notice about unavailable localStorage, IndexedDB and same-origin features. Validate reporter observations with bounded schemas, document capabilities and replay checks; anchor verdicts affect display only. Local preview and share-dialog HTTP session authentication remains deferred, so local clients knowing the ports still have access.
- Update bundled skill guidance for folder shares: external HTTPS images, CDN stylesheets, and jsDelivr fonts are supported; JavaScript eval remains blocked.

## 0.17.0 - 2026-10-23

- Record invalid, duplicate or conflicting manifest file paths and malformed or mismatched project manifest identities as per-artifact failures and continue project downloads. Malformed single-download responses report service errors; failure hints name only verified, nonempty retained workspaces.

- Recheck each write operation’s recorded ancestry to detect nested directory redirects while avoiding unrelated trees.

- Check download manifest path conflicts without pairwise scans, preserve case-distinct paths on Linux, and return `output_exists` before inspecting an existing single-download tree without `--force`. New local files respect the umask; replaced init config and Git excludes preserve their permissions.

- Download validates ten-character lowercase alphanumeric artifact IDs before writes. Output parents may be links; their resolved directory identities are rechecked. Linked output roots, indexes, and listed artifact trees are rejected even with `--force`. Preflight includes unchanged artifacts but does not walk unrelated content. Ordinary network/content failures remain per-artifact; every boundary violation stops further publication. Successful replacements retain originals and previous indexes at reported recovery paths for manual cleanup. Artifact IDs with surrounding whitespace are rejected, not trimmed, including single-download targets; remove the whitespace before retrying. Share URLs use normal URL-to-ID resolution.
- Init atomically saves local defaults while preserving unknown keys. Linked config paths are refused; Git worktrees and unsafe exclude paths save config with actionable manual-exclude warnings.
- Upload aliases use the stored filename for kind and content type. Disappearing listed entries report `changed`; relative paths through files report `not_found`. Share and append help include all upload recovery reasons.

- Verify local upload boundaries for share, append, and update before authentication. Reject links and parent traversal, detect observed path replacements, and reuse verified content on authentication retries.

- Accept version-scoped execution URLs on artifactshareusercontent.com while preserving public share URLs and legacy URL-to-ID resolution. Artifact execution is isolated from app and link-viewer cookies.

- Show only authorized project destinations and enforce live placement permissions when uploads, moves, edits, and agent updates commit. Preserve existing contents and clean up uploads if destination access is revoked.

- Declare the optional `deleted_message_id` in the MCP `delete_comment` output schema to match existing deletion responses.

## 0.16.0 - 2026-10-20

- Paginate comments with first/latest-three windows, counts, older cursors and targeted reads. Enforce 500 stored messages per thread and 20 combined create/reply admissions per user/artifact per fixed UTC minute, with structured retry guidance.

- Bound artifact live connections to eight tabs per viewer and 128 per room, coalesce presence updates, and stagger reconnect retries while preserving HTTP viewing and comments.

- Revoke API tokens and AI tool OAuth credentials when a workspace member is removed.

- Preserve every version people added when applying retention to publisher-managed artifacts; update bundled retention guidance and CLI help.

- Treat publisher versions as scheduled updates: preserve activity order and human update signals while displaying scheduled freshness on project pinned cards and marking scheduled versions in history. Remove the data freshness label from the artifact viewer.

- Extend server publisher permissions to static sites, manifest and metadata readback, retention and deletion of client-owned or owner-assigned artifacts. Add audited API-only adoption and update bundled documentation; publisher CLI workflows remain unsupported.

- Update bundled documentation for owner version settings in file history and authorized explanations for versions removed by retention. Clearing a limit does not restore deleted content.

- Preserve the server-verified publisher preset when importing a token, including when replacing an existing profile; reject malformed authority responses before saving credentials.

- Preserve publisher device credentials in saved profiles and rotation, report their client scope in doctor, and reject unsupported publisher login/resume without downgrading. The device API can approve a named publisher client to create private home files and update only its own files; its exact download endpoint returns source bytes.

- Deny unknown CLI authority kinds and persisted credential presets by default.

## 0.15.3 - 2026-10-10

- `edit` now accepts `--visibility project`, including when moving into a project in the same request. Edits requesting project visibility at home are refused without changes and explain how to select a project.

## 0.15.2 - 2026-10-10

- Fix complete downloads of static sites with dotted filenames, including `.data`, and identify the file when a download fails.

- Update bundled CLI skill and Cursor instructions to explain browser share-page fragments, filtered Copy links, and the static-site entrypoint restriction.
- Bundle the shared reporter fragment messages for the next CLI release; local preview continues to ignore them.

## 0.15.1 - 2026-10-09

- Document API-only static-site inheritance, base-version conflicts, repeated deletion paths, and physical storage accounting in the bundled instructions.

- Internal: shared sandbox reporter includes bounded diagnostic samples and CSP disposition, and buffers early diagnostics until the parent readiness check.

- Explain DuckDB-WASM runtime extension loading and the optional bundled extension repository in the bundled skill and Cursor rule.

- Document static-site WebAssembly and worker support, including DuckDB-WASM from jsDelivr, in the bundled agent instructions.

## 0.15.0 - 2026-10-08

- Add owner-only `edit --retain-versions N` (or `all`) to prune old versions, release storage, and preserve version numbers.

- Preserve local-preview highlights and anchor updates after back/forward restoration.

- Internal: harden shared preview-reporter generation guards and preserve text verification when page code replaces array methods.

- Internal: build the preview reporter from typed modules and test the shared anchor engine directly, preserving annotation and handshake behavior.

- Preserve legacy preview annotations, including long quotes and trimmed context, and skip malformed saved records individually with a warning.
- Resolve quoted comments in the viewer using exact context; expose optional `anchor.position_state` (`attached`, `needs-check`, `unchecked`) while retaining `anchor.state`. Local preview uses the same selectors and paints highlights without changing document text nodes.

## 0.14.0 - 2026-09-30

- Include the Viewer version number in update JSON at `data.version.number`, with or without a label; retain compatibility with older servers.

- Return the normalized, stored label in update success JSON at `data.version.label`, or `null` when omitted.

- Add optional `update --label` notes to version history, with shared Unicode validation and API support.

- Return recoverable `expected_version_required` for agent updates missing
  `--expected-version`, and document using the previous successful share or update
  output’s `data.version.id` in CLI help, guides, and bundled instructions.

- Accept `artifacts delete` as an alias of `delete`, with the same options and output.

## 0.13.3 - 2026-09-02

- Allow workspace members to update, rename, and move artifacts they can view,
  while preserving owner-only sharing controls and private artifacts.
- Add `--expected-version <version-id>` to `update` and repeat `share --key`
  operations, returning a recoverable `version_conflict` when another update
  commits first.
- Include human or agent creator attribution in `versions --json` output.

## 0.13.2 - 2026-08-30

- Define preview startup in the bundled agent skill as one owned long-lived
  process with the ready JSON as its handshake, separating server startup from
  comment waiting and avoiding duplicate launches while startup is unverified.

## 0.13.1 - 2026-08-30

- Restore direct `npx @artifactshare/cli ...` invocation after adding the
  Cursor preview executable by exposing `cli` as an alias of the main
  `artifactshare` entrypoint.

## 0.13.0 - 2026-08-30

- Continue local preview work in a managed Cursor ACP conversation, restoring
  its session after a bridge restart and preserving batches while it is busy
  or unavailable. The attended launcher asks before granting Cursor tool
  permissions. Interactive Agent CLI foreground waits and ordinary IDE manual
  pickup remain separate capabilities.

- Resume Claude Code preview work with a background `preview next --wait`
  task, or retain the batch for manual pickup when background tasks are
  unavailable.

- Wake an idle Codex preview session with a fixed `codex queue` batch-ready
  notice while keeping annotation content in `preview next`; invalid targets
  and ended sessions retain the batch and show manual resume guidance.

- Add a shared preview agent-notification contract: one trusted local registration per session, fixed metadata-only batch-ready events, explicit waiting/queued/processing/completed/failed/manual-required projections, atomic batch membership, single active long-poll delivery, and durable manual pickup when notification is unavailable or uncertain.

## 0.12.0 - 2026-08-29

- Add `preview <file>` for local review: serve a `.md` or `.html` file with the product viewer look on `127.0.0.1` without authentication, print one ready JSON line, and let the user annotate elements and text selections in the browser as explicit batches. Agents collect batches with `preview next [--wait <sec>]` (non-claiming long poll; `timed_out` / `session_ended` are normal results), report generation-idempotent outcomes via `preview done --stdin` (`accepted` / `stale` / `already_reported` / `unknown_thread`), reply with `preview reply --thread --body`, and end with `preview stop` (with `--force` to clear a record once its process is gone; it refuses while the recorded process is alive) (annotations stay on disk). Previewing uploads nothing; sharing a snapshot happens only from the page's share dialog.
- Define `login --preset agent` as an attended local-agent flow, add `--project <exact-name-or-id>` for fixed-project browser confirmation, and expose session versus rotating refresh-credential lifetimes in `login` and `whoami`. CI guidance now uses token injection, while shared agent platforms use workspace-managed bots outside the model sandbox.
- Report duplicate active project names as the agent-recoverable `project_name_conflict` error from `projects create` and `projects edit`.

## 0.11.3 - 2026-08-20

- Support Windows Credential Manager for saved profiles, resolve Windows config homes without `HOME`, and expose token-store diagnostics from `doctor --json`. The explicit plaintext fallback is now limited to POSIX systems with mode `0600` instead of implying Windows protection from ignored mode bits.
- `profiles import-token` detects workspace-issued bot tokens (`asb_` prefix), imports them as rotating refresh credentials (the first refresh consumes the displayed token; the rotated credential is stored before success is reported), persists `kind: "bot"` in the profile, and adds `--force` to replace an existing profile credential (no-op for API tokens). Rejected bot tokens report `bot_token_invalid`; runtime 401s on bot profiles now point to an admin reissue instead of login/preset/API-token recovery. `profiles list` and `doctor` surface bot profiles.

## 0.11.2 - 2026-08-12

- Direct agents with a user present to project-scoped browser login, and reserve API-token guidance for unattended CI or scripts without browser approval.

## 0.11.1 - 2026-08-12

- Warn in `doctor` when an agent credential's approved project differs from the configured default destination, and provide an `init` command to align them.

## 0.11.0 - 2026-08-12

- Add `login --preset agent` for browser-approved credentials restricted to one project, with scoped defaults and guidance across login, `whoami`, and `doctor`.
- Identify CLI device sessions across login and refresh rotation so users can manage and revoke them from Settings.

## 0.10.2 - 2026-08-09

- Rotate device-login refresh credentials after use and revoke their credential family during `logout`; a failed remote revoke now leaves the local credential intact.

## 0.10.1 - 2026-08-09

- Publish the first npm release covered by the Artifact Share source-available license.

## 0.10.0 - 2026-08-07

- Switch the repository and CLI license to the source-available license. Version 0.10.0 is not published to npm.

## 0.9.0 - 2026-08-05

- `artifacts list --project-id` now lists every artifact you can view in the project, including other members' uploads, with `owner_email`; continue past 50 items with `--cursor`.
- Add `download --project-id <id> --output <dir>` to save a whole project locally, one directory per artifact plus an `index.json` summary.
- Re-running the project download against the same output directory is an incremental sync: unchanged versions are skipped and reported as `unchanged`.
- Add `share --no-slack-notify` to skip the Slack channel announcement for a single post when the destination project has notifications configured.

## 0.8.4 - 2026-07-27

- Route capable coding agents to the CLI even when MCP is available; use remote MCP for chat and temporary sandboxes with uncertain CLI network access.

## 0.8.3 - 2026-07-26

- HTML append inserts content before the closing body tag when present, while Markdown and HTML fragments without that tag still append at the source end.

## 0.8.2 - 2026-07-26

- Add `append` for appending UTF-8 content to single-file Markdown and HTML artifacts.

## 0.8.1 - 2026-07-26

- Document the `artifacts get --json` readback contract in help, bundled skills, and MCP tool descriptions, including `content`, `version_id`, and continuation fields.

## 0.8.0 - 2026-07-15

- Remove the `request-access` command. Sharing is open to everyone at sign-up, so there is no waitlist to join.

## 0.7.1 - 2026-07-14

- Rework `home_audience` guidance in command help and the bundled skill: purpose-based examples for user and repository scopes, the `--visibility` one-time override, and checking the resolved audience with `--scope effective`.

## 0.7.0 - 2026-07-13

- Share without a destination now posts to home, so agents and automation have a predictable first destination.
- Configure `home_audience` for a user or repository to choose whether home posts are private or visible to the workspace.
- Repository settings take precedence over user settings, giving teams a shared default while preserving a personal fallback.

## 0.6.1 - 2026-07-12

- Fix `--insecure-localhost` failing every command with `network_failed` on Node 22/24 by routing all CLI HTTP requests through undici's own fetch

## 0.6.0 - 2026-07-11

- Add Cursor user-scope skill install and update support
- Move automatic skill install and update to user scope by default

## 0.5.2 - 2026-07-09

- Auto-update outdated managed user-scope skills after successful commands

## 0.5.1 - 2026-07-09

- Refresh expired session profiles automatically across authenticated API calls

## 0.5.0 - 2026-06-23

- Add `logout` to remove saved local credentials

## 0.4.1 - 2026-06-22

- Start browser approval automatically during non-interactive JSON login

## 0.4.0 - 2026-06-21

- Expand bundled skill coverage to match current CLI commands
- Refresh CLI login sessions during normal use
- Report outdated managed skills from `doctor`

## 0.1.0 - 2026-06-11

- Initial public releases (0.1.x through 0.3.x): npm publish, agent onboarding with `init` and `open`, bundled skills, `request-access`, and core share, update, download, and comment commands
