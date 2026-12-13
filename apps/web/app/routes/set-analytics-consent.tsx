import { parseSubmission } from '@conform-to/react/future'
import { data } from 'react-router'
import { z } from 'zod'
import { analyticsConsentCookieHeader } from '~/lib/analytics-consent.server'
import { validateForm } from '~/lib/forms'
import type { Route } from './+types/set-analytics-consent'

const AnalyticsConsentFormSchema = z.object({
  consent: z.enum(['granted', 'denied']),
})

export async function action({ request }: Route.ActionArgs) {
  const site = request.headers.get('Sec-Fetch-Site')
  if (site) {
    if (site !== 'same-origin') return data(null, { status: 403 })
  } else {
    const origin = request.headers.get('Origin')
    if (origin !== new URL(request.url).origin)
      return data(null, { status: 403 })
  }

  const submission = validateForm(
    AnalyticsConsentFormSchema,
    parseSubmission(await request.formData()).payload,
  ).value
  if (!submission) return data(null, { status: 400 })

  return data(
    { consent: submission.consent },
    {
      headers: {
        'Set-Cookie': analyticsConsentCookieHeader(submission.consent),
      },
    },
  )
}
