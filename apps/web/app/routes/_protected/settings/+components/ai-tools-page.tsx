import { useSettingsEntryChangeIgnoringReplace } from '~/hooks/use-settings-entry-change-ignoring-replace'
import { useCallback, useState } from 'react'
import { Link, useActionData, useFetcher } from 'react-router'
import { FormProblem } from '~/components/form/form-problem'
import { InlineFields } from '~/components/form/inline-fields'
import { SettingsPage } from '~/components/form/settings-page'
import { SettingsSection } from '~/components/form/settings-section'
import { SubmitButton } from '~/components/form/submit-button'
import { TeamMuted } from '~/components/form/team-muted'
import { Button } from '@artifactshare/ui/button'
import { Field, FieldError, FieldLabel } from '@artifactshare/ui/field'
import { Input } from '@artifactshare/ui/input'
import { TableCell, TableRow } from '@artifactshare/ui/table'
import { useCreateRequestKey } from '~/hooks/use-create-request-key'
import { useResultProblem } from '~/hooks/use-problem-focus'
import { useT } from '~/hooks/use-t'
import type { Locale, TKey } from '~/i18n/messages'
import { useRelativeTime } from '~/components/app/render-clock'
import {
  API_TOKEN_NOTICE_PERIOD_DAYS,
  API_TOKEN_UNUSED_EXPIRY_DAYS,
  API_TOKEN_UNUSED_NOTICE_DAYS,
} from '~/lib/api-token-expiry'
import type { AppSignIn } from '~/lib/installed-apps'
import type { McpConnection } from '~/lib/mcp-connection'
import { withLang } from '~/lib/connect-link'
import { useForm } from '~/lib/forms'
import { MAX_TOKEN_NAME_LENGTH, tokenFormSchema } from '~/lib/token-form'
import type { ApiTokenListItem } from '~/services/api-tokens.server'
import type { CliRefreshCredentialFamily } from '~/services/cli/cli-refresh-credentials.server'
import { CredentialTable } from './credential-table'
import { NoticeBanner } from '@artifactshare/ui/notice-banner'
import { CreatedTokenPanel, ExistingTokenPanel } from './created-token-panel'
import { RevokeDialog } from './revoke-dialog'
import { AppSignInsSection } from './app-sign-ins-section'
import { CliSessionsSection } from './cli-sessions-section'
import { McpConnectionsSection } from './mcp-connections-section'
import type { clientAction } from '../_content/tokens'
import { useSettingsFormResult } from '../+lib/settings-form-result'

export interface TokensLoaderData {
  tokens: ApiTokenListItem[]
  createdToken: { name: string; token: string } | null
  cliFamilies: CliRefreshCredentialFamily[]
  mcpConnections: McpConnection[]
  appSignIns: AppSignIn[]
}

export default function ApiTokensPage({
  loaderData,
}: {
  loaderData: TokensLoaderData
}) {
  const [target, setTarget] = useState<RevokeTokenTarget | null>(null)
  const [stopped, setStopped] = useState<Stopped | null>(null)
  useSettingsEntryChangeIgnoringReplace(() => setStopped(null))
  const sectionProps = (section: Section) => ({
    notice:
      stopped?.section === section ? (
        <NoticeBanner
          key={stopped.count}
          kind="success"
          data-settings-status="ok"
        >
          {stopped.message}
        </NoticeBanner>
      ) : null,
    onStopped: (message: string) =>
      setStopped((last) => ({
        section,
        message,
        count: (last?.count ?? 0) + 1,
      })),
  })
  const apps = sectionProps('apps')
  const mcp = sectionProps('mcp')
  const cli = sectionProps('cli')
  const api = sectionProps('tokens')
  const { locale, t } = useT()

  return (
    <SettingsPage>
      <SettingsSection description={t('settings.connections.body')} />
      <AppSignInsSection
        signIns={loaderData.appSignIns}
        notice={apps.notice}
        onSignedOut={apps.onStopped}
      />
      <McpConnectionsSection
        connections={loaderData.mcpConnections}
        notice={mcp.notice}
        onDisconnected={mcp.onStopped}
      />
      <CliSessionsSection
        cliFamilies={loaderData.cliFamilies}
        notice={cli.notice}
        onRevoked={cli.onStopped}
      />
      <SettingsSection
        headingId="api-tokens-heading"
        title={t('team.tokens.api.title')}
        description={t('team.tokens.body', {
          days: API_TOKEN_UNUSED_EXPIRY_DAYS,
          noticeDays: API_TOKEN_NOTICE_PERIOD_DAYS,
        })}
      >
        {api.notice}
        <CreateTokenForm
          shownToken={loaderData.createdToken}
          tokens={loaderData.tokens}
          onSubmit={() => setStopped(null)}
          onRevoke={setTarget}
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
              onRevoke={() =>
                setTarget({ ...token, returnFocusId: `revoke-${token.id}` })
              }
            />
          ))}
        </CredentialTable>
        {target && (
          <RevokeDialog
            onRevoked={() => {
              target.restart?.()
              api.onStopped(
                t(
                  target.restart
                    ? 'team.tokens.revokedRestart'
                    : 'team.tokens.revoked',
                  { name: target.name },
                ),
              )
            }}
            target={{ intent: 'revoke', tokenId: target.id, name: target.name }}
            fallbackFocusId={
              target.restart ? TOKEN_NAME_ID : 'api-tokens-heading'
            }
            returnFocusId={target.returnFocusId}
            onClose={() => setTarget(null)}
          />
        )}
      </SettingsSection>
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        {HELP_LINKS.map(({ to, label }) => (
          <Link
            key={to}
            className="text-link underline max-sm:py-2"
            to={withLang(to, locale)}
          >
            {t(label)}
          </Link>
        ))}
      </div>
    </SettingsPage>
  )
}

type Section = 'apps' | 'mcp' | 'cli' | 'tokens'
type Stopped = { section: Section; message: string; count: number }
const HELP_LINKS: { to: string; label: TKey }[] = [
  { to: '/guides/meetings', label: 'settings.help.meetings' },
  { to: '/connect', label: 'settings.help.connect' },
  { to: '/guides/cli', label: 'settings.help.cli' },
]
const TOKEN_NAME_ID = 'token-name'

type RevokeTokenTarget = Pick<ApiTokenListItem, 'id' | 'name'> & {
  returnFocusId: string
  restart?: () => void
}

function CreateTokenForm({
  shownToken,
  tokens,
  onSubmit,
  onRevoke,
}: {
  shownToken: TokensLoaderData['createdToken']
  tokens: ApiTokenListItem[]
  onSubmit: () => void
  onRevoke: (target: RevokeTokenTarget) => void
}) {
  const { t } = useT()
  const fetcher = useFetcher<typeof clientAction>()
  useSettingsEntryChangeIgnoringReplace(fetcher.reset)
  // A submission made before hydration arrives as the route's action data.
  const nativeResult = useActionData<typeof clientAction>()
  const pending = fetcher.state !== 'idle'
  const result = fetcher.data ?? nativeResult
  const { lastResult, formProps } = useSettingsFormResult(result, pending)
  const { form, fields, intent } = useForm(tokenFormSchema, {
    lastResult,
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
  })
  const requestKey = useCreateRequestKey(landedToken(result))
  const { created, existing } = settledOutcome(result, pending, tokens)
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
        {requestKey ? (
          <input type="hidden" name="idempotencyKey" value={requestKey} />
        ) : null}
        <FieldLabel
          htmlFor={TOKEN_NAME_ID}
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
              id={TOKEN_NAME_ID}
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
      {existing ? (
        <ExistingTokenPanel
          key={existing.id}
          name={existing.name}
          revokeId={existingRevokeId(existing.id)}
          headingRef={showReveal}
          onRevoke={() =>
            onRevoke({
              id: existing.id,
              name: existing.name,
              returnFocusId: existingRevokeId(existing.id),
              restart: () => {
                const input = document.getElementById(TOKEN_NAME_ID)
                if (input instanceof HTMLInputElement && !input.value.trim())
                  intent.update({ name: field.name, value: existing.name })
              },
            })
          }
        />
      ) : null}
    </>
  )
}

const existingRevokeId = (id: string) => `revoke-existing-${id}`

function landedToken<Data extends object>(result: Data | undefined) {
  return result && (isCreated(result) || isExisting(result)) ? result : null
}

function settledOutcome<Data extends object>(
  result: Data | undefined,
  pending: boolean,
  tokens: ApiTokenListItem[],
) {
  const settled = pending ? undefined : result
  return {
    created: settled && isCreated(settled) ? settled : null,
    existing:
      settled &&
      isExisting(settled) &&
      tokens.some((token) => token.id === settled.id)
        ? settled
        : null,
  }
}

function isCreated<Data extends object>(
  data: Data,
): data is Extract<Data, { code: 'created' }> {
  return 'code' in data && data.code === 'created'
}

function isExisting(
  data: object,
): data is { code: 'already-created'; id: string; name: string } {
  return 'code' in data && data.code === 'already-created'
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
            {token.lastUsedAt
              ? formatRelative(token.lastUsedAt, locale)
              : t('team.bots.neverUsed')}
          </TeamMuted>
          {token.expiresAt ? (
            <TeamMuted className="text-foreground overflow-visible text-clip whitespace-normal">
              {t('team.tokens.expires', {
                days: API_TOKEN_UNUSED_NOTICE_DAYS,
                date: new Date(token.expiresAt).toLocaleDateString(
                  locale === 'ja' ? 'ja-JP' : 'en-US',
                  { timeZone: 'UTC' },
                ),
              })}
            </TeamMuted>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="max-phone:hidden">
        <TeamMuted>{formatRelative(token.createdAt, locale)}</TeamMuted>
      </TableCell>
      <TableCell className="max-nav:hidden">
        <TeamMuted>
          {token.lastUsedAt
            ? formatRelative(token.lastUsedAt, locale)
            : t('team.bots.neverUsed')}
        </TeamMuted>
      </TableCell>
      <TableCell>
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            type="button"
            id={`revoke-${token.id}`}
            className="max-sm:min-h-11"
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
