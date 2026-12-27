#!/usr/bin/env node
// Journey: a signed-in user chooses `Add a file` on Home, picks an HTML file in
// the file chooser, clicks `Upload`, lands on the new file's viewer with its
// content rendered in the sandbox frame, and finds the file on Home. Then the
// same with `Folder` and a folder whose heading is written by its own
// assets/app.js, so the frame proves the folder's other files load too. Last,
// Markdown: blank text is refused, and pasted text with a pasted picture becomes
// a file titled by its first heading that shows the picture.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/home-upload.mjs [--run <id>]
//
// Evidence: .verify-artifactshare/runs/<id>/evidence/home-upload/
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { capture, evidenceDir, openRun, signIn } from '../harness.mjs'

const FEATURE = 'home-upload'
const runIndex = process.argv.indexOf('--run')
const run = openRun(runIndex > 0 ? process.argv[runIndex + 1] : undefined)
const marker = `Verify upload ${Date.now()}`
const siteMarker = `Verify site ${Date.now()}`
const pasteMarker = `Verify paste ${Date.now()}`
const steps = []
const step = (name, detail) => {
  steps.push({ name, ...detail })
  console.log(`ok ${name}`)
}

const workDir = join(run.runDir, 'upload-work')
mkdirSync(workDir, { recursive: true })
const file = join(workDir, 'upload.html')
writeFileSync(
  file,
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${marker}</title></head><body><main><h1>${marker}</h1><p>Uploaded by the verify-artifactshare journey.</p></main></body></html>`,
)

const siteDir = join(workDir, 'site')
mkdirSync(join(siteDir, 'assets'), { recursive: true })
writeFileSync(
  join(siteDir, 'index.html'),
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${siteMarker}</title></head><body><main id="root"></main><script src="assets/app.js"></script></body></html>`,
)
writeFileSync(
  join(siteDir, 'assets/app.js'),
  `const h = document.createElement('h1'); h.textContent = ${JSON.stringify(`${siteMarker} from assets`)}; document.getElementById('root').append(h)\n`,
)

const { browser, page } = await signIn(run, { persona: 'Free owner', next: '/' })
try {
  await page.getByRole('heading', { name: 'Home', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Add a file' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a file' })
  const markdown = dialog.getByRole('textbox', { name: 'Markdown' })
  const submit = dialog.getByRole('button', { name: 'Upload', exact: true })
  await dialog.waitFor()
  await capture(run, FEATURE, '01-dialog', page, dialog)
  step('Add a file opens the upload dialog')

  const chooser = page.waitForEvent('filechooser')
  await dialog.getByRole('button', { name: 'File', exact: true }).click()
  await (await chooser).setFiles(file)
  await dialog.getByText('upload.html', { exact: true }).first().waitFor()
  if (new URL(page.url()).pathname !== '/')
    throw new Error('Choosing a file uploaded it before Upload was clicked')
  await capture(run, FEATURE, '01-file-chosen', page, dialog)
  step('a chosen file waits for Upload')
  await submit.click()
  await page.waitForURL(/\/a\/[^/]+$/u, { timeout: 30_000 })
  const url = page.url()
  await page
    .frameLocator('iframe')
    .first()
    .getByRole('heading', { name: marker })
    .waitFor({ timeout: 30_000 })
  await page
    .getByRole('heading', { level: 1, name: marker, exact: true })
    .getByRole('button', { name: marker, exact: true })
    .waitFor()
  await capture(run, FEATURE, '02-viewer', page)
  step('upload opens the viewer with the content in the sandbox frame', {
    url,
  })

  await page.goto(run.appOrigin)
  await page.getByRole('link', { name: marker }).first().waitFor()
  await capture(run, FEATURE, '03-home', page)
  step('Home lists the uploaded file')

  await page.getByRole('button', { name: 'Add a file' }).click()
  await dialog.waitFor()
  const folderChooser = page.waitForEvent('filechooser')
  await dialog.getByRole('button', { name: 'Folder', exact: true }).click()
  await (await folderChooser).setFiles(siteDir)
  await dialog.getByText('2 files').waitFor()
  await submit.click()
  await page.waitForURL(/\/a\/[^/]+$/u, { timeout: 30_000 })
  const siteUrl = page.url()
  await page
    .frameLocator('iframe')
    .first()
    .getByRole('heading', { name: `${siteMarker} from assets` })
    .waitFor({ timeout: 30_000 })
  await page
    .getByRole('heading', { level: 1, name: siteMarker, exact: true })
    .getByRole('button', { name: siteMarker, exact: true })
    .waitFor()
  await capture(run, FEATURE, '04-site-viewer', page)
  step('folder upload opens the site with its assets loaded', { url: siteUrl })

  await page.goto(run.appOrigin)
  await page.getByRole('button', { name: 'Add a file' }).click()
  await dialog.waitFor()
  await submit.click()
  await dialog
    .getByText('Paste some Markdown or choose a file.')
    .filter({ visible: true })
    .first()
    .waitFor()
  await capture(run, FEATURE, '05-paste-refused', page, dialog)
  step('blank Markdown is refused in the dialog')

  await markdown.click()
  await page.keyboard.type(`# ${pasteMarker}`)
  await page.keyboard.press('Enter')
  await page.keyboard.type('Written by the verify-artifactshare journey.')
  await page.keyboard.press('Enter')
  await markdown.evaluate(async (field) => {
    const canvas = Object.assign(document.createElement('canvas'), {
      width: 320,
      height: 180,
    })
    const context = canvas.getContext('2d')
    context.fillStyle = '#0a7'
    context.fillRect(0, 0, 320, 180)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve))
    const clipboardData = new DataTransfer()
    clipboardData.items.add(
      new File([blob], 'image.png', { type: 'image/png' }),
    )
    field.dispatchEvent(
      new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    )
  })
  await markdown
    .getByRole('textbox', { name: 'Describe image.png' })
    .fill('Green chart')
  await capture(run, FEATURE, '06-paste-filled', page, dialog)
  await submit.click()
  await page.waitForURL(/\/a\/[^/]+$/u, { timeout: 30_000 })
  const pasteUrl = page.url()
  await page
    .frameLocator('iframe')
    .first()
    .getByRole('heading', { name: pasteMarker })
    .waitFor({ timeout: 30_000 })
  const pictureWidth = await page
    .frameLocator('iframe')
    .first()
    .getByRole('img', { name: 'Green chart' })
    .evaluate(async (image) => {
      await image.decode()
      return image.naturalWidth
    })
  if (pictureWidth !== 320) throw new Error(`Picture width ${pictureWidth}`)
  await page
    .getByRole('heading', { level: 1, name: pasteMarker, exact: true })
    .getByRole('button', { name: pasteMarker, exact: true })
    .waitFor()
  await capture(run, FEATURE, '07-paste-viewer', page)
  step('pasted Markdown opens titled by its heading, with its picture', {
    url: pasteUrl,
  })
} finally {
  await browser.close()
  writeFileSync(
    join(evidenceDir(run, FEATURE), 'steps.json'),
    `${JSON.stringify({ run: run.id, marker, steps }, null, 2)}\n`,
  )
}
console.log(`PASS ${FEATURE}: evidence in ${evidenceDir(run, FEATURE)}`)
