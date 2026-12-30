import { Button } from '@artifactshare/ui/button'
import { useState } from 'react'

import { updateApp } from './api'
import { ErrorNote, Offer } from './parts'

export function UpdateNotice() {
  const [state, setState] = useState<'idle' | 'updating' | 'failed'>('idle')
  const update = async () => {
    setState('updating')
    try {
      await updateApp()
    } catch (e) {
      console.error(e)
      setState('failed')
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <Offer
        title="新しいバージョンがあります"
        action={
          <Button
            variant="outline"
            onClick={update}
            pending={state === 'updating'}
            pendingLabel="更新しています"
          >
            更新する
          </Button>
        }
      >
        更新すると、アプリがいったん閉じて、もう一度開きます。録音した会議はそのまま残ります
      </Offer>
      {state === 'failed' && (
        <ErrorNote>
          更新できませんでした。今のバージョンはそのまま使えます。時間をおいて、もう一度お試しください
        </ErrorNote>
      )}
    </div>
  )
}
