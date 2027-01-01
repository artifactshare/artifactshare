# Move a private file into a project

An owner moves a private file into a project from the viewer or the CLI. Moving it into a members-only project shares it with the project's members unless the owner opts out or the project has members from outside the workspace. Moving it into an `Everyone in this workspace` project keeps who can view it as it was.

## Sub-features

- `move-adopt`: the web Move dialog into a members-only project, with `Also share with project members` checked (the default). The file's visibility becomes `project`.
- `move-keep`: the same dialog with that checkbox cleared. The file stays private.
- `move-everyone`: the dialog into an `Everyone in this workspace` project. It shows no checkbox and says who can view stays the same for a private file.
- `move-preview`: before the move, the dialog lists who `Will be able to view` and who `Will no longer be able to view`, with warnings for people outside the organization, for later workspace members, and for losing your own access.
- `move-external`: the dialog into a members-only project with a member from outside the workspace. It shows no checkbox, says who can view stays the same, and the file stays private.
- `move-cli`: `move <id> --project-id <id>` reports `share.audience`, and `--keep-visibility` keeps the file private.
- `move-member-opens`: a project member who holds no grant opens the moved file.
- `move-member-refused`: a project member who may post but not manage cannot move a colleague's file where other people can view it. The CLI answers `forbidden`, and the file stays.

## How to get to it (user POV)

- Viewer (`/a/<id>`) › `More` › `Move to another place`. A dialog named `Choose a destination` lists the projects as radios.
- Viewer › the location button beside the title, named `<project, or No project> · Move to another place`, opens the same dialog.
- `My files` › tick `Select <title>` on your own rows › `Move to another place` in the bar at the bottom. The same `Choose a destination` dialog opens for several files, and a toast reads `Moved <ok> of <total> files`. When a private file is selected and the project could adopt it, the dialog has `Also share Specific people files with project members`, checked. Private files moved into a project with people from outside the workspace stay private.
- `My files` (`/files`) › a file row's `More` › `Move` opens the same dialog. So does your own file's row on a project page and on its `/files` page.
- CLI: `artifactshare move <id> --project-id <project id> [--keep-visibility]`. `edit <id> --project-id <id> --visibility private` moves it and keeps it private.

## Driving it with Playwright and the CLI

The journey is `scripts/journeys/move-project-audience.mjs`. It signs in as `Team owner` and makes its own token, projects and files.

- **Setup.** CLI `projects create <name> --visibility private` (members-only) and `projects create <name>` (Everyone), then `share <file> --visibility private`.
- **Dialog.** Open `/a/<id>`, click `More` › `Move to another place`, then the project's radio in `Choose a destination`. Into the members-only project the checkbox `Also share with project members` starts checked. Into the Everyone project there is no checkbox, and the text `move.audienceKeptWorkspaceProject` appears. The journey captures both in ja light and dark, on desktop and phone.
- **Preview.** The checkbox and the list of people appear after the dialog has checked the destination, and `Move` stays disabled until then. Wait for the checkbox or the text, not for a fixed time. Into the members-only project, which has `Team member`, the dialog lists that person under `Will be able to view`.
- **Adopt.** Leave the box checked and click `Move` (exact). The toast reads `Moved to <project> and shared with its members`, and a CLI read shows `visibility: project`.
- **Keep.** Clear the box and click `Move`. A CLI read shows the file still private.
- **CLI.** `move` into the members-only project returns `share.audience.kind = adopted_project` and `share.visibility = project`. With `--keep-visibility` it returns `kept_private` with `reason = requested`. Into the Everyone project it returns `kept_private` with `reason = workspace_project`. `edit --project-id <id> --visibility private` leaves it private.
- **Outside member.** The journey does not drive this. Sign in once as `Plus owner`, add that address to a members-only project with `projects edit <id> --add-email`, then move a private file there. The dialog shows `move.audienceKeptExternalMembers` and no checkbox, the toast reads `Moved to <project>`, and the CLI returns `kept_private` with `reason = external_members` and a `hint`.
- **Member.** Add `Team member` with `projects edit <id> --add-email <member>`, sign in as `Team member` at `/a/<id>`, and the iframe heading shows the marker.
- **Refused member.** With a token of `Team member`, `move` a file that `Team owner` shared with the Everyone project into the members-only project. The CLI exits with `forbidden`, and `artifacts get` as `Team owner` still names the Everyone project.

## Gotchas

- For several files, the dialog says `Who can view changes for <n> of <total> files.` and merges the people of all of them. A person who keeps access to some of the files but loses others is listed as losing access.
- Moving a file with `project` visibility to `No project` makes it private, so only its owner and individual grantees keep it. A file shared by link keeps its link. An admin who moves another person's `project` file there loses access and lands on the home list.
- The checkbox `Select <title>` shows on hover, at desktop width only.
- Only a private file adopts the audience, and only when it moves into a different project. A file that is already in the project, or is not private, reports `unchanged`. So does another person's private file moved by a workspace admin: it moves and stays private.
- The `Move` button fades in from its disabled state. Capture it once it settles.
- Build the dialog's names from the catalog with `uiText(locale, …)` (`move.title`, `move.shareWithProject`, `vw.more`, `vw.move`), because the journey drives Japanese too.
