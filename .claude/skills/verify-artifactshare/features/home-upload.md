# Upload from Home

A signed-in user chooses `Add a file` on Home, pastes Markdown or picks a single HTML, Markdown, PDF, or MP4 file (or a built site folder), chooses who can view it, clicks `Upload`, and gets a new file that opens in the viewer and appears on Home.

## Sub-features

- `upload-open` opens the `Add a file` dialog (`Add to <project>` from a project), whose body is the Markdown field.
- `upload-file` uploads one file from the file chooser.
- `upload-folder` uploads a built static-site folder via `Folder`.
- `upload-paste` publishes pasted or typed Markdown as the first version of a new file, from the block editor that fills the dialog. Formatted text on the clipboard is turned into Markdown.
- `upload-pictures` puts pictures into the Markdown, pasted, dropped, or chosen with `File` or the `Image` block.
- `home-ai-entry` invites the user to share straight from an AI, and announces the first file that arrives from one.
- `upload-slack`: from the page of a project with a Slack channel, the dialog says `Posting will send the file name and link to #<channel>.` and offers `Do not notify Slack this time`.
- `upload-audience` sets who can view before uploading (a button beside `Upload` named `Who can view: <audience>`; on Home and `My files` the default is `Only me` for the dev personas and `Everyone in this workspace` for a Google or Microsoft company account; from a project it is `Members`, or `Everyone in this workspace` when the project is open to the workspace).

## How to get to it (user POV)

- Home (`/`) › `Add a file` button.
- `My files` (`/files`) › `Add a file`, and `/?upload=1` (the getting-started link), open the same dialog.
- The button and dialog are shown only when the workspace allows uploads from the web (`selfUploadEnabled`).
- Dropping a file or folder anywhere on that dialog.
- The dialog's link `Connect your AI`, beside its title, opens `/connect` in another tab.

## Driving it with Playwright and the CLI

Preconditions:

- Signed in with `signIn(run, { next: '/' })`, and the `Home` heading is visible.

- **Open dialog.** Click `getByRole('button', { name: 'Add a file' })`. A dialog named `Add a file` shows an empty `Markdown` field, `File`, `Folder`, `Who can view: Only me`, and `Upload`.
- **Whole journey.** Run `node .claude/skills/verify-artifactshare/scripts/journeys/home-upload.mjs`. It prints one `ok` line per step and ends with `PASS home-upload`. The evidence is in `evidence/home-upload/`.
- **Choose a file.** Start `page.waitForEvent('filechooser')`, click `getByRole('button', { name: 'File', exact: true })` (the chooser takes several files, so that several pictures can go into the Markdown at once; one document replaces the editor), then call `chooser.setFiles(path)` with a file containing a unique marker heading. The dialog shows the file's name, its size, and `Remove`, and nothing is sent yet. Click `Upload`.
- **Result.** The page navigates to the new file's viewer (`/a/<id>`). A toast `Uploaded` appears in `Notifications`, the page heading (level 1) is named `<marker>` and holds the title button of the same name, described as `Edit title`, the visibility button reads `Only me · Change who can view`, and the iframe heading matches the marker.
- **Second view.** `page.goto(run.appOrigin)`. A link named with the marker title appears on Home.
- **Choose a folder.** Same as a file, but with `getByRole('button', { name: 'Folder', exact: true })`. The chooser accepts a directory (`setFiles(dir)`), and `index.html` or `index.md` must be at its root. The page moves to `/a/<id>`, the title comes from the site's `<title>`, and the iframe renders the site. The journey's folder writes its heading from `assets/app.js`, which proves the folder's other files load.
- **Paste Markdown.** Click `getByRole('textbox', { name: 'Markdown' })`, type the text with `page.keyboard.type`, and click `getByRole('button', { name: 'Upload', exact: true })`, or press Control+Enter (Command+Enter on a Mac) in the field. The page moves to `/a/<id>`, the title is the first heading, and the iframe renders the Markdown. With blank text the dialog stays open, says `Paste some Markdown or choose a file.`, and moves focus to the field. After `Escape` and `Add a file`, the text is still there.
- **Pictures.** The journey pastes a picture and fills its description, a textbox named `Describe <file name>` inside the editor. Choosing two PNG files with `File` adds both to the text in the same way, and the editor stays on screen.
- **Blocks.** No journey drives it. A toolbar named `Formatting` holds `Add a block`, `Bold`, `Italic`, `Strikethrough`, `Code`, `Link`, `Outdent`, `Indent`, `Undo` and `Redo`. Typing `/` on an empty line opens a list of `option`s, from `Text` and `Heading 1` to `Table` and `Divider`; choosing `Heading 2` makes the line a level-2 heading in the editor.
- **Cancel an upload.** No journey drives it. Hold `POST /api/shareables/uploads` with `page.route`, click `Upload`, then `Cancel`, which takes the place of `File` and `Folder` while the file is sent. The dialog stays open with the text and says `Upload canceled. If it had already finished, it will appear in your files.`
- **AI entry.** No journey drives it. Open Home as a persona that has no files and has viewed none: the link `How to post files` opens `/guides/post-files`, and a region `Turn what your AI makes into a link` takes the place of `Recently seen`, with `Add to Claude`, `Steps for ChatGPT` and the CLI command. Once that persona approves a CLI sign-in and before its AI posts anything, the region's title is `Waiting for a file from your AI`. After that persona's first CLI `share` with a token, Home shows a `status` region `Your first file shared from your AI` with the file's title and `Open`, for 24 hours, and the guide link and the region are gone. [unobserved] A persona that has a file but no AI share gets a `Connect your AI` button beside `Add a file`, which opens the same routes in a popover.

## Gotchas

- The Markdown field is a rich text editor, not a textarea. `fill('# Title')` leaves a paragraph that reads `# Title`; typed with the keyboard, the same text becomes a heading.
- The dialog contains three `input[type=file]` elements while the editor shows (file, folder, and the editor's `Image`), and two once a file is chosen. Use the file chooser from the visible button rather than guessing which input to fill.
- Uploading needs Google or Microsoft sign-in. Locally, the dev persona session satisfies that requirement.
- One user id in five is held out of the AI entry (`inHomeAiEntryHoldout` in `apps/web/app/lib/home-ai-entry.ts`) and sees the plain `Recently seen` instead, before and after the first share. Persona ids are random per stack, so try another persona before calling a missing entry a bug.
- `Add to Claude` leaves for claude.ai with the production connector URL. Do not click it in a run.
- The Markdown field is not on screen while a file is chosen. `Remove` brings it back with its text.
- Folder upload needs `index.html` or `index.md` at the folder root. The fixtures under `fixtures/static-sites/` (git-ignored, built by `pnpm fixtures:build`) all have the same title, `Vite + React`, so do not use them when you need to tell uploads apart.
- The page title comes from the HTML `<title>`. Use the marker there as well as in the heading, or the title assertion fails.
