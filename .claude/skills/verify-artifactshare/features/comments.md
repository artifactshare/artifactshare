# Comments

People viewing a file open the Comments panel to read threads, select text inside the file to start an inline comment, reply, and resolve. Agents and scripts do the same through `artifactshare comments`.

## Sub-features

- `comments-panel` opens the `Comments` dialog with `Open` / `All` / `Resolved` tabs.
- `comments-inline` starts a thread by selecting text in the rendered file.
- `comments-whole-file` posts a comment on the whole file from the box at the bottom of the panel, on a static site or a video. An HTML or Markdown file has no box.
- `comments-pdf-page` posts from the same box on the PDF page shown, or on the whole file once the page is removed.
- `comments-cli-post` posts a comment, optionally anchored with `--quote` on a single HTML or Markdown file, from the CLI.
- `comments-reply-resolve` replies to a thread and resolves it.
- `comments-go-to-text` scrolls the file to the text a thread quotes, including inside places that scroll on their own.

## How to get to it (user POV)

- Viewer (`/a/<id>`) › the `Comments` button in the top bar. A signed-out visitor has no such button.
- A thread's `Copy link` URL (`/a/<id>?comment=<thread id>`) opens the panel at that thread, on the `Resolved` tab if it is resolved.
- Select text inside the file content, then `Add comment` (a chip reading `Comment` that floats next to the selection, below it or above when there is more room).
- Click the badge on commented text in the file to open that thread in a `Text comment` region beside it.
- Terminal: `artifactshare comments list|post|resolve|reopen|edit|delete <id-or-url>`.
- Viewer › `Comments` › a thread › `More actions` › `Go to text` (the thread card is also a hit area for the same jump).

## Driving it with Playwright and the CLI

Preconditions:

- `stack.mjs doctor` is all `ok`. The journey shares its own file and creates its own token.

- **Whole journey.** Run `node .claude/skills/verify-artifactshare/scripts/journeys/comments.mjs`. It prints one `ok` line per step and ends with `PASS comments`. The evidence is in `evidence/comments/`.
- **CLI post.** `runCli(..., ['comments', 'post', url, '--body', body, '--quote', 'brown fox', '--json'], { token })` exits `0`. `data.thread.status` is `open`, and `data.thread.anchor.quoted_text` is the quote.
- **Open panel.** Click `getByRole('button', { name: 'Comments', exact: true })`. A dialog named `Comments` shows the `Comment filter` tablist with `Open` selected. Each thread is an `article` showing the quote in curly quotes (`“brown fox”`), the author (`Free owner`), the body, and the `Resolve`, `More actions`, `Comment actions`, and `Reply` buttons. A new HTML or Markdown file shows `No comments here` / `Select text in the file to add a comment.`
- **Inline comment.** Close the panel, then triple-click a paragraph inside `page.frameLocator('iframe').first()`. A chip named `Add comment` (visible text `Comment`) appears next to the selection. Click it to open a region named `Add comment` with a blockquote of the selection, a `New comment` textbox, and a `Comment` button that stays disabled until you type. Fill the textbox and click `Comment` (exact). The region closes, and the panel lists the new thread.
- **Whole file.** No journey drives it. Share a site folder and open the panel: it shows `No comments here` / `Add a comment on the whole file from the box below.` Fill the `New comment` textbox in the dialog and click `Post`. The thread is an `article` that reads `Whole file` in place of a quote.
- **PDF page.** No journey drives it. Share a PDF and open the panel: a chip above the box reads `Page 1`. `Post` makes a thread that reads `p.1`. Click `Remove page 1 and comment on the whole file` first, and the thread reads `Whole file`.
- **Quote on another kind of file.** `comments post <site url> --body … --quote … --json` exits `1` with `error.code` `quote_unsupported`.
- **Thread beside the text.** No journey drives it. With the panel closed, click `.ash-comment-highlight-badge` in the frame. A region named `Text comment` holds `Resolve` (then `Reopen`), `More actions`, `Comment actions`, `Reply` and `Close`. Its `Reply` textbox is open from the start, with no `Cancel`, and goes away once the thread is resolved. `Escape` closes the region.
- **Edit and delete.** No journey drives it. `Comment actions` on a message offers `Edit` and `Delete`. `More actions` on a thread offers `Copy link` and `Delete`, and in the panel also `Go to text` when the quoted text is found. `Delete` asks `Delete this conversation?`; after `Delete`, `comments list --json` no longer has the thread.
- **Reply.** In the thread, click `Reply`. A `Reply` textbox (placeholder `Write a reply`), `Cancel`, and a `Reply` button that submits take the place of the one you clicked, and `Resolve` is disabled once the draft has text (an empty draft leaves it enabled). Submit with `Reply`. The textbox closes, and the reply shows as a paragraph in the thread.
- **Resolve.** Click `Resolve`. The thread leaves the `Open` tab and is listed under the `Resolved` tab.
- **Go to text.** Post a comment quoting text far down the file, inside a box that scrolls (`overflow: auto`) holding a code block that scrolls sideways (`overflow-x: auto`). Open the panel, then `More actions` › `Go to text` on the thread. The file scrolls, the box scrolls down, and the code block scrolls sideways until the quoted text is inside each of them and inside the frame. A thread quoting text near the start of a line higher up scrolls the code block back and the box back up.
- **Resolved threads keep their text.** When an open thread and a resolved thread quote the same text, the text is marked once (one `.ash-comment-highlight-badge`, one `CSS.highlights` entry), the resolved thread shows its quote instead of `Quoted text not found in this version`, and `Go to text` on it still jumps.
- **Measuring.** The file is in the sandbox frame: `page.frames().find((frame) => frame.url().includes('usercontent'))`, then `frame.evaluate` builds a range over the quoted text and reads `getClientRects()[0]`. Compare it with each scrolling element's shown area (`getBoundingClientRect` offset by `clientLeft`/`clientTop`, sized by `clientWidth`/`clientHeight`) and with `document.documentElement.clientWidth`/`clientHeight`.
- **Second view.** `runCli(..., ['comments', 'list', url, '--json'], { token })` exits `0`, and its stdout contains both thread bodies and the reply.

## Gotchas

- `getByRole('button', { name: 'Comments' })` without `exact: true` also matches the title button when the file title contains "comments". The `Comment` button in the composer needs `exact: true` too.
- `Meta+Enter` and `Control+Enter` in the reply box submit the reply, the same as the `Reply` button.
- In the panel, `Resolve` is disabled while the reply draft has text. Submit or cancel the draft first. An open but empty draft does not block it, and in the `Text comment` region a draft never does.
- [unobserved] The chip reads `Comment` only with a fine pointer. On a touch (coarse pointer) context it docks and reads `Add comment`; its accessible name is `Add comment` either way.
- The selection happens inside the sandbox iframe, on another origin. The `Add comment` button and the composer appear in the parent page, not in the frame.
- Assert on unique body text, not on counts. Other journeys on the same run may have added threads.
- There is no `comments add`. The command is `comments post`.
- The thread card holds a full-size button named `Go to text` for the keyboard. Clicking it with Playwright fails, because the card's own text sits above it; use `More actions` › `Go to text`.
- Highlights paint once the frame is ready and the anchors resolve, whether or not the panel is open. Read the text's place in a loop until two reads match: the jump moves the page, then each scrolling ancestor.
- Two open threads on the same text are marked twice, one per thread. Resolving one leaves a single mark, and the resolved thread still jumps.
