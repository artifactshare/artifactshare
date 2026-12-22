import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

const root = new URL('../plugins/antigravity/', import.meta.url)
const read = (path) => readFileSync(new URL(path, root), 'utf8')
const manifest = JSON.parse(read('plugin.json'))

const MANIFEST_FIELDS = new Set([
  '$schema',
  'name',
  'displayName',
  'description',
  'version',
  'disabled',
  'logo',
  'suggestedPrompts',
  'skills',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'extensions',
])
const PRELOADED_SKILL_BODY_BYTES = 24_000

test('plugin.json has what the Antigravity Marketplace requires', () => {
  assert.deepEqual(
    Object.keys(manifest).filter((key) => !MANIFEST_FIELDS.has(key)),
    [],
  )
  assert.match(manifest.name, /^[a-z0-9]+(-[a-z0-9]+)*$/)
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
  assert.doesNotMatch(
    manifest.displayName,
    /^(antigravity|gemini|claude|cursor)|plugin$|mcp$/i,
  )
  assert.ok(
    manifest.description.length >= 120 && manifest.description.length <= 160,
  )
  assert.ok(manifest.suggestedPrompts.length <= 3)
  assert.match(manifest.author.url, /^https:\/\//)
  assert.match(read(manifest.logo), /viewBox="[\d.]+ [\d.]+ ([\d.]+) \1"/)
})

test('skills match their folders and fit the preload limit', () => {
  for (const folder of readdirSync(new URL('skills/', root))) {
    const [, frontmatter, body] = read(`skills/${folder}/SKILL.md`).match(
      /^---\n([\s\S]*?)\n---\n([\s\S]*)$/,
    )
    const description = frontmatter.match(/^description: (.+)$/m)[1]
    assert.equal(frontmatter.match(/^name: (.+)$/m)[1], folder)
    assert.ok(description.length <= 1024)
    assert.ok(!description.includes(': '))
    assert.ok(Buffer.byteLength(body) <= PRELOADED_SKILL_BODY_BYTES)
  }
})

test('the skill names only tools the MCP server registers', () => {
  const server = new URL('../apps/web/app/services/mcp/', import.meta.url)
  const source = readdirSync(server)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => readFileSync(new URL(name, server), 'utf8'))
    .join('\n')
  const named = new Set(
    [
      ...read('skills/artifact-share/SKILL.md').matchAll(
        /`([a-z]+_(?:artifacts?|projects?|skills?|comments?))`/g,
      ),
    ].map((match) => match[1]),
  )
  assert.ok(named.size > 5)
  for (const tool of named) assert.ok(source.includes(`'${tool}'`), tool)
})

test('the plugin connects to the published MCP endpoint', () => {
  const published = JSON.parse(
    readFileSync(new URL('../server.json', import.meta.url), 'utf8'),
  )
  assert.deepEqual(JSON.parse(read('mcp_config.json')), {
    mcpServers: { mcp: { url: published.remotes[0].url } },
  })
})
