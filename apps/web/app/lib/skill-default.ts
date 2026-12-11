import type { SkillSourceChangeRequest } from '@artifactshare/contract'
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
      return { ok: false, errorKey: errorKeyFor(answer) ?? failed }
    }
    return { ok: true }
  } catch {
    return { ok: false, errorKey: failed }
  }
}

function errorKeyFor(body: unknown): TKey | undefined {
  const code =
    body &&
    typeof body === 'object' &&
    'error' in body &&
    body.error &&
    typeof body.error === 'object' &&
    'code' in body.error
      ? String(body.error.code)
      : ''
  return ERROR_KEYS[code]
}
