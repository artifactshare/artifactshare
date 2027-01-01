# Bot owner

Every bot has exactly one responsible person, its owner, and that person can be changed. The owner starts out as whoever created the bot. The owner and the workspace admins give the bot a new token, stop it and hand it over, from the Settings bots list or from the bot's row in the project members dialog; a manager of a project the bot is in can only change its role there or take it out of that project, with the same controls people get. Creating a bot from a project page is a shortcut, not a second kind of bot: it makes an ordinary workspace bot, owned by whoever used the shortcut, and gives it a role in that project. When the owner leaves the workspace the remaining admins are told once, and the bot is stopped if nobody has taken it over 30 days later.

## Sub-features

- `bot-owner-shown` names the owner on the Settings bots list and on the bot's row in the project members dialog, as the person or as nobody at all. Only the Settings list says that the owner has left the workspace; the members dialog row reads `Owner: <name>` either way.
- `bot-owner-from-project` creates a bot from the project members dialog and owns it as the person who did.
- `bot-owner-transfer` hands a bot over to another active member of the workspace, from the Settings bots list as an admin and from the members dialog as the owner.
- `bot-owner-authority` offers the token, stop and change-owner actions to the owner and the admins only, and tells any other project manager who to ask instead of showing them a shorter menu.
- `bot-owner-left` tells the admins when a bot loses its owner and stops the bot 30 days later. Not provable in the browser: the stop is a scheduled job over a date, so a D1 test covers it (`apps/web/app/d1-tests/bot-project-roles.test.ts`).

## How to get to it (user POV)

- Project page › the members button (`Add project members`, `<n> members`, or `<n> members · <m> bots`, each noun singular at 1) › one list of the project's people and bots. A bot's row carries its `bot` badge, its status, and a line naming its owner, its last use and how many other projects it is in. Its workspace-wide actions sit behind the row's `Actions for <bot>` … menu: `Reissue token`, `Change owner` and `Stop bot` for the people allowed them. Taking the bot out of this project is the row's own remove button, like a person's, and it saves with the rest of the dialog.
- Settings › `Bots` (`/settings/bots`) › each row's `Owner` cell, with the row's actions behind the same `Actions for <bot>` … menu, which there also offers `Cancel creation` while the bot has never been used. The page is admin-only; a non-admin who opens it sees the heading `Access denied`, is told that only workspace admins can open the workspace-wide bot list and that the bots in their own projects are managed from that project's members.
- Settings › `Activity` (`/settings/activity`, admins only) lists each handover as `Bot owner changed`.

## Driving it with Playwright and the CLI

Preconditions: as for `bot-project-roles`. The journey signs in twice, as `Team owner` (a workspace admin) and `Team member` (an ordinary member of the same workspace), so it can tell admin authority from ownership.

- **Whole journey.** Run `node .claude/skills/verify-artifactshare/scripts/journeys/bot-owner.mjs`. It prints one `ok` line per step and ends with `PASS bot-owner`. The evidence is in `evidence/bot-owner/`.
- **Make the member a project manager.** The admin creates a project, opens the members dialog, fills the recipient `combobox` with the member's address, clicks the suggestion, and sets that row's `Role` to `Can manage`.
- **Create from the project page.** In the members dialog, the `Create a bot` button under the add field opens a `Create a new bot` dialog over the list: fill `Bot name`, pick the `Can post` radio, `Create bot`, then read `[data-testid="bot-token"]` and tick the `I stored the token` checkbox to close. The list underneath keeps any unsaved changes.
- **Read the owner.** On `/settings/bots` each `[data-testid="bot-row"]` holds a `[data-testid="bot-owner"]` cell whose `data-owner-state` is `owned`, `owner-left` or `ownerless` and whose text names the person. The bot made from the project page has exactly one `[data-testid="bot-project"]`, that project with `Can post`. In the members dialog the same name is on the bot's row, as `Owner: <name>`.
- **Compare the two rows in the members dialog.** The rows are `listitem`s; filter by the bot's name. Open each row's `Actions for <bot>` menu and read its `menuitem`s: `Reissue token`, `Change owner` and `Stop bot` for a bot the viewer owns or administers, and none at all for any other, where the menu instead holds a `[data-testid="bot-menu-note"]` naming the owner to ask.
- **Hand it over.** The `Change owner` menu item, in Settings or in the members dialog, opens an `alertdialog` holding the shared recipient picker: a `searchbox` named `New owner`, a radio `Yourself ({name})` and one radio per match, named by the person's name with their address beside it. Confirm with `Change owner`; in Settings a `status` region then reads `Changed the owner of <bot>.` and the row's owner cell names the new owner, and in the members dialog the list reloads with the new owner on the bot's row.
- **The owner hands it on from the project.** The bot's owner, with no workspace admin rights, picks `Change owner` in the members dialog row menu and searches for the new owner. The picker's search is served by `/settings/recipients?bot=<bot user id>`, which answers the bot's owner as well as an admin; afterwards the former owner's row menu offers nothing but the note, and Settings names the new owner.
- **The new owner reissues.** Back in the members dialog the member's row menu offers `Reissue token` again; the new token imports with `profiles import-token`, `whoami` reports a `@bots.artifactshare.invalid` address, `share --project-id` posts, and importing the token it replaced fails with `bot_token_invalid`.

## Gotchas

- A bot can be handed to a person who does not manage its project. That person sees only the bot's name, badge and role in the members dialog, with no `Actions for <bot>` menu, and `/settings/bots` answers `Access denied`, so no page offers them the owner's actions.
- Stopping a bot takes it out of every project, so its row leaves the members dialog. On `/settings/bots` the row stays, reads `Stopped`, and once the bot has been used its menu offers only `Change owner`.
- Some nightly runs fail at `Change owner` on `/settings/bots`, with `failed-step.png` showing the dialog `Reissue the token for <bot>?`. In the recorded run (`failed-step.input.json`) the press landed on `Actions for <bot>`, the menu opened with `Reissue token` over the button, and the release 138 ms later chose it. Locally the menu opens below the button, so why it covered the button is not known.
- A suggestion and a recipient radio render the name and the address in separate elements, so the address is not reliably part of the accessible name. Match a suggestion by its text and a radio by a `^<name>` regex; the "yourself" radio carries no address at all.
- The picker's search field is `<input type="search">`, so its role is `searchbox`, not `textbox`.
- The Settings bots page is admin-only, so a non-admin owner reaches the token, stop and change-owner actions through the members dialog of a project they manage that the bot is in, not through Settings.
- The members button's name changes with the list: `Add project members` when empty, `<n> members`, or `<n> members · <m> bots`, each noun singular at 1. Match it with a regex rather than a literal.
- A bot's row menu can hold zero `menuitem`s. A journey that waits for one hangs; read the note instead.
- The create dialog and the confirmations open over the members dialog, so while one is up the members dialog is `aria-hidden` and its roles are unreachable. Finish with the inner dialog before asserting on the list.
- The bot's internal `@bots.artifactshare.invalid` address is not on either surface any more. Find a bot by its name.
- The `Change owner` search lists active people only, and never the current owner. The `Yourself` radio is always there and starts selected, even when the viewer already owns the bot; confirming it then changes nothing and still says `Changed the owner of <bot>.` So hand a bot back by searching for the person rather than expecting them in the unfiltered list.
- The owner-left stop is a daily job counting 30 days, which no browser run can reach. Prove it in D1 and say so, rather than skipping it silently.
