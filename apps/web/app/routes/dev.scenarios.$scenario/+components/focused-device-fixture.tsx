import en from '~/i18n/en.json'
import { DeviceAccount } from '~/components/app/device-account'
import { FocusedFlowBrand } from '~/components/app/focused-flow-brand'
import { LandingHero, LandingShell } from '~/components/app/landing-shell'
import {
  ConsentActions,
  ConsentDetailList,
  ConsentDetailTerm,
  ConsentDetailValue,
  ConsentScopeList,
} from '~/components/app/consent-panel'
import { Button } from '@artifactshare/ui/button'
import { FixtureFooter } from './fixture-footer'
import { landingTitleClassName } from '~/components/app/landing-styles'

export function FocusedDeviceFixture() {
  return (
    <LandingShell data-regression-region="main">
      <LandingHero className="pb-6">
        <FocusedFlowBrand />
        <h1 className={landingTitleClassName}>{en['device.review.agent']}</h1>
        <DeviceAccount
          account={{ email: 'dana@example.com', workspace: 'example.com' }}
          disabled={false}
        />
        <div className="w-full max-w-80 text-left">
          <ConsentDetailList>
            <ConsentDetailTerm>{en['device.agent_project']}</ConsentDetailTerm>
            <ConsentDetailValue>
              <span className="text-sm font-medium">Design review</span>
            </ConsentDetailValue>
            <ConsentDetailTerm>{en['device.can.label']}</ConsentDetailTerm>
            <ConsentDetailValue>
              <ConsentScopeList>
                <li className="text-sm">{en['device.can.agent.post']}</li>
                <li className="text-sm">{en['device.can.agent.read']}</li>
              </ConsentScopeList>
              <p className="mt-1.5 mb-0 text-sm">{en['device.cannot.agent']}</p>
              <p className="text-muted-foreground mt-1.5 mb-0 text-sm">
                {en['device.can.revoke']}
              </p>
            </ConsentDetailValue>
          </ConsentDetailList>
        </div>
        <ConsentActions className="w-full max-w-80 *:min-w-0 *:flex-1">
          <Button
            type="button"
            data-regression-primary="approve"
            pending={false}
            pendingLabel={en['device.approving']}
          >
            {en['device.approve']}
          </Button>
          <Button
            type="button"
            variant="outline"
            pending={false}
            pendingLabel={en['device.denying']}
          >
            {en['device.deny']}
          </Button>
        </ConsentActions>
      </LandingHero>
      <FixtureFooter variant="minimal" />
    </LandingShell>
  )
}
