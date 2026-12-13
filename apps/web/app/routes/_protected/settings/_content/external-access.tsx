import {
  parseSubmission,
  report,
  type Submission,
} from '@conform-to/react/future'
import { data } from 'react-router'
import type { Route } from './+types/external-access'
import {
  interruptedReport,
  interruptible,
  runConfirmedMutation,
} from '~/lib/interrupted-submission'
import { interruptedOutcome } from '~/lib/settings-confirmation'
import {
  expiryPolicy,
  externalAccessFormSchema,
  linkExpiryFieldError,
} from '~/lib/external-access-form'
import { stringValue } from '~/lib/form'
import { validateForm } from '~/lib/forms'
import type {
  LinkExpiryPolicyField,
  LinkExpiryPolicyInput,
} from '~/lib/link-sharing-policy'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  loadWorkspaceLinkPolicy,
  previewWorkspaceExternalAccessPolicy,
  updateWorkspaceExternalAccessPolicy,
} from '~/modules/sharing'
import { normalizeWorkspaceLinkPolicy } from '~/lib/link-sharing-policy'
import {
  settingsShellLoads,
  settingsWorkspace,
} from '../+lib/settings-request.server'
import ExternalAccessPage, {
  type ExternalAccessLoaderData,
} from '../+components/external-access-page'
import { pageTitleMeta } from '~/lib/page-title'

// React Router passes loaderData only to a default export declared here.
export default ExternalAccessPage

export async function loader({
  context,
  request,
}: Route.LoaderArgs): Promise<ExternalAccessLoaderData> {
  const user = requireUser(context)
  const policy = settingsShellLoads(request)
    ? normalizeWorkspaceLinkPolicy(await settingsWorkspace(context))
    : await loadWorkspaceLinkPolicy(createDb(), user.workspaceId)
  if (!policy) throw new Response('Not found', { status: 404 })
  return { policy }
}

export function action({ request, context }: Route.ActionArgs) {
  return runConfirmedMutation(async () =>
    submitPolicy(context, await request.formData()),
  )
}

export function clientAction(args: Route.ClientActionArgs) {
  return interruptible(args, (submission, form) => {
    const intent = stringValue(form.get('intent')) ?? ''
    return form.has('confirmedMaximum') || intent === 'resume-link-sharing'
      ? interruptedOutcome(intent)
      : {
          intent,
          result: interruptedReport(
            submission,
            'settings.submissionInterrupted',
          ),
        }
  })
}

async function submitPolicy(
  context: Route.ActionArgs['context'],
  form: FormData,
) {
  const user = requireUser(context)
  const intent = stringValue(form.get('intent')) ?? ''
  const draft = {
    defaultDays: stringValue(form.get('defaultDays')) ?? '',
    maxDays: stringValue(form.get('maxDays')) ?? '',
    defaultUnlimited: form.get('defaultUnlimited') === 'true',
    maxUnlimited: form.get('maxUnlimited') === 'true',
    ...(hasFormField(form, 'linkSharingEnabled') && {
      linkSharingEnabled: form.getAll('linkSharingEnabled').includes('true'),
    }),
  }
  function failure(code: string) {
    return data(
      { ok: false as const, code, intent, draft },
      {
        status: code === 'forbidden' ? 403 : code === 'not-found' ? 404 : 400,
      },
    )
  }
  if (intent === 'resume-link-sharing') return resumeLinkSharing(user)
  if (
    intent !== 'update-external-access' &&
    intent !== 'preview-external-access'
  ) {
    return failure('invalid')
  }

  const submission = parseSubmission(form)
  const { error, value: expiryValue } = validateForm(
    externalAccessFormSchema,
    submission.payload,
  )
  if (!expiryValue)
    return data(
      { intent, result: report(submission, { error }) },
      { status: 400 },
    )
  const expiry = expiryPolicy(expiryValue)
  const refused = (outcome: { kind: string; field?: LinkExpiryPolicyField }) =>
    outcome.kind === 'invalid-policy' && outcome.field
      ? expiryFieldFailure(intent, submission, outcome.field, expiry)
      : failure(outcome.kind)

  const resume = stringValue(form.get('resume'))
  const patch = {
    ...expiry,
    ...(hasFormField(form, 'linkSharingEnabled') && {
      linkSharingEnabled: form
        .getAll('linkSharingEnabled')
        .some((value) => value === 'true'),
    }),
    ...(resume === 'linkSharing' && { linkSharingEnabled: true }),
  }
  const preview = await previewWorkspaceExternalAccessPolicy(
    createDb(),
    user,
    patch,
  )
  if (preview.kind !== 'preview') return refused(preview)
  if (
    intent === 'preview-external-access' ||
    (preview.maximumDays !== null &&
      (preview.previousMaximumDays === null ||
        preview.maximumDays < preview.previousMaximumDays) &&
      (form.get('confirmedPreviousMaximum') !==
        String(preview.previousMaximumDays) ||
        form.get('confirmedMaximum') !== String(preview.maximumDays)))
  ) {
    const { kind, ...details } = preview
    return data(
      { ok: true as const, code: kind, intent, ...details, draft, resume },
      { status: 200 },
    )
  }
  const result = await updateWorkspaceExternalAccessPolicy(
    createDb(),
    user,
    patch,
  )
  if (result.kind !== 'ok') return refused(result)
  return data(
    {
      ok: true as const,
      code: 'ok' as const,
      intent,
      shortenedLinkCount: result.shortenedLinkCount,
      policy: result.policy,
    },
    { status: 200 },
  )
}

async function resumeLinkSharing(user: ReturnType<typeof requireUser>) {
  const intent = 'resume-link-sharing'
  const result = await updateWorkspaceExternalAccessPolicy(createDb(), user, {
    linkSharingEnabled: true,
  })
  if (result.kind !== 'ok')
    return data(
      { ok: false as const, code: result.kind, intent },
      {
        status:
          result.kind === 'forbidden'
            ? 403
            : result.kind === 'not-found'
              ? 404
              : 400,
      },
    )
  return data(
    {
      ok: true as const,
      code: 'ok' as const,
      intent,
      shortenedLinkCount: result.shortenedLinkCount,
      policy: result.policy,
    },
    { status: 200 },
  )
}

function expiryFieldFailure(
  intent: string,
  submission: Submission,
  field: LinkExpiryPolicyField,
  expiry: LinkExpiryPolicyInput,
) {
  const { name, message } = linkExpiryFieldError(field, expiry)
  return data(
    {
      intent,
      result: report(submission, {
        error: { fieldErrors: { [name]: [message] } },
      }),
    },
    { status: 400 },
  )
}

function hasFormField(form: FormData, name: string): boolean {
  return form.getAll(name).length > 0
}

export const meta = pageTitleMeta('team.externalAccess')
