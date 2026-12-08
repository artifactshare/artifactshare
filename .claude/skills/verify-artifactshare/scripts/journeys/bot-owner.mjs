#!/usr/bin/env node
// Journey: every bot has one responsible person, and creating one from a
// project page is a shortcut rather than a separate kind of bot. A Team owner
// makes a project and gives a Team member Can manage in it. The member creates
// a bot from the project's members dialog; Settings lists it as an ordinary
// workspace bot owned by that member, beside a bot the admin created the usual
// way, and the members list holds both beside the people. The admin hands the
// bot over to themselves, which takes the token and stop actions away from the
// member and leaves them the reason and the owner's name instead, and hands it
// back, after which the member gives the bot a new token that really works and
// then hands the bot on from the members dialog, never being an admin.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/bot-owner.mjs [--run <id>]
//
// Evidence: .verify-artifactshare/runs/<id>/evidence/bot-owner/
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

const FEATURE = 'bot-owner'
const runIndex = process.argv.indexOf('--run')
const run = openRun(runIndex > 0 ? process.argv[runIndex + 1] : undefined)
const stamp = Date.now()
const project = `Verify owner ${stamp}`
const memberBot = `owner-mgr-${stamp}`.slice(0, 30)
const adminBot = `owner-adm-${stamp}`.slice(0, 30)
const profile = `owner-${stamp}`
const ADMIN_NAME = 'Team owner'
const MEMBER_NAME = 'Team member'
const MEMBER_EMAIL = ['dev-team-member', 'artifactshare.local'].join('@')
const ADMIN_EMAIL = ['dev-team-owner', 'artifactshare.local'].join('@')
// A suggestion and a recipient radio put the name and the address in separate
// spans, so match the address as text rather than as the accessible name.
const MEMBER_LOCAL = MEMBER_EMAIL.split('@')[0]
const steps = []
const step = (name, detail) => {
  steps.push({ name, ...detail })
  console.log(`ok ${name}`)
}

const workDir = join(run.runDir, 'bot-owner-work')
mkdirSync(workDir, { recursive: true })
const postFile = join(workDir, 'owner-post.html')
writeFileSync(
  postFile,
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Verify owner file ${stamp}</title></head><body><main><h1>Verify owner file ${stamp}</h1></main></body></html>`,
)

const t = (key, vars) => uiText('en', key, vars)
const roleLabel = (role) => t(`projectShareDefaults.role.${role}`)

// One list holds the project's people and its bots, and it is the only place
// a project manager reaches either.
const MEMBERS_BUTTON =
  /^(?:Add project members|\d+ members?(?: · \d+ bots?)?)$/u

const openMembersDialog = async (page, projectId) => {
  await page.goto(`${run.appOrigin}/projects/${projectId}`)
  const dialog = page.getByRole('dialog', {
    name: t('projectShareDefaults.title'),
  })
  await actUntil(
    page,
    () => page.getByRole('button', { name: MEMBERS_BUTTON }).first().click(),
    dialog,
  )
  return dialog
}

const botRowIn = (dialog, name) =>
  dialog.getByRole('listitem').filter({ hasText: name })

// Row actions live behind the row's "…" menu, as they do on the members page.
const openRowMenu = async (page, row, name) => {
  const menu = page.getByRole('menu')
  await actUntil(
    page,
    () => row.getByRole('button', { name: t('team.bots.menu', { name }) }).click(),
    menu,
  )
  return menu
}

const menuItemsFor = async (page, row, name) => {
  const menu = await openRowMenu(page, row, name)
  const items = (await menu.getByRole('menuitem').allInnerTexts()).map((text) =>
    text.trim(),
  )
  const note = await menu.locator('[data-testid="bot-menu-note"]').count()
  const noteText = note
    ? (await menu.locator('[data-testid="bot-menu-note"]').innerText()).trim()
    : ''
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  return { items, noteText }
}

const chooseRowAction = (page, row, name, item, target) =>
  actUntil(
    page,
    async () => {
      await row
        .getByRole('button', { name: t('team.bots.menu', { name }) })
        .click()
      await page
        .getByRole('menuitem', { name: item, exact: true })
        .click()
    },
    target,
  )

// Reads the token the one time the app shows it, and closes the dialog the way
// a user has to: tick the "I stored it" box first.
const takeToken = async (page) => {
  const tokenDialog = page.getByRole('dialog', {
    name: t('team.bots.token.title'),
  })
  await tokenDialog.waitFor()
  const token = (
    await tokenDialog.locator('[data-testid="bot-token"]').innerText()
  ).trim()
  if (!token.startsWith('asb_')) throw new Error('unexpected bot token text')
  await tokenDialog.getByRole('checkbox').click()
  await tokenDialog
    .getByRole('button', { name: t('team.bots.token.close') })
    .first()
    .click()
  await tokenDialog.waitFor({ state: 'detached' })
  return token
}

const settingsRow = (page, name) =>
  page.locator('[data-testid="bot-row"]').filter({ hasText: name })

const admin = await signIn(run, { persona: 'Team owner', next: '/projects' })
const member = await signIn(run, { persona: 'Team member', next: '/projects' })
admin.page.setDefaultTimeout(20_000)
member.page.setDefaultTimeout(20_000)
try {
  // The admin builds the project and makes the member its manager, so the
  // member holds Can manage in it and nothing at workspace level.
  const page = admin.page
  await page.goto(`${run.appOrigin}/projects`)
  await page.getByRole('heading', { name: 'Projects', level: 1 }).waitFor()
  await actUntil(
    page,
    () => page.getByRole('button', { name: 'Create', exact: true }).click(),
    page.getByRole('dialog', { name: 'Create project' }),
  )
  const create = page.getByRole('dialog', { name: 'Create project' })
  await create.getByRole('textbox', { name: 'Name' }).fill(project)
  await create.getByRole('button', { name: 'Create', exact: true }).click()
  await page.waitForURL(/\/projects\/(?!archived)[^/]+/u)
  const projectId = new URL(page.url()).pathname.split('/')[2]
  await page.getByRole('heading', { name: project, level: 1 }).waitFor()

  const members = page.getByRole('dialog', {
    name: t('projectShareDefaults.title'),
  })
  await actUntil(
    page,
    () =>
      page
        .getByRole('button', { name: MEMBERS_BUTTON }).first().click(),
    members,
  )
  await members
    .getByRole('combobox', {
      name: t('visibilityDialog.grants.inputPlaceholder'),
    })
    .fill(MEMBER_EMAIL)
  await page
    .getByRole('option')
    .filter({ hasText: MEMBER_LOCAL })
    .first()
    .click()
  const memberRow = members.getByRole('listitem').filter({ hasText: 'member' })
  await memberRow.waitFor()
  await memberRow
    .getByRole('combobox', { name: t('projectShareDefaults.role.ariaLabel') })
    .click()
  await page
    .getByRole('option', { name: roleLabel('manager'), exact: true })
    .click()
  await capture(run, FEATURE, '01-member-as-manager', page, members)
  await members.getByRole('button', { name: t('visibilityDialog.save') }).click()
  await members.waitFor({ state: 'detached' })
  step('the admin makes the member a manager of the project', { projectId })

  // The shortcut: a project manager who is not a workspace admin creates a
  // bot from the members list, through the link under the add field.
  let dialog = await openMembersDialog(member.page, projectId)
  const createDialog = member.page.getByRole('dialog', {
    name: t('team.bots.add.title'),
  })
  await actUntil(
    member.page,
    () => dialog.getByRole('button', { name: t('team.bots.add') }).click(),
    createDialog,
  )
  await createDialog
    .getByRole('textbox', { name: t('team.bots.add.nameLabel') })
    .fill(memberBot)
  await createDialog
    .getByRole('radio', { name: roleLabel('contributor') })
    .click()
  await capture(run, FEATURE, '02-manager-creates-bot', member.page, createDialog)
  await createDialog
    .getByRole('button', { name: t('team.bots.add.submit'), exact: true })
    .click()
  const token = await takeToken(member.page)
  step('a project manager who is not an admin creates a bot from the members list')

  // The admin creates one the ordinary way too, to compare the two in the
  // lists that follow.
  await page.goto(`${run.appOrigin}/settings/bots`)
  await page.getByRole('heading', { name: t('team.bots') }).first().waitFor()
  const addDialog = page.getByRole('dialog', { name: t('team.bots.add.title') })
  await actUntil(
    page,
    () => page.getByRole('button', { name: t('team.bots.add') }).click(),
    addDialog,
  )
  await addDialog
    .getByRole('textbox', { name: t('team.bots.add.nameLabel') })
    .fill(adminBot)
  const picker = addDialog.locator('#bot-project')
  await picker.waitFor()
  const candidate = new RegExp(`^${project}`, 'u')
  if ((await picker.getAttribute('role')) === 'combobox') {
    await picker.fill(project)
    await addDialog.getByRole('option', { name: candidate }).click()
  } else {
    await picker.getByRole('button', { name: candidate }).click()
  }
  await addDialog
    .getByRole('button', { name: t('team.bots.add.submit') })
    .click()
  await takeToken(page)
  step('the admin creates a second bot the ordinary way')

  // Settings lists the project-made bot as an ordinary workspace bot, owned by
  // the member who made it.
  await page.goto(`${run.appOrigin}/settings/bots`)
  const mine = settingsRow(page, memberBot)
  await mine.waitFor()
  const owner = mine.getByTestId('bot-owner')
  const ownerText = (await owner.innerText()).trim()
  if (!ownerText.includes('Team member'))
    throw new Error(`the owner cell reads ${JSON.stringify(ownerText)}`)
  if ((await owner.getAttribute('data-owner-state')) !== 'owned')
    throw new Error('the bot is not in the owned state')
  const adminOwner = settingsRow(page, adminBot).getByTestId('bot-owner')
  const adminOwnerText = (await adminOwner.innerText()).trim()
  if (!adminOwnerText.includes('Team owner'))
    throw new Error(`the admin bot's owner reads ${adminOwnerText}`)
  const listedProjects = await mine
    .locator('[data-testid="bot-project"]')
    .allInnerTexts()
  if (
    listedProjects.length !== 1 ||
    !listedProjects[0].includes(project) ||
    !listedProjects[0].includes(roleLabel('contributor'))
  )
    throw new Error(`the bot's projects read ${JSON.stringify(listedProjects)}`)
  await capture(run, FEATURE, '03-settings-owner', page)
  step('Settings lists it as an ordinary bot owned by the manager', {
    ownerText,
    adminOwnerText,
    listedProjects,
  })

  // The project dialog lists both bots, however each was made, because both
  // hold a role here.
  dialog = await openMembersDialog(member.page, projectId)
  const listedBots = await dialog.getByRole('listitem').allInnerTexts()
  if (
    !listedBots.some((text) => text.includes(memberBot)) ||
    !listedBots.some((text) => text.includes(adminBot))
  )
    throw new Error(`the project lists ${JSON.stringify(listedBots)}`)
  const ownedMenu = await menuItemsFor(
    member.page,
    botRowIn(dialog, memberBot),
    memberBot,
  )
  if (
    ownedMenu.items.join('|') !==
    [
      t('team.bots.reissue'),
      t('team.bots.owner.change'),
      t('team.bots.stop'),
    ].join('|')
  )
    throw new Error(`the owner's row offers ${JSON.stringify(ownedMenu.items)}`)
  const otherMenu = await menuItemsFor(
    member.page,
    botRowIn(dialog, adminBot),
    adminBot,
  )
  if (otherMenu.items.length !== 0)
    throw new Error(`the admin's bot offers ${JSON.stringify(otherMenu.items)}`)
  if (!otherMenu.noteText.includes(ADMIN_NAME))
    throw new Error(`the note reads ${JSON.stringify(otherMenu.noteText)}`)
  // Taking a bot out of this project is the same control people get.
  await botRowIn(dialog, memberBot)
    .getByRole('button', {
      name: t('visibilityDialog.grants.removeBotAria', { name: memberBot }),
    })
    .waitFor()
  await capture(run, FEATURE, '04-project-lists-both', member.page, dialog)
  step('one list holds the people and every bot with a role here', {
    listedBots,
    ownedButtons: ownedMenu.items,
    otherButtons: otherMenu.items,
    otherNote: otherMenu.noteText,
  })

  // The admin hands the bot over to themselves.
  await page.goto(`${run.appOrigin}/settings/bots`)
  const transfer = page.getByRole('alertdialog')
  await chooseRowAction(
    page,
    settingsRow(page, memberBot),
    memberBot,
    t('team.bots.owner.change'),
    transfer,
  )
  await transfer
    .getByRole('radio', {
      name: t('team.members.assetTransfer.self', { name: ADMIN_NAME }),
    })
    .click()
  await capture(run, FEATURE, '05-change-owner', page, transfer)
  await transfer
    .getByRole('button', { name: t('team.bots.owner.changeConfirm.action') })
    .click()
  await transfer.waitFor({ state: 'detached' })
  await page
    .getByRole('status')
    .filter({
      hasText: t('team.bots.owner.change.success', { name: memberBot }),
    })
    .waitFor()
  const handedOver = (
    await settingsRow(page, memberBot).getByTestId('bot-owner').innerText()
  ).trim()
  if (!handedOver.includes('Team owner'))
    throw new Error(`after the handover the owner reads ${handedOver}`)
  await capture(run, FEATURE, '06-owner-changed', page)
  step('an admin hands the bot over to another member', { handedOver })

  // The former owner still manages the project, so they may take the bot out
  // of it and do nothing else to it.
  dialog = await openMembersDialog(member.page, projectId)
  const stripped = await menuItemsFor(
    member.page,
    botRowIn(dialog, memberBot),
    memberBot,
  )
  if (stripped.items.length !== 0)
    throw new Error(
      `a manager who no longer owns it offers ${JSON.stringify(stripped.items)}`,
    )
  if (
    stripped.noteText !==
    t('projectShareDefaults.bot.askOwner', { owner: ADMIN_NAME })
  )
    throw new Error(`the note reads ${JSON.stringify(stripped.noteText)}`)
  // The owner is readable on the row itself, without opening the menu.
  const ownerLine = (await botRowIn(dialog, memberBot).innerText()).trim()
  if (!ownerLine.includes(`${t('team.bots.owner')}: ${ADMIN_NAME}`))
    throw new Error(`the bot row reads ${JSON.stringify(ownerLine)}`)
  await capture(run, FEATURE, '07-manager-without-ownership', member.page, dialog)
  step('a manager who is neither owner nor admin is told who to ask', {
    buttons: stripped.items,
    note: stripped.noteText,
  })

  // Handing it back gives the member those actions again.
  await page.goto(`${run.appOrigin}/settings/bots`)
  const back = page.getByRole('alertdialog')
  await chooseRowAction(
    page,
    settingsRow(page, memberBot),
    memberBot,
    t('team.bots.owner.change'),
    back,
  )
  await back
    .getByRole('searchbox', {
      name: t('team.bots.owner.changeConfirm.pick'),
    })
    .fill(MEMBER_EMAIL)
  const memberOption = back.getByRole('radio', {
    name: new RegExp(`^${MEMBER_NAME}`, 'u'),
  })
  await memberOption.waitFor()
  await memberOption.click()
  await back
    .getByRole('button', { name: t('team.bots.owner.changeConfirm.action') })
    .click()
  await back.waitFor({ state: 'detached' })
  step('the admin hands it back to the manager')

  // The new owner, who is not an admin, gives the bot a new token.
  dialog = await openMembersDialog(member.page, projectId)
  const confirm = member.page.getByRole('alertdialog')
  await chooseRowAction(
    member.page,
    botRowIn(dialog, memberBot),
    memberBot,
    t('team.bots.reissue'),
    confirm,
  )
  await capture(run, FEATURE, '08-owner-reissues', member.page, confirm)
  await confirm
    .getByRole('button', { name: t('team.bots.reissueConfirm.action') })
    .click()
  const reissued = await takeToken(member.page)
  if (reissued === token) throw new Error('the reissue returned the old token')
  step('the new owner gives the bot a new token without being an admin')

  // The new token is a working credential, and the old one is dead.
  const imported = runCli(
    run,
    FEATURE,
    '09-import-new-token',
    [
      'profiles',
      'import-token',
      '--profile',
      profile,
      '--allow-plaintext-token-store',
      '--json',
    ],
    { stdin: reissued },
  )
  if (imported.exitCode !== 0)
    throw new Error(`importing the new token failed: ${imported.stderr}`)
  const whoami = runCli(run, FEATURE, '10-bot-whoami', [
    'whoami',
    '--json',
    '--profile',
    profile,
  ])
  const botEmail = whoami.json?.data?.user?.email ?? ''
  if (
    whoami.exitCode !== 0 ||
    !botEmail.endsWith('@bots.artifactshare.invalid')
  )
    throw new Error(`bot whoami failed: ${whoami.stdout}${whoami.stderr}`)
  const posted = runCli(
    run,
    FEATURE,
    '11-post-with-new-token',
    ['share', postFile, '--project-id', projectId, '--json', '--profile', profile],
    { cwd: workDir },
  )
  if (posted.exitCode !== 0)
    throw new Error(`the reissued credential could not post: ${posted.stderr}`)
  const stale = runCli(
    run,
    FEATURE,
    '12-old-token-refused',
    [
      'profiles',
      'import-token',
      '--profile',
      `${profile}-stale`,
      '--allow-plaintext-token-store',
      '--json',
    ],
    { stdin: token },
  )
  if (stale.exitCode === 0)
    throw new Error('the token the reissue replaced still works')
  step('the reissued token works and the one it replaced does not', {
    botEmail,
    destination: posted.json?.data?.destination?.type,
    refused: stale.json?.error?.code,
  })

  // The owner, who is not a workspace admin, hands the bot on from the
  // project's own dialog instead of the admin-only Settings page.
  dialog = await openMembersDialog(member.page, projectId)
  const handover = member.page.getByRole('alertdialog')
  await chooseRowAction(
    member.page,
    botRowIn(dialog, memberBot),
    memberBot,
    t('team.bots.owner.change'),
    handover,
  )
  await handover
    .getByRole('searchbox', { name: t('team.bots.owner.changeConfirm.pick') })
    .fill(ADMIN_EMAIL)
  const adminOption = handover.getByRole('radio', {
    name: new RegExp(`^${ADMIN_NAME}`, 'u'),
  })
  await adminOption.waitFor()
  await adminOption.click()
  await capture(run, FEATURE, '13-owner-hands-over', member.page, handover)
  await handover
    .getByRole('button', { name: t('team.bots.owner.changeConfirm.action') })
    .click()
  await handover.waitFor({ state: 'detached' })
  dialog = await openMembersDialog(member.page, projectId)
  const givenAway = await menuItemsFor(
    member.page,
    botRowIn(dialog, memberBot),
    memberBot,
  )
  if (givenAway.items.length !== 0)
    throw new Error(
      `after handing it on the former owner offers ${JSON.stringify(givenAway.items)}`,
    )
  await capture(run, FEATURE, '14-after-handover', member.page, dialog)
  await page.goto(`${run.appOrigin}/settings/bots`)
  const settingsOwner = (
    await settingsRow(page, memberBot).getByTestId('bot-owner').innerText()
  ).trim()
  if (!settingsOwner.includes(ADMIN_NAME))
    throw new Error(`Settings still reads ${JSON.stringify(settingsOwner)}`)
  step('the owner hands the bot on from the members dialog without being an admin', {
    givenAway: givenAway.items,
    settingsOwner,
  })

  console.log(`PASS ${FEATURE}`)
} finally {
  writeFileSync(
    join(evidenceDir(run, FEATURE), 'steps.json'),
    `${JSON.stringify(steps, null, 2)}\n`,
  )
  for (const session of [member, admin]) {
    await session.context.close()
    await session.browser.close()
  }
}
