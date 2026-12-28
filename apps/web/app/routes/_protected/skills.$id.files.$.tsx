import { Link } from 'react-router'
import type { Route } from './+types/skills.$id.files.$'
import {
  AppPageHeader,
  AppPageHeaderMain,
  AppPageHeaderTitle,
} from '~/components/app/app-page-header'
import { listMainClassName } from '~/components/app/page-shell-styles'
import { useT } from '~/hooks/use-t'
import { formatBytes } from '~/lib/format'
import { pageTitle } from '~/lib/page-title'
import { shownSkillTitle } from '~/lib/skill-starters'
import {
  SkillsBreadcrumb,
  skillFileHref,
  skillLinkClassName,
} from './+components/skill-catalog'
import { loadSkillFilePage } from './+lib/skills.server'

export function loader({ context, params, request }: Route.LoaderArgs) {
  return loadSkillFilePage(context, params.id, params['*'], request)
}

function shownPath(path: string) {
  return path.replace(/^\//u, '')
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return []
  return pageTitle(`${shownPath(loaderData.path)} · ${loaderData.skill.title}`)
}

export default function SkillFilePage({ loaderData }: Route.ComponentProps) {
  const { t } = useT()
  const { skill, version, files, path, size, content } = loaderData
  const file = shownPath(path)
  const linkedVersion = version.current ? null : version.number
  return (
    <main className={listMainClassName}>
      <SkillsBreadcrumb
        skill={{ id: skill.id, title: shownSkillTitle(t, skill) }}
        current={file}
      />
      <AppPageHeader>
        <AppPageHeaderMain>
          <AppPageHeaderTitle className="font-mono text-lg [overflow-wrap:anywhere]">
            {file}
          </AppPageHeaderTitle>
          <p className="text-muted-foreground mt-1 text-xs">
            {[
              `v${version.number}`,
              t(version.current ? 'skills.file.current' : 'skills.file.past'),
              formatBytes(size),
            ].join(' · ')}
          </p>
        </AppPageHeaderMain>
      </AppPageHeader>
      <div className="left-nav:content-narrow:flex flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(10rem,14rem)] lg:items-start">
        {content.kind === 'text' ? (
          <pre className="border-border bg-muted text-foreground m-0 min-w-0 rounded-[var(--r-lg)] border px-4 py-3 font-mono text-xs leading-(--lh-loose) [overflow-wrap:anywhere] whitespace-pre-wrap">
            {content.text}
          </pre>
        ) : (
          <p className="text-muted-foreground m-0 text-sm text-pretty">
            {t(
              content.kind === 'binary'
                ? 'skills.file.binary'
                : 'skills.file.tooLarge',
            )}
          </p>
        )}
        <nav aria-labelledby="skill-file-list-title" className="min-w-0">
          <h2
            id="skill-file-list-title"
            className="text-muted-foreground m-0 mb-2 text-xs font-medium"
          >
            {t('skills.file.files', { n: String(version.number) })}
          </h2>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0 font-mono text-xs">
            {files.map((entry) =>
              entry.path === path ? (
                <li
                  key={entry.path}
                  aria-current="page"
                  className="text-foreground py-1 font-medium wrap-break-word"
                >
                  {shownPath(entry.path)}
                </li>
              ) : (
                <li key={entry.path} className="min-w-0">
                  <Link
                    to={skillFileHref(skill.id, entry.path, linkedVersion)}
                    viewTransition
                    className={`${skillLinkClassName} block py-1 wrap-break-word`}
                  >
                    {shownPath(entry.path)}
                  </Link>
                </li>
              ),
            )}
          </ul>
        </nav>
      </div>
    </main>
  )
}
