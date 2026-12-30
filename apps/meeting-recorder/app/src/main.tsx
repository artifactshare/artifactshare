import { IconContext } from '@phosphor-icons/react'
import { Toaster } from '@artifactshare/ui/sonner'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { loadLanguage } from './api'
import { App } from './app'
import { languageOfBrowser, useLanguage } from './i18n/language.ts'
import { showLanguage } from './i18n/show-language.ts'
import { t } from './i18n/text.ts'
import { NoticeScreen } from './notice-screen'
import './app.css'

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root')

function Root() {
  useLanguage()
  return (
    <IconContext value={{ weight: 'bold', size: 16 }}>
      <TooltipProvider delayDuration={300} disableHoverableContent>
        {location.hash === '#notice' ? <NoticeScreen /> : <App />}
        <Toaster
          position="bottom-center"
          offset={{ bottom: 'var(--above-bars)' }}
          mobileOffset={{ bottom: 'var(--above-bars)' }}
          closeLabel={t().common.closeNotice}
        />
      </TooltipProvider>
    </IconContext>
  )
}

showLanguage(await loadLanguage().catch(languageOfBrowser))
createRoot(root).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
