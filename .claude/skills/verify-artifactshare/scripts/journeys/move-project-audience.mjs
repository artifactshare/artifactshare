#!/usr/bin/env node
// Journey: an owner moves a private file into a project from the viewer's
// Move dialog. Into a members-only project the dialog offers "Also share with
// project members" (checked), and the move makes the file visible to the
// project; unchecked, it stays private. The dialog names who gains access.
// Into an "Everyone in this workspace" project the dialog says sharing stays as is. A project member who is not a
// grantee opens the adopted file, and may not move a colleague's file where
// other people can view it. The CLI `move` reports the same outcome.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/move-project-audience.mjs [--run <id>] [--captures-only]
//
// --captures-only stops after the dialog screenshots (used for the "before"
// critique on a build without the checkbox).
//
// Evidence: .verify-artifactshare/runs/<id>/evidence/move-project-audience/
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  actUntil,
  capture,
  createApiToken,
  openRun,
  runCli,
  signIn,
  uiText,
} from '../harness.mjs'

const FEATURE = 'move-project-audience'
const runIndex = process.argv.indexOf('--run')
const run = openRun(runIndex > 0 ? process.argv[runIndex + 1] : undefined)
const capturesOnly = process.argv.includes('--captures-only')
const stamp = Date.now()
const membersProject = `Members only ${stamp}`
const everyoneProject = `Everyone ${stamp}`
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
const htmlFile = (name, heading) => {
  const path = join(workDir, name)
  writeFileSync(
    path,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${heading}</title></head><body><main><h1>${heading}</h1></main></body></html>`,
  )
  return path
}

// Signing in creates the member, whose name the dialogs list.
await (
  await signIn(run, { persona: 'Team member', next: '/' })
).browser.close()
const { browser, context, page } = await signIn(run, {
  persona: 'Team owner',
  next: '/settings/tokens',
})
page.setDefaultTimeout(20_000)
try {
  const token = await createApiToken(page, run, `verify-move-${stamp}`)
  const cli = (name, args) => {
    const result = runCli(run, FEATURE, name, [...args, '--json'], { token })
    assert(result.exitCode === 0, `${name} failed: ${result.stderr}`)
    return result.json.data ?? result.json
  }
  const whoami = cli('00-whoami', ['whoami'])
  assert(
    JSON.stringify(whoami).includes('@artifactshare.local'),
    'whoami is not a local dev account',
  )
  const members = cli('01-project-members', [
    'projects',
    'create',
    membersProject,
    '--visibility',
    'private',
  ])
  const everyone = cli('02-project-everyone', [
    'projects',
    'create',
    everyoneProject,
  ])
  const membersId = members.project?.id ?? members.id
  const everyoneId = everyone.project?.id ?? everyone.id
  const memberEmail = ['dev-team-member', 'artifactshare.local'].join('@')
  cli('03-add-member', [
    'projects',
    'edit',
    membersId,
    '--add-email',
    memberEmail,
  ])
  step('projects created', { membersId, everyoneId })

  const share = (name, title) =>
    cli(name, [
      'share',
      htmlFile(`${name}.html`, title),
      '--visibility',
      'private',
    ]).artifact.id
  const dialogFile = share('03-share-dialog', `Move dialog ${stamp}`)
  step('private file shared', { dialogFile })

  const openMoveDialog = async (target, locale) => {
    await target.goto(`${run.appOrigin}/a/${dialogFile}`)
    const dialog = target.getByRole('dialog', {
      name: uiText(locale, 'move.title'),
    })
    await actUntil(
      target,
      async () => {
        await target
          .getByRole('button', { name: uiText(locale, 'vw.more') })
          .first()
          .click()
        await target
          .getByRole('menuitem', { name: uiText(locale, 'vw.move') })
          .click()
      },
      dialog,
    )
    return dialog
  }

  const variants = capturesOnly
    ? [
        { locale: 'ja', colorScheme: 'light', phone: false },
        { locale: 'en', colorScheme: 'light', phone: false },
      ]
    : [false, true].flatMap((phone) =>
        ['light', 'dark'].map((colorScheme) => ({
          locale: 'ja',
          colorScheme,
          phone,
        })),
      )
  const storageState = await context.storageState()
  for (const { locale, colorScheme, phone } of variants) {
    const viewContext = await browser.newContext({
      storageState,
      ignoreHTTPSErrors: true,
      locale,
      colorScheme,
      reducedMotion: 'reduce',
      viewport: phone
        ? { width: 390, height: 844 }
        : { width: 1280, height: 860 },
      ...(phone ? { isMobile: true, hasTouch: true } : {}),
    })
    const viewPage = await viewContext.newPage()
    viewPage.setDefaultTimeout(20_000)
    const dialog = await openMoveDialog(viewPage, locale)
    const label = `${locale}-${colorScheme}-${phone ? 'phone' : 'desktop'}`
    for (const [state, project] of [
      ['members-only', membersProject],
      ['everyone', everyoneProject],
    ]) {
      await dialog.getByRole('radio', { name: new RegExp(project) }).click()
      if (!capturesOnly) {
        const checkbox = dialog.getByRole('checkbox', {
          name: uiText(locale, 'move.shareWithProject'),
        })
        if (state === 'members-only') {
          assert(await checkbox.isChecked(), 'checkbox should start checked')
          await dialog
            .getByRole('definition')
            .getByText('Team member', { exact: true })
            .waitFor()
        } else {
          await dialog
            .getByText(uiText(locale, 'move.audienceKeptWorkspaceProject'))
            .waitFor()
          assert((await checkbox.count()) === 0, 'no checkbox for everyone')
        }
      }
      // The Move button fades in from its disabled state; capture it settled.
      await viewPage.waitForFunction(() =>
        document
          .getAnimations()
          .every((animation) => animation.playState !== 'running'),
      )
      await capture(run, FEATURE, `dialog-${state}-${label}`, viewPage, dialog)
      step(`dialog ${state} ${label}`)
    }
    await viewContext.close()
  }
  if (capturesOnly) {
    console.log(`PASS ${FEATURE} (captures only)`)
  } else {
    // Default move: the checkbox stays checked and the file joins the project.
    const dialog = await openMoveDialog(page, 'en')
    await dialog
      .getByRole('radio', { name: new RegExp(membersProject) })
      .click()
    await dialog.getByRole('button', { name: 'Move', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    await page
      .getByText(uiText('en', 'toast.movedShared', { name: membersProject }))
      .waitFor()
    await capture(run, FEATURE, 'moved-adopted', page)
    const adopted = cli('10-get-adopted', ['artifacts', 'get', dialogFile])
    assert(
      JSON.stringify(adopted).includes('"visibility":"project"'),
      `expected project visibility: ${JSON.stringify(adopted)}`,
    )
    step('ui move adopted project audience')

    // Opt out: uncheck and the file stays private.
    const keptFile = share('11-share-kept', `Move kept ${stamp}`)
    await page.goto(`${run.appOrigin}/a/${keptFile}`)
    const keptDialog = page.getByRole('dialog', { name: 'Choose a destination' })
    await actUntil(
      page,
      async () => {
        await page.getByRole('button', { name: 'More' }).first().click()
        await page
          .getByRole('menuitem', { name: 'Move to another place' })
          .click()
      },
      keptDialog,
    )
    await keptDialog
      .getByRole('radio', { name: new RegExp(membersProject) })
      .click()
    await keptDialog
      .getByRole('checkbox', { name: 'Also share with project members' })
      .uncheck()
    await keptDialog.getByRole('button', { name: 'Move', exact: true }).click()
    await keptDialog.waitFor({ state: 'hidden' })
    const kept = cli('12-get-kept', ['artifacts', 'get', keptFile])
    assert(
      JSON.stringify(kept).includes('"visibility":"private"'),
      `expected private visibility: ${JSON.stringify(kept)}`,
    )
    step('ui move with checkbox off kept private')

    // CLI: move into the members-only project adopts; --keep-visibility keeps;
    // into the everyone project it stays private with a hint.
    const cliAdopted = cli('13-move-adopt', [
      'move',
      share('13-share', `CLI adopt ${stamp}`),
      '--project-id',
      membersId,
    ])
    assert(
      cliAdopted.share.audience.kind === 'adopted_project' &&
        cliAdopted.share.visibility === 'project',
      `cli adopt: ${JSON.stringify(cliAdopted)}`,
    )
    const cliKeep = cli('14-move-keep', [
      'move',
      share('14-share', `CLI keep ${stamp}`),
      '--project-id',
      membersId,
      '--keep-visibility',
    ])
    assert(
      cliKeep.share.audience.kind === 'kept_private' &&
        cliKeep.share.audience.reason === 'requested',
      `cli keep: ${JSON.stringify(cliKeep)}`,
    )
    const cliEveryone = cli('15-move-everyone', [
      'move',
      share('15-share', `CLI everyone ${stamp}`),
      '--project-id',
      everyoneId,
    ])
    assert(
      cliEveryone.share.audience.kind === 'kept_private' &&
        cliEveryone.share.audience.reason === 'workspace_project' &&
        cliEveryone.share.visibility === 'private',
      `cli everyone: ${JSON.stringify(cliEveryone)}`,
    )
    const cliEdit = cli('16-edit-explicit-private', [
      'edit',
      share('16-share', `CLI edit private ${stamp}`),
      '--project-id',
      membersId,
      '--visibility',
      'private',
    ])
    assert(
      cliEdit.share.visibility === 'private',
      `cli edit private: ${JSON.stringify(cliEdit)}`,
    )
    step('cli move and edit report the audience outcome')

    // A project member who holds no grant opens the adopted file.
    const member = await signIn(run, {
      persona: 'Team member',
      next: `/a/${dialogFile}`,
    })
    await member.page
      .frameLocator('iframe')
      .first()
      .getByRole('heading', { name: `Move dialog ${stamp}` })
      .waitFor()
    await capture(run, FEATURE, 'member-opens-adopted', member.page)
    step('project member opens the adopted file')

    // The same member may not move a colleague's file to other viewers.
    const colleagueFile = cli('17-share-colleague', [
      'share',
      htmlFile('17-share-colleague.html', `Colleague ${stamp}`),
      '--project-id',
      everyoneId,
      '--visibility',
      'project',
    ]).artifact.id
    await member.page.goto(`${run.appOrigin}/settings/tokens`)
    const memberToken = await createApiToken(
      member.page,
      run,
      `verify-move-member-${stamp}`,
    )
    const refused = runCli(
      run,
      FEATURE,
      '18-member-move',
      ['move', colleagueFile, '--project-id', membersId, '--json'],
      { token: memberToken },
    )
    assert(
      refused.exitCode !== 0 && refused.stderr.includes('who can view'),
      `member move should be refused: ${refused.stdout}${refused.stderr}`,
    )
    await member.browser.close()
    const unmoved = cli('19-get-colleague', ['artifacts', 'get', colleagueFile])
    assert(
      JSON.stringify(unmoved).includes(everyoneId),
      `expected the file to stay: ${JSON.stringify(unmoved)}`,
    )
    step('a member may not move a colleague’s file to other viewers')
    console.log(`PASS ${FEATURE}`)
  }
} finally {
  writeFileSync(
    join(run.evidenceDir, FEATURE, 'steps.json'),
    `${JSON.stringify(steps, null, 2)}\n`,
  )
  await browser.close()
}
