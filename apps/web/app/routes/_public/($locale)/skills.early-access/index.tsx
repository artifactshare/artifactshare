import { parseSubmission, report } from '@conform-to/react/future'
import { env } from 'cloudflare:workers'
import { data, redirect } from 'react-router'
import { EarlyAccessPage } from './+components/early-access-page'
import { applicantPageModel } from './+page-model.server'
import { t } from '~/lib/i18n'
import { methodNotAllowed } from '~/lib/api-errors'
import { withLang } from '~/lib/connect-link'
import { isFlagKeyOn } from '~/lib/feature-flags.server'
import { stringValue } from '~/lib/form'
import { validateForm } from '~/lib/forms'
import {
  interruptedReport,
  interruptible,
  runConfirmedMutation,
} from '~/lib/interrupted-submission'
import { pageTitle } from '~/lib/page-title'
import { resolvePublicRouteLocale } from '~/lib/public-route-locale'
import {
  EARLY_ACCESS_PATH,
  earlyAccessFormSchema,
  SKILLS_START_PATH,
} from '~/lib/skill-early-access'
import { getViewerTimezone } from '~/lib/viewer-timezone.server'
import { userContext } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { postSubmissionToSlack } from '~/services/skill-early-access/notifications.server'
import {
  loadApplicantWorkspaces,
  loadOpsDetail,
  loadWorkspaceManagers,
  parseSource,
  pendingRequestCount,
  submitEarlyAccessRequest,
  withdrawEarlyAccessRequest,
} from '~/services/skill-early-access/requests.server'
import type { Route } from './+types/index'

const NOTICES = ['updated', 'withdrawn'] as const

function signInHref(pagePath: string): string {
  return `/sign-in?next=${encodeURIComponent(pagePath)}`
}

export async function loader({
  params,
  request,
  url,
  context,
}: Route.LoaderArgs) {
  const locale = resolvePublicRouteLocale(params.locale)
  if (await isFlagKeyOn(env, 'skills', {}))
    throw redirect(withLang(SKILLS_START_PATH, locale))
  const pagePath = withLang(EARLY_ACCESS_PATH, locale)
  const source = parseSource(url.searchParams.get('from'))
  const returnPath = source ? `${pagePath}?from=${source}` : pagePath
  const notice = NOTICES.find((n) => n === url.searchParams.get('done')) ?? null
  const user = context.get(userContext)
  if (!user || user.kind !== 'human')
    return {
      locale,
      notice: null,
      model: {
        kind: 'signed-out' as const,
        signInHref: signInHref(returnPath),
      },
    }
  const db = createDb()
  const workspaces = await loadApplicantWorkspaces(db, user.id)
  const needsManagers = workspaces.every((w) => w.role === 'member')
  const managers = needsManagers
    ? await loadWorkspaceManagers(db, user.workspaceId)
    : []
  return {
    locale,
    notice,
    model: applicantPageModel({
      workspaces,
      managers: {
        owner: managers.find((m) => m.role === 'owner')?.name ?? null,
        admins: managers.filter((m) => m.role === 'admin').map((m) => m.name),
      },
      email: user.email,
      homeWorkspaceId: user.workspaceId,
      editRequestId: url.searchParams.get('edit'),
      source,
      chosenWorkspaceId: url.searchParams.get('workspace'),
      pageUrl: new URL(pagePath, url.origin).toString(),
      switchAccountHref: signInHref(returnPath),
      now: new Date(),
      locale,
      timeZone: getViewerTimezone(request),
    }),
  }
}

export function action(args: Route.ActionArgs) {
  return runConfirmedMutation(() => respond(args))
}

export function clientAction(args: Route.ClientActionArgs) {
  const editing = new URL(args.request.url).searchParams.has('edit')
  return interruptible(args, (submission, form) =>
    form.get('intent') === 'withdraw'
      ? ({
          error: 'withdraw-interrupted',
          requestId: stringValue(form.get('requestId')) ?? '',
        } as const)
      : ({
          error: 'interrupted',
          result: interruptedReport(
            submission,
            editing
              ? 'settings.submissionInterrupted'
              : 'skillsEarlyAccess.alert.interrupted',
          ),
        } as const),
  )
}

async function respond({ params, request, url, context }: Route.ActionArgs) {
  if (request.method !== 'POST') return methodNotAllowed()
  const locale = resolvePublicRouteLocale(params.locale)
  const user = context.get(userContext)
  if (!user || user.kind !== 'human')
    return data({ error: 'not-allowed' as const }, { status: 401 })
  const form = await request.formData()
  const db = createDb()
  const now = new Date()
  const back = new URL(withLang(EARLY_ACCESS_PATH, locale), url.origin)
  if (form.get('intent') === 'withdraw') {
    const requestId = stringValue(form.get('requestId')) ?? ''
    const withdrawn =
      requestId !== '' &&
      (await withdrawEarlyAccessRequest(db, {
        userId: user.id,
        requestId,
        now,
      }))
    if (!withdrawn)
      return data(
        { error: 'withdraw-failed' as const, requestId },
        { status: 409 },
      )
    back.searchParams.set('done', 'withdrawn')
    return redirect(back.pathname + back.search, 303)
  }
  const submission = parseSubmission(form)
  const { error, value } = validateForm(
    earlyAccessFormSchema,
    submission.payload,
  )
  if (!value)
    return data(
      { error: 'invalid' as const, result: report(submission, { error }) },
      { status: 400 },
    )
  const result = await submitEarlyAccessRequest(db, {
    userId: user.id,
    form: value,
    source: parseSource(url.searchParams.get('from')),
    now,
  })
  switch (result.kind) {
    case 'not-allowed':
      return data({ error: result.kind }, { status: 403 })
    case 'already-approved':
      return data({ error: result.kind }, { status: 409 })
    case 'cooling-down':
      return data(
        { error: result.kind, at: formatAt(result.reapplyAt, locale, request) },
        { status: 409 },
      )
    case 'rate-limited':
      return data(
        { error: result.kind, at: formatAt(result.retryAt, locale, request) },
        {
          status: 429,
          headers: {
            'Retry-After': String(
              Math.max(
                1,
                Math.ceil((Date.parse(result.retryAt) - now.getTime()) / 1000),
              ),
            ),
          },
        },
      )
    case 'updated':
      back.searchParams.set('done', 'updated')
      return redirect(back.pathname + back.search, 303)
    case 'created': {
      const [detail, pendingCount] = await Promise.all([
        loadOpsDetail(db, result.requestId, now),
        pendingRequestCount(db),
      ])
      if (detail)
        await postSubmissionToSlack(env.SLACK_ALERT_WEBHOOK_URL, {
          requestId: detail.id,
          workspaceName: detail.workspaceName,
          plan: detail.plan,
          memberCount: detail.memberCount,
          useCases: detail.useCases,
          pendingCount,
        })
      return redirect(back.pathname + back.search, 303)
    }
  }
}

function formatAt(iso: string, locale: 'en' | 'ja', request: Request): string {
  return new Intl.DateTimeFormat(locale === 'ja' ? 'ja-JP' : 'en-US', {
    month: locale === 'ja' ? 'numeric' : 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: getViewerTimezone(request),
  }).format(new Date(iso))
}

export function meta({ params }: Route.MetaArgs) {
  const locale = resolvePublicRouteLocale(params.locale)
  return [
    ...pageTitle(t(locale, 'skillsEarlyAccess.title')),
    {
      name: 'description',
      content: t(locale, 'skillsEarlyAccess.metaDescription'),
    },
  ]
}

export function headers() {
  return { 'Cache-Control': 'private, no-store' }
}

export default function SkillsEarlyAccessRoute({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  return (
    <EarlyAccessPage
      model={loaderData.model}
      notice={loaderData.notice}
      result={actionData ?? null}
    />
  )
}
