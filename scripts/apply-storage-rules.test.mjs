import assert from 'node:assert/strict'
import test from 'node:test'
import { ACCESS_LOG_RULE, applyStorageRules } from './apply-storage-rules.mjs'

const OTHER = { id: 'Default Multipart Abort Rule', enabled: true }

function cloudflare(rules, { refuseWrites = false } = {}) {
  const writes = []
  const fetch = (url, { method = 'GET', body } = {}) => {
    const reply = (result) => Response.json({ success: true, result })
    if (url.endsWith('/accounts')) return reply([{ id: 'account' }])
    assert.match(
      url,
      /\/accounts\/account\/r2\/buckets\/artifactshare-artifacts\/lifecycle$/u,
    )
    if (method === 'GET') return reply({ rules })
    if (refuseWrites)
      return Response.json(
        { success: false, errors: [{ code: 10000 }] },
        { status: 403 },
      )
    rules = JSON.parse(body).rules
    writes.push(rules)
    return reply({})
  }
  return { fetch, writes }
}

test('the rule joins the others and is written once', async () => {
  const { fetch, writes } = cloudflare([OTHER])
  assert.equal(await applyStorageRules({ token: 't', fetch }), 'applied')
  assert.equal(await applyStorageRules({ token: 't', fetch }), 'unchanged')
  assert.deepEqual(writes, [[OTHER, ACCESS_LOG_RULE]])
})

test('a changed rule is put back without a duplicate', async () => {
  const { fetch, writes } = cloudflare([
    { ...ACCESS_LOG_RULE, conditions: {} },
    OTHER,
  ])
  await applyStorageRules({ token: 't', fetch })
  assert.deepEqual(writes, [[OTHER, ACCESS_LOG_RULE]])
})

test('it deletes access log files only', () => {
  assert.deepEqual(ACCESS_LOG_RULE.conditions, { prefix: 'access-log/' })
})

test('a refused write fails', async () => {
  const { fetch } = cloudflare([OTHER], { refuseWrites: true })
  await assert.rejects(
    applyStorageRules({ token: 't', fetch }),
    /HTTP 403, codes 10000/u,
  )
})
