# Move a private file into a project

An owner moves a private file into a project from the viewer or the CLI. Moving it into a members-only project shares it with the project's members unless the owner opts out. Moving it into an `Everyone in this workspace` project keeps who can view it as it was.

## Sub-features

- `move-adopt`: the web Move dialog into a members-only project, with `Also share with project members` checked (the default). The file's visibility becomes `project`.
- `move-keep`: the same dialog with that checkbox cleared. The file stays private.
- `move-everyone`: the dialog into an `Everyone in this workspace` project. It shows no checkbox and says who can view stays the same.
- `move-cli`: `move <id> --project-id <id>` reports `share.audience`, and `--keep-visibility` keeps the file private.
- `move-member-opens`: a project member who holds no grant opens the moved file.

## How to get to it (user POV)

- Viewer (`/a/<id>`) › `More` › `Move to another place`. A dialog named `Choose a destination` lists the projects as radios.
- CLI: `artifactshare move <id> --project-id <project id> [--keep-visibility]`. `edit <id> --project-id <id> --visibility private` moves it and keeps it private.

## Driving it with Playwright and the CLI

The journey is `scripts/journeys/move-project-audience.mjs`. It signs in as `Team owner` and makes its own token, projects and files.

- **Setup.** CLI `projects create <name> --visibility private` (members-only) and `projects create <name>` (Everyone), then `share <file> --visibility private`.
- **Dialog.** Open `/a/<id>`, click `More` › `Move to another place`, then the project's radio in `Choose a destination`. Into the members-only project the checkbox `Also share with project members` starts checked. Into the Everyone project there is no checkbox, and the text `move.audienceKeptWorkspaceProject` appears. The journey captures both in ja light and dark, on desktop and phone.
- **Adopt.** Leave the box checked and click `Move` (exact). The toast reads `Moved to <project> and shared with its members`, and a CLI read shows `visibility: project`.
- **Keep.** Clear the box and click `Move`. A CLI read shows the file still private.
- **CLI.** `move` into the members-only project returns `share.audience.kind = adopted_project` and `share.visibility = project`. With `--keep-visibility` it returns `kept_private` with `reason = requested`. Into the Everyone project it returns `kept_private` with `reason = workspace_project`. `edit --project-id <id> --visibility private` leaves it private.
- **Member.** Add `Team member` with `projects edit <id> --add-email <member>`, sign in as `Team member` at `/a/<id>`, and the iframe heading shows the marker.

## Gotchas

- Only a private file adopts the audience, and only when it moves into a different project. A file that is already in the project, or is not private, reports `unchanged`.
- The `Move` button fades in from its disabled state. Capture it once it settles.
- Build the dialog's names from the catalog with `uiText(locale, …)` (`move.title`, `move.shareWithProject`, `vw.more`, `vw.move`), because the journey drives Japanese too.
