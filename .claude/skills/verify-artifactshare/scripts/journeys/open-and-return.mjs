#!/usr/bin/env node
// Journey: every page in the left menu opens an item and returns the same way.
// Each hop runs a view transition, an opened file offers Back, and Back leads
// to the page (with its search) the file was opened from. A file opened by its
// URL offers no Back. Every hop is recorded before the journey fails, so a red
// run lists each page that differs.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/open-and-return.mjs [--run <id>]
//
// Evidence: .verify-artifactshare/runs/<id>/evidence/open-and-return/
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  capture,
  createApiToken,
  evidenceDir,
  openRun,
  runCli,
  signIn,
  uiText,
} from '../harness.mjs'

const FEATURE = 'open-and-return'
const index = process.argv.indexOf('--run')
const run = openRun(index > 0 ? process.argv[index + 1] : undefined)
const mark = `Return ${Date.now()}`
const back = uiText('en', 'vw.back')
const workDir = join(run.runDir, 'return-work')
mkdirSync(join(workDir, 'skill'), { recursive: true })

const { browser, context, page: setup } = await signIn(run, {
  persona: 'Team owner',
})
const token = await createApiToken(setup, run, mark)
await setup.close()

function cli(name, args) {
  const result = runCli(run, FEATURE, name, [...args, '--json'], {
    token,
    cwd: workDir,
  })
  if (result.exitCode !== 0)
    throw new Error(`${name} failed: ${result.stderr || result.stdout}`)
  return result.json.data
}

const whoami = cli('00-whoami', ['whoami'])
if (!String(whoami.email ?? whoami.user?.email).endsWith('@artifactshare.local'))
  throw new Error('whoami is not a local persona')
const project = cli('01-project', ['projects', 'create', `${mark} project`])
const projectId = project.project?.id ?? project.id
const skillName = `return-${Date.now()}`
writeFileSync(
  join(workDir, 'skill/SKILL.md'),
  `---\nname: ${skillName}\ndescription: Checks the way back.\n---\n\n# ${mark}\n`,
)
const skillId = cli('02-skill', ['skill', 'publish', 'skill']).artifact.id
cli('03-skill-get', ['skill', 'get', skillId])
writeFileSync(join(workDir, 'made.md'), `# ${mark} made\n`)
const madeId = cli('04-made', [
  'share',
  'made.md',
  '--project-id',
  projectId,
]).artifact.id
writeFileSync(join(workDir, 'minutes.md'), `# ${mark} minutes\n`)
const minutesId = cli('05-minutes', ['share', 'minutes.md']).artifact.id

// Fixture: the recorder app is not part of the stack, so its row for the
// minutes goes straight into this run's own D1 state.
const d1 = join(run.runDir, 'state/v3/d1/miniflare-D1DatabaseObject')
const file = readdirSync(d1).find(
  (name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite',
)
const db = new DatabaseSync(join(d1, file), { timeout: 10_000 })
db.prepare(
  `INSERT INTO meetings (shareable_id, recorder_user_id, started_at, seconds, r2_key, updated_at)
   SELECT id, owner_user_id, ?, 600, ?, ? FROM shareables WHERE id = ?`,
).run(
  new Date().toISOString(),
  `meetings/${minutesId}.json`,
  new Date().toISOString(),
  minutesId,
)
db.close()

const hops = []

async function openPage(options = {}) {
  const context2 = await browser.newContext({
    storageState: await context.storageState(),
    ignoreHTTPSErrors: true,
    locale: 'en-US',
    viewport: { width: 1280, height: 860 },
    ...options,
  })
  await context2.addInitScript(() => {
    window.__transitions = 0
    const start = document.startViewTransition?.bind(document)
    if (!start) return
    document.startViewTransition = (...args) => {
      window.__transitions += 1
      const transition = start(...args)
      window.__covers = transition.ready.then(
        () => {
          const covers = []
          let element = document.querySelector('[data-sandbox-state]')
          while ((element = element?.parentElement) && element !== document.body)
            if (getComputedStyle(element).backgroundColor !== 'rgba(0, 0, 0, 0)')
              covers.push(element.tagName)
          return covers
        },
        (error) => [String(error)],
      )
      return transition
    }
  })
  return await context2.newPage()
}

async function hop(page, name, link, toPath) {
  const arrived = (url) => `${url.pathname}${url.search}` === toPath
  await link.waitFor({ timeout: 20_000 })
  // Before React owns the link, a click is a full page load with no state.
  await page.waitForFunction(
    (path) =>
      [...document.querySelectorAll('a')].some(
        (a) =>
          a.getAttribute('href') === path &&
          Object.keys(a).some((key) => key.startsWith('__reactProps')),
      ) || !document.querySelector(`a[href="${path}"]`),
    await link.getAttribute('href'),
  )
  const before = await page.evaluate(() => window.__transitions)
  for (let attempt = 1; !arrived(new URL(page.url())); attempt += 1) {
    await link.click({ timeout: 5_000 }).catch(() => {})
    await page
      .waitForURL(arrived, { timeout: 8_000, waitUntil: 'commit' })
      .catch((error) => {
        if (attempt === 3) throw error
      })
  }
  // The URL changes before the new page is painted.
  await page
    .waitForFunction((count) => window.__transitions > count, before, {
      timeout: 3_000,
    })
    .catch(() => {})
  const transitions = (await page.evaluate(() => window.__transitions)) - before
  hops.push({ hop: name, ok: transitions === 1, transitions })
}

async function fileAndBack(page, name, link, id) {
  const { pathname, search } = new URL(page.url())
  await hop(page, `${name} > file`, link, `/a/${id}`)
  // The page is drawn above the document while it opens, so an opaque
  // background there blanks the document until the end.
  const covers = await page.evaluate(() => window.__covers)
  hops.push({
    hop: `${name} > file keeps the document in sight`,
    ok: covers?.length === 0,
    covers,
  })
  const backLink = page.getByRole('link', { name: back, exact: true })
  const offered = await backLink
    .waitFor({ timeout: 8_000 })
    .then(() => true)
    .catch(() => false)
  hops.push({ hop: `${name} > file offers Back`, ok: offered })
  await capture(run, FEATURE, `${name.replace(/\W+/gu, '-')}-file`, page)
  if (!offered) return
  await hop(page, `file > Back to ${name}`, backLink, `${pathname}${search}`)
  await link.waitFor()
  await hop(page, `${name} > file again`, link, `/a/${id}`)
  const before = await page.evaluate(() => window.__transitions)
  await page.goBack({ waitUntil: 'commit' })
  await link.waitFor()
  const animated = await page
    .waitForFunction((count) => window.__transitions > count, before, {
      timeout: 3_000,
    })
    .then(() => true)
    .catch(() => false)
  hops.push({ hop: `file > browser back to ${name}`, ok: animated })
}

const to = (page, path) =>
  page.getByRole('main').locator(`a[href="${path}"]:visible`).first()
const skill = `/skills/${skillId}`
const skillFile = `${skill}/files/SKILL.md`
const projectPath = `/projects/${projectId}`

const listing = (path, id) => async (page, label) =>
  await fileAndBack(page, `${label} ${path}`, to(page, `/a/${id}`), id)
const chain = (...paths) => async (page, label) => {
  for (const path of paths)
    await hop(page, `${label} ${new URL(page.url()).pathname} > ${path}`, to(page, path), path)
}

const menu = (...paths) => async (page, label) => {
  // The phone keeps the menu in a sheet, so only the desktop walks it.
  if (label === 'phone') return
  for (const path of paths) {
    const from = new URL(page.url()).pathname
    const link = page.locator(`nav a[href="${path}"]:visible`).first()
    await hop(page, `${label} menu ${from} > ${path}`, link, path)
  }
}

const walks = [
  ['/', menu('/recent', '/files', '/meetings', '/skills', '/projects', '/')],
  ['/meetings', listing('/meetings', minutesId)],
  ['/skills?show=mine', chain(skill, skillFile, skill, '/skills')],
  [skill, listing('/skills/<id>', madeId)],
  ['/projects', chain(projectPath, '/projects')],
  [projectPath, listing('/projects/<id>', madeId)],
  [`${projectPath}/files`, listing('/projects/<id>/files', madeId)],
  [`${projectPath}/activity`, listing('/projects/<id>/activity', madeId)],
  ['/', listing('/', minutesId)],
  ['/recent', listing('/recent', minutesId)],
  ['/files', listing('/files', minutesId)],
  [`/search?q=${mark.replace(' ', '+')}`, listing('/search', minutesId)],
  [
    `/a/${minutesId}`,
    async (page, label) => {
      await page.waitForLoadState('networkidle')
      const links = page.getByRole('link', { name: back, exact: true })
      hops.push({
        hop: `${label} file opened by URL offers no Back`,
        ok: (await links.count()) === 0,
      })
    },
  ],
]
const screens = [
  ['desktop', {}],
  [
    'phone',
    { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  ],
]
const queue = screens.flatMap(([label, options]) =>
  walks.map(([path, walk]) => ({ label, options, path, walk })),
)

async function drain() {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { label, options, path, walk } = next
    const page = await openPage(options)
    try {
      await page.goto(`${run.appOrigin}${path}`)
      await walk(page, label)
    } catch (error) {
      hops.push({
        hop: `${label} walk from ${path}`,
        ok: false,
        error: error.message.split('\n')[0],
      })
    }
    await page.context().close()
  }
}

await Promise.all([drain(), drain(), drain(), drain()])
writeFileSync(
  join(evidenceDir(run, FEATURE), 'steps.json'),
  `${JSON.stringify(hops, null, 2)}\n`,
)
for (const { hop: name, ok, transitions, error } of hops.sort((a, b) =>
  a.hop.localeCompare(b.hop),
))
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${name}${transitions === undefined ? '' : ` (transitions: ${transitions})`}${error ? `: ${error}` : ''}`,
  )
await browser.close()
const failed = hops.filter((entry) => !entry.ok)
if (failed.length > 0) throw new Error(`${failed.length} of ${hops.length} hops differ`)
console.log('PASS')
