# Bot project roles

A workspace bot is a member that is not a person. It starts with no access, and what it may do is decided only by its role in each project: `Can post` lets it read and post there, `View only` lets it read, and no role lets it do neither. A workspace admin creates the bot in its first project on the Settings bots page and can take a project away again (a project manager can also create one from that project's members dialog, see `bot-owner.md`); a project manager gives the bot a role from that project's own members editor, the same editor and the same roles people get.

## Sub-features

- `bot-create` creates the bot in one project on `/settings/bots`, and shows its token once.
- `bot-token-import` exchanges that one-time token for a rotating credential with `artifactshare profiles import-token --profile <name>`.
- `bot-post-by-role` lets the bot post into exactly the projects where it holds `Can post`, and refuses the rest.
- `bot-role-from-members` gives the bot a role in another project from `Project members`, picked by name like a person, with no second list to keep in step.
- `bot-identity-hidden` keeps the bot's internal address out of the members dialog and offers the bot only `View only` and `Can post`.
- `bot-view-only` keeps reading and takes posting away.
- `bot-remove-project` deletes the bot's role in one project from the Settings bots page, which takes both posting and reading there away.

## How to get to it (user POV)

- Settings › `Bots` (`/settings/bots`) › `Create a bot`, then the bot's row lists every project it is in with its role and a `Remove from project` button per project. A stopped bot's row reads `Stopped` and `Not in any project. Add this bot to a project's members.`
- Project page › `Add project members` / `<n> members` / `<n> members · <m> bots`, each noun singular at 1 › type part of the bot's name, pick it from the suggestions, keep `Can post` or set `View only`, `Save`.
- Terminal, on the automation host: `printf '%s' "$TOKEN" | artifactshare profiles import-token --profile bot`, then `artifactshare projects list --profile bot` and `artifactshare share <path> --project-id <id> --profile bot`.

## Driving it with Playwright and the CLI

Preconditions:

- `stack.mjs doctor` is all `ok`. The run's `dev.vars` carries `DEV_FLAGS=bot-members`, copied from the checkout's `.dev.vars` (which `stack.mjs up` creates from `.dev.vars.example` when it is missing, with `DEV_FLAGS=bot-members,left-nav,meetings,skills`); without it `Create a bot` is offered neither on `/settings/bots` nor in the project members dialog.
- The journey signs in as `Team owner`, which is both a workspace admin and the creator (so a manager) of the projects it makes.

- **Whole journey.** Run `node .claude/skills/verify-artifactshare/scripts/journeys/bot-project-roles.mjs`. It prints one `ok` line per step and ends with `PASS bot-project-roles`. The evidence is in `evidence/bot-project-roles/`.
- **Create the bot.** On `/settings/bots`, `Create a bot` opens the dialog `Create a new bot` with a `Bot name` textbox and the project picker under `First project`. The picker loads asynchronously, so wait for `#bot-project` before driving it: in a workspace with up to 8 projects it is a `group` of buttons named after each project, and above that a `combobox` to search, so branch on its `role` attribute. `Create bot` opens `Bot token`, whose `[data-testid="bot-token"]` holds an `asb_…` token; the `Close` button needs the "I stored the token" checkbox first, and the dialog has two buttons named `Close` (the footer one and the corner icon), so take the first.
- **Import the token.** `runCli(..., ['profiles', 'import-token', '--profile', <name>, '--allow-plaintext-token-store', '--json'], { stdin: token })`. The harness turns the OS credential store off, so the import needs `--allow-plaintext-token-store`; it writes into the run's throwaway CLI home. A bot token is not a bearer token: passing it as `ARTIFACTSHARE_TOKEN` fails with `bot_token_not_imported`. The run's CLI home outlives one journey, so import into a per-run profile name rather than replacing an earlier run's credential. `whoami --json --profile <name>` then reports a `@bots.artifactshare.invalid` email.
- **Post by role.** `projects list --json` lists exactly the projects that are not archived where the bot holds `Can post`. `share <file> --project-id <id> --json` exits `0` there with `data.destination.type: project`, and exits non-zero with `error.code: forbidden` for a project where it holds no role.
- **Give it a role as a project manager.** Open the project page and click the members button (named `Add project members`, or `<n> members`, or `<n> members · <m> bots` once bots hold a role there, each noun singular at 1). In the `Project members` dialog the recipient field is a `combobox` named `Enter a name or email address`, not a textbox, and the add row's `Role` combobox already reads `Can post`. Fill part of the bot's name: a `listbox` opens in a portal outside the dialog with one `option` per match, named `<initial> <bot name> bot` and carrying no address. Clicking the option adds the row without the `Add` button. `Save` closes the dialog. The bot's `projects list` then holds both projects and `share --project-id` succeeds in the new one, with no reissue and no second list.
- **A bot row shows a name, not an address.** The pending and saved rows are `listitem`s that carry the bot's name and the `bot` badge (a saved row also shows its status and an `Owner: … · Never used` line, which reads `Owner: … · Last used: now · 1 other projects` once the bot has run a command and holds a role elsewhere, and an `Actions for <bot>` menu), the remove button is named `Remove <bot name>`, and a page-wide `capture()` aria snapshot of the open dialog holds no `bots.artifactshare.invalid`. The row's `Role` combobox offers exactly `View only` and `Can post`; `Can manage` is absent.
- **View only.** Reopen the dialog, set the bot row's `Role` to `View only`, `Save`. `share --project-id` is refused, `artifacts get <id> --json` on a file in that project still exits `0`, and `projects list` drops the project, because that list is where the bot may post.
- **Remove the project.** On `/settings/bots` the bot's row has one `[data-testid="bot-project"]` per project, each with the project name, the role label and a `Remove from project` button whose accessible name is `Remove <bot> from <project>`. Its alert dialog confirms with `Remove from project`, and a `status` region then reads `Removed <bot> from <project>.`. Afterwards `projects list` holds only the first project, `share` is refused, and `artifacts get` on the file there fails with `target_not_found`.

## Gotchas

- Archiving a project stops the bot from posting there and drops it from `projects list`, while the bot's row on `/settings/bots` keeps it as `Can post · Archived`.
- The project picker renders `Loading projects…` first. Clicking before it settles reads the wrong branch, so wait for `#bot-project`.
- Opening the add row's `Role` select before clicking `Add` leaves the `Add` button disabled; the default role is already `Can post`, so assert it instead of changing it.
- `projects list` for a bot is its post destinations, not everything it can read. A `View only` project is readable and absent from that list; assert reading with `artifacts get`.
- A workspace has an active-bot limit (`bot-members.server.ts`: Free 1, Plus and Team 10), and each run of this journey and `bot-owner` leaves active bots behind. Use a fresh stack before the Team workspace reaches 10.
- A bot name is capped at 30 characters, so a stamped name needs slicing.
- A bot row no longer carries its address, so filter it by the bot's name, not by the email `whoami` reported.
- The suggestion match is a substring of the name and the list is capped at 8, so type a fragment unique to this run's bot or an older bot on the same stack can crowd it out.
- The project members dialog suggests bots, and so does a skill page's `Add a maintainer`, for a bot that can open the skill. The `Specific people` editor on a file's visibility dialog offers people only.
- Evidence: `redactSecrets` covers `ast_`, `asb_`, `asr_` and `ass_`, so the token dialog's screenshot and aria snapshot carry `[redacted token]`. Keep any new credential prefix in that pattern.
