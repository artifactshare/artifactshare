import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { commands } from 'vitest/browser'
import '~/app.css'
import { LocaleProvider } from '~/hooks/use-t'
import { ProjectCandidatePicker } from '~/components/app/project-candidate-picker'
import type { MoveAudiencePreview } from '~/lib/move-audience-delta'
import { MoveShareableDialog } from './a.$id/+components/move-shareable-dialog'

const nobody = { count: 0, externalCount: 0, workspaceCount: 0, people: [] }

function preview(
  overrides: Partial<MoveAudiencePreview> = {},
): MoveAudiencePreview {
  return {
    alreadyThere: 0,
    keep: {
      changedFiles: 0,
      opensToLaterMembers: false,
      gained: nobody,
      lost: nobody,
    },
    share: null,
    keptPrivate: null,
    slack: null,
    ...overrides,
  }
}

// Authorization cases use real server queries; the empty-state case below
// separately checks the picker response interaction.
describe('authorized destination responses', () => {
  let root: Root
  let host: HTMLDivElement
  let router: ReturnType<typeof createMemoryRouter>
  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    router.dispose()
    host.remove()
    vi.unstubAllGlobals()
  })

  test.each(['en', 'ja'] as const)(
    'move pluralizes destination file counts (%s)',
    async (locale) => {
      let respond!: (value: Response) => void
      const response = new Promise<Response>((resolve) => {
        respond = resolve
      })
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) =>
          url.includes('move-audience')
            ? Promise.resolve(Response.json(preview()))
            : response,
        ),
      )
      router = createMemoryRouter([
        {
          path: '/',
          element: (
            <LocaleProvider locale={locale}>
              <MoveShareableDialog
                open
                onOpenChange={() => {}}
                shareableId="artifact"
                shareableTitle="Example"
              />
            </LocaleProvider>
          ),
        },
      ])
      await act(async () => root.render(<RouterProvider router={router} />))
      await act(async () => {
        respond(
          Response.json({
            kind: 'ok',
            shareable: {
              id: 'artifact',
              title: 'Example',
            },
            inbox: { isCurrent: true },
            projects: [0, 1, 2].map((fileCount) => ({
              containerId: `project-${fileCount}`,
              name: `Destination ${fileCount}`,
              fileCount,
              isCurrent: false,
            })),
          }),
        )
      })
      await vi.waitFor(() => {
        for (const n of [0, 1, 2]) {
          const option = [...document.querySelectorAll('[role="radio"]')].find(
            (node) => node.textContent?.includes(`Destination ${n}`),
          )
          expect(option?.textContent).toContain(
            locale === 'ja'
              ? `ファイル ${n} 件`
              : n === 1
                ? '1 file'
                : `${n} files`,
          )
          expect(option?.textContent).not.toContain('1 files')
        }
      })
    },
  )

  test.each(['en', 'ja'] as const)(
    'move offers the retained destination and says who will be able to view (%s)',
    async (locale) => {
      const destinations = await commands.projectPlacementDestinations(false)
      const control = await commands.projectPlacementDestinations(true)
      if (control.kind !== 'ok') throw new Error('missing control destinations')
      expect(
        control.projects.some(
          (project) => project.containerId === 'unavailable',
        ),
      ).toBe(true)
      let respond!: (value: Response) => void
      const response = new Promise<Response>((resolve) => {
        respond = resolve
      })
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) =>
          url.includes('move-audience')
            ? Promise.resolve(Response.json(preview()))
            : response,
        ),
      )
      router = createMemoryRouter([
        {
          path: '/',
          element: (
            <LocaleProvider locale={locale}>
              <MoveShareableDialog
                open
                onOpenChange={() => {}}
                shareableId="artifact"
                shareableTitle="Example"
              />
            </LocaleProvider>
          ),
        },
      ])
      await act(async () => root.render(<RouterProvider router={router} />))
      await act(async () => {
        respond(Response.json(destinations))
      })
      let option: HTMLButtonElement | undefined
      await vi.waitFor(() => {
        option = [
          ...document.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
        ].find((node) => node.textContent?.includes('Available destination'))
        expect(option).toBeDefined()
      })
      expect(document.body.textContent).not.toContain('Unavailable destination')
      if (!option) throw new Error('missing retained destination')
      await act(async () => option!.click())
      expect(option.getAttribute('aria-checked')).toBe('true')
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain(
          locale === 'en'
            ? 'Who can view stays the same.'
            : '閲覧できる人は変わりません。',
        ),
      )
    },
  )

  test.each([
    ['checked', true, false, {}],
    ['checked, without Slack', true, true, { slack_notify: false }],
    ['unchecked', false, false, { keep_visibility: true }],
  ] as const)(
    'move offers to share a private file with a members-only project (%s)',
    async (_name, share, mute, extra) => {
      const posted: unknown[] = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: RequestInit) => {
          if (!init && !url.includes('move-audience'))
            return Response.json({
              kind: 'ok',
              shareable: {
                id: 'artifact',
                title: 'Example',
              },
              inbox: { isCurrent: true },
              projects: [
                ['members', 'Members only'],
                ['everyone', 'Everyone project'],
              ].map(([containerId, name]) => ({
                containerId,
                name,
                fileCount: 0,
                isCurrent: false,
              })),
            })
          if (!init)
            return Response.json(
              url.includes('project=members')
                ? preview({
                    share: preview().keep,
                    slack: { channel: 'design', onKeep: false },
                  })
                : preview({ keptPrivate: 'workspace-project' }),
            )
          posted.push(JSON.parse(String(init.body)))
          return Response.json({
            kind: 'ok',
            containerId: 'members',
            containerName: 'Members only',
            audience: share
              ? { kind: 'adopted-project', from: 'private' }
              : { kind: 'kept-private', reason: 'requested' },
          })
        }),
      )
      const moved = vi.fn()
      router = createMemoryRouter([
        {
          path: '/',
          element: (
            <LocaleProvider locale="en">
              <MoveShareableDialog
                open
                onOpenChange={() => {}}
                shareableId="artifact"
                shareableTitle="Example"
                onMoved={moved}
              />
            </LocaleProvider>
          ),
        },
      ])
      await act(async () => root.render(<RouterProvider router={router} />))
      const radio = async (name: string) => {
        let option: HTMLButtonElement | undefined
        await vi.waitFor(() => {
          option = [
            ...document.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
          ].find((node) => node.textContent?.includes(name))
          expect(option).toBeDefined()
        })
        await act(async () => option!.click())
      }
      const checkbox = () =>
        document.querySelector<HTMLButtonElement>('[role="checkbox"]')

      await radio('Everyone project')
      await vi.waitFor(() =>
        expect(document.body.textContent).toContain(
          'Everyone in this workspace can view the destination project, but moving this file there does not share it with them.',
        ),
      )
      expect(checkbox()).toBeNull()

      await radio('Members only')
      await vi.waitFor(() =>
        expect(checkbox()?.getAttribute('aria-checked')).toBe('true'),
      )
      expect(
        document.querySelector('label[for="move-share-with-project"]')
          ?.textContent,
      ).toContain('Also share with project members')
      const slack = () =>
        [...document.querySelectorAll('label')].find((node) =>
          node.textContent?.includes('Do not notify Slack this time'),
        )
      expect(slack()).toBeDefined()
      expect(document.body.textContent).toContain(
        'Moving will post the file name and link to #design.',
      )
      if (mute) await act(async () => slack()!.click())
      if (!share) {
        await act(async () => checkbox()!.click())
        expect(slack()).toBeUndefined()
      }
      const move = [...document.querySelectorAll('button')].find((node) =>
        node.textContent?.startsWith('Move'),
      )
      await act(async () => move!.click())
      await vi.waitFor(() => expect(moved).toHaveBeenCalled())
      expect(posted).toEqual([
        { destination: { project_id: 'members' }, ...extra },
      ])
    },
  )

  test('candidate picker offers a workspace admin every workspace project, whoever created it', async () => {
    const candidates = await commands.projectPlacementCandidates(false)
    const selected = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(candidates)),
    )
    router = createMemoryRouter([
      {
        path: '/',
        element: (
          <ProjectCandidatePicker
            id="destination"
            purpose="bot-destination"
            value={null}
            onChange={selected}
          />
        ),
      },
    ])
    await act(async () => root.render(<RouterProvider router={router} />))
    await vi.waitFor(() =>
      expect(host.textContent).toContain('Available destination'),
    )
    const option = [...host.querySelectorAll('button')].find((node) =>
      node.textContent?.includes('Unavailable destination'),
    )
    expect(option).toBeDefined()
    if (!option) throw new Error("missing another creator's project")
    await act(async () => option.click())
    expect(selected).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'unavailable' }),
    )
  })

  test.each([false, true])(
    'candidate picker supports empty and populated responses (empty=%s)',
    async (empty) => {
      const selected = vi.fn()
      const project = {
        id: 'allowed',
        name: 'Available destination',
        baseVisibility: 'private',
        updatedAt: '2026-09-17T00:00:00.000Z',
      }
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json({
            projects: empty ? [] : [project],
            preferredProject: null,
            nextCursor: null,
          }),
        ),
      )
      router = createMemoryRouter([
        {
          path: '/',
          element: (
            <ProjectCandidatePicker
              id="destination"
              purpose="bot-destination"
              value={null}
              onChange={selected}
            />
          ),
        },
      ])
      root.render(<RouterProvider router={router} />)
      if (empty) {
        await vi.waitFor(() =>
          expect(host.textContent).toContain('No projects yet'),
        )
        expect(host.textContent).not.toContain('Available destination')
      } else {
        let option: HTMLButtonElement | undefined
        await vi.waitFor(() => {
          option = [...host.querySelectorAll('button')].find((node) =>
            node.textContent?.includes(project.name),
          )
          expect(option).toBeDefined()
        })
        if (!option) throw new Error('missing retained candidate')
        await act(async () => option!.click())
        expect(selected).toHaveBeenCalledWith(project)
      }
    },
  )
})
