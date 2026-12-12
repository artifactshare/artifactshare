import { SUPPORTED_LOCALES, type Locale } from '~/i18n/messages'
import { t } from '~/lib/i18n'
import type {
  EarlyAccessAiTool,
  EarlyAccessUseCase,
} from '~/lib/skill-early-access'
import {
  reapplyAt,
  type ApplicantWorkspace,
} from '~/services/skill-early-access/requests.server'
import {
  applicantLocale,
  planLabel,
} from '~/services/skill-early-access/notifications.server'

export type StatusCard =
  | {
      kind: 'pending'
      requestId: string
      editHref: string
      workspaceId: string
      workspaceName: string
      submittedAt: string
    }
  | { kind: 'approved'; workspaceName: string; decidedOn: string }
  | {
      kind: 'declined'
      workspaceName: string
      reason: DeclineReason
      reapplyOn: string
    }

type DeclineReason =
  | { kind: 'template' }
  | { kind: 'written'; text: string; lang: Locale }

export type WorkspaceOption = {
  id: string
  name: string
  plan: string
  memberCount: number
  blocked:
    | null
    | { kind: 'pending' }
    | { kind: 'approved' }
    | { kind: 'declined'; reapplyOn: string }
}

export type EarlyAccessFormModel = {
  options: WorkspaceOption[]
  selectedWorkspaceId: string | null
  editing: {
    requestId: string
    cancelHref: string
    useCases: EarlyAccessUseCase[]
    aiTools: EarlyAccessAiTool[]
    note: string
  } | null
}

export type EarlyAccessPageModel =
  | { kind: 'signed-out'; signInHref: string }
  | {
      kind: 'member'
      workspaceName: string
      owner: string | null
      admins: string[]
      pageUrl: string
      switchAccountHref: string
    }
  | {
      kind: 'applicant'
      email: string
      statuses: StatusCard[]
      form: EarlyAccessFormModel | null
      switchAccountHref: string
    }

function dateFormatter(
  locale: Locale,
  timeZone: string,
  withTime: boolean,
): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(locale === 'ja' ? 'ja-JP' : 'en-US', {
    month: locale === 'ja' ? 'numeric' : 'long',
    day: 'numeric',
    ...(withTime
      ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' as const }
      : {}),
    timeZone,
  })
}

type Blocked = WorkspaceOption['blocked']

function pageHref(source: string | null, edit?: string): string {
  const params = new URLSearchParams()
  if (source) params.set('from', source)
  if (edit) params.set('edit', edit)
  const query = params.toString()
  return query ? `?${query}` : '.'
}

const DECLINE_TEMPLATES = new Set<string>(
  SUPPORTED_LOCALES.map((locale) =>
    t(locale, 'skillsEarlyAccess.declineTemplate'),
  ),
)

function declineReason(text: string, requesterLocale: string | null) {
  return DECLINE_TEMPLATES.has(text.trim())
    ? { kind: 'template' as const }
    : {
        kind: 'written' as const,
        text,
        lang: applicantLocale(requesterLocale),
      }
}

function blockedBy(workspace: ApplicantWorkspace, nowIso: string): Blocked {
  const request = workspace.request
  if (!request) return null
  if (request.status === 'pending') return { kind: 'pending' }
  if (request.status === 'approved') return { kind: 'approved' }
  if (request.status === 'declined') {
    const until = reapplyAt(request.decidedAt)
    return until > nowIso ? { kind: 'declined', reapplyOn: until } : null
  }
  return null
}

export function applicantPageModel(input: {
  workspaces: ApplicantWorkspace[]
  managers: { owner: string | null; admins: string[] }
  email: string
  homeWorkspaceId: string
  editRequestId: string | null
  source: string | null
  chosenWorkspaceId: string | null
  pageUrl: string
  switchAccountHref: string
  now: Date
  locale: Locale
  timeZone: string
}): EarlyAccessPageModel {
  const nowIso = input.now.toISOString()
  const managed = input.workspaces.filter(
    (workspace) => workspace.role !== 'member',
  )
  if (managed.length === 0) {
    const home =
      input.workspaces.find(
        (workspace) => workspace.id === input.homeWorkspaceId,
      ) ?? input.workspaces[0]
    return {
      kind: 'member',
      workspaceName: home?.name ?? '',
      owner: input.managers.owner,
      admins: input.managers.admins,
      pageUrl: input.pageUrl,
      switchAccountHref: input.switchAccountHref,
    }
  }
  const day = dateFormatter(input.locale, input.timeZone, false)
  const minute = dateFormatter(input.locale, input.timeZone, true)
  const statuses: StatusCard[] = []
  for (const workspace of managed) {
    const request = workspace.request
    const blocked = blockedBy(workspace, nowIso)
    if (!request || !blocked) continue
    if (request.status === 'pending')
      statuses.push({
        kind: 'pending',
        requestId: request.id,
        editHref: pageHref(input.source, request.id),
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        submittedAt: minute.format(new Date(request.updatedAt)),
      })
    else if (request.status === 'approved')
      statuses.push({
        kind: 'approved',
        workspaceName: workspace.name,
        decidedOn: day.format(new Date(request.decidedAt)),
      })
    else if (request.status === 'declined' && blocked.kind === 'declined')
      statuses.push({
        kind: 'declined',
        workspaceName: workspace.name,
        reason: declineReason(request.declineReason, workspace.requesterLocale),
        reapplyOn: day.format(new Date(blocked.reapplyOn)),
      })
  }
  const editTarget = managed.find(
    (workspace) =>
      workspace.request?.status === 'pending' &&
      workspace.request.id === input.editRequestId,
  )
  const editRequest =
    editTarget?.request?.status === 'pending' ? editTarget.request : null
  const options: WorkspaceOption[] = (editTarget ? [editTarget] : managed).map(
    (workspace) => {
      const blocked = editTarget ? null : blockedBy(workspace, nowIso)
      return {
        id: workspace.id,
        name: workspace.name,
        plan: planLabel(workspace.plan),
        memberCount: workspace.memberCount,
        blocked:
          blocked?.kind === 'declined'
            ? { ...blocked, reapplyOn: day.format(new Date(blocked.reapplyOn)) }
            : blocked,
      }
    },
  )
  const open = options.filter((option) => option.blocked === null)
  const chosen =
    open.find((option) => option.id === input.chosenWorkspaceId) ??
    open.find((option) => option.id === input.homeWorkspaceId) ??
    open[0]
  return {
    kind: 'applicant',
    email: input.email,
    statuses: editTarget ? [] : statuses,
    switchAccountHref: input.switchAccountHref,
    form:
      open.length === 0
        ? null
        : {
            options,
            selectedWorkspaceId: chosen?.id ?? null,
            editing: editRequest
              ? {
                  requestId: editRequest.id,
                  cancelHref: pageHref(input.source),
                  useCases: editRequest.useCases,
                  aiTools: editRequest.aiTools,
                  note: editRequest.note ?? '',
                }
              : null,
          },
  }
}
