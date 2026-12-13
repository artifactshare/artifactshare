import en from '~/i18n/en.json'
import { Stack } from '~/components/layout/stack'
import { FocusedFlowBrand } from '~/components/app/focused-flow-brand'
import { LandingHero, LandingShell } from '~/components/app/landing-shell'
import { ConsentActions } from '~/components/app/consent-panel'
import { PendingLabel } from '~/components/form/submit-button'
import { Field, FieldLabel } from '~/components/ui/field'
import { Input } from '~/components/ui/input'
import { Button } from '~/components/ui/button'
import { Checkbox } from '~/components/ui/checkbox'
import { FixtureFooter } from './fixture-footer'
import {
  landingSubClassName,
  landingTitleClassName,
} from '~/components/app/landing-styles'

export function FocusedDeviceFixture() {
  return (
    <LandingShell data-regression-region="main">
      <LandingHero className="pb-6">
        <FocusedFlowBrand />
        <h1 className={landingTitleClassName}>CLI sign-in</h1>
        <p className={landingSubClassName}>{en['device.subPrefilled']}</p>
        <Field className="max-w-80">
          <FieldLabel htmlFor="fixture-device-code">Code</FieldLabel>
          <Input
            id="fixture-device-code"
            defaultValue="ABCD-1234"
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            className="h-14 text-center font-mono text-2xl"
          />
        </Field>
        <Field className="mt-4 max-w-80">
          <FieldLabel id="fixture-agent-project-label">
            Posting project
          </FieldLabel>
          <div
            id="fixture-agent-project"
            aria-labelledby="fixture-agent-project-label"
            className="border-border bg-muted/30 rounded-md border px-3 py-2 text-sm"
          >
            Design review
          </div>
          <p className="text-muted-foreground text-sm">
            Approving lets this agent post only to “Design review”. It can also
            read workspace-visible files and private projects shared with you.
          </p>
        </Field>
        <div className="mt-4 w-full max-w-80 text-left text-sm">
          <Stack gap="3">
            <p role="note" className="font-medium">
              {en['device.approval_warning']}
            </p>
            <label
              htmlFor="fixture-code-confirmation"
              className="flex min-h-11 cursor-pointer items-start gap-2 py-2"
            >
              <Checkbox id="fixture-code-confirmation" className="mt-0.5" />
              <span>{en['device.code_confirmation']}</span>
            </label>
          </Stack>
        </div>
        <ConsentActions className="w-full max-w-80">
          <Button
            type="button"
            aria-disabled
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            data-regression-primary="approve"
          >
            <PendingLabel
              label={en['device.approve']}
              pendingLabel={en['device.approving']}
              pending={false}
            />
          </Button>
          <Button type="button" variant="outline">
            <PendingLabel
              label={en['device.deny']}
              pendingLabel={en['device.denying']}
              pending={false}
            />
          </Button>
        </ConsentActions>
      </LandingHero>
      <FixtureFooter variant="minimal" />
    </LandingShell>
  )
}
