import { Button } from '@artifactshare/ui/button'
import { useState } from 'react'

import {
  type AgentSkill,
  installAgentSkill,
  loadAgentSkill,
  removeAgentSkill,
} from './api'
import { useLoad } from './hooks'
import { Done, ErrorNote, Offer } from './parts'
import { t } from './i18n/text.ts'

export function AgentSkillSection() {
  const [skill, setSkill] = useState<AgentSkill>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)

  useLoad('skill', loadAgentSkill, setSkill, console.error)

  if (!skill || skill.agents.length === 0) return null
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
      setSkill(await loadAgentSkill())
    } catch (e) {
      console.error(e)
    } finally {
      setBusy(false)
    }
  }
  const text = t().skill
  const agents = t().common.all(skill.agents)
  return (
    <div className="flex flex-col gap-2">
      <Offer
        title={text.title}
        action={
          <Button
            variant="outline"
            onClick={() =>
              change(skill.installed ? removeAgentSkill : installAgentSkill)
            }
            disabled={busy}
          >
            {skill.installed ? text.remove : text.install}
          </Button>
        }
      >
        {skill.installed ? (
          <Done role="status">{text.installed(agents)}</Done>
        ) : (
          text.body(agents)
        )}
      </Offer>
      {failed && <ErrorNote>{text.failed}</ErrorNote>}
    </div>
  )
}
