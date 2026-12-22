#!/usr/bin/env node
// Journey: an HTML artifact that records from the microphone asks for it, the
// viewer offers to enable it, and only after the reader agrees does the frame
// get the microphone and display-capture permissions and the recording start.
// An HTML artifact that uses neither shows no notice.
//
//   node .claude/skills/verify-artifactshare/scripts/journeys/media-permissions.mjs [--run <id>] [--phase before|after]
//
// Evidence: .verify-artifactshare/runs/<id>/evidence/media-permissions/
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  capture,
  createApiToken,
  openRun,
  runCli,
  signIn,
  uiText,
} from "../harness.mjs";

const require = createRequire(join(process.cwd(), "apps/web/package.json"));
const FEATURE = "media-permissions";
const argument = (name) => {
  const index = process.argv.indexOf(name);
  return index > 0 ? process.argv[index + 1] : undefined;
};
const run = openRun(argument("--run"));
const phase = argument("--phase") ?? "after";
const marker = `Media check ${Date.now()}`;
const steps = [];
const step = (name, detail) => {
  steps.push({ name, ...detail });
  console.log(`ok ${name}`);
};

const owner = await signIn(run, {
  persona: "Free owner",
  next: "/settings/tokens",
});
let url
let plainUrl
let storageState;
try {
  const token = await createApiToken(owner.page, run, `media-${Date.now()}`);
  const workDir = join(run.runDir, "cli-work");
  mkdirSync(workDir, { recursive: true });
  const file = join(workDir, "media.html");
  writeFileSync(
    file,
    `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${marker}</title></head><body><main><h1>${marker}</h1>
<p id="policy"></p><button id="record">録音開始</button><p id="result">待機中</p>
<script>
const allowed = (feature) => document.featurePolicy.allowsFeature(feature)
document.getElementById('policy').textContent = 'microphone=' + allowed('microphone') + ' display-capture=' + allowed('display-capture')
document.getElementById('record').addEventListener('click', async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    document.getElementById('result').textContent = 'recording tracks=' + stream.getAudioTracks().length
    stream.getTracks().forEach((track) => track.stop())
  } catch (error) {
    document.getElementById('result').textContent = 'failed ' + error.name
  }
})
</script></main></body></html>`,
  );
  const share = runCli(
    run,
    FEATURE,
    `${phase}-01-share`,
    ["share", file, "--visibility", "private", "--json"],
    { token, cwd: workDir },
  );
  url = share.json?.data?.artifact?.url;
  if (
    share.exitCode !== 0 ||
    typeof url !== "string" ||
    !url.startsWith(run.appOrigin)
  )
    throw new Error(`share failed: ${share.stdout}${share.stderr}`);
  const plainFile = join(workDir, 'plain.html')
  writeFileSync(
    plainFile,
    `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${marker} plain</title></head><body><main><h1>${marker} plain</h1></main></body></html>`,
  )
  const plainShare = runCli(
    run,
    FEATURE,
    `${phase}-02-share-plain`,
    ['share', plainFile, '--visibility', 'private', '--json'],
    { token, cwd: workDir },
  )
  plainUrl = plainShare.json?.data?.artifact?.url
  if (
    plainShare.exitCode !== 0 ||
    typeof plainUrl !== 'string' ||
    !plainUrl.startsWith(run.appOrigin)
  )
    throw new Error(`share failed: ${plainShare.stdout}${plainShare.stderr}`)
  storageState = await owner.context.storageState();
  step("CLI shares an HTML file that calls getUserMedia", { url });
} finally {
  await owner.browser.close();
}

const { chromium } = require("playwright");
const browser = await chromium.launch({
  headless: !process.env.HEADED,
  args: [
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
  ],
});
try {
  for (const [device, viewport] of [
    ["desktop", { width: 1280, height: 860 }],
    ["phone", { width: 390, height: 844 }],
  ]) {
    const context = await browser.newContext({
      storageState,
      ignoreHTTPSErrors: true,
      locale: "ja",
      reducedMotion: "reduce",
      viewport,
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    page.on("pageerror", (error) =>
      console.error(`pageerror: ${error.message}`),
    );
    await page.goto(url);
    const frame = page.frameLocator("iframe").first();
    await frame
      .getByRole("heading", { name: marker })
      .waitFor({ timeout: 30_000 });
    await frame.getByText("microphone=false display-capture=false").waitFor();
    step(`${device}: the frame starts without microphone or display-capture`);
    await frame.getByRole("button", { name: "録音開始" }).click();
    await frame.getByText("failed NotAllowedError").waitFor();
    step(`${device}: getUserMedia is refused before the reader opts in`);
    if (phase === "before") {
      await page.waitForTimeout(500);
      await capture(run, FEATURE, `before-${device}`, page);
      await context.close();
      continue;
    }
    const enable = page.getByRole("button", {
      name: uiText("ja", "vw.media.enable"),
    });
    await enable.waitFor();
    await capture(run, FEATURE, `after-banner-${device}`, page);
    step(
      `${device}: the viewer offers to enable microphone and screen sharing`,
    );
    await enable.click();
    await frame
      .getByText("microphone=true display-capture=true")
      .waitFor({ timeout: 30_000 });
    step(`${device}: after enabling, the reloaded frame has both permissions`);
    await frame.getByRole("button", { name: "録音開始" }).click();
    await frame.getByText("recording tracks=1").waitFor();
    await capture(run, FEATURE, `after-enabled-${device}`, page);
    step(`${device}: getUserMedia now returns an audio track`);
    await page.goto(plainUrl)
    await page
      .frameLocator('iframe')
      .first()
      .getByRole('heading', { name: `${marker} plain` })
      .waitFor({ timeout: 30_000 })
    await page.locator('[data-sandbox-state="ready"]').waitFor()
    await page.waitForTimeout(1000)
    if ((await enable.count()) !== 0)
      throw new Error('the media notice appeared for a page that uses no media')
    await capture(run, FEATURE, `after-plain-${device}`, page)
    step(`${device}: a page that uses no media shows no notice`)
    await context.close();
  }
} finally {
  await browser.close();
  mkdirSync(join(run.runDir, "evidence", FEATURE), { recursive: true });
  writeFileSync(
    join(run.runDir, "evidence", FEATURE, `${phase}-steps.json`),
    JSON.stringify(steps, null, 2),
  );
}
