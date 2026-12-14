#!/usr/bin/env node
// Journey: a workspace with no skills starts one. The Skills page offers the
// starters and a Post a skill button; the dialog reads a public GitHub folder
// without publishing it, says what posting it does (a new skill, a new version
// of the poster's skill of that name, or nothing new), posts it for the poster
// alone and pinned, and opens the skill's page with a note of what happened.
// The other tabs give the CLI commands and the instructions for an AI, and
// `skill init` then `skill publish` post a folder from this machine.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/skills-create.mjs [--run <id>]
//
// The GitHub tab reads github.com, so this journey needs the network. The
// starter folders come from a separate change to the public skills repository;
// until it lands, the starter shows the "no files" problem, which the journey
// records instead of failing.
//
// Evidence: .verify-artifactshare/runs/<id>/evidence/skills-create/
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  actUntil,
  capture,
  createApiToken,
  evidenceDir,
  openRun,
  runCli,
  signIn,
} from '../harness.mjs'

const FEATURE = 'skills-create'
const SOURCE = 'https://github.com/artifactshare/skills/tree/main/skills/dads'
const arg = (name) => {
  const index = process.argv.indexOf(name)
  return index > 0 ? process.argv[index + 1] : undefined
}
const run = openRun(arg('--run'))
const steps = []
const step = (name, detail = {}) => {
  steps.push({ name, ...detail })
  console.log(`ok ${name}`)
}
const workDir = join(run.runDir, 'skills-create-work')
mkdirSync(workDir, { recursive: true })

const ja = { locale: 'ja-JP', extraHTTPHeaders: { 'Accept-Language': 'ja' } }

function cli(name, args, token) {
  const result = runCli(run, FEATURE, name, [...args, '--json'], {
    token,
    cwd: workDir,
  })
  if (result.exitCode !== 0)
    throw new Error(`${name} failed: ${result.stderr || result.stdout}`)
  return result.json.data
}

try {
  const signedIn = await signIn(run, { persona: 'Plus owner' })
  const { browser, context } = signedIn
  const page = await (
    await browser.newContext({
      storageState: await context.storageState(),
      ignoreHTTPSErrors: true,
      reducedMotion: 'reduce',
      viewport: { width: 1280, height: 860 },
      ...ja,
    })
  ).newPage()
  await page.goto(`${run.appOrigin}/skills`)
  await page.getByRole('heading', { level: 1, name: 'スキル' }).waitFor()
  const dialog = page.getByRole('dialog')
  await page.waitForLoadState('networkidle')
  if (await page.getByText('このワークスペースにはまだスキルがありません').count()) {
    const starters = page.getByRole('button', { name: /をコピーして投稿$/u })
    if ((await starters.count()) !== 3)
      throw new Error('the empty Skills page does not offer three starters')
    await capture(run, FEATURE, '01-empty-starters', page)
    step('the empty Skills page offers three starters and Post a skill')
    await actUntil(
      page,
      () =>
        page.getByRole('button', { name: '「Carbon Design System」をコピーして投稿' }).click(),
      dialog,
    )
  } else {
    await actUntil(
      page,
      () => page.getByRole('button', { name: 'スキルを投稿' }).click(),
      dialog,
    )
    await dialog.getByRole('button', { name: 'Carbon Design System', exact: true }).click()
    step('the workspace already has skills: the dialog offers the starters')
  }
  const url = dialog.getByLabel('GitHub のスキルの URL')
  if (!(await url.inputValue()).endsWith('/skills/carbon'))
    throw new Error('the starter did not fill in its URL')
  const problem = dialog.locator('[data-slot="field-error"]')
  const found = dialog.getByRole('heading', {
    name: 'この URL のスキルを読み込みました',
  })
  const starterOutcome = found.or(problem)
  await starterOutcome.waitFor({ timeout: 60_000 })
  await capture(run, FEATURE, '02-starter-prefilled', page, dialog)
  step('a starter opens the GitHub tab with its URL and reads it', {
    result: (await problem.count()) ? await problem.innerText() : 'found',
  })

  await url.fill(SOURCE)
  await url.press('Tab')
  const read = found.or(
    dialog.getByRole('heading', { name: 'dads は投稿済みです' }),
  )
  await read.waitFor({ timeout: 60_000 })
  const outcome = await dialog.locator('#skill-source-outcome').innerText()
  await capture(run, FEATURE, '03-preview', page, dialog)
  step('a pasted GitHub folder shows its name, description, files, and what posting it here does', {
    outcome,
  })

  const post = dialog.getByRole('button', {
    name: /^(投稿|新しい版として投稿|更新元を切り替える)$/u,
  })
  const posting = (await post.count()) > 0
  if (posting) {
    await dialog.getByRole('radio', { name: /今の版に固定/u }).click()
    await post.click()
  } else {
    await dialog.getByRole('link', { name: 'dads を開く', exact: true }).click()
  }
  await page.waitForURL(/\/skills\/[a-z0-9]+$/u, { timeout: 60_000 })
  await page.getByRole('heading', { level: 1, name: 'dads' }).waitFor()
  await page.getByText('自分だけ').first().waitFor()
  let notice = null
  if (posting) {
    await page.getByText('今の版に固定中').waitFor()
    notice = await page
      .getByRole('status')
      .filter({
        hasText:
          /dads (?:を投稿しました|の v\d+ を投稿しました|の更新元を|はすでに同じ内容)/u,
      })
      .innerText()
  }
  const skillUrl = page.url()
  await capture(run, FEATURE, '04-posted-skill', page)
  step(
    posting
      ? 'posting opens the skill, only for the poster and pinned, and says what the post did'
      : 'the poster already had the same files there, so the dialog opened the skill instead of posting',
    { skillUrl, notice },
  )

  await page.goto(`${run.appOrigin}/skills`)
  await actUntil(
    page,
    () => page.getByRole('button', { name: 'スキルを投稿' }).click(),
    dialog,
  )
  await dialog.getByRole('tab', { name: 'パソコンから' }).click()
  await dialog.getByText('npx --yes @artifactshare/cli skill init <name>').waitFor()
  await capture(run, FEATURE, '05-local-tab', page, dialog)
  await dialog.getByRole('tab', { name: 'AI に作ってもらう' }).click()
  await dialog.getByText(/添付の資料を手本に/u).waitFor()
  await capture(run, FEATURE, '06-ai-tab', page, dialog)
  step('the other tabs give the CLI commands and the instructions for AI')

  const token = await createApiToken(
    signedIn.page,
    run,
    `skills create ${Date.now()}`,
  )
  await browser.close()
  const whoami = cli('10-whoami', ['whoami'], token)
  if (
    !String(whoami.email ?? whoami.user?.email).endsWith(
      '@artifactshare.local',
    )
  )
    throw new Error('whoami is not a local persona')
  const name = `journey-${Date.now().toString(36)}`
  const created = cli('11-skill-init', ['skill', 'init', name])
  const skillMd = readFileSync(join(created.path, 'SKILL.md'), 'utf8')
  if (!skillMd.startsWith(`---\nname: ${name}\n`))
    throw new Error('skill init wrote no frontmatter')
  const published = cli(
    '12-skill-publish',
    ['skill', 'publish', created.path],
    token,
  )
  const listed = cli('13-skill-list', ['skill', 'list'], token)
  const names = listed.skills.map((skill) => skill.name)
  if (!names.includes(name) || !names.includes('dads'))
    throw new Error(`skill list does not show both skills: ${names}`)
  step('skill init and skill publish post a folder from this machine', {
    skill: published.artifact.id,
    listed: names,
  })
} finally {
  writeFileSync(
    join(evidenceDir(run, FEATURE), 'steps.json'),
    `${JSON.stringify(steps, null, 2)}\n`,
  )
}
