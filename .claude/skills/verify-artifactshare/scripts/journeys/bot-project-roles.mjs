#!/usr/bin/env node
// Journey: a bot may post exactly where it holds the Can post role. A Team
// owner creates two projects, adds a bot to the first one, and the bot's CLI
// posts there and is refused in the second. The project manager then picks the
// bot by name in the second project's members dialog, where no address is
// shown and Can manage is not offered, and the same CLI posts there; View only
// takes posting away but keeps reading; removing the role on the Settings bots
// page takes the project away altogether.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/bot-project-roles.mjs [--run <id>]
//
// Evidence: .verify-artifactshare/runs/<id>/evidence/bot-project-roles/
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  actUntil,
  capture,
  evidenceDir,
  openRun,
  runCli,
  signIn,
  uiText,
} from '../harness.mjs'

const FEATURE = 'bot-project-roles'
const runIndex = process.argv.indexOf('--run')
const run = openRun(runIndex > 0 ? process.argv[runIndex + 1] : undefined)
const stamp = Date.now()
const homeProject = `Verify bot home ${stamp}`
const otherProject = `Verify bot other ${stamp}`
const botName = `verify-bot-${stamp}`.slice(0, 30)
// The run's CLI home outlives one journey, so each run imports into its own
// profile instead of replacing a credential an earlier run still holds.
const profile = `bot-${stamp}`
const steps = []
const step = (name, detail) => {
  steps.push({ name, ...detail })
  console.log(`ok ${name}`)
}

const workDir = join(run.runDir, 'bot-project-roles-work')
mkdirSync(workDir, { recursive: true })
const htmlFile = (name, heading) => {
  const path = join(workDir, name)
  writeFileSync(
    path,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${heading}</title></head><body><main><h1>${heading}</h1></main></body></html>`,
  )
  return path
}
const homeFile = htmlFile('bot-home.html', `Verify bot home file ${stamp}`)
const otherFile = htmlFile('bot-other.html', `Verify bot other file ${stamp}`)
const laterFile = htmlFile('bot-later.html', `Verify bot later file ${stamp}`)

const t = (key, vars) => uiText('en', key, vars)
const roleLabel = (role) => t(`projectShareDefaults.role.${role}`)

const createProject = async (page, name) => {
  await page.goto(`${run.appOrigin}/projects`)
  await page.getByRole('heading', { name: 'Projects', level: 1 }).waitFor()
  await actUntil(
    page,
    () => page.getByRole('button', { name: 'Create', exact: true }).click(),
    page.getByRole('dialog', { name: 'Create project' }),
  )
  const dialog = page.getByRole('dialog', { name: 'Create project' })
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await page.waitForURL(/\/projects\/(?!archived)[^/]+/u)
  const id = new URL(page.url()).pathname.split('/')[2]
  await page.getByRole('heading', { name, level: 1 }).waitFor()
  return id
}

// The project members dialog is the project manager's own path for giving a
// bot a role: the same editor and the same roles people get.
const MEMBERS_BUTTON =
  /^(?:Add project members|\d+ members?(?: · \d+ bots?)?)$/u
const openMembers = async (page, projectId) => {
  await page.goto(`${run.appOrigin}/projects/${projectId}`)
  const dialog = page.getByRole('dialog', { name: t('projectShareDefaults.title') })
  await actUntil(
    page,
    () =>
      page
        .getByRole('button', { name: MEMBERS_BUTTON })
        .first()
        .click(),
    dialog,
  )
  return dialog
}

// Opens a row's role picker and returns the roles it offers, leaving it open so
// the caller can pick one.
const botRoleOptions = async (row) => {
  await row
    .getByRole('combobox', { name: t('projectShareDefaults.role.ariaLabel') })
    .click()
  const texts = await page.getByRole('option').allInnerTexts()
  return texts.map((text) => text.trim())
}

const saveMembers = async (page, dialog) => {
  await dialog.getByRole('button', { name: t('visibilityDialog.save') }).click()
  await dialog.waitFor({ state: 'detached' })
}

// A bot token is a one-time import, not a bearer token: the CLI exchanges it
// for a rotating credential kept in the profile, and every later command names
// that profile instead of carrying a token.
const asBot = (name, args, options) =>
  runCli(run, FEATURE, name, [...args, '--profile', profile], options)

const botProjects = (name) => {
  const result = asBot(name, ['projects', 'list', '--json'])
  if (result.exitCode !== 0)
    throw new Error(`projects list failed: ${result.stdout}${result.stderr}`)
  return (result.json?.data?.projects ?? []).map((project) => project.id).sort()
}

const share = (name, file, projectId) =>
  asBot(name, ['share', file, '--project-id', projectId, '--json'], {
    cwd: workDir,
  })

const { browser, context, page } = await signIn(run, {
  persona: 'Team owner',
  next: '/projects',
})
page.setDefaultTimeout(20_000)
try {
  const homeId = await createProject(page, homeProject)
  const otherId = await createProject(page, otherProject)
  await capture(run, FEATURE, '01-second-project', page)
  step('the Team owner creates two projects', { homeId, otherId })

  await page.goto(`${run.appOrigin}/settings/bots`)
  await page.getByRole('heading', { name: t('team.bots') }).first().waitFor()
  const createDialog = page.getByRole('dialog', { name: t('team.bots.add.title') })
  await actUntil(
    page,
    () => page.getByRole('button', { name: t('team.bots.add') }).click(),
    createDialog,
  )
  await createDialog.getByRole('textbox', { name: t('team.bots.add.nameLabel') }).fill(botName)
  // The picker shows a short workspace as a button group and a longer one as a
  // search combobox, so wait for it to load and drive whichever this one has.
  const picker = createDialog.locator('#bot-project')
  await picker.waitFor()
  const candidate = new RegExp(`^${homeProject}`, 'u')
  if ((await picker.getAttribute('role')) === 'combobox') {
    await picker.fill(homeProject)
    await createDialog.getByRole('option', { name: candidate }).click()
  } else {
    await picker.getByRole('button', { name: candidate }).click()
  }
  await capture(run, FEATURE, '02-create-bot', page, createDialog)
  const tokenDialog = page.getByRole('dialog', { name: t('team.bots.token.title') })
  await createDialog.getByRole('button', { name: t('team.bots.add.submit') }).click()
  await tokenDialog.waitFor()
  const token = (
    await tokenDialog.locator('[data-testid="bot-token"]').innerText()
  ).trim()
  if (!token.startsWith('asb_')) throw new Error('unexpected bot token text')
  await capture(run, FEATURE, '03-bot-token', page, tokenDialog)
  await tokenDialog.getByRole('checkbox').click()
  await tokenDialog
    .getByRole('button', { name: t('team.bots.token.close') })
    .first()
    .click()
  await tokenDialog.waitFor({ state: 'detached' })
  step('a workspace admin creates the bot in its first project')

  const imported = runCli(
    run,
    FEATURE,
    '04-import-bot-token',
    [
      'profiles',
      'import-token',
      '--profile',
      profile,
      // The run's CLI home is a throwaway directory under the run, and the
      // harness turns the OS credential store off, so the rotating credential
      // has nowhere else to live.
      '--allow-plaintext-token-store',
      '--json',
    ],
    { stdin: token },
  )
  if (imported.exitCode !== 0)
    throw new Error(`bot token import failed: ${imported.stderr}`)
  const whoami = asBot('05-bot-whoami', ['whoami', '--json'])
  const botEmail = whoami.json?.data?.user?.email ?? ''
  if (whoami.exitCode !== 0 || !botEmail.endsWith('@bots.artifactshare.invalid'))
    throw new Error(`bot whoami failed: ${whoami.stdout}${whoami.stderr}`)
  step('the host imports the bot token and the CLI runs as the bot', {
    botEmail,
    baseUrl: run.appOrigin,
  })

  const firstList = botProjects('06-bot-projects-one')
  if (firstList.join() !== homeId)
    throw new Error(`the new bot sees ${firstList.join()}, not ${homeId}`)
  step('the bot lists only the project it holds a role in', {
    projects: firstList,
  })

  const firstPost = share('07-post-home', homeFile, homeId)
  if (firstPost.exitCode !== 0)
    throw new Error(`post to its own project failed: ${firstPost.stderr}`)
  const refusedPost = share('08-post-other-refused', otherFile, otherId)
  if (refusedPost.exitCode === 0)
    throw new Error('posting without a role in the project succeeded')
  step('it posts where it holds Can post and is refused where it holds none', {
    allowed: firstPost.json?.data?.destination,
    refused: refusedPost.json?.error?.code,
  })

  let dialog = await openMembers(page, otherId)
  const addRole = dialog
    .getByRole('combobox', { name: t('projectShareDefaults.role.ariaLabel') })
    .first()
  const addRoleText = (await addRole.innerText()).trim()
  if (addRoleText !== roleLabel('contributor'))
    throw new Error(`the add row offers ${addRoleText}, not Can post`)
  // The manager types part of the bot's name, the way they would a person's.
  const nameFragment = botName.slice(0, 20)
  await dialog
    .getByRole('combobox', {
      name: t('visibilityDialog.grants.inputPlaceholder'),
    })
    .fill(nameFragment)
  const suggestion = page.getByRole('option', {
    name: new RegExp(botName, 'u'),
  })
  await suggestion.waitFor()
  const suggestionText = (await suggestion.innerText()).trim()
  if (suggestionText.includes('@'))
    throw new Error(`the suggestion shows an address: ${suggestionText}`)
  const picked = await capture(run, FEATURE, '09-pick-bot-by-name', page)
  if (picked.aria.includes('bots.artifactshare.invalid'))
    throw new Error('the suggestion put the bot address in the page')
  await suggestion.click()

  const botRow = dialog.getByRole('listitem').filter({ hasText: botName })
  await botRow.waitFor()
  const rowText = (await botRow.innerText()).trim()
  if (rowText.includes('@'))
    throw new Error(`the bot row shows an address: ${rowText}`)
  const added = await capture(run, FEATURE, '09b-bot-added-by-name', page)
  if (added.aria.includes('bots.artifactshare.invalid'))
    throw new Error('the bot address reached the accessibility tree')
  const offered = await botRoleOptions(botRow)
  if (offered.join('|') !== [roleLabel('viewer'), roleLabel('contributor')].join('|'))
    throw new Error(`the bot row offers ${JSON.stringify(offered)}`)
  await page
    .getByRole('option', { name: roleLabel('contributor'), exact: true })
    .click()
  await saveMembers(page, dialog)
  step('the project manager picks the bot by name and gives it Can post', {
    nameFragment,
    suggestionText,
    offered,
  })

  const secondList = botProjects('10-bot-projects-two')
  if (secondList.join() !== [homeId, otherId].sort().join())
    throw new Error(`the bot sees ${secondList.join()} after the grant`)
  const secondPost = share('11-post-other', otherFile, otherId)
  if (secondPost.exitCode !== 0)
    throw new Error(`post to the granted project failed: ${secondPost.stderr}`)
  const otherArtifactId = secondPost.json?.data?.artifact?.id
  step('the Can post role alone lets the same credential post there', {
    projects: secondList,
    artifactId: otherArtifactId,
  })

  dialog = await openMembers(page, otherId)
  const savedRow = dialog.getByRole('listitem').filter({ hasText: botName })
  const savedOffered = await botRoleOptions(savedRow)
  if (savedOffered.includes(roleLabel('manager')))
    throw new Error(`the saved bot row offers ${JSON.stringify(savedOffered)}`)
  await page
    .getByRole('option', { name: roleLabel('viewer'), exact: true })
    .click()
  await capture(run, FEATURE, '12-downgrade-to-viewer', page, dialog)
  await saveMembers(page, dialog)

  const viewerPost = share('13-post-other-viewer', laterFile, otherId)
  if (viewerPost.exitCode === 0)
    throw new Error('a View only bot posted into the project')
  const stillReads = asBot('14-read-as-viewer', [
    'artifacts',
    'get',
    otherArtifactId,
    '--json',
  ])
  if (stillReads.exitCode !== 0)
    throw new Error(`a View only bot lost read access: ${stillReads.stderr}`)
  const viewerList = botProjects('15-bot-projects-viewer')
  if (viewerList.join() !== homeId)
    throw new Error(`a View only bot still lists ${viewerList.join()}`)
  step('View only takes posting away and keeps reading', {
    refused: viewerPost.json?.error?.code,
    projects: viewerList,
  })

  await page.goto(`${run.appOrigin}/settings/bots`)
  const row = page.locator('[data-testid="bot-row"]').filter({ hasText: botName })
  const listedProjects = await row
    .locator('[data-testid="bot-project"]')
    .allInnerTexts()
  if (
    !listedProjects.some((text) => text.includes(homeProject) && text.includes(roleLabel('contributor'))) ||
    !listedProjects.some((text) => text.includes(otherProject) && text.includes(roleLabel('viewer')))
  )
    throw new Error(`the bots page lists ${JSON.stringify(listedProjects)}`)
  await capture(run, FEATURE, '16-bots-page-roles', page)
  step('the Settings bots page lists both projects with their roles', {
    listedProjects,
  })

  const confirm = page.getByRole('alertdialog')
  await actUntil(
    page,
    () =>
      row
        .getByRole('button', {
          name: t('team.bots.removeProjectLabel', {
            name: botName,
            project: otherProject,
          }),
        })
        .click(),
    confirm,
  )
  await capture(run, FEATURE, '17-remove-confirm', page, confirm)
  await confirm
    .getByRole('button', { name: t('team.bots.removeProjectConfirm.action') })
    .click()
  await confirm.waitFor({ state: 'detached' })
  await page
    .getByRole('status')
    .filter({
      hasText: t('team.bots.removeProject.success', {
        name: botName,
        project: otherProject,
      }),
    })
    .waitFor()
  await capture(run, FEATURE, '18-removed', page)
  step('an admin removes the bot from that project')

  const finalList = botProjects('19-bot-projects-final')
  if (finalList.join() !== homeId)
    throw new Error(`after the removal the bot sees ${finalList.join()}`)
  const finalPost = share('20-post-other-removed', laterFile, otherId)

  if (finalPost.exitCode === 0)
    throw new Error('a removed bot posted into the project')
  const finalRead = asBot('21-read-after-removal', [
    'artifacts',
    'get',
    otherArtifactId,
    '--json',
  ])
  if (finalRead.exitCode === 0)
    throw new Error('a removed bot still reads the project file')
  step('with the role gone the bot can neither post nor read there', {
    projects: finalList,
    refusedPost: finalPost.json?.error?.code,
    refusedRead: finalRead.json?.error?.code,
  })

  console.log(`PASS ${FEATURE}`)
} finally {
  writeFileSync(
    join(evidenceDir(run, FEATURE), 'steps.json'),
    `${JSON.stringify(steps, null, 2)}\n`,
  )
  await context.close()
  await browser.close()
}
