import { CheckIcon, CopyIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Link } from 'react-router'
import { Button } from '@artifactshare/ui/button'
import { useCopyState } from '~/hooks/use-copy-state'
import { useT } from '~/hooks/use-t'
import { withLang } from '~/lib/connect-link'
import type { SkillAiSetup } from '~/lib/skill-ai-setup'
import { shownSkillTitle, skillStarter } from '~/lib/skill-starters'
import {
  AiRoutes,
  useRevalidateOnReturn,
} from '~/routes/_home/+components/home-ai-entry'
import type { SkillDefaultChain } from '~/services/skill/skill-default-chain.server'

export function SkillAiSetupPanel({
  setup,
  chain,
}: {
  setup: SkillAiSetup
  chain: SkillDefaultChain
}) {
  const { t } = useT()
  const [started, setStarted] = useState(false)
  useRevalidateOnReturn(setup === 'try' || (setup === 'connect' && started))
  if (setup === 'done') return null
  const copy = setup === 'connect' ? 'skills.setup.connect' : 'skills.setup.try'
  return (
    <section
      aria-labelledby="skill-ai-setup-title"
      className="border-border mb-6 rounded-[var(--r-lg)] border px-5 pt-5 pb-1"
    >
      <h2 id="skill-ai-setup-title" className="m-0 text-base font-semibold">
        {t(`${copy}.title`)}
      </h2>
      <p className="text-muted-foreground mt-1 mb-0 max-w-prose text-sm text-pretty">
        {t(`${copy}.lead`)}
      </p>
      {setup === 'connect' ? (
        <AiRoutes
          detailed
          primary
          chatBody={t('skills.setup.connect.chatBody')}
          onStart={() => setStarted(true)}
        />
      ) : (
        <FirstRequest chain={chain} />
      )}
    </section>
  )
}

function FirstRequest({ chain }: { chain: SkillDefaultChain }) {
  const { t, locale } = useT()
  const chosen = chain.user ?? chain.workspace
  const prompt = t('skills.setup.try.prompt', {
    title: chosen
      ? shownSkillTitle(t, chosen)
      : t(skillStarter(locale === 'ja' ? 'dads' : 'fluent').title),
  })
  const { state, copy } = useCopyState(prompt)
  const label = {
    idle: t('skills.detail.ask.copy'),
    copied: t('skills.copy.copied'),
    failed: t('skills.copy.failed'),
  }[state]
  return (
    <>
      <p className="bg-muted text-foreground mt-4 mb-0 rounded-[var(--r-md)] px-4 py-3 text-sm font-medium text-pretty [overflow-wrap:anywhere]">
        {prompt}
      </p>
      <div className="mt-3 mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="button" onClick={copy} className="max-tablet:min-h-11">
          {state === 'copied' ? (
            <CheckIcon weight="bold" aria-hidden="true" />
          ) : (
            <CopyIcon weight="bold" aria-hidden="true" />
          )}
          <span aria-live="polite">{label}</span>
        </Button>
        <Link
          to={withLang('/connect', locale)}
          className="text-link text-sm underline-offset-2 hover:underline"
        >
          {t('skills.setup.try.otherAi')}
        </Link>
      </div>
    </>
  )
}
