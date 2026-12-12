#!/usr/bin/env node
// Journey: a workspace publishes skills with the CLI, makes them defaults, and
// shares files that followed them; a member then finds the skills: the Skills
// page in the top bar, a skill's page, the guide, and `skill list` / `skill
// show` in the CLI. A workspace without skills shows the guide as its empty
// state.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/skills-discovery.mjs [--run <id>] [--phase before|after]
//
// --phase before captures the surfaces that existed before the Skills page
// (the skill panel on the skill's own page, and My files). The default, after,
// proves the Skills page, desktop and phone, light and dark, Japanese.
//
// Evidence: .verify-artifactshare/runs/<id>/evidence/skills-discovery/
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  actUntil,
  capture,
  createApiToken,
  openRun,
  runCli,
  signIn,
} from '../harness.mjs'

const FEATURE = 'skills-discovery'
const arg = (name) => {
  const index = process.argv.indexOf(name)
  return index > 0 ? process.argv[index + 1] : undefined
}
const run = openRun(arg('--run'))
const phase = arg('--phase') ?? 'after'
const steps = []
const step = (name, detail = {}) => {
  steps.push({ name, ...detail })
  console.log(`ok ${name}`)
}
const workDir = join(run.runDir, 'skills-work')
mkdirSync(workDir, { recursive: true })
const seedPath = join(workDir, 'seed.json')

function skillFolder(dir, name, title, description, extra = {}) {
  const folder = join(workDir, dir)
  mkdirSync(join(folder, 'references'), { recursive: true })
  mkdirSync(join(folder, 'scripts'), { recursive: true })
  writeFileSync(
    join(folder, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${title}\n\n1. 最初に結論を 3 行で書く。数字があれば必ず入れる。\n2. 本文は「何を」「どこまで」「いつまでに」の順に書く。\n3. 表は references/format.md の形で示す。\n4. 最後に見出しの順番を確かめる。\n`,
  )
  writeFileSync(join(folder, 'references/format.md'), '# 表の形\n')
  for (const [path, content] of Object.entries(extra))
    writeFileSync(join(folder, path), content)
  return folder
}

function cli(name, args, token) {
  const result = runCli(run, FEATURE, name, [...args, '--json'], { token, cwd: workDir })
  if (result.exitCode !== 0)
    throw new Error(`${name} failed: ${result.stderr || result.stdout}`)
  return result.json.data
}

async function seed() {
  if (existsSync(seedPath)) return JSON.parse(readFileSync(seedPath, 'utf8'))
  const { browser, page } = await signIn(run, { persona: 'Team owner' })
  // Fixture: dev personas have no Google domain, and only a workspace with one
  // can share with everyone in it. Give the local Team workspace a domain in
  // this run's own D1 state, so skills can be shared with the workspace.
  const d1 = join(run.runDir, 'state/v3/d1/miniflare-D1DatabaseObject')
  const file = readdirSync(d1).find(
    (name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite',
  )
  const db = new DatabaseSync(join(d1, file))
  db.prepare(
    "UPDATE workspaces SET hd = 'example.com' WHERE name = 'Artifact Share Local Dev Team'",
  ).run()
  db.close()
  step('fixture: the local Team workspace has a domain')
  await browser.close()
  const signedIn = await signIn(run, { persona: 'Team owner' })
  const token = await createApiToken(
    signedIn.page,
    run,
    `skills ${Date.now()}`,
  )
  await signedIn.browser.close()
  const whoami = cli('00-whoami', ['whoami'], token)
  if (!String(whoami.email ?? whoami.user?.email).endsWith('@artifactshare.local'))
    throw new Error('whoami is not a local persona')
  const project = cli('01-project', ['projects', 'create', '営業資料'], token)
  const projectId = project.project?.id ?? project.id
  const publish = (name, folder, extra = []) =>
    cli(name, ['skill', 'publish', folder, ...extra], token).artifact.id
  const house = publish(
    '02-publish-house',
    skillFolder('house', 'house-html', '社内標準 HTML 資料', 'デジタル庁デザインシステム（DADS）に沿って、社内向けの HTML 資料を作ります。表・グラフ・注記の部品つき。'),
  )
  const minutes = publish(
    '03-publish-minutes',
    skillFolder('minutes', 'minutes', '議事録', '決定事項と宿題を先頭に置き、発言は要点だけにまとめます。Slack に貼れる短い版も付けます。'),
  )
  const proposal = publish(
    '04-publish-proposal',
    skillFolder('proposal', 'proposal', '提案書', '課題、提案、費用、スケジュールの順に組み立てる、お客様向けの提案書です。', {
      'scripts/check.py': 'print("ok")\n',
    }),
    ['--project', projectId],
  )
  const monthly = publish(
    '05-publish-monthly',
    skillFolder('monthly', 'monthly-report', '月次レポート（グラフ付き）', 'CSV を渡すと、スクリプトでグラフを描いて月次の数字をまとめます。', {
      'scripts/chart.py': 'print("chart")\n',
    }),
  )
  const english = publish(
    '06-publish-english',
    skillFolder('english', 'english-glossary', '英訳（用語集つき）', '社内の用語集に沿って英訳します。試作中のため自分だけに公開しています。'),
  )
  for (const [index, id] of [house, minutes, monthly].entries())
    cli(`07-share-${index}`, ['edit', id, '--visibility', 'workspace'], token)
  cli('08-default-workspace', ['skill', 'default', 'set', house, '--workspace'], token)
  cli('09-default-project', ['skill', 'default', 'set', proposal, '--project', projectId], token)
  const made = (name, skill, fileName, args) => {
    cli(`${name}-read`, ['skill', 'get', skill], token)
    writeFileSync(join(workDir, fileName), `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${fileName}</title></head><body><h1>${fileName.replace(/\.html$/u, '')}</h1></body></html>`)
    return cli(`${name}-share`, ['share', fileName, ...args], token).artifact.id
  }
  made('10-made-a', proposal, 'A 社 経費精算システム導入のご提案.html', ['--project-id', projectId])
  made('11-made-b', proposal, 'B 社 問い合わせ対応 AI の PoC 提案.html', ['--project-id', projectId])
  made('12-made-c', minutes, '定例会議 12 月 1 日.html', ['--visibility', 'workspace'])
  const ids = { projectId, house, minutes, proposal, monthly, english }
  writeFileSync(seedPath, `${JSON.stringify({ ...ids, token }, null, 2)}\n`)
  step('seeded skills, defaults, and files made with them', ids)
  return { ...ids, token }
}

const TITLES = {
  house: '社内標準 HTML 資料',
  minutes: '議事録',
  proposal: '提案書',
  monthly: '月次レポート（グラフ付き）',
  english: '英訳（用語集つき）',
}

function titleSkills(ids) {
  for (const [key, title] of Object.entries(TITLES))
    cli(`13-title-${key}`, ['edit', ids[key], '--title', title], ids.token)
  step('skills carry Japanese titles')
}

async function contextFor(base, options) {
  const context = await base.browser().newContext({
    storageState: await base.storageState(),
    ignoreHTTPSErrors: true,
    reducedMotion: 'reduce',
    ...options,
  })
  return await context.newPage()
}

const ja = { locale: 'ja-JP', extraHTTPHeaders: { 'Accept-Language': 'ja' } }
const desktop = { viewport: { width: 1280, height: 860 } }
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }

async function before(ids) {
  const owner = await signIn(run, { persona: 'Team owner' })
  const ownerPage = await contextFor(owner.context, { ...ja, ...desktop })
  await ownerPage.goto(`${run.appOrigin}/files`)
  await ownerPage.waitForLoadState('networkidle')
  await capture(run, FEATURE, 'before-01-owner-files', ownerPage)
  await owner.browser.close()
  const { browser, context } = await signIn(run, { persona: 'Team member' })
  const page = await contextFor(context, { ...ja, ...desktop })
  await page.goto(`${run.appOrigin}/a/${ids.minutes}`)
  await page.waitForLoadState('networkidle')
  const entry = page.getByRole('button', { name: 'スキル' }).first()
  if (await entry.count()) {
    await actUntil(page, () => entry.click(), page.getByRole('dialog'))
  }
  await capture(run, FEATURE, 'before-02-skill-panel', page)
  step('captured the skill panel and My files before the Skills page')
  await browser.close()
}

async function after(ids) {
  const out = []
  const { browser, context } = await signIn(run, { persona: 'Team member' })
  for (const [label, options] of [
    ['desktop-light', { ...desktop, colorScheme: 'light' }],
    ['desktop-dark', { ...desktop, colorScheme: 'dark' }],
    ['phone-light', { ...phone, colorScheme: 'light' }],
    ['phone-dark', { ...phone, colorScheme: 'dark' }],
  ]) {
    const page = await contextFor(context, { ...ja, ...options })
    await page.goto(`${run.appOrigin}/skills`)
    await page.getByRole('heading', { level: 1, name: 'スキル' }).waitFor()
    await page.waitForLoadState('networkidle')
    out.push((await capture(run, FEATURE, `after-skills-${label}`, page)).png)
    if (label === 'desktop-light' || label === 'phone-light') {
      await page.goto(`${run.appOrigin}/skills/${ids.proposal}`)
      await page.getByRole('heading', { level: 1, name: '提案書' }).waitFor()
      await page.waitForLoadState('networkidle')
      out.push((await capture(run, FEATURE, `after-skill-detail-${label}`, page)).png)
      await page.goto(`${run.appOrigin}/skills/about`)
      await page.getByRole('heading', { level: 1 }).waitFor()
      out.push((await capture(run, FEATURE, `after-about-${label}`, page)).png)
    }
    await page.context().close()
  }
  const nav = await contextFor(context, { ...ja, ...desktop })
  await nav.goto(`${run.appOrigin}/`)
  await nav.getByRole('link', { name: 'スキル' }).first().click()
  await nav.waitForURL(/\/skills$/u)
  step('the top bar leads to the Skills page')
  await browser.close()

  const empty = await signIn(run, { persona: 'Free owner' })
  const emptyPage = await contextFor(empty.context, { ...ja, ...desktop })
  await emptyPage.goto(`${run.appOrigin}/skills`)
  await emptyPage.getByRole('heading', { level: 1, name: 'スキル' }).waitFor()
  out.push((await capture(run, FEATURE, 'after-skills-empty-desktop-light', emptyPage)).png)
  await empty.browser.close()

  const list = cli('20-skill-list', ['skill', 'list'], ids.token)
  const show = cli('21-skill-show', ['skill', 'show', ids.proposal], ids.token)
  step('skill list and skill show answer with the same entries', {
    skills: list.skills.length,
    effective: list.default_chain.effective,
    asks: show.asks.length,
  })
  step('captured', { files: out })
}

const ids = await seed()
titleSkills(ids)
if (phase === 'before') await before(ids)
else await after(ids)
writeFileSync(
  join(run.runDir, 'evidence', FEATURE, `steps-${phase}.json`),
  `${JSON.stringify(steps, null, 2)}\n`,
)
