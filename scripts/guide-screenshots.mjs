import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import {
  actUntil,
  createApiToken,
  openRun,
  runCli,
  signIn,
  uiText,
} from '../.claude/skills/verify-artifactshare/scripts/harness.mjs'
import { newAppBrowserContext } from './lib/browser-analytics.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const PUBLIC = join(ROOT, 'apps/web/public')
const CACHE = join(ROOT, '.verify-artifactshare/fonts')
const NOTO = {
  url: 'https://github.com/notofonts/noto-cjk/releases/download/Sans2.004/16_NotoSansJP.zip',
  sha256: '2bbdd2c20f30670b39ca735c96d75f1fdabdb348103e43b820cf17701fd22b18',
}
const OTHER_JAPANESE_FONTS = ['*/wqy-*', '*/ipa*', '*/unifont*']
const FONTS =
  /^(?:Geist|NotoSansJP|Inter|IBMPlexSans|IBMPlexMono|LiberationMono|DejaVuSansMono|NotoColorEmoji)/u

const USAGE = `Usage: node scripts/guide-screenshots.mjs [options]

Takes the images of the public guides, update entries and official skill cards
again and saves them in apps/web/public. Refuses to save an image that was drawn
with a font outside FONTS. Needs Linux, because it brings its own Japanese font
through fontconfig.

Options:
  --lang <ja|en>     Language of the images (default ja)
  --run <id>         Stack to use. Start a new one for each language, with
                     stack.mjs up --run <id> --flags ''
  --shots <list>     project, file-menu, viewer, comments, history, upload, bots
                     (default: all). skills works alone, on a stack started
                     with --flags skills
  --samples <dir>    Take the skill cards (carbon, dads, fluent) from the samples
                     folder of a checkout of artifactshare/skills, with no stack
  --blog <v1,v2>     Take the sharing and update images of the first blog post
                     from two versions of its sample HTML, on a new stack
  -h, --help         Show this help`

const { values: options } = parseArgs({
  options: {
    help: { type: 'boolean', short: 'h', default: false },
    run: { type: 'string' },
    lang: { type: 'string', default: 'ja' },
    shots: { type: 'string' },
    samples: { type: 'string' },
    blog: { type: 'string' },
  },
})
if (options.help) {
  console.log(USAGE)
  process.exit(0)
}
const lang = options.lang
if (!['ja', 'en'].includes(lang)) throw new Error(`Unknown --lang ${lang}`)
const t = (key, vars) => uiText(lang, key, vars)

const SAMPLE = {
  ja: {
    workspace: '株式会社サンプル',
    owner: '田中 葵',
    member: '佐藤 陽',
    project: '社内のルールとマニュアル',
    otherProjects: ['新機能の仕様', '採用', '週次の定例'],
    files: [
      '定例の議事録 12月22日',
      '予約変更機能の仕様',
      '入社したら最初に読むページ',
    ],
    expense: [
      `# 経費精算のルール\n\n仕事で立て替えたお金は、次の手順で精算します。\n\n## 締め切り\n\n申請の締め切りは、使った月の末日です。\n\n## 手順\n\n1. 領収書を撮影する\n2. 金額と目的を書いて申請する\n3. 上長が承認すると、翌月の給与と一緒に振り込まれる\n`,
      `\n## 上限の目安\n\n| 種類 | 1 回あたりの上限 |\n| --- | --- |\n| 交通費 | 実費 |\n| 会食 | 1 人 5,000 円 |\n| 書籍 | 5,000 円 |\n`,
      `\n## 困ったとき\n\n経理の担当者にコメントで聞いてください。\n`,
    ],
    quote: '申請の締め切りは、使った月の末日です。',
    comment: '月末が休日のときは、いつが締め切りですか？',
    bots: ['ドキュメント生成', 'リリース通知'],
    otherBot: '会議メモ',
    botQuery: '会議',
    draft: {
      title: '第4四半期の振り返り',
      good: [
        'うまくいったこと',
        '返信までの平均時間が1日から4時間になった',
        '新しい料金ページを予定どおり公開した',
      ],
      next: [
        '次にやること',
        'お客さまの事例を2本まとめる',
        'ヘルプの検索を直す',
      ],
    },
  },
  en: {
    workspace: 'Sample Inc.',
    owner: 'Taylor Reed',
    member: 'Sam Lee',
    project: 'Company rules and manuals',
    otherProjects: ['Feature specs', 'Hiring', 'Weekly meeting'],
    files: [
      'Weekly meeting notes, Dec 22',
      'Booking change spec',
      'Read this first when you join',
    ],
    expense: [
      `# Expense rules\n\nFollow these steps when you pay for work out of your own pocket.\n\n## Deadline\n\nThe deadline is the last day of the month you paid in.\n\n## Steps\n\n1. Take a photo of the receipt\n2. Submit the amount and the purpose\n3. After your manager approves, the money arrives with your next salary\n`,
      `\n## Limits\n\n| Type | Limit each time |\n| --- | --- |\n| Travel | Actual cost |\n| Meals | $40 per person |\n| Books | $40 |\n`,
      `\n## If something goes wrong\n\nAsk the accounting team in a comment.\n`,
    ],
    quote: 'The deadline is the last day of the month you paid in.',
    comment: 'What is the deadline when the month ends on a holiday?',
    bots: ['Doc builder', 'Release notes'],
    otherBot: 'Meeting notes',
    botQuery: 'Meeting',
    draft: {
      title: 'Fourth quarter review',
      good: [
        'What went well',
        'Average reply time dropped from one day to four hours',
        'The new pricing page shipped on schedule',
      ],
      next: [
        'What comes next',
        'Write up two customer stories',
        'Fix search in the help center',
      ],
    },
  },
}
const sample = SAMPLE[lang]

async function notoFontConfig() {
  const dir = join(CACHE, 'noto-sans-jp')
  if (!existsSync(dir)) {
    const response = await fetch(NOTO.url)
    if (!response.ok)
      throw new Error(`Font download failed: ${response.status}`)
    const archive = Buffer.from(await response.arrayBuffer())
    const digest = createHash('sha256').update(archive).digest('hex')
    if (digest !== NOTO.sha256)
      throw new Error(`Unexpected font archive ${digest}`)
    const partial = `${dir}-${process.pid}`
    mkdirSync(partial, { recursive: true })
    const zip = join(partial, 'noto.zip')
    writeFileSync(zip, archive)
    const unzip = spawnSync('unzip', ['-qo', zip, '-d', partial])
    if (unzip.status !== 0) throw new Error(`unzip failed: ${unzip.stderr}`)
    rmSync(zip)
    if (existsSync(dir)) rmSync(partial, { recursive: true })
    else renameSync(partial, dir)
  }
  const config = join(CACHE, 'fonts.conf')
  writeFileSync(
    config,
    `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><include>/etc/fonts/fonts.conf</include><dir>${dir}</dir><selectfont><rejectfont>${OTHER_JAPANESE_FONTS.map((glob) => `<glob>${glob}</glob>`).join('')}</rejectfont></selectfont></fontconfig>\n`,
  )
  return config
}

async function usedFonts(page) {
  const session = await page.context().newCDPSession(page)
  await session.send('DOM.enable')
  await session.send('CSS.enable')
  const { root } = await session.send('DOM.getDocument', {
    depth: -1,
    pierce: true,
  })
  const fonts = new Map()
  let frames = 0
  const visit = async (node) => {
    const text = node.children?.find((child) => child.nodeName === '#text')
    if (text) {
      const used = await session.send('CSS.getPlatformFontsForNode', {
        nodeId: node.nodeId,
      })
      for (const font of used.fonts)
        fonts.set(font.postScriptName, text.nodeValue.trim())
    }
    if (node.contentDocument) {
      frames += 1
      await visit(node.contentDocument)
    }
    for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])])
      await visit(child)
  }
  await visit(root)
  await session.detach()
  const unseen = page.frames().length - 1 - frames
  if (unseen > 0) throw new Error(`Cannot read the fonts of ${unseen} frame(s)`)
  return fonts
}

async function save(page, file, { clip, width } = {}) {
  await page.evaluate(() => document.fonts.ready)
  await page.mouse.move(0, 0)
  await page.waitForTimeout(800)
  const fonts = await usedFonts(page)
  const wrong = [...fonts].filter(([name]) => !FONTS.test(name))
  if (fonts.size === 0 || wrong.length > 0) {
    const found = wrong.map(([name, text]) => `${name} ("${text}")`).join(', ')
    throw new Error(
      `${file} was drawn with ${found || 'no font'}; the image is not saved`,
    )
  }
  const png = await page.screenshot({ clip, animations: 'disabled' })
  const encoder = await page.context().newPage()
  const webp = await encoder.evaluate(
    async ([source, target]) => {
      const image = await createImageBitmap(await (await fetch(source)).blob())
      const canvas = document.createElement('canvas')
      canvas.width = target ?? image.width
      canvas.height = Math.round((image.height * canvas.width) / image.width)
      const context = canvas.getContext('2d')
      context.imageSmoothingQuality = 'high'
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/webp', 0.9).split(',')[1]
    },
    [`data:image/png;base64,${png.toString('base64')}`, width],
  )
  await encoder.close()
  writeFileSync(join(PUBLIC, file), Buffer.from(webp, 'base64'))
  console.log(`ok ${file} (${[...fonts.keys()].sort().join(', ')})`)
}

function database(run) {
  const dir = join(run.stateDir, 'v3/d1/miniflare-D1DatabaseObject')
  const file = readdirSync(dir).find(
    (name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite',
  )
  return new DatabaseSync(join(dir, file))
}

async function openPage(browser, storageState, viewport) {
  const context = await newAppBrowserContext(browser, {
    storageState,
    viewport,
    deviceScaleFactor: 2,
    ignoreHTTPSErrors: true,
    locale: lang === 'ja' ? 'ja-JP' : 'en-US',
    timezoneId: 'Asia/Tokyo',
    colorScheme: 'light',
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(30_000)
  return page
}

async function openFile(page, url, heading) {
  await page.goto(url)
  await page
    .frameLocator('iframe')
    .first()
    .getByRole('heading', { name: heading })
    .first()
    .waitFor()
  await page.waitForLoadState('networkidle')
}

async function signInReadUpdates(run, persona) {
  const { browser, context, page } = await signIn(run, { persona })
  await page.goto(`${run.appOrigin}/updates`, { waitUntil: 'networkidle' })
  return { browser, state: await context.storageState() }
}

function nameSampleWorkspace(run) {
  const db = database(run)
  const rename = db.prepare('UPDATE users SET name = ? WHERE name = ?')
  rename.run(sample.owner, 'Team owner')
  rename.run(sample.member, 'Team member')
  db.prepare(
    'UPDATE workspaces SET name = ? WHERE id = (SELECT workspace_id FROM users WHERE name = ?)',
  ).run(sample.workspace, sample.owner)
  db.close()
}

async function seedProject(run) {
  await (await signIn(run, { persona: 'Team member' })).browser.close()
  const owner = await signIn(run, { persona: 'Team owner' })
  nameSampleWorkspace(run)
  const token = await createApiToken(owner.page, run, 'screenshots')
  const work = join(run.runDir, 'screenshot-work')
  mkdirSync(work, { recursive: true })
  let calls = 0
  const cli = (...args) => {
    const result = runCli(
      run,
      'screenshots',
      String((calls += 1)),
      [...args, '--json'],
      {
        token,
        cwd: work,
      },
    )
    if (result.exitCode !== 0)
      throw new Error(`${args[0]}: ${result.stdout}${result.stderr}`)
    return result.json.data
  }
  const write = (name, text) => {
    writeFileSync(join(work, name), text)
    return join(work, name)
  }
  for (const name of sample.otherProjects)
    cli('projects', 'create', name, '--visibility', 'workspace')
  const projectId = cli(
    'projects',
    'create',
    sample.project,
    '--visibility',
    'workspace',
  ).project.id
  const shareMarkdown = (name, text) =>
    cli('share', write(name, text), '--project-id', projectId).artifact.url
  const urls = sample.files.map((title, index) =>
    shareMarkdown(`file-${index}.md`, `# ${title}\n`),
  )
  const expenseUrl = shareMarkdown('expense.md', sample.expense[0])
  for (const [index, url] of [...urls, expenseUrl].entries())
    await openFile(
      owner.page,
      url,
      sample.files[index] ?? sample.expense[0].match(/^# (.+)$/mu)[1],
    )
  await owner.browser.close()
  return {
    projectUrl: `${run.appOrigin}/projects/${projectId}`,
    expenseUrl,
    expenseTitle: sample.expense[0].match(/^# (.+)$/mu)[1],
    addVersionsAndComment() {
      for (const count of [2, 3])
        cli(
          'update',
          expenseUrl,
          write('expense.md', sample.expense.slice(0, count).join('')),
        )
      cli(
        'comments',
        'post',
        expenseUrl,
        '--body',
        sample.comment,
        '--quote',
        sample.quote,
      )
    },
  }
}

async function guideShots(run, wanted) {
  const seed = await seedProject(run)
  const { browser, state } = await signInReadUpdates(run, 'Team owner')
  const shot = async (name, viewport, take) => {
    if (!wanted(name)) return
    const page = await openPage(browser, state, viewport)
    try {
      await take(page)
    } catch (error) {
      await page.screenshot({
        path: join(run.evidenceDir, `failed-${name}.png`),
      })
      throw error
    }
    await page.context().close()
  }
  const guide = (name) => `guides/images/${name}.${lang}.webp`
  try {
    await shot('project', { width: 1248, height: 803 }, async (page) => {
      await page.goto(seed.projectUrl)
      await page
        .getByRole('heading', { name: sample.project, level: 1 })
        .waitFor()
      await page.waitForLoadState('networkidle')
      await save(page, guide('project'), { width: 1600 })
    })
    await shot('file-menu', { width: 1248, height: 499 }, async (page) => {
      await openFile(page, seed.expenseUrl, seed.expenseTitle)
      const menu = page.getByRole('navigation', { name: t('lp.nav.menu') })
      await actUntil(
        page,
        () =>
          page
            .getByRole('button', { name: t('lp.nav.menu') })
            .first()
            .click(),
        menu.getByText(sample.project),
      )
      await save(page, guide('file-menu'), { width: 1600 })
    })
    seed.addVersionsAndComment()
    const viewer = { width: 1120, height: 720 }
    await shot('viewer', viewer, async (page) => {
      await openFile(page, seed.expenseUrl, seed.expenseTitle)
      await save(page, guide('viewer'), { width: 1600 })
    })
    await shot('comments', viewer, async (page) => {
      await openFile(page, seed.expenseUrl, seed.expenseTitle)
      await actUntil(
        page,
        () =>
          page
            .getByRole('button', { name: t('comments.entry'), exact: true })
            .click(),
        page
          .getByRole('dialog', { name: t('comments.title') })
          .getByText(sample.comment),
      )
      await save(page, guide('comments'), { width: 1600 })
    })
    await shot('history', viewer, async (page) => {
      await openFile(page, seed.expenseUrl, seed.expenseTitle)
      await page
        .getByRole('button', {
          name: t('vw.versionStatusWithVersion', { version: 'v3' }),
        })
        .click()
      await page
        .getByText(t('vw.versionHistoryReadonly'), { exact: true })
        .last()
        .waitFor()
      await save(page, guide('history'), {
        clip: { x: 440, y: 0, width: 680, height: 720 },
      })
    })
    await shot('upload', { width: 1280, height: 900 }, async (page) => {
      await page.goto(run.appOrigin)
      const dialog = page.getByRole('dialog', {
        name: t('upload.dialog.title'),
      })
      await actUntil(
        page,
        () =>
          page
            .getByRole('button', { name: t('tb.addFile') })
            .first()
            .click(),
        dialog,
      )
      await dialog.getByRole('textbox', { name: 'Markdown' }).click()
      const lines = ({ good, next, title }) => [
        `# ${title}`,
        `## ${good[0]}`,
        `- ${good[1]}`,
        good[2],
        '',
        `## ${next[0]}`,
        `- [ ] ${next[1]}`,
        next[2],
      ]
      for (const [index, line] of lines(sample.draft).entries()) {
        if (index > 0) await page.keyboard.press('Enter')
        await page.keyboard.type(line)
      }
      await dialog.getByRole('textbox', { name: 'Markdown' }).blur()
      const box = await dialog.boundingBox()
      await save(page, guide('upload'), {
        clip: {
          x: box.x + box.width / 2 - 350,
          y: box.y + box.height / 2 - 270,
          width: 700,
          height: 540,
        },
      })
    })
    if (wanted('bots')) await botShots(browser, state, run, seed.projectUrl)
  } finally {
    await browser.close()
  }
}

async function botShots(browser, state, run, projectUrl) {
  const page = await openPage(browser, state, { width: 1280, height: 860 })
  const role = (name) => t(`projectShareDefaults.role.${name}`)
  const members = page.getByRole('dialog', {
    name: t('projectShareDefaults.title'),
  })
  const openMembers = async () => {
    await page.goto(projectUrl)
    await actUntil(
      page,
      () =>
        page
          .locator('main')
          .getByRole('button', { name: t('projectShareDefaults.actionEmpty') })
          .or(page.getByRole('button', { name: /bot/u }))
          .first()
          .click(),
      members,
    )
  }
  const createBot = async (open, name, contributor) => {
    const dialog = page.getByRole('dialog', { name: t('team.bots.add.title') })
    await actUntil(page, open, dialog)
    await dialog
      .getByRole('textbox', { name: t('team.bots.add.nameLabel') })
      .fill(name)
    await dialog
      .getByRole('radio', {
        name: role(contributor ? 'contributor' : 'viewer'),
      })
      .click()
    await dialog
      .getByRole('button', { name: t('team.bots.add.submit'), exact: true })
      .click()
    const token = page.getByRole('dialog', { name: t('team.bots.token.title') })
    await token.getByRole('checkbox').click()
    await token
      .getByRole('button', { name: t('team.bots.token.close') })
      .first()
      .click()
    await token.waitFor({ state: 'detached' })
  }
  for (const [index, name] of sample.bots.entries()) {
    await openMembers()
    await createBot(
      () => members.getByRole('button', { name: t('team.bots.add') }).click(),
      name,
      index === 1,
    )
  }
  await page.goto(`${run.appOrigin}/projects`)
  await page
    .getByRole('main')
    .getByRole('link', { name: sample.otherProjects[0] })
    .first()
    .click()
  await page.waitForURL(/\/projects\/[^/]+$/u)
  await actUntil(
    page,
    () =>
      page
        .getByRole('button', { name: t('projectShareDefaults.actionEmpty') })
        .first()
        .click(),
    members,
  )
  await createBot(
    () => members.getByRole('button', { name: t('team.bots.add') }).click(),
    sample.otherBot,
    true,
  )

  await openMembers()
  const search = members.getByRole('combobox', {
    name: t('visibilityDialog.grants.inputPlaceholder'),
  })
  await search.fill('dev-team-member')
  await page
    .getByRole('option')
    .filter({ hasText: 'dev-team-member' })
    .first()
    .click()
  await members
    .getByRole('button', { name: t('visibilityDialog.save') })
    .click()
  await members.waitFor({ state: 'detached' })

  await openMembers()
  await search.fill(sample.botQuery)
  await page
    .getByRole('option')
    .filter({ hasText: sample.otherBot })
    .first()
    .waitFor()
  const around = async (width, height) => {
    const box = await members.boundingBox()
    return {
      clip: {
        x: box.x + box.width / 2 - width / 2,
        y: box.y + box.height / 2 - height / 2,
        width,
        height,
      },
    }
  }
  await save(
    page,
    `guides/bots/project-members-bot.${lang}.webp`,
    await around(544, 458),
  )
  await openMembers()
  const [oneMenu, otherMenu] = sample.bots.map((name) =>
    members.getByRole('button', { name: t('team.bots.menu', { name }) }),
  )
  await oneMenu.or(otherMenu).first().click()
  await page.getByRole('menu').waitFor()
  await save(
    page,
    `guides/bots/members-bot-menu.${lang}.webp`,
    await around(520, 434),
  )
}

async function skillsShot(run) {
  const reader = await signIn(run, { persona: 'Plus owner' })
  const token = await createApiToken(
    reader.page,
    run,
    `screenshots-${Date.now()}`,
  )
  await reader.browser.close()
  const { browser, state } = await signInReadUpdates(run, 'Plus owner')
  const page = await openPage(browser, state, { width: 1248, height: 790 })
  try {
    await page.goto(`${run.appOrigin}/settings/skills`)
    const title = t('skills.starter.fluent.title')
    const choose = page.getByRole('button', {
      name: t('settings.mySkill.officialChooseNamed', { title }),
    })
    const current = page
      .getByRole('listitem')
      .filter({ hasText: title })
      .getByText(t('settings.mySkill.officialCurrent'))
    await choose.or(current).first().waitFor()
    if (await choose.isVisible())
      await actUntil(page, () => choose.click(), current, { timeout: 60_000 })
    const read = runCli(
      run,
      'screenshots',
      'skill-get',
      ['skill', 'get', '--json'],
      { token },
    )
    if (read.exitCode !== 0)
      throw new Error(`skill get: ${read.stdout}${read.stderr}`)
    await page.goto(`${run.appOrigin}/skills`)
    await page.getByText(title).first().waitFor()
    await page.waitForLoadState('networkidle')
    await save(page, `guides/images/skills.${lang}.webp`, { width: 1600 })
  } finally {
    await browser.close()
  }
}

async function blogShots(run, versions) {
  const owner = await signIn(run, { persona: 'Team owner' })
  nameSampleWorkspace(run)
  const token = await createApiToken(owner.page, run, 'screenshots')
  await owner.browser.close()
  const cli = (...args) => {
    const result = runCli(run, 'screenshots', args[0], [...args, '--json'], {
      token,
    })
    if (result.exitCode !== 0)
      throw new Error(`${args[0]}: ${result.stdout}${result.stderr}`)
    return result.json.data
  }
  const { url } = cli(
    'share',
    resolve(versions[0]),
    '--visibility',
    'private',
  ).artifact
  const { browser, state } = await signInReadUpdates(run, 'Team owner')
  const db = database(run)
  db.prepare(
    "UPDATE workspaces SET name = 'みなと文具', hd = 'example.com' WHERE name = ?",
  ).run(sample.workspace)
  db.prepare("UPDATE users SET email = 'aoi@example.com' WHERE name = ?").run(
    sample.owner,
  )
  db.close()
  const image = (name) => `blog/readable-documents-with-ai/${name}.webp`
  try {
    const page = await openPage(browser, state, { width: 1000, height: 640 })
    await openFile(page, url, '1Password')
    const dialog = page.getByRole('dialog', {
      name: t('visibilityDialog.title'),
    })
    await actUntil(
      page,
      () =>
        page
          .getByRole('button', { name: new RegExp(t('vw.changeVisibility')) })
          .first()
          .click(),
      dialog,
    )
    const everyone = page.getByRole('menuitemradio', {
      name: t('table.visibilityWorkspace'),
    })
    await dialog.getByRole('button').first().click()
    await everyone.click()
    await dialog.getByRole('button').first().click()
    await everyone.waitFor()
    await save(page, image('share'), {
      clip: { x: 200, y: 80, width: 600, height: 480 },
    })
    await everyone.click()
    await dialog
      .getByRole('button', { name: t('visibilityDialog.save'), exact: true })
      .click()
    await dialog.waitFor({ state: 'detached' })
    cli('update', url, resolve(versions[1]))
    await page.setViewportSize({ width: 680, height: 560 })
    await openFile(page, url, '1Password')
    const added = page.frameLocator('iframe').first().locator('details').last()
    await added.locator('summary').click()
    await added.evaluate((element) =>
      element.closest('section').scrollIntoView(),
    )
    await save(page, image('update'))
  } catch (error) {
    const page = browser.contexts().at(-1).pages()[0]
    await page.screenshot({ path: join(run.evidenceDir, 'failed-blog.png') })
    throw error
  } finally {
    await browser.close()
  }
}

async function sampleShots(names) {
  const { chromium } = createRequire(join(ROOT, 'apps/web/package.json'))(
    'playwright',
  )
  const browser = await chromium.launch()
  try {
    for (const name of names) {
      const page = await openPage(browser, undefined, {
        width: 1280,
        height: 800,
      })
      const folder = lang === 'ja' ? name : `${name}/en`
      const html = join(
        resolve(options.samples),
        folder,
        'sample-dashboard.html',
      )
      await page.goto(pathToFileURL(html).href, { waitUntil: 'networkidle' })
      await save(
        page,
        `skills/official/${name}${lang === 'ja' ? '' : '-en'}.webp`,
        { width: 720 },
      )
      await page.context().close()
    }
  } finally {
    await browser.close()
  }
}

process.env.FONTCONFIG_FILE = await notoFontConfig()
const names = options.shots?.split(',')
if (options.samples) {
  await sampleShots(names ?? ['carbon', 'dads', 'fluent'])
} else {
  const run = openRun(options.run)
  if (options.blog) await blogShots(run, options.blog.split(','))
  else if (names?.includes('skills')) await skillsShot(run)
  else await guideShots(run, (name) => names?.includes(name) ?? true)
}
