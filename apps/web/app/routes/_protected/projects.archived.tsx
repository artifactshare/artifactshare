import { useState, type ReactNode } from 'react'
import { Link, useRevalidator } from 'react-router'
import { StackIcon } from '@phosphor-icons/react'
import type { Route } from './+types/projects.archived'
import {
  DeleteProjectDialog,
  UnarchiveProjectButton,
} from '~/components/app/project-manage-dialogs'
import { ProjectPageBreadcrumb } from '~/components/app/project-page-breadcrumb'
import {
  AppPageHeader,
  AppPageHeaderActions,
  AppPageHeaderDescription,
  AppPageHeaderMain,
  AppPageHeaderTitle,
} from '~/components/app/app-page-header'
import { Button } from '@artifactshare/ui/button'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@artifactshare/ui/empty'
import { useRelativeTime } from '~/components/app/render-clock'
import { useT } from '~/hooks/use-t'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  listArchivedWorkspaceProjects,
  type ProjectSummary,
} from '~/modules/organize'
import { listMainClassName } from '~/components/app/page-shell-styles'
import { pageTitleMeta } from '~/lib/page-title'
type LoaderData = {
  projects: (ProjectSummary & { canManage: boolean })[]
  workspaceId: string
}

export async function loader({
  context,
}: Route.LoaderArgs): Promise<LoaderData> {
  const user = requireUser(context)

  const projects = await listArchivedWorkspaceProjects(
    createDb(),
    user.workspaceId,
    user,
  )

  return { projects, workspaceId: user.workspaceId }
}

export default function ArchivedProjects({ loaderData }: Route.ComponentProps) {
  const formatRelative = useRelativeTime()
  const { tPlural, t, locale } = useT()
  const revalidator = useRevalidator()
  const { projects, workspaceId } = loaderData
  const [deleteTarget, setDeleteTarget] = useState<ProjectSummary | null>(null)

  const refresh = () => revalidator.revalidate()

  return (
    <>
      <main className={listMainClassName}>
        <ProjectPageBreadcrumb title={t('projectArchive.breadcrumb')} />

        <AppPageHeader>
          <AppPageHeaderMain>
            <AppPageHeaderTitle>
              {t('projectArchive.listTitle')}
            </AppPageHeaderTitle>
            <AppPageHeaderDescription>
              {t('projectArchive.listDescription')}
            </AppPageHeaderDescription>
          </AppPageHeaderMain>
          <AppPageHeaderActions>
            <Button asChild variant="outline" size="sm">
              <Link to="/projects">{t('projectArchive.backToProjects')}</Link>
            </Button>
          </AppPageHeaderActions>
        </AppPageHeader>

        {projects.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon" aria-hidden="true">
                <StackIcon size={16} />
              </EmptyMedia>
              <EmptyTitle role="heading" aria-level={2}>
                {t('projectArchive.emptyTitle')}
              </EmptyTitle>
              <EmptyDescription>
                {t('projectArchive.emptyBody')}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="mt-2 list-none p-0">
            {projects.map((project) => {
              return (
                <ArchivedProjectRow key={project.id}>
                  <span
                    className="bg-muted text-muted-foreground grid size-8 shrink-0 place-items-center rounded-md"
                    aria-hidden="true"
                  >
                    <StackIcon size={16} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <strong className="block truncate text-sm">
                      {project.name}
                    </strong>
                    <small className="text-muted-foreground block truncate text-xs">
                      {tPlural('project.fileCount', project.fileCount)}
                      {project.archivedAt
                        ? ` · ${t('projectArchive.archivedAt', {
                            time: formatRelative(project.archivedAt, locale),
                          })}`
                        : ''}
                    </small>
                  </div>
                  {project.canManage ? (
                    <div className="max-nav:flex-col max-nav:items-stretch flex shrink-0 gap-2">
                      <UnarchiveProjectButton
                        projectId={project.id}
                        projectName={project.name}
                        onSuccess={refresh}
                      >
                        {t('projectArchive.unarchive')}
                      </UnarchiveProjectButton>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setDeleteTarget(project)}
                      >
                        {t('project.delete')}
                      </Button>
                    </div>
                  ) : null}
                </ArchivedProjectRow>
              )
            })}
          </ul>
        )}
      </main>

      {deleteTarget ? (
        <DeleteProjectDialog
          open={deleteTarget !== null}
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null)
          }}
          projectId={deleteTarget.id}
          projectName={deleteTarget.name}
          isEmpty={deleteTarget.fileCount === 0}
          onSuccess={() => {
            setDeleteTarget(null)
            refresh()
          }}
        />
      ) : null}
    </>
  )
}

function ArchivedProjectRow({ children }: { children: ReactNode }) {
  return (
    <li className="border-divider flex items-center gap-3.5 border-t px-1 py-3.5">
      {children}
    </li>
  )
}

export const meta = pageTitleMeta('projectArchive.listTitle')
