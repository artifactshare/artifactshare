import type { ApiErrorCode } from '@artifactshare/contract'
import type { CliAuthority } from '~/lib/cli-authority-policy'

type Rule = { method: string; pattern: RegExp }

const BOOTSTRAP_RULES: Rule[] = [
  { method: 'GET', pattern: /^\/api\/cli\/whoami$/ },
  { method: 'GET', pattern: /^\/api\/cli\/doctor$/ },
  { method: 'POST', pattern: /^\/api\/cli\/auth\/refresh-credentials$/ },
]

const AGENT_RULES: Rule[] = [
  { method: 'GET', pattern: /^\/api\/cli\/artifacts\/[^/]+\/versions$/ },
  ...BOOTSTRAP_RULES,
  { method: 'GET', pattern: /^\/api\/cli\/artifacts$/ },
  { method: 'GET', pattern: /^\/api\/cli\/artifacts\/[^/]+$/ },
  {
    method: 'GET',
    pattern: /^\/api\/cli\/artifacts\/[^/]+\/download(?:\/.*)?$/,
  },
  { method: 'GET', pattern: /^\/api\/cli\/artifacts\/[^/]+\/comments$/ },
  { method: 'POST', pattern: /^\/api\/cli\/artifacts\/[^/]+\/comments$/ },
  { method: 'POST', pattern: /^\/api\/cli\/artifacts\/[^/]+\/append$/ },
  { method: 'GET', pattern: /^\/api\/cli\/projects$/ },
  { method: 'GET', pattern: /^\/api\/cli\/skills\/[^/]+(?:\/files\/.+)?$/ },
  { method: 'POST', pattern: /^\/api\/cli\/skills$/ },
  { method: 'POST', pattern: /^\/api\/shareables\/uploads$/ },
  { method: 'POST', pattern: /^\/api\/shareables\/[^/]+\/versions$/ },
]

const PUBLISHER_RULES: Rule[] = [
  { method: 'GET', pattern: /^\/api\/cli\/artifacts\/[^/]+$/ },
  { method: 'DELETE', pattern: /^\/api\/cli\/artifacts\/[^/]+$/ },
  { method: 'POST', pattern: /^\/api\/cli\/shareables\/[^/]+\/edit$/ },
  { method: 'PATCH', pattern: /^\/api\/cli\/shareables\/[^/]+\/edit$/ },
  { method: 'GET', pattern: /^\/api\/cli\/destinations$/ },
  {
    method: 'PUT',
    pattern: /^\/api\/cli\/shareables\/[^/]+\/destination$/,
  },
  ...BOOTSTRAP_RULES,
  { method: 'POST', pattern: /^\/api\/shareables\/uploads$/ },
  { method: 'POST', pattern: /^\/api\/shareables\/[^/]+\/versions$/ },
  { method: 'GET', pattern: /^\/api\/meetings$/ },
  { method: 'PUT', pattern: /^\/api\/meetings\/[^/]+$/ },
  { method: 'GET', pattern: /^\/api\/cli\/artifacts\/[^/]+\/download$/ },
]

export function allowsCliOperation(
  authority: CliAuthority,
  method: string,
  pathname: string,
) {
  let rules: Rule[]
  switch (authority.kind) {
    case 'unrestricted':
      return true
    case 'bootstrap':
      rules = BOOTSTRAP_RULES
      break
    case 'agent':
      rules = AGENT_RULES
      break
    case 'publisher':
      rules = PUBLISHER_RULES
      break
    default: {
      authority satisfies never
      return false
    }
  }
  return rules.some(
    (rule) => rule.method === method && rule.pattern.test(pathname),
  )
}

export function cliScopeDeniedResponse() {
  return Response.json(
    {
      error: {
        code: 'scope-denied' satisfies ApiErrorCode,
        message: 'This credential cannot perform that operation.',
        why: 'The operation is outside the approved agent scope.',
        hint: 'Use an approved operation or ask a person to perform this action.',
        recovery: { kind: 'ask_human' },
      },
      agent_recoverable: false,
      requires_human: true,
    },
    { status: 403 },
  )
}
