import { Button } from '@artifactshare/ui/button'
import { WarningCircleIcon } from '@phosphor-icons/react'
import { type ReactNode, useState } from 'react'

import {
  type AgentSkill,
  installAgentSkill,
  loadAgentSkill,
  removeAgentSkill,
} from './api'
import { focusOnce, useLoad } from './hooks'
import { CopyButton, DetailTop, Done, ErrorNote, Heading } from './parts'
import { PromptText } from './prompt-text'
import { t } from './i18n/text.ts'

export function useAgentSkill() {
  const [skill, setSkill] = useState<AgentSkill>()
  useLoad('skill', loadAgentSkill, setSkill, console.error)
  return [skill, setSkill] as const
}

export function AgentSkillSection({
  skill,
  onSkill,
  takesFocus,
  onOpen,
}: {
  skill: AgentSkill | undefined
  onSkill: (skill: AgentSkill) => void
  takesFocus: boolean
  onOpen: () => void
}) {
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)

  if (!skill || skill.places.length === 0) return null
  const change = async (work: () => Promise<void>) => {
    setBusy(true)
    setFailed(false)
    try {
      await work()
    } catch (e) {
      console.error(e)
      setFailed(true)
    }
    try {
      onSkill(await loadAgentSkill())
    } catch (e) {
      console.error(e)
    } finally {
      setBusy(false)
    }
  }
  const text = t().skill
  const agents = t().common.all(skill.agents)
  const isTaken = skill.agents.length === 0
  return (
    <section className="flex flex-col items-start gap-3 text-sm">
      <Heading>{text.title}</Heading>
      {skill.installed ? (
        <Done role="status">{text.installed(agents)}</Done>
      ) : (
        <p className="text-muted-foreground text-pretty">
          {isTaken ? text.holds.other : text.body(agents)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {!isTaken && (
          <Button
            variant="outline"
            onClick={() =>
              change(skill.installed ? removeAgentSkill : installAgentSkill)
            }
            disabled={busy}
          >
            {skill.installed ? text.remove : text.install}
          </Button>
        )}
        <Button
          ref={takesFocus ? focusOnce : undefined}
          variant="outline"
          onClick={onOpen}
        >
          {text.open}
        </Button>
      </div>
      {failed && <ErrorNote>{text.failed}</ErrorNote>}
    </section>
  )
}

export function AgentSkillDetails({
  skill,
  onBack,
}: {
  skill: AgentSkill
  onBack: () => void
}) {
  const text = t().skill
  return (
    <>
      <DetailTop title={text.details} onBack={onBack} />
      <p className="text-muted-foreground mt-3 text-sm text-pretty">
        {text.about}
      </p>
      <div className="mt-8 flex flex-col gap-10 text-sm">
        <section>
          <Heading>{text.places}</Heading>
          <dl className="border-divider mt-3 border-t">
            {skill.places.map(({ agents, file, holds }) => (
              <Row key={file} name={t().common.all(agents)}>
                <span className="block font-mono text-xs leading-(--lh-prose) wrap-anywhere">
                  {file}
                </span>
                {holds === 'other' ? (
                  <span className="flex items-start gap-1 text-xs">
                    <WarningCircleIcon
                      className="mt-0.5 shrink-0"
                      aria-hidden="true"
                    />
                    {text.holds.other}
                  </span>
                ) : (
                  <span className="text-muted-foreground block text-xs">
                    {text.holds[holds]}
                  </span>
                )}
              </Row>
            ))}
          </dl>
        </section>
        <Contents file={skill.text} />
      </div>
    </>
  )
}

function Contents({ file }: { file: string }) {
  const text = t().skill
  const [, head = '', body = file] =
    /^---\n(.*?)\n---\n(.*)$/s.exec(file.replaceAll('\r\n', '\n')) ?? []
  const description = /^description: (.+)$/m.exec(head)?.[1]
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <Heading>{text.contents}</Heading>
        <CopyButton size="sm" label={text.copy} text={() => file} />
      </div>
      {description && (
        <dl className="border-divider border-t">
          <Row name={text.when}>
            <span lang="ja">{description}</span>
          </Row>
        </dl>
      )}
      <div lang="ja">
        <PromptText text={body.replace(/<!--.*?-->/s, '').trim()} slots={[]} />
      </div>
    </section>
  )
}

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="border-divider flex flex-wrap gap-x-6 gap-y-1 border-b py-3">
      <dt className="w-44 font-semibold">{name}</dt>
      <dd className="min-w-0 flex-1 basis-72 text-pretty">{children}</dd>
    </div>
  )
}
