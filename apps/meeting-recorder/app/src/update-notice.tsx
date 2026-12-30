import { Button } from '@artifactshare/ui/button'
import { useState } from 'react'

import { updateApp } from './api'
import { ErrorNote, Offer } from './parts'
import { t } from './i18n/text.ts'

export function UpdateNotice() {
  const [state, setState] = useState<'idle' | 'updating' | 'failed'>('idle')
  const text = t().update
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
        title={text.title}
        action={
          <Button
            variant="outline"
            onClick={update}
            pending={state === 'updating'}
            pendingLabel={text.updating}
          >
            {' '}
            {text.action}
          </Button>
        }
      >
        {text.body}
      </Offer>
      {state === 'failed' && <ErrorNote>{text.failed}</ErrorNote>}
    </div>
  )
}
