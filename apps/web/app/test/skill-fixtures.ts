import type { DatabaseSync } from 'node:sqlite'
import { SkillPublishResponseSchema } from '@artifactshare/contract'
import type { SessionUser } from '~/lib/user'
import { action as publishAction } from '~/routes/api.cli.skills'
import { routeContext } from './route-args'

const AT = '2026-01-01T00:00:00.000Z'

export const SKILL_FOLDER = {
  'SKILL.md': `---
name: weekly-report
description: Writes the weekly report from the team's notes.
---

# Weekly report

Read references/format.md, then run scripts/count_words.py.
`,
  'references/format.md': '# Format\n\nOne heading per project.\n',
  'scripts/count_words.py':
    'import sys\nprint(len(sys.stdin.read().split()))\n',
  'scripts/fetch_rates.py': 'import urllib.request\n',
}

export const SKILL_USERS = {
  owner: { id: 'u1', workspaceId: 'ws1' },
  member: { id: 'u2', workspaceId: 'ws1' },
  admin: { id: 'u3', workspaceId: 'ws1' },
  outsider: { id: 'x1', workspaceId: 'ws2' },
} as const

export function seedSkillWorkspaces(sqlite: DatabaseSync) {
  const users = Object.values(SKILL_USERS)
  sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, link_sharing_enabled, created_at)
      VALUES ('ws1', 'example.com', 'One', 1, '${AT}'),
             ('ws2', 'example.org', 'Two', 1, '${AT}');
    ${users
      .map(
        (user) => `
    INSERT INTO users (
      id, email, email_verified, name, created_at, updated_at, workspace_id
    ) VALUES ('${user.id}', '${user.id}@example.test', 1, '${user.id}',
      '${AT}', '${AT}', '${user.workspaceId}');
    INSERT INTO workspace_members (
      workspace_id, user_id, role, status, created_at, updated_at
    ) VALUES ('${user.workspaceId}', '${user.id}',
      '${user.id === 'u3' ? 'admin' : 'member'}', 'active', '${AT}', '${AT}');
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
      updated_at
    ) VALUES ('inbox-${user.id}', '${user.workspaceId}', 'inbox', '${user.id}',
      '${user.id}', 'Files', '${AT}', '${AT}');`,
      )
      .join('\n')}
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
      updated_at
    ) VALUES ('p1', 'ws1', 'project', NULL, 'u1', 'Reports', '${AT}', '${AT}');
  `)
}

export function shareSkill(
  sqlite: DatabaseSync,
  skillId: string,
  emails: readonly string[] = [`${SKILL_USERS.outsider.id}@example.test`],
) {
  sqlite
    .prepare("UPDATE shareables SET visibility = 'workspace' WHERE id = ?")
    .run(skillId)
  const grant = sqlite.prepare(
    `INSERT INTO shareable_grants (shareable_id, granted_email, granted_at, granted_by)
     SELECT id, ?, '${AT}', owner_user_id FROM shareables WHERE id = ?`,
  )
  for (const email of emails) grant.run(email, skillId)
}

export async function publishSkillFolder(
  user: SessionUser,
  folder: Record<string, string> = SKILL_FOLDER,
  fields: Record<string, string> = {},
) {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.append(name, value)
  for (const [path, content] of Object.entries(folder))
    form.append('file', new File([content], path))
  const response = await publishAction({
    request: new Request('https://artifactshare.test/api/cli/skills', {
      method: 'POST',
      body: form,
    }),
    context: routeContext({ user, authSource: 'bearer' }),
    params: {},
  } as never)
  return SkillPublishResponseSchema.parse(await response.json())
}
