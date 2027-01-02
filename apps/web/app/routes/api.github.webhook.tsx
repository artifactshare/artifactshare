import { runWithAuditSource } from '~/lib/audit-source.server'
import { methodNotAllowed } from '~/lib/api-errors'
import { createDb } from '~/services/db.server'
import { gitHubAppConfig } from '~/services/github-app/github-app-env.server'
import { receiveGitHubWebhook } from '~/services/github-app/github-installations.server'
import type { Route } from './+types/api.github.webhook'

export const loader = () => new Response('Not found', { status: 404 })

export function action({ request }: Route.ActionArgs) {
  if (request.method !== 'POST') return methodNotAllowed()
  const config = gitHubAppConfig()
  if (!config) return new Response('Not found', { status: 404 })
  return runWithAuditSource({ via: 'system', actorUserId: null }, () =>
    receiveGitHubWebhook(createDb(), config.webhookSecret, request),
  )
}
