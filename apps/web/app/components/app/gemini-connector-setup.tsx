import { CheckIcon, CopyIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { guideCalloutBodyClassName } from '~/components/app/guide-styles'
import { Stack } from '~/components/layout/stack'
import { Button } from '@artifactshare/ui/button'
import { useCopyState } from '~/hooks/use-copy-state'
import type { GeminiSetupContent } from '~/lib/connect-content'
import { MCP_OAUTH_SCOPES, oauthRegisterPath } from '~/lib/mcp-metadata'
import { cn } from '@artifactshare/ui/utils'

const GEMINI_REDIRECT_URI =
  'https://vertexaisearch.cloud.google.com/oauth-redirect'

type IssueState =
  | { kind: 'idle' | 'issuing' | 'failed' }
  | { kind: 'issued'; clientId: string; clientSecret: string }

async function issueGeminiClient(): Promise<IssueState> {
  try {
    const response = await fetch(oauthRegisterPath, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Gemini for business',
        redirect_uris: [GEMINI_REDIRECT_URI],
        token_endpoint_auth_method: 'client_secret_post',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: MCP_OAUTH_SCOPES.join(' '),
      }),
    })
    if (!response.ok) return { kind: 'failed' }
    const client = (await response.json()) as {
      client_id?: string
      client_secret?: string
    }
    if (!client.client_id || !client.client_secret) return { kind: 'failed' }
    return {
      kind: 'issued',
      clientId: client.client_id,
      clientSecret: client.client_secret,
    }
  } catch {
    return { kind: 'failed' }
  }
}

export function GeminiConnectorSetup({
  content,
}: {
  content: GeminiSetupContent
}) {
  const [state, setState] = useState<IssueState>({ kind: 'idle' })
  const issued = state.kind === 'issued' ? state : null

  const issue = async () => {
    setState({ kind: 'issuing' })
    setState(await issueGeminiClient())
  }

  return (
    <Stack gap="3" align="start">
      <Button
        type="button"
        variant={issued ? 'outline' : 'default'}
        pending={state.kind === 'issuing'}
        pendingLabel={content.issuing}
        aria-disabled={issued !== null}
        onClick={() => {
          if (!issued) void issue()
        }}
        className={cn(
          'max-sm:min-h-11',
          issued && 'hover:bg-background cursor-default',
        )}
      >
        {issued ? (
          <>
            <CheckIcon aria-hidden="true" className="text-success" />
            {content.issued}
          </>
        ) : (
          content.issue
        )}
      </Button>
      <p
        role="status"
        className={cn(guideCalloutBodyClassName, 'empty:sr-only')}
      >
        {issued ? content.issuedNote : null}
      </p>
      {state.kind === 'failed' && (
        <p role="alert" className="text-destructive m-0 text-sm">
          {content.failed}
        </p>
      )}
      <dl className="border-border bg-card divide-border m-0 w-full divide-y overflow-hidden rounded-[var(--r-md)] border">
        {content.fieldsBeforeClient.map((field) => (
          <FieldRow key={field.label} {...field} content={content} />
        ))}
        <FieldRow
          label={content.clientIdLabel}
          value={issued?.clientId ?? content.notIssued}
          copyable={issued !== null}
          content={content}
        />
        <FieldRow
          label={content.clientSecretLabel}
          value={issued?.clientSecret ?? content.notIssued}
          copyable={issued !== null}
          secret
          content={content}
        />
        {content.fieldsAfterClient.map((field) => (
          <FieldRow key={field.label} {...field} content={content} />
        ))}
      </dl>
    </Stack>
  )
}

function FieldRow({
  label,
  value,
  copyable,
  secret = false,
  content,
}: {
  label: string
  value: string
  copyable: boolean
  secret?: boolean
  content: GeminiSetupContent
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-[var(--spacing-3)] gap-y-[var(--spacing-1)] px-[var(--spacing-3)] py-[var(--spacing-2)] sm:grid-cols-[11rem_minmax(0,1fr)_auto]">
      <dt className="text-foreground text-sm font-medium max-sm:col-span-2">
        {label}
      </dt>
      <dd
        data-gap-audit-redact={(secret && copyable) || undefined}
        className={cn(
          'm-0 min-w-0 text-sm [overflow-wrap:anywhere]',
          copyable ? 'text-foreground font-mono' : 'text-muted-foreground',
        )}
      >
        {value}
      </dd>
      {copyable && <CopyButton label={label} value={value} content={content} />}
    </div>
  )
}

function CopyButton({
  label,
  value,
  content,
}: {
  label: string
  value: string
  content: GeminiSetupContent
}) {
  const { state, copy } = useCopyState(value)
  const text =
    state === 'copied'
      ? content.copied
      : state === 'failed'
        ? content.copyFailed
        : content.copy
  return (
    <dd className="m-0">
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={
          state === 'idle'
            ? content.copyField(label)
            : state === 'copied'
              ? content.copiedField(label)
              : text
        }
        onClick={copy}
        className="max-sm:min-h-11"
      >
        {state === 'copied' ? (
          <CheckIcon aria-hidden="true" className="text-success" />
        ) : (
          <CopyIcon aria-hidden="true" />
        )}
        <span className="grid text-center">
          {[content.copy, content.copied, content.copyFailed].map((option) => (
            <span
              key={option}
              aria-hidden={option !== text}
              className={cn(
                'col-start-1 row-start-1',
                option !== text && 'invisible',
              )}
            >
              {option}
            </span>
          ))}
        </span>
      </Button>
      <span role="status" className="sr-only">
        {state === 'copied'
          ? content.copiedField(label)
          : state === 'failed'
            ? text
            : null}
      </span>
    </dd>
  )
}
