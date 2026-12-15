import {
  SkillCopyResponseSchema,
  SkillMaintainerChangeResponseSchema,
  SkillRestoreResponseSchema,
  SkillTransferResponseSchema,
  type SkillCopyResponse,
  type SkillMaintainerChangeRequest,
  type SkillPerson,
  type SkillRestoreRequest,
  type SkillRestoreResponse,
  type SkillSourceChangeRequest,
  type SkillTransferRequest,
} from '@artifactshare/contract'
import type { TKey } from '~/i18n/messages'

export type SaveDefaultSkillResult =
  | { ok: true }
  | { ok: false; errorKey: TKey }

const ERROR_KEYS: Partial<Record<string, TKey>> = {
  'skill-not-shared-with-project': 'skill.default.error.notShared',
  forbidden: 'skill.default.error.forbidden',
  'project-archived': 'skill.default.error.archived',
  'not-found': 'skill.default.error.notFound',
  'skill-not-shared-with-workspace': 'skill.default.error.notSharedWorkspace',
  'skill-source-unavailable': 'skill.source.error.unavailable',
  'self-upload-disabled': 'settings.mySkill.error.officialNotAllowed',
  'source-unavailable': 'settings.mySkill.error.officialFailed',
}

export async function saveDefaultSkill(target: {
  projectId: string | null
  workspace?: true
  skillId: string | null
}): Promise<SaveDefaultSkillResult> {
  return await send(
    '/api/cli/skills/default',
    'PUT',
    {
      skill_id: target.skillId,
      ...(target.projectId === null ? {} : { project_id: target.projectId }),
      ...(target.workspace ? { workspace: true } : {}),
    },
    'skill.default.error.failed',
  )
}

export async function saveSkillSource(
  skillId: string,
  change: SkillSourceChangeRequest,
): Promise<SaveDefaultSkillResult> {
  return await send(
    `/api/cli/skills/${encodeURIComponent(skillId)}`,
    'POST',
    change,
    'skill.source.error.failed',
  )
}

const MAINTAINER_ERROR_KEYS: Partial<Record<string, TKey>> = {
  skill_maintainer_cannot_open: 'skill.maintainers.error.cannotOpen',
  skill_maintainer_not_found: 'skill.maintainers.error.notFound',
  forbidden: 'skill.maintainers.error.forbidden',
  'not-found': 'skill.maintainers.error.skillNotFound',
}

const TRANSFER_ERROR_KEYS: Partial<Record<string, TKey>> = {
  skill_recipient_cannot_open: 'skill.transfer.error.cannotOpen',
  skill_recipient_not_found: 'skill.transfer.error.notFound',
  skill_recipient_needs_project: 'skill.transfer.error.needsProject',
  forbidden: 'skill.transfer.error.forbidden',
  'not-found': 'skill.maintainers.error.skillNotFound',
}

const RESTORE_ERROR_KEYS: Partial<Record<string, TKey>> = {
  skill_write_forbidden: 'skills.detail.versions.error.forbidden',
  skill_version_not_found: 'skills.detail.versions.error.notFound',
  'self-upload-disabled': 'skills.detail.versions.error.selfUpload',
  'not-found': 'skill.maintainers.error.skillNotFound',
}

export async function restoreSkillVersion(
  skillId: string,
  restore: SkillRestoreRequest,
): Promise<
  { ok: true; restored: SkillRestoreResponse } | { ok: false; errorKey: TKey }
> {
  const failed = 'skills.detail.versions.error.failed'
  try {
    const response = await fetch(
      `/api/cli/skills/${encodeURIComponent(skillId)}/restore`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(restore),
      },
    )
    if (!response.ok) {
      const answer: unknown = await response.json().catch(() => null)
      return {
        ok: false,
        errorKey: errorKeyFor(answer, RESTORE_ERROR_KEYS) ?? failed,
      }
    }
    const parsed = SkillRestoreResponseSchema.safeParse(
      await response.json().catch(() => null),
    )
    return parsed.success
      ? { ok: true, restored: parsed.data }
      : { ok: false, errorKey: failed }
  } catch {
    return { ok: false, errorKey: failed }
  }
}

const COPY_ERROR_KEYS: Partial<Record<string, TKey>> = {
  skill_name_taken: 'skills.detail.copy.error.nameTaken',
  'skill-not-in-workspace': 'skills.detail.copy.error.otherWorkspace',
  'self-upload-disabled': 'skills.detail.copy.error.selfUpload',
  'not-found': 'skill.maintainers.error.skillNotFound',
}

export type SkillCopyFailure = {
  ok: false
  errorKey: TKey
  taken: { id: string; name: string } | null
}

export async function copySkillForMe(
  skillId: string,
): Promise<{ ok: true; copy: SkillCopyResponse } | SkillCopyFailure> {
  const failed = {
    ok: false,
    errorKey: 'skills.detail.copy.error.failed',
    taken: null,
  } as const
  try {
    const response = await fetch(
      `/api/cli/skills/${encodeURIComponent(skillId)}/copy`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      },
    )
    if (!response.ok) {
      const answer: unknown = await response.json().catch(() => null)
      return {
        ...failed,
        errorKey: errorKeyFor(answer, COPY_ERROR_KEYS) ?? failed.errorKey,
        taken: takenSkill(answer),
      }
    }
    const parsed = SkillCopyResponseSchema.safeParse(
      await response.json().catch(() => null),
    )
    return parsed.success ? { ok: true, copy: parsed.data } : failed
  } catch {
    return failed
  }
}

function takenSkill(body: unknown): { id: string; name: string } | null {
  const skill = (body as { error?: { details?: { skill?: unknown } } } | null)
    ?.error?.details?.skill
  return skill &&
    typeof skill === 'object' &&
    'id' in skill &&
    typeof skill.id === 'string' &&
    'name' in skill &&
    typeof skill.name === 'string'
    ? { id: skill.id, name: skill.name }
    : null
}

type SkillPeopleChange =
  | { ok: true; person: SkillPerson | null }
  | { ok: false; errorKey: TKey }

export async function changeSkillMaintainer(
  skillId: string,
  change: SkillMaintainerChangeRequest,
): Promise<SkillPeopleChange> {
  return await postSkillPeople(
    `/api/cli/skills/${encodeURIComponent(skillId)}/maintainers`,
    change,
    MAINTAINER_ERROR_KEYS,
    (body) => {
      const parsed = SkillMaintainerChangeResponseSchema.safeParse(body)
      return parsed.success ? parsed.data.person : undefined
    },
  )
}

export async function transferSkillOwner(
  skillId: string,
  transfer: SkillTransferRequest,
): Promise<SkillPeopleChange> {
  return await postSkillPeople(
    `/api/cli/skills/${encodeURIComponent(skillId)}/owner`,
    transfer,
    TRANSFER_ERROR_KEYS,
    (body) => {
      const parsed = SkillTransferResponseSchema.safeParse(body)
      return parsed.success ? parsed.data.owner : undefined
    },
  )
}

export async function deleteSkill(skillId: string): Promise<boolean> {
  try {
    const response = await fetch(
      `/api/shareables/${encodeURIComponent(skillId)}`,
      { method: 'DELETE' },
    )
    return response.ok
  } catch {
    return false
  }
}

async function postSkillPeople(
  url: string,
  body: unknown,
  errorKeys: Partial<Record<string, TKey>>,
  personOf: (body: unknown) => SkillPerson | null | undefined,
): Promise<SkillPeopleChange> {
  const failed = 'skill.maintainers.error.failed'
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) {
      const answer: unknown = await response.json().catch(() => null)
      return { ok: false, errorKey: errorKeyFor(answer, errorKeys) ?? failed }
    }
    const person = personOf(await response.json().catch(() => null))
    return person === undefined
      ? { ok: false, errorKey: failed }
      : { ok: true, person }
  } catch {
    return { ok: false, errorKey: failed }
  }
}

async function send(
  url: string,
  method: 'PUT' | 'POST',
  body: unknown,
  failed: TKey,
): Promise<SaveDefaultSkillResult> {
  try {
    const response = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) {
      const answer: unknown = await response.json().catch(() => null)
      return { ok: false, errorKey: errorKeyFor(answer, ERROR_KEYS) ?? failed }
    }
    return { ok: true }
  } catch {
    return { ok: false, errorKey: failed }
  }
}

function errorKeyFor(
  body: unknown,
  keys: Partial<Record<string, TKey>>,
): TKey | undefined {
  const code =
    body &&
    typeof body === 'object' &&
    'error' in body &&
    body.error &&
    typeof body.error === 'object' &&
    'code' in body.error
      ? String(body.error.code)
      : ''
  return keys[code]
}
