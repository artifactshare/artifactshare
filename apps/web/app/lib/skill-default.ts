import type { TKey } from '~/i18n/messages'

type SaveDefaultSkillResult = { ok: true } | { ok: false; errorKey: TKey }

const ERROR_KEYS: Partial<Record<string, TKey>> = {
  'skill-not-shared-with-project': 'skill.default.error.notShared',
  forbidden: 'skill.default.error.forbidden',
  'project-archived': 'skill.default.error.archived',
  'not-found': 'skill.default.error.notFound',
}

export async function saveDefaultSkill(target: {
  projectId: string | null
  skillId: string | null
}): Promise<SaveDefaultSkillResult> {
  try {
    const response = await fetch('/api/cli/skills/default', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        skill_id: target.skillId,
        ...(target.projectId === null ? {} : { project_id: target.projectId }),
      }),
    })
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null)
      return { ok: false, errorKey: errorKeyFor(body) }
    }
    return { ok: true }
  } catch {
    return { ok: false, errorKey: 'skill.default.error.failed' }
  }
}

function errorKeyFor(body: unknown): TKey {
  const code =
    body &&
    typeof body === 'object' &&
    'error' in body &&
    body.error &&
    typeof body.error === 'object' &&
    'code' in body.error
      ? String(body.error.code)
      : ''
  return ERROR_KEYS[code] ?? 'skill.default.error.failed'
}
