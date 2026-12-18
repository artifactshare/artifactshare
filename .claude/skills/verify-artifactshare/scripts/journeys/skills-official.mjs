#!/usr/bin/env node
// Journey: the official skills are already in every workspace. The Skills
// page, Settings and `skill list` show all three before anyone adds one, and
// viewing them adds nothing. The Team owner makes Carbon their default in
// Settings, which adds one copy shared with the workspace; the Team member's
// pick reuses it. In the Plus workspace, an AI's `skill get carbon` adds it on
// that first read and records the read, and making Fluent 2 the default from
// its own page adds it and opens the workspace's skill.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/skills-official.mjs [--run <id>]
//
// Adding an official skill reads github.com, so this journey needs the
// network. Run it on a stack where no official skill was added yet.
//
// Evidence: .verify-artifactshare/runs/<id>/evidence/skills-official/
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  actUntil,
  capture,
  createApiToken,
  evidenceDir,
  openRun,
  runCli,
  signIn,
} from '../harness.mjs'

const FEATURE = 'skills-official'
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
const ja = { locale: 'ja-JP', extraHTTPHeaders: { 'Accept-Language': 'ja' } }
const TITLES = [
  'Fluent 2 Design System',
  'Carbon Design System',
  'デジタル庁デザインシステム',
]

function database() {
  const d1 = join(run.runDir, 'state/v3/d1/miniflare-D1DatabaseObject')
  const file = readdirSync(d1).find(
    (name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite',
  )
  return new DatabaseSync(join(d1, file))
}

function query(sql, ...params) {
  const db = database()
  try {
    return db.prepare(sql).all(...params)
  } finally {
    db.close()
  }
}

const OFFICIAL_SKILLS = `SELECT s.id, s.visibility, s.owner_user_id, sv.name
  FROM shareables s
  JOIN workspaces w ON w.id = s.workspace_id
  JOIN skill_versions sv ON sv.version_id = s.current_version_id
  WHERE s.artifact_kind = 'skill' AND w.name = ?
    AND sv.source_url LIKE 'https://github.com/artifactshare/skills/tree/%'`

function cli(name, args, token) {
  const result = runCli(run, FEATURE, name, [...args, '--json'], { token })
  if (result.exitCode !== 0)
    throw new Error(`${name} failed: ${result.stderr || result.stdout}`)
  return result.json.data
}

async function jaPage(signedIn) {
  return await (
    await signedIn.browser.newContext({
      storageState: await signedIn.context.storageState(),
      ignoreHTTPSErrors: true,
      reducedMotion: 'reduce',
      viewport: { width: 1280, height: 860 },
      ...ja,
    })
  ).newPage()
}

async function chooseInSettings(page, title) {
  await page.goto(`${run.appOrigin}/settings/skills`)
  const cards = page.getByRole('region', { name: '公式スキル' })
  await cards.waitFor()
  const current = cards
    .getByRole('listitem')
    .filter({ hasText: title })
    .getByText('いまの既定')
  await actUntil(
    page,
    () =>
      cards.getByRole('button', { name: `「${title}」を既定にする` }).click(),
    current,
    { timeout: 60_000 },
  )
}

try {
  const owner = await signIn(run, { persona: 'Team owner' })
  const db = database()
  db.prepare(
    "UPDATE workspaces SET hd = 'example.com' WHERE name = 'Artifact Share Local Dev Team' AND hd IS NULL",
  ).run()
  db.close()
  step('fixture: the local Team workspace has a domain, so it can share with everyone in it')
  await owner.browser.close()

  const teamOwner = await signIn(run, { persona: 'Team owner' })
  const ownerPage = await jaPage(teamOwner)
  await ownerPage.goto(`${run.appOrigin}/skills`)
  await ownerPage.getByRole('heading', { level: 2, name: '公式スキル' }).waitFor()
  for (const title of TITLES) {
    const row = ownerPage.getByRole('listitem').filter({ hasText: title })
    await row.getByRole('link', { name: title }).waitFor()
    if ((await row.getByRole('button').count()) !== 0)
      throw new Error(`${title} still has a button on the list`)
  }
  const hrefs = await ownerPage
    .getByRole('listitem')
    .locator('a[href^="/skills/official/"]')
    .evaluateAll((links) => [...new Set(links.map((link) => link.getAttribute('href')))])
  if (hrefs.join() !== '/skills/official/fluent,/skills/official/carbon,/skills/official/dads')
    throw new Error(`unexpected official links: ${hrefs}`)
  await capture(run, FEATURE, '01-team-list-before', ownerPage)
  await ownerPage.goto(`${run.appOrigin}/settings/skills`)
  await ownerPage.getByRole('region', { name: '公式スキル' }).waitFor()
  await capture(run, FEATURE, '02-team-settings-before', ownerPage)
  const before = query(OFFICIAL_SKILLS, 'Artifact Share Local Dev Team')
  if (before.length !== 0)
    throw new Error(`the Team workspace already holds ${before.length} official skills`)
  step('a new workspace lists the three official skills, each linking to its own page, and viewing them adds none', {
    hrefs,
  })

  await chooseInSettings(ownerPage, 'Carbon Design System')
  await capture(run, FEATURE, '03-team-owner-picked-carbon', ownerPage)
  const afterOwner = query(OFFICIAL_SKILLS, 'Artifact Share Local Dev Team')
  if (afterOwner.length !== 1 || afterOwner[0].visibility !== 'workspace')
    throw new Error(`expected one workspace skill: ${JSON.stringify(afterOwner)}`)
  step('the Team owner picks Carbon in Settings, which adds one copy shared with the workspace', {
    skill: afterOwner[0],
  })
  await teamOwner.browser.close()

  const teamMember = await signIn(run, { persona: 'Team member' })
  const memberPage = await jaPage(teamMember)
  await chooseInSettings(memberPage, 'Carbon Design System')
  await capture(run, FEATURE, '04-team-member-picked-carbon', memberPage)
  const afterMember = query(OFFICIAL_SKILLS, 'Artifact Share Local Dev Team')
  if (afterMember.length !== 1 || afterMember[0].id !== afterOwner[0].id)
    throw new Error(`the member's pick did not reuse the copy: ${JSON.stringify(afterMember)}`)
  await memberPage.goto(`${run.appOrigin}/skills`)
  const carbon = memberPage.getByRole('listitem').filter({
    has: memberPage.getByRole('link', { name: 'Carbon Design System', exact: true }),
  })
  await carbon.getByText('あなたの既定').waitFor()
  const memberHref = await carbon
    .getByRole('link', { name: 'Carbon Design System' })
    .getAttribute('href')
  if (memberHref !== `/skills/${afterOwner[0].id}`)
    throw new Error(`the member's Carbon row links to ${memberHref}`)
  await capture(run, FEATURE, '05-team-member-list', memberPage)
  const memberToken = await createApiToken(
    teamMember.page,
    run,
    `skills official member ${Date.now()}`,
  )
  await teamMember.browser.close()
  const memberDefault = cli('06-member-default', ['skill', 'default', 'show'], memberToken)
  if (memberDefault.user?.id !== afterOwner[0].id || memberDefault.effective !== 'user')
    throw new Error(`member default: ${JSON.stringify(memberDefault)}`)
  step('the Team member’s pick reuses the same copy: still one, now their default too', {
    skill: afterOwner[0].id,
  })

  const plus = await signIn(run, { persona: 'Plus owner' })
  const plusToken = await createApiToken(plus.page, run, `skills official plus ${Date.now()}`)
  const whoami = cli('10-whoami', ['whoami'], plusToken)
  if (!String(whoami.email ?? whoami.user?.email).endsWith('@artifactshare.local'))
    throw new Error('whoami is not a local persona')
  const listed = cli('11-skill-list-before', ['skill', 'list'], plusToken)
  const officialsBefore = listed.officials.map((o) => [o.id, o.skill_id])
  if (JSON.stringify(officialsBefore) !== JSON.stringify([['fluent', null], ['carbon', null], ['dads', null]]))
    throw new Error(`skill list officials: ${JSON.stringify(officialsBefore)}`)
  if (query(OFFICIAL_SKILLS, 'Artifact Share Local Dev Plus').length !== 0)
    throw new Error('the Plus workspace already holds an official skill')
  step('skill list shows the three official skills to an AI, none added yet', {
    officials: officialsBefore,
  })

  const got = cli('12-skill-get-carbon', ['skill', 'get', 'carbon'], plusToken)
  const added = query(OFFICIAL_SKILLS, 'Artifact Share Local Dev Plus')
  if (added.length !== 1 || got.skill?.id !== added[0].id || got.skill?.name !== 'carbon')
    throw new Error(`skill get carbon: ${JSON.stringify({ got: got.skill?.id, added })}`)
  const reads = query(
    'SELECT surface, choice FROM skill_reads WHERE skill_shareable_id = ?',
    added[0].id,
  )
  if (reads.length !== 1 || reads[0].surface !== 'cli')
    throw new Error(`reads: ${JSON.stringify(reads)}`)
  const listedAfter = cli('13-skill-list-after', ['skill', 'list'], plusToken)
  if (listedAfter.officials.find((o) => o.id === 'carbon')?.skill_id !== added[0].id)
    throw new Error('skill list does not point carbon at the added skill')
  const again = cli('14-skill-get-carbon-again', ['skill', 'get', '--name', 'Carbon Design System'], plusToken)
  if (again.skill?.id !== added[0].id || query(OFFICIAL_SKILLS, 'Artifact Share Local Dev Plus').length !== 1)
    throw new Error('the second read added another copy')
  step('an AI’s skill get carbon adds it on that first read, records the read, and later reads reuse it', {
    skill: added[0].id,
    reads,
  })

  const plusPage = await jaPage(plus)
  await plusPage.goto(`${run.appOrigin}/skills/official/fluent`)
  await plusPage.getByRole('heading', { level: 1, name: 'Fluent 2 Design System' }).waitFor()
  await capture(run, FEATURE, '20-fluent-official-page', plusPage)
  if (query(OFFICIAL_SKILLS, 'Artifact Share Local Dev Plus').length !== 1)
    throw new Error('opening the official page added a skill')
  await actUntil(
    plusPage,
    () => plusPage.getByRole('button', { name: '自分の既定にする' }).click(),
    plusPage.getByRole('button', { name: '自分の既定を解除' }),
    { timeout: 60_000 },
  )
  await plusPage.waitForURL(/\/skills\/[a-z0-9]{10}$/u)
  await capture(run, FEATURE, '21-fluent-made-default', plusPage)
  const fluent = query(OFFICIAL_SKILLS, 'Artifact Share Local Dev Plus').filter(
    (row) => row.name === 'fluent',
  )
  if (fluent.length !== 1 || !plusPage.url().endsWith(`/skills/${fluent[0].id}`))
    throw new Error(`fluent: ${JSON.stringify(fluent)} at ${plusPage.url()}`)
  await plusPage.goto(`${run.appOrigin}/skills/official/fluent`)
  await plusPage.waitForURL(`${run.appOrigin}/skills/${fluent[0].id}`)
  step('making Fluent 2 the default from its page adds it once and opens the workspace’s skill, where the page now leads', {
    skill: fluent[0].id,
  })
  await plus.browser.close()
} finally {
  writeFileSync(
    join(evidenceDir(run, FEATURE), 'steps.json'),
    `${JSON.stringify(steps, null, 2)}\n`,
  )
}
