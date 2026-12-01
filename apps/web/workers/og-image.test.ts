import { describe, expect, test } from 'vitest'
import ogImage from './og-image'

const env = {
  SLACK_PREVIEW_FONT_KV: {} as KVNamespace,
  APP_ENV: 'test',
  DEFAULT_LOCALE: 'en' as const,
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
const CARD_WIDTH = 1200
const CARD_HEIGHT = 630

/** A visible 8x8 PNG, so an avatar renders without leaving the test runner. */
const AVATAR_DATA_URL = `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGOoZ2DAirCLDloJAIg8H8HrbTfmAAAAAElFTkSuQmCC`

async function ogCard(path: string): Promise<Uint8Array> {
  const response = await fetchOgImage(path)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('image/png')
  expect(response.headers.get('cache-control')).toBe(
    'public, max-age=86400, s-maxage=604800',
  )
  const bytes = new Uint8Array(await response.arrayBuffer())
  expect([...bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE)
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  expect(header.getUint32(16)).toBe(CARD_WIDTH)
  expect(header.getUint32(20)).toBe(CARD_HEIGHT)
  expect(bytes.byteLength).toBeGreaterThan(4096)
  return bytes
}

function fetchOgImage(path: string): Promise<Response> {
  return Promise.resolve(
    ogImage.fetch(
      new Request(`https://og-image.artifactshare.internal${path}`) as Request<
        unknown,
        IncomingRequestCfProperties<unknown>
      >,
      env,
    ),
  )
}

function sameCard(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.byteLength === right.byteLength &&
    left.every((byte, index) => byte === right[index])
  )
}

describe('og-image worker', () => {
  test('renders the home card in the requested locale', async () => {
    const [english, japanese, unsupported] = await Promise.all([
      ogCard('/home'),
      ogCard('/home?lang=ja'),
      ogCard('/home?lang=xx'),
    ])

    expect(sameCard(english, japanese)).toBe(false)
    expect(sameCard(english, unsupported)).toBe(true)
  })

  test('renders the connect card in the requested locale', async () => {
    const [english, japanese, home] = await Promise.all([
      ogCard('/connect'),
      ogCard('/connect?lang=ja'),
      ogCard('/home'),
    ])

    expect(sameCard(english, japanese)).toBe(false)
    expect(sameCard(english, home)).toBe(false)
  })

  test('renders the handoff card in the requested locale', async () => {
    const [english, japanese] = await Promise.all([
      ogCard('/private-mobile-design-handoff'),
      ogCard('/private-mobile-design-handoff?lang=ja'),
    ])

    expect(sameCard(english, japanese)).toBe(false)
  })

  test('draws the share card from the title, owner, and avatar', async () => {
    const [demo, other, withoutOwner, withAvatar] = await Promise.all([
      ogCard('/share?title=Demo&owner=Owner&url=artifactshare.com%2Fa%2Fdemo'),
      ogCard('/share?title=Other&owner=Owner&url=artifactshare.com%2Fa%2Fdemo'),
      ogCard('/share?title=Demo&url=artifactshare.com%2Fa%2Fdemo'),
      ogCard(
        `/share?title=Demo&owner=Owner&url=artifactshare.com%2Fa%2Fdemo&avatar=${encodeURIComponent(AVATAR_DATA_URL)}`,
      ),
    ])

    expect(sameCard(demo, other)).toBe(false)
    expect(sameCard(demo, withoutOwner)).toBe(false)
    expect(sameCard(demo, withAvatar)).toBe(false)
  })

  test('draws the updates entry card from the title and locale', async () => {
    const [demo, other, japanese] = await Promise.all([
      ogCard(
        '/updates-entry?title=Demo&url=artifactshare.com%2Fupdates%2Fdemo',
      ),
      ogCard(
        '/updates-entry?title=Other&url=artifactshare.com%2Fupdates%2Fdemo',
      ),
      ogCard(
        '/updates-entry?title=Demo&url=artifactshare.com%2Fupdates%2Fdemo&lang=ja',
      ),
    ])

    expect(sameCard(demo, other)).toBe(false)
    expect(sameCard(demo, japanese)).toBe(false)
  })

  test.each([
    ['/share', 'a share card without a title or url'],
    ['/share?title=Demo', 'a share card without a url'],
    ['/share?url=artifactshare.com%2Fa%2Fdemo', 'a share card without a title'],
    ['/updates-entry', 'an updates entry without a title or url'],
    ['/updates-entry?title=Demo', 'an updates entry without a url'],
    [
      '/updates-entry?url=artifactshare.com%2Fupdates%2Fdemo',
      'an updates entry without a title',
    ],
  ])('rejects %s', async (path) => {
    const response = await fetchOgImage(path)

    expect(response.status).toBe(400)
    expect(response.headers.get('content-type')).not.toBe('image/png')
    await expect(response.text()).resolves.toBe('bad request\n')
  })

  test('returns 404 for an unknown path', async () => {
    const response = await fetchOgImage('/nope')

    expect(response.status).toBe(404)
    await expect(response.text()).resolves.toBe('not found\n')
  })
})
