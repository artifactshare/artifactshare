import { useLocation } from 'react-router'
import { MenuRow } from '~/components/app/menu-row'
import { ProjectMark } from '~/components/app/project-mark'
import { ProjectNewBadge } from '~/components/app/project-new-badge'
import { useT } from '~/hooks/use-t'
import {
  PROJECTS_IN_MENU,
  isNavItemCurrent,
  primaryNav,
  projectsNavItem,
  type NavItem,
  type OptionalPages,
} from './menu-items'
import type { JoinedProjectNav } from './primary-nav'

export interface NavMenuData extends OptionalPages {
  joinedProjects?: JoinedProjectNav[]
}

const NO_PROJECTS: JoinedProjectNav[] = []

export function NavMenuLink({
  item,
  onNavigate,
}: {
  item: NavItem
  onNavigate?: () => void
}) {
  const { t } = useT()
  const { pathname } = useLocation()
  return (
    <MenuRow
      to={item.to}
      icon={item.icon}
      label={t(item.label)}
      current={isNavItemCurrent(item, pathname)}
      onClick={onNavigate}
    />
  )
}

export function NavMenu({
  joinedProjects = NO_PROJECTS,
  skills,
  meetings,
  onNavigate,
}: NavMenuData & { onNavigate?: () => void }) {
  const { t } = useT()
  const { pathname } = useLocation()
  const projects = joinedProjects.slice(0, PROJECTS_IN_MENU).map((project) => {
    const to = `/projects/${project.id}`
    return { ...project, to, current: isNavItemCurrent({ to }, pathname) }
  })
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {primaryNav({ skills, meetings }).map((item) => (
        <li key={item.to}>
          <NavMenuLink item={item} onNavigate={onNavigate} />
        </li>
      ))}
      <li className="mt-3">
        <MenuRow
          to={projectsNavItem.to}
          icon={projectsNavItem.icon}
          label={t(projectsNavItem.label)}
          current={
            isNavItemCurrent(projectsNavItem, pathname) &&
            !projects.some((project) => project.current)
          }
          onClick={onNavigate}
        />
        {projects.length > 0 ? (
          <ul
            aria-label={t('tb.joinedProjects')}
            className="m-0 mt-1 flex list-none flex-col gap-1 p-0 pl-3 [--project-mark-size:var(--spacing-5)]"
          >
            {projects.map((project) => (
              <li key={project.id}>
                <MenuRow
                  to={project.to}
                  mark={<ProjectMark id={project.id} name={project.name} />}
                  label={project.name}
                  detail={project.workspaceName}
                  trailing={<ProjectNewBadge count={project.newCount} />}
                  current={project.current}
                  onClick={onNavigate}
                />
              </li>
            ))}
            {joinedProjects.length > PROJECTS_IN_MENU ? (
              <li>
                <MenuRow
                  to={projectsNavItem.to}
                  label={t('home.allProjects')}
                  current={false}
                  onClick={onNavigate}
                />
              </li>
            ) : null}
          </ul>
        ) : null}
      </li>
    </ul>
  )
}
