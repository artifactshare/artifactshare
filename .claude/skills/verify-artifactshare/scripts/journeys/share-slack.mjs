#!/usr/bin/env node
// Journey: sharing a file some time after it was created notifies the
// project's Slack channel once. The sharing dialog and the move dialog say so
// before the change and can skip it, and nothing is queued for a skipped
// share, a re-share, or a project without a channel. The project's activity
// shows each first share once.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/share-slack.mjs [--run <id>]
//
// Slack is never called: the journey writes a channel into the run's database
// and reads the notification queue there.
//
// Evidence: .verify-artifactshare/runs/<id>/evidence/share-slack/
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  actUntil,
  capture,
  createApiToken,
  openRun,
  runCli,
  signIn,
  uiText,
} from '../harness.mjs'

const FEATURE = 'share-slack'
const runIndex = process.argv.indexOf('--run')
const run = openRun(runIndex > 0 ? process.argv[runIndex + 1] : undefined)
const stamp = Date.now()
const steps = []
const step = (name, detail) => {
  steps.push({ name, ...detail })
  console.log(`ok ${name}`)
}
const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}

const workDir = join(run.runDir, `${FEATURE}-work`)
mkdirSync(workDir, { recursive: true })

const inDatabase = (use) => {
  const folder = join(
    run.runDir,
    'state',
    'v3',
    'd1',
    'miniflare-D1DatabaseObject',
  )
  const databases = readdirSync(folder).filter(
    (name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite',
  )
  assert(databases.length === 1, `expected one D1 file: ${databases}`)
  const database = new DatabaseSync(join(folder, databases[0]))
  try {
    return use(database)
  } finally {
    database.close()
  }
}
const connectChannel = (projectId) =>
  inDatabase((database) =>
    database
      .prepare(
        `INSERT INTO container_slack_channels (container_id, webhook_url,
           channel_id, channel_name, slack_team_id, slack_team_name,
           created_at, updated_at)
         VALUES (?, 'https://hooks.slack.invalid/x', 'C1', '#design-review',
           'T1', 'Team', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
      )
      .run(projectId),
  )
const queuedFor = (fileId) =>
  inDatabase(
    (database) =>
      database
        .prepare(
          'SELECT count(*) AS n FROM slack_notification_outbox WHERE shareable_id = ?',
        )
        .get(fileId).n,
  )

const owner = await signIn(run, {
  persona: 'Team owner',
  next: '/settings/tokens',
})
try {
  const { page } = owner
  page.setDefaultTimeout(20_000)
  const token = await createApiToken(page, run, `verify-share-slack-${stamp}`)
  let calls = 0
  const cli = (args) => {
    calls += 1
    const name = `${String(calls).padStart(2, '0')}-${args[0]}`
    const result = runCli(run, FEATURE, name, [...args, '--json'], { token })
    assert(result.exitCode === 0, `CLI: ${result.stdout}${result.stderr}`)
    return result.json.data ?? result.json
  }
  const createProject = (name) => {
    const created = cli(['projects', 'create', `${name} ${stamp}`])
    return created.project?.id ?? created.id
  }
  const post = (name, projectId) => {
    const file = join(workDir, `${name}.md`)
    writeFileSync(file, `# ${name} ${stamp}\n`)
    return cli([
      'share',
      file,
      ...(projectId ? ['--project-id', projectId] : []),
      '--visibility',
      'private',
    ]).artifact.id
  }
  const connected = createProject('Design')
  const quiet = createProject('Quiet')
  // A project open to the workspace never adopts a private file on a move.
  inDatabase((database) =>
    database
      .prepare(
        "UPDATE artifact_containers SET base_visibility = 'private' WHERE id IN (?, ?)",
      )
      .run(connected, quiet),
  )
  connectChannel(connected)

  const openFromMenu = async (target, locale, fileId, item, title) => {
    await target.goto(`${run.appOrigin}/a/${fileId}`)
    const dialog = target.getByRole('dialog', { name: uiText(locale, title) })
    await actUntil(
      target,
      async () => {
        await target
          .getByRole('button', { name: uiText(locale, 'vw.more') })
          .first()
          .click()
        await target
          .getByRole('menuitem', { name: uiText(locale, item) })
          .click()
      },
      dialog,
    )
    return dialog
  }
  const openSharing = async (target, locale, fileId) => {
    const dialog = await openFromMenu(
      target,
      locale,
      fileId,
      'vw.changeVisibility',
      'visibilityDialog.title',
    )
    const project = new RegExp(
      `^${uiText(locale, 'upload.visibility.project')}`,
      'u',
    )
    await actUntil(
      target,
      async () => {
        await dialog.getByRole('button', { expanded: false }).click()
        await target.getByRole('menuitemradio', { name: project }).click()
      },
      dialog.getByRole('button', { name: project }),
    )
    await target.getByRole('menu').waitFor({ state: 'detached' })
    return dialog
  }
  const openMove = async (target, locale, fileId, projectName) => {
    const dialog = await openFromMenu(
      target,
      locale,
      fileId,
      'vw.move',
      'move.title',
    )
    await dialog
      .getByRole('radio', { name: new RegExp(`${projectName} ${stamp}`, 'u') })
      .click()
    await dialog.locator('#move-share-with-project').waitFor()
    return dialog
  }
  const settled = async (name, target, dialog) => {
    await target.waitForFunction(() =>
      document
        .getAnimations()
        .every((animation) => animation.playState !== 'running'),
    )
    await capture(run, FEATURE, name, target, dialog)
  }

  const sample = post('sample', connected)
  const sampleQuiet = post('sample-quiet', quiet)
  const movable = post('movable')
  const storageState = await owner.context.storageState()
  for (const phone of [false, true]) {
    for (const colorScheme of ['light', 'dark']) {
      const context = await owner.browser.newContext({
        storageState,
        ignoreHTTPSErrors: true,
        locale: 'ja',
        colorScheme,
        reducedMotion: 'reduce',
        viewport: phone
          ? { width: 390, height: 844 }
          : { width: 1280, height: 860 },
        ...(phone ? { isMobile: true, hasTouch: true } : {}),
      })
      const view = await context.newPage()
      view.setDefaultTimeout(20_000)
      const label = `ja-${colorScheme}-${phone ? 'phone' : 'desktop'}`
      await settled(
        `share-no-channel-${label}`,
        view,
        await openSharing(view, 'ja', sampleQuiet),
      )
      await settled(
        `share-${label}`,
        view,
        await openSharing(view, 'ja', sample),
      )
      await settled(
        `move-no-channel-${label}`,
        view,
        await openMove(view, 'ja', movable, 'Quiet'),
      )
      await settled(
        `move-${label}`,
        view,
        await openMove(view, 'ja', movable, 'Design'),
      )
      await context.close()
    }
  }
  step('dialogs captured in ja, light and dark, desktop and phone')

  const optOut = (dialog) =>
    dialog.getByRole('checkbox', {
      name: uiText('en', 'upload.slackNotify.optOut'),
    })
  const save = async (dialog) => {
    await dialog
      .getByRole('button', { name: uiText('en', 'visibilityDialog.save') })
      .click()
    await dialog.waitFor({ state: 'hidden' })
  }

  await save(await openSharing(page, 'en', sample))
  assert(queuedFor(sample) === 1, 'the first share must queue one message')
  step('sharing in the dialog queues one Slack message')

  const muted = post('muted', connected)
  const mutedDialog = await openSharing(page, 'en', muted)
  await optOut(mutedDialog).click()
  await save(mutedDialog)
  assert(queuedFor(muted) === 0, 'a skipped share must queue nothing')
  cli(['edit', muted, '--visibility', 'private'])
  const again = await openSharing(page, 'en', muted)
  assert((await optOut(again).count()) === 0, 'a re-share is not a first share')
  await save(again)
  assert(queuedFor(muted) === 0, 'a re-share must queue nothing')
  step('a skipped share and a re-share queue nothing')

  const plain = await openSharing(page, 'en', sampleQuiet)
  assert((await optOut(plain).count()) === 0, 'no channel, no option')
  await save(plain)
  assert(queuedFor(sampleQuiet) === 0, 'no channel, no message')
  step('a project without a channel stays as it was')

  const move = async (fileId, mute) => {
    const dialog = await openMove(page, 'en', fileId, 'Design')
    if (mute) await optOut(dialog).click()
    await dialog
      .getByRole('button', { name: uiText('en', 'move.confirm') })
      .click()
    await dialog.waitFor({ state: 'hidden' })
  }
  await move(movable, false)
  assert(queuedFor(movable) === 1, 'a move that shares must queue one message')
  const mutedMove = post('muted-move')
  await move(mutedMove, true)
  assert(queuedFor(mutedMove) === 0, 'a skipped move must queue nothing')
  step('a move that shares follows the same rule')

  // Four first shares in "Design": two in the dialog and two by a move. The
  // re-share of the skipped file must not add a second line for it.
  const shared = (target, locale, name) =>
    target
      .getByRole('listitem')
      .filter({ hasText: `${name} ${stamp}` })
      .filter({
        hasText: uiText(locale, 'home.actorSharedInline').trim().split('  ').at(-1),
      })
  await page.goto(`${run.appOrigin}/projects/${connected}/activity`)
  await shared(page, 'en', 'sample').waitFor()
  for (const name of ['sample', 'muted', 'movable', 'muted-move'])
    assert(
      (await shared(page, 'en', name).count()) === 1,
      `the activity must show ${name} shared once`,
    )
  assert(
    (await page
      .getByRole('listitem')
      .filter({ has: page.locator('time') })
      .count()) === 4,
    'a file shared later must not also show as an addition',
  )
  for (const phone of [false, true]) {
    for (const colorScheme of ['light', 'dark']) {
      const context = await owner.browser.newContext({
        storageState,
        ignoreHTTPSErrors: true,
        locale: 'ja',
        colorScheme,
        reducedMotion: 'reduce',
        viewport: phone
          ? { width: 390, height: 844 }
          : { width: 1280, height: 860 },
        ...(phone ? { isMobile: true, hasTouch: true } : {}),
      })
      const view = await context.newPage()
      await view.goto(`${run.appOrigin}/projects/${connected}/activity`)
      await shared(view, 'ja', 'sample').waitFor()
      await capture(
        run,
        FEATURE,
        `activity-ja-${colorScheme}-${phone ? 'phone' : 'desktop'}`,
        view,
      )
      await context.close()
    }
  }
  step('the project activity shows each first share once')
  console.log(`PASS ${FEATURE}`)
} finally {
  writeFileSync(
    join(run.evidenceDir, FEATURE, 'steps.json'),
    `${JSON.stringify(steps, null, 2)}\n`,
  )
  await owner.browser.close()
}
