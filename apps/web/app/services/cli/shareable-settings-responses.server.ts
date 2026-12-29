import { env } from 'cloudflare:workers'
import {
  errorResponse,
  linkPublishRateLimitedResponse,
  refusalResponse,
} from '~/lib/api-errors'
import type { OwnedShareableSummary } from '~/services/owned-shareables.server'
import type {
  EditShareableSettingsPayload,
  EditShareableSettingsResult,
  MoveDestination,
  MoveShareableResult,
} from '~/modules/organize'
import {
  isProduction,
  shareableUrl,
  devAppPort,
  skillPageUrl,
} from '~/lib/hosts'
import { CLI_INVOCATION } from '@artifactshare/contract'
import type { CliMoveAudience } from '@artifactshare/contract'
import type {
  KeptPrivateReason,
  MoveAudienceOutcome,
} from '~/lib/move-audience'

const KEPT_PRIVATE_WHY: Record<KeptPrivateReason, string> = {
  'workspace-project':
    'The destination project is open to everyone in the workspace, so the artifact stayed private.',
  'external-members':
    'The destination project has members outside your organization, so the artifact stayed private.',
  requested: 'The artifact kept its private visibility as requested.',
}

export function wireMoveAudience(
  outcome: MoveAudienceOutcome,
  shareWithProject: string,
): CliMoveAudience {
  switch (outcome.kind) {
    case 'unchanged':
      return { kind: 'unchanged' }
    case 'adopted-project':
      return { kind: 'adopted_project', from: outcome.from }
    case 'kept-private':
      return {
        kind: 'kept_private',
        reason:
          outcome.reason === 'workspace-project'
            ? 'workspace_project'
            : outcome.reason === 'external-members'
              ? 'external_members'
              : 'requested',
        hint: `${KEPT_PRIVATE_WHY[outcome.reason]} To share it with the project members, ${shareWithProject}`,
      }
  }
}

function cliShareWithProject(shareableId: string) {
  return `run: ${CLI_INVOCATION} edit ${shareableId} --visibility project`
}

export function payloadFromMcpEditArgs(args: {
  project_id?: string
  title?: string
  visibility?: 'workspace' | 'private' | 'project' | 'link'
  link_expires_at?: string | null
  add_emails?: string[]
  remove_emails?: string[]
}): EditShareableSettingsPayload {
  const projectId = args.project_id?.trim()
  return {
    ...(args.project_id !== undefined
      ? {
          destination: projectId
            ? { type: 'project', projectId }
            : { type: 'inbox' },
        }
      : {}),
    ...(args.title !== undefined ? { title: args.title } : {}),
    visibility: args.visibility,
    ...(args.link_expires_at !== undefined
      ? { linkExpiresAt: args.link_expires_at }
      : {}),
    addEmails: args.add_emails,
    removeEmails: args.remove_emails,
  }
}

export function cliEditSuccessBody(
  requestUrl: string,
  shareable: OwnedShareableSummary,
  audience?: MoveAudienceOutcome,
) {
  return {
    artifact: {
      id: shareable.id,
      url:
        shareable.artifactKind === 'skill'
          ? skillPageUrl(requestUrl, shareable.id)
          : shareableUrl(
              requestUrl,
              shareable.id,
              shareable.visibility,
              isProduction(env),
              devAppPort(env),
            ),
    },
    title: shareable.title,
    destination: shareable.projectId
      ? { type: 'project' as const, project_id: shareable.projectId }
      : { type: 'home' as const, project_id: null },
    share: {
      visibility: shareable.visibility,
      link_expires_at: shareable.linkExpiresAt,
      ...(audience
        ? {
            audience: wireMoveAudience(
              audience,
              cliShareWithProject(shareable.id),
            ),
          }
        : {}),
    },
  }
}

export function cliMoveSuccessBody(args: {
  requestUrl: string
  shareableId: string
  destination: MoveDestination
  result: Extract<MoveShareableResult, { kind: 'ok' }>
}) {
  return {
    artifact: {
      id: args.shareableId,
      url: shareableUrl(
        args.requestUrl,
        args.shareableId,
        args.result.visibility,
        isProduction(env),
        devAppPort(env),
      ),
    },
    destination:
      args.destination.type === 'inbox'
        ? { type: 'home' as const, project_id: null }
        : { type: 'project' as const, project_id: args.result.containerId },
    share: {
      visibility: args.result.visibility,
      project_audience_may_change: args.result.projectAudienceMayChange,
      audience: wireMoveAudience(
        args.result.audience,
        cliShareWithProject(args.shareableId),
      ),
    },
  }
}

export function cliEditErrorResponse(
  result: Exclude<EditShareableSettingsResult, { kind: 'ok' }>,
): Response {
  switch (result.kind) {
    case 'not-found':
      return refusalResponse('artifact-not-found')
    case 'invalid-visibility':
      return errorResponse(
        'invalid-visibility',
        'Project visibility requires the artifact to be in a project.',
        400,
      )
    case 'invalid-destination':
      return refusalResponse('invalid-destination')
    case 'audience-change-not-allowed':
      return refusalResponse('audience-change-not-allowed')
    case 'skill-link-unavailable':
      return refusalResponse('skill-link-unavailable')
    case 'bot-home-unavailable':
      return errorResponse(
        'bot-home-unavailable',
        'Bot-owned artifacts have no home destination.',
        400,
      )
    case 'bot-artifact-grant-unsupported':
      return errorResponse(
        'bot-artifact-grant-unsupported',
        'Bots cannot receive artifact-level grants. Share the project with the bot instead.',
        400,
      )
    case 'workspace-unavailable':
      return errorResponse(
        'workspace-unavailable',
        'Workspace visibility is unavailable for this account.',
        400,
      )
    case 'too-many-grants':
      return errorResponse(
        'too-many-grants',
        `Share with at most ${result.limit} email addresses.`,
        400,
      )
    case 'commit-failed':
      return errorResponse('commit-failed', 'Failed to save changes.', 502)
    case 'link-sharing-disabled':
      return refusalResponse('link-sharing-disabled')
    case 'link-publish-rate-limited':
      return linkPublishRateLimitedResponse(result)
    case 'link-expiry-invalid':
      return errorResponse(
        'link-expiry-invalid',
        'The link expiry is invalid for this workspace policy.',
        400,
      )
  }
}

export function cliMoveErrorResponse(
  result: Exclude<MoveShareableResult, { kind: 'ok' }>,
): Response {
  switch (result.kind) {
    case 'not-found':
      return refusalResponse('artifact-not-found')
    case 'invalid-destination':
      return refusalResponse('invalid-destination')
    case 'audience-change-not-allowed':
      return refusalResponse('audience-change-not-allowed')
    case 'bot-home-unavailable':
      return errorResponse(
        'bot-home-unavailable',
        'Bot-owned artifacts have no home destination.',
        400,
      )
  }
}
