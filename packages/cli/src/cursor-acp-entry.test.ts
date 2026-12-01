import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { afterEach, test } from 'vitest'

const entry = join(import.meta.dirname, '..', 'dist', 'cursor-acp-entry.js')
const roots: string[] = []
const children: ChildProcess[] = []

afterEach(async () => {
  // The wrapper spawns the preview server and the ACP agent as its own
  // children, and only its SIGTERM handler stops them. SIGKILL skipped that
  // handler, so a test that failed before its own teardown left a preview
  // server holding a port and a session record for the rest of the run. Ask
  // for the graceful stop first and wait for it, with SIGKILL as the backstop.
  for (const child of children.splice(0)) {
    if (child.exitCode !== null) continue
    child.kill('SIGTERM')
    const stopped = await exited(child, 2000)
    if (stopped) continue
    child.kill('SIGKILL')
    await exited(child, 2000)
  }
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true })
})

function exited(child: ChildProcess, budgetMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve(true)
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), budgetMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

async function start(
  root: string,
  fixture: string,
  log: string,
  extraEnv: NodeJS.ProcessEnv = {},
  detached = false,
): Promise<{ child: ChildProcess; ready: any }> {
  const child = spawn(
    process.execPath,
    [entry, fixture, '--no-open', '--json'],
    {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}`,
        ARTIFACTSHARE_CONFIG_HOME: join(root, 'config'),
        ARTIFACTSHARE_DISABLE_NATIVE_TOKEN_STORE: '1',
        FAKE_ACP_LOG: log,
        CODEX_THREAD_ID: '',
        CODEX_SESSION_ID: '',
        CLAUDE_CODE_SESSION_ID: '',
        CURSOR_AGENT: '',
        ...extraEnv,
      },
      detached,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  children.push(child)
  // A failed launch is only diagnosable with the wrapper's own output.
  let diagnostics = ''
  child.stderr!.on('data', (chunk) => {
    diagnostics += String(chunk)
  })
  const ready = await new Promise<any>((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(
      () => reject(new Error('Cursor preview did not start.')),
      10_000,
    )
    child.stdout!.on('data', (chunk) => {
      buffer += String(chunk)
      const line = buffer
        .split('\n')
        .find((candidate) => candidate.trim().startsWith('{'))
      if (!line) return
      clearTimeout(timer)
      resolve(JSON.parse(line).data)
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(
        new Error(
          `Cursor preview exited ${code}. ${basename(fixture)} ${diagnostics.slice(-1000)}`,
        ),
      )
    })
  })
  return { child, ready }
}

test('managed Cursor launcher creates then loads the workspace ACP session', async () => {
  const root = mkdtempSync(join(tmpdir(), 'as-cursor-acp-'))
  roots.push(root)
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const log = join(root, 'acp.log')
  const agent = join(bin, 'agent')
  writeFileSync(
    agent,
    `#!/usr/bin/env node
const fs = require('node:fs'); const readline = require('node:readline');
const log = process.env.FAKE_ACP_LOG; const rl = readline.createInterface({input:process.stdin}); let promptId;
// The test kills this process to crash the agent at a point it controls.
if(process.env.FAKE_PID_FILE) fs.writeFileSync(process.env.FAKE_PID_FILE, String(process.pid));
rl.on('line', line => { const m=JSON.parse(line); fs.appendFileSync(log,line+'\\n');
if(m.id===998&&!m.method){ process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:999,method:'session/request_permission',params:{toolCall:{title:'Edit report'},options:[{optionId:'allow-always',kind:'allow_always'},{optionId:'allow-once',kind:'allow_once'},{optionId:'reject-once',kind:'reject_once'}]}})+'\\n'); return; }
if(m.id===999&&!m.method){ process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:997,method:'cursor/update_todos',params:{toolCallId:'todos-1'}})+'\\n'); process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'cursor-session-1'}})+'\\n'); process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:promptId,result:{stopReason:'end_turn'}})+'\\n'); return; }
if(m.id===997&&!m.method)return;
if(!m.id)return; let result={}; if(m.method==='initialize') result={protocolVersion:1};
if(m.method==='authenticate') result={}; if(m.method==='session/new') result={sessionId:'cursor-session-1'};
if(m.method==='session/load'&&process.env.FAKE_FAIL_LOAD==='1'){ process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{message:'missing session'}})+'\\n'); return; }
if(m.method==='session/load') result={};
if(m.method==='session/prompt'&&process.env.FAKE_PROMPT_ERROR==='1'){ if(process.env.FAKE_UNRELATED_UPDATE==='1') process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:'cursor-session-1',update:{sessionUpdate:'available_commands_update',availableCommands:[]}}})+'\\n'); setTimeout(()=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{message:'prompt failed'}})+'\\n'),50); return; }
if(m.method==='session/prompt'){ promptId=m.id; if(process.env.FAKE_HOLD_PROMPT==='1') return; process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:998,method:'cursor/ask_question',params:{questions:[{prompt:'Choose unseen option'}]}})+'\\n'); return; }
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n'); });
`,
    { mode: 0o755 },
  )
  chmodSync(agent, 0o755)
  const fixture = join(root, 'report.html')
  writeFileSync(fixture, '<h1>Cursor preview</h1>')

  const freshLock = join(
    root,
    'config',
    'previews',
    'cursor-acp',
    `${createHash('sha256').update(realpathSync(root)).digest('hex')}.json.lock`,
  )
  mkdirSync(join(root, 'config', 'previews', 'cursor-acp'), {
    recursive: true,
  })
  writeFileSync(freshLock, '')
  await assert.rejects(start(root, fixture, log), /Cursor preview exited 1/)
  rmSync(freshLock, { force: true })

  const first = await start(root, fixture, log, {
    CODEX_THREAD_ID: '123e4567-e89b-42d3-a456-426614174000',
    CLAUDE_CODE_SESSION_ID: 'ambient-claude-session',
  })
  assert.equal(first.ready.agent.transport, 'acp_managed')
  const concurrentFixture = join(root, 'concurrent.html')
  writeFileSync(concurrentFixture, '<h1>Concurrent preview</h1>')
  await assert.rejects(
    start(root, concurrentFixture, log),
    /Cursor preview exited 1/,
  )
  const headers = {
    'content-type': 'application/json',
    'x-artifactshare-preview': '1',
  }
  await fetch(`${first.ready.url}api/annotations`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      anchor: { kind: 'artifact' },
      comment: 'Only preview next may fetch this comment.',
    }),
  })
  const submitted = await fetch(`${first.ready.url}api/annotations/submit`, {
    method: 'POST',
    headers,
    body: '{}',
  })
  assert.equal(submitted.status, 200)
  assert.equal((await submitted.json()).agent.state, 'queued')
  const afterPrompt = readFileSync(log, 'utf8')
  assert.equal(afterPrompt.includes(fixture), true)
  assert.equal(
    afterPrompt.includes('Only preview next may fetch this comment.'),
    false,
  )
  const permission = afterPrompt
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .find((message) => message.id === 999 && !message.method)
  assert.equal(permission.result.outcome.optionId, 'reject-once')
  const question = afterPrompt
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .find((message) => message.id === 998 && !message.method)
  assert.equal(question.result.outcome.outcome, 'cancelled')
  // test-wait: elapsed-time — the unsupported reply is written to the log after the cancelled one.
  await new Promise((resolve) => setTimeout(resolve, 50))
  const unsupported = readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .find((message) => message.id === 997 && !message.method)
  assert.equal(unsupported.error.code, -32601)
  first.child.kill('SIGTERM')
  await new Promise((resolve) => first.child.once('exit', resolve))

  const second = await start(root, fixture, log)
  assert.equal(second.ready.agent.transport, 'acp_managed')
  const methods = readFileSync(log, 'utf8')
  assert.match(methods, /session\/new/)
  assert.match(methods, /session\/load/)

  second.child.kill('SIGTERM')
  await new Promise((resolve) => second.child.once('exit', resolve))
  const recovered = await start(root, fixture, log, { FAKE_FAIL_LOAD: '1' })
  assert.equal(recovered.ready.agent.transport, 'acp_managed')
  const recoveredMethods = readFileSync(log, 'utf8')
  assert.equal(
    (recoveredMethods.match(/"method":"session\/new"/g) ?? []).length,
    2,
  )

  recovered.child.kill('SIGTERM')
  await new Promise((resolve) => recovered.child.once('exit', resolve))
  const failedFixture = join(root, 'failed.html')
  writeFileSync(failedFixture, '<h1>Failed prompt</h1>')
  const failed = await start(root, failedFixture, log, {
    FAKE_PROMPT_ERROR: '1',
    FAKE_UNRELATED_UPDATE: '1',
  })
  await fetch(`${failed.ready.url}api/annotations`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ anchor: { kind: 'artifact' }, comment: 'saved' }),
  })
  const failedSubmit = await fetch(
    `${failed.ready.url}api/annotations/submit`,
    { method: 'POST', headers, body: '{}' },
  )
  assert.equal((await failedSubmit.json()).agent.state, 'failed')

  failed.child.kill('SIGTERM')
  await new Promise((resolve) => failed.child.once('exit', resolve))

  const heldFixture = join(root, 'held.html')
  writeFileSync(heldFixture, '<h1>Held prompt</h1>')
  const held = await start(root, heldFixture, log, { FAKE_HOLD_PROMPT: '1' })
  const heldSession = JSON.parse(
    readFileSync(
      join(root, 'config', 'previews', `${held.ready.session}.json`),
      'utf8',
    ),
  )
  const heldTarget = JSON.parse(heldSession.agent_notification.target)
  const heldHeaders = {
    authorization: `Bearer ${heldTarget.token}`,
    'content-type': 'application/json',
  }
  for (const body of [
    '{',
    JSON.stringify({
      event: 'preview.batch_ready',
      preview_session_id: 'not-a-preview-session',
      batch_id: 'rejected-1',
    }),
    JSON.stringify({
      event: 'preview.batch_ready',
      preview_session_id: held.ready.session,
      batch_id: 'rejected 1',
    }),
  ]) {
    const malformed = await fetch(heldTarget.endpoint, {
      method: 'POST',
      headers: heldHeaders,
      body,
    })
    assert.equal(malformed.status, 400, body)
  }
  const heldAbort = new AbortController()
  const heldRequest = fetch(heldTarget.endpoint, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${heldTarget.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      event: 'preview.batch_ready',
      preview_session_id: held.ready.session,
      batch_id: 'held-1',
    }),
    signal: heldAbort.signal,
  }).catch(() => null)
  // test-wait: elapsed-time — the held request must be in flight before the competing one.
  await new Promise((resolve) => setTimeout(resolve, 50))
  const rejectedConcurrent = await fetch(heldTarget.endpoint, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${heldTarget.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      event: 'preview.batch_ready',
      preview_session_id: held.ready.session,
      batch_id: 'held-2',
    }),
  })
  assert.equal(rejectedConcurrent.status, 409)
  heldAbort.abort()
  await heldRequest
  held.child.kill('SIGTERM')
  await new Promise((resolve) => held.child.once('exit', resolve))

  const interruptedFixture = join(root, 'interrupted.html')
  writeFileSync(interruptedFixture, '<h1>Interrupted preview</h1>')
  const interrupted = await start(root, interruptedFixture, log, {}, true)
  process.kill(-interrupted.child.pid!, 'SIGINT')
  const interruptedCode = await new Promise((resolve) =>
    interrupted.child.once('exit', resolve),
  )
  assert.equal(interruptedCode, 130)
  assert.equal(
    existsSync(
      join(root, 'config', 'previews', `${interrupted.ready.session}.json`),
    ),
    false,
  )

  const targetedFixture = join(root, 'targeted-interrupt.html')
  writeFileSync(targetedFixture, '<h1>Targeted interrupt</h1>')
  const targeted = await start(root, targetedFixture, log)
  targeted.child.kill('SIGINT')
  const targetedCode = await new Promise((resolve) =>
    targeted.child.once('exit', resolve),
  )
  assert.equal(targetedCode, 130)
  assert.equal(
    existsSync(
      join(root, 'config', 'previews', `${targeted.ready.session}.json`),
    ),
    false,
  )

  const crashedFixture = join(root, 'crashed.html')
  writeFileSync(crashedFixture, '<h1>Crashed ACP</h1>')
  const agentPidPath = join(root, 'agent.pid')
  const crashed = await start(root, crashedFixture, log, {
    FAKE_PID_FILE: agentPidPath,
  })
  // Crash the agent once the preview has reported itself ready, so the
  // wrapper's classification is observed instead of a race with its startup.
  process.kill(
    Number.parseInt(readFileSync(agentPidPath, 'utf8'), 10),
    'SIGKILL',
  )
  const crashCode = await new Promise((resolve) =>
    crashed.child.once('exit', resolve),
  )
  assert.equal(crashCode, 1)
})

test('Cursor entry rejects old Node before loading its body or creating state', () => {
  const root = mkdtempSync(join(tmpdir(), 'artifactshare-cursor-runtime-'))
  roots.push(root)
  const preload = join(root, 'preload.mjs')
  const config = join(root, 'config')
  for (const version of ['20.19.0', '22.18.0']) {
    writeFileSync(
      preload,
      `
      import assert from 'node:assert/strict';
      import { registerHooks } from 'node:module';
      import { basename } from 'node:path';
      function isCursorBody(specifier, context) {
        const filename = basename(specifier);
        return Boolean(context.parentURL) && filename !== 'cursor-acp-entry.js' && /^cursor-acp[.-]/.test(filename);
      }
      const dist = '/tmp/release-cursor-acp-0.19.0/packages/cli/dist';
      const parent = { parentURL: 'file://' + dist + '/cursor-acp-entry.js' };
      assert.equal(isCursorBody(dist + '/cursor-acp-entry.js', {}), false);
      for (const specifier of [dist + '/cursor-acp-entry.js', dist + '/runtime.js', dist + '/index.js']) {
        assert.equal(isCursorBody(specifier, parent), false, specifier);
      }
      for (const specifier of ['./cursor-acp.js', 'cursor-acp.js', 'cursor-acp-testchunk.js', dist + '/cursor-acp.js', dist + '/cursor-acp-testchunk.js']) {
        assert.equal(isCursorBody(specifier, parent), true, specifier);
      }
      Object.defineProperty(process.versions, 'node', { value: '${version}' });
      registerHooks({ resolve(specifier, context, next) {
        if (isCursorBody(specifier, context)) {
          throw new Error('Cursor body loaded before runtime gate');
        }
        return next(specifier, context);
      }});
    `,
    )
    const result = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(preload).href, entry, 'report.md', '--json'],
      {
        encoding: 'utf8',
        cwd: root,
        env: { ...process.env, ARTIFACTSHARE_CONFIG_HOME: config },
        timeout: 10_000,
      },
    )
    assert.equal(result.status, 1, result.stderr)
    assert.equal(result.stdout, '')
    const payload = JSON.parse(result.stderr)
    assert.equal(payload.schema_version, 2)
    assert.equal(payload.ok, false)
    assert.equal(payload.error.code, 'unsupported_node_version')
    assert.equal(payload.error.details.current_version, version)
    assert.equal(payload.error.details.required_version, '22.19.0')
    assert.equal(payload.error.agent_recoverable, false)
    assert.equal(payload.error.requires_human, true)
    assert.equal(payload.error.recovery.kind, 'ask_human')
    assert.equal(existsSync(config), false)
  }
})
