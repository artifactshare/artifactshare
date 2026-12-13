import { createCookie, redirect } from 'react-router'

const notice = createCookie('project-replayed', {
  path: '/projects',
  httpOnly: true,
  sameSite: 'lax',
  maxAge: 60,
})

export async function openReplayedProject(projectId: string) {
  return redirect(`/projects/${projectId}`, {
    headers: { 'Set-Cookie': await notice.serialize(projectId) },
  })
}

export async function readProjectReplayed(
  request: Request,
  projectId: string,
): Promise<{ clearCookie: string } | null> {
  const value: unknown = await notice.parse(request.headers.get('Cookie'))
  if (value !== projectId) return null
  return { clearCookie: await notice.serialize('', { maxAge: 0 }) }
}
