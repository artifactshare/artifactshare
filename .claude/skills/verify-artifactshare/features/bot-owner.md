# Bot owner

Every bot has exactly one responsible person, its owner, and that person can be changed. The owner starts out as whoever created the bot. The owner and the workspace admins give the bot a new token, stop it and hand it over; a manager of a project the bot is in can only take it out of that project. Creating a bot from a project page is a shortcut, not a second kind of bot: it makes an ordinary workspace bot, owned by whoever used the shortcut, and gives it a role in that project. When the owner leaves the workspace the remaining admins are told once, and the bot is stopped if nobody has taken it over 30 days later.

## Sub-features

- `bot-owner-shown` names the owner on the Settings bots list, as the person, as a former member who left, or as nobody at all.
- `bot-owner-from-project` creates a bot from a project's own `Bot` dialog and owns it as the person who did.
- `bot-owner-transfer` hands a bot over to another active member of the workspace from the Settings bots list.
- `bot-owner-authority` offers the token and stop actions to the owner and the admins only, and the remove-from-project action to a project's managers.
- `bot-owner-left` tells the admins when a bot loses its owner and stops the bot 30 days later. Not provable in the browser: the stop is a scheduled job over a date, so a D1 test covers it (`apps/web/app/d1-tests/bot-project-roles.test.ts`).

## How to get to it (user POV)

- Project page › `Project menu` › `Bots` › the create form, and one row per bot that holds a role in this project, with `Remove`, and `Reissue token` and `Stop` for the people allowed them.
- Settings › `Bots` (`/settings/bots`) › each row's `Owner` cell and its `Change owner` button.

## Driving it with Playwright and the CLI

Preconditions: as for `bot-project-roles` (`DEV_FLAGS=bot-members`). The journey signs in twice, as `Team owner` (a workspace admin) and `Team member` (an ordinary member of the same workspace), so it can tell admin authority from ownership.

- **Whole journey.** Run `node .claude/skills/verify-artifactshare/scripts/journeys/bot-owner.mjs`. It prints one `ok` line per step and ends with `PASS bot-owner`. The evidence is in `evidence/bot-owner/`.
- **Make the member a project manager.** The admin creates a project, opens `<n> project members`, fills the recipient `combobox` with the member's address, clicks the suggestion, and sets that row's `Role` to `Can manage`.
- **Create from the project page.** `Project menu` › menuitem `Bots` opens the project's dialog; fill `Bot name`, leave or pick the `Can post` radio, `Create bot`, then read `[data-testid="bot-token"]` and tick the "I stored it" checkbox to close.
- **Read the owner.** On `/settings/bots` each `[data-testid="bot-row"]` holds a `[data-testid="bot-owner"]` cell whose `data-owner-state` is `owned`, `owner-left` or `ownerless` and whose text names the person. The bot made from the project page has exactly one `[data-testid="bot-project"]`, that project with `Can post`.
- **Compare the two rows in the project dialog.** Each `[data-testid="project-bot"]`'s buttons are `Remove` alone for a bot the viewer neither owns nor administers, and `Remove`, `Reissue token`, `Stop` for one they own.
- **Hand it over.** `Change owner` opens an `alertdialog` holding the shared recipient picker: a `searchbox` named `New owner`, a radio `Yourself ({name})` and one radio per match, named by the person's name with their address beside it. Confirm with `Change owner`; a `status` region then reads `Changed the owner of <bot>.` and the row's owner cell names the new owner.
- **The new owner reissues.** Back in the project dialog the member's row offers `Reissue token` again; the new token imports with `profiles import-token`, `whoami` reports a `@bots.artifactshare.invalid` address, `share --project-id` posts, and importing the token it replaced fails with `bot_token_invalid`.

## Gotchas

- A suggestion and a recipient radio render the name and the address in separate elements, so the address is not reliably part of the accessible name. Match a suggestion by its text and a radio by a `^<name>` regex; the "yourself" radio carries no address at all.
- The picker's search field is `<input type="search">`, so its role is `searchbox`, not `textbox`.
- The Settings bots page is admin-only, so a non-admin owner reaches the token and stop actions through the project's `Bot` dialog, not through Settings.
- `Change owner` lists active people only, and never the current owner, so hand a bot back by searching for the person rather than expecting them in the unfiltered list.
- The owner-left stop is a daily job counting 30 days, which no browser run can reach. Prove it in D1 and say so, rather than skipping it silently.
