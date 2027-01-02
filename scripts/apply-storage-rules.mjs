import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'

const API = 'https://api.cloudflare.com/client/v4'
const BUCKET = 'artifactshare-artifacts'
const DAY_SECONDS = 86_400

export const ACCESS_LOG_RULE = {
  id: 'Delete access log files after 400 days',
  enabled: true,
  conditions: { prefix: 'access-log/' },
  deleteObjectsTransition: {
    condition: { type: 'Age', maxAge: 400 * DAY_SECONDS },
  },
}

async function call(path, { token, fetch, ...init }) {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  })
  const body = await response.json().catch(() => null)
  if (!response.ok || !body?.success)
    throw new Error(
      `Cloudflare refused ${init.method ?? 'GET'} (HTTP ${response.status}, codes ${(body?.errors ?? []).map(({ code }) => code).join(', ') || 'none'})`,
    )
  return body.result
}

export async function applyStorageRules({ token, fetch = globalThis.fetch }) {
  const accounts = await call('/accounts', { token, fetch })
  if (accounts.length !== 1)
    throw new Error(`The token must see one account, not ${accounts.length}`)
  const path = `/accounts/${accounts[0].id}/r2/buckets/${BUCKET}/lifecycle`
  const read = async () => (await call(path, { token, fetch })).rules ?? []
  const isSet = (rules) =>
    rules.some((rule) => isDeepStrictEqual(rule, ACCESS_LOG_RULE))

  const rules = await read()
  if (isSet(rules)) return 'unchanged'
  await call(path, {
    token,
    fetch,
    method: 'PUT',
    body: JSON.stringify({
      rules: [
        ...rules.filter(({ id }) => id !== ACCESS_LOG_RULE.id),
        ACCESS_LOG_RULE,
      ],
    }),
  })
  if (!isSet(await read())) throw new Error('The rule was not stored as sent')
  return 'applied'
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.info(
      'Storage rules',
      await applyStorageRules({ token: process.env.CLOUDFLARE_API_TOKEN }),
    )
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
