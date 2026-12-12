import { APEX_HOST } from '~/lib/hosts'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { t, type Locale } from '~/lib/i18n'
import {
  EARLY_ACCESS_OPS_PATH,
  EARLY_ACCESS_PATH,
  type EarlyAccessUseCase,
} from '~/lib/skill-early-access'
import { escapeSlackText } from '~/lib/slack-escape'
import { reapplyAt, type DecisionNotice } from './requests.server'

const SUPPORT_EMAIL = 'support@artifactshare.com'

export function labelUseCases(
  locale: Locale,
  useCases: readonly EarlyAccessUseCase[],
): string {
  return useCases
    .map((useCase) => t(locale, `skillsEarlyAccess.useCase.${useCase}`))
    .join(locale === 'ja' ? '、' : ', ')
}

export function planLabel(plan: string): string {
  return plan.charAt(0).toUpperCase() + plan.slice(1)
}

export type SubmissionSummary = {
  requestId: string
  workspaceName: string
  plan: string
  memberCount: number
  useCases: readonly EarlyAccessUseCase[]
  pendingCount: number
}

function submissionSlackMessage(
  summary: SubmissionSummary,
  origin: string,
): { text: string } {
  const opsUrl = new URL(EARLY_ACCESS_OPS_PATH, origin)
  opsUrl.searchParams.set('id', summary.requestId)
  return {
    text: [
      `*スキル先行利用の申し込み*（確認待ち ${summary.pendingCount} 件）`,
      `${escapeSlackText(summary.workspaceName)} ・ ${planLabel(summary.plan)} ・ ${summary.memberCount} 人`,
      `使い道: ${labelUseCases('ja', summary.useCases)}`,
      `<${opsUrl.toString()}|運営画面で確認する>`,
    ].join('\n'),
  }
}

export async function postSubmissionToSlack(
  webhookUrl: string | undefined,
  summary: SubmissionSummary,
  origin: string,
): Promise<void> {
  if (!webhookUrl) return
  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(submissionSlackMessage(summary, origin)),
    })
    if (!response.ok)
      console.error('skill_early_access_slack_failed', {
        status: response.status,
      })
  } catch (error) {
    logErrorDiagnostic('skill_early_access_slack_failed', error)
  }
}

export function applicantLocale(locale: string | null): Locale {
  return locale?.toLowerCase().startsWith('ja') ? 'ja' : 'en'
}

function formatDay(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'ja' ? 'ja-JP' : 'en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: locale === 'ja' ? 'Asia/Tokyo' : 'UTC',
  }).format(new Date(iso))
}

export function decisionEmail(
  notice: DecisionNotice,
  origin: string,
): { subject: string; text: string } {
  const locale = applicantLocale(notice.applicantLocale)
  const name = notice.applicantName?.trim() || notice.applicantEmail
  const workspace = notice.workspaceName.replace(/[\r\n]+/g, ' ')
  const skillsUrl = new URL('/settings/workspace-skills', origin).toString()
  const pageUrl = new URL(
    `${locale === 'ja' ? '/ja' : ''}${EARLY_ACCESS_PATH}`,
    origin,
  ).toString()
  const decidedDay = formatDay(notice.decidedAt, locale)
  const againDay = formatDay(reapplyAt(notice.decidedAt), locale)
  const reason = (notice.declineReason ?? '').replace(/[\r\n]+/g, ' ')
  if (locale === 'ja') {
    const footer =
      'Artifact Share でスキルの先行利用を申し込んだ方にお送りしています。'
    return notice.status === 'approved'
      ? {
          subject: `${workspace}でスキルを使えるようになりました`,
          text: [
            `${name} さん`,
            '',
            `${workspace}で、スキルを有効にしました。${decidedDay}から、ワークスペースの全員がスキルを使えます。`,
            '',
            'まずは用意済みのスキルを開き、AI に「このスキルで資料を作って」と指示してください。',
            '',
            `スキルを見る: ${skillsUrl}`,
            '',
            '---',
            footer,
          ].join('\n'),
        }
      : {
          subject: 'スキルの先行利用の申し込みについて',
          text: [
            `${name} さん`,
            '',
            `${workspace}のスキルの先行利用は、今回は見送らせてください。`,
            '',
            `理由: ${reason}`,
            '',
            `${againDay}から、申し込みページでもう一度申し込めます: ${pageUrl}`,
            `ご質問は ${SUPPORT_EMAIL} へ。`,
            '',
            '---',
            footer,
          ].join('\n'),
        }
  }
  const footer =
    'You are receiving this because you applied for early access to skills on Artifact Share.'
  return notice.status === 'approved'
    ? {
        subject: `Skills are now on for ${workspace}`,
        text: [
          `Hi ${name},`,
          '',
          `We turned on skills for ${workspace}. From ${decidedDay}, everyone in the workspace can use skills.`,
          '',
          'Open one of the prepared skills, then give your AI the instruction "Make the document with this skill".',
          '',
          `See skills: ${skillsUrl}`,
          '',
          '---',
          footer,
        ].join('\n'),
      }
    : {
        subject: 'About your early access application for skills',
        text: [
          `Hi ${name},`,
          '',
          `We are not turning on skills for ${workspace} this time.`,
          '',
          `Reason: ${reason}`,
          '',
          `You can apply again from ${againDay} on the application page: ${pageUrl}`,
          `Questions? Write to ${SUPPORT_EMAIL}.`,
          '',
          '---',
          footer,
        ].join('\n'),
      }
}

export type EmailOutcome = 'sent' | 'skipped' | 'failed'

export async function sendDecisionEmail(
  email: SendEmail | undefined,
  notice: DecisionNotice,
  origin: string,
): Promise<EmailOutcome> {
  if (!email) return 'skipped'
  const message = decisionEmail(notice, origin)
  try {
    await email.send({
      to: notice.applicantEmail,
      from: `noreply@${APEX_HOST}`,
      subject: message.subject,
      text: message.text,
    })
    return 'sent'
  } catch (error) {
    logErrorDiagnostic('skill_early_access_email_failed', error)
    return 'failed'
  }
}
