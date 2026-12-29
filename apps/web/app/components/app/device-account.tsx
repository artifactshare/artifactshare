import { Alert, AlertDescription } from '@artifactshare/ui/alert'
import { Button } from '@artifactshare/ui/button'
import { useState } from 'react'
import { ConsentActions } from '~/components/app/consent-panel'
import { FocusedFlowBrand } from '~/components/app/focused-flow-brand'
import { LandingHero, LandingShell } from '~/components/app/landing-shell'
import {
  landingSubClassName,
  landingTitleClassName,
} from '~/components/app/landing-styles'
import { PublicFooter } from '~/components/app/public-footer'
import { useCopyState } from '~/hooks/use-copy-state'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { switchAccountOnCurrentPage } from '~/lib/auth-client'

type Account = { email: string; workspace: string | null }

function useSwitchAccount() {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  const change = async () => {
    setState('busy')
    const isLeaving = await switchAccountOnCurrentPage().catch(() => false)
    if (!isLeaving) setState('failed')
  }
  return { state, change }
}

function AccountFacts({ label, account }: { label: string; account: Account }) {
  const { t } = useT()
  return (
    <div>
      <p className="text-muted-foreground m-0 text-xs">{label}</p>
      <p className="text-foreground m-0 text-sm font-medium wrap-anywhere">
        {account.email}
      </p>
      {account.workspace ? (
        <p className="text-muted-foreground m-0 text-xs wrap-anywhere">
          {t('device.account.workspace', { workspace: account.workspace })}
        </p>
      ) : null}
    </div>
  )
}

function SwitchFailed() {
  const { t } = useT()
  return (
    <Alert
      variant="destructive"
      className="mt-2 mb-4 w-full max-w-80 text-left"
    >
      <AlertDescription>
        {t('device.otherAccount.switchFailed')}
      </AlertDescription>
    </Alert>
  )
}

const panelClassName =
  'border-border bg-muted/30 mt-4 mb-4 w-full max-w-80 rounded-md border px-3 py-2 text-left'

export function DeviceAccount({
  account,
  disabled,
  label = 'device.account.label',
}: {
  account: Account
  disabled: boolean
  label?: TKey
}) {
  const { t } = useT()
  const { state, change } = useSwitchAccount()
  return (
    <>
      <div className={panelClassName}>
        <AccountFacts label={t(label)} account={account} />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-2 mb-1 max-sm:min-h-11"
          disabled={disabled}
          pending={state === 'busy'}
          onClick={change}
        >
          {t('device.account.switch')}
        </Button>
      </div>
      {state === 'failed' ? <SwitchFailed /> : null}
    </>
  )
}

export function DeviceOtherAccount({
  account,
  body = 'device.otherAccount.body',
}: {
  account: Account
  body?: TKey
}) {
  const { t } = useT()
  const { state, change } = useSwitchAccount()
  const link = useCopyState(
    typeof window === 'undefined' ? '' : window.location.href,
  )
  const copyLabel = {
    idle: t('device.otherAccount.copy'),
    copied: t('device.otherAccount.copied'),
    failed: t('device.otherAccount.copyFailed'),
  }[link.state]
  return (
    <LandingShell>
      <LandingHero className="pb-6">
        <FocusedFlowBrand />
        <h1 className={landingTitleClassName}>
          {t('device.otherAccount.title')}
        </h1>
        <p className={landingSubClassName}>{t(body)}</p>
        <div className={panelClassName}>
          <AccountFacts
            label={t('device.otherAccount.label')}
            account={account}
          />
        </div>
        <ConsentActions className="w-full max-w-80 flex-wrap">
          <Button type="button" pending={state === 'busy'} onClick={change}>
            {t('device.account.switch')}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="min-w-32"
            onClick={link.copy}
          >
            <span aria-live="polite">{copyLabel}</span>
          </Button>
        </ConsentActions>
        {state === 'failed' ? <SwitchFailed /> : null}
      </LandingHero>
      <PublicFooter variant="minimal" />
    </LandingShell>
  )
}
