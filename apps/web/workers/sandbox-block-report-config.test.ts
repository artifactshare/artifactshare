import { expect, test } from 'vitest'
import define from '../cloudflare.config'

type RateLimit = {
  name: string
  namespace: string
  simple: { limit: number; period: number }
}

function readRateLimits(mode: string): RateLimit[] {
  const { worker } = define({ mode } as Parameters<typeof define>[0])
  return Object.entries(worker.env)
    .filter(([, binding]) => binding.type === 'rate-limit')
    .map(([name, binding]) => ({
      name,
      ...(binding as Omit<RateLimit, 'name'>),
    }))
}

const byName = (limits: RateLimit[]) =>
  [...limits].sort((one, other) => one.name.localeCompare(other.name))

test('application topologies have independent identical report budgets', () => {
  const development = readRateLimits('public')
  const production = readRateLimits('production')
  expect(byName(production)).toEqual(byName(development))

  for (const limits of [development, production]) {
    expect(limits.map((limit) => limit.name)).toContain(
      'SANDBOX_BLOCK_REPORT_RATELIMIT',
    )
    expect(new Set(limits.map((limit) => limit.namespace)).size).toBe(
      limits.length,
    )
    for (const limit of limits) {
      expect(limit.simple.limit, limit.name).toBeGreaterThan(0)
      expect(limit.simple.period, limit.name).toBeGreaterThan(0)
    }
  }
})
