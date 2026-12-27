# Upload from Home

A signed-in user chooses `Add a file` on Home, picks a single HTML, Markdown, PDF, or MP4 file (or a built site folder) or pastes Markdown, chooses who can view it, and gets a new file that opens in the viewer and appears on Home.

## Sub-features

- `upload-open` opens the `Turn AI-generated files into shareable links` dialog with the destination `Save to` › `No project`.
- `upload-file` uploads one file from the file chooser.
- `upload-folder` uploads a built static-site folder via `Upload site folder`.
- `upload-paste` publishes pasted Markdown as the first version of a new file, from the `Paste Markdown` tab.
- `home-ai-entry` invites the user to share straight from an AI, and announces the first file that arrives from one.
- `upload-audience` sets who can view before uploading (`Who can view`, a menu button; default `Specific people` for the dev personas, `Everyone in this workspace` for a Google or Microsoft company account).

## How to get to it (user POV)

- Home (`/`) › `Add a file` button.
- `My files` (`/files`) › `Add a file`, and `/?upload=1` (the getting-started link), open the same dialog.
- The button and dialog are shown only when the workspace allows uploads from the web (`selfUploadEnabled`).
- Dragging a file onto the drop area in that dialog.
- The dialog's link `Share straight from your AI without downloading` closes it and opens `/connect`.

## Driving it with Playwright and the CLI

Preconditions:

- Signed in with `signIn(run, { next: '/' })`, and the `Home` heading is visible.

- **Open dialog.** Click `getByRole('button', { name: 'Add a file' })`. A dialog named `Turn AI-generated files into shareable links` shows `Save to` › `No project`.
- **Whole journey.** Run `node .claude/skills/verify-artifactshare/scripts/journeys/home-upload.mjs`. It prints one `ok` line per step and ends with `PASS home-upload`. The evidence is in `evidence/home-upload/`.
- **Choose a file.** Start `page.waitForEvent('filechooser')`, click the button whose name starts with `Drop an HTML / Markdown / PDF / MP4 file` (a single-file chooser), then call `chooser.setFiles(path)` with a file containing a unique marker heading.
- **Result.** Without another click, the page navigates to the new file's viewer (`/a/<id>`). A toast `Uploaded` appears in `Notifications`, the page heading (level 1) is named `<marker>` and holds the title button of the same name, described as `Edit title`, the visibility button reads `Only me · Change who can view`, and the iframe heading matches the marker.
- **Second view.** `page.goto(run.appOrigin)`. A link named with the marker title appears on Home.
- **Choose a folder.** Same as a file, but with `getByRole('button', { name: 'Upload site folder' })`. The chooser accepts a directory (`setFiles(dir)`), and `index.html` or `index.md` must be at its root. The page moves to `/a/<id>`, the title comes from the site's `<title>`, and the iframe renders the site. The journey's folder writes its heading from `assets/app.js`, which proves the folder's other files load.
- **Paste Markdown.** Click `getByRole('tab', { name: 'Paste Markdown' })`, fill `getByRole('textbox', { name: 'Markdown' })`, and click `getByRole('button', { name: 'Upload', exact: true })`, or press Control+Enter (Command+Enter on a Mac) in the field. The page moves to `/a/<id>`, the title is the first heading, and the iframe renders the Markdown. With blank text the dialog stays open, says `Paste some Markdown first.`, and moves focus to the field. After `Escape` and `Add a file`, the tab and the text are still there.
- **AI entry.** No journey drives it. Open Home as a persona that has no files and has viewed none: the link `How to post files` opens `/guides/post-files`, and a region `Turn what your AI makes into a link` takes the place of `Recently seen`, with `Add to Claude`, `Steps for ChatGPT` and the CLI command. After that persona's first CLI `share` with a token, Home shows a `status` region `Your first file shared from your AI` with the file's title and `Open`, for 24 hours, and the guide link and the region are gone. [unobserved] A persona that has a file but no AI share gets a `Connect your AI` button beside `Add a file`, which opens the same routes in a popover.

## Gotchas

- The dialog contains two `input[type=file]` elements (file and folder). Use the file chooser from the visible button rather than guessing which input to fill.
- The dialog copy says uploading needs Google or Microsoft sign-in. Locally, the dev persona session satisfies that requirement.
- One user id in five is held out of the AI entry (`inHomeAiEntryHoldout` in `apps/web/app/lib/home-ai-entry.ts`) and sees the plain `Recently seen` instead, before and after the first share. Persona ids are random per stack, so try another persona before calling a missing entry a bug.
- `Add to Claude` leaves for claude.ai with the production connector URL. Do not click it in a run.
- The file and folder controls are only in the `File` tab, which is selected on a fresh page. Go back to that tab after a paste that was not sent.
- Folder upload needs `index.html` or `index.md` at the folder root. The fixtures under `fixtures/static-sites/` (git-ignored, built by `pnpm fixtures:build`) all have the same title, `Vite + React`, so do not use them when you need to tell uploads apart.
- The page title comes from the HTML `<title>`. Use the marker there as well as in the heading, or the title assertion fails.
