import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { parseSync } from 'oxc-parser'

const QUIRK_VENDORS = [
  'better-auth',
  'chromium',
  'd1',
  'firefox',
  'github',
  'google',
  'gtag',
  'kysely',
  'macos',
  'mermaid',
  'node',
  'pdfjs',
  'playwright',
  'radix',
  'react',
  'react-router',
  'resend',
  'safari',
  'slack',
  'sqlite',
  'stripe',
  'vite',
  'webkit',
  'windows',
  'workerd',
  'wrangler',
]

const CALLS = {
  effect: new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect']),
  timer: new Set([
    'setTimeout',
    'setInterval',
    'setImmediate',
    'requestAnimationFrame',
    'requestIdleCallback',
    'queueMicrotask',
  ]),
}
const CALL_MODULES = {
  effect: new Set(['react']),
  timer: new Set([
    'node:timers',
    'node:timers/promises',
    'timers',
    'timers/promises',
  ]),
}
const TEMPLATE_TIMER = new RegExp(
  `\\b(${[...CALLS.timer].join('|')})\\s*\\(`,
  'g',
)
const TEMPLATE_COMMENT =
  /^\s*\/\/(?![a-z0-9-]+(?:\.[a-z0-9-]+)+(?=[/:?#'"]|\s*$))/i
const SCRIPT_ELEMENT = /<script\b[^>]*>([\s\S]*?)(?=<\/script>|$)/gi
const ESCAPES = { n: '\n', r: '\r', t: '\t' }
const BINDING_KEYS = new Set(['id', 'params', 'param', 'label', 'exported'])
const BINDING_PARENTS = new Set(['ArrayPattern', 'RestElement'])
const SKIPPED_NODES = new Set([
  'ImportDeclaration',
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
  'TSDeclareFunction',
])
const SKIPPED_KEYS = new Set([
  'typeAnnotation',
  'returnType',
  'typeParameters',
  'typeArguments',
  'superTypeArguments',
  'implements',
])
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/
const TAG_LINES = 3
const CODE_FILE = /\.[cm]?[jt]sx?$/
const SCANNED_ROOT = /^(?:apps|packages|scripts)\//
const NOT_PRODUCT =
  /(?:^|\/)(?:test|tests|__tests__|d1-tests|integration|fixtures)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|\.generated\.|\.d\.[cm]?ts$/
const SCRIPT_DIRECTORY = /(?:^|\/)scripts\//
const WEB_TEST_FILE = /^apps\/web\/.*\.(?:test|spec)\.[cm]?[jt]sx?$/
const MOCK_CALLS = new Set(['mock', 'doMock'])
const PER_FILE_RULES = new Set(['mock'])
const INTERNAL_MODULE = /^(?:~\/|\.\.?\/|@artifactshare\/ui\/)/
const HOOKS_DIRECTORY = 'apps/web/app/hooks'

const DIRECTIVES = [
  {
    pattern: /^oxlint-(?:disable|enable)(?:-next-line|-line)?(?:\s|$)/,
    reason: /\s--\s+\S/,
    fix: 'end it with ` -- <reason>`',
  },
  {
    pattern: /^react-doctor-disable(?:-next-line|-line)?(?:\s|$)/,
    reason: /\s--\s+\S/,
    fix: 'end it with ` -- <reason>`',
  },
  {
    pattern: /^@ts-expect-error(?:\s|$)/,
    reason: /^@ts-expect-error\s+\S/,
    fix: 'follow it with the reason',
  },
  { pattern: /^\/\s*<reference\s/ },
  { pattern: /^@vite-ignore$/ },
]
const TAG = /^(?:quirk\(|compat:|invariant:|agent-allow\()/
const ALLOW = /^agent-allow\(([^)]*)\):?\s*(.*)$/s
const QUIRK = /^quirk\(([^)]*)\):?\s*(.*)$/s
const INVARIANT_TEST = /\(test:\s*([^\s)]+)\s*\)/
const JSDOC_TYPE =
  /^@(?:type|param|returns?|typedef|template|satisfies|import|property|callback|overload|this|enum|implements|extends)\b/
const JS_FILE = /\.[cm]?jsx?$/

const FIXES = {
  effect: (hooks) =>
    `compute the value during render, or do the work in the event handler that causes it. For a subscription, listener, observer or fetcher result, call a named hook from ${HOOKS_DIRECTORY}${hooks.length ? ` (${hooks.join(', ')})` : ''}, or add one there that replaces the effects it absorbs. If the effect must stay, put // agent-allow(effect): <reason> on the line above it`,
  timer: (hooks) =>
    `wait for an observed condition instead of a delay: an event or an acknowledgment message for frame and network ordering, a ref callback or flushSync for render, AbortSignal.timeout(ms) for a deadline, or a named hook from ${HOOKS_DIRECTORY}${hooks.includes('useCopyState') ? ' such as useCopyState for a reset after a delay' : ''}. If the timer must stay, put // agent-allow(timer): <reason> on the line above it`,
  mock: () =>
    `test through the module's real collaborators: use createMigratedInMemoryDb from ~/test/sqlite-fixture for the database, and mock only an external boundary (cloudflare:workers, a vendor SDK, fetch). The count is vi.mock and vi.doMock calls on an app module (~/, @artifactshare/ui/ or a relative path) in apps/web tests. It is compared per file, a file absent from the base counts from 0, and a file keeps its count across a rename, so removing mocks from one test file never pays for new ones in another`,
  comment: () =>
    `put the reason in a name, a type, a test, or the PR body. The count is comment lines, so growing a comment fails too. JSDoc types in a .js file do not count, and neither does a comment of at most ${TAG_LINES} lines that starts with a tool directive with a reason (oxlint-disable-next-line <rule> -- <reason>, react-doctor-disable-next-line <rule> -- <reason>, @ts-expect-error <reason>), /// <reference>, @vite-ignore, quirk(<vendor>): about the behavior of ${QUIRK_VENDORS.join(', ')}, compat: about a shipped CLI or wire format, or invariant: <what holds> (test: <path of a tracked test file>). If the comment must stay, start it with agent-allow(comment): <reason>`,
}

class RatchetError extends Error {}

function rulesFor(path) {
  if (WEB_TEST_FILE.test(path)) return ['mock']
  if (
    !CODE_FILE.test(path) ||
    !SCANNED_ROOT.test(path) ||
    NOT_PRODUCT.test(path)
  )
    return []
  return SCRIPT_DIRECTORY.test(path)
    ? ['comment']
    : ['effect', 'timer', 'comment']
}

function isFile(path) {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
}

function lineStarts(source) {
  const starts = [0]
  for (let index = 0; index < source.length; index++)
    if (source.charCodeAt(index) === 10) starts.push(index + 1)
  return starts
}

function lineOf(starts, offset) {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (starts[middle] <= offset) low = middle
    else high = middle - 1
  }
  return low + 1
}

function importedCalls(program) {
  const names = new Map()
  for (const node of program.body) {
    if (node.type !== 'ImportDeclaration' || node.importKind === 'type')
      continue
    const rule = Object.keys(CALL_MODULES).find((name) =>
      CALL_MODULES[name].has(node.source.value),
    )
    if (!rule) continue
    for (const specifier of node.specifiers) {
      if (specifier.type !== 'ImportSpecifier') continue
      const imported = specifier.imported.name ?? specifier.imported.value
      if (CALLS[rule].has(imported)) names.set(specifier.local.name, imported)
    }
  }
  return names
}

function memberName({ computed, property }) {
  if (!computed) return property.name
  if (property.type === 'Literal') return property.value
  return property.type === 'TemplateLiteral' &&
    property.expressions.length === 0
    ? property.quasis[0].value.cooked
    : null
}

function referenceName(node, parent, key, grand, imports) {
  if (parent?.type === 'UnaryExpression' && parent.operator === 'typeof')
    return null
  if (node.type === 'MemberExpression') return memberName(node)
  if (node.type !== 'Identifier') return null
  if (
    parent.type === 'MemberExpression' &&
    key === 'property' &&
    !parent.computed
  )
    return null
  if (parent.type === 'Property' && grand?.type === 'ObjectPattern')
    return key === 'key' && !parent.computed ? node.name : null
  if (
    key === 'key' ||
    BINDING_KEYS.has(key) ||
    BINDING_PARENTS.has(parent.type) ||
    (parent.type === 'AssignmentPattern' && key === 'left')
  )
    return null
  return imports.get(node.name) ?? node.name
}

function walk(node, visit, parent = null, key = null, grand = null) {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit, parent, key, grand)
    return
  }
  if (typeof node?.type !== 'string' || SKIPPED_NODES.has(node.type)) return
  visit(node, parent, key, grand)
  for (const [name, child] of Object.entries(node))
    if (child && typeof child === 'object' && !SKIPPED_KEYS.has(name))
      walk(child, visit, node, name, parent)
}

function internalMock(node) {
  if (
    node.type !== 'CallExpression' ||
    node.callee.type !== 'MemberExpression' ||
    node.callee.object.type !== 'Identifier' ||
    node.callee.object.name !== 'vi' ||
    !MOCK_CALLS.has(memberName(node.callee))
  )
    return null
  const [target] = node.arguments
  const specifier =
    target?.type === 'Literal' && typeof target.value === 'string'
      ? target.value
      : target?.type === 'TemplateLiteral' && target.expressions.length === 0
        ? target.quasis[0].value.cooked
        : null
  return specifier !== null && INTERNAL_MODULE.test(specifier)
    ? `vi.${memberName(node.callee)}('${specifier}')`
    : null
}

function directive(text) {
  return DIRECTIVES.find(({ pattern }) => pattern.test(text))
}

function blockText(comment) {
  return comment.type === 'Line'
    ? comment.value.trim()
    : comment.value
        .split('\n')
        .map((line) => line.replace(/^\s*\*?\s?/, '').trim())
        .filter(Boolean)
        .join('\n')
}

function groupComments(comments, source) {
  const blocks = []
  let open = null
  for (const comment of comments) {
    const text = comment.text
    const single = comment.type === 'Block' || directive(text)
    const joins =
      open &&
      !single &&
      !TAG.test(text) &&
      comment.line === open.endLine + 1 &&
      /^\s*$/.test(source.slice(open.end, comment.start))
    if (joins) {
      open.text += `\n${text}`
      open.endLine = comment.endLine
      open.end = comment.end
      continue
    }
    open = { ...comment }
    blocks.push(open)
    if (single) open = null
  }
  return blocks
}

function templateText(source, quasis) {
  let text = ''
  for (const [index, quasi] of quasis.entries()) {
    const end = quasi.end - (quasi.tail ? 1 : 2)
    text += source.slice(quasi.start + 1, end)
    if (!quasi.tail) text += '_'.repeat(quasis[index + 1].start + 1 - end)
  }
  return text
}

function cook(raw) {
  let text = ''
  const offsets = []
  for (let index = 0; index < raw.length; index++) {
    offsets.push(index)
    if (raw[index] !== '\\') {
      text += raw[index]
      continue
    }
    const next = raw[++index] ?? ''
    text += ESCAPES[next] ?? next
  }
  offsets.push(raw.length)
  return { text, offsets }
}

function scriptTokens(text) {
  const comments = []
  let code = ''
  let index = 0
  const skip = (stop) => {
    code += text.slice(index, stop).replace(/[^\n]/g, ' ')
    index = stop
  }
  while (index < text.length) {
    const pair = text.slice(index, index + 2)
    if (pair === '//' || pair === '/*') {
      const close =
        pair === '//' ? text.indexOf('\n', index) : text.indexOf('*/', index)
      const stop = close === -1 ? text.length : close + (pair === '/*' ? 2 : 0)
      comments.push({
        type: pair === '//' ? 'Line' : 'Block',
        value: text.slice(index + 2, close === -1 ? text.length : close),
        start: index,
        end: stop,
      })
      skip(stop)
      continue
    }
    const quote = text[index]
    if (quote === "'" || quote === '"' || quote === '`') {
      let stop = index + 1
      while (
        stop < text.length &&
        text[stop] !== quote &&
        (quote === '`' || text[stop] !== '\n')
      )
        stop += text[stop] === '\\' ? 2 : 1
      skip(Math.min(stop + 1, text.length))
      continue
    }
    const step = quote === '\\' ? 2 : 1
    code += text.slice(index, index + step)
    index += step
  }
  return { comments, code }
}

function templateParts(source, quasis, starts) {
  const comments = []
  const timers = []
  const base = quasis[0].start + 1
  const text = templateText(source, quasis)
  const scripts = [...text.matchAll(SCRIPT_ELEMENT)].map((match) => {
    const start = match.index + match[0].indexOf('>') + 1
    return { start, end: start + match[1].length }
  })
  const timersIn = (code, at) => {
    for (const match of code.matchAll(TEMPLATE_TIMER))
      timers.push({ line: lineOf(starts, at(match.index)), label: match[1] })
  }
  let outside = 0
  for (const region of [...scripts, { start: text.length, end: text.length }]) {
    let lineStart = outside
    for (const segment of text.slice(outside, region.start).split('\n')) {
      const at = base + lineStart
      const lineBegins = lineStart > 0 && text[lineStart - 1] === '\n'
      lineStart += segment.length + 1
      if (lineBegins && TEMPLATE_COMMENT.test(segment)) {
        const line = lineOf(starts, at)
        comments.push({
          type: 'Line',
          text: segment.trim().slice(2).trim(),
          line,
          endLine: line,
          start: at,
          end: at + segment.length,
        })
        continue
      }
      timersIn(segment, (offset) => at + offset)
    }
    outside = region.end
    const { text: script, offsets } = cook(text.slice(region.start, region.end))
    const at = (offset) => base + region.start + offsets[offset]
    const tokens = scriptTokens(script)
    for (const comment of tokens.comments) {
      const start = at(comment.start)
      const end = at(comment.end)
      comments.push({
        type: comment.type,
        text: blockText(comment),
        line: lineOf(starts, start),
        endLine: lineOf(starts, Math.max(start, end - 1)),
        start,
        end,
      })
    }
    timersIn(tokens.code, at)
  }
  return { comments, timers }
}

function lineCount(text) {
  return Math.max(1, text.split('\n').filter(Boolean).length)
}

function classify(block, path, exists) {
  if (
    block.type === 'Block' &&
    JS_FILE.test(path) &&
    block.text.split('\n').every((line) => JSDOC_TYPE.test(line))
  )
    return { allowed: true }
  const verdict = tagVerdict(block, exists)
  return (verdict.allowed || verdict.allow) && lineCount(block.text) > TAG_LINES
    ? { hint: `a tag covers a comment of at most ${TAG_LINES} lines` }
    : verdict
}

function tagVerdict(block, exists) {
  const allow = ALLOW.exec(block.text)
  if (allow) {
    const [, rule, reason] = allow
    if (!['effect', 'timer', 'comment'].includes(rule))
      return {
        hint: `agent-allow names effect, timer or comment, not "${rule}"`,
      }
    if (!reason.trim()) return { hint: 'agent-allow needs a reason' }
    return { allow: rule, reason: reason.trim().split('\n')[0] }
  }
  const tool = directive(block.text)
  if (tool)
    return !tool.reason || tool.reason.test(block.text)
      ? { allowed: true }
      : { hint: `directive without a reason; ${tool.fix}` }
  const quirk = QUIRK.exec(block.text)
  if (quirk) {
    if (!QUIRK_VENDORS.includes(quirk[1]))
      return { hint: `quirk vendor "${quirk[1]}" is not in the list` }
    return quirk[2].trim()
      ? { allowed: true }
      : { hint: 'quirk needs the behavior it works around' }
  }
  if (/^compat:\s*\S/.test(block.text)) return { allowed: true }
  if (block.text.startsWith('invariant:')) {
    const test = INVARIANT_TEST.exec(block.text)?.[1]
    if (!test) return { hint: 'invariant: needs (test: <path>)' }
    if (!TEST_FILE.test(test))
      return { hint: `invariant test ${test} is not a test file` }
    return exists(test)
      ? { allowed: true }
      : { hint: `invariant test ${test} is not a tracked file` }
  }
  return {}
}

function summary(text) {
  const first = text.split('\n')[0]
  return `"${first.length > 60 ? `${first.slice(0, 57)}...` : first}"`
}

function scan(source, path, exists) {
  const rules = rulesFor(path)
  const counts = { effect: [], timer: [], comment: [], mock: [], allowed: [] }
  if (rules.length === 0) return counts
  const parsed = parseSync(path, source)
  const starts = lineStarts(source)
  const calls = []
  const templateComments = []
  const imports = importedCalls(parsed.program)
  walk(parsed.program, (node, parent, key, grand) => {
    if (node.type === 'TemplateLiteral') {
      const { comments, timers } = templateParts(source, node.quasis, starts)
      templateComments.push(...comments)
      if (rules.includes('timer'))
        for (const timer of timers) calls.push({ rule: 'timer', ...timer })
      return
    }
    if (rules.includes('mock')) {
      const mocked = internalMock(node)
      if (mocked)
        counts.mock.push({ line: lineOf(starts, node.start), label: mocked })
      return
    }
    const name = referenceName(node, parent, key, grand, imports)
    for (const rule of ['effect', 'timer'])
      if (rules.includes(rule) && CALLS[rule].has(name))
        calls.push({ rule, line: lineOf(starts, node.start), label: name })
  })
  const comments = [
    ...parsed.comments.map((comment) => ({
      type: comment.type,
      text: blockText(comment),
      line: lineOf(starts, comment.start),
      endLine: lineOf(starts, comment.end),
      start: comment.start,
      end: comment.end,
    })),
    ...templateComments,
  ].sort((left, right) => left.start - right.start)
  if (!rules.includes('comment')) return counts
  const escapes = []
  for (const block of groupComments(comments, source)) {
    const verdict = classify(block, path, exists)
    if (verdict.allowed) continue
    if (verdict.allow === 'comment') {
      counts.allowed.push({
        rule: 'comment',
        line: block.line,
        reason: verdict.reason,
      })
      continue
    }
    if (verdict.allow) {
      escapes.push({ ...block, rule: verdict.allow, reason: verdict.reason })
      continue
    }
    counts.comment.push({
      line: block.line,
      endLine: block.endLine,
      lines: lineCount(block.text),
      label: summary(block.text),
      hint: verdict.hint,
    })
  }
  const used = new Set()
  for (const call of calls) {
    const escape = escapes.find(
      (candidate) =>
        candidate.rule === call.rule &&
        (candidate.endLine + 1 === call.line || candidate.line === call.line),
    )
    if (!escape) {
      counts[call.rule].push({ line: call.line, label: call.label })
      continue
    }
    used.add(escape)
    counts.allowed.push({
      rule: call.rule,
      line: call.line,
      reason: escape.reason,
    })
  }
  for (const escape of escapes)
    if (!used.has(escape))
      counts.comment.push({
        line: escape.line,
        endLine: escape.endLine,
        lines: lineCount(escape.text),
        label: summary(escape.text),
        hint: `agent-allow(${escape.rule}) is not on the line above a ${escape.rule} call`,
      })
  return counts
}

function git(root, args, options = {}) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 30,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...options,
  })
}

function readBlobs(root, specs) {
  if (specs.length === 0) return []
  const output = execFileSync('git', ['cat-file', '--batch'], {
    cwd: root,
    input: specs.map((spec) => `${spec}\n`).join(''),
    maxBuffer: 1 << 30,
  })
  const blobs = []
  let offset = 0
  for (const _ of specs) {
    const newline = output.indexOf(10, offset)
    const header = /^[0-9a-f]+ (\w+) (\d+)$/.exec(
      output.toString('utf8', offset, newline),
    )
    offset = newline + 1
    if (!header) {
      blobs.push(null)
      continue
    }
    const size = Number(header[2])
    blobs.push(
      header[1] === 'blob'
        ? output.toString('utf8', offset, offset + size)
        : null,
    )
    offset += size + 1
  }
  return blobs
}

function nameList(output) {
  return output.split('\0').filter(Boolean)
}

function changedPaths(root, base, head) {
  const fields = git(root, [
    '-c',
    'core.quotepath=off',
    'diff',
    '--name-status',
    '-M',
    '--no-relative',
    '-z',
    base,
    ...(head ? [head] : []),
    '--',
  ]).split('\0')
  const sources = new Map()
  let index = 0
  while (index < fields.length) {
    const status = fields[index++]
    if (!status) break
    const first = fields[index++]
    const copied = status.startsWith('C')
    const path = copied || status.startsWith('R') ? fields[index++] : first
    sources.set(path, status === 'A' || copied ? null : first)
  }
  return sources
}

function addedLines(root, base, head) {
  const added = new Map()
  let current = null
  let remaining = 0
  const diff = git(root, [
    '-c',
    'core.quotepath=off',
    'diff',
    '-U0',
    '-M',
    '--no-color',
    '--no-ext-diff',
    '--no-relative',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    base,
    ...(head ? [head] : []),
    '--',
  ])
  for (const line of diff.split('\n')) {
    if (remaining > 0) {
      if (!line.startsWith('\\')) remaining--
      continue
    }
    if (line.startsWith('+++ ')) {
      const name = line.slice(4).replace(/\t$/, '')
      current = name.startsWith('b/') ? new Set() : null
      if (current) added.set(name.slice(2), current)
      continue
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!hunk || !current) continue
    const removed = hunk[1] === undefined ? 1 : Number(hunk[1])
    const start = Number(hunk[2])
    const count = hunk[3] === undefined ? 1 : Number(hunk[3])
    for (let number = start; number < start + count; number++)
      current.add(number)
    remaining = removed + count
  }
  return added
}

function resolveBase(root, base, head, env) {
  const ci = /^(?:1|true)$/i.test(env.CI ?? '')
  const requested =
    base || env.AGENT_RATCHET_BASE || (ci ? null : 'origin/main')
  if (!requested)
    throw new RatchetError(
      'CI must name the base; set AGENT_RATCHET_BASE to the pull request base sha or the merge group base sha',
    )
  try {
    return git(root, [
      'merge-base',
      '--end-of-options',
      requested,
      head ?? 'HEAD',
    ]).trim()
  } catch {
    throw new RatchetError(
      `no merge base between ${requested} and ${head ?? 'HEAD'}; run git fetch origin main (git fetch --unshallow in a shallow clone), or pass --base <rev>`,
    )
  }
}

function namedHooks(root) {
  try {
    return readdirSync(join(root, HOOKS_DIRECTORY))
      .filter((name) => /^use-[a-z0-9-]+\.tsx?$/.test(name))
      .map((name) =>
        name
          .replace(/\.tsx?$/, '')
          .replace(/-([a-z0-9])/g, (_, letter) => letter.toUpperCase()),
      )
  } catch {
    return []
  }
}

function ratchet({ root, base, head, env = {} }) {
  if (head)
    try {
      git(root, [
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${head}^{commit}`,
      ])
    } catch {
      throw new RatchetError(`--head ${head} is not a commit in this clone`)
    }
  const mergeBase = resolveBase(root, base, head, env)
  const tracked = changedPaths(root, mergeBase, head)
  const untracked = head
    ? []
    : nameList(git(root, ['ls-files', '--others', '--exclude-standard', '-z']))
  const paths = [...new Set([...tracked.keys(), ...untracked])].filter(
    (path) => rulesFor(path).length > 0,
  )
  const baseSources = readBlobs(
    root,
    paths.map((path) => `${mergeBase}:${tracked.get(path) ?? path}`),
  )
  const headSources = head
    ? readBlobs(
        root,
        paths.map((path) => `${head}:${path}`),
      )
    : paths.map((path) =>
        isFile(join(root, path))
          ? readFileSync(join(root, path), 'utf8')
          : null,
      )
  const inBase = (path) => readBlobs(root, [`${mergeBase}:${path}`])[0] !== null
  const untrackedSet = new Set(untracked)
  const indexed = head
    ? null
    : new Set(nameList(git(root, ['ls-files', '--cached', '-z'])))
  const inHead = head
    ? (path) => readBlobs(root, [`${head}:${path}`])[0] !== null
    : (path) =>
        (indexed.has(path) || untrackedSet.has(path)) &&
        isFile(join(root, path))
  const added = addedLines(root, mergeBase, head)
  const weight = (occurrences) =>
    occurrences.reduce((sum, { lines = 1 }) => sum + lines, 0)
  const rules = Object.fromEntries(
    ['effect', 'timer', 'comment', 'mock'].map((rule) => [
      rule,
      { base: 0, head: 0, added: [], files: [] },
    ]),
  )
  const allowed = []
  for (const [index, path] of paths.entries()) {
    const before = scan(baseSources[index] ?? '', path, inBase)
    const after = scan(headSources[index] ?? '', path, inHead)
    const isAdded = (line) =>
      untrackedSet.has(path) || (added.get(path)?.has(line) ?? false)
    for (const [rule, total] of Object.entries(rules)) {
      const counts = { base: weight(before[rule]), head: weight(after[rule]) }
      total.base += counts.base
      total.head += counts.head
      if (counts.head > counts.base) total.files.push({ path, ...counts })
      for (const occurrence of after[rule]) {
        const last = occurrence.endLine ?? occurrence.line
        for (let line = occurrence.line; line <= last; line++)
          if (isAdded(line)) {
            total.added.push({ path, ...occurrence })
            break
          }
      }
    }
    for (const allowance of after.allowed)
      if (isAdded(allowance.line)) allowed.push({ path, ...allowance })
  }
  return { base: mergeBase, files: paths.length, rules, allowed }
}

function changed({ files, base }) {
  return `${files} changed file${files === 1 ? '' : 's'} since ${base.slice(0, 12)}`
}

function occurrenceLines(total, path) {
  return total.added
    .filter((occurrence) => path === undefined || occurrence.path === path)
    .map(
      ({ path: at, line, label, hint }) =>
        `  ${at}:${line} ${label}${hint ? ` (${hint})` : ''}`,
    )
}

function detail(rule, total) {
  if (PER_FILE_RULES.has(rule))
    return total.files.flatMap(({ path, base, head }) => [
      `  ${path}: ${base} -> ${head}`,
      ...occurrenceLines(total, path),
    ])
  if (total.added.length) return occurrenceLines(total)
  return total.files.map(
    ({ path, base, head }) => `  ${path}: ${base} -> ${head}`,
  )
}

function rose(rule, total) {
  return PER_FILE_RULES.has(rule)
    ? total.files.length > 0
    : total.head > total.base
}

function report(result, hooks = []) {
  const failures = Object.entries(result.rules).filter(([rule, total]) =>
    rose(rule, total),
  )
  const lines = []
  for (const [rule, total] of failures) {
    lines.push(
      PER_FILE_RULES.has(rule)
        ? `agent-pattern-ratchet: ${rule} rose in ${total.files.length} of ${changed(result)}`
        : `agent-pattern-ratchet: ${rule} rose from ${total.base} to ${total.head} in ${changed(result)}`,
    )
    lines.push(...detail(rule, total))
    lines.push(`  fix: ${FIXES[rule](hooks)}`)
  }
  for (const { path, line, rule, reason } of result.allowed)
    lines.push(
      `agent-pattern-ratchet: allowed ${rule} at ${path}:${line}: ${reason}`,
    )
  if (failures.length === 0) {
    const counts = Object.entries(result.rules)
      .map(([rule, total]) => `${rule} ${total.base} -> ${total.head}`)
      .join(', ')
    lines.push(`agent-pattern-ratchet: ok (${counts} in ${changed(result)})`)
  }
  return { ok: failures.length === 0, lines }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { base: { type: 'string' }, head: { type: 'string' } },
  })
  try {
    const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim()
    const { ok, lines } = report(
      ratchet({ root, ...values, env: process.env }),
      namedHooks(root),
    )
    ;(ok ? process.stdout : process.stderr).write(`${lines.join('\n')}\n`)
    process.exitCode = ok ? 0 : 1
  } catch (error) {
    if (!(error instanceof RatchetError)) throw error
    process.stderr.write(`agent-pattern-ratchet: ${error.message}\n`)
    process.exitCode = 1
  }
}
