#!/usr/bin/env node
// Journey: a workspace with no skills starts one. The Skills page lists the
// official skills, and Use makes one the poster's default without a copy; the
// Post a skill dialog reads a public GitHub folder
// without publishing it, says what posting it does (a new skill, a new version
// of the poster's skill of that name, or nothing new), posts it for the poster
// alone and pinned, and opens the skill's page with a note of what happened.
// The other tabs give the CLI commands and the instructions for an AI, and
// `skill init` then `skill publish` post a folder from this machine.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/skills-create.mjs [--run <id>]
//
// Use and the GitHub tab read github.com, so this journey needs the network.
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
  await page.getByRole('heading', { level: 2, name: '公式スキル' }).waitFor()
  if ((await page.getByRole('link', { name: /^作例を見る/u }).count()) !== 3)
    throw new Error('the Skills page does not list three official skills')
  await capture(run, FEATURE, '01-official-skills', page)
  step('the Skills page lists the three official skills, each with its examples')
  const carbon = page
    .getByRole('listitem')
    .filter({ hasText: 'Carbon Design System' })
  const mine = carbon.getByText('あなたの既定', { exact: true })
  if (!(await mine.count()))
    await actUntil(
      page,
      () =>
        carbon
          .getByRole('button', { name: '「Carbon Design System」を使う' })
          .click(),
      mine,
      { timeout: 60_000 },
    )
  await capture(run, FEATURE, '02-official-used', page)
  step('Use makes an official skill the poster’s default with no copy to post')
  await actUntil(
    page,
    () => page.getByRole('button', { name: 'スキルを投稿' }).click(),
    dialog,
  )
  const url = dialog.getByLabel('GitHub のスキルの URL')
  const found = dialog.getByRole('heading', {
    name: 'この URL のスキルを読み込みました',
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
