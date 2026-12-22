import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import { connectContent } from '~/lib/connect-content'
import { GeminiConnectorSetup } from './gemini-connector-setup'
import '~/app.css'

const setup = connectContent('en').hosts.find(
  (host) => host.id === 'gemini',
)!.geminiSetup!

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function mount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(<GeminiConnectorSetup content={setup} />)
}

const issueButton = () => page.getByRole('button', { name: setup.issue })

test('issues a client only when asked, then offers every value in form order', async () => {
  let respond: (response: Response) => void = () => {}
  const fetchMock = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(() => new Promise((resolve) => (respond = resolve)))
  const writeText = vi
    .spyOn(navigator.clipboard, 'writeText')
    .mockResolvedValue()
  mount()
  await expect.element(issueButton()).toBeVisible()
  expect(fetchMock).not.toHaveBeenCalled()
  await expect
    .element(page.getByRole('button', { name: 'Copy: Client ID' }))
    .not.toBeInTheDocument()

  await issueButton().click()
  const pending = page.getByRole('button', { name: setup.issuing })
  await expect.element(pending).toHaveAttribute('aria-busy', 'true')
  await pending.click({ force: true })
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const [path, init] = fetchMock.mock.calls[0]!
  expect(path).toBe('/api/auth/oauth2/register')
  expect(JSON.parse(String(init?.body))).toMatchObject({
    redirect_uris: ['https://vertexaisearch.cloud.google.com/oauth-redirect'],
    token_endpoint_auth_method: 'client_secret_post',
    scope: 'openid profile email offline_access artifactshare:access',
  })

  respond(
    Response.json(
      { client_id: 'id-1', client_secret: 'secret-1' },
      { status: 201 },
    ),
  )
  await expect
    .element(page.getByText(setup.issuedNote))
    .toHaveAttribute('role', 'status')
  expect(
    [...document.querySelectorAll('dt')].map((row) => [
      row.textContent,
      row.nextElementSibling?.textContent,
    ]),
  ).toEqual([
    ['Name', 'Artifact Share'],
    ['Server URL', 'https://artifactshare.com/mcp'],
    ['Authentication', 'OAuth 2.0'],
    ['Client ID', 'id-1'],
    ['Client secret', 'secret-1'],
    [
      'Authorization URL',
      'https://artifactshare.com/api/auth/oauth2/authorize',
    ],
    ['Authorization URL Parameters', 'Leave blank'],
    ['Token URL', 'https://artifactshare.com/api/auth/oauth2/token'],
    ['Scopes', 'openid profile email offline_access artifactshare:access'],
    ['Enable PKCE Support', 'On'],
    ['Use HTTP Basic Authentication', 'Off'],
  ])

  await page.getByRole('button', { name: 'Copy: Client secret' }).click()
  expect(writeText).toHaveBeenCalledWith('secret-1')
  await page.getByRole('button', { name: setup.issued }).click({ force: true })
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test.each([
  ['a refused request', () => Response.json({}, { status: 429 })],
  [
    'a client without a secret',
    () => Response.json({ client_id: 'id-1' }, { status: 201 }),
  ],
])('%s can be retried', async (_name, failure) => {
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(failure())
    .mockResolvedValueOnce(
      Response.json(
        { client_id: 'id-2', client_secret: 'secret-2' },
        { status: 201 },
      ),
    )
  mount()
  await issueButton().click()
  await expect.element(page.getByRole('alert')).toHaveTextContent(setup.failed)
  await issueButton().click()
  await expect.element(page.getByText('secret-2')).toBeVisible()
  await expect.element(page.getByRole('alert')).not.toBeInTheDocument()
})
