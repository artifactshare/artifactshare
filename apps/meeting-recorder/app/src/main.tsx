import { IconContext } from '@phosphor-icons/react'
import { Toaster } from '@artifactshare/ui/sonner'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './app'
import { NoticeScreen } from './notice-screen'
import './app.css'

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root')
createRoot(root).render(
  <StrictMode>
    <IconContext value={{ weight: 'bold', size: 16 }}>
      <TooltipProvider delayDuration={300} disableHoverableContent>
        {location.hash === '#notice' ? <NoticeScreen /> : <App />}
        <Toaster
          position="bottom-center"
          offset={{ bottom: 'var(--above-bars)' }}
          mobileOffset={{ bottom: 'var(--above-bars)' }}
          closeLabel="通知を閉じる"
        />
      </TooltipProvider>
    </IconContext>
  </StrictMode>,
)
