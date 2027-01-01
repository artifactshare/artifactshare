# Projects

Users create a project in their workspace as a shared destination for files from the same workstream, then share files into it from the UI or the CLI. The project's file list shows those files.

## Sub-features

- `project-create` creates a project from the Projects page.
- `project-create-cli` creates a project with `artifactshare projects create`.
- `project-share-cli` shares a file into a project with `--project <name>` or `--project-id <id>`.
- `project-files` lists the project's files at `/projects/<id>/files`, grouped under the viewer's local date headings, with the file count in the page header.
- `project-archive` archives a project from its menu or with `artifactshare projects edit <id> --archive`, and lists it, with its file count, at `/projects/archived`.
- `project-view-only` lets the other members of a workspace project only view it: `Project menu` › `Edit` › `People at your company can only view`, or `artifactshare projects edit <id> --workspace-default-role viewer|contributor`.
- `project-new-badge` shows `<n> new` beside a followed project in the left menu, on `/projects` and in Home's `Projects` rail. It counts other people's files that the project could first see since the viewer last opened the project page, so an older private file shared later counts.

## How to get to it (user POV)

- Left menu (the `Menu` navigation) › `Projects` › `/projects` › `Create`. Under `Projects`, a list named `Followed projects` links to the projects the viewer follows (creating one follows it), at most 8, then `All projects` when there are more. At 800px the same menu opens as a drawer from the button `Menu`; at 390px the bottom bar has `Home`, `My files`, `Projects` and `Menu`. On `/projects`, `Follow` is on each row under `Projects you can follow`.
- Home › `Projects` rail › `See all`.
- `/projects` › `Show archived (<n>)` (a checkbox shown only when there are archived projects) › an archived row opens `/projects/archived`, where a manager's row has `Restore` and `Delete`.
- Terminal: `artifactshare projects create <name>`, `artifactshare projects list`, `artifactshare projects edit <id> --archive` or `--unarchive`, `artifactshare projects edit <id> --workspace-default-role viewer|contributor`, `artifactshare share <path> --project <name>`.
- Project page › `Project menu` › `Edit` (`Edit project` dialog). It shows `Edit`, `Archive` and `Delete` to the creator, a workspace owner or admin, and an audience member with Can manage in the project's workspace (`modules/access/roles.ts`), next to `Slack notifications`, `Default skill` and `Unfollow`. A follower who cannot manage the project sees only `Slack notifications` and `Unfollow`. [unobserved] Only the creator was driven; a non-creator manager is expected to see the same items and `Restore` on `/projects/archived`.

## Driving it with Playwright and the CLI

Preconditions:

- `stack.mjs doctor` is all `ok`. The journey signs in as `Free owner` and creates its own token.

- **Whole journey.** Run `node .claude/skills/verify-artifactshare/scripts/journeys/projects.mjs`. It prints one `ok` line per step and ends with `PASS projects`. The evidence is in `evidence/projects/`.
- **Create in UI.** On `/projects` (heading `Projects`, level 1), click `Create` (exact). A dialog named `Create project` shows a `Name` textbox, `Add a description`, a group named `Who can view` with two radios whose names start with `Everyone in this workspace` (checked by default) and `Project members only` and go on with their description line, so match them by prefix (`{ name: /^Everyone in this workspace/ }`), and `Cancel` / `Create`. Fill `Name` and click `Create`. The browser moves to `/projects/<id>`, whose level-1 heading is the project name.
- **Share into it.** `runCli(..., ['share', file, '--project', name, '--json'], { token })` exits `0`. `data.destination.type` is `project` with the `project_id`, and `data.share.visibility` is `project`.
- **Project files.** Open `/projects/<id>/files`. A link named with the file title is listed, under one level-2 date heading per calendar day (`Today` for a file shared on the run's day). The page header reads `<file count> · By creation date`, and an empty project shows the `No files yet` state with a zero count. Read a count label from the catalog (`countedLabel(locale, 'project.fileCount', n)`) instead of pinning its wording.
- **Date headings only after hydration.** The heading uses the viewer's time zone, so the server-rendered list has none: a context with `javaScriptEnabled: false` (a copy of the signed-in `storageState`) shows every row and no level-2 heading, and the hydrated page logs no hydration error.
- **Mobile navigation.** At a phone viewport (390x844) `nav[data-bottom-tab-bar]` is visible on the files subpage; at 1280 it is not.
- **Japanese browser.** A context with `locale: 'ja'` shows the Japanese count label and a Japanese date heading (`今日`).
- **Archive.** On `/projects/<id>`, the `Project menu` button opens a menu with `Archive`; its alert dialog `Archive this project?` confirms with `Archive`, and the browser returns to `/projects`. `/projects/archived` (heading `Archived projects`, level 1) lists the project in a `listitem` whose text is `<file count> · Archived <time>`, and keeps both the `Menu` navigation and the bottom tab bar.
- **Create via CLI.** `runCli(..., ['projects', 'create', name, '--json'], { token })` exits `0`. `projects list --json` includes both projects, and `/projects` lists a link named with the CLI project.
- **Archive via CLI.** `runCli(..., ['projects', 'edit', id, '--archive', '--json'], { token })` exits `0`, and `/projects/archived` lists the project in a `listitem` that includes the zero file count. The row text also holds the project name and a `Restore` button, so match with `includes`.
- **Delete.** No journey drives it. `Project menu` › `Delete` on a project with files opens an alert dialog `This project can't be deleted` with only `Close`. When the viewer sees no files there, it asks `Delete <name>?`; `Delete` returns to `/projects` with the toast `Deleted <name>`. If the project still holds a skill, which its file list leaves out, the dialog stays open and the toast reads `Move its files out first, then delete it.`
- **Members only view.** As `Team owner`, create a project (it defaults to `Everyone in this workspace`), open `Project menu` › `Edit`. The `Edit project` dialog shows the checkbox `People at your company can only view` only while `Everyone in this workspace` is selected. Check it and click `Save`. As `Team member`, `/projects/<id>` opens with the project heading and no `Add a file` button. `projects edit <id> --workspace-default-role contributor --json` exits `0` with `data.project.workspace_default_role: "contributor"`, and after a reload the member has `Add a file` (two buttons while the project is empty, in the header and in the empty state, so take `.first()`); `viewer` takes it away again. `projects list --json` does not include `workspace_default_role`, so read it from the `edit` response.
- **New badge.** No journey drives it. `Team owner` shares a file into a project with `--visibility private`. `Team member` clicks `Follow` on the project page and sees no badge on `/projects`. After the owner runs `edit <id> --visibility project`, the member's `/projects`, left menu and Home show `1 new`. Opening the project page clears it, and the owner never sees one for their own file.

## Gotchas

- The left menu links to followed projects, so scope a project link on `/projects` to `main`. On a shared file (`/a/<id>`), the button `Menu` (exact) opens the same menu, with `Search` at the top and `Settings` at the foot.
- A Free persona can have 5 projects that are not archived (`PLAN_PROJECT_LIMITS`). The projects journey archives both projects it creates, so it leaves the count as it found it; a hand-driven run that does not archive uses up the slots. If `Create` is refused on a busy run, record the message and retry with `Plus owner` or `Team owner` before calling it a bug.
- A project share defaults to `project` visibility. Pass `--visibility` explicitly when asserting on audience.
- `/projects/archived` also matches `/projects/<id>`, so exclude it when waiting for the new project's URL.
- The date heading appears only after hydration, so wait for the heading instead of reading it right after the file row appears.
- The project page summary and the archived row use the same counted label as the files subpage, so assert the label, not a hand-written count.
