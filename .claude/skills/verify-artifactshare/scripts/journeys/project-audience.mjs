#!/usr/bin/env node
// Journey: a project manager who does not own a file switches it between
// "Project members" and "Everyone in this workspace" from the viewer and the
// CLI. The dialog offers only those two audiences and no people list, and the
// CLI refuses to publish the colleague's file by link.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/project-audience.mjs [--run <id>]
//
// The dev personas have no company domain, so the journey writes one into the
// run's database: "Everyone in this workspace" needs it.
//
// Evidence: .verify-artifactshare/runs/<id>/evidence/project-audience/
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

const FEATURE = 'project-audience'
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
const title = `Colleague report ${stamp}`
const file = join(workDir, 'report.html')
writeFileSync(
  file,
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1></main></body></html>`,
)

const setCompanyDomain = () => {
  const folder = join(run.runDir, 'state', 'v3', 'd1', 'miniflare-D1DatabaseObject')
  const databases = readdirSync(folder).filter(
    (name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite',
  )
  assert(databases.length === 1, `expected one D1 file: ${databases}`)
  const database = new DatabaseSync(join(folder, databases[0]))
  database.exec(
    "UPDATE workspaces SET hd = 'example.com' WHERE name = 'Artifact Share Local Dev Team'",
  )
  database.close()
}

const sessions = []
const open = async (persona) => {
  const session = await signIn(run, { persona, next: '/settings/tokens' })
  sessions.push(session)
  session.page.setDefaultTimeout(20_000)
  const token = await createApiToken(
    session.page,
    run,
    `verify-audience-${stamp}`,
  )
  return {
    ...session,
    cli: (name, args) =>
      runCli(run, FEATURE, name, [...args, '--json'], { token }),
  }
}
const data = (result) => {
  assert(result.exitCode === 0, `CLI failed: ${result.stdout}${result.stderr}`)
  return result.json.data ?? result.json
}

// Menus and dialogs fade, so a capture waits until nothing is moving.
const captureSettled = async (name, page, scope) => {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((animation) => animation.playState !== 'running'),
  )
  await capture(run, FEATURE, name, page, scope)
}

// An audience's description can name the other audience, so anchor the name.
const startsWith = (text) => new RegExp(`^${text}`, 'u')

const openDialog = async (page, locale, fileId) => {
  await page.goto(`${run.appOrigin}/a/${fileId}`)
  const dialog = page.getByRole('dialog', {
    name: uiText(locale, 'visibilityDialog.title'),
  })
  await actUntil(
    page,
    async () => {
      await page
        .getByRole('button', { name: uiText(locale, 'vw.more') })
        .first()
        .click()
      await page
        .getByRole('menuitem', { name: uiText(locale, 'vw.changeVisibility') })
        .click()
    },
    dialog,
  )
  return dialog
}

try {
  const owner = await open('Team owner')
  const manager = await open('Team member')
  setCompanyDomain()
  const project = data(
    manager.cli('01-create-project', [
      'projects',
      'create',
      `Audience ${stamp}`,
    ]),
  )
  const projectId = project.project?.id ?? project.id
  const fileId = data(
    owner.cli('02-share', [
      'share',
      file,
      '--project-id',
      projectId,
      '--visibility',
      'project',
    ]),
  ).artifact.id
  step('a colleague posts a file to the manager’s project', { fileId })

  const storageState = await manager.context.storageState()
  for (const phone of [false, true]) {
    for (const colorScheme of ['light', 'dark']) {
      const context = await manager.browser.newContext({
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
      const page = await context.newPage()
      page.setDefaultTimeout(20_000)
      const label = `ja-${colorScheme}-${phone ? 'phone' : 'desktop'}`
      const dialog = await openDialog(page, 'ja', fileId)
      await captureSettled(`dialog-project-${label}`, page, dialog)
      await dialog.getByRole('button', { expanded: false }).click()
      await captureSettled(`menu-${label}`, page)
      await page
        .getByRole('menuitemradio', {
          name: startsWith(uiText('ja', 'upload.visibility.workspace')),
        })
        .click()
      await page.getByRole('menu').waitFor({ state: 'detached' })
      await captureSettled(`dialog-workspace-${label}`, page, dialog)
      await context.close()
    }
  }
  step('dialog captured in ja, light and dark, desktop and phone')

  const { page } = manager
  const dialog = await openDialog(page, 'en', fileId)
  assert(
    (await dialog.getByRole('combobox').count()) === 0,
    'a manager must not get the people field',
  )
  await dialog.getByRole('button', { expanded: false }).click()
  const choices = await page.getByRole('menuitemradio').allInnerTexts()
  assert(
    choices.length === 2 &&
      choices[0].startsWith(uiText('en', 'upload.visibility.project')) &&
      choices[1].startsWith(uiText('en', 'upload.visibility.workspace')),
    `unexpected audiences: ${JSON.stringify(choices)}`,
  )
  await page.keyboard.press('Escape')
  const audience = dialog.getByRole('button', { expanded: false })
  await actUntil(
    page,
    async () => {
      await audience.click()
      await page
        .getByRole('menuitemradio', {
          name: startsWith(uiText('en', 'upload.visibility.workspace')),
        })
        .click()
    },
    dialog.getByRole('button', {
      name: startsWith(uiText('en', 'upload.visibility.workspace')),
    }),
  )
  const saved = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      request.url().endsWith(`/api/shareables/${fileId}/save`),
  )
  await dialog
    .getByRole('button', { name: uiText('en', 'visibilityDialog.save') })
    .click()
  assert(
    (await saved).postData() === '{"visibility":"workspace"}',
    'the save must carry the audience only',
  )
  await dialog.waitFor({ state: 'hidden' })
  await page
    .getByText(uiText('en', 'visibilityDialog.success'))
    .first()
    .waitFor()
  await capture(run, FEATURE, 'saved-workspace', page)
  const visibilityOf = (name) =>
    data(owner.cli(name, ['artifacts', 'get', fileId]))
  assert(
    JSON.stringify(visibilityOf('03-get')).includes('"visibility":"workspace"'),
    'the owner should see the new audience',
  )
  step('the manager opens the file to the workspace in the dialog')

  const narrowed = data(
    manager.cli('04-edit-project', ['edit', fileId, '--visibility', 'project']),
  )
  assert(
    narrowed.share.visibility === 'project',
    `expected project: ${JSON.stringify(narrowed)}`,
  )
  step('the manager narrows it back with the CLI')

  const refused = manager.cli('05-edit-link', [
    'edit',
    fileId,
    '--visibility',
    'link',
  ])
  assert(refused.exitCode !== 0, 'a manager must not publish by link')
  assert(
    JSON.stringify(visibilityOf('06-get')).includes('"visibility":"project"'),
    'the refused edit must not change the file',
  )
  step('the CLI refuses to publish a colleague’s file by link')
  console.log(`PASS ${FEATURE}`)
} finally {
  writeFileSync(
    join(run.evidenceDir, FEATURE, 'steps.json'),
    `${JSON.stringify(steps, null, 2)}\n`,
  )
  for (const { browser } of sessions) await browser.close()
}
