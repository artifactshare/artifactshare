import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import {
  commandPathsFromHelp,
  extractCommandExamples,
  generateSurface,
  inputParityErrors,
  parseHelp,
  validateCommandCoverage,
  validateDocumentExamples,
  DOCUMENT_PATHS,
  CLI_REFERENCE_PACKAGE_VERSION,
  CLI_SURFACE_SCHEMA_VERSION,
  compareSurfaceSnapshots,
  isRealIsoDate,
  utcDate,
  agentSurfaceKeys,
  validateCapabilityMatrix,
  validateLiteralDuplication,
  generateCliAgentCommands,
  generateOpenApiSurface,
  renderCliReadmeCommandTable,
  renderSkillQuickReferenceTable,
  replaceSkillQuickReferenceTable,
  documentsAtRoot,
} from './generate-surfaces.mjs'

const HELP = `Artifact Share CLI
USAGE:
  artifactshare comments [OPTIONS]

COMMANDS:
  [comments] [OPTIONS]       Comment commands
  list [OPTIONS]              List comments
  post [OPTIONS]              Post a comment

OPTIONS:
  -h, --help                 Display this help message
  --json                     Print stable JSON output
  --thread-id <thread-id>    Thread ID
`

test('parseHelp extracts deterministic usage and long option names', () => {
  assert.deepEqual(parseHelp(HELP), {
    usage: 'artifactshare comments [OPTIONS]',
    options: ['--help', '--json', '--thread-id'],
  })
})

test('commandPathsFromHelp ignores the parent marker', () => {
  assert.deepEqual(commandPathsFromHelp(HELP), ['list', 'post'])
})

test('generateSurface discovers nested commands from help', async () => {
  const helps = new Map([
    [
      '',
      `USAGE:\n  artifactshare [OPTIONS]\n\nCOMMANDS:\n  comments [OPTIONS]\n`,
    ],
    ['comments', HELP],
    [
      'comments list',
      'USAGE:\n  artifactshare comments list [OPTIONS]\n\nOPTIONS:\n  --json x\n',
    ],
    [
      'comments post',
      'USAGE:\n  artifactshare comments post [OPTIONS]\n\nOPTIONS:\n  --json x\n',
    ],
  ])
  assert.deepEqual(
    await generateSurface({ run: (args) => helps.get(args.join(' ')) }),
    {
      schema_version: CLI_SURFACE_SCHEMA_VERSION,
      package_version: CLI_REFERENCE_PACKAGE_VERSION,
      commands: [
        { path: '', usage: 'artifactshare [OPTIONS]', options: [] },
        {
          path: 'comments',
          usage: 'artifactshare comments [OPTIONS]',
          options: ['--help', '--json', '--thread-id'],
        },
        {
          path: 'comments list',
          usage: 'artifactshare comments list [OPTIONS]',
          options: ['--json'],
        },
        {
          path: 'comments post',
          usage: 'artifactshare comments post [OPTIONS]',
          options: ['--json'],
        },
      ],
    },
  )
})

test('generateSurface caches raw help for downstream capability checks', async () => {
  const helpCache = new Map()
  const visibilityHelp =
    '--visibility <visibility> private, workspace, project, or link'
  const expectedVersionHelp =
    '--expected-version <expected-version> Require the current version id, not a version number'
  let runs = 0
  const surface = await generateSurface({
    helpCache,
    run: (args) => {
      runs += 1
      return args.length
        ? `USAGE:\n  artifactshare share [OPTIONS]\n\nOPTIONS:\n  --json x\n  ${expectedVersionHelp}\n  ${visibilityHelp}\n`
        : 'USAGE:\n  artifactshare [OPTIONS]\n\nCOMMANDS:\n  share [OPTIONS]\n'
    },
  })

  assert.equal(runs, 2)
  assert.match(helpCache.get(''), /artifactshare \[OPTIONS\]/)
  assert.match(helpCache.get('share'), /--json/)
  assert.ok(helpCache.get('share').includes(expectedVersionHelp))
  assert.deepEqual(
    surface.commands.find(({ path }) => path === 'share').option_help,
    [expectedVersionHelp, visibilityHelp],
  )

  const cachedSurface = await generateSurface({
    helpCache,
    run: () => {
      throw new Error('cached help must be reused')
    },
  })
  assert.equal(runs, 2)
  assert.deepEqual(cachedSurface, surface)
})

test('generated metadata uses the UTC date supplied at write time', async () => {
  assert.equal(utcDate(new Date('2026-07-18T23:30:00.000Z')), '2026-07-18')
  assert.deepEqual(
    await generateSurface({
      run: (args) =>
        new Map([['', 'USAGE:\n  artifactshare [OPTIONS]\n']]).get(
          args.join(' '),
        ),
      generatedDate: '2026-07-18',
    }),
    {
      schema_version: CLI_SURFACE_SCHEMA_VERSION,
      package_version: CLI_REFERENCE_PACKAGE_VERSION,
      generated_date: '2026-07-18',
      commands: [{ path: '', usage: 'artifactshare [OPTIONS]', options: [] }],
    },
  )
})

test('generated dates accept real past dates without requiring today', () => {
  assert.equal(isRealIsoDate('2026-07-18'), true)
  assert.equal(isRealIsoDate('2026-02-29'), false)
  assert.equal(isRealIsoDate('2026-13-01'), false)
  assert.equal(isRealIsoDate('not-a-date'), false)
})

test('surface comparison accepts a valid past generated date', () => {
  const generated = {
    schema_version: CLI_SURFACE_SCHEMA_VERSION,
    package_version: CLI_REFERENCE_PACKAGE_VERSION,
    commands: [{ path: '', usage: 'artifactshare [OPTIONS]', options: [] }],
  }
  const committed = { ...generated, generated_date: '2026-07-18' }

  assert.deepEqual(compareSurfaceSnapshots(generated, committed), {
    generatedDateIsValid: true,
    deterministicFieldsMatch: true,
  })
})

test('surface comparison rejects invalid dates and deterministic field changes', () => {
  const generated = {
    schema_version: CLI_SURFACE_SCHEMA_VERSION,
    package_version: CLI_REFERENCE_PACKAGE_VERSION,
    commands: [{ path: '', usage: 'artifactshare [OPTIONS]', options: [] }],
  }
  const committed = { ...generated, generated_date: '2026-07-18' }

  assert.deepEqual(
    compareSurfaceSnapshots(generated, {
      ...committed,
      generated_date: '2026-02-29',
    }),
    { generatedDateIsValid: false, deterministicFieldsMatch: true },
  )
  assert.deepEqual(
    compareSurfaceSnapshots(generated, {
      ...committed,
      commands: [
        { path: '', usage: 'artifactshare --changed [OPTIONS]', options: [] },
      ],
    }),
    { generatedDateIsValid: true, deterministicFieldsMatch: false },
  )
})

test('document examples are checked against the committed surface', () => {
  const snapshot = {
    schema_version: CLI_SURFACE_SCHEMA_VERSION,
    commands: [
      {
        path: 'share',
        usage: 'artifactshare share [OPTIONS]',
        options: ['--json', '--home'],
      },
    ],
  }
  assert.deepEqual(
    extractCommandExamples(
      '`npx --yes @artifactshare/cli share report.md --home --json`',
    ),
    [['share', 'report.md', '--home', '--json']],
  )
  assert.deepEqual(
    validateDocumentExamples(snapshot, {
      README: '`artifactshare share report.md --home --json`',
    }),
    [],
  )
  assert.match(
    validateDocumentExamples(snapshot, {
      README: '`artifactshare share report.md --unknown`',
    })[0],
    /unknown option --unknown/,
  )
})

test('README and internal reference cover every public command path', () => {
  const snapshot = {
    schema_version: CLI_SURFACE_SCHEMA_VERSION,
    commands: [{ path: 'share', usage: '', options: [] }],
  }
  assert.deepEqual(validateCommandCoverage(snapshot, { README: '`share`' }), [])
  assert.match(
    validateCommandCoverage(snapshot, { README: '`update`' })[0],
    /missing public command path share/,
  )
})

test('root validation includes the public CLI reference content source', () => {
  assert.ok(
    DOCUMENT_PATHS.includes('apps/web/app/lib/cli-reference-content.ts'),
  )
})

const validMatrix = (overrides = {}) => ({
  surfaces: [
    { id: 'cli_help' },
    { id: 'cli_readme' },
    { id: 'bundled_skill' },
    { id: 'generated_snapshot' },
    { id: 'agent_surface' },
    { id: 'mcp_tools' },
    {
      id: 'changelog',
      default: { kind: 'out_of_scope', reason: 'release only' },
    },
    {
      id: 'public_updates',
      default: { kind: 'out_of_scope', reason: 'release only' },
    },
  ],
  contracts: [
    {
      id: 'contract',
      implementation_path: 'impl.ts',
      identifier: 'REAL_CONTRACT',
    },
  ],
  capabilities: [
    {
      id: 'share',
      cli_commands: ['share'],
      cli_options: {
        share: ['--json', '--token'],
      },
      mcp_tools: ['share_artifact'],
      input_parity: { mcp_to_cli: { content: '<positional>' } },
      contracts: ['contract'],
      surfaces: {
        cli_help: { kind: 'generated', source: 'cli.js', identifier: 'share' },
        cli_readme: {
          kind: 'reference',
          path: 'readme.md',
          identifier: 'share',
        },
        bundled_skill: {
          kind: 'out_of_scope',
          reason: 'この fixture では対象外',
        },
        generated_snapshot: {
          kind: 'generated',
          source: 'snapshot.json',
          identifier: 'share',
        },
        agent_surface: {
          kind: 'out_of_scope',
          reason: 'この fixture では対象外',
        },
        mcp_tools: {
          kind: 'reference',
          path: 'mcp.ts',
          identifier: 'share_artifact',
          scope: { kind: 'mcp_tool', name: 'share_artifact' },
          recovery_identifier: 'If it fails, inspect the returned error',
          contract_identifiers: {
            mcp_name: ["'share_artifact'"],
            mcp_description: ['Share an artifact'],
            mcp_input: ['content'],
            mcp_output: ['id'],
            mcp_recovery: ['If it fails, inspect the returned error'],
          },
        },
      },
      owners: {
        cli_command: ['cli_help'],
        cli_option: ['cli_help'],
        cli_json: ['cli_help'],
        cli_auth: ['cli_help'],
        mcp_name: ['mcp_tools'],
        mcp_description: ['mcp_tools'],
        mcp_input: ['mcp_tools'],
        mcp_output: ['mcp_tools'],
        mcp_recovery: ['mcp_tools'],
      },
    },
  ],
  ...overrides,
})
const injectedMcpSource = `server.registerTool(
    'share_artifact',
    {
      description: toolDescription('Share an artifact. If it fails, inspect the returned error.'),
      inputSchema: {
        content: z.string()
      },
      outputSchema: {
        id: z.string()
      }
    }
  )`
const injectedFiles = {
  'impl.ts': 'REAL_CONTRACT',
  'cli.js': 'share',
  'readme.md': 'share',
  'snapshot.json': 'share',
  'mcp.ts': injectedMcpSource,
}
const injected = (matrix) =>
  validateCapabilityMatrix({
    matrix,
    snapshot: {
      commands: [{ path: 'share', options: ['--json', '--token'] }],
    },
    mcpSource: injectedMcpSource,
    readFile: (path) => injectedFiles[path] ?? '',
  })

test('negative control: a missing CLI capability row fails', () => {
  const errors = validateCapabilityMatrix({
    matrix: validMatrix(),
    snapshot: { commands: [{ path: 'share' }, { path: 'update' }] },
    mcpSource: "registerTool('share_artifact', {})",
    readFile: (path) => injectedFiles[path] ?? '',
  })
  assert.ok(
    errors.some((error) => error.includes('missing CLI command: update')),
  )
})

test('negative control: a missing agent surface key fails', () => {
  const errors = validateCapabilityMatrix({
    matrix: validMatrix(),
    snapshot: { commands: [{ path: 'share' }] },
    mcpSource: "registerTool('share_artifact', {})",
    agentSource:
      "export const AGENT_CAPABILITIES = ['share-html-page'] as const",
    readFile: (path) => injectedFiles[path] ?? '',
  })
  assert.ok(
    errors.some((error) =>
      error.includes('missing agent surface key: share-html-page'),
    ),
  )
  assert.deepEqual(
    agentSurfaceKeys(
      "export const AGENT_CAPABILITIES = ['share-html-page'] as const",
    ),
    ['share-html-page'],
  )
})

test('negative control: an agent surface key requires a discovery owner', () => {
  const matrix = structuredClone(validMatrix())
  matrix.capabilities[0].agent_surface_keys = ['share-html-page']
  delete matrix.capabilities[0].owners.discovery
  const errors = injected(matrix, {
    agentSource: `export const AGENT_CAPABILITIES = [
  'share-html-page',
] as const`,
  })
  assert.ok(
    errors.some((error) => error.includes('missing owner for discovery')),
  )
})

test('negative control: an empty cell and empty out_of_scope reason fail', () => {
  const row = validMatrix().capabilities[0]
  const errors = injected(
    validMatrix({
      capabilities: [
        {
          ...row,
          surfaces: {
            ...row.surfaces,
            bundled_skill: null,
            agent_surface: { kind: 'out_of_scope', reason: '' },
          },
        },
      ],
    }),
  )
  assert.ok(errors.some((error) => error.includes('empty bundled_skill')))
  assert.ok(errors.some((error) => error.includes('empty out_of_scope reason')))
})

test('negative control: only release surfaces may define defaults', () => {
  const matrix = validMatrix()
  matrix.surfaces[0].default = { kind: 'out_of_scope', reason: 'invalid' }
  assert.ok(
    injected(matrix).some((error) =>
      error.includes('only release surfaces may define a default'),
    ),
  )
})

test('negative control: a contract must be mapped exactly once and exist', () => {
  assert.ok(
    injected(
      validMatrix({
        contracts: [
          {
            id: 'contract',
            implementation_path: 'impl.ts',
            identifier: 'MISSING',
          },
        ],
      }),
    ).some((e) => e.includes('missing contract implementation')),
  )
})

test('an export contract names an exported symbol, not any matching text', () => {
  const check = (source) =>
    validateCapabilityMatrix({
      matrix: validMatrix({
        contracts: [
          { id: 'contract', implementation_path: 'impl.ts', export: 'Schema' },
        ],
      }),
      snapshot: {
        commands: [{ path: 'share', options: ['--json', '--token'] }],
      },
      mcpSource: injectedMcpSource,
      readFile: (path) =>
        path === 'impl.ts' ? source : (injectedFiles[path] ?? ''),
    }).filter((error) => error.includes('contract implementation'))
  assert.deepEqual(check('export const Schema = z.object({})'), [])
  assert.deepEqual(check('const Schema = 1\nexport { Schema }'), [])
  assert.equal(check('// Schema used to live here\nconst Schema = 1').length, 1)
})

test('negative control: reference identifier must exist in injected file', () => {
  assert.ok(
    injected(
      validMatrix({
        capabilities: [
          {
            ...validMatrix().capabilities[0],
            surfaces: {
              ...validMatrix().capabilities[0].surfaces,
              mcp_tools: {
                kind: 'reference',
                path: 'mcp.ts',
                identifier: 'missing',
              },
            },
          },
        ],
      }),
    ).some((e) => e.includes('missing reference identifier')),
  )
})

test('negative control: generated identifier must exist in generated source', () => {
  assert.ok(
    injected(
      validMatrix({
        capabilities: [
          {
            ...validMatrix().capabilities[0],
            surfaces: {
              ...validMatrix().capabilities[0].surfaces,
              cli_help: {
                kind: 'generated',
                source: 'cli.js',
                identifier: 'missing',
              },
            },
          },
        ],
      }),
    ).some((e) => e.includes('missing generated identifier')),
  )
})

test('negative control: CLI, MCP, and contract identifiers are unique', () => {
  const row = validMatrix().capabilities[0]
  const errors = injected(
    validMatrix({
      capabilities: [row, { ...row, id: 'other', contracts: ['contract'] }],
    }),
  )
  assert.ok(
    errors.some((error) => error.includes('duplicate capability identifier')),
  )
  assert.ok(
    errors.some((error) => error.includes('contract mapped more than once')),
  )
})

test('negative control: duplicate and forbidden owners fail independently', () => {
  const row = validMatrix().capabilities[0]
  const duplicate = structuredClone(validMatrix())
  duplicate.capabilities[0].owners.cli_command = ['cli_help', 'cli_help']
  assert.ok(
    injected(duplicate).some((error) => error.includes('duplicate owner')),
  )

  const forbidden = structuredClone(validMatrix())
  forbidden.capabilities[0].owners.mcp_description = ['agent_surface']
  assert.ok(
    injected(forbidden).some((error) =>
      error.includes('mcp_description cannot be owned by agent_surface'),
    ),
  )
})

test('negative control: get_artifact read-back identifiers are required', () => {
  const matrix = structuredClone(validMatrix())
  matrix.capabilities[0].mcp_tools = ['get_artifact']
  matrix.capabilities[0].surfaces.mcp_tools = {
    kind: 'reference',
    path: 'mcp.ts',
    identifiers: ["'get_artifact'"],
    scoped_identifiers: [
      'outputSchema: GET_ARTIFACT_OUTPUT_SCHEMA',
      'If the response sets truncated:true',
    ],
    file_scope: {
      kind: 'const_object',
      name: 'GET_ARTIFACT_OUTPUT_SCHEMA',
    },
    file_identifiers: ['content', 'version_id', 'truncated', 'next_offset'],
    scope: { kind: 'mcp_tool', name: 'get_artifact' },
  }
  const errors = validateCapabilityMatrix({
    matrix,
    snapshot: { commands: [{ path: 'share' }] },
    mcpSource: `const GET_ARTIFACT_OUTPUT_SCHEMA = {
  content: z.string(),
  version_id: z.string(),
  truncated: z.boolean()
}

const UNRELATED_OUTPUT_SCHEMA = {
  next_offset: z.number().nullable()
}

server.registerTool(
    'get_artifact',
    {
      description: 'If the response sets truncated:true',
      outputSchema: GET_ARTIFACT_OUTPUT_SCHEMA
    }
  )`,
    readFile: (path) =>
      path === 'mcp.ts'
        ? `const GET_ARTIFACT_OUTPUT_SCHEMA = {
  content: z.string(),
  version_id: z.string(),
  truncated: z.boolean()
}

const UNRELATED_OUTPUT_SCHEMA = {
  next_offset: z.number().nullable()
}

server.registerTool(
    'get_artifact',
    {
      description: 'If the response sets truncated:true',
      outputSchema: GET_ARTIFACT_OUTPUT_SCHEMA
    }
  )`
        : (injectedFiles[path] ?? ''),
  })
  assert.ok(
    errors.some((error) =>
      error.includes('missing file reference identifier next_offset'),
    ),
  )
})

test('negative control: every owned MCP contract is structurally required', () => {
  const matrix = structuredClone(validMatrix())
  matrix.capabilities[0].surfaces.mcp_tools.scope = {
    kind: 'mcp_tool',
    name: 'share_artifact',
  }
  matrix.capabilities[0].surfaces.mcp_tools.recovery_identifier =
    'If it fails, inspect the returned error'
  matrix.capabilities[0].surfaces.mcp_tools.contract_identifiers = {
    mcp_name: ["'share_artifact'"],
    mcp_description: ['Share an artifact'],
    mcp_input: ['content'],
    mcp_output: ['id'],
    mcp_recovery: ['If it fails, inspect the returned error'],
  }
  const validBlock = `server.registerTool(
    'share_artifact',
    {
      description: toolDescription('Share an artifact. If it fails, inspect the returned error.'),
      inputSchema: {
        content: z.string()
      },
      outputSchema: {
        id: z.string()
      }
    }
  )`
  const validateBlock = (mcpSource) =>
    validateCapabilityMatrix({
      matrix,
      snapshot: {
        commands: [{ path: 'share', options: ['--json', '--token'] }],
      },
      mcpSource,
      readFile: (path) =>
        path === 'mcp.ts' ? mcpSource : (injectedFiles[path] ?? ''),
    })
  assert.deepEqual(validateBlock(validBlock), [])
  for (const [contract, changed] of [
    [
      'mcp_description',
      validBlock.replace('Share an artifact', 'Publish content'),
    ],
    ['mcp_input', validBlock.replace('content:', 'source:')],
    [
      'mcp_input',
      validBlock.replace(
        'content: z.string()',
        'content: z.string(),\n        extra: z.string()',
      ),
    ],
    ['mcp_output', validBlock.replace('outputSchema:', 'outputContract:')],
    [
      'mcp_output',
      validBlock.replace(
        'id: z.string()',
        'id: z.string(),\n        extra: z.string()',
      ),
    ],
    [
      'mcp_recovery',
      validBlock.replace(
        'If it fails, inspect the returned error.',
        'No recovery guidance.',
      ),
    ],
  ])
    assert.ok(
      validateBlock(changed).some((error) => error.includes(contract)),
      contract,
    )
})

test('negative control: CLI option, JSON, and auth contracts are required', () => {
  const matrix = structuredClone(validMatrix())
  const validateCli = ({ options, help }) =>
    validateCapabilityMatrix({
      matrix,
      snapshot: { commands: [{ path: 'share', options }] },
      mcpSource: "registerTool('share_artifact', {})",
      cliHelp: () => help,
      readFile: (path) => injectedFiles[path] ?? '',
    })
  const validHelp = `OPTIONS:
  --json      Print stable JSON output
  --token     Bearer token`
  assert.ok(
    validateCli({ options: ['--json', '--token'], help: '' }).some((error) =>
      error.includes('cli_option'),
    ),
  )
  assert.ok(
    validateCli({ options: ['--token'], help: validHelp }).some((error) =>
      error.includes('cli_json'),
    ),
  )
  assert.ok(
    validateCli({ options: ['--json'], help: validHelp }).some((error) =>
      error.includes('cli_auth'),
    ),
  )
})

test('literal duplication uses eighty characters and supports allowances', () => {
  const source = `${'長い説明文'.repeat(20)}。`
  assert.equal(
    validateLiteralDuplication({ source, reference: source }).length,
    1,
  )
  assert.deepEqual(
    validateLiteralDuplication({
      source,
      reference: source,
      allowances: [{ text: source }],
    }),
    [],
  )
  assert.deepEqual(
    validateLiteralDuplication({ source, reference: 'unrelated change' }),
    [],
  )
  const copied = '連続する説明文'.repeat(12)
  assert.equal(
    validateLiteralDuplication({
      source: `異なる前置き。${copied}異なる後置き。`,
      reference: `別の前置き。${copied}別の後置き。`,
    }).length,
    1,
  )
  assert.equal(
    validateLiteralDuplication({
      source: `短い文。${'文をまたぐ連続部分'.repeat(10)}。`,
      reference: `短い文。${'文をまたぐ連続部分'.repeat(10)}。`,
    }).length,
    1,
  )
  assert.equal(
    validateLiteralDuplication({
      source: `${'箇条書きにも残す説明'.repeat(10)}。`,
      reference: `- ${'箇条書きにも残す説明'.repeat(10)}。`,
    }).length,
    1,
  )
})

test('negative control: the matrix checker reads owner and reference files for prose duplication', () => {
  const matrix = structuredClone(validMatrix())
  const prose = `${'複製してはいけない説明'.repeat(10)}。`
  const errors = validateCapabilityMatrix({
    matrix,
    snapshot: { commands: [{ path: 'share' }] },
    mcpSource: "registerTool('share_artifact', {})",
    readFile: (path) => {
      if (path === 'mcp.ts') return `share_artifact ${prose}`
      if (path === 'readme.md') return `share ${prose}`
      return injectedFiles[path] ?? ''
    },
  })
  assert.ok(errors.some((error) => error.includes('literal prose duplication')))
})

test('literal duplication ignores explicit executable command lines', () => {
  const command =
    'npx --yes @artifactshare/cli share ./report.html --project-id example --json'
  assert.deepEqual(
    validateLiteralDuplication({ source: command, reference: command }),
    [],
  )
})

test('CLI help owner prose is checked without scanning its generated bundle', () => {
  const matrix = structuredClone(validMatrix())
  matrix.capabilities[0].surfaces.mcp_tools = {
    kind: 'out_of_scope',
    reason: 'この fixture では対象外',
  }
  matrix.capabilities[0].mcp_tools = null
  for (const owner of [
    'mcp_name',
    'mcp_description',
    'mcp_input',
    'mcp_output',
    'mcp_recovery',
  ])
    delete matrix.capabilities[0].owners[owner]
  const prose = `${'生成物からは検査しない説明'.repeat(10)}。`
  const errors = validateCapabilityMatrix({
    matrix,
    snapshot: { commands: [{ path: 'share' }] },
    mcpSource: '',
    cliHelp: () => `share ${prose}`,
    readFile: (path) =>
      path === 'cli.js' || path === 'readme.md'
        ? `share ${prose}`
        : (injectedFiles[path] ?? ''),
  })
  assert.ok(errors.some((error) => error.includes('literal prose duplication')))
})

test('unrelated reference content succeeds', () => {
  assert.deepEqual(injected(validMatrix()), [])
})

test('presentation surfaces come from the shared contract metadata', () => {
  const commands = generateCliAgentCommands()
  assert.equal(
    commands.open,
    'npx --yes @artifactshare/cli open <artifact-id-or-url> --json',
  )
  assert.match(renderCliReadmeCommandTable(), /`open <target>`/)
  assert.match(renderSkillQuickReferenceTable(), /`share <path> --json`/)
})

test('OpenAPI requires the product scope and advertises all five supported scopes', () => {
  const openapi = generateOpenApiSurface()
  assert.deepEqual(openapi.paths['/mcp'].post.security, [
    { oauth2: ['artifactshare:access'] },
  ])
  assert.deepEqual(
    Object.keys(
      openapi.components.securitySchemes.oauth2.flows.authorizationCode.scopes,
    ),
    ['openid', 'profile', 'email', 'offline_access', 'artifactshare:access'],
  )
  assert.equal(
    openapi.components.securitySchemes.oauth2.flows.authorizationCode.scopes[
      'artifactshare:access'
    ],
    'View, share, update, and permanently delete Artifact Share files; manage projects and comments',
  )
})

// Copy only tracked inputs and install locked dependencies: no ignored build
// output can leak into the checkout used by the supported pnpm commands.
function surfaceCheckout(t) {
  const root = resolve(import.meta.dirname, '../..')
  const checkout = mkdtempSync(resolve(tmpdir(), 'contract-surfaces-'))
  t.after(() => rmSync(checkout, { recursive: true, force: true }))
  const tracked = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean)
  for (const path of tracked) {
    if (!existsSync(resolve(root, path))) continue
    const target = resolve(checkout, path)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(resolve(root, path), target)
  }
  execFileSync(
    'pnpm',
    ['install', '--frozen-lockfile', '--offline', '--ignore-scripts'],
    {
      cwd: checkout,
      stdio: 'pipe',
    },
  )
  const snapshotPath = resolve(
    checkout,
    'apps/web/app/lib/cli-reference-surface.generated.json',
  )
  const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'))
  snapshot.generated_date = '2000-01-01'
  writeFileSync(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`)
  const git = (args) => execFileSync('git', args, { cwd: checkout })
  git(['init', '-q'])
  git(['add', '.'])
  git([
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '-qm',
    'Surface fixture',
  ])
  return { checkout, git }
}

test('supported generation and checks use fresh CLI help in a clean checkout', (t) => {
  const { checkout, git } = surfaceCheckout(t)
  const run = (command) =>
    spawnSync('pnpm', [command], {
      cwd: checkout,
      encoding: 'utf8',
      timeout: 120_000,
    })
  const pass = (command) => {
    const result = run(command)
    assert.equal(result.status, 0, result.stdout + result.stderr)
  }
  const snapshotPath = resolve(
    checkout,
    'apps/web/app/lib/cli-reference-surface.generated.json',
  )
  const sourcePath = resolve(checkout, 'packages/cli/src/cli.ts')
  const distPath = resolve(checkout, 'packages/cli/dist')
  const originalSnapshot = readFileSync(snapshotPath, 'utf8')
  const originalSource = readFileSync(sourcePath, 'utf8')
  assert.equal(existsSync(distPath), false)
  assert.equal(git(['status', '--porcelain']).toString(), '')
  pass('generate:contract-surfaces')
  assert.equal(readFileSync(snapshotPath, 'utf8'), originalSnapshot)
  assert.equal(git(['status', '--porcelain']).toString(), '')
  rmSync(distPath, { recursive: true })
  pass('check:contract-surfaces')

  const openapiPath = resolve(
    checkout,
    'apps/web/app/lib/openapi.generated.json',
  )
  const originalOpenapi = readFileSync(openapiPath, 'utf8')
  const staleOpenapi = JSON.parse(originalOpenapi)
  delete staleOpenapi.paths['/api/cli/artifacts/{id}/adopt']
  writeFileSync(openapiPath, JSON.stringify(staleOpenapi))
  const staleApi = run('check:contract-surfaces')
  assert.notEqual(staleApi.status, 0)
  assert.match(
    staleApi.stdout + staleApi.stderr,
    /openapi.generated.json is out of date/,
  )
  writeFileSync(openapiPath, originalOpenapi)

  // A description-only regression leaves the structured snapshot unchanged,
  // but must still fail capability validation, even with an existing bundle.
  writeFileSync(
    sourcePath,
    originalSource.replace('Print stable JSON output', 'Print output'),
  )
  const staleHelp = run('check:contract-surfaces')
  assert.notEqual(staleHelp.status, 0)
  assert.match(
    staleHelp.stdout + staleHelp.stderr,
    /invalid CLI contract cli_json/,
  )

  // Changing an option must be detected with no bundle and must date the
  // regenerated snapshot today; repeating generation preserves its bytes.
  writeFileSync(
    sourcePath,
    originalSource.replace(
      'const commonArgs = {',
      "const commonArgs = {\n  regressionFlag: { type: 'boolean', toKebab: true },",
    ),
  )
  rmSync(distPath, { recursive: true })
  const staleSnapshot = run('check:contract-surfaces')
  assert.notEqual(staleSnapshot.status, 0)
  assert.match(
    staleSnapshot.stdout + staleSnapshot.stderr,
    /cli-reference-surface.generated.json is out of date/,
  )
  pass('generate:contract-surfaces')
  const changedSnapshot = readFileSync(snapshotPath, 'utf8')
  assert.notEqual(changedSnapshot, originalSnapshot)
  assert.equal(JSON.parse(changedSnapshot).generated_date, utcDate())
  pass('generate:contract-surfaces')
  assert.equal(readFileSync(snapshotPath, 'utf8'), changedSnapshot)
})

test('generated CLI update surface includes the update-only label option', () => {
  const surface = JSON.parse(
    readFileSync(
      new URL(
        '../../apps/web/app/lib/cli-reference-surface.generated.json',
        import.meta.url,
      ),
      'utf8',
    ),
  )
  const update = surface.commands.find((command) => command.path === 'update')
  assert.match(JSON.stringify(update), /--label/)
  const share = surface.commands.find((command) => command.path === 'share')
  assert.doesNotMatch(JSON.stringify(share), /--label/)
})

test('edit reference includes visibility and retention help from the built command surface', async () => {
  const visibilityHelp =
    '--visibility <visibility> private, workspace, project, or link (project requires placement in a project)'
  const retentionHelp =
    '--retain-versions <retain-versions> N or all (owner only). Keeps the latest N versions; publisher-managed artifacts count only publisher versions and keep all versions people added. Older eligible versions are permanently deleted; all clears the limit.'
  const surface = await generateSurface({
    run: (args) =>
      args.length
        ? `USAGE:\n  artifactshare edit [OPTIONS]\n\nOPTIONS:\n  ${visibilityHelp}\n  ${retentionHelp}\n`
        : 'USAGE:\n  artifactshare [OPTIONS]\n\nCOMMANDS:\n  edit [OPTIONS]\n',
  })
  assert.deepEqual(
    surface.commands.find(({ path }) => path === 'edit').option_help,
    [visibilityHelp, retentionHelp],
  )
})

test('edit catalog lists all visibility values', () => {
  const catalog = readFileSync(
    new URL('../../docs/reference/cli-command-catalog.md', import.meta.url),
    'utf8',
  )
  const row = catalog
    .split('\n')
    .find((line) => line.startsWith('| `edit <target>`'))
  assert.ok(row)
  assert.ok(row.includes('--visibility private\\|workspace\\|project\\|link'))
})

test('OpenAPI describes publisher REST operations separately from MCP OAuth', () => {
  const spec = generateOpenApiSurface()
  assert.ok(spec.paths['/api/cli/artifacts/{id}/adopt'].post.responses[415])
  const expected = {
    '/api/cli/artifacts/{id}/adopt': ['post'],
    '/api/cli/artifacts/{id}': ['get', 'delete'],
    '/api/cli/shareables/{id}/edit': ['post', 'patch'],
  }
  for (const [path, methods] of Object.entries(expected)) {
    assert.deepEqual(Object.keys(spec.paths[path]).sort(), methods.sort())
    for (const method of methods) {
      const operation = spec.paths[path][method]
      assert.deepEqual(operation.security, [
        { cliBearer: [] },
        { browserSession: [] },
      ])
      assert.equal(operation.parameters[0].name, 'id')
      assert.equal(operation.parameters[0].required, true)
      for (const status of [200, 400, 401, 403, 404, 409])
        assert.ok(operation.responses[status])
    }
  }
  assert.deepEqual(spec.paths['/mcp'].post.security, [
    { oauth2: ['artifactshare:access'] },
  ])
  assert.deepEqual(
    spec.paths['/api/cli/artifacts/{id}/adopt'].post['x-credential-presets'],
    ['unrestricted', 'browser-session'],
  )
  assert.deepEqual(
    spec.paths['/api/cli/shareables/{id}/edit'].patch['x-credential-presets'],
    ['publisher'],
  )
  assert.equal(
    spec.components.schemas.PublisherAdoptRequest.additionalProperties,
    false,
  )
  assert.equal(
    spec.components.schemas.PublisherRetentionRequest.additionalProperties,
    false,
  )
  const refs = JSON.stringify(spec.paths).matchAll(
    /"\$ref":"#\/components\/schemas\/([^"/]+)"/g,
  )
  for (const [, name] of refs) assert.ok(spec.components.schemas[name], name)
  assert.equal(spec.components.securitySchemes.cliBearer.scheme, 'bearer')
  assert.equal(spec.components.securitySchemes.browserSession.in, 'cookie')
})

test('skill table replacement preserves reordered sections and is idempotent', () => {
  const before =
    '## Output contract\n\nKeep recovery.\n\n## Quick reference\n\n'
  const after = '\n\nKeep this prose.\n\n## Share\n\nKeep sharing.\n'
  const result = replaceSkillQuickReferenceTable(
    `${before}| Old | Table |${after}`,
  )
  assert.equal(result, `${before}${renderSkillQuickReferenceTable()}${after}`)
  assert.equal(replaceSkillQuickReferenceTable(result), result)
})

test('document collection checks examples in nested bundled references', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'skill-documents-'))
  try {
    for (const path of DOCUMENT_PATHS) {
      mkdirSync(dirname(resolve(root, path)), { recursive: true })
      writeFileSync(resolve(root, path), '')
    }
    const reference =
      'packages/cli/skills/artifactshare/references/nested/detail.md'
    mkdirSync(dirname(resolve(root, reference)), { recursive: true })
    writeFileSync(
      resolve(root, reference),
      '`artifactshare share report.md --unknown`',
    )
    const documents = documentsAtRoot(root)
    assert.ok(Object.hasOwn(documents, reference))
    const errors = validateDocumentExamples(
      { commands: [{ path: 'share', options: ['--json'] }] },
      documents,
    )
    assert.ok(
      errors.some(
        (error) =>
          error.includes(reference) &&
          error.includes('unknown option --unknown'),
      ),
    )
    writeFileSync(
      resolve(root, reference),
      '`artifactshare invented report.md`',
    )
    assert.ok(
      validateDocumentExamples(
        { commands: [{ path: 'share', options: [] }] },
        documentsAtRoot(root),
      ).length > 0,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('OpenAPI documents logical version summaries and bounded history without publisher access', () => {
  const spec = generateOpenApiSurface()
  const history = spec.paths['/api/cli/artifacts/{id}/versions'].get
  assert.deepEqual(history['x-credential-presets'], [
    'unrestricted',
    'agent',
    'browser-session',
  ])
  assert.equal(history.parameters[1].name, 'cursor')
  assert.match(history.description, /50 entries per page/)
  for (const path of [
    '/api/cli/artifacts',
    '/api/cli/artifacts/{id}',
    '/api/cli/artifacts/{id}/versions',
  ]) {
    assert.match(
      spec.paths[path].get.description,
      /Static-site history and totals include only published versions with a publication timestamp for every caller, including owners/,
    )
  }
  for (const name of ['ArtifactReadResponse', 'ArtifactVersionsResponse']) {
    const schema = spec.components.schemas[name]
    for (const field of [
      'retain_versions',
      'version_count',
      'total_size_bytes',
    ])
      assert.ok(schema.required.includes(field))
  }
  for (const name of [
    'PublisherSingleFileReadResponse',
    'PublisherStaticSiteReadResponse',
  ]) {
    const schema = spec.components.schemas[name]
    for (const field of ['version_count', 'total_size_bytes']) {
      assert.equal(Object.hasOwn(schema.properties, field), false)
      assert.equal(schema.required.includes(field), false)
    }
  }
  assert.ok(
    spec.components.schemas.PublisherStaticSiteReadResponse.required.includes(
      'retain_versions',
    ),
  )
  assert.ok(
    spec.components.schemas.ArtifactStaticSiteReadResponse.allOf[1].required.includes(
      'total_size_bytes',
    ),
  )
  const listEntry =
    spec.components.schemas.ArtifactsListResponse.properties.artifacts.items
  assert.ok(Object.hasOwn(listEntry.properties, 'total_size_bytes'))
  assert.equal(listEntry.required.includes('total_size_bytes'), false)
  for (const field of ['excerpt', 'group_size', 'group_size_relation']) {
    assert.ok(Object.hasOwn(listEntry.properties, field))
    assert.equal(listEntry.required.includes(field), false)
  }
})

test('collection OpenAPI declares only actual filters and page responses', () => {
  const operation = generateOpenApiSurface().paths['/api/cli/artifacts'].get
  assert.deepEqual(
    operation.parameters.map((parameter) => [parameter.name, parameter.in]),
    [
      ...['q', 'owner_user_ids', 'date_field', 'days', 'from', 'to'].map(
        (name) => [name, 'query'],
      ),
      ['project_id', 'query'],
      ['query', 'query'],
      ['cursor', 'query'],
    ],
  )
  assert.equal(
    operation.responses['503'].description,
    'Search capacity exceeded (search_capacity_exceeded). Narrow the query or filters and search again. This error is not a zero-result search.',
  )
  assert.match(
    operation.responses['429'].description,
    /search_daily_limit_exceeded.*retry_at/,
  )
  assert.deepEqual(operation.responses['429'].headers['Retry-After'], {
    schema: { type: 'integer', minimum: 1 },
  })
  assert.deepEqual(Object.keys(operation.responses), [
    '200',
    '400',
    '401',
    '403',
    '429',
    '503',
  ])
})

test('MCP tool contracts are read from the syntax tree, not the layout', async () => {
  const { mcpToolBlock, mcpToolNames, mcpToolSchemaFields } =
    await import('./source-syntax.mjs')
  const source = `const BASE = { id: z.string() }
const OUTPUT = { ...BASE, url: z.string() }
export function register(server) {
  if (ready) server.registerTool('nested_tool', {
      inputSchema: { body: z.string(), 'reply_to': z.string().optional() },
      outputSchema: OUTPUT,
    })
  server
    .registerTool(
      "other_tool",
      { inputSchema: z.object({ id: z.string() }) },
    )
}`
  assert.deepEqual(mcpToolNames(source), ['nested_tool', 'other_tool'])
  assert.match(mcpToolBlock(source, 'other_tool'), /^registerTool|^server/)
  assert.deepEqual(mcpToolSchemaFields(source, 'nested_tool', 'inputSchema'), [
    'body',
    'reply_to',
  ])
  assert.deepEqual(mcpToolSchemaFields(source, 'nested_tool', 'outputSchema'), [
    'id',
    'url',
  ])
  assert.deepEqual(mcpToolSchemaFields(source, 'other_tool', 'inputSchema'), [
    'id',
  ])
})

test('a capability on both the CLI and MCP must map every input of one to the other', () => {
  const row = {
    id: 'cap:skill get',
    cli_commands: ['skill get'],
    mcp_tools: ['get_skill'],
    surfaces: {
      mcp_tools: {
        contract_identifiers: { mcp_input: ['skill_id', 'name', 'none'] },
      },
    },
    cli_options: { 'skill get': ['--help', '--json', '--name', '--project'] },
  }
  assert.deepEqual(inputParityErrors(row), [
    'cap:skill get: missing input_parity between get_skill and skill get',
  ])
  assert.deepEqual(
    inputParityErrors({
      ...row,
      input_parity: {
        mcp_to_cli: { skill_id: '<positional>', name: '--name' },
      },
    }),
    [
      'cap:skill get: MCP input none has no CLI counterpart in input_parity',
      'cap:skill get: CLI option --project has no MCP counterpart; map it in input_parity.mcp_to_cli or say why in input_parity.cli_only',
    ],
  )
  assert.deepEqual(
    inputParityErrors({
      ...row,
      input_parity: {
        mcp_to_cli: {
          skill_id: '<positional>',
          name: '--name',
          none: '--none',
        },
        cli_only: { '--project': 'MCP passes project_id to another tool' },
      },
    }),
    [
      'cap:skill get: input_parity maps none to --none, which the CLI does not have',
    ],
  )
})
