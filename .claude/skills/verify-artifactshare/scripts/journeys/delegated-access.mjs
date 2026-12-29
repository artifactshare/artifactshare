#!/usr/bin/env node
// Journey: every kind of credential a program can hold for someone reaches
// exactly the files apps/web/app/lib/delegated-access.json says. A Team member
// approves each one on its real screen: an API token, a CLI sign-in, an agent
// key for one project, a publisher app, an MCP connection, another that may
// only read, and the owner adds a bot. Each credential then tries every operation on every target, and any
// difference from the table fails the journey, in either direction. A refused
// write must also leave the file as it was. The member then switches and
// disconnects the MCP connections in Settings, which ends them at once.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/delegated-access.mjs [--run <id>]
//
// Evidence: .verify-artifactshare/runs/<id>/evidence/delegated-access/
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  actUntil,
  capture,
  chooseProjectCandidate,
  createApiToken,
  evidenceDir,
  openRun,
  signIn,
  uiText,
} from '../harness.mjs'

const FEATURE = 'delegated-access'
const runIndex = process.argv.indexOf('--run')
const run = openRun(runIndex > 0 ? process.argv[runIndex + 1] : undefined)
if (new URL(run.appOrigin).hostname !== 'localhost')
  throw new Error('this journey only drives a local stack')
// The run serves its own development certificate.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
process.removeAllListeners('warning')

const table = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../apps/web/app/lib/delegated-access.json',
      import.meta.url,
    ),
    'utf8',
  ),
)
const stamp = Date.now().toString(36)
const OUTSIDER = 'outsider@example.com'
const REDIRECT = 'http://127.0.0.1:9/callback'
const CLIENT_ID = 'artifactshare-cli'
const t = (key, vars) => uiText('en', key, vars)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const steps = []
const step = (name, detail) => {
  steps.push({ name, ...detail })
  console.log(`ok ${name}`)
}

// Waits out the per-minute limits, which this many calls reach.
async function untilAdmitted(send) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const answer = await send()
    if (!answer.limited) return answer
    await sleep(3000)
  }
  throw new Error('still rate limited after two minutes')
}

async function call(token, method, path, { json, form } = {}) {
  return await untilAdmitted(async () => {
    const response = await fetch(run.appOrigin + path, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(json ? { 'content-type': 'application/json' } : {}),
      },
      body: form ?? (json ? JSON.stringify(json) : undefined),
    })
    const text = await response.text()
    let body
    try {
      body = JSON.parse(text)
    } catch {
      body = {}
    }
    return {
      ok: response.ok,
      status: response.status,
      code: body.error?.code,
      body,
      limited: response.status === 429,
    }
  })
}
const must = async (what, answer) => {
  const { ok, status, body } = await answer
  if (!ok) throw new Error(`${what}: ${status} ${JSON.stringify(body)}`)
  return body
}

const markdown = (text, fields = {}) => {
  const form = new FormData()
  form.append('file', new File([text], 'file.md', { type: 'text/markdown' }))
  for (const [name, value] of Object.entries(fields)) form.append(name, value)
  return form
}
const upload = (token, fields) =>
  call(token, 'POST', '/api/shareables/uploads', {
    form: markdown('# Delegated access\n\nFirst version', fields),
  })

// --- One credential per entrance, each through the screen a person sees -----

async function approveDevice(page, preset, fields = {}) {
  const name = `${preset} ${stamp}`
  const code = await must(
    `${preset} device code`,
    call(null, 'POST', '/api/auth/device/code', {
      json: { client_id: CLIENT_ID, preset, device_name: name, ...fields },
    }),
  )
  await page.goto(`${run.appOrigin}/device?user_code=${code.user_code}`)
  const allow = page.getByRole('button', {
    name: t('device.approve'),
    exact: true,
  })
  const question = page.getByRole('button', { name: t('device.ask.yes') })
  await question.waitFor()
  await capture(run, FEATURE, `question-${preset}`, page)
  await actUntil(page, () => question.click(), allow)
  const isNew = page.getByRole('radio', { name: t('device.publisher.new') })
  if (await isNew.count()) await isNew.click()
  await capture(run, FEATURE, `consent-${preset}`, page)
  await allow.click()
  await page.getByText(t('device.result.approved')).first().waitFor()
  let token
  for (let attempt = 0; !token && attempt < 6; attempt += 1) {
    const answer = await call(null, 'POST', '/api/auth/device/token', {
      json: {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: code.device_code,
        client_id: CLIENT_ID,
      },
    })
    token = answer.body.access_token
    if (!token) await sleep(5500)
  }
  const lasting = await must(
    `${preset} lasting credential`,
    call(token, 'POST', '/api/cli/auth/refresh-credentials', {
      json: { device_name: name, device_id: randomUUID() },
    }),
  )
  return await refresh(lasting.refresh_token)
}

const refresh = async (refresh_token) =>
  (
    await must(
      'refresh',
      call(null, 'POST', '/api/cli/auth/refresh', {
        json: { refresh_token, rotation_request_id: randomUUID() },
      }),
    )
  ).access_token

async function connectMcp(page, access) {
  const name = `Delegated ${access} ${stamp}`
  const well = (path) =>
    fetch(`${run.appOrigin}/.well-known/${path}`).then((r) => r.json())
  const { resource, scopes_supported } = await well(
    'oauth-protected-resource/mcp',
  )
  const client = await must(
    'client registration',
    call(null, 'POST', '/api/auth/oauth2/register', {
      json: {
        client_name: name,
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
    }),
  )
  const verifier = randomBytes(32).toString('base64url')
  const query = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    scope: scopes_supported.join(' '),
    state: stamp,
    resource,
  })
  const returned = page.waitForRequest((request) =>
    request.url().startsWith(REDIRECT),
  )
  await page.goto(`${run.appOrigin}/api/auth/oauth2/authorize?${query}`)
  const allow = page.getByRole('button', {
    name: t('oa.consent.allow'),
    exact: true,
  })
  await allow.waitFor()
  if (access === 'read')
    await actUntil(
      page,
      () => page.getByRole('radio', { name: t('oa.consent.access.read') }).click(),
      page.locator('#consent-access-read[aria-checked="true"]'),
    )
  await capture(run, FEATURE, `consent-mcp-${access}`, page)
  await allow.click()
  const code = new URL((await returned).url()).searchParams.get('code')
  const exchange = async (fields) => {
    const response = await fetch(`${run.appOrigin}/api/auth/oauth2/token`, {
      method: 'POST',
      body: new URLSearchParams({
        client_id: client.client_id,
        resource,
        ...fields,
      }),
    })
    return { status: response.status, ...(await response.json()) }
  }
  const issued = await exchange({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
  })
  if (!issued.access_token) throw new Error(`MCP token: ${issued.status}`)
  return {
    name,
    resource,
    token: issued.access_token,
    renew: () =>
      exchange({
        grant_type: 'refresh_token',
        refresh_token: issued.refresh_token,
      }),
  }
}

async function addBot(page, projectName) {
  const dialog = page.getByRole('dialog', { name: t('team.bots.add.title') })
  await page.goto(`${run.appOrigin}/settings/bots`)
  await actUntil(
    page,
    () => page.getByRole('button', { name: t('team.bots.add') }).click(),
    dialog,
  )
  await dialog
    .getByRole('textbox', { name: t('team.bots.add.nameLabel') })
    .fill(`access-${stamp}`)
  await chooseProjectCandidate(
    page,
    dialog,
    projectName,
    t('team.bots.add.projectLabel'),
  )
  await dialog.getByRole('button', { name: t('team.bots.add.submit') }).click()
  const shown = page
    .getByRole('dialog', { name: t('team.bots.token.title') })
    .locator('[data-testid="bot-token"]')
  await shown.waitFor()
  return await refresh((await shown.innerText()).trim())
}

// --- The operations ---------------------------------------------------------

const overRest = (token) => {
  const artifact = (file, rest = '') => `/api/cli/artifacts/${file.id}${rest}`
  const edit = (json) => (file) =>
    call(token, 'POST', `/api/cli/shareables/${file.id}/edit`, {
      json: typeof json === 'function' ? json(file) : json,
    })
  const comments = (json) => (file) =>
    call(token, 'POST', artifact(file, '/comments'), { json: json(file) })
  return {
    list: async (file) => {
      let cursor
      do {
        const page = await call(
          token,
          'GET',
          `/api/cli/artifacts${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
        )
        if (!page.ok) return page
        if (JSON.stringify(page.body).includes(file.id)) return page
        cursor = page.body.next_cursor
      } while (cursor)
      return { ok: false, code: 'not-listed' }
    },
    read: (file) => call(token, 'GET', artifact(file)),
    download: (file) => call(token, 'GET', artifact(file, '/download')),
    'read-comments': (file) => call(token, 'GET', artifact(file, '/comments')),
    comment: comments(() => ({ body: 'A comment' })),
    'resolve-comment': comments((file) => ({
      action: 'resolve',
      thread_id: file.thread,
    })),
    'delete-comment': comments((file) => ({
      action: 'delete',
      thread_id: file.thread,
    })),
    update: (file) =>
      call(
        token,
        'POST',
        `/api/shareables/${file.id}/versions?expected_version=${file.version}`,
        { form: markdown('# Delegated access\n\nSecond version') },
      ),
    append: (file) =>
      call(token, 'POST', artifact(file, '/append'), {
        json: { content: '\nMore' },
      }),
    rename: edit({ title: 'Renamed' }),
    invite: edit({ add_emails: [OUTSIDER] }),
    'publish-link': edit({ visibility: 'link' }),
    move: edit(() => ({ destination: { project_id: projects.other } })),
    delete: (file) => call(token, 'DELETE', artifact(file)),
  }
}

const overMcp = ({ token, resource }) => {
  const tool = (name, args) => (file) =>
    untilAdmitted(async () => {
      const response = await fetch(resource, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: { ...args(file) } },
        }),
      })
      if (response.status === 401) return { ok: false, status: 401 }
      const { result, error } = await response.json()
      const failure = error || result?.isError
      let code
      try {
        code = JSON.parse(result.content[0].text).error?.code
      } catch {}
      return {
        ok: response.ok && !failure,
        status: response.status,
        code,
        body: result?.structuredContent,
        limited: response.status === 429 || code === 'rate-limited',
      }
    })
  const id = (more) => (file) => ({ id: file.id, ...more })
  const list = tool('list_artifacts', () => ({}))
  return {
    list: async (file) => {
      const page = await list(file)
      return JSON.stringify(page.body ?? {}).includes(file.id)
        ? page
        : { ...page, ok: false }
    },
    read: tool('get_artifact', id()),
    'read-comments': tool('list_comments', id()),
    comment: tool('post_comment', id({ body: 'A comment' })),
    'resolve-comment': tool('resolve_comment', (file) => ({
      thread_id: file.thread,
    })),
    'delete-comment': tool('delete_comment', (file) => ({
      thread_id: file.thread,
    })),
    update: tool(
      'update_artifact',
      id({ content: '# Delegated access\n\nSecond version' }),
    ),
    append: tool('append_artifact', id({ content: '\nMore' })),
    rename: tool('edit_artifact', id({ title: 'Renamed' })),
    invite: tool('edit_artifact', id({ add_emails: [OUTSIDER] })),
    'publish-link': tool('edit_artifact', id({ visibility: 'link' })),
    move: tool('edit_artifact', (file) => ({
      id: file.id,
      project_id: projects.other,
    })),
    delete: tool('delete_artifact', id()),
  }
}

const createFields = {
  'home-private': () => ({ visibility: 'private' }),
  'home-link': () => ({ visibility: 'link' }),
  'home-invite': () => ({ visibility: 'private', grant_email: OUTSIDER }),
  'chosen-project': () => inProject('chosen'),
  'chosen-project-link': () => ({ ...inProject('chosen'), visibility: 'link' }),
  'other-project': () => inProject('other'),
  'hidden-project': () => inProject('hidden'),
}
const accountCalls = {
  'list-projects': (token) => call(token, 'GET', '/api/cli/projects'),
  'create-project': (token, name) =>
    call(token, 'POST', '/api/cli/projects', {
      json: { name: `By ${name} ${stamp}` },
    }),
  'manage-own-project': (token, name) =>
    call(token, 'POST', `/api/cli/projects/${projects.other}`, {
      json: { description: `By ${name}` },
    }),
  'manage-others-project': (token, name) =>
    call(token, 'POST', `/api/cli/projects/${projects.shared}`, {
      json: { description: `By ${name}` },
    }),
}

// The Team workspace leaves link sharing off, a rule of the workspace and not
// of the credential. Reaching that rule means the credential was admitted.
const admitted = (answer) => answer.ok || answer.code === 'link-sharing-disabled'

const differences = []
let checked = 0
const expectAdmitted = (what, expected, answer) => {
  checked += 1
  if (admitted(answer) !== expected)
    differences.push(
      `${what}: the table says ${expected ? 'allowed' : 'refused'}, the app answered ${answer.status} ${answer.code ?? ''}`,
    )
}

const projects = {}
const inProject = (name) => ({
  visibility: 'project',
  container_id: projects[name],
})
const contentOf = async (token, file) => {
  const { status, body } = await call(token, 'GET', `/api/cli/artifacts/${file}`)
  return JSON.stringify([
    status,
    body.version_id,
    body.title,
    body.visibility,
    body.container_id,
  ])
}
const WRITES = ['update', 'append', 'rename', 'invite', 'publish-link', 'move', 'delete']

const [owner, member] = await Promise.all([
  signIn(run, { persona: 'Team owner' }),
  signIn(run, { persona: 'Team member' }),
])
owner.page.setDefaultTimeout(20_000)
member.page.setDefaultTimeout(20_000)
try {
  const ownerToken = await createApiToken(owner.page, run, `owner ${stamp}`)
  const memberToken = await createApiToken(member.page, run, `member ${stamp}`)
  const { user } = await must(
    'whoami',
    call(memberToken, 'GET', '/api/cli/whoami'),
  )
  const memberEmail = user.email
  const chosenName = `Access chosen ${stamp}`
  const create = async (token, name, base_visibility) =>
    (
      await must(
        name,
        call(token, 'POST', '/api/cli/projects', {
          json: { name, base_visibility },
        }),
      )
    ).project.id
  projects.chosen = await create(memberToken, chosenName, 'workspace')
  projects.other = await create(memberToken, `Access other ${stamp}`, 'private')
  projects.workspace = await create(ownerToken, `Access all ${stamp}`, 'workspace')
  projects.shared = await create(ownerToken, `Access shared ${stamp}`, 'private')
  projects.hidden = await create(ownerToken, `Access hidden ${stamp}`, 'private')
  await must(
    'share a project',
    call(ownerToken, 'POST', `/api/cli/projects/${projects.shared}`, {
      json: { add_emails: [memberEmail] },
    }),
  )
  step('the member and the owner have projects of every audience')

  const asked = await must(
    'device code for an account',
    call(null, 'POST', '/api/auth/device/code', {
      json: { client_id: CLIENT_ID, preset: 'publisher', device_name: stamp },
    }),
  )
  const approvalFor = `${run.appOrigin}/device?user_code=${asked.user_code}&account=`
  const questionButton = member.page.getByRole('button', {
    name: t('device.ask.yes'),
    exact: true,
  })
  await member.page.goto(`${approvalFor}another-account`)
  await member.page.getByText(t('device.otherAccount.title')).waitFor()
  await capture(run, FEATURE, 'consent-other-account', member.page)
  if ((await questionButton.count()) > 0)
    throw new Error('another account can approve the sign-in')
  await member.page.goto(approvalFor + user.id)
  await questionButton.waitFor()
  await actUntil(
    member.page,
    () => questionButton.click(),
    member.page.getByRole('button', { name: t('device.approve'), exact: true }),
  )
  await member.page.getByText(memberEmail, { exact: true }).waitFor()
  step('a sign-in for one account is not offered to another')

  const tokens = { token: memberToken }
  tokens.cli = await approveDevice(member.page, 'unrestricted')
  tokens.agent = await approveDevice(member.page, 'agent', {
    project_selector: projects.chosen,
  })
  tokens.publisher = await approveDevice(member.page, 'publisher')
  const mcp = await connectMcp(member.page, 'write')
  const mcpRead = await connectMcp(member.page, 'read')
  tokens.bot = await addBot(owner.page, chosenName)
  step('each entrance has a credential from its own approval screen')

  const recorded = await must(
    'the app file',
    upload(tokens.publisher, { visibility: 'private' }),
  )
  const shareTo = (project_id) =>
    call(
      tokens.publisher,
      'PUT',
      `/api/cli/shareables/${recorded.id}/destination`,
      { json: { project_id } },
    )
  const expectShare = async (what, project, code) => {
    const answer = await shareTo(project)
    if (code ? answer.code !== code : !answer.ok)
      throw new Error(`${what}: ${answer.status} ${answer.code ?? ''}`)
  }
  const ownerReads = async () =>
    (await call(ownerToken, 'GET', `/api/cli/artifacts/${recorded.id}`)).ok
  await expectShare(
    'an app shares before a project is allowed',
    projects.chosen,
    'invalid-destination',
  )
  const { choose_url, destinations } = await must(
    'the projects an app can share with',
    call(tokens.publisher, 'GET', '/api/cli/destinations'),
  )
  if (destinations.length > 0) throw new Error('an app starts with a project')
  const otherAccount = new URL(choose_url)
  otherAccount.searchParams.set('account', 'another-account')
  await member.page.goto(otherAccount.href)
  await member.page.getByText(t('device.otherAccount.title')).waitFor()
  await member.page.goto(choose_url)
  await chooseProjectCandidate(
    member.page,
    member.page.getByRole('main'),
    chosenName,
    t('destinations.add'),
  )
  await member.page
    .getByRole('button', { name: t('destinations.allow'), exact: true })
    .click()
  await member.page
    .getByText(t('destinations.done.allow', { project: chosenName }))
    .waitFor()
  await capture(run, FEATURE, 'destinations-allowed', member.page)
  await expectShare(
    'an app shares with another project',
    projects.other,
    'invalid-destination',
  )
  await expectShare('an app shares with the allowed project', projects.chosen)
  if (!(await ownerReads())) throw new Error('the project cannot see the file')
  await expectShare('an app takes its file back', null)
  if (await ownerReads()) throw new Error('the project still sees the file')
  await member.page
    .getByRole('button', {
      name: t('destinations.removeLabel', { project: chosenName }),
    })
    .click()
  await member.page
    .getByText(t('destinations.done.remove', { project: chosenName }))
    .waitFor()
  await expectShare(
    'an app shares after the project is removed',
    projects.chosen,
    'invalid-destination',
  )
  step('an app shares only with a project the person allowed on the site')

  const entrances = {
    token: { row: 'full', operations: overRest(tokens.token) },
    cli: { row: 'full', operations: overRest(tokens.cli) },
    mcp: { row: 'full', operations: overMcp(mcp) },
    'mcp-read': { row: 'mcp-read', operations: overMcp(mcpRead) },
    agent: { row: 'agent', operations: overRest(tokens.agent) },
    bot: { row: 'bot', operations: overRest(tokens.bot) },
    publisher: { row: 'publisher', operations: overRest(tokens.publisher) },
  }
  const targets = {
    'own-private': [memberToken, () => ({ visibility: 'private' })],
    'own-chosen': [memberToken, () => inProject('chosen')],
    'own-other-project': [memberToken, () => inProject('other')],
    'others-chosen': [ownerToken, () => inProject('chosen')],
    'others-workspace-project': [ownerToken, () => inProject('workspace')],
    'others-shared-project': [ownerToken, () => inProject('shared')],
    'others-granted': [
      ownerToken,
      () => ({ visibility: 'private', grant_email: memberEmail }),
    ],
    'others-hidden': [ownerToken, () => inProject('hidden')],
    'others-private': [ownerToken, () => ({ visibility: 'private' })],
  }

  await Promise.all(
    Object.entries(entrances).map(async ([name, { row, operations }]) => {
      const token = tokens[name]
      if (token) {
        for (const [place, fields] of Object.entries(createFields))
          expectAdmitted(
            `${name} creates in ${place}`,
            table.create[place].includes(row),
            await upload(token, fields()),
          )
        for (const [operation, attempt] of Object.entries(accountCalls))
          expectAdmitted(
            `${name} ${operation}`,
            table.account[operation].includes(row),
            await attempt(token, name),
          )
      }
      const own = {
        agent: () => inProject('chosen'),
        bot: () => inProject('chosen'),
        publisher: () => ({ visibility: 'private' }),
      }[name]
      const all = own ? { ...targets, 'made-by-key': [token, own] } : targets
      for (const [target, [maker, fields]] of Object.entries(all)) {
        const made = await must(`${target} file`, upload(maker, fields()))
        const file = { id: made.id, version: made.versionId, thread: 'none' }
        const thread = await call(
          maker,
          'POST',
          `/api/cli/artifacts/${file.id}/comments`,
          { json: { body: 'From the owner' } },
        )
        if (thread.ok) file.thread = thread.body.thread_id
        const before = await contentOf(maker, file.id)
        let wrote = false
        for (const [operation, attempt] of Object.entries(operations)) {
          const answer = await attempt(file)
          expectAdmitted(
            `${name} ${operation} ${target}`,
            table.files[operation][row].includes(target),
            answer,
          )
          if (answer.ok && WRITES.includes(operation)) wrote = true
        }
        if (!wrote && (await contentOf(maker, file.id)) !== before)
          differences.push(`${name} was refused, but ${target} changed`)
      }
    }),
  )
  if (differences.length > 0)
    throw new Error(
      `${differences.length} of ${checked} calls differ from delegated-access.json:\n${differences.join('\n')}`,
    )
  step('every call matches the delegated access table', { checked })

  const made = await must('settings file', upload(memberToken, { visibility: 'private' }))
  const can = async (connection) => {
    const { read, rename } = overMcp(connection)
    const [reads, writes] = [await read(made), await rename(made)]
    return { reads: reads.ok, writes: writes.ok, status: reads.status }
  }
  const expectCan = async (what, connection, expected) => {
    const actual = await can(connection)
    if (JSON.stringify(actual) !== JSON.stringify(expected))
      throw new Error(`${what}: ${JSON.stringify(actual)}`)
    step(what, actual)
  }
  const { page } = member
  await page.goto(`${run.appOrigin}/settings/tokens`)
  const switchAccess = async (connection, access) => {
    const select = page.getByRole('combobox', {
      name: t('settings.mcp.access', { name: connection.name }),
    })
    const option = page.getByRole('option', {
      name: t(`settings.mcp.access.${access}`),
    })
    await actUntil(page, () => select.click(), option)
    const saved = page.waitForResponse(
      (response) => response.request().method() === 'POST',
    )
    await option.click()
    await saved
  }
  await switchAccess(mcp, 'read')
  await capture(run, FEATURE, 'settings-mcp', page)
  await expectCan('a connection switched to read only stops writing', mcp, {
    reads: true,
    writes: false,
    status: 200,
  })
  await switchAccess(mcpRead, 'write')
  await expectCan('a connection switched to read and write writes', mcpRead, {
    reads: true,
    writes: true,
    status: 200,
  })
  await page
    .getByRole('button', {
      name: `${t('settings.mcp.disconnect')} ${mcp.name}`,
    })
    .click()
  const dialog = page.getByRole('alertdialog')
  await capture(run, FEATURE, 'settings-mcp-disconnect', page)
  await dialog
    .getByRole('button', { name: t('settings.mcp.disconnect'), exact: true })
    .click()
  await dialog.waitFor({ state: 'hidden' })
  await expectCan('a disconnected app is refused at once', mcp, {
    reads: false,
    writes: false,
    status: 401,
  })
  const renewed = await mcp.renew()
  if (renewed.access_token)
    throw new Error('a disconnected app renewed its access')
  step('a disconnected app cannot renew its access', { status: renewed.status })
  await expectCan('the other connection keeps working', mcpRead, {
    reads: true,
    writes: true,
    status: 200,
  })
} finally {
  writeFileSync(
    join(evidenceDir(run, FEATURE), 'steps.json'),
    `${JSON.stringify({ steps, checked, differences }, null, 2)}\n`,
  )
  await Promise.all([owner.browser.close(), member.browser.close()])
}
