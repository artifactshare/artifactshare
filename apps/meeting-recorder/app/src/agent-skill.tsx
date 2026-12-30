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
  const agents = skill.agents.join('、')
  return (
    <div className="flex flex-col gap-2">
      <Offer
        title="AI エージェントで会議の内容を使う"
        action={
          <Button
            variant="outline"
            onClick={() =>
              change(skill.installed ? removeAgentSkill : installAgentSkill)
            }
            disabled={busy}
          >
            {skill.installed ? '使えないようにする' : '使えるようにする'}
          </Button>
        }
      >
        {skill.installed ? (
          <Done role="status">
            {agents} で「今日の会議で決まったことは？」のように聞けます
          </Done>
        ) : (
          `${agents} に、会議を探して読むためのファイルを追加します。読み取った文字起こしと議事録は、その AI のサービスに送られます。音声は送りません`
        )}
      </Offer>
      {failed && (
        <ErrorNote>
          設定を変更できませんでした。Mac
          では、アプリを「アプリケーション」フォルダに入れてから、もう一度お試しください
        </ErrorNote>
      )}
    </div>
  )
}
