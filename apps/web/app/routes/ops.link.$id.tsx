import { env } from 'cloudflare:workers'
import { useState, type ReactNode } from 'react'
import {
  data,
  Form,
  useActionData,
  useLoaderData,
  useLocation,
  useNavigation,
} from 'react-router'
import { WarningCircleIcon } from '@phosphor-icons/react'
import { CharacterCounter } from '~/components/form/character-counter'
import { SubmitButton } from '~/components/form/submit-button'
import { Alert } from '@artifactshare/ui/alert'
import { Field, FieldLabel } from '@artifactshare/ui/field'
import { Textarea } from '@artifactshare/ui/textarea'
import { useSubmitLock } from '~/hooks/use-submit-lock'
import { isProduction, linkViewerUrl, devAppPort } from '~/lib/hosts'
import {
  LINK_OPS_TOKEN_TTL_SECONDS,
  readLinkOpsToken,
} from '~/lib/link-ops-token'
import { isSandboxArtifactId } from '~/lib/sandbox-block-report'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { pageTitle } from '~/lib/page-title'
import { characterCount } from '~/lib/text-length'
import { cn } from '@artifactshare/ui/utils'
import { getViewerTimezone } from '~/lib/viewer-timezone.server'
import { createDb } from '~/services/db.server'
import {
  LINK_SUSPENSION_REASON_MAX,
  linkSuspensionState,
  resumeLink,
  suspendLink,
  type LinkSuspensionState,
} from '~/modules/sharing'
import type { Route } from './+types/ops.link.$id'
import { methodNotAllowed } from '~/lib/api-errors'

// invariant: the URL carries the token, so no referrer leaves the origin (the anonymous link is also
// rel="noreferrer"). Not no-referrer: under it a form post sends `Origin: null`, which React Router
// refuses with 400 (test: apps/web/app/routes/ops.link.$id.test.tsx)
const NO_STORE = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'same-origin',
} as const

type Move = 'suspend' | 'resume' | 'none'

async function authorize(url: URL, shareableId: string, formToken?: string) {
  const secret = env.LINK_OPS_ACTION_SECRET
  if (!secret || !isSandboxArtifactId(shareableId)) return null
  const token = url.searchParams.get('token') || formToken
  if (!token) return null
  const read = await readLinkOpsToken(token, secret)
  if (!read || read.payload.shareableId !== shareableId) return null
  return {
    token,
    expired: read.expired,
    credentialId: read.payload.credentialId,
    source: read.payload.source,
  }
}

function notFound() {
  return new Response('Not found', { status: 404, headers: NO_STORE })
}

function opsPageUrl(url: URL, shareableId: string, token: string) {
  const page = new URL(`/ops/link/${shareableId}`, url)
  page.searchParams.set('token', token)
  return page
}

function seeOther(location: URL) {
  return new Response(null, {
    status: 303,
    headers: { Location: location.toString(), ...NO_STORE },
  })
}

const suspendedAtFormat = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZoneName: 'short',
} as const

export async function loader({ request, url, params }: Route.LoaderArgs) {
  const auth = await authorize(url, params.id)
  if (!auth) throw notFound()
  if (auth.expired) return data({ expired: true as const }, { status: 404 })
  const state = await linkSuspensionState(createDb(), params.id)
  if (!state) throw notFound()
  const done = url.searchParams.get('done')
  return {
    expired: false as const,
    state,
    suspendedAtText: state.suspendedAt
      ? new Intl.DateTimeFormat('ja-JP', {
          ...suspendedAtFormat,
          timeZone: getViewerTimezone(request),
        }).format(new Date(state.suspendedAt))
      : null,
    token: auth.token,
    done: done ? doneMessage(done) : null,
    maxReason: LINK_SUSPENSION_REASON_MAX,
    anonymousUrl: linkViewerUrl(isProduction(env), params.id, devAppPort(env)),
  }
}

export async function action({ request, url, params }: Route.ActionArgs) {
  if (request.method !== 'POST') return methodNotAllowed()
  const contentType = request.headers.get('content-type') ?? ''
  if (!contentType.startsWith('application/x-www-form-urlencoded'))
    throw notFound()
  const form = await request.formData()
  const auth = await authorize(url, params.id, String(form.get('token') ?? ''))
  if (!auth) throw notFound()
  const page = opsPageUrl(url, params.id, auth.token)
  if (auth.expired) return seeOther(page)
  const move = String(form.get('move') ?? '')
  const reason = String(form.get('reason') ?? '')
  if (characterCount(reason.trim()) > LINK_SUSPENSION_REASON_MAX)
    return { done: reasonTooLong(), reason }
  const outcome = await applyMove(move, {
    shareableId: params.id,
    reason,
    credentialId: auth.credentialId,
    source: auth.source,
  })
  if (outcome === 'error') return { done: doneMessage('error'), reason }
  page.searchParams.set(
    'done',
    typeof outcome === 'string'
      ? outcome
      : 'ownerNotice' in outcome
        ? `${outcome.kind}:${outcome.ownerNotice}`
        : outcome.kind,
  )
  return seeOther(page)
}

async function applyMove(
  move: string,
  args: {
    shareableId: string
    reason: string
    credentialId: string
    source: { kind: 'judgment' | 'appeal'; id: string }
  },
): Promise<Awaited<ReturnType<typeof suspendLink>> | 'none' | 'error'> {
  if (move !== 'suspend' && move !== 'resume') return 'none'
  const db = createDb()
  try {
    return move === 'suspend'
      ? await suspendLink(db, args)
      : await resumeLink(db, {
          shareableId: args.shareableId,
          credentialId: args.credentialId,
          source: args.source,
        })
  } catch (error) {
    logErrorDiagnostic('link_ops_move_failed', error, { move })
    return 'error'
  }
}

export function headers() {
  return NO_STORE
}

type Bilingual = { ja: string; en: string }

const PAGE_TITLE: Bilingual = {
  ja: 'リンク共有の運営操作',
  en: 'Link share operations',
}

export const meta = () => pageTitle(both(PAGE_TITLE))

const NOTICE_TEXT = new Map<string, Bilingual>([
  ['sent', { ja: 'owner にメールしました。', en: 'The owner was emailed.' }],
  [
    'skipped',
    {
      ja: 'owner へのメールはありません（bot 所有、リンク共有でない、または送信未設定）。',
      en: 'No owner email (bot-owned, no longer a link, or delivery not configured).',
    },
  ],
  [
    'failed',
    {
      ja: 'owner へのメール送信に失敗しました（ログ参照）。',
      en: 'Emailing the owner failed (see logs).',
    },
  ],
])
const DONE_TEXT = new Map<string, Bilingual>([
  [
    'suspended',
    { ja: 'リンク共有を一時停止しました。', en: 'Link sharing is paused.' },
  ],
  [
    'resumed',
    { ja: 'リンク共有を再開しました。', en: 'Link sharing resumed.' },
  ],
  ['already', { ja: 'すでにその状態です。', en: 'Already in that state.' }],
  [
    'not-link',
    {
      ja: 'このファイルはリンク共有ではありません。',
      en: 'This file is not link-shared.',
    },
  ],
  ['not-found', { ja: '見つかりません。', en: 'Not found.' }],
  [
    'none',
    {
      ja: '何も変更・記録していません。',
      en: 'Nothing was changed or recorded.',
    },
  ],
  [
    'error',
    {
      ja: '変更できませんでした。状態を確かめてから、もう一度試してください（詳細はログ）。',
      en: 'The change failed. Check the status and try again (details in the logs).',
    },
  ],
])
const UNKNOWN_DONE: Bilingual = { ja: '不明な結果', en: 'Unknown result' }
const PROBLEMS = new Set(['error', 'failed'])

function reasonTooLong() {
  return {
    ja: `理由は ${LINK_SUSPENSION_REASON_MAX} 文字以内にしてください。`,
    en: `Keep the reason to ${LINK_SUSPENSION_REASON_MAX} characters or fewer.`,
    problem: true,
  }
}

function doneMessage(done: string) {
  const [kind = '', notice] = done.split(':')
  const base = DONE_TEXT.get(kind) ?? UNKNOWN_DONE
  const noticeText = notice ? NOTICE_TEXT.get(notice) : undefined
  return {
    ja: noticeText ? `${base.ja}${noticeText.ja}` : base.ja,
    en: noticeText ? `${base.en} ${noticeText.en}` : base.en,
    problem:
      PROBLEMS.has(kind) || (notice !== undefined && PROBLEMS.has(notice)),
  }
}

export function doneText(done: string): string {
  const { ja, en } = doneMessage(done)
  return `${ja} / ${en}`
}

const VISIBILITY_TEXT = new Map<string, Bilingual>([
  ['private', { ja: '個別共有', en: 'Specific people' }],
  ['project', { ja: 'プロジェクトのメンバー', en: 'Project members' }],
  ['workspace', { ja: '社内全員', en: 'Everyone in the workspace' }],
  ['link', { ja: 'リンクを知っている全員', en: 'Anyone with the link' }],
])

const PENDING: Record<Move, Bilingual> = {
  suspend: { ja: '一時停止しています…', en: 'Pausing…' },
  resume: { ja: '再開しています…', en: 'Resuming…' },
  none: { ja: '送信しています…', en: 'Sending…' },
}

const opsButtonClassName = 'max-sm:min-h-11'

const summaryValueClassName = 'text-pretty max-sm:mb-2'

function focusOnMount(node: HTMLElement | null) {
  node?.focus()
}

function movingOf(form: FormData | undefined): Move {
  const move = form?.get('move')
  return move === 'suspend' || move === 'resume' ? move : 'none'
}

function Both({ ja, en }: Bilingual) {
  return (
    <>
      {ja} <span lang="en">/ {en}</span>
    </>
  )
}

function both({ ja, en }: Bilingual) {
  return `${ja} / ${en}`
}

export default function LinkOpsPage() {
  const loaded = useLoaderData<typeof loader>()
  return (
    <main lang="ja" className="mx-auto max-w-xl p-6 text-sm">
      <h1 className="text-lg font-semibold text-balance">
        {loaded.expired ? (
          <Both
            ja="この運営リンクは期限切れです"
            en="This ops link has expired"
          />
        ) : (
          <Both {...PAGE_TITLE} />
        )}
      </h1>
      {loaded.expired ? <ExpiredNotice /> : <LinkOps {...loaded} />}
    </main>
  )
}

function ExpiredNotice() {
  const days = LINK_OPS_TOKEN_TTL_SECONDS / 86_400
  return (
    <p className="text-muted-foreground mt-2 text-pretty">
      <Both
        ja={`運営リンクは発行から ${days} 日で切れます。最新のアラートからリンクを開き直してください。`}
        en={`Ops links expire ${days} days after they are sent. Open the link in the latest alert.`}
      />
    </p>
  )
}

function LinkOps({
  state,
  suspendedAtText,
  token,
  done,
  maxReason,
  anonymousUrl,
}: Exclude<
  ReturnType<typeof useLoaderData<typeof loader>>,
  { expired: true }
>) {
  const navigation = useNavigation()
  const location = useLocation()
  const failed = useActionData<typeof action>()
  const outcome = failed?.done ?? done
  const busy = navigation.state !== 'idle' && navigation.formMethod === 'POST'
  const moving = busy ? movingOf(navigation.formData) : null
  const submitLock = useSubmitLock(busy, outcome)
  const lockedForm = submitLock(() => {})
  const paused = state.suspendedAt !== null
  const pausable = !paused && state.visibility === 'link'
  return (
    <>
      {paused || pausable ? null : (
        <p className="mt-2 text-pretty">
          <Both
            ja="このファイルはリンク共有ではないため、一時停止するものはありません。"
            en="This file is not link-shared, so there is nothing to pause."
          />
        </p>
      )}
      <Summary
        state={state}
        suspendedAtText={suspendedAtText}
        anonymousUrl={anonymousUrl}
      />
      <div role="status">
        {outcome ? (
          <Alert
            key={location.key}
            ref={focusOnMount}
            role={undefined}
            tabIndex={-1}
            variant={outcome.problem ? 'destructive' : 'default'}
            className="mt-6 outline-none"
          >
            {outcome.problem ? <WarningCircleIcon aria-hidden="true" /> : null}
            <p className="text-pretty">
              <Both {...outcome} />
            </p>
          </Alert>
        ) : null}
      </div>
      {paused ? (
        <MoveForm
          key="resume"
          move="resume"
          token={token}
          lockedForm={lockedForm}
          moving={moving}
          label={{ ja: 'リンク共有を再開する', en: 'Resume link sharing' }}
          effect={{
            ja: 'リンクでの公開を戻し、owner にメールで知らせます。',
            en: 'Restores public access through the link and emails the owner.',
          }}
        />
      ) : pausable ? (
        <MoveForm
          key="suspend"
          move="suspend"
          token={token}
          lockedForm={lockedForm}
          moving={moving}
          destructive
          label={{ ja: 'リンク共有を一時停止する', en: 'Pause link sharing' }}
          effect={{
            ja: 'リンクでの公開を止め、owner にメールで知らせます。',
            en: 'Stops public access through the link and emails the owner.',
          }}
        >
          <ReasonField
            maxReason={maxReason}
            readOnly={busy}
            defaultValue={failed?.reason ?? ''}
          />
        </MoveForm>
      ) : null}
      <MoveForm
        move="none"
        token={token}
        lockedForm={lockedForm}
        moving={moving}
        separated
        label={{ ja: '対応不要', en: 'No action needed' }}
        effect={{
          ja: '何も変更せず、何も記録しません。',
          en: 'Changes nothing and records nothing.',
        }}
      />
    </>
  )
}

function MoveForm({
  move,
  token,
  lockedForm,
  moving,
  label,
  effect,
  destructive = false,
  separated = false,
  children,
}: {
  move: Move
  token: string
  lockedForm: ReturnType<ReturnType<typeof useSubmitLock>>
  moving: Move | null
  label: Bilingual
  effect: Bilingual
  destructive?: boolean
  separated?: boolean
  children?: ReactNode
}) {
  const effectId = `ops-${move}-effect`
  return (
    <Form
      method="post"
      className={cn(
        'mt-6 grid gap-4',
        separated && 'border-divider border-t pt-6',
      )}
      {...lockedForm}
    >
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="move" value={move} />
      {children}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SubmitButton
          variant={destructive ? 'destructive' : 'outline'}
          label={both(label)}
          pendingLabel={both(PENDING[move])}
          pending={moving === move}
          aria-disabled={moving !== null || undefined}
          aria-describedby={effectId}
          className={opsButtonClassName}
        />
        <p id={effectId} className="text-muted-foreground text-pretty">
          <Both {...effect} />
        </p>
      </div>
    </Form>
  )
}

function ReasonField({
  maxReason,
  readOnly,
  defaultValue,
}: {
  maxReason: number
  readOnly: boolean
  defaultValue: string
}) {
  const [length, setLength] = useState(() =>
    characterCount(defaultValue.trim()),
  )
  return (
    <Field>
      <FieldLabel htmlFor="ops-reason">
        <span>
          <Both
            ja="理由（任意。owner へのメールに載ります）"
            en="Reason (optional; included in the email to the owner)"
          />
        </span>
      </FieldLabel>
      <Textarea
        id="ops-reason"
        name="reason"
        rows={3}
        defaultValue={defaultValue}
        readOnly={readOnly}
        aria-describedby="ops-reason-count"
        onChange={(event) =>
          setLength(characterCount(event.currentTarget.value.trim()))
        }
      />
      <CharacterCounter
        id="ops-reason-count"
        length={length}
        max={maxReason}
        className="text-right"
      />
    </Field>
  )
}

function Summary({
  state,
  suspendedAtText,
  anonymousUrl,
}: {
  state: LinkSuspensionState
  suspendedAtText: string | null
  anonymousUrl: string
}) {
  const visibility = VISIBILITY_TEXT.get(state.visibility)
  return (
    <dl className="mt-6 grid gap-x-4 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-y-2">
      <dt className="text-muted-foreground">
        <Both ja="ファイル" en="File" />
      </dt>
      <dd className={cn(summaryValueClassName, 'break-words')}>
        {state.title}{' '}
        <span className="text-muted-foreground">({state.shareableId})</span>
      </dd>
      <dt className="text-muted-foreground">
        <Both ja="公開範囲" en="Visibility" />
      </dt>
      <dd className={summaryValueClassName}>
        {visibility ? <Both {...visibility} /> : state.visibility}
      </dd>
      {state.visibility === 'link' ? (
        <>
          <dt className="text-muted-foreground">
            <Both ja="匿名で開くリンク" en="Anonymous link" />
          </dt>
          <dd className={cn(summaryValueClassName, 'break-all')}>
            <a
              href={anonymousUrl}
              rel="noreferrer noopener"
              target="_blank"
              className="text-link underline-offset-4 hover:underline"
            >
              {anonymousUrl}
            </a>
          </dd>
        </>
      ) : null}
      <dt className="text-muted-foreground">
        <Both ja="状態" en="Status" />
      </dt>
      <dd className={summaryValueClassName}>
        <LinkStatus state={state} suspendedAtText={suspendedAtText} />
      </dd>
    </dl>
  )
}

function LinkStatus({
  state,
  suspendedAtText,
}: {
  state: LinkSuspensionState
  suspendedAtText: string | null
}) {
  if (state.suspendedAt === null)
    return state.visibility === 'link' ? (
      <Both ja="配信中" en="Serving" />
    ) : (
      <Both ja="リンク共有なし" en="Not link-shared" />
    )
  return (
    <>
      <Both ja="一時停止中" en="Paused" />
      {' · '}
      <time dateTime={state.suspendedAt}>{suspendedAtText}</time>
      {state.suspendedReason ? (
        <span className="text-muted-foreground block">
          {state.suspendedReason}
        </span>
      ) : null}
    </>
  )
}
