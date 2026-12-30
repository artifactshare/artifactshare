import { describe, expect, test, vi } from 'vitest'
import {
  checkViewerRateLimit,
  isViewerRateLimitedPath,
} from './viewer-rate-limit.server'
import type { RateLimiter } from '~/services/rate-limit.server'

describe('checkViewerRateLimit', () => {
  test('uses the Cloudflare client IP as the counter key', async () => {
    const limit = vi.fn().mockResolvedValue({ success: true })
    const response = await checkViewerRateLimit(
      request('GET', '203.0.113.10'),
      { limit },
    )

    expect(response).toBeNull()
    expect(limit).toHaveBeenCalledWith({ key: '203.0.113.10' })
  })

  test('returns a non-cacheable 429 without artifact details', async () => {
    const response = await checkViewerRateLimit(
      request('GET', '203.0.113.10'),
      denyLimiter(),
    )

    expect(response?.status).toBe(429)
    expect(response?.headers.get('retry-after')).toBe('60')
    expect(response?.headers.get('cache-control')).toBe('private, no-store')
    await expect(response?.text()).resolves.toBe('Not found')
  })

  test('returns no body for a rate-limited HEAD request', async () => {
    const response = await checkViewerRateLimit(
      request('HEAD', '203.0.113.10'),
      denyLimiter(),
    )

    expect(response?.status).toBe(429)
    await expect(response?.text()).resolves.toBe('')
  })

  test('disables the limit when the binding or Cloudflare IP is absent', async () => {
    const limit = vi.fn().mockResolvedValue({ success: false })

    await expect(
      checkViewerRateLimit(request('GET', null), { limit }),
    ).resolves.toBeNull()
    await expect(
      checkViewerRateLimit(request('GET', '203.0.113.10'), undefined),
    ).resolves.toBeNull()
    expect(limit).not.toHaveBeenCalled()
  })

  test('fails open and logs without request credentials', async () => {
    const error = new Error('binding unavailable')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const limiter: RateLimiter = {
      limit: vi.fn().mockRejectedValue(error),
    }

    await expect(
      checkViewerRateLimit(request('GET', '203.0.113.10'), limiter),
    ).resolves.toBeNull()
    expect(consoleError).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'rate_limit_failed',
        limit: 'viewer-ip',
        cause: 'Error',
      }),
    )
    expect(consoleError.mock.calls.flat().join(' ')).not.toContain('/a/')
    consoleError.mockRestore()
  })
})

describe('isViewerRateLimitedPath', () => {
  test.each([
    ['GET', '/api/shareables/abc123def4/current-version'],
    ['GET', '/api/shareables/abc123def4/current-version/_.data'],
    ['HEAD', '/API/Shareables/abc123def4/CURRENT-VERSION/_.data'],
    ['GET', '/api/shareables/abc123def4/current-version///_.data'],
    ['GET', '/api/shareables/abc123def4/current-version///'],
    ['HEAD', '/API/Shareables/abc123def4/Current-Version/'],
    ['GET', '/api/shareables/abc123def4/current-version.data'],
    ['GET', '/api/shareables/abc123def4/current-version/.data'],
    ['HEAD', '/api/shareables/abc123def4/current-version//.data'],
    ['GET', '/api/shareables/abc123def4/Current-Version'],
    ['GET', '/api/shareables/abc123def4/current-version/'],
    ['GET', '/api//shareables//abc123def4//%63urrent-version//.data'],
    ['HEAD', '/API/SHAREABLES/abc123def4/CURRENT-VERSION.data'],
    ['GET', '/%61pi/shareables/abc123def4/%63urrent-version'],
    ['GET', '/a/example'],
    ['HEAD', '/a/example'],
    ['GET', '/a/example/og-image'],
    ['GET', '/a/example/body?version=v1'],
    ['HEAD', '/a/example/body/'],
    ['GET', '/a/example/%62ody'],
    ['GET', '/a/example/BODY'],
    ['GET', '/a/example/body.data'],
    ['HEAD', '/A/Example/BODY.data'],
    ['GET', '/a/Example/body/.data'],
    ['GET', '/a/Example/body/_.data'],
    ['GET', '/%61/Example/%42ODY.data'],
    ['GET', '/a/example/text'],
    ['HEAD', '/a/example/TEXT/'],
    ['HEAD', '/a/example/og-image/'],
    ['GET', '/%61/example'],
    ['GET', '/a/example/%6fg-image'],
    ['GET', '/a/example%ZZ'],
    ['GET', '/a/example%2Fchild'],
    ['POST', '/api/shareables/example/report'],
    ['POST', '/api/shareables/example/report.data'],
  ])('includes %s %s', (method, pathname) => {
    expect(
      isViewerRateLimitedPath(
        new Request(`https://artifactshare.test${pathname}`, { method }),
      ),
    ).toBe(true)
  })

  test.each([
    ['POST', '/api/shareables/abc123def4/current-version'],
    ['GET', '/api/shareables/abc123def4/current-version/extra'],
    ['GET', '/api/shareables/abc123def4/current-version/extra/_.data'],
    ['POST', '/api/shareables/abc123def4/current-version/_.data'],
    ['GET', '/api/shareables/abc123def4/current-version.data/extra'],
    ['GET', '/api/shareables/abc123def4/versions'],
    ['POST', '/a/example'],
    ['POST', '/a/example/body'],
    ['GET', '/a/example/body/extra'],
    ['GET', '/a/example/BODY/extra.data'],
    ['POST', '/a/example/body.data'],
    ['POST', '/a/example/text'],
    ['GET', '/a/example/text/extra'],
    ['GET', '/api/shareables/example/report'],
    ['POST', '/api/shareables/example/report/extra'],
    ['GET', '/api/shareables/example'],
    ['GET', '/a/example/versions'],
    ['GET', '/a/example/%2Fversions'],
    ['GET', '/a/example/%ZZ'],
    ['GET', '/about'],
    ['GET', '/api/shareables/abc123def4/live'],
  ])('excludes %s %s', (method, pathname) => {
    expect(
      isViewerRateLimitedPath(
        new Request(`https://artifactshare.test${pathname}`, { method }),
      ),
    ).toBe(false)
  })
})

function request(method: string, clientIp: string | null): Request {
  return new Request('https://artifactshare.test/a/example~credential', {
    method,
    headers: clientIp ? { 'cf-connecting-ip': clientIp } : undefined,
  })
}

function denyLimiter(): RateLimiter {
  return { limit: vi.fn().mockResolvedValue({ success: false }) }
}
