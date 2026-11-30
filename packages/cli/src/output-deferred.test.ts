import { afterEach, expect, test, vi } from 'vitest'
import { deferOutput, writeSuccess, writeText } from './output.js'

afterEach(() => {
  vi.restoreAllMocks()
})

const autoUpdate = {
  targets: [
    {
      tool: 'codex',
      scope: 'user' as const,
      path: '/skills/SKILL.md',
      folder_path: '/skills',
      action: 'updated' as const,
      installed_version: 1,
      bundled_version: 2,
    },
  ],
}

function captured() {
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  return () => write.mock.calls.map((call) => String(call[0])).join('')
}

test('human output keeps command text in order and ends with the skill notice', async () => {
  const output = captured()
  const flush = await deferOutput({ json: false }, async () => {
    writeSuccess('doctor', { ok: true }, { json: false })
    writeText('No projects yet.\n')
  })
  expect(output()).toBe('')
  flush(autoUpdate)
  const text = output()
  expect(text.indexOf('"ok": true')).toBeLessThan(text.indexOf('No projects'))
  expect(text.trimEnd().endsWith('Skill updated: codex:user')).toBe(true)
})

test('json output attaches the skill notice to the last payload', async () => {
  const output = captured()
  const flush = await deferOutput({ json: true }, async () => {
    writeSuccess('whoami', { email: 'a@example.test' }, { json: true })
  })
  flush(autoUpdate)
  const payload = JSON.parse(output())
  expect(payload.data.email).toBe('a@example.test')
  expect(payload.data.skills.auto_update.targets[0].tool).toBe('codex')
})

test('a thrown command still prints what it wrote', async () => {
  const output = captured()
  await expect(
    deferOutput({ json: false }, async () => {
      writeText('partial\n')
      throw new Error('boom')
    }),
  ).rejects.toThrow('boom')
  expect(output()).toBe('partial\n')
})
