# Skills

Workspace members use the official skills as they are, or post their own (a folder with a SKILL.md) from a public GitHub folder or the CLI, find them on the Skills page and each skill's own page, and choose which skill an AI follows by default. The lookup order is the project's default, then the member's own, then the workspace's. The CLI lists, shows, publishes, and sets defaults for the same skills.

## Sub-features

- `skills-catalog`: `/skills` always lists the official skills first, each with `See examples` and one action, then the workspace's own skills under `Skills in this workspace`. An official skill in use appears only in the official list.
- `skill-page`: `/skills/<id>` shows the skill, who can see it, and whether it is pinned to a version. `/skills/about` is the guide.
- `skill-post`: the `Post a skill` dialog reads a GitHub folder without publishing it, then posts it for the poster alone. Its other tabs give the CLI commands and a prompt for an AI. The CLI posts with `skill init` and `skill publish`.
- `skill-defaults`: Settings › My default skill (`/settings/skills`), Settings › Workspace skills (`/settings/workspace-skills`), the project header popover, and `skill default show|set|clear`.
- `skill-cli-read`: `skill list`, `skill show`, and `skill get`.
- `skill-official`: `/skills` and Settings › My default skill both list the official skills (Carbon, Fluent 2, Digital Agency) and decide the same way: the workspace keeps one copy that follows the official GitHub folder, added by the first member who uses it and shared with the workspace. Settings shows them as cards, and a version made with an unmodified copy of one shows an official chip in the viewer to everyone who can see the file.

## How to get to it (user POV)

- Top bar › `Skills` (`/skills`) › an official skill's `Use <title>`, or `Post a skill`.
- Settings › `My default skill` or `Workspace skills`.
- A project page › the header button whose name contains `Default skill`.
- Terminal: `skill init <name>`, `skill publish <folder> [--project <id>]`, `skill list`, `skill show <id>`, `skill get <id>`, `skill default show [--project <id>]`, `skill default set <id> --workspace | --project <id>`.

## Driving it with Playwright and the CLI

Preconditions:

- `stack.mjs doctor` is all `ok`, and the run's `dev.vars` has `skills` in `DEV_FLAGS` (the `.dev.vars.example` default).
- Run `skills-discovery.mjs` before `skills-settings.mjs`: it seeds the skills, the defaults, and `<run>/skills-work/seed.json`, which `skills-settings.mjs` reads. The nightly order is `skills-discovery`, `skills-settings`, `skills-create`.
- `skills-create.mjs` needs the local Worker to reach `github.com` and `codeload.github.com`.

The journeys run in a `ja-JP` context, so they assert the Japanese strings. The bullets give the English string with the Japanese the journey matches in brackets; both come from `apps/web/app/i18n/{en,ja}.json`.

- **Whole journeys.** `skills-discovery.mjs`, `skills-settings.mjs`, `skills-create.mjs`. They print one `ok` line per step and no `PASS` line; exit code `0` is the pass, and each writes `evidence/<journey>/steps.json`. `skills-discovery` and `skills-settings` take `--phase before|after` (default `after`); `before` only captures the surfaces that existed before the Skills page.
- **Seed (CLI).** As `Team owner`: `projects create`; `skill publish <folder> --json` returns `data.artifact.id` (`--project <id>` publishes into the project); `edit <id> --visibility workspace`; `skill default set <id> --workspace` and `--project <id>`; `skill get <id>`, then `share <file> --project-id <id>`.
- **Skills page.** As `Team member`, the top bar `Skills` [スキル] reaches `/skills`, with a level 1 heading `Skills` [スキル]. `/skills/<id>` has the skill's title as its level 1 heading, and `/skills/about` has a level 1 heading.
- **Official skills on the list.** `/skills` has the heading `Official skills` [公式スキル] with three rows, each with the link `See examples (opens in a new tab)` [作例を見る（新しいタブで開きます）] and the button `Use <title>` [「<title>」を使う]. Pressing it reads the folder from GitHub the first time anyone in the workspace uses it, makes it the member's default, and shows a toast `<title> is now your default` [「<title>」を自分の既定にしました]; the row then shows `Your default` [あなたの既定] in place of the button and a link to the workspace's copy. A member who cannot add skills sees `Adding skills is turned off in this workspace, so you can’t use this one.` [このワークスペースではスキルを追加できないため、使えません。] until someone else has added it. With no skills of its own, the workspace list says `None yet. Add your own with Post a skill.` [まだありません。自分たちのスキルは「スキルを投稿」から追加できます。].
- **Post from GitHub.** `Post a skill` opens the dialog on its GitHub tab. The dialog reads a public folder URL from GitHub when the URL field is left, pasted into, or posted, not on each key. It then shows the heading `Found the skill at this URL` [この URL のスキルを読み込みました] (allow up to 60 s; match it by role, because a hidden status line repeats the text), or a message under the URL field (`[data-slot="field-error"]`, and the field has `aria-invalid`) when the folder has no files. A `Post` pressed before the read ends shows `Checking…` [確かめています…], then the found card and its choices with focus on the card's heading, and publishes nothing until `Post` is pressed again. When the read itself fails (no connection, 401, 404, 5xx), a line under the field says why, the field has no `aria-invalid`, and the button `Try again` [もう一度確かめる] (or, after a 401, the link `Sign in again` [ログインし直す]) follows it. Choose the radio `Pin to this version` [今の版に固定], then the button `Post` [投稿] (exact). The page moves to `/skills/<id>` with the skill name as its level 1 heading, `Only me` [自分だけ], and `Pinned to the current version` [今の版に固定中].
- **Other tabs.** The tab `From your computer` [パソコンから] shows `npx --yes @artifactshare/cli skill init <name>`. The tab `Have AI write it` [AI に作ってもらう] shows a prompt starting 添付の資料を手本に.
- **CLI post.** `skill init <name> --json` returns `data.path`, whose SKILL.md starts with `name: <name>`. `skill publish <path> --json` returns `data.artifact.id`, and `skill list --json` lists both skills under `data.skills[].name`.
- **My default.** On `/settings/skills`, the combobox `My default skill` [自分の既定のスキル] › an option › `Save` [保存] shows `Saved` [保存しました]. The heading `Skill used for each destination` [投稿先ごとに使われるスキル] is on the page.
- **Official skills.** On `/settings/skills`, the heading `Official skills` [公式スキル] lists one card per official skill, each with the link `Open the <title> example in a new tab` [「<title>」の作例を新しいタブで開く] and the button `Make <title> your default` [「<title>」を既定にする] (`<title>` is e.g. `Carbon Design System`). Pressing it uses the workspace's copy, or adds it to the member's files and shares it with the workspace when there is none yet (the local Worker reads it from GitHub), saves it as their default, and the card then shows `Your current default` [いまの既定] in place of the button. `skill default show --json` reports `effective` `user` with the copy's id. After `skill get <id>` and a `share`, a signed-out visitor of the link file sees the button `Skill: Official · Carbon` [スキル: 公式 · Carbon] next to the version chip. Not in a journey yet; proven by hand on 2026-12-15 as `Plus owner`.
- **Workspace default.** `/settings/workspace-skills` shows `Workspace default skill` [ワークスペースの既定のスキル] to the owner and the member, and `/settings/general` no longer shows it.
- **Project popover.** The header button matching `Default skill` [既定のスキル] opens `Skill used in this project` [このプロジェクトで使われるスキル]. A manager also gets `Change default skill` [既定のスキルを変更], which opens a dialog.
- **CLI reads.** `skill list --json` returns `skills` and `default_chain.effective`. `skill show <id> --json` returns `asks`. As the member, `skill default show --project <id> --json` reports `effective` `project`, and without `--project` it reports `user`.

## Gotchas

- With `skills` missing from `DEV_FLAGS`, every skills API answers 403 `feature-disabled`.
- Only a skill shared with the workspace can be the workspace default. The dev personas have no Google domain, so `skills-discovery` writes `workspaces.hd` into the run's D1 sqlite (it uses `node:sqlite`, so Node 22 or later).
- The project popover's `Change default skill` button is matched as `変更` in the journey; match it by substring.
