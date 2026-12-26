import { describe, expect, test } from 'vitest'
import { cliAuthority } from '~/test/typed-fakes/cli-authority'
import { allowsCliOperation } from './cli-agent-operations'
import table from './delegated-access.json'

// delegated-access.json is the one place that says what a program holding
// someone's credential may do. These tests hold it to the code, and
// journeys/delegated-access.mjs holds its file rows to a running app.

const routeSources = import.meta.glob<string>(
  [
    '../routes/api.*.tsx',
    '!../routes/**/*.test.tsx',
    '!../routes/**/*.behavior.browser.test.tsx',
  ],
  { eager: true, import: 'default', query: '?raw' },
)

function routePath(file: string) {
  const segments = file
    .replace(/^\.\.\/routes\//u, '')
    .replace(/\.tsx$/u, '')
    .split('.')
  return `/${segments
    .map((segment) =>
      segment === '$'
        ? '{path}'
        : segment.startsWith('$')
          ? `{${segment.slice(1)}}`
          : segment,
    )
    .join('/')}`
}

/** The methods a route answers: GET for a loader, and what its action names. */
function routeMethods(source: string) {
  const exported = (name: string) =>
    new RegExp(`export (?:async )?(?:function|const) ${name}\\b`, 'u').test(
      source,
    )
  const named = [...source.matchAll(/request\.method [!=]== '([A-Z]+)'/gu)].map(
    (match) => match[1]!,
  )
  return [
    ...(exported('loader') ? ['GET'] : []),
    ...(exported('action') ? (named.length > 0 ? named : ['POST']) : []),
  ]
}

const credentials = {
  agent: cliAuthority.agent(),
  bot: cliAuthority.agent({ ordinaryBot: true }),
  publisher: cliAuthority.publisher(),
  bootstrap: cliAuthority.bootstrap(),
}

describe('the delegated access table', () => {
  test('lists every method of every route a bearer credential can call', () => {
    const inCode = Object.entries(routeSources)
      .filter(([, source]) =>
        source.includes('requireUserApiWithBearerMiddleware'),
      )
      .flatMap(([file, source]) =>
        [...new Set(routeMethods(source))].map(
          (method) => `${method} ${routePath(file)}`,
        ),
      )
    const inTable = table.rest.map(({ method, path }) => `${method} ${path}`)

    expect(new Set(inTable).size).toBe(inTable.length)
    for (const operation of inCode) expect(inTable).toContain(operation)
    // A route reads its method in more than one way (DELETE beside a loader),
    // so the reverse is by path.
    const pathsInCode = new Set(inCode.map((entry) => entry.split(' ')[1]))
    for (const { path } of table.rest) expect(pathsInCode).toContain(path)
  })

  test.each(table.rest)(
    '$method $path admits only the listed credentials',
    ({ method, path, credentials: listed }) => {
      const pathname = path
        .replace('{path}', 'pages/index.html')
        .replaceAll(/\{\w+\}/gu, 'abc123def4')
      const admitted = Object.entries(credentials)
        .filter(([, authority]) =>
          allowsCliOperation(authority, method, pathname),
        )
        .map(([name]) => name)

      expect(admitted.sort()).toEqual([...listed].sort())
      expect(
        allowsCliOperation(cliAuthority.unrestricted(), method, pathname),
      ).toBe(true)
    },
  )

  test('names only known credentials and targets', () => {
    const targets = Object.keys(table.targets)
    const names = Object.keys(table.credentials)
    for (const row of Object.values(table.files))
      for (const [name, allowed] of Object.entries(row)) {
        expect(names).toContain(name)
        expect(targets).toEqual(expect.arrayContaining(allowed))
      }
    for (const allowed of [
      ...Object.values(table.create),
      ...Object.values(table.account),
    ])
      expect(names).toEqual(expect.arrayContaining(allowed))
  })
})
