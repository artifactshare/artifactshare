import {
  HELLO_MESSAGE_KIND,
  READY_CHECK_MESSAGE_KIND,
  PARENT_MESSAGE_SOURCE,
} from '@artifactshare/viewer-kit/csp-reporter'
import type { PREVIEW_MESSAGES } from './messages.generated.js'
import type { PreviewShellConfig } from './shell-config.js'
import {
  PREVIEW_SHELL_CLIENT_GLOBAL,
  PREVIEW_SHELL_CLIENT_SCRIPT,
} from './shell-client.generated.js'

export interface PreviewShellOptions {
  fileName: string
  resumeCommand: string
  shareOrigin: string
  messages: typeof PREVIEW_MESSAGES
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function scriptJson(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c')
}

export function renderPreviewShell(options: PreviewShellOptions): string {
  const { fileName, resumeCommand, shareOrigin, messages } = options
  const extensionAt = fileName.lastIndexOf('.')
  const stem = extensionAt > 0 ? fileName.slice(0, extensionAt) : fileName
  const extension = extensionAt > 0 ? fileName.slice(extensionAt) : ''
  const isMarkdown = /\.(md|markdown)$/i.test(fileName)
  const config = scriptJson({
    fileName,
    resumeCommand,
    shareOrigin,
    messages,
    readySource: PARENT_MESSAGE_SOURCE,
    readyKind: READY_CHECK_MESSAGE_KIND,
    helloKind: HELLO_MESSAGE_KIND,
  } satisfies PreviewShellConfig)

  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(fileName)} - as preview</title>
<style>
  :root {
    --background: #ffffff; --surface-warm: #fbfaf8; --foreground: #37352f;
    --muted-foreground: rgba(55,53,47,0.86); --faint: rgba(55,53,47,0.45);
    --border: rgba(55,53,47,0.1); --border-strong: rgba(55,53,47,0.22);
    --accent: rgba(55,53,47,0.04); --link: #116bb1; --primary: #1766ad;
    --coral: #ff6f61; --pending: #e07b00; --success: #1a7f4b; --card: #ffffff;
    --badge-on-link: #ffffff; --badge-on-dismissed: #37352f;
    --r-sm: 4px; --r-md: 6px; --r-lg: 8px; --r-full: 9999px;
    --shadow-md: rgba(15,15,15,0.05) 0 0 0 1px, rgba(15,15,15,0.1) 0 3px 6px;
    --shadow-lg: rgba(15,15,15,0.05) 0 0 0 1px, rgba(15,15,15,0.1) 0 8px 24px;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --background: #111315; --surface-warm: #0e1012; --foreground: #e7e2d8;
      --muted-foreground: rgba(231,226,216,0.77); --faint: rgba(231,226,216,0.4);
      --border: rgba(231,226,216,0.13); --border-strong: rgba(231,226,216,0.28);
      --accent: rgba(231,226,216,0.07); --link: #7db7ff; --primary: #7db7ff; --card: #191c1f;
      --badge-on-link: #111315; --badge-on-dismissed: #ffffff;
      --shadow-md: rgba(0,0,0,0.4) 0 0 0 1px, rgba(0,0,0,0.5) 0 3px 6px;
      --shadow-lg: rgba(0,0,0,0.4) 0 0 0 1px, rgba(0,0,0,0.5) 0 8px 24px;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--surface-warm); color: var(--foreground);
    font-family: ui-sans-serif, -apple-system, "Segoe UI", "Hiragino Sans", sans-serif;
    font-size: 14px; line-height: 1.5; }
  html[lang="ja"] body { line-break: strict; word-break: auto-phrase; }
  .topbar { display: flex; align-items: center; gap: 10px; height: 46px; padding: 0 14px;
    background: var(--background); border-bottom: 1px solid var(--border);
    position: sticky; top: 0; z-index: 40; }
  .brand { width: 20px; height: 20px; border-radius: 5px; background: var(--coral);
    color: #fff; font-weight: 700; font-size: 11px; display: grid; place-items: center; }
  .topbar > :not(.file-name):not(.spacer) { flex-shrink: 0; white-space: nowrap; }
  .file-name { display: flex; font-weight: 600; font-size: 13px; min-width: 0;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .file-stem { overflow: hidden; text-overflow: ellipsis; }
  .file-extension { flex-shrink: 0; }
  .local-badge { font-size: 11px; color: var(--muted-foreground);
    border: 1px solid var(--border); border-radius: var(--r-full);
    padding: 1px 8px; background: var(--accent); }
  .watch-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--success);
    display: inline-block; margin-right: 5px; animation: pulse 2s infinite; }
  @keyframes pulse { 50% { opacity: 0.35; } }
  .topbar .spacer { flex: 1; }
  .btn { font: inherit; font-size: 13px; cursor: pointer; border: 1px solid var(--border);
    border-radius: var(--r-md); background: var(--background); color: var(--foreground);
    padding: 5px 12px; }
  .btn:hover { background: var(--accent); }
  .btn-primary { background: var(--primary); border-color: var(--primary); color: var(--badge-on-link); }
  .btn-primary:not(:disabled):hover, .btn-primary:not(:disabled):focus { background: var(--primary); }
  .btn:disabled { cursor: default; opacity: 0.5; }
  .btn-primary:disabled:hover { background: var(--primary); }
  .layout { display: flex; height: calc(100vh - 46px); }
  .doc-wrap { flex: 1; display: flex; position: relative; }
  #artifactFrame { flex: 1; width: 100%; height: 100%; border: 0; background: #ffffff;${isMarkdown ? '' : ' color-scheme: light;'} }
  .mode-toggle { font: inherit; color: inherit; border: 0; position: fixed; right: 320px; bottom: 20px; z-index: 60;
    display: flex; align-items: center; gap: 8px; background: var(--card);
    border-radius: var(--r-full); box-shadow: var(--shadow-lg);
    padding: 8px 14px 8px 10px; cursor: pointer; user-select: none; font-size: 13px; }
  .mode-toggle .knob { display: block; width: 30px; height: 18px; border-radius: var(--r-full);
    background: var(--border-strong); position: relative; transition: background .15s; }
  .mode-toggle .knob::after { content: ""; position: absolute; top: 2px; left: 2px;
    width: 14px; height: 14px; border-radius: 50%; background: #fff; transition: transform .15s; }
  body.annotate .mode-toggle .knob { background: var(--link); }
  body.annotate .mode-toggle .knob::after { transform: translateX(12px); }
  .mode-toggle .count { background: var(--pending); color: #2a1800; border-radius: var(--r-full);
    font-size: 11px; min-width: 18px; height: 18px; display: none; place-items: center; padding: 0 5px; }
  .mode-toggle .count.show { display: grid; }
  .mode-hint { position: fixed; right: 320px; bottom: 64px; z-index: 60; display: none;
    font-size: 12px; color: var(--muted-foreground); background: var(--card);
    border-radius: var(--r-full); box-shadow: var(--shadow-lg); padding: 4px 12px; }
  body.annotate .mode-hint { display: block; }
  /* Touch and narrow layouts have no Alt key; they use the switch. */
  @media (hover: none), (max-width: 860px) { body.annotate .mode-hint { display: none; } }
  .popover { position: fixed; z-index: 80; width: min(300px, calc(100vw - 16px));
    background: var(--card); border-radius: var(--r-lg); box-shadow: var(--shadow-lg);
    padding: 10px; display: none; }
  .popover.show { display: flex; flex-direction: column; overflow-y: auto; }
  .popover textarea { min-height: 48px; flex-shrink: 0; }
  .popover textarea::placeholder { color: var(--muted-foreground); opacity: 1; }
  .popover .row { position: sticky; bottom: 0; background: var(--card); flex-shrink: 0; }
  #popStatus { font-size: 12px; color: var(--muted-foreground); }
  .canvas-control { font-size: 12px; color: var(--muted-foreground); }
  .canvas-control select { font: inherit; color: var(--foreground); background: var(--background); }
  .popover .target-label { font-size: 11px; color: var(--muted-foreground); margin-bottom: 6px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .popover textarea { width: 100%; border: 1px solid var(--border);
    border-radius: var(--r-md); font: inherit; font-size: 13px; padding: 7px 9px;
    resize: none; background: var(--background); color: var(--foreground); }
  .popover textarea:focus { outline: 2px solid var(--link); outline-offset: -1px; }
  #popError { color: var(--foreground); font-size: 13px; line-height: 1.4; }
  #popError:not(:empty) { margin-top: 8px; border-left: 3px solid var(--coral); padding-left: 8px; }
  .popover .row { display: flex; justify-content: flex-end; gap: 6px; margin-top: 8px; }
  .popover .inline-hint { display: none; font-size: 12px; line-height: 1.4; margin-bottom: 6px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .popover.inline .inline-hint { display: block; }
  .popover .rewrite-field { display: none; flex-direction: column; margin-top: 8px; }
  .popover.rewriting:not(.inline) .rewrite-field { display: flex; }
  .popover label { font-size: 12px; margin-bottom: 4px; }
  .thread .rewrite { margin: 6px 0 0; font-size: 12px; line-height: 1.5;
    border-left: 2px solid var(--border); padding-left: 8px; overflow-wrap: anywhere; }
  .thread .rewrite .who { font-weight: 600; font-size: 11px; display: block; color: var(--muted-foreground); }
  .thread .rewrite del { color: var(--muted-foreground); }
  .thread .rewrite ins { text-decoration: none; background: var(--accent); }
  .panel { width: 300px; border-left: 1px solid var(--border); background: var(--background);
    padding: 14px; display: flex; flex-direction: column; gap: 10px; overflow-y: auto; }
  .panel h2 { font-size: 12px; margin: 0; color: var(--muted-foreground); font-weight: 600; }
  .thread { border: 1px solid var(--border); border-radius: var(--r-lg); padding: 10px;
    font-size: 12.5px; cursor: pointer; }
  .thread:hover { border-color: var(--border-strong); }
  .thread .head { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
  .thread .num { width: 17px; height: 17px; border-radius: 50%; background: var(--pending);
    color: #2a1800; font-size: 10px; font-weight: 700; display: grid; place-items: center; flex: none; }
  .thread.working .num { background: var(--link); color: var(--badge-on-link); }
  .thread.resolved .num { background: var(--success); color: #fff; }
  .thread.dismissed .num { background: var(--faint); color: var(--badge-on-dismissed); }
  .thread .state { font-size: 11px; color: var(--muted-foreground); margin-left: auto; flex: none; }
  .thread .anchor-label { color: var(--muted-foreground); font-size: 11px; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; }
  .thread .screen-link { display: block; margin: 6px 0 0; padding: 0; border: 0; background: none;
    font: inherit; font-size: 12px; text-align: left; color: var(--link); cursor: pointer; }
  .thread .screen-link:hover { text-decoration: underline; }
  .thread .msg { margin: 4px 0 0; }
  .thread .msg.agent { color: var(--muted-foreground); border-left: 2px solid var(--border);
    padding-left: 8px; margin-top: 8px; }
  .thread .msg .who { font-weight: 600; font-size: 11px; display: block; color: var(--muted-foreground); }
  .thread .draft-del, .thread .reopen-btn { margin-left: 6px; background: none; border: none;
    cursor: pointer; color: var(--muted-foreground); font-size: 12px; padding: 3px 4px;
    min-width: 24px; min-height: 24px; flex: none; }
  .thread .draft-del:hover, .thread .reopen-btn:hover { color: var(--foreground); }

  .panel .empty { color: var(--muted-foreground); font-size: 12.5px; padding: 20px 4px; text-align: center; }
  .submit-bar { display: none; align-items: center; gap: 8px; }
  .submit-bar.show { display: flex; }
  .submit-bar .btn { white-space: nowrap; }
  .submit-bar .btn-primary { flex: 1; min-width: 0; }
  .batch-status { display: none; align-items: center; gap: 8px; font-size: 12.5px;
    color: var(--muted-foreground); background: var(--surface-warm);
    border-radius: var(--r-md); padding: 8px 10px; }
  .batch-status.show { display: flex; }
  .batch-status.manual { border-left: 3px solid var(--pending); }
  .batch-status.error { border-left: 3px solid var(--coral); }
  .batch-status .spin { width: 12px; height: 12px; border-radius: 50%; flex: none;
    border: 2px solid var(--link); border-top-color: transparent;
    animation: spin .8s linear infinite; }
  .batch-status.static .spin { display: none; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .watch-dot { animation: none; }
    .batch-status .spin { display: none; }
    .mode-toggle .knob, .mode-toggle .knob::after, .toast { transition: none; }
  }
  .toast { position: fixed; left: 50%; bottom: 70px; transform: translateX(-50%);
    background: var(--foreground); color: var(--background); font-size: 12.5px;
    border-radius: var(--r-full); padding: 8px 16px; z-index: 90;
    box-shadow: var(--shadow-lg); opacity: 0; transition: opacity .25s; pointer-events: none; }
  .toast.show { opacity: 1; }
  .notice { position: fixed; top: 56px; left: 50%; transform: translateX(-50%);
    background: var(--card); border-radius: var(--r-lg); box-shadow: var(--shadow-lg);
    padding: 10px 14px; z-index: 70; display: none; align-items: center; gap: 10px;
    font-size: 12.5px; max-width: min(480px, calc(100vw - 24px)); }
  .notice.show { display: flex; }
  .ended { position: fixed; inset: 0; background: var(--surface-warm); z-index: 100;
    display: none; place-items: center; text-align: center; }
  .ended.show { display: grid; overflow-y: auto; }
  .ended .popover.show { position: static; width: 100%; max-height: none !important; text-align: left; box-shadow: none; }
  .ended .box { max-width: 420px; padding: 24px; }
  .ended h3 { font-size: 16px; margin: 12px 0 8px; }
  .ended p { font-size: 13px; color: var(--muted-foreground); margin: 0 0 16px; }
  /* The command carries a full path, so it gets its own block and breaks on
     any character rather than fragmenting the sentence across lines. */
  .ended code { display: block; margin-top: 10px; text-align: left;
    background: var(--accent); border-radius: var(--r-sm); padding: 8px 10px;
    font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
  @media (max-width: 860px) {
    .layout { display: block; height: auto; }
    .doc-wrap { height: calc(100vh - 46px - min(42vh, 340px)); }
    .panel { position: fixed; left: 0; right: 0; bottom: 0; width: auto;
      height: min(42vh, 340px); overflow-y: auto;
      border-left: none; border-top: 1px solid var(--border);
      box-shadow: var(--shadow-lg); z-index: 55; border-radius: 12px 12px 0 0; }
    .local-badge, .watch-label { display: none; }
    .mode-toggle { right: 20px; bottom: calc(min(42vh, 340px) + 14px); }
    .toast { bottom: calc(min(42vh, 340px) + 60px); }
  }
</style>
</head>
<body class="annotate">
<header class="topbar">
  <div class="brand">as</div>
  <span class="file-name"><span class="file-stem">${escapeHtml(stem)}</span><span class="file-extension">${escapeHtml(extension)}</span></span>
  <span class="local-badge" data-msg="preview.localBadge" aria-hidden="true"></span>
  <span id="watchStatus" role="status" style="font-size:12px;color:var(--muted-foreground)"><span class="watch-dot" aria-hidden="true"></span><span class="watch-label" data-msg="preview.watching"></span></span>
  <div class="spacer"></div>
  <button class="btn btn-primary" id="shareBtn" data-msg="preview.share"></button>
</header>
<div class="layout">
  <div class="doc-wrap">
    <iframe id="artifactFrame" sandbox="allow-scripts" referrerpolicy="no-referrer" src="/artifact" title="${escapeHtml(fileName)}"></iframe>
  </div>
  <aside class="panel">
    <p data-msg="preview.isolationNotice" style="font-size:12px;color:var(--muted-foreground);margin:0"></p>
    ${isMarkdown ? '' : `<label class="canvas-control"><span data-msg="preview.canvasLabel"></span> <select id="canvasBackground" aria-describedby="canvasHelp"><option value="light" data-msg="preview.canvasLight"></option><option value="dark" data-msg="preview.canvasDark"></option></select></label><p class="canvas-control" id="canvasHelp" data-msg="preview.canvasHelp"></p>`}
    <h2 data-msg="preview.panelTitle"></h2>
    <div id="operationError" role="alert"></div>
    <div class="submit-bar" id="submitBar">
      <button class="btn btn-primary" id="submitBtn" aria-describedby="batchStatus"></button>
      <button class="btn" id="discardAll" data-msg="preview.discardDrafts"></button>
    </div>
    <div class="batch-status" id="batchStatus" role="status" aria-live="polite" aria-atomic="true">
      <span class="spin" aria-hidden="true"></span>
      <span id="batchText"></span>
    </div>
    <div class="empty" id="panelEmpty" data-msg="preview.emptyHint"></div>
    <div id="threads"></div>
  </aside>
</div>
<button type="button" class="mode-toggle" id="modeToggle" role="switch" aria-checked="true">
  <span class="knob"></span>
  <span id="modeLabel" data-msg="preview.annotateMode"></span>
  <span class="count" id="pendingCount">0</span>
</button>
<div class="mode-hint" id="modeHint" data-msg="preview.modeHint"></div>
<div class="popover" id="popover">
  <div class="target-label" id="popTarget"></div>
  <div class="inline-hint" id="popInlineHint" data-msg="preview.inlineHint"></div>
  <label for="popText" id="popTextLabel" data-msg="preview.editorLabel"></label>
  <textarea id="popText" rows="2" aria-describedby="popTarget popStatus"></textarea>
  <div class="rewrite-field">
    <label for="popRewrite" data-msg="preview.rewriteLabel"></label>
    <textarea id="popRewrite" rows="3" maxlength="16000" aria-describedby="popTarget popStatus"></textarea>
  </div>
  <div id="popStatus" role="status"></div>
  <div id="popError" role="alert"></div>
  <div class="row">
    <button class="btn" id="popCancel" data-msg="preview.cancel"></button>
    <button class="btn btn-primary" id="popAdd" data-msg="preview.add"></button>
  </div>
</div>
<div class="toast" id="toast" role="status" aria-live="polite" aria-atomic="true"></div>
<div class="notice" id="orphanNotice">
  <span id="orphanText"></span>
  <button class="btn" id="orphanDiscard" data-msg="preview.orphanDiscard"></button>
  <button class="btn" id="orphanKeep" data-msg="preview.orphanKeep"></button>
</div>
<div class="ended" id="endedScreen">
  <div class="box">
    <div class="brand" style="margin:0 auto">as</div>
    <h3 data-msg="preview.ended.title"></h3>
    <p id="endedBody"></p>
  </div>
</div>
<script>
${PREVIEW_SHELL_CLIENT_SCRIPT}
${PREVIEW_SHELL_CLIENT_GLOBAL}.start(${config});
</script>
</body>
</html>`
}
