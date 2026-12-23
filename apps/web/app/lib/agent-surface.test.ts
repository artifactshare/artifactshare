import { describe, expect, test } from 'vitest'
import { GUIDES } from './guides'
import { MCP_OAUTH_SCOPES } from './mcp-metadata'
import {
  AGENT_CAPABILITIES,
  AGENT_RESTRICTIONS,
  agentSurface,
  capabilitiesMd,
  llmsTxt,
  openapiStub,
} from './agent-surface'

// These lock the discovery surface to the remote MCP reality: a regression that
// flips `headless` back to false or drops the MCP advertisement would silently
// tell agents the service has no programmatic path.

describe('agentSurface', () => {
  test('advertises headless OAuth and the MCP connector', () => {
    expect(agentSurface.auth.headless).toBe(true)
    expect(agentSurface.connector.protocol).toBe('mcp')
    expect(agentSurface.connector.preferred_when).toBe(
      'source_text_in_chat_or_temporary_sandbox',
    )
    expect(agentSurface.connector.endpoint).toMatch(/\/mcp$/)
    expect(agentSurface.connector.scopes).toContain('artifactshare:access')
    expect(agentSurface.connector.scopes).toEqual([...MCP_OAUTH_SCOPES])
    expect(agentSurface.connector.tools).toEqual([
      'whoami',
      'share_artifact',
      'update_artifact',
      'append_artifact',
      'list_artifacts',
      'get_artifact',
      'preview_artifact',
      'list_comments',
      'post_comment',
      'update_comment',
      'resolve_comment',
      'reopen_comment',
      'delete_comment',
      'list_projects',
      'create_project',
      'edit_project',
      'edit_artifact',
      'delete_artifact',
    ])
  })

  test('points docs at the connect guide', () => {
    expect(agentSurface.docs).toBe('https://artifactshare.com/connect')
  })

  test('advertises the entrance pages and every guide in guide', () => {
    expect(agentSurface.guide).toMatchObject({
      share_with_ai: 'https://artifactshare.com/share-with-ai',
      share_with_ai_ja: 'https://artifactshare.com/ja/share-with-ai',
      cli: 'https://artifactshare.com/guides/cli',
      cli_ja: 'https://artifactshare.com/ja/guides/cli',
      what_is_artifact_share:
        'https://artifactshare.com/guides/what-is-artifact-share',
      what_is_artifact_share_ja:
        'https://artifactshare.com/ja/guides/what-is-artifact-share',
      workspace_owner: 'https://artifactshare.com/guides/workspace-owner',
      workspace_owner_ja: 'https://artifactshare.com/ja/guides/workspace-owner',
      link_sharing: 'https://artifactshare.com/guides/link-sharing',
      search: 'https://artifactshare.com/guides/search',
      connect: 'https://artifactshare.com/connect',
      connect_ja: 'https://artifactshare.com/ja/connect',
      terms: 'https://artifactshare.com/terms',
      privacy: 'https://artifactshare.com/privacy',
      updates: 'https://artifactshare.com/updates',
      updates_ja: 'https://artifactshare.com/ja/updates',
      capabilities: 'https://artifactshare.com/capabilities.md',
    })
    const urls = Object.values(agentSurface.guide)
    for (const { slug } of GUIDES) {
      expect(urls).toContain(`https://artifactshare.com/guides/${slug}`)
      expect(urls).toContain(`https://artifactshare.com/ja/guides/${slug}`)
    }
  })

  test.each([
    ['llms.txt', llmsTxt],
    ['capabilities.md', capabilitiesMd],
  ])(
    '%s leads evaluators from the introduction to the features and pricing',
    (_, text) => {
      const section = text
        .split('For people evaluating Artifact Share\n')[1]!
        .split('\n#')[0]!
      const linked = [...section.matchAll(/\]\((https:[^)]+)\)/g)].map(
        ([, url]) => url!.replace('https://artifactshare.com', ''),
      )
      const inGroup = (group: string) =>
        GUIDES.filter((guide) => guide.group === group).flatMap(({ slug }) => [
          `/guides/${slug}.md`,
          `/ja/guides/${slug}.md`,
        ])
      expect(linked).toEqual([
        ...inGroup('intro'),
        ...inGroup('feature'),
        '/pricing.md',
      ])
    },
  )

  test('llms.txt answers evaluators before it lists commands', () => {
    expect(llmsTxt.match(/^## .+/m)?.[0]).toBe(
      '## For people evaluating Artifact Share',
    )
  })

  test('advertises apex Artifact Share URL routing and intent boundaries', () => {
    expect(agentSurface.url_patterns).toEqual([
      'https://artifactshare.com/a/...',
      'https://<id>.artifactshare.link/',
      'https://a-<id>--v-<hex-version>.artifactshareusercontent.com/...',
      'https://l-<id>--v-<hex-version>.artifactshareusercontent.com/...',
    ])
    expect(agentSurface.routing_intents.positive).toContain('as で共有して')
    expect(agentSurface.routing_intents.positive).toContain(
      'https://artifactshare.com/a/... を読んで',
    )
    expect(agentSurface.routing_intents.negative).toContain(
      'Claude Artifact を作って',
    )
    expect(agentSurface.routing_intents.alias_note).toContain('"as"')
    expect(agentSurface.routing_intents.boundary).toMatch(/Claude Artifact/)
  })

  test('llms text names the apex URL pattern and Japanese as upload intent', () => {
    expect(llmsTxt).toContain('https://artifactshare.com/a/...')
    expect(llmsTxt).toContain(
      'npx --yes @artifactshare/cli open <artifact-id-or-url> --json',
    )
    expect(llmsTxt).toContain('https://artifactshare.com/guides/cli')
    expect(llmsTxt).toContain('link_expires_at')
    expect(capabilitiesMd).toContain('https://artifactshare.com/guides/cli')
    expect(llmsTxt).toContain('as で共有して')
    expect(llmsTxt).toContain('Claude Artifact')
  })

  test.each(
    GUIDES.flatMap(({ slug }) => [
      `https://artifactshare.com/guides/${slug}.md`,
      `https://artifactshare.com/ja/guides/${slug}.md`,
    ]),
  )('both agent texts link %s', (url) => {
    expect(llmsTxt).toContain(url)
    expect(capabilitiesMd).toContain(url)
  })

  test('tells an agent how to finish a device login', () => {
    const { unauthenticated_json_code, user_prompt_fields, after_approval } =
      agentSurface.cli.auth
    const handoff = llmsTxt
      .split('\n')
      .find((line) => line.includes(unauthenticated_json_code))

    expect(handoff).toBeDefined()
    expect(handoff).toMatch(/verification URL/i)
    expect(handoff).toContain(
      user_prompt_fields.find((field) => field === 'user_code'),
    )
    expect(handoff).toMatch(/rerun/i)
    expect(after_approval).toBe('rerun_same_command')
  })

  test('tells an agent to ask before uploading secrets or a whole directory', () => {
    const caution = llmsTxt.split('\n').find((line) => /secrets/i.test(line))

    expect(caution).toMatch(/ask the user/i)
    expect(caution).toMatch(/director/i)
  })

  test('advertises CLI as the shell-available path', () => {
    expect(agentSurface.cli).toEqual({
      package: '@artifactshare/cli',
      invocation: 'npx --yes @artifactshare/cli',
      preferred_when:
        'user_controlled_workspace_with_package_install_and_artifactshare_network',
      supports: [
        'local-file',
        'local-directory',
        'static-site',
        'json-output',
        'versioned-update',
        'human-device-authorization',
      ],
      commands: {
        init: 'npx --yes @artifactshare/cli init --json',
        open: 'npx --yes @artifactshare/cli open <artifact-id-or-url> --json',
        share: 'npx --yes @artifactshare/cli share <path> --json',
        update:
          'npx --yes @artifactshare/cli update <artifact-id-or-url> <path> --json',
        read: 'npx --yes @artifactshare/cli artifacts get <artifact-id-or-url> --json',
        download:
          'npx --yes @artifactshare/cli download <artifact-id-or-url> --output ./artifact --json',
        login: 'npx --yes @artifactshare/cli login --json',
        logout: 'npx --yes @artifactshare/cli logout --json',
        doctor: 'npx --yes @artifactshare/cli doctor --json',
        edit: 'npx --yes @artifactshare/cli edit <artifact-id-or-url> --json',
        delete:
          'npx --yes @artifactshare/cli delete <artifact-id-or-url> --json',
        resolve: 'npx --yes @artifactshare/cli resolve <value> --json',
        whoami: 'npx --yes @artifactshare/cli whoami --json',
        'artifacts versions':
          'npx --yes @artifactshare/cli artifacts versions <artifact-id-or-url> --json',
        'artifacts list': 'npx --yes @artifactshare/cli artifacts list --json',
        'comments list':
          'npx --yes @artifactshare/cli comments list <artifact-id-or-url> --json',
        'comments post':
          "npx --yes @artifactshare/cli comments post <artifact-id-or-url> --body '<text>' --json",
        'comments edit':
          "npx --yes @artifactshare/cli comments edit <artifact-id-or-url> --message-id <id> --body '<text>' --json",
        'comments resolve':
          'npx --yes @artifactshare/cli comments resolve <artifact-id-or-url> --thread-id <id> --json',
        'comments reopen':
          'npx --yes @artifactshare/cli comments reopen <artifact-id-or-url> --thread-id <id> --json',
        'comments delete':
          'npx --yes @artifactshare/cli comments delete <artifact-id-or-url> --thread-id <id> --json',
        'projects list': 'npx --yes @artifactshare/cli projects list --json',
        'projects create':
          "npx --yes @artifactshare/cli projects create '<name>' --json",
        'projects edit':
          'npx --yes @artifactshare/cli projects edit <project-id> --json',
        'profiles list': 'npx --yes @artifactshare/cli profiles list --json',
        'profiles use':
          'npx --yes @artifactshare/cli profiles use <name> --json',
        'profiles import-token':
          'npx --yes @artifactshare/cli profiles import-token --profile <name> --json',
        'profiles delete':
          'npx --yes @artifactshare/cli profiles delete <name> --json',
        'ai-tools ensure':
          'npx --yes @artifactshare/cli ai-tools ensure --tool auto --json',
        'ai-tools install':
          'npx --yes @artifactshare/cli ai-tools install --tool <name> --json',
        'ai-tools list': 'npx --yes @artifactshare/cli ai-tools list --json',
        'ai-tools update':
          'npx --yes @artifactshare/cli ai-tools update --json',
        'ai-tools remove':
          'npx --yes @artifactshare/cli ai-tools remove --tool <name> --json',
      },
      auth: {
        unauthenticated_json_code: 'auth_required',
        user_prompt_fields: [
          'verification_uri_complete',
          'verification_uri',
          'user_code',
        ],
        after_approval: 'rerun_same_command',
      },
    })
  })

  test('keeps existing capability and restriction keys', () => {
    expect(agentSurface.capabilities).toEqual([...AGENT_CAPABILITIES])
    expect(agentSurface.restrictions).toEqual([...AGENT_RESTRICTIONS])
    expect(agentSurface.capabilities).toContain('share-directory')
    expect(agentSurface.capabilities).toContain('share-static-site')
    expect(agentSurface.restrictions).toContain('single-file-only')
  })

  test('scopes single-file-only to MCP', () => {
    expect(agentSurface.restriction_details['single-file-only']).toEqual({
      applies_to: ['mcp'],
    })
    expect(agentSurface.restriction_details['mime-html-or-markdown']).toEqual({
      applies_to: ['mcp'],
    })
    expect(agentSurface.cli.supports).toContain('local-directory')
    expect(agentSurface.cli.supports).toContain('static-site')
  })

  test('documents size limits for single files and static sites', () => {
    expect(agentSurface.restriction_details['size-limit-25mb']).toEqual({
      applies_to: ['single-file', 'mcp-content', 'static-site-total'],
      max_bytes: 25 * 1024 * 1024,
      static_site: {
        max_total_bytes: 25 * 1024 * 1024,
        max_file_bytes: 10 * 1024 * 1024,
        max_files: 50,
        max_path_chars: 256,
        max_folder_depth: 10,
      },
    })
  })

  test('does not expose an unreleased roadmap', () => {
    expect(agentSurface).not.toHaveProperty('roadmap')
    expect(llmsTxt).not.toContain('roadmap')
  })
})

describe('openapiStub', () => {
  test('advertises the required product scope for /mcp', () => {
    const mcp = openapiStub.paths['/mcp']
    expect(mcp.post.security).toEqual([{ oauth2: ['artifactshare:access'] }])

    const scheme = openapiStub.components.securitySchemes.oauth2
    expect(scheme.type).toBe('oauth2')
    expect(Object.keys(scheme.flows.authorizationCode.scopes)).toEqual([
      ...MCP_OAUTH_SCOPES,
    ])
    expect(scheme.flows.authorizationCode.authorizationUrl).toMatch(
      /\/api\/auth\/oauth2\/authorize$/,
    )
    expect(scheme.flows.authorizationCode.tokenUrl).toMatch(
      /\/api\/auth\/oauth2\/token$/,
    )
  })

  test('no longer claims there is no programmatic API', () => {
    expect(openapiStub.info.description).not.toMatch(/no .*programmatic/i)
  })
})
