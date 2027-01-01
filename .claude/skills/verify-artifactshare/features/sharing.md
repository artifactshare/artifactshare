# Who can view

The owner changes who can view a file: only specific people (the default for a Free Home file) or anyone with the link. The owner adds specific people by email. The same change is available from the CLI. People without access get a refusal page instead of the file.

## Sub-features

- `share-dialog` opens `Change who can view this file` from the visibility button in the viewer top bar: the audience menu, the pending-change footer, the link expiry field, and the copy actions for a link-shared file.
- `share-people` adds a person by email, and the change applies after `Save`.
- `share-versions` shows each person the versions from when the file was shared with them. The owner sees every version. An earlier version is missing from the history and its URL returns 404.
- `share-denied` shows a refusal page to a signed-in person without access and a sign-in page to a signed-out visitor.
- `share-request` lets a refused person ask for access, and the owner approve it.
- `share-link` turns on link sharing, so a signed-out visitor can open the URL.
- `share-manager` lets a person who can manage the project, or a workspace admin, switch a colleague's file between `Project members` and `Everyone in this workspace`.
- `share-cli` changes visibility with `artifactshare edit <id-or-url> --visibility <value>`.
- `share-text` serves a shared file's text to readers that ask for text: `/a/<id>/text`, and the link host when the `Accept` header prefers `text/markdown` or `text/plain`.

## How to get to it (user POV)

- Viewer top bar › the visibility button (`Only me · Change who can view` for a private file nobody else has been added to, `Specific · Change who can view` once a person is added).
- In the dialog, the audience button (`Specific people …`) opens a menu with `Specific people` and `Anyone with the link`, plus `Project members` for a file in a project and `Everyone in this workspace` in a workspace with a company domain.
- Viewer top bar › `More` › `Change who can view` opens the same dialog.
- `My files` (`/files`, in the left menu, or `See all` beside `My files` on Home; the panel of unopened files on Home adds `See all my files` or `All my files (+N unopened)`) › a file row's `More` › `Who can view` opens the same dialog, with the people already saved.
- `/access-requests?request=<id>`, the link in an access-request notification, takes the approver to `/a/<id>` with the `Access requests` dialog open.
- The `Add a file` dialog › `Who can view` (before uploading).
- Any HTTP client: `GET https://<app>/a/<id>/text`, or the link URL with `Accept: text/markdown`.
- Terminal: `artifactshare edit <id-or-url> --visibility private|workspace|project|link` (for link, `--no-link-expiry` or `--link-expires-at` sets the expiry; without either the workspace default applies), and `artifactshare share <path> --grant-email <email>` or `artifactshare edit <id-or-url> --grant-email <email>` or `--revoke-email <email>`.

## Driving it with Playwright and the CLI

Preconditions:

- `stack.mjs doctor` is all `ok`. The journey shares its own private file as `Free owner`.

- **Whole journey.** Run `node .claude/skills/verify-artifactshare/scripts/journeys/sharing.mjs`. It prints one `ok` line per step and ends with `PASS sharing`. The evidence is in `evidence/sharing/`.
- **Project manager.** Run `node .claude/skills/verify-artifactshare/scripts/journeys/project-audience.mjs`. `Team member` creates a project, `Team owner` posts a file into it, and `Team member` opens `More` › `Change who can view`. The audience menu holds only the two company audiences, there is no people field, and `edit --visibility link` is refused. The journey gives the Team workspace a company domain, because `Everyone in this workspace` needs one; without it the menu item does not appear.
- **Slack on a first share.** Run `node .claude/skills/verify-artifactshare/scripts/journeys/share-slack.mjs`. In a project with a Slack channel, the sharing dialog and the Move dialog say that the channel will be notified and offer `Do not notify Slack this time`. The first share queues one message; a skipped share, a re-share, and a project without a channel queue none. The project's `Activity` shows each first share once. The journey reads the queue in the run's D1 and never calls Slack.
- **Refused member.** `signIn(run, { persona: 'Plus owner', next: '/a/<id>' })`. `Plus owner` is in another workspace, so a grant lets it view and never edit. The page shows the heading `You can't view this file`, the signed-in email, and the `Request access` (only for a verified email, which the personas have) and `Switch account` buttons. No viewer frame.
- **Request and approve.** No journey drives it. As the refused member, click `Request access`: the page reads `Your access request has been sent. Please wait for approval.` As the owner, open the account menu › `Access requests`, choose the request under `Received (<n>)` in the `Access requests` dialog, and click `Approve and share`. After a reload the member sees the content in the iframe.
- **Open dialog.** As the owner, click `Only me · Change who can view`. A dialog named `Change who can view this file` shows `Specific people` with `People including you: 1` and the owner row (`Free owner(you)`, `· Owner`).
- **Add a person.** Fill the `Enter a name or email address` combobox with the `Plus owner` persona email (`dev-plus-owner` at the `artifactshare.local` domain), then click `Add` (exact). The count becomes 2, and the new row reads `Plus owner … · Viewer Unsaved` with a `Remove …` button. `Cancel` and `Save` buttons appear. Click `Save`, and `Unsaved` disappears.
- **Allowed member.** Reload the member's page. The file content renders in the iframe.
- **Grant via CLI.** `runCli(..., ['edit', url, '--grant-email', email, '--json'], { token })` on a private file exits `0`, and that persona then sees the content in the iframe. `--revoke-email` with the same address exits `0`, and after a reload that persona sees `You can't view this file` again.
- **From a file row.** On `/files`, the row (`[data-slot="file-row"]` with the title) has a `More` button whose menu has `Who can view`. It opens `Change who can view this file` with the saved people (`People including you: 2` after one grant).
- **Signed-out visitor.** Use `launchBrowser()` (no cookies) and open the URL. The page shows `Sign in to view this file` with `Continue with Google`, `Sign in with Microsoft`, and `Sign in with email`. No viewer frame.
- **Dialog footer.** With nothing changed the footer (`[data-slot="dialog-footer"]`) holds one button, `Done`. A pending change adds `Cancel` before `Save`. Clicking `Done` with nothing pending posts no save.
- **Audience menu.** The audience button is named after the current audience, so locate it as the dialog's collapsed menu button (`getByRole('button', { expanded: false })`), then pick a `menuitemradio` named after `upload.visibility.<visibility>`. The people list is shown for `private`, `workspace` and `project`, not for `link`.
- **Link expiry.** Choosing `Anyone with the link` shows the `Link expiry date` textbox filled with the policy default (30 days out on a Free workspace) and a `No expiration` checkbox. Below it, a hint gives the relative expiry and, with a workspace maximum, the latest date allowed. `Save` stays pressable: pressing it with an empty date posts nothing, moves focus to the date field, sets `aria-invalid`, and adds a message to its `aria-describedby`: `Pick <date> or a later date, or select No expiration.`, or `Pick a date between …` when the workspace has a maximum. A valid date clears the message as it is typed. Enter in the date field saves. Abandoning an expiry edit by switching the audience back leaves nothing to save.
- **What Save posts.** The journey watches `POST /api/shareables/<id>/save`. Switching to link and saving posts `{"visibility":"link"}`; adding a person and restoring the expiry date posts only `{"addEmails":[…]}`; `No expiration` posts `{"link_expires_at":null}`, and unchecking it restores the finite default and posts that date. While the save is in flight (held with `page.route`), the audience button and `Save` are `aria-disabled` (never `disabled`, so they keep focus and the menu stays closed), the expiry field is read-only, and the footer's `status` announces the save.
- **Copy actions.** A link-shared file's dialog shows the read-only `Share link` field, `Copy link`, and `Open as a recipient` (`target="_blank"`, `rel="noopener noreferrer"`) with the same URL. With clipboard permissions granted, `Copy link` writes that URL to the clipboard, the already-mounted `[data-copy-status]` live region announces it, and a signed-out visitor opens the copied URL. The announcement clears after 2.2s.
- **Link sharing via CLI.** `runCli(..., ['edit', url, '--visibility', 'link', '--no-link-expiry', '--json'], { token })` exits `0`. The signed-out visitor who opens the same `/a/<id>` URL now sees the content, after a redirect to the link host (`https://<id>.localhost:<port>/`), so do not assert the final URL. The owner's top-bar button reads `Link sharing · Change who can view`.
- **Expired link.** No journey drives it. Share with `--visibility link --link-expires-at <a UTC time under a minute away>`. Once it passes, a signed-out visitor sees `We can't find this file`, and the link's `/text` answers 404. The owner's `/a/<id>` shows `This link has expired. Set a new expiry date and save to republish it.` with `Set a new expiry`, which opens the dialog with focus on the audience button. The dialog has its own `Set a new expiry`, which fills `Link expiry date` 30 days out and focuses it; then `Save`.
- **Text for agents.** Share a Markdown file as `Plus owner` with `share <file> --visibility link --no-link-expiry --json`, then `curl` the link URL (`https://<id>.localhost:<port>/`) with `Accept: text/markdown`: `200`, `content-type: text/markdown`, `vary: Accept`, and the file's Markdown as the body. `/a/<id>/text` on the app origin answers the same status, type and body, with no `Accept` in `vary`. With a browser `Accept` the link URL serves the viewer HTML, whose head carries `<link rel="alternate" type="text/markdown" href="…/a/<id>/text">`.

## Gotchas

- The visibility button's accessible name is `<current audience> · Change who can view`, so it changes with the state. Match on the `Change who can view` suffix when the state is unknown.
- Adding a person does nothing until `Save`. A test that stops at `Add` proves nothing.
- `edit --visibility link` without an expiry option succeeds with the workspace default expiry (30 days out on a Free workspace, in `data.share.link_expires_at`). Pass `--no-link-expiry` or `--link-expires-at` when the expiry matters; the two cannot be combined.
- Email invitations are not delivered locally. Prove access by signing in as the other persona, not by checking an inbox.
- A save that leaves the file private closes the dialog, so read the saved state by reopening it. A save that leaves the file link-shared keeps it open.
- The grant input commits a valid address on blur, so after the audience menu restores focus, press `Enter` in the input instead of clicking `Add`.
- The local link URL is `https://<id>.localhost:<app port>/`, which Chromium resolves to loopback. For `curl`, add `--resolve <id>.localhost:<port>:127.0.0.1 -k`.
- The text output answers `404 Not found` to a signed-out reader of a link file in a low-trust workspace (`modules/sharing/link-trust.server.ts`). A brand-new `Free owner` workspace counts as low-trust, so a link shared by the `sharing` journey gives 404 there; prove the text output as `Plus owner`.
- The public repo scan rejects literal email addresses in tracked files. Build persona emails in code (the journey joins the two parts).
