import { readdirSync, readFileSync, statSync } from 'node:fs'
import postcss from 'postcss'
import { basename, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  INTERACTIVE_SPACING_ANNOTATION,
  SHARED_UI_COMPONENT_DIRECTORY,
  isAllowedInteractiveSpacingSource,
} from './interactive-spacing-annotation-policy.mjs'
import {
  layoutPrimitiveImportNames,
  openingElements,
  stringContents,
  withoutComments,
} from './lib/tsx-source.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const APP_DIR = join(ROOT, 'apps/web/app')
const STYLES_DIR = join(APP_DIR, 'styles')
export const APP_CSS = join(APP_DIR, 'app.css')
export const THEME_CSS = join(STYLES_DIR, 'theme.css')
const VIEWERS_DIR = join(APP_DIR, 'viewers')
const CATALOG_TS = join(APP_DIR, 'components/catalog.ts')
const TOKENS_CSS = join(STYLES_DIR, 'tokens.css')
const ROOT_TSX = join(APP_DIR, 'root.tsx')

export function findInteractiveSpacingAnnotationViolations(files, root = ROOT) {
  const violations = []
  for (const file of files) {
    const content = readFileSync(file, 'utf8')
    if (
      content.includes(INTERACTIVE_SPACING_ANNOTATION) &&
      !isAllowedInteractiveSpacingSource(file, root)
    )
      violations.push({
        file: relative(root, file).split('\\').join('/'),
        detail: `${INTERACTIVE_SPACING_ANNOTATION} is restricted to ${SHARED_UI_COMPONENT_DIRECTORY}`,
      })
  }
  return violations
}

export function findInteractiveSpacingAnnotationViolationsInApp(
  appDir,
  root = ROOT,
) {
  return findInteractiveSpacingAnnotationViolations(
    walkSourceFiles(appDir, false).filter(
      (file) => !/\.(?:test|spec)\.tsx?$/.test(file),
    ),
    root,
  )
}

export function findFontSourceViolations(appCss, rootTsx) {
  const root = parseCss(appCss)
  const definitions = []
  root.walkDecls('--font-sans', (decl) => definitions.push(decl.value))
  const imports = []
  root.walkAtRules('import', (rule) => imports.push(rule.params.trim()))
  const fontStack = definitions[0] ?? ''
  const violations = []
  if (
    definitions.length !== 1 ||
    !/^['"]Geist Variable['"]/.test(fontStack) ||
    !/['"]Hiragino Sans['"]/.test(fontStack) ||
    !/['"]Noto Sans JP['"]/.test(fontStack) ||
    !/\bMeiryo\b/.test(fontStack) ||
    !imports.some((params) =>
      /^['"]@fontsource-variable\/geist['"]$/.test(params),
    )
  ) {
    violations.push({
      file: APP_CSS,
      detail:
        "app.css must import @fontsource-variable/geist and define --font-sans once with 'Geist Variable' first, followed by the required Japanese system-font fallbacks",
    })
  }
  if (/https:\/\/fonts\.(googleapis|gstatic)\.com/i.test(rootTsx)) {
    violations.push({
      file: ROOT_TSX,
      detail: 'root.tsx must not load Google Fonts globally',
    })
  }
  return violations
}

export function findJapaneseTypographyViolations(appCss) {
  let compliant = false
  parseCss(appCss).walkRules((rule) => {
    if (normalizeSelector(rule.selector) !== 'html:lang(ja)') return
    const values = new Map(
      rule.nodes
        .filter((node) => node.type === 'decl')
        .map((decl) => [decl.prop, decl.value.trim()]),
    )
    if (
      values.get('line-break') === 'strict' &&
      values.get('word-break') === 'auto-phrase'
    )
      compliant = true
  })
  if (compliant) return []
  return [
    {
      file: APP_CSS,
      detail:
        'html:lang(ja) must use strict line breaking and auto-phrase word breaking',
    },
  ]
}

const NUMERIC_LITERAL_ALLOW_HEADS = new Set([
  'grid-cols',
  'grid-rows',
  'auto-cols',
  'auto-rows',
])

const COLOR_FUNCTIONS = [
  'color-mix',
  'color',
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'oklch',
  'oklab',
  'lab',
  'lch',
  'linear-gradient',
  'radial-gradient',
  'conic-gradient',
]

const COLOR_FUNCTION_RES = COLOR_FUNCTIONS.map(
  (fn) => new RegExp(`\\b${fn.replace(/-/g, '\\-')}\\(`, 'g'),
)

const EXEMPT_LITERAL_PATTERNS = [/\bvar\(/g, /\burl\(/gi, ...COLOR_FUNCTION_RES]

const HEX_LITERAL_RE =
  /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-fA-F])/g

const VAR_DEF_RE = /--([A-Za-z0-9_-]+)\s*:/g
const VAR_REF_RE = /var\(\s*(--[A-Za-z0-9_-]+)\s*(,)?/g

const VAR_REF_WHITELIST_PREFIXES = ['--tw-', '--radix-']
const VAR_REF_WHITELIST_EXACT = new Set(['--spacing'])

function stripCommentsRespectingStrings(text) {
  let out = ''
  let quote = null
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (quote) {
      out += char
      if (char === '\\') {
        out += text[i + 1] ?? ''
        i += 1
      } else if (char === quote) {
        quote = null
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      out += char
      continue
    }
    if (char === '/' && text[i + 1] === '*') {
      i += 1
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        i += 1
      }
      i += 1
      continue
    }
    out += char
  }
  return out
}

export function stripCssComments(text) {
  return stripCommentsRespectingStrings(text)
}

export function stripTsxComments(text) {
  return withoutComments(text)
}

function scanBalanced(text, openIndex, open, close) {
  let depth = 0
  let quote = null
  for (let i = openIndex; i < text.length; i += 1) {
    const char = text[i]
    if (quote) {
      if (char === '\\') {
        i += 1
        continue
      }
      if (char === quote) {
        quote = null
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === open) {
      depth += 1
    } else if (char === close) {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
  }
  return -1
}

function extractBalancedParens(text, openParenIndex) {
  const closeIndex = scanBalanced(text, openParenIndex, '(', ')')
  if (closeIndex === -1) {
    return null
  }
  return text.slice(openParenIndex, closeIndex + 1)
}

function findClosingBracket(text, openBracketIndex) {
  return scanBalanced(text, openBracketIndex, '[', ']')
}

function getUtilityHeadRange(text, bracketOpenIndex) {
  const prev = text[bracketOpenIndex - 1]
  if (prev !== '-' && prev !== '/') {
    return null
  }

  const separatorIndex = bracketOpenIndex - 1
  let start = separatorIndex - 1
  while (start >= 0 && /[a-zA-Z0-9_-]/.test(text[start])) {
    start -= 1
  }
  start += 1
  const head = text.slice(start, separatorIndex)

  if (!head) {
    return null
  }
  if (start > 0 && /[\w.]/.test(text[start - 1])) {
    return null
  }

  return { start, head }
}

function stripQuotedStringsFromValue(text) {
  let remaining = ''
  let i = 0
  while (i < text.length) {
    const char = text[i]
    if (char === '"' || char === "'") {
      const quote = char
      i += 1
      let closed = false
      while (i < text.length) {
        if (text[i] === '\\') {
          i += 2
          continue
        }
        if (text[i] === quote) {
          closed = true
          i += 1
          break
        }
        i += 1
      }
      if (!closed) {
        return { unclosed: true, remaining: '' }
      }
      continue
    }
    remaining += char
    i += 1
  }
  return { unclosed: false, remaining }
}

function findLeftmostExemptLiteral(text) {
  let earliest = null

  for (const pattern of EXEMPT_LITERAL_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) {
      const openParenIndex = match.index + match[0].length - 1
      const extracted = extractBalancedParens(text, openParenIndex)
      if (extracted) {
        const candidate = {
          index: match.index,
          length: openParenIndex - match.index + extracted.length,
        }
        if (!earliest || candidate.index < earliest.index) {
          earliest = candidate
        }
      }
    }
  }

  for (const match of text.matchAll(HEX_LITERAL_RE)) {
    const candidate = { index: match.index, length: match[0].length }
    if (!earliest || candidate.index < earliest.index) {
      earliest = candidate
    }
  }

  return earliest
}

function stripExemptedLiterals(text) {
  let remaining = text
  while (true) {
    const match = findLeftmostExemptLiteral(remaining)
    if (!match) {
      return remaining
    }
    remaining =
      remaining.slice(0, match.index) +
      remaining.slice(match.index + match.length)
  }
}

function prepareValueForNumericCheck(value) {
  const quoted = stripQuotedStringsFromValue(value)
  if (quoted.unclosed) {
    return null
  }
  return stripExemptedLiterals(quoted.remaining)
}

function valueContainsNumericLiteral(value) {
  const typeHintMatch = value.match(/^([a-z-]+):/)
  if (typeHintMatch?.[1] === 'url') {
    return false
  }

  const remaining = prepareValueForNumericCheck(value.replace(/^[a-z-]+:/, ''))
  if (remaining === null) {
    return true
  }
  return /[0-9]/.test(remaining)
}

const VARIANT_NUMERIC_LITERAL_RE = /(?:^|[^a-zA-Z])(\d+\.?\d*|\.\d+)/

const ARBITRARY_PROPERTY_RE = /^(-{0,2}[a-zA-Z][a-zA-Z0-9_-]*):(.*)$/s

function variantValueContainsNumericLiteral(value) {
  let remaining = prepareValueForNumericCheck(value)
  if (remaining === null) {
    return true
  }
  remaining = remaining
    .replace(/:[a-zA-Z-]+\([^)]*\)/g, '')
    .replace(/=[^\]&]*/g, '')
  return VARIANT_NUMERIC_LITERAL_RE.test(remaining)
}

function arbitraryPropertyValue(segment, openIndex, closeIndex) {
  const content = segment.slice(openIndex + 1, closeIndex)
  const match = content.match(ARBITRARY_PROPERTY_RE)
  if (!match) {
    return null
  }
  return match[2]
}

function findLiteralBracketViolationsInSegment(segment) {
  const matches = []
  const lastColonIndex = segment.lastIndexOf(':')

  for (let i = 0; i < segment.length; i += 1) {
    if (segment[i] !== '[') {
      continue
    }

    const headRange = getUtilityHeadRange(segment, i)

    if (!headRange && i > lastColonIndex && segment[i + 1] !== '&') {
      continue
    }
    const closeIndex = findClosingBracket(segment, i)
    if (closeIndex === -1) {
      if (headRange) {
        matches.push(segment.slice(headRange.start))
      } else if (
        ARBITRARY_PROPERTY_RE.test(segment.slice(i + 1)) ||
        segment[i + 1] === '&'
      ) {
        matches.push(segment.slice(i))
      }
      continue
    }

    const isVariant = segment[closeIndex + 1] === ':'
    const bracketValue = segment.slice(i + 1, closeIndex)
    const violationEnd = isVariant ? closeIndex + 2 : closeIndex + 1
    const matchStart = headRange ? headRange.start : i

    if (isVariant) {
      if (variantValueContainsNumericLiteral(bracketValue)) {
        matches.push(segment.slice(matchStart, violationEnd))
      }
      continue
    }

    if (!headRange) {
      const propValue = arbitraryPropertyValue(segment, i, closeIndex)
      if (propValue !== null && valueContainsNumericLiteral(propValue)) {
        matches.push(segment.slice(i, violationEnd))
      }
      continue
    }

    const normalizedHead = headRange.head.replace(/^-+/, '')
    if (NUMERIC_LITERAL_ALLOW_HEADS.has(normalizedHead)) {
      continue
    }

    if (valueContainsNumericLiteral(bracketValue)) {
      matches.push(segment.slice(headRange.start, closeIndex + 1))
    }
  }

  return matches
}

export function findLiteralBracketViolations(text) {
  const matches = []

  for (const literalContent of stringContents(text)) {
    matches.push(...findLiteralBracketViolationsInSegment(literalContent))
  }

  return matches
}

const COLOR_UTILITY_HEAD_RE =
  /^(?:bg|text|border(?:-[trblxyse])?|ring|outline|fill|stroke|divide(?:-[xy])?|decoration|caret|accent|placeholder|from|to|via)-\[/
const COMPOSITE_COLOR_RE =
  /^(?:color-mix|linear-gradient|radial-gradient|conic-gradient)\(/i

function splitTokenVariantsAndUtility(token) {
  let bracketDepth = 0
  let lastColon = -1
  for (let i = 0; i < token.length; i += 1) {
    const char = token[i]
    if (char === '[') {
      bracketDepth += 1
    } else if (char === ']') {
      bracketDepth -= 1
    } else if (char === ':' && bracketDepth === 0) {
      lastColon = i
    }
  }
  if (lastColon === -1) {
    return { variants: '', utility: token }
  }
  return {
    variants: token.slice(0, lastColon),
    utility: token.slice(lastColon + 1),
  }
}

function normalizeColorUtility(utility) {
  return utility.replace(/^!+/, '').replace(/!+$/, '')
}

function findColorBracketViolationsInSegment(segment) {
  const matches = []
  for (const token of segment.split(/\s+/).filter(Boolean)) {
    const { utility } = splitTokenVariantsAndUtility(token)
    const normalizedUtility = normalizeColorUtility(utility)
    const bracketIndex = normalizedUtility.indexOf('[')
    if (bracketIndex === -1 || !COLOR_UTILITY_HEAD_RE.test(normalizedUtility)) {
      continue
    }
    const closeIndex = findClosingBracket(normalizedUtility, bracketIndex)
    if (closeIndex === -1) {
      matches.push(token)
      continue
    }
    let value = normalizedUtility.slice(bracketIndex + 1, closeIndex)
    if (value.startsWith('length:')) continue
    if (value.startsWith('color:')) value = value.slice('color:'.length)
    if (COMPOSITE_COLOR_RE.test(value)) continue
    if (
      HEX_LITERAL_RE.test(value) ||
      /\b(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\(/i.test(value) ||
      /\bvar\(/.test(value)
    ) {
      matches.push(token)
    }
    HEX_LITERAL_RE.lastIndex = 0
  }
  return matches
}

export function findColorBracketViolations(text) {
  const matches = []
  for (const literalContent of stringContents(text)) {
    matches.push(...findColorBracketViolationsInSegment(literalContent))
  }
  return matches
}

export function isColorBracketScanPath(file) {
  const normalized = file.replaceAll('\\', '/')
  return !(
    normalized.includes('/emails/') ||
    normalized.endsWith('/lib/markdown-render.ts') ||
    normalized.endsWith('/lib/csp-reporter.ts') ||
    normalized.endsWith('/components/app/google-mark.tsx') ||
    normalized.endsWith('/components/app/microsoft-mark.tsx') ||
    normalized.endsWith('/components/catalog.ts')
  )
}

export function findForbiddenRingTokenDefinitions(cssText) {
  const stripped = stripCssComments(cssText)
  const quoted = stripQuotedStringsFromValue(stripped)
  const scanText = quoted.unclosed ? stripped : quoted.remaining
  const violations = []
  for (const match of scanText.matchAll(VAR_DEF_RE)) {
    const name = `--${match[1]}`
    if (name.startsWith('--ring-') && name !== '--ring-hairline') {
      violations.push(name)
    }
  }
  return violations
}

export function collectDefinedVariables(cssTexts) {
  const defined = new Set()
  for (const css of cssTexts) {
    const stripped = stripCssComments(css)
    for (const match of stripped.matchAll(VAR_DEF_RE)) {
      defined.add(`--${match[1]}`)
    }
  }
  return defined
}

function isWhitelistedVar(varName) {
  if (VAR_REF_WHITELIST_EXACT.has(varName)) {
    return true
  }
  return VAR_REF_WHITELIST_PREFIXES.some((prefix) => varName.startsWith(prefix))
}

function hasTemplateInterpolation(text, matchIndex, matchLength) {
  const callEnd = text.indexOf(')', matchIndex)
  const scanEnd = callEnd === -1 ? matchIndex + matchLength + 2 : callEnd
  return text.slice(matchIndex, scanEnd).includes('${')
}

function extractAtThemeBlock(css) {
  let block = null
  parseCss(css).walkAtRules('theme', (rule) => {
    if (block === null && rule.params.trim() === '' && rule.nodes)
      block = rule.nodes.map((node) => `${node};`).join('\n')
  })
  return block
}

export function collectThemeBreakpointNames(appCss) {
  const themeBlock = extractAtThemeBlock(appCss)
  if (!themeBlock) {
    return new Set()
  }
  const names = new Set()
  for (const varName of collectDefinedVariables([themeBlock])) {
    if (varName.startsWith('--breakpoint-')) {
      names.add(varName.slice('--breakpoint-'.length))
    }
  }
  return names
}

export function collectThemeBreakpointPixels(appCss) {
  const themeBlock = extractAtThemeBlock(appCss)
  const pixels = new Map()
  if (!themeBlock) return pixels
  for (const match of themeBlock.matchAll(
    /--breakpoint-([A-Za-z0-9_-]+)\s*:\s*(\d+(?:\.\d+)?)px/g,
  ))
    pixels.set(match[1], Number(match[2]))
  return pixels
}

const SCRIPTED_WIDTH_MEDIA_QUERY_RE =
  /\(\s*max-width:\s*(\d+(?:\.\d+)?)px\s*\)/g

// A matchMedia() string in TSX cannot read a theme custom property: media
// queries reject var(), and there is no DOM at module scope. So the number is
// written out, and this check is what keeps it tied to the breakpoint it means.
// A query must sit within a pixel below a theme breakpoint; the step itself
// (0.02px or 1px) is the component's business.
export function findScriptedWidthMediaQueries(source, breakpointPixels) {
  const violations = []
  const seen = new Set()
  const widths = [...breakpointPixels.values()]
  for (const match of stripTsxComments(source).matchAll(
    SCRIPTED_WIDTH_MEDIA_QUERY_RE,
  )) {
    const width = Number(match[1])
    if (widths.some((edge) => width < edge && edge - width <= 1)) continue
    const detail = `(max-width: ${match[1]}px)`
    if (seen.has(detail)) continue
    seen.add(detail)
    violations.push(detail)
  }
  return violations
}

export function collectThemeContainerNames(appCss) {
  const themeBlock = extractAtThemeBlock(appCss)
  if (!themeBlock) return new Set()
  const names = new Set()
  for (const varName of collectDefinedVariables([themeBlock])) {
    if (varName.startsWith('--container-')) {
      names.add(varName.slice('--container-'.length))
    }
  }
  return names
}

const NUMERIC_MAX_MIN_BREAKPOINT_RE = /\b(?:max|min)-(\d+):/g
const BARE_NUMERIC_BREAKPOINT_RE = /(?:^|[\s/`"'{:])(\d{3,}):(?=[a-z![-])/g
const UNKNOWN_BREAKPOINT_VARIANT_RE =
  /(?:^|[\s"'`{:])((?:max|min)-([a-z][A-Za-z0-9_-]*):)(?=[a-z![-])/g
const UNKNOWN_CONTAINER_VARIANT_RE =
  /(@(?:max|min)-([a-z][A-Za-z0-9_-]*):)(?=[@a-z![-])/g
const TAILWIND_DEFAULT_BREAKPOINTS = new Set(['sm', 'md', 'lg', 'xl', '2xl'])

export function findNumericBreakpointVariants(source) {
  const violations = []
  const seen = new Set()

  for (const literalContent of stringContents(source)) {
    for (const pattern of [
      NUMERIC_MAX_MIN_BREAKPOINT_RE,
      BARE_NUMERIC_BREAKPOINT_RE,
    ]) {
      pattern.lastIndex = 0
      for (const match of literalContent.matchAll(pattern)) {
        const token =
          pattern === NUMERIC_MAX_MIN_BREAKPOINT_RE
            ? match[0].trim()
            : `${match[1]}:`
        if (seen.has(token)) {
          continue
        }
        seen.add(token)
        violations.push(token)
      }
    }
  }

  return violations
}

export function findUnknownBreakpointVariants(
  source,
  definedBreakpointNames,
  definedContainerNames = new Set(),
) {
  const violations = []
  const seen = new Set()

  for (const literalContent of stringContents(source)) {
    UNKNOWN_BREAKPOINT_VARIANT_RE.lastIndex = 0
    for (const match of literalContent.matchAll(
      UNKNOWN_BREAKPOINT_VARIANT_RE,
    )) {
      const name = match[2]
      if (
        definedBreakpointNames.has(name) ||
        TAILWIND_DEFAULT_BREAKPOINTS.has(name)
      ) {
        continue
      }
      const token = match[1]
      if (seen.has(token)) {
        continue
      }
      seen.add(token)
      violations.push(token)
    }
    UNKNOWN_CONTAINER_VARIANT_RE.lastIndex = 0
    for (const match of literalContent.matchAll(UNKNOWN_CONTAINER_VARIANT_RE)) {
      const name = match[2]
      if (definedContainerNames.has(name)) continue
      const token = match[1]
      if (seen.has(token)) continue
      seen.add(token)
      violations.push(token)
    }
  }

  return violations
}

const MEDIA_RULE_RE = /@media\b\s*([^{]+)\{/g

const ALLOWED_MIN_MAX_WIDTH_RE =
  /^\(\s*(?:min-width|max-width)\s*:\s*theme\(--breakpoint-[A-Za-z0-9_-]+\)\s*\)$/i
const ALLOWED_WIDTH_COMPARISON_RE =
  /^\(\s*width\s*(?:<=|>=|<|>)\s*theme\(--breakpoint-[A-Za-z0-9_-]+\)\s*\)$/i

function isAllowedWidthCondition(unit) {
  return (
    ALLOWED_MIN_MAX_WIDTH_RE.test(unit) ||
    ALLOWED_WIDTH_COMPARISON_RE.test(unit)
  )
}

function mediaConditionHasDisallowedWidth(condition) {
  const text = condition.trim()
  if (!/\bwidth\b/i.test(text)) {
    return false
  }

  const segments = text.split(/\band\b/i).map((segment) => segment.trim())
  for (const segment of segments) {
    if (!/\bwidth\b/i.test(segment)) {
      continue
    }
    if (!isAllowedWidthCondition(segment)) {
      return true
    }
  }

  return false
}

export function findRawWidthMediaQueries(cssSource) {
  const violations = new Set()
  parseCss(cssSource).walkAtRules(/^media$/i, (rule) => {
    const condition = rule.params.trim()
    if (mediaConditionHasDisallowedWidth(condition))
      violations.add(`@media ${normalizeSelector(condition)}`)
  })
  return [...violations]
}

const THEME_BREAKPOINT_REF_RE = /theme\(\s*--breakpoint-([A-Za-z0-9_-]+)\s*\)/g

export function findUndefinedThemeBreakpointReferences(
  cssSources,
  themePath = THEME_CSS,
) {
  const themeEntry = cssSources.find((entry) => entry.path === themePath)
  if (!themeEntry) {
    throw new Error(`${basename(themePath)} not found in cssSources`)
  }
  const defined = collectThemeBreakpointNames(themeEntry.content)
  const violations = []
  const seen = new Set()

  for (const { path, content } of cssSources) {
    const stripped = stripCssComments(content)
    for (const match of stripped.matchAll(THEME_BREAKPOINT_REF_RE)) {
      const name = match[1]
      if (defined.has(name)) {
        continue
      }
      const detail = `theme(--breakpoint-${name})`
      const key = `${rel(path)}@${detail}`
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      violations.push({ file: rel(path), detail })
    }
  }

  return violations
}

export function findUndefinedVarReferences(
  text,
  definedVars,
  { stripComments = stripCssComments } = {},
) {
  const stripped = stripComments(text)
  const violations = []
  const seen = new Set()

  for (const match of stripped.matchAll(VAR_REF_RE)) {
    const varName = match[1]
    const hasFallback = match[2] === ','
    const key = `${varName}@${match.index}`

    if (seen.has(key)) {
      continue
    }
    seen.add(key)

    if (hasFallback) {
      continue
    }
    if (hasTemplateInterpolation(stripped, match.index, match[0].length)) {
      continue
    }
    if (isWhitelistedVar(varName)) {
      continue
    }
    if (varName.includes('--line-height') && varName.startsWith('--text-')) {
      continue
    }
    if (!definedVars.has(varName)) {
      violations.push(varName)
    }
  }

  return violations
}

export function normalizeSelector(selector) {
  return selector.replace(/\s+/g, ' ').trim()
}

export function findDuplicateSelectors(css) {
  const counts = new Map()
  const duplicates = []
  for (const node of parseCss(css).nodes) {
    if (node.type !== 'rule') continue
    const normalized = normalizeSelector(node.selector)
    const count = (counts.get(normalized) ?? 0) + 1
    counts.set(normalized, count)
    if (count === 2) duplicates.push(normalized)
  }
  return duplicates
}

function stripQuotedRanges(text) {
  let out = ''
  let quote = null
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (quote) {
      if (char === '\\') {
        i += 1
      } else if (char === quote) {
        quote = null
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    out += char
  }
  return out
}

// A `.name` class or `#name` id selector. In a real rule prelude (after comment +
// quoted-range stripping) a `.`/`#` can only introduce a class/id selector —
// declaration values and attribute-value strings never reach here. The one non-
// class/id use of `.` in a prelude is a keyframe percentage (`12.5%`); since CSS
// identifiers cannot start with a digit, a `.`/`#` followed by a digit is that
// percentage (or hex/decimal noise), not a selector, and everything else — letters,
// `_`, `-`/`--` custom-ident names, non-ASCII (`.カード`), escapes (`.\31 23`) — is.
const CLASS_OR_ID_SELECTOR_RE = /[.#](?![0-9])/

export function findForbiddenGlobalSelectors(css) {
  const violations = []
  parseCss(css).walk((node) => {
    if (node.type === 'atrule' && /^scope$/i.test(node.name) && node.nodes)
      violations.push(normalizeSelector(`@${node.name} ${node.params}`))
    else if (
      node.type === 'rule' &&
      !isKeyframeSelector(node) &&
      CLASS_OR_ID_SELECTOR_RE.test(stripQuotedRanges(node.selector))
    )
      violations.push(normalizeSelector(node.selector))
  })
  return violations
}

function isKeyframeSelector(rule) {
  return rule.parent?.type === 'atrule' && /keyframes$/i.test(rule.parent.name)
}

function excludeThemeInlineBlock(css) {
  const root = parseCss(css).clone()
  root.walkAtRules('theme', (rule) => {
    if (/^inline\b/.test(rule.params.trim())) rule.remove()
  })
  return root.toString()
}

function parseCss(css) {
  return postcss.parse(css)
}

export function collectViewerStylesheets(dir = VIEWERS_DIR) {
  let entries
  try {
    entries = readdirSync(dir, { recursive: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  return entries
    .filter((name) => name.endsWith('.css'))
    .sort()
    .map((name) => ({
      path: join(dir, name),
      content: readFileSync(join(dir, name), 'utf8'),
    }))
}

// Stylesheet checks. Global CSS (app.css + styles/*.css) and the viewers'
// stylesheets share the breakpoint, media query and duplicate rules; only
// global CSS is limited to non-class selectors, since a viewer stylesheet
// also styles the markup of the library it hosts (pdf.js).
export function findStylesheetViolations({
  globalSources,
  viewerSources,
  themePath = THEME_CSS,
}) {
  const violations = []
  const allSources = [...globalSources, ...viewerSources]
  for (const { path, content } of allSources) {
    for (const match of findRawWidthMediaQueries(content)) {
      violations.push({
        check: 'raw-width-media-query',
        file: rel(path),
        detail: match,
      })
    }
  }
  for (const { file, detail } of findUndefinedThemeBreakpointReferences(
    allSources,
    themePath,
  )) {
    violations.push({ check: 'undefined-theme-breakpoint', file, detail })
  }
  for (const { path, content } of allSources) {
    for (const selector of findDuplicateSelectors(content)) {
      violations.push({
        check: 'duplicate-selector',
        file: rel(path),
        detail: selector,
      })
    }
  }
  for (const { path, content } of globalSources) {
    for (const selector of findForbiddenGlobalSelectors(content)) {
      violations.push({
        check: 'global-css-selector',
        file: rel(path),
        detail: selector,
      })
    }
  }
  return violations
}

function walkSourceFiles(dir, skipUi = false) {
  const files = []
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry)
    const stat = statSync(fullPath)
    if (stat.isDirectory()) {
      if (skipUi && entry === 'ui' && fullPath.includes('components/ui')) {
        continue
      }
      if (skipUi && fullPath.endsWith('components/ui')) {
        continue
      }
      files.push(...walkSourceFiles(fullPath, skipUi))
    } else if (/\.tsx?$/.test(entry)) {
      if (skipUi && fullPath.includes('/components/ui/')) {
        continue
      }
      files.push(fullPath)
    }
  }
  return files
}

function rel(path) {
  return relative(ROOT, path)
}

const LAYOUT_DISPLAY_CLASSES = new Set([
  'flex',
  'inline-flex',
  'block',
  'inline-block',
  'inline',
  'grid',
  'inline-grid',
  'contents',
  'flow-root',
  'hidden',
  'list-item',
  'table',
  'inline-table',
])

const LAYOUT_FLEX_SIZING_CLASSES = new Set([
  'flex-1',
  'flex-auto',
  'flex-none',
  'flex-initial',
  'grow',
  'shrink',
])

const LAYOUT_ALIGNMENT_PREFIXES = [
  'items-',
  'justify-',
  'self-',
  'place-items-',
  'place-content-',
  'place-self-',
]

const LAYOUT_CONTENT_ALIGNMENT_RE =
  /^content-(?:normal|center|start|end|between|around|evenly|baseline|stretch)(?:-(?:safe|unsafe))?$/

export function collectLayoutPrimitiveImportNames(content) {
  return layoutPrimitiveImportNames(content)
}

function stripResponsiveVariantPrefix(token) {
  const idx = token.lastIndexOf(':')
  if (idx === -1) {
    return token
  }
  return token.slice(idx + 1)
}

function isLayoutFlexSizingClass(base) {
  if (LAYOUT_FLEX_SIZING_CLASSES.has(base)) {
    return true
  }
  return base.startsWith('grow-') || base.startsWith('shrink-')
}

function isTableDisplayClass(base) {
  return base.startsWith('table-')
}

function isForbiddenLayoutPrimitiveClass(token) {
  const base = stripResponsiveVariantPrefix(token)
  if (!base) {
    return false
  }
  if (isLayoutFlexSizingClass(base)) {
    return false
  }
  if (LAYOUT_DISPLAY_CLASSES.has(base)) {
    return true
  }
  if (isTableDisplayClass(base)) {
    return true
  }
  if (/^flex-(col|row)(-reverse)?$/.test(base)) {
    return true
  }
  if (
    base === 'flex-wrap' ||
    base === 'flex-nowrap' ||
    base === 'flex-wrap-reverse'
  ) {
    return true
  }
  if (
    base.startsWith('gap-') ||
    base.startsWith('gap-x-') ||
    base.startsWith('gap-y-')
  ) {
    return true
  }
  if (/^-?space-[xy]-/.test(base)) {
    return true
  }
  if (
    LAYOUT_ALIGNMENT_PREFIXES.some((prefix) => base.startsWith(prefix)) ||
    LAYOUT_CONTENT_ALIGNMENT_RE.test(base)
  ) {
    return true
  }
  if (/^-?m([trblxyse]|x|y)?-/.test(base) || base === 'm' || base === '-m') {
    return true
  }
  return false
}

export function findForbiddenLayoutPrimitiveClasses(classString) {
  const violations = []
  for (const token of classString.split(/\s+/)) {
    if (!token) {
      continue
    }
    if (isForbiddenLayoutPrimitiveClass(token)) {
      violations.push(token)
    }
  }
  return violations
}

export function findLayoutPrimitiveClassNameViolations(content) {
  const importNames = collectLayoutPrimitiveImportNames(content)
  if (importNames.size === 0) {
    return []
  }
  const violations = new Set()
  const elements = openingElements(content)
  for (const componentName of importNames)
    for (const element of elements)
      if (element.name === componentName)
        for (const classString of element.classNames)
          for (const token of findForbiddenLayoutPrimitiveClasses(classString))
            violations.add(`${componentName} className: ${token}`)
  return [...violations]
}

const SPACING_TOKEN_RE =
  /(?:^|[\s:])(-?m(?:[trblxyse]|x|y)?-(?:\[[^\]]+\]|[\w.]+)|-?m(?:-?\d+|auto))(?=$|[\s"'`}])/g
const REPORT_EXCLUSIONS = [
  {
    test: (file) => file.includes('/components/ui/'),
    category: 'excluded-surface',
    reason: 'shadcn/ui surface',
  },
  {
    test: (file, text) => /\bprose(?:[-\s]|$)/.test(text),
    category: 'excluded-surface',
    reason: 'prose surface',
  },
]

function classifySpacingCandidate(file, text, token) {
  for (const exclusion of REPORT_EXCLUSIONS)
    if (exclusion.test(file, text))
      return { category: exclusion.category, reason: exclusion.reason }
  if (
    /\b(?:absolute|fixed|sticky)\b/.test(text) ||
    /\b(?:scroll-m[trblxy]|scroll-m)\b/.test(text)
  )
    return { category: 'geometry', reason: 'positioning or scroll geometry' }
  if (/^-?m(?:[trblxyse]|x|y)?-0$/.test(token))
    return { category: 'internal-reset', reason: 'typography margin reset' }
  if (/^-m|:-m/.test(token) || /^-?m(?:[trblxyse]|x|y)?-auto$/.test(token))
    return { category: 'geometry', reason: 'negative or automatic margin' }
  return {
    category: 'ownership-review',
    reason: 'positive outer margin requires ownership review',
  }
}

function walkTsx(directory) {
  const files = []
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (name.startsWith('.') || name === 'node_modules') continue
    if (statSync(path).isDirectory()) files.push(...walkTsx(path))
    else if (/\.(?:tsx?|jsx?)$/.test(name)) files.push(path)
  }
  return files
}

export function isSettingsRouteModule(file) {
  const relativePath = rel(file)
  const routePath = relativePath.replace(
    /^apps\/web\/app\/routes\/_protected\/settings\//,
    '',
  )
  return (
    relativePath.startsWith('apps/web/app/routes/_protected/settings/') &&
    routePath.endsWith('.tsx') &&
    !routePath.split('/').includes('+components') &&
    !/(?:\.test|\.spec|\.story)\.tsx$/.test(routePath)
  )
}

export function reportClassNameEntries(file, text) {
  const entries = []
  for (const element of openingElements(text)) {
    const line = text.slice(0, element.offset).split(/\r?\n/).length
    for (const classString of element.classNames)
      for (const match of classString.matchAll(SPACING_TOKEN_RE))
        entries.push({
          file: rel(file),
          line,
          target: element.name,
          class: match[1],
          ...classifySpacingCandidate(file, classString, match[1]),
        })
    if (element.dynamicClassName !== null)
      entries.push({
        file: rel(file),
        line,
        target: element.name,
        class: '<dynamic>',
        category: 'dynamic-review',
        reason: 'className expression is not statically resolvable',
        potentialSpacing: /(?:^|[\s'"`{(])(?:mt|mb|my|m)-\$\{/.test(
          element.dynamicClassName,
        ),
      })
  }
  return entries
}

export function collectSpacingOwnershipReport(appDir = APP_DIR) {
  const report = []
  for (const file of walkTsx(appDir)) {
    if (/(?:\.test|\.spec|\.story)\.[jt]sx?$/.test(file)) continue
    const text = readFileSync(file, 'utf8')
    report.push(...reportClassNameEntries(file, text))
  }
  return report.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      (a.class ?? '').localeCompare(b.class ?? ''),
  )
}

export function findSettingsRouteSpacingViolations(appDir = APP_DIR) {
  return findSettingsRouteSpacingViolationsFromReport(
    collectSpacingOwnershipReport(appDir),
  )
}

export function findSettingsRouteSpacingViolationsFromReport(entries) {
  return entries.filter(
    (entry) =>
      isSettingsRouteModule(join(ROOT, entry.file)) &&
      ((entry.category === 'dynamic-review' && entry.potentialSpacing) ||
        (entry.category === 'ownership-review' &&
          /^(?:mt|mb|my|m)-/.test(entry.class) &&
          !/^-|-(?:0|auto)$/.test(entry.class))),
  )
}

export function runAllChecks() {
  const violations = []
  const styleCssEntries = readdirSync(STYLES_DIR)
    .filter((name) => name.endsWith('.css'))
    .map((name) => ({
      path: join(STYLES_DIR, name),
      content: readFileSync(join(STYLES_DIR, name), 'utf8'),
    }))
  const styleCssContents = styleCssEntries.map((entry) => entry.content)
  const appCssContent = readFileSync(APP_CSS, 'utf8')
  const themeCssContent = readFileSync(THEME_CSS, 'utf8')
  const viewerCssEntries = collectViewerStylesheets()
  const rootTsxContent = readFileSync(ROOT_TSX, 'utf8')
  for (const violation of findFontSourceViolations(
    `${appCssContent}\n${themeCssContent}`,
    rootTsxContent,
  )) {
    violations.push({
      check: 'font-source-sync',
      file: rel(violation.file),
      detail: violation.detail,
    })
  }
  for (const violation of findJapaneseTypographyViolations(appCssContent)) {
    violations.push({
      check: 'japanese-typography',
      file: rel(violation.file),
      detail: violation.detail,
    })
  }
  const themeBreakpointNames = collectThemeBreakpointNames(themeCssContent)
  const themeBreakpointPixels = collectThemeBreakpointPixels(themeCssContent)
  const themeContainerNames = collectThemeContainerNames(themeCssContent)

  const sourceFiles = walkSourceFiles(APP_DIR, true).filter(
    (file) => file !== CATALOG_TS,
  )
  for (const entry of findInteractiveSpacingAnnotationViolationsInApp(APP_DIR))
    violations.push({ check: 'interactive-spacing-annotation', ...entry })
  for (const file of sourceFiles) {
    const content = readFileSync(file, 'utf8')
    const matches = findLiteralBracketViolations(content)
    for (const match of matches) {
      violations.push({
        check: 'literal-bracket',
        file: rel(file),
        detail: match,
      })
    }
    for (const match of findLayoutPrimitiveClassNameViolations(content)) {
      violations.push({
        check: 'layout-primitive-classname',
        file: rel(file),
        detail: match,
      })
    }
    for (const match of findNumericBreakpointVariants(content)) {
      violations.push({
        check: 'numeric-breakpoint-variant',
        file: rel(file),
        detail: match,
      })
    }
    for (const match of findScriptedWidthMediaQueries(
      content,
      themeBreakpointPixels,
    )) {
      violations.push({
        check: 'scripted-width-media-query',
        file: rel(file),
        detail: match,
      })
    }
    for (const match of findUnknownBreakpointVariants(
      content,
      themeBreakpointNames,
      themeContainerNames,
    )) {
      violations.push({
        check: 'unknown-breakpoint-variant',
        file: rel(file),
        detail: match,
      })
    }
  }

  const colorBracketSourceFiles = walkSourceFiles(APP_DIR, false).filter(
    isColorBracketScanPath,
  )
  for (const file of colorBracketSourceFiles) {
    const content = readFileSync(file, 'utf8')
    for (const match of findColorBracketViolations(content)) {
      violations.push({
        check: 'raw-color-bracket',
        file: rel(file),
        detail: match,
      })
    }
  }

  const tokensCssContent = readFileSync(TOKENS_CSS, 'utf8')
  for (const match of findForbiddenRingTokenDefinitions(tokensCssContent)) {
    violations.push({
      check: 'forbidden-ring-token',
      file: rel(TOKENS_CSS),
      detail: match,
    })
  }

  const definedVars = collectDefinedVariables([
    appCssContent,
    ...styleCssContents,
  ])

  const referenceSources = [
    ...styleCssEntries.map((entry) =>
      entry.path === THEME_CSS
        ? { ...entry, content: excludeThemeInlineBlock(entry.content) }
        : entry,
    ),
    {
      path: APP_CSS,
      content: excludeThemeInlineBlock(appCssContent),
    },
    ...viewerCssEntries,
    ...sourceFiles.map((file) => ({
      path: file,
      content: readFileSync(file, 'utf8'),
    })),
  ]

  for (const { path, content } of referenceSources) {
    const isSourceFile = /\.tsx?$/.test(path)
    const fileDefinedVars = collectDefinedVariables([
      isSourceFile ? stripTsxComments(content) : content,
    ])
    const effectiveDefinedVars = new Set([...definedVars, ...fileDefinedVars])
    const undefinedVars = findUndefinedVarReferences(
      content,
      effectiveDefinedVars,
      {
        stripComments: isSourceFile ? stripTsxComments : stripCssComments,
      },
    )
    for (const varName of undefinedVars) {
      violations.push({
        check: 'undefined-var',
        file: rel(path),
        detail: varName,
      })
    }
  }

  violations.push(
    ...findStylesheetViolations({
      globalSources: [
        { path: APP_CSS, content: appCssContent },
        ...styleCssEntries,
      ],
      viewerSources: viewerCssEntries,
    }),
  )

  for (const entry of findSettingsRouteSpacingViolations()) {
    violations.push({
      check: 'settings-route-spacing-ownership',
      file: entry.file,
      detail: `${entry.target} className: ${entry.class}`,
    })
  }

  return violations
}

function isMainModule() {
  const argvPath = process.argv[1]
  if (!argvPath) {
    return false
  }
  return fileURLToPath(import.meta.url) === argvPath
}

if (isMainModule()) {
  const violations = runAllChecks()

  if (violations.length > 0) {
    console.error('design token violations:')
    for (const v of violations) {
      console.error(`- [${v.check}] ${v.file}: ${v.detail}`)
    }
    process.exit(1)
  }
}
