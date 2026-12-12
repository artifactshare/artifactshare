#!/usr/bin/env node
// Journey: a member sees which skill applies and sets their own default.
// Run skills-discovery.mjs on the same run first: it seeds the skills, the
// workspace default, and the project default this journey reads.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/skills-settings.mjs [--run <id>] [--phase before|after]
//
// --phase before captures the surfaces that existed before: the skills section
// of Settings › General and the project header's default skill. The default,
// after, proves Settings › My default skill (saving from the page), Settings ›
// Workspace skills, the project header popover for a manager and a member,
// and `skill default show` in the CLI.
//
// Evidence: .verify-artifactshare/runs/<id>/evidence/skills-settings/
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  actUntil,
  capture,
  createApiToken,
  openRun,
  runCli,
  signIn,
} from '../harness.mjs'

const FEATURE = 'skills-settings'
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
const ids = JSON.parse(readFileSync(join(workDir, 'seed.json'), 'utf8'))

function cli(name, args, token) {
  const result = runCli(run, FEATURE, name, [...args, '--json'], {
    token,
    cwd: workDir,
  })
  if (result.exitCode !== 0)
    throw new Error(`${name} failed: ${result.stderr || result.stdout}`)
  return result.json.data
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
const phone = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
}

async function before() {
  const owner = await signIn(run, { persona: 'Team owner' })
  const page = await contextFor(owner.context, { ...ja, ...desktop })
  await page.goto(`${run.appOrigin}/settings/general`)
  await page.waitForLoadState('networkidle')
  await page.getByText('ワークスペースの既定のスキル').first().scrollIntoViewIfNeeded()
  await capture(run, FEATURE, 'before-01-general-skills-owner', page)
  await page.goto(`${run.appOrigin}/projects/${ids.projectId}`)
  await page.waitForLoadState('networkidle')
  await capture(run, FEATURE, 'before-02-project-header-owner', page)
  await owner.browser.close()
  const member = await signIn(run, { persona: 'Team member' })
  const memberPage = await contextFor(member.context, { ...ja, ...desktop })
  await memberPage.goto(`${run.appOrigin}/projects/${ids.projectId}`)
  await memberPage.waitForLoadState('networkidle')
  await capture(run, FEATURE, 'before-03-project-header-member', memberPage)
  await member.browser.close()
  step('captured General settings and the project header before the change')
}

const SHOTS = [
  ['desktop-light', { ...desktop, colorScheme: 'light' }],
  ['desktop-dark', { ...desktop, colorScheme: 'dark' }],
  ['phone-light', { ...phone, colorScheme: 'light' }],
]

async function after() {
  const out = []
  const member = await signIn(run, { persona: 'Team member' })
  const save = await contextFor(member.context, { ...ja, ...desktop })
  await save.goto(`${run.appOrigin}/settings/skills`)
  await save.getByRole('heading', { name: '自分の既定スキル' }).first().waitFor()
  await save.waitForLoadState('networkidle')
  await actUntil(
    save,
    () => save.getByRole('combobox', { name: '自分の既定のスキル' }).click(),
    save.getByRole('option', { name: '議事録' }),
  )
  await save.getByRole('option', { name: '議事録' }).click()
  await save.getByRole('button', { name: '保存' }).click()
  await save.getByText('保存しました').first().waitFor()
  out.push((await capture(run, FEATURE, '01-my-default-saved', save)).png)
  step('a member saves their own default from Settings')
  await save.context().close()

  for (const [label, options] of SHOTS) {
    const page = await contextFor(member.context, { ...ja, ...options })
    await page.goto(`${run.appOrigin}/settings/skills`)
    await page.getByRole('heading', { name: '投稿先ごとに使われるスキル' }).waitFor()
    await page.waitForLoadState('networkidle')
    out.push((await capture(run, FEATURE, `after-my-skill-${label}`, page)).png)
    await page.goto(`${run.appOrigin}/settings/workspace-skills`)
    await page.getByText('ワークスペースの既定のスキル').first().waitFor()
    await page.waitForLoadState('networkidle')
    out.push((await capture(run, FEATURE, `after-workspace-skills-member-${label}`, page)).png)
    await page.goto(`${run.appOrigin}/projects/${ids.projectId}`)
    await page.waitForLoadState('networkidle')
    const trigger = page.getByRole('button', { name: /既定のスキル/u }).first()
    await actUntil(page, () => trigger.click(), page.getByText('このプロジェクトに投稿するときのスキル'))
    out.push((await capture(run, FEATURE, `after-project-popover-member-${label}`, page)).png)
    await page.context().close()
  }
  await member.browser.close()

  const owner = await signIn(run, { persona: 'Team owner' })
  for (const [label, options] of SHOTS) {
    const page = await contextFor(owner.context, { ...ja, ...options })
    await page.goto(`${run.appOrigin}/settings/workspace-skills`)
    await page.getByText('ワークスペースの既定のスキル').first().waitFor()
    await page.waitForLoadState('networkidle')
    out.push((await capture(run, FEATURE, `after-workspace-skills-owner-${label}`, page)).png)
    await page.goto(`${run.appOrigin}/projects/${ids.projectId}`)
    await page.waitForLoadState('networkidle')
    const trigger = page.getByRole('button', { name: /既定のスキル/u }).first()
    await actUntil(page, () => trigger.click(), page.getByText('このプロジェクトに投稿するときのスキル'))
    out.push((await capture(run, FEATURE, `after-project-popover-owner-${label}`, page)).png)
    if (label === 'desktop-light') {
      await page.getByRole('button', { name: '変更' }).first().click()
      await page.getByRole('dialog').waitFor()
      out.push((await capture(run, FEATURE, 'after-project-change-dialog', page)).png)
      step('the popover opens the existing change dialog for a manager')
    }
    await page.context().close()
  }
  const general = await contextFor(owner.context, { ...ja, ...desktop })
  await general.goto(`${run.appOrigin}/settings/general`)
  await general.waitForLoadState('networkidle')
  if ((await general.getByText('ワークスペースの既定のスキル').count()) !== 0)
    throw new Error('General settings still shows the skills section')
  step('General settings no longer shows the skills section')
  await owner.browser.close()

  const memberToken = await (async () => {
    const signedIn = await signIn(run, { persona: 'Team member' })
    const token = await createApiToken(signedIn.page, run, `skills-member ${Date.now()}`)
    await signedIn.browser.close()
    return token
  })()
  const plain = runCli(run, FEATURE, '20-default-show-text', ['skill', 'default', 'show', '--project', ids.projectId], { token: memberToken, cwd: workDir })
  if (plain.exitCode !== 0) throw new Error(plain.stderr)
  const shown = cli('21-default-show-project', ['skill', 'default', 'show', '--project', ids.projectId], memberToken)
  const mine = cli('22-default-show-mine', ['skill', 'default', 'show'], memberToken)
  if (shown.effective !== 'project' || mine.effective !== 'user')
    throw new Error(`unexpected chain: ${JSON.stringify({ shown, mine })}`)
  step('skill default show agrees with the page', {
    project: shown.effective,
    mine: mine.effective,
  })
  step('captured', { files: out })
}

if (phase === 'before') await before()
else await after()
writeFileSync(
  join(run.runDir, 'evidence', FEATURE, `steps-${phase}.json`),
  `${JSON.stringify(steps, null, 2)}\n`,
)
