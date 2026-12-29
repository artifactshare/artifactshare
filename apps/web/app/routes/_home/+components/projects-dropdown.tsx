import { CaretDownIcon, StackIcon } from '@phosphor-icons/react'
import { Link, useLocation } from 'react-router'
import { topbarClassName } from '~/components/app/navigation-link'
import { ProjectMark } from '~/components/app/project-mark'
import { ProjectNewBadge } from '~/components/app/project-new-badge'
import { Button } from '@artifactshare/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@artifactshare/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@artifactshare/ui/tooltip'
import { useT } from '~/hooks/use-t'
import { cn } from '@artifactshare/ui/utils'
import {
  topbarNavIconClassName,
  topbarNavItemClassName,
  topbarNavLabelClassName,
} from './primary-nav'
import type { JoinedProjectNav } from '~/components/app/menu-items'

export function ProjectsDropdown({
  joinedProjects,
}: {
  joinedProjects: JoinedProjectNav[]
}) {
  const { t } = useT()
  const { pathname } = useLocation()
  const isCurrent =
    pathname === '/projects' || pathname.startsWith('/projects/')
  return (
    <span>
      {/* Hover 開閉は、隣のナビへ移動するだけでメニューが重なるため使わない。 */}
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className={cn(
                  topbarClassName,
                  topbarNavItemClassName,
                  'max-nav:hidden aria-expanded:text-muted-foreground hover:aria-expanded:bg-accent hover:aria-expanded:text-foreground max-wide:w-auto max-wide:gap-0.5 max-wide:px-1.5 cursor-pointer aria-expanded:bg-transparent',
                )}
                aria-label={t('tb.projects')}
                aria-current={isCurrent ? 'page' : undefined}
              >
                <StackIcon
                  size={16}
                  weight={isCurrent ? 'fill' : undefined}
                  className={topbarNavIconClassName}
                  aria-hidden="true"
                />
                <span className={topbarNavLabelClassName}>
                  {t('tb.projects')}
                </span>
                <CaretDownIcon size={12} aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent className="wide:hidden">
            {t('tb.projects')}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start" className="min-w-64">
          {joinedProjects.map((project) => (
            <DropdownMenuItem key={project.id} asChild>
              <Link
                to={`/projects/${project.id}`}
                className="flex w-full min-w-0 items-center gap-2"
              >
                <ProjectMark id={project.id} name={project.name} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{project.name}</span>
                  {project.workspaceName ? (
                    <span className="text-muted-foreground block truncate text-xs">
                      {project.workspaceName}
                    </span>
                  ) : null}
                </span>
                <ProjectNewBadge count={project.newCount} />
              </Link>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link to="/projects" className="text-link">
              {t('home.allProjects')}
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}
