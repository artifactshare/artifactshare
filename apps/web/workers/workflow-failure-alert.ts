import type { WorkflowEvent } from 'cloudflare:workers'
import { escapeSlackText } from '../app/lib/slack-escape'

export async function notifyWorkflowFailure(
  webhookUrl: string | undefined,
  {
    title,
    summary,
    next,
    event,
    error,
  }: {
    title: string
    summary: string
    next: string
    event: Readonly<WorkflowEvent<unknown>>
    error: unknown
  },
): Promise<void> {
  if (!webhookUrl) return

  const errorName = error instanceof Error ? error.name : 'Error'
  const scheduledTime = event.schedule?.scheduledTime
    ? new Date(event.schedule.scheduledTime).toISOString()
    : event.timestamp.toISOString()
  const text = [
    `*${title}*`,
    summary,
    `• 処理: ${escapeSlackText(event.workflowName)}`,
    `• 予定時刻: ${scheduledTime}`,
    `• エラー: ${escapeSlackText(errorName)}`,
    `*次にすること:* ${next}`,
  ].join('\n')

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: title,
        blocks: [
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text,
            },
          },
        ],
      }),
    })
    if (!response.ok) {
      console.error('workflow_failure_slack_alert_failed', {
        workflow: event.workflowName,
        status: response.status,
      })
    }
  } catch {
    console.error('workflow_failure_slack_alert_failed', {
      workflow: event.workflowName,
    })
  }
}
