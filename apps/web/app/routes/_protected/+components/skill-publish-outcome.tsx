import { WarningIcon } from '@phosphor-icons/react'
import { Link } from 'react-router'
import { Button } from '~/components/ui/button'
import { useT } from '~/hooks/use-t'
import type { Locale, TKey } from '~/i18n/messages'
import type { Translator } from '~/lib/i18n'
import {
  SKILL_ONLY_ME_PLACE,
  type SkillAtPlace,
  type SkillPlace,
  type SkillPostBlock,
  type SkillSourceCheck,
  type SkillSourceName,
} from '~/lib/skill-source-form'
import type { SkillPublishPlan } from '../+lib/skill-publish-plan'
import { skillLinkClassName } from './skill-catalog'

export const SKILL_OUTCOME_ID = 'skill-source-outcome'

const SEPARATE_LINKS = 3
const SENTENCE_GAP = { en: ' ', ja: '' } as const satisfies Record<
  Locale,
  string
>

const BLOCK_KEYS = {
  'key-kind-mismatch': 'skills.publish.problem.keyKindMismatch',
  'key-target-moved': 'skills.publish.problem.keyTargetMoved',
} as const satisfies Record<SkillPostBlock, TKey>

type Found = Extract<SkillSourceCheck, { ok: true }>
type Own = NonNullable<SkillAtPlace['own']>
type Line = { key: string; text: string; warning: boolean }

export function joinSentences(locale: Locale, sentences: string[]) {
  return sentences.join(SENTENCE_GAP[locale])
}

export function placeLabel(t: Translator['t'], place: SkillPlace) {
  if (place.kind === 'only-me') return t('skills.publish.place.onlyMe')
  if (place.kind === 'project')
    return t('skills.publish.place.project', { name: place.name })
  return t('skills.publish.place.elsewhere')
}

export function sourceText(t: Translator['t'], source: SkillSourceName) {
  const folder = source.path
    ? `${source.repository} › ${source.path}`
    : source.repository
  if (source.ref === null) return folder
  const ref = source.commit
    ? t('skills.publish.source.commit', { sha: source.ref })
    : source.ref
  return `${folder} · ${ref}`
}

function destinationPlace(found: Found, destination: string): SkillPlace {
  const project = found.projects.find((choice) => choice.id === destination)
  return project
    ? { kind: 'project', id: project.id, name: project.name }
    : { kind: 'only-me' }
}

function ownLines(t: Translator['t'], found: Found, own: Own): Line[] {
  const source: Line[] = own.sourceChanges
    ? [
        {
          key: 'source',
          warning: true,
          text: own.source
            ? t('skills.publish.outcome.sourceSwitch', {
                old: sourceText(t, own.source),
                new: sourceText(t, found.skill.source),
              })
            : t('skills.publish.outcome.sourceAdd', {
                new: sourceText(t, found.skill.source),
              }),
        },
      ]
    : []
  if (!own.sameFiles)
    return [
      {
        key: 'own',
        warning: false,
        text: t('skills.publish.outcome.update', {
          name: found.skill.name,
          n: String(own.version),
          next: String(own.version + 1),
        }),
      },
      ...source,
    ]
  const same = {
    key: 'own',
    warning: false,
    text: t('skills.publish.outcome.same', { n: String(own.version) }),
  }
  return own.sourceChanges
    ? [same, ...source]
    : [
        same,
        {
          key: 'follow',
          warning: false,
          text: t('skills.publish.outcome.followOnPage'),
        },
      ]
}

function separateLine(
  t: Translator['t'],
  found: Found,
  plan: SkillPublishPlan,
  place: string,
): Line[] {
  const separate = plan.at?.separate ?? []
  const [only, ...more] = separate
  if (!only) return []
  const also = Boolean(plan.at?.own) || plan.submit === null
  const vars = { place, name: found.skill.name }
  const text =
    more.length === 0 && only.mine
      ? t(
          also
            ? 'skills.publish.outcome.alsoSeparateMine'
            : 'skills.publish.outcome.separateMine',
          vars,
        )
      : more.length === 0 && only.ownerName
        ? t(
            also
              ? 'skills.publish.outcome.alsoSeparate'
              : 'skills.publish.outcome.separate',
            { ...vars, owner: only.ownerName },
          )
        : t(
            also
              ? 'skills.publish.outcome.alsoSeparateMany'
              : 'skills.publish.outcome.separateMany',
            vars,
          )
  return [{ key: 'separate', warning: true, text }]
}

function mainLines(
  t: Translator['t'],
  found: Found,
  plan: SkillPublishPlan,
  here: string,
): Line[] {
  const at = plan.at
  if (at?.own) return ownLines(t, found, at.own)
  if (at?.moved)
    return [
      {
        key: 'moved',
        warning: true,
        text: t('skills.publish.outcome.moved', { from: here }),
      },
    ]
  if (plan.blocked)
    return [
      { key: 'blocked', warning: true, text: t(BLOCK_KEYS[plan.blocked]) },
    ]
  return [
    { key: 'create', warning: false, text: t('skills.publish.outcome.create') },
  ]
}

function skillOutcomeLines(
  t: Translator['t'],
  found: Found,
  destination: string,
  plan: SkillPublishPlan,
): Line[] {
  const here = placeLabel(t, destinationPlace(found, destination))
  return [
    ...mainLines(t, found, plan, here),
    ...separateLine(t, found, plan, here),
  ]
}

export function useSkillOutcomeText() {
  const { t, locale } = useT()
  return (found: Found, destination: string, plan: SkillPublishPlan) =>
    joinSentences(
      locale,
      skillOutcomeLines(t, found, destination, plan).map((line) => line.text),
    )
}

function SeparateLink({
  skill,
  name,
}: {
  skill: SkillAtPlace['separate'][number]
  name: string
}) {
  const { t } = useT()
  return (
    <Link to={`/skills/${skill.id}`} className={skillLinkClassName}>
      {skill.mine
        ? t('skills.publish.separate.linkMine', { name })
        : skill.ownerName
          ? t('skills.publish.separate.link', { owner: skill.ownerName, name })
          : t('skills.publish.separate.linkSomeone', { name })}
    </Link>
  )
}

function choosablePlace(plan: SkillPublishPlan, destination: string) {
  const moved = plan.at?.own ? null : (plan.at?.moved ?? null)
  if (!moved || moved.to.kind === 'elsewhere') return null
  const place = moved.to.kind === 'project' ? moved.to.id : SKILL_ONLY_ME_PLACE
  return place === destination ? null : { place, to: moved.to }
}

export function SkillPublishOutcome({
  found,
  destination,
  plan,
  onChoose,
}: {
  found: Found
  destination: string
  plan: SkillPublishPlan
  onChoose: (place: string) => void
}) {
  const { t } = useT()
  const lines = skillOutcomeLines(t, found, destination, plan)
  const name = found.skill.name
  const own = plan.at?.own ?? null
  const choose = choosablePlace(plan, destination)
  const separate = plan.at?.separate ?? []
  const hidden = separate.length - SEPARATE_LINKS
  const actions = [
    own && plan.submit !== null ? (
      <li key="own">
        <Link to={`/skills/${own.id}`} className={skillLinkClassName}>
          {t('skills.publish.openSkill', { name })}
        </Link>
      </li>
    ) : null,
    choose ? (
      <li key="choose">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-sm:min-h-11"
          onClick={() => onChoose(choose.place)}
        >
          {t('skills.publish.choosePlace', {
            place: placeLabel(t, choose.to),
          })}
        </Button>
      </li>
    ) : null,
    ...separate.slice(0, SEPARATE_LINKS).map((skill) => (
      <li key={skill.id}>
        <SeparateLink skill={skill} name={name} />
      </li>
    )),
    hidden > 0 ? (
      <li key="more" className="text-muted-foreground">
        {t('skills.publish.separate.more', { n: String(hidden) })}
      </li>
    ) : null,
  ].filter(Boolean)
  return (
    <div id={SKILL_OUTCOME_ID} className="flex flex-col gap-2 text-sm">
      {lines.map((line) =>
        line.warning ? (
          <p
            key={line.key}
            className="text-foreground m-0 flex min-w-0 items-start gap-2 text-pretty"
          >
            <WarningIcon
              aria-hidden="true"
              className="text-warning mt-0.5 size-4 shrink-0"
            />
            <span className="min-w-0 wrap-break-word">{line.text}</span>
          </p>
        ) : (
          <p
            key={line.key}
            className="text-foreground m-0 min-w-0 text-pretty wrap-break-word"
          >
            {line.text}
          </p>
        ),
      )}
      {actions.length > 0 ? (
        <ul className="m-0 flex list-none flex-wrap items-center gap-x-4 gap-y-2 p-0">
          {actions}
        </ul>
      ) : null}
    </div>
  )
}
