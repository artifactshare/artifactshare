import type { ProjectAccess } from '~/modules/access'

export function testProjectAccess(projectId: string, viewerUserId: string) {
  return { projectId, viewerUserId } as ProjectAccess
}
