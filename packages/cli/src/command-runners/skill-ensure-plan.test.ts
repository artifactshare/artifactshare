import { describe, expect, test } from 'vitest'
import {
  decideEnsureTarget,
  type EnsureTargetDiagnostic,
  type EnsureTargetFacts,
} from './skill-ensure-plan.js'

const facts = (overrides: Partial<EnsureTargetFacts>): EnsureTargetFacts => ({
  state: { kind: 'missing' },
  linkedEntry: false,
  unowned: false,
  auto: false,
  ensureCommand: true,
  skipBrokenUserSkills: false,
  automaticUpdate: false,
  newerVersion: undefined,
  bundledVersion: 3,
  ...overrides,
})

const diagnostic = { current: false, modified_files: [] }

describe('decideEnsureTarget', () => {
  test('reports a linked, unowned user skill only for auto detection', () => {
    const linked = {
      state: { kind: 'unmanaged' } as const,
      linkedEntry: true,
      unowned: true,
    }
    expect(decideEnsureTarget(facts({ ...linked, auto: true }))).toEqual({
      kind: 'skipped-unmanaged',
    })
    expect(
      decideEnsureTarget(facts({ ...linked, skipBrokenUserSkills: true })),
    ).toEqual({ kind: 'skip' })
  })

  test('asks for a diagnostic before deciding an auto ensure conflict', () => {
    const broken = facts({ state: { kind: 'broken' }, auto: true })
    expect(decideEnsureTarget(broken)).toEqual({ kind: 'needs-diagnostic' })
    expect(
      decideEnsureTarget(broken, {
        ...diagnostic,
        code: 'skill_update_conflict',
        hint: 'resolve it',
      }),
    ).toEqual({ kind: 'update-conflict', hint: 'resolve it' })
    expect(decideEnsureTarget(broken, diagnostic)).toEqual({ kind: 'conflict' })
  })

  test('keeps a newer installed version unless the update is automatic', () => {
    expect(decideEnsureTarget(facts({ newerVersion: 5 }))).toEqual({
      kind: 'keep-newer',
      newerVersion: 5,
    })
    expect(
      decideEnsureTarget(facts({ newerVersion: 5, automaticUpdate: true })),
    ).toEqual({ kind: 'skip' })
  })

  test('recommends an update instead of overwriting modified files automatically', () => {
    const managed = facts({
      state: { kind: 'managed', version: 2 },
      automaticUpdate: true,
    })
    expect(
      decideEnsureTarget(managed, { ...diagnostic, modified_files: ['a.md'] }),
    ).toEqual({ kind: 'update-recommended', fallback: false })
    expect(decideEnsureTarget(managed, diagnostic)).toEqual({
      kind: 'write',
      action: 'updated',
      automatic: true,
    })
  })

  test('installs a missing skill even when the diagnostic reports current', () => {
    expect(
      decideEnsureTarget(facts({}), { ...diagnostic, current: true }),
    ).toEqual({ kind: 'write', action: 'installed', automatic: false })
  })

  test('never asks for a second diagnostic once one is supplied', () => {
    const states: EnsureTargetFacts['state'][] = [
      { kind: 'missing' },
      { kind: 'missing', hint: 'reinstall' },
      { kind: 'unmanaged' },
      { kind: 'unmanaged', hint: 'yours' },
      { kind: 'broken' },
      { kind: 'broken', hint: 'repair' },
      { kind: 'managed', version: 2 },
      { kind: 'managed', version: 3 },
      { kind: 'managed', version: 4 },
    ]
    const diagnostics: EnsureTargetDiagnostic[] = [
      diagnostic,
      { ...diagnostic, current: true },
      { ...diagnostic, modified_files: ['a.md'] },
      { ...diagnostic, interrupted_update: true },
      { ...diagnostic, hint: 'resolve it' },
      { ...diagnostic, code: 'skill_update_conflict', hint: 'resolve it' },
      { ...diagnostic, code: 'other_failure' },
    ]
    const flags = [false, true]
    let decided = 0
    for (const state of states)
      for (const linkedEntry of flags)
        for (const unowned of flags)
          for (const auto of flags)
            for (const ensureCommand of flags)
              for (const skipBrokenUserSkills of flags)
                for (const automaticUpdate of flags)
                  for (const newerVersion of [undefined, 5])
                    for (const details of diagnostics) {
                      const decision = decideEnsureTarget(
                        facts({
                          state,
                          linkedEntry,
                          unowned,
                          auto,
                          ensureCommand,
                          skipBrokenUserSkills,
                          automaticUpdate,
                          newerVersion,
                        }),
                        details,
                      )
                      expect(decision.kind).not.toBe('needs-diagnostic')
                      decided += 1
                    }
    expect(decided).toBe(states.length * 2 ** 6 * 2 * diagnostics.length)
  })
})
