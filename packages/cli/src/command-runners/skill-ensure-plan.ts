import { match, P } from 'ts-pattern'
import type { ManagedState } from './skill-folder.js'

export type EnsureTargetFacts = {
  state: ManagedState
  linkedEntry: boolean
  unowned: boolean
  auto: boolean
  ensureCommand: boolean
  skipBrokenUserSkills: boolean
  automaticUpdate: boolean
  newerVersion: number | undefined
  bundledVersion: number
}

export type EnsureTargetDiagnostic = {
  code?: string
  hint?: string
  current: boolean
  modified_files: readonly string[]
  interrupted_update?: boolean
}

export type EnsureTargetDecision =
  | { kind: 'needs-diagnostic' }
  | { kind: 'skip' }
  | { kind: 'conflict' }
  | { kind: 'skipped-unmanaged' }
  | { kind: 'update-conflict'; hint: string | undefined }
  | { kind: 'update-recommended'; hint?: string; fallback: boolean }
  | { kind: 'keep-newer'; newerVersion: number }
  | { kind: 'unchanged'; fallback: boolean }
  | { kind: 'write'; action: 'installed' | 'updated'; automatic: boolean }

const needsDiagnostic = { kind: 'needs-diagnostic' } as const
const skip = { kind: 'skip' } as const
const userOwnedState = { kind: P.union('unmanaged', 'broken') }

export type DiagnosedEnsureTargetDecision = Exclude<
  EnsureTargetDecision,
  { kind: 'needs-diagnostic' }
>

export function decideEnsureTarget(
  facts: EnsureTargetFacts,
  diagnostic: EnsureTargetDiagnostic,
): DiagnosedEnsureTargetDecision
export function decideEnsureTarget(
  facts: EnsureTargetFacts,
): EnsureTargetDecision
export function decideEnsureTarget(
  facts: EnsureTargetFacts,
  diagnostic?: EnsureTargetDiagnostic,
): EnsureTargetDecision {
  const linkedSkill =
    facts.state.kind === 'unmanaged' &&
    (facts.auto || facts.skipBrokenUserSkills) &&
    facts.linkedEntry
  const conflicted = facts.state.kind === 'broken' || linkedSkill
  return match<
    EnsureTargetFacts & {
      linkedSkill: boolean
      conflicted: boolean
      details: EnsureTargetDiagnostic | undefined
    },
    EnsureTargetDecision
  >({ ...facts, linkedSkill, conflicted, details: diagnostic })
    .with({ linkedSkill: true, unowned: true, auto: true }, () => ({
      kind: 'skipped-unmanaged',
    }))
    .with({ linkedSkill: true, unowned: true }, () => skip)
    .with(
      { auto: true, ensureCommand: true, conflicted: true, details: undefined },
      () => needsDiagnostic,
    )
    .with(
      {
        auto: true,
        ensureCommand: true,
        conflicted: true,
        details: { code: 'skill_update_conflict' },
      },
      ({ details }) => ({ kind: 'update-conflict', hint: details.hint }),
    )
    .with(
      {
        state: userOwnedState,
        skipBrokenUserSkills: true,
        conflicted: true,
        details: undefined,
      },
      () => needsDiagnostic,
    )
    .with(
      {
        state: userOwnedState,
        skipBrokenUserSkills: true,
        conflicted: true,
        details: { hint: P.string.minLength(1) },
      },
      ({ details }) => ({
        kind: 'update-recommended',
        hint: details.hint,
        fallback: true,
      }),
    )
    .with(
      { state: userOwnedState, skipBrokenUserSkills: true, conflicted: true },
      () => skip,
    )
    .with({ state: userOwnedState }, () => ({ kind: 'conflict' }))
    .with(
      {
        automaticUpdate: true,
        state: { kind: 'missing', hint: P.string.minLength(1) },
      },
      () => skip,
    )
    .with({ automaticUpdate: true, newerVersion: P.number }, () => skip)
    .with(
      { state: { kind: 'missing' }, newerVersion: P.number },
      ({ newerVersion }) => ({ kind: 'keep-newer', newerVersion }),
    )
    .with({ details: undefined }, () => needsDiagnostic)
    .with(
      {
        automaticUpdate: true,
        state: { kind: 'managed' },
        details: { modified_files: P.when((files) => files.length > 0) },
      },
      () => ({ kind: 'update-recommended', fallback: false }),
    )
    .with(
      { state: { kind: 'managed' }, details: P.nonNullable },
      ({ state, details, automaticUpdate, bundledVersion }) =>
        (state.version >= bundledVersion &&
          !details.interrupted_update &&
          automaticUpdate) ||
        state.version > bundledVersion ||
        details.current
          ? { kind: 'unchanged', fallback: automaticUpdate }
          : { kind: 'write', action: 'updated', automatic: automaticUpdate },
    )
    .with({ state: { kind: 'missing' } }, ({ automaticUpdate }) => ({
      kind: 'write',
      action: 'installed',
      automatic: automaticUpdate,
    }))
    .exhaustive()
}
