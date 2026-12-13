import { createCookie } from 'react-router'
import type { SkillPosted } from './skill-source-form'

const notice = createCookie('skill-posted', {
  path: '/skills',
  httpOnly: true,
  sameSite: 'lax',
  maxAge: 60,
})

export async function skillPostedCookie(
  skillId: string,
  result: {
    created: boolean
    changed: boolean
    switched?: boolean
    number: number
  },
) {
  const posted = result.created
    ? 'new'
    : result.changed
      ? `v${result.number}`
      : result.switched
        ? 'source'
        : 'same'
  return await notice.serialize({ skillId, posted })
}

function readPosted(value: unknown): SkillPosted | null {
  if (value === 'new') return { kind: 'created' }
  if (value === 'same') return { kind: 'same' }
  if (value === 'source') return { kind: 'source' }
  const number =
    typeof value === 'string'
      ? /^v([1-9][0-9]{0,8})$/u.exec(value)?.[1]
      : undefined
  return number ? { kind: 'version', number: Number(number) } : null
}

export async function readSkillPostedCookie(
  request: Request,
  skillId: string,
): Promise<{ posted: SkillPosted | null; clearCookie: string } | null> {
  const value: unknown = await notice.parse(request.headers.get('Cookie'))
  if (typeof value !== 'object' || value === null) return null
  const { skillId: postedId, posted } = value as Record<string, unknown>
  if (postedId !== skillId) return null
  return {
    posted: readPosted(posted),
    clearCookie: await notice.serialize('', { maxAge: 0 }),
  }
}
