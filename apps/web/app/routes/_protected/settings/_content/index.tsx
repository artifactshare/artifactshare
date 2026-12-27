import { parseSubmission } from '@conform-to/react/future'
import { data as actionData } from 'react-router'
import { z } from 'zod'
import type { Route } from './+types/index'
import { NO_ASSET_TRANSFER } from '../+components/recipient-picker'
import { settingsFailure } from '~/lib/settings-submission'
import { runConfirmedMutation } from '~/lib/interrupted-submission'
import { confirmationResult } from '~/lib/settings-confirmation'
import { isMemberConfirmation } from '../+components/member-confirmation'
import { stringValue } from '~/lib/form'
import { validateForm } from '~/lib/forms'
import type { TeamMutationResult } from '~/lib/team-management'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { settingsActiveAdmin } from '../+lib/settings-request.server'
import {
  grantWorkspaceAdmin,
  loadRemovedWorkspaceMembers,
  loadWorkspaceMembersPage,
  parseMembersPageFilters,
  removeWorkspaceMember,
  restoreWorkspaceMember,
  revokeWorkspaceAdmin,
  revokeWorkspaceMemberCliSessions,
  transferRemovedMemberAssets,
  transferWorkspaceOwner,
  workspaceHasMeetings,
} from '~/modules/membership'
import TeamMembersPage, {
  type MembersLoaderData,
} from '../+components/members-page'
import { pageTitleMeta } from '~/lib/page-title'

// React Router passes loaderData only to a default export declared here.
export default TeamMembersPage

export async function loader({
  request,
  context,
}: Route.LoaderArgs): Promise<MembersLoaderData> {
  const user = requireUser(context)
  const filters = parseMembersPageFilters(new URL(request.url).searchParams)
  const db = createDb()
  const [membersPage, admin] = await Promise.all([
    loadWorkspaceMembersPage(db, user.workspaceId, filters),
    settingsActiveAdmin(context, request),
  ])
  const [removedMembers, hasMeetings] = admin
    ? await Promise.all([
        loadRemovedWorkspaceMembers(db, user.workspaceId),
        workspaceHasMeetings(db, user.workspaceId),
      ])
    : [[], false]
  return { membersPage, removedMembers, hasMeetings, filters }
}

const MemberIdSchema = z.string().min(1)
const AssetRecipientIdSchema = MemberIdSchema.refine(
  (value) => value !== NO_ASSET_TRANSFER,
)

const MembersFormSchema = z.discriminatedUnion('intent', [
  z.object({
    intent: z.enum([
      'transfer-owner',
      'grant-admin',
      'revoke-admin',
      'revoke-cli-sessions',
      'restore-member',
    ]),
    userId: MemberIdSchema,
  }),
  z.object({
    intent: z.literal('remove-member'),
    userId: MemberIdSchema,
    recipientUserId: MemberIdSchema.optional().transform((id) =>
      id === NO_ASSET_TRANSFER ? undefined : id,
    ),
  }),
  z.object({
    intent: z.literal('transfer-removed-assets'),
    userId: MemberIdSchema,
    recipientUserId: AssetRecipientIdSchema,
  }),
])

export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData()
  const intent = stringValue(form.get('intent')) ?? ''
  const submission = validateForm(
    MembersFormSchema,
    parseSubmission(form).payload,
  ).value
  return runConfirmedMutation(async () => {
    const user = requireUser(context)
    if (!submission) return settingsFailure(intent, 'invalid')

    const db = createDb()
    const { userId } = submission
    let result: TeamMutationResult
    switch (submission.intent) {
      case 'transfer-owner':
        result = await transferWorkspaceOwner(db, user, userId)
        break
      case 'grant-admin':
        result = await grantWorkspaceAdmin(db, user, userId)
        break
      case 'revoke-admin':
        result = await revokeWorkspaceAdmin(db, user, userId)
        break
      case 'revoke-cli-sessions':
        result = await revokeWorkspaceMemberCliSessions(db, user, userId)
        break
      case 'remove-member': {
        result = await removeWorkspaceMember(db, user, userId)
        if (result.kind === 'ok') {
          const { recipientUserId } = submission
          if (recipientUserId) {
            const transferResult = await transferRemovedMemberAssets(
              db,
              user,
              userId,
              recipientUserId,
            )
            if (transferResult.kind !== 'ok') {
              return actionData(
                {
                  ok: false as const,
                  code: 'removed-transfer-failed',
                  intent,
                  removalCommitted: true,
                },
                { status: 409 },
              )
            }
          }
          return actionData(
            { ok: true as const, code: 'removed', intent },
            { status: 200 },
          )
        }
        break
      }
      case 'transfer-removed-assets':
        result = await transferRemovedMemberAssets(
          db,
          user,
          userId,
          submission.recipientUserId,
        )
        break
      case 'restore-member':
        result = await restoreWorkspaceMember(db, user, userId)
        if (result.kind === 'not-found') {
          return settingsFailure(intent, 'restore-unavailable')
        }
        break
    }

    return result.kind === 'ok'
      ? actionData({ ok: true as const, code: 'ok', intent }, { status: 200 })
      : settingsFailure(intent, result.kind)
  })
}

export async function clientAction({
  request,
  serverAction,
}: Route.ClientActionArgs) {
  const intent =
    stringValue((await request.clone().formData()).get('intent')) ?? ''
  return isMemberConfirmation(intent)
    ? confirmationResult(intent, serverAction)
    : serverAction()
}

export const meta = pageTitleMeta('team.members')
