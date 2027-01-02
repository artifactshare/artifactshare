import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/server/validators/cf-worker'
import {
  McpServer,
  type RegisteredTool,
  WebStandardStreamableHTTPServerTransport,
  createMcpHandler,
  isLegacyRequest,
} from '@modelcontextprotocol/server'
import { mcpResourceUrl } from '~/lib/mcp-metadata'
import type { McpRequestContext } from './identity.server'
import { registerArtifactResource } from './artifact-resource.server'
import { registerArtifactPreviewResource } from './preview-widget.server'
import { SKILL_INSTRUCTIONS } from './skill-tools.server'
import { registerArtifactTools } from './tools.server'

const MCP_SERVER_INFO = {
  name: 'artifactshare',
  version: '0.1.0',
  title: 'Artifact Share',
} as const

const READ_ONLY_INSTRUCTIONS =
  'This connection is read-only: the person let it read Artifact Share, not create, change, share, or delete. When a task needs that, tell them to switch this connection to "Read and write" under Settings > Apps and connections on Artifact Share.'

function disableWritingToolsOnRegistration(server: McpServer) {
  const register = server.registerTool.bind(server) as (
    ...args: unknown[]
  ) => RegisteredTool
  server.registerTool = ((...args: unknown[]) => {
    const tool = register(...args)
    if (tool.annotations?.readOnlyHint !== true) tool.disable()
    return tool
  }) as McpServer['registerTool']
}

/**
 * Build a fresh MCP server for one stateless request. The Streamable HTTP
 * transport handles a single request per instance, so each request creates a
 * new server+transport pair (see transport.server.ts).
 *
 * The validator is pinned to @cfworker/json-schema on purpose: the SDK default
 * constructs an AJV instance, and AJV's codegen (`new Function`) is blocked on
 * Workers. This provider validates without code generation.
 */
export function createMcpServer(ctx: McpRequestContext): McpServer {
  const instructions = [
    ...(ctx.skillsEnabled ? [SKILL_INSTRUCTIONS] : []),
    ...(ctx.readOnly ? [READ_ONLY_INSTRUCTIONS] : []),
  ]
  const server = new McpServer(MCP_SERVER_INFO, {
    capabilities: { tools: {}, resources: {} },
    jsonSchemaValidator: new CfWorkerJsonSchemaValidator(),
    ...(instructions.length > 0
      ? { instructions: instructions.join('\n\n') }
      : {}),
  })
  if (ctx.readOnly) disableWritingToolsOnRegistration(server)
  registerArtifactTools(server, ctx)
  const artifactResource = registerArtifactResource(server, ctx)
  registerArtifactPreviewResource(
    server,
    new URL(ctx.baseUrl).origin,
    mcpResourceUrl(ctx.baseUrl),
  )

  const listArtifacts = artifactResource.resourceTemplate.listCallback
  if (!listArtifacts) {
    throw new Error('Artifact resource listing is unavailable.')
  }

  // The SDK includes every static resource in resources/list. Keep the
  // ui:// preview readable for MCP Apps, but expose only user-selectable
  // artifacts through resource discovery.
  server.server.setRequestHandler('resources/list', (_request, request) =>
    listArtifacts(request),
  )
  return server
}

const withoutJsonModeNotice = { debug: console.debug }

export async function serveMcpRequest(
  request: Request,
  ctx: McpRequestContext,
): Promise<Response> {
  if (await isLegacyRequest(request)) {
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    await createMcpServer(ctx).connect(transport)
    return await transport.handleRequest(request)
  }
  const response = await createMcpHandler(() => createMcpServer(ctx), {
    legacy: 'reject',
    responseMode: 'json',
    logger: withoutJsonModeNotice,
  }).fetch(request)
  if (response.headers.get('content-type')?.startsWith('text/event-stream'))
    return response
  return new Response(await response.arrayBuffer(), response)
}
