import { useSettingsEntryChangeIgnoringReplace } from '~/hooks/use-settings-entry-change-ignoring-replace'
import { useCallback, useState } from 'react'
import { Link, useActionData, useFetcher } from 'react-router'
import { FormProblem } from '~/components/form/form-problem'
import { InlineFields } from '~/components/form/inline-fields'
import { SettingsPage } from '~/components/form/settings-page'
import { SettingsSection } from '~/components/form/settings-section'
import { SubmitButton } from '~/components/form/submit-button'
import { TeamMuted } from '~/components/form/team-muted'
import { Button } from '~/components/ui/button'
import { Field, FieldError, FieldLabel } from '~/components/ui/field'
import { Input } from '~/components/ui/input'
import { TableCell, TableRow } from '~/components/ui/table'
import { useResultProblem } from '~/hooks/use-problem-focus'
import { useT } from '~/hooks/use-t'
import type { Locale } from '~/i18n/messages'
import { useRelativeTime } from '~/components/app/render-clock'
import { withLang } from '~/lib/connect-link'
import { useForm } from '~/lib/forms'
import { MAX_TOKEN_NAME_LENGTH, tokenFormSchema } from '~/lib/token-form'
import type { ApiTokenListItem } from '~/services/api-tokens.server'
import type { CliRefreshCredentialFamily } from '~/services/cli/cli-refresh-credentials.server'
import { CredentialTable } from './credential-table'
import { StatusBanner } from './settings-banner'
import { CreatedTokenPanel } from './created-token-panel'
import { RevokeDialog } from './revoke-dialog'
import { CliSessionsSection } from './cli-sessions-section'
import type { clientAction } from '../_content/tokens'
import { useSettingsFormResult } from '../+lib/settings-form-result'

export interface TokensLoaderData {
  tokens: ApiTokenListItem[]
  createdToken: { name: string; token: string } | null
  cliFamilies: CliRefreshCredentialFamily[]
}

export default function ApiTokensPage({
  loaderData,
}: {
  loaderData: TokensLoaderData
}) {
  const [target, setTarget] = useState<ApiTokenListItem | null>(null)
  const [successCount, setSuccessCount] = useState(0)
  useSettingsEntryChangeIgnoringReplace(() => setSuccessCount(0))
  const onRevoked = () => setSuccessCount((count) => count + 1)
  const { locale, t } = useT()

  return (
    <SettingsPage>
      {successCount > 0 && <StatusBanner key={successCount} status="ok" />}
      <SettingsSection description={t('settings.connections.body')} />
      <CliSessionsSection
        cliFamilies={loaderData.cliFamilies}
        onRevoked={onRevoked}
      />
      <SettingsSection
        headingId="api-tokens-heading"
        title={t('team.tokens.api.title')}
        description={t('team.tokens.body')}
      >
        <CreateTokenForm
          shownToken={loaderData.createdToken}
          onSubmit={() => setSuccessCount(0)}
        />
        <CredentialTable
          empty={loaderData.tokens.length === 0}
          emptyMessage={t('team.tokens.empty')}
        >
          {loaderData.tokens.map((token) => (
            <TokenRow
              key={token.id}
              token={token}
              locale={locale}
              onRevoke={() => setTarget(token)}
            />
          ))}
        </CredentialTable>
        {target && (
          <RevokeDialog
            onRevoked={onRevoked}
            target={{ intent: 'revoke', tokenId: target.id, name: target.name }}
            fallbackFocusId="api-tokens-heading"
            returnFocusId={`revoke-${target.id}`}
            onClose={() => setTarget(null)}
          />
        )}
        <p className="text-sm">
          <Link
            className="text-link underline"
            to={withLang('/guides/cli', locale)}
          >
            {locale === 'ja' ? 'CLIの始め方を見る' : 'Read the CLI guide'}
          </Link>
        </p>
      </SettingsSection>
    </SettingsPage>
  )
}

function CreateTokenForm({
  shownToken,
  onSubmit,
}: {
  shownToken: TokensLoaderData['createdToken']
  onSubmit: () => void
}) {
  const { t } = useT()
  const fetcher = useFetcher<typeof clientAction>()
  useSettingsEntryChangeIgnoringReplace(fetcher.reset)
  // A submission made before hydration arrives as the route's action data.
  const nativeResult = useActionData<typeof clientAction>()
  const pending = fetcher.state !== 'idle'
  const result = fetcher.data ?? nativeResult
  const { lastResult, formProps } = useSettingsFormResult(result, pending)
  const { form, fields } = useForm(tokenFormSchema, {
    lastResult,
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
  })
  const created = !pending && result && isCreated(result) ? result : null
  const revealed = created ?? shownToken
  const showReveal = useCallback((heading: HTMLHeadingElement | null) => {
    heading?.focus({ preventScroll: true })
    heading?.parentElement?.scrollIntoView({ block: 'nearest' })
  }, [])
  const field = fields.name
  const error = field.errors?.[0]
  const problem = useResultProblem(lastResult)
  const formError = problem.text
  return (
    <>
      <fetcher.Form
        method="post"
        action="/settings/tokens"
        {...formProps({
          ...form.props,
          onSubmit: (event) => {
            onSubmit()
            form.props.onSubmit(event)
          },
        })}
        className="flex flex-col gap-2"
      >
        <input type="hidden" name="intent" value="create" />
        <FieldLabel
          htmlFor="token-name"
          className={error ? 'text-destructive' : undefined}
        >
          {t('team.tokens.name')}
        </FieldLabel>
        <InlineFields>
          <Field
            className="min-w-0 flex-1"
            data-invalid={error ? true : undefined}
          >
            <Input
              id="token-name"
              name={field.name}
              type="text"
              defaultValue={field.defaultValue}
              maxLength={MAX_TOKEN_NAME_LENGTH}
              placeholder={t('team.tokens.namePlaceholder')}
              readOnly={pending}
              required
              aria-invalid={field.ariaInvalid}
              aria-describedby={field.ariaDescribedBy}
            />
            {error ? (
              <FieldError id={field.errorId} announce={false}>
                {t(error)}
              </FieldError>
            ) : null}
          </Field>
          <SubmitButton
            ref={problem.targetRef}
            announcement={problem.announcement}
            variant="outline"
            size="sm"
            label={t('team.tokens.create')}
            pendingLabel={t('team.tokens.creating')}
            pending={pending}
            aria-describedby={formError ? form.errorId : undefined}
            className="max-sm:min-h-11"
          />
        </InlineFields>
        {formError ? (
          <FormProblem ref={problem.messageRef} id={form.errorId}>
            {formError}
          </FormProblem>
        ) : null}
      </fetcher.Form>
      {revealed ? (
        <CreatedTokenPanel
          key={revealed.token}
          name={revealed.name}
          token={revealed.token}
          headingRef={created ? showReveal : undefined}
        />
      ) : null}
    </>
  )
}

function isCreated<Data extends object>(
  data: Data,
): data is Extract<Data, { code: 'created' }> {
  return 'code' in data && data.code === 'created'
}

function TokenRow({
  token,
  locale,
  onRevoke,
}: {
  onRevoke: () => void
  token: ApiTokenListItem
  locale: Locale
}) {
  const formatRelative = useRelativeTime()
  const { t } = useT()
  return (
    <TableRow>
      <TableCell>
        <div className="flex min-w-0 flex-col gap-1 [overflow-wrap:anywhere]">
          <span className="font-medium">{token.name}</span>
          <TeamMuted className="nav:hidden">
            {t('team.tokens.table.lastUsed')}:{' '}
            {token.lastUsedAt ? formatRelative(token.lastUsedAt, locale) : '—'}
          </TeamMuted>
        </div>
      </TableCell>
      <TableCell className="max-phone:hidden">
        <TeamMuted>{formatRelative(token.createdAt, locale)}</TeamMuted>
      </TableCell>
      <TableCell className="max-nav:hidden">
        <TeamMuted>
          {token.lastUsedAt ? formatRelative(token.lastUsedAt, locale) : '—'}
        </TeamMuted>
      </TableCell>
      <TableCell>
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            type="button"
            id={`revoke-${token.id}`}
            onClick={onRevoke}
            aria-label={`${t('team.tokens.revoke')} ${token.name}`}
          >
            {t('team.tokens.revoke')}
          </Button>
        </div>
      </TableCell>
    </TableRow>
  )
}
