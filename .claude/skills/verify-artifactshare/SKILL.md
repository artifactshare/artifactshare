---
name: verify-artifactshare
description: Launch a private local Artifact Share stack (web app + sandbox Worker, empty D1/R2) and prove behavior the way a user sees it, through the browser UI (Playwright, dev persona sign-in) and the artifactshare CLI. Use when you need evidence that a change to apps/web or packages/cli works in the real app, not just in unit tests, or to reproduce a user-facing bug.
---

# Verify Artifact Share

Artifact Share's primary surface is the web app (`apps/web`, React Router on the Cloudflare Vite plugin). Users reach it two ways: the browser UI and the `artifactshare` CLI (`packages/cli`). Shared HTML and Markdown render inside a sandbox Worker on a second origin, so a viewer proof needs both processes. This skill starts both on free ports with their own state, so it never touches a developer's `pnpm dev` on 5173/5174 or the checkout's `.wrangler/state`.

All paths below are relative to the repository root. The helpers live in `.claude/skills/verify-artifactshare/scripts/`.

## Prerequisites

```sh
pnpm install --frozen-lockfile                             # after every lockfile change
pnpm --filter @artifactshare/web exec playwright install chromium   # once per checkout
pnpm --filter @artifactshare/cli build                     # after every change under packages/cli/src or packages/contract/src
```

The journeys run `packages/cli/dist`. `runCli` refuses to run when any file in `packages/cli/src` or `packages/contract/src` is newer than the build, so a CLI change is never proven with the previous build. The web app needs no build, because Vite serves the current source.

`stack.mjs up` runs the repo's own `prepareDevEnvironment` (from `scripts/dev-setup.mjs`), which creates `.dev-certs/` (mkcert) and `.dev.vars` if they are missing. If it fails, it prints the recovery command. Run that command and do not work around it.

## Launch

```sh
node .claude/skills/verify-artifactshare/scripts/stack.mjs up [--run <id>]
```

- Creates `.verify-artifactshare/runs/<id>/` (gitignored). The default id is a timestamp.
- Applies `apps/web/db/schema.sql` to an empty `state/` directory, then starts:
  - `app`: `pnpm dev:app` with `ARTIFACTSHARE_DEV_APP_PORT`, `ARTIFACTSHARE_DEV_SANDBOX_PORT`, `ARTIFACTSHARE_DEV_PERSIST_PATH`, and `ARTIFACTSHARE_DEV_VARS_PATH` pointing at a per-run copy of `.dev.vars` (its `BETTER_AUTH_URL` is rewritten to the run's port).
  - `sandbox`: `cf dev` in `apps/sandbox` (forwarding `--persist-to state/` to the dev server) on its own port with the same vars.
  Each process runs in its own process group. Logs go to `logs/app.log` and `logs/sandbox.log`.
- **Ready** means all of these pass: both process groups are alive, `/dev/sign-in` returns the `Local dev sign-in` page, the sandbox answers `401 Invalid token` for a probe host, and a `free-owner` dev sign-in yields a session with a user. A port answering is not enough. The command prints `READY <id>` and exits 0. It usually takes 20–60 s, and it gives up after 180 s.
- `--flags <list>` replaces `DEV_FLAGS` for this run, e.g. `--flags bot-members,left-nav` for the screens the public sees. `scripts/guide-screenshots.mjs` uses it to take the images of the public guides, update entries and official skill cards. Retake those with that script, never by hand: it checks which fonts drew the image.
- The OG image worker (5175) is not started. Nothing in the mapped journeys needs it.
- Two runs can coexist (different ports and state, verified by running the journey on two stacks at once). Run journeys against the run you started. Without `--run <id>` or `VERIFY_RUN`, `doctor`, `down`, and `openRun()` pick the newest run by `startedAt` that is not stopped yet.

## Doctor

```sh
node .claude/skills/verify-artifactshare/scripts/stack.mjs doctor [--run <id>]
```

This read-only check prints `ok`/`FAIL` per line for both process groups (recorded in `run.json`), `/dev/sign-in`, and the sandbox probe, plus the run's origins and state and evidence paths. It also prints an `info source revision` line with the commit the dev server started from. `changed since start` only means the working tree is dirty or HEAD moved, and Vite still serves the edited files. Run it first whenever anything looks off. If a line shows `FAIL`, read `logs/*.log`. The persona sign-in check runs only in `up`, because it writes a session row.

## Drive

Two harnesses, both through `scripts/harness.mjs`:

- **Browser (Playwright, `require('playwright')` from `apps/web`)**: `signIn(run, { persona, next })` opens `/dev/sign-in?next=<path>` and clicks the persona button (`Free owner`, `Plus owner`, `Team owner`, `Team member`). That page is the dev-only stand-in for Google sign-in. Set `HEADED=1` to watch.
  - Locate by role and accessible name, as the feature files list them, e.g. `page.getByRole('button', { name: 'Add a file' })` or `getByRole('button', { name: 'Private · Change who can view' })`.
  - Artifact content lives in an iframe from `a-…usercontent.localhost:<sandbox port>`, so use `page.frameLocator('iframe').first()` to assert on it.
  - The signed-in page shows an account button whose name holds the persona email (`dev-<persona>@artifactshare.local`). The name also says when there are unread updates (`<email>. New updates are available`) or pending access requests, so match it with the exported `ACCOUNT_BUTTON`, never with a pattern anchored at the end. `signIn` waits for it.
  - `launchBrowser()` opens a context with no cookies, for a signed-out visitor. For a second viewer of the same session (another locale, a phone viewport, scripting off), open a context from `browser.newContext({ storageState: await context.storageState(), … })`.
  - `stableBox(locator)` returns the box once it stops moving, for an assertion about where something sits: panels and toasts slide in, so a box read right after `waitFor` can be a frame of the animation. To ask what a user can see at a point, `page.evaluate` with `document.elementFromPoint` and `element.contains`.
  - `actUntil(page, act, settled)` runs `act` once the network is idle and runs it again if `act` fails or `settled` never appears. Use it for the first interaction after a load: React can discard the server HTML and re-render, and a click in that window is lost, so a longer timeout alone never finds the dialog. When it gives up, it saves `evidence/<journey>/failed-step.png`, `.aria.yml`, and `.input.json` (the last clicks and named keys on the page, with the control each landed on).
  - `chooseProjectCandidate(page, scope, name, fieldLabel)` picks a project in a bot-destination or agent-approval picker. The picker is a button group for a small workspace and a search combobox past `PROJECT_CANDIDATE_SEARCH_THRESHOLD`, so it drives both by role and accessible name and confirms the choice took. It returns the form it drove, which is worth recording in the step.
  - `uiText(locale, key, vars)` and `countedLabel(locale, stem, n)` read the app's own catalog. Assert a value the app renders (a count, a state label) through them, so rewritten copy does not fail a journey, and keep literal English for the role names the feature files list as handles.
- **CLI**: `runCli(run, feature, name, args, { token, cwd })` runs `packages/cli/dist/index.js` with `ARTIFACTSHARE_BASE_URL=<run app origin>`, `--insecure-localhost`, a throwaway `HOME` and `ARTIFACTSHARE_CONFIG_HOME` under the run, and the native token store disabled. It never reads the developer's saved production credentials. Get the token the way a user does: `createApiToken(page, run, name)` creates it in Settings › Apps and connections and reads the value shown once.
  - The run serves HTTPS with the development certificate, so `runCli` passes `--insecure-localhost`. Pass `insecureLocalhost: false` to see what happens without it. Pass `stdin: '<text>'` for a command that reads standard input, e.g. `profiles import-token`. `--json` prints a failure to stderr, and `result.json` is parsed from whichever stream holds it.
  - **Never run the CLI without `ARTIFACTSHARE_BASE_URL`.** Its default is production. Before any write, check that `whoami --json` reports an `@artifactshare.local` email.

Shipped journeys (proven end to end):

```sh
node .claude/skills/verify-artifactshare/scripts/journeys/cli-share-view.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/home-upload.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/comments.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/sharing.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/projects.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/viewer-notices.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/settings-billing.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/bot-project-roles.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/bot-owner.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/move-project-audience.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/project-audience.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/share-slack.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/skills-discovery.mjs [--run <id>] [--phase before|after]
node .claude/skills/verify-artifactshare/scripts/journeys/skills-settings.mjs [--run <id>] [--phase before|after]
node .claude/skills/verify-artifactshare/scripts/journeys/skills-official.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/skills-create.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/media-permissions.mjs [--run <id>] [--phase before|after]
node .claude/skills/verify-artifactshare/scripts/journeys/delegated-access.mjs [--run <id>]
node .claude/skills/verify-artifactshare/scripts/journeys/open-and-return.mjs [--run <id>]
```

Each journey uses unique names, so they can run one after another on the same stack. `skills-settings` reads what `skills-discovery` seeded, so run that one first, and `skills-official` and `skills-create` need network access to github.com. The `Nightly journeys` workflow (`.github/workflows/nightly-journeys.yml`) drives all seventeen that way every night and on demand, and keeps the evidence of a failed run as a build artifact for 7 days.

Write new journeys as `scripts/journeys/<feature>.mjs` that import `harness.mjs`, following that file. The feature map in `features/` lists the handles for each feature.

## Evidence

Everything goes to `.verify-artifactshare/runs/<id>/evidence/<feature>/`:

- `NN-<step>.png` + `NN-<step>.aria.yml` (first line is the page URL) from `capture(run, feature, name, page)`.
- `NN-<step>.cli.json` from `runCli`, containing the exact command, base URL, exit code, stdout, and stderr.
- No token: `capture` masks any `ast_…`, `asb_…`, `asr_…` or `ass_…` on screen out of the image and rewrites it out of the aria text, and `runCli` rewrites it out of the recorded command and streams. A red nightly run uploads this directory, so keep every new secret out of it the same way.
- `steps.json`, which lists each step the journey passed (written even when it fails, so a failure shows how far it got).

Proof standards:

- Drive the real user path: persona sign-in, Settings for tokens, the visible buttons and dialogs, and the CLI. Do not POST to internal endpoints (`/api/shareables/uploads`, `/api/auth/dev/sign-in`) or reuse a session cookie as a Bearer token to skip the UI. The scripts in `scripts/*.mjs` do that for their own purposes, and it does not count as proof here.
- Capture the action and the resulting state. For a mutation, confirm it from a second, read-only view, e.g. a CLI `artifacts list` after a share, or Home after an upload.
- For viewer features, assert on content inside the sandbox iframe. The page shell rendering without the frame content is a failure, not a pass.
- No mocks. The stack is local and self-contained. Stripe, Google OAuth, Slack, and email are not configured, so features that need them are out of reach; report them as unverified and do not fake them. Besides `/dev/sign-in` for Google sign-in, the one data stand-in is `/dev/settings/<state>/<page>`, which renders the real Settings pages with fixture loader data for states only Stripe or a full workspace can reach. Label those steps as fixtures (see `features/settings-billing.md`).

## Cleanup

```sh
node .claude/skills/verify-artifactshare/scripts/stack.mjs down [--run <id>]
```

This sends SIGTERM (then SIGKILL after 15 s) to the process groups recorded in `run.json`, deletes `state/` and the per-run `dev.vars`, and marks the run stopped. It keeps `evidence/`, `logs/`, `cli-home/`, and `cli-work/`. It never kills by process name or port. Run it after every failed attempt too. To discard old proof, delete `.verify-artifactshare/runs/<id>/` by hand.

Check that the ports are free afterwards: `lsof -nP -iTCP:<app port>,<sandbox port> -sTCP:LISTEN` prints nothing.

## Helpers

| Script | Invocation |
| --- | --- |
| `scripts/stack.mjs` | `node .claude/skills/verify-artifactshare/scripts/stack.mjs up\|doctor\|down [--run <id>]` |
| `scripts/harness.mjs` | `import { ACCOUNT_BUTTON, openRun, signIn, launchBrowser, actUntil, capture, chooseProjectCandidate, countedLabel, createApiToken, runCli, evidenceDir, stableBox, uiText } from '../harness.mjs'` |
| `scripts/journeys/cli-share-view.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/cli-share-view.mjs [--run <id>]` |
| `scripts/journeys/home-upload.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/home-upload.mjs [--run <id>]` |
| `scripts/journeys/comments.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/comments.mjs [--run <id>]` |
| `scripts/journeys/sharing.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/sharing.mjs [--run <id>]` |
| `scripts/journeys/projects.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/projects.mjs [--run <id>]` |
| `scripts/journeys/viewer-notices.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/viewer-notices.mjs [--run <id>]` |
| `scripts/journeys/settings-billing.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/settings-billing.mjs [--run <id>]` |
| `scripts/journeys/bot-project-roles.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/bot-project-roles.mjs [--run <id>]` |
| `scripts/journeys/bot-owner.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/bot-owner.mjs [--run <id>]` |
| `scripts/journeys/move-project-audience.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/move-project-audience.mjs [--run <id>] [--captures-only]` |
| `scripts/journeys/project-audience.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/project-audience.mjs [--run <id>]` |
| `scripts/journeys/share-slack.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/share-slack.mjs [--run <id>]` |
| `scripts/journeys/skills-discovery.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/skills-discovery.mjs [--run <id>] [--phase before\|after]` |
| `scripts/journeys/skills-settings.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/skills-settings.mjs [--run <id>] [--phase before\|after]` |
| `scripts/journeys/skills-official.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/skills-official.mjs [--run <id>]` |
| `scripts/journeys/skills-create.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/skills-create.mjs [--run <id>]` |
| `scripts/journeys/media-permissions.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/media-permissions.mjs [--run <id>] [--phase before\|after]` |
| `scripts/journeys/delegated-access.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/delegated-access.mjs [--run <id>]` |
| `scripts/journeys/open-and-return.mjs` | `node .claude/skills/verify-artifactshare/scripts/journeys/open-and-return.mjs [--run <id>]` |

`open-and-return` opens an item from every page in the left menu, on desktop and phone, and checks that each hop runs one view transition and that Back leads to the page the file was opened from. Add a page there when it starts listing files.

`delegated-access` holds `apps/web/app/lib/delegated-access.json`, the table of what each kind of credential may do, to the running app. It calls the REST API and the MCP endpoint directly, because the credential is the subject. After a deliberate change to what a credential may do, change the table in the same commit.

## Feature map

Read [`features/README.md`](features/README.md) before driving a feature. A proof that covers one entry point is incomplete when the map lists others.
