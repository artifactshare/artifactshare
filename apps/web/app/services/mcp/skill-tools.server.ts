import {
  ArtifactIdSchema,
  SkillGetResponseSchema,
  SkillScriptKindSchema,
  SkillScriptSizeSchema,
  type SkillGetResponse,
} from '@artifactshare/contract'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { assertNever } from '~/lib/assert-never'
import {
  getDefaultSkill,
  getSkill,
  readSkillFile,
  type SkillReader,
} from '~/services/skill/skill-read.server'
import {
  SKILL_NOT_APPROVED_MESSAGE,
  skillGetBody,
} from '~/services/skill/skill-responses.server'
import {
  mcpUserAsSessionUser,
  type McpRequestContext,
  type McpUser,
} from './identity.server'
import {
  READ_ONLY_ANNOTATIONS,
  mcpOutputField,
  perUserLimit,
  toolDescription,
  toolError,
  unresolvedUserError,
  type ToolTextResult,
} from './tool-support.server'

export const SKILL_INSTRUCTIONS =
  "Before writing a document, call get_skill with the destination project_id (or with no project_id for your own default skill) and follow the SKILL.md it returns. Read only the reference files it needs with read_skill_file. A script whose kind is not pure needs the user's machine: run it through the Artifact Share CLI (`npx --yes @artifactshare/cli skill path <skill-id>`), never here."

const SCRIPT_FIELDS = z.object({
  kind: SkillScriptKindSchema,
  size: SkillScriptSizeSchema,
})

const SKILL_OUTPUT = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  url: z.string(),
  version: z.object({
    id: z.string(),
    number: z.number(),
    folder_sha256: z.string(),
  }),
  skill_md: z.string(),
  scripts_approved: z.boolean(),
  files: z.array(
    z.object({
      path: z.string(),
      sha256: z.string(),
      size: z.number(),
      script: SCRIPT_FIELDS.optional(),
    }),
  ),
})

const GET_SKILL_OUTPUT_SCHEMA = {
  source: z.enum(['requested', 'project', 'user']).nullable(),
  skill: mcpOutputField(
    SKILL_OUTPUT.nullable(),
    SkillGetResponseSchema.nullable(),
  ),
}

const READ_SKILL_FILE_OUTPUT_SCHEMA = {
  path: z.string(),
  sha256: z.string(),
  size: z.number(),
  encoding: z.enum(['utf-8', 'base64']),
  content: z.string(),
  script: SCRIPT_FIELDS.optional(),
}

const versionInput = z
  .number()
  .int()
  .positive()
  .optional()
  .describe('A version number of skill_id. Omit for the current version.')

export function registerSkillTools(
  server: McpServer,
  ctx: McpRequestContext,
  getUser: () => Promise<McpUser | null>,
): void {
  const reader = async (): Promise<SkillReader | null> => {
    const user = await getUser()
    return user
      ? { user: mcpUserAsSessionUser(user), surface: 'mcp', agent: null }
      : null
  }

  server.registerTool(
    'get_skill',
    {
      title: 'Get skill',
      description: toolDescription(
        `Read the skill to follow before writing a document. Pass project_id for the destination project: it returns the project's default skill, else your own. Omit project_id for your own default skill, or pass skill_id (and optionally version) for a specific skill. The result has SKILL.md and the list of the skill's files; skill is null when there is none to follow. ${SKILL_INSTRUCTIONS}`,
      ),
      outputSchema: GET_SKILL_OUTPUT_SCHEMA,
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: {
        project_id: z
          .string()
          .min(1)
          .optional()
          .describe('The destination project id from list_projects.'),
        skill_id: ArtifactIdSchema.optional().describe(
          'A specific skill to read instead of the default.',
        ),
        version: versionInput,
      },
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const skillReader = await reader()
      if (!skillReader) return unresolvedUserError()
      if (args.skill_id === undefined) {
        if (args.version !== undefined)
          return toolError({
            code: 'invalid-input',
            message: 'version needs skill_id.',
            recoverable_by: 'agent',
            hint: 'Pass skill_id with version, or drop version for the default skill.',
          })
        const result = await getDefaultSkill(
          ctx.db,
          skillReader,
          args.project_id ?? null,
        )
        if (result.kind === 'none') return skillResult(null, null)
        if (result.kind === 'project-not-found')
          return toolError({
            code: 'not-found',
            message: 'No project with that id is visible to you.',
            recoverable_by: 'agent',
            hint: 'Call list_projects for the project ids you can use.',
          })
        if (result.kind !== 'ok') return skillReadError(result)
        return skillResult(
          result.source,
          skillGetBody(result.skill, ctx.baseUrl),
        )
      }
      const result = await getSkill(
        ctx.db,
        skillReader,
        args.skill_id,
        args.version ?? null,
      )
      if (result.kind !== 'ok') return skillReadError(result)
      return skillResult('requested', skillGetBody(result.skill, ctx.baseUrl))
    },
  )

  server.registerTool(
    'read_skill_file',
    {
      title: 'Read skill file',
      description: toolDescription(
        "Read one file of a skill, by a path from get_skill's files. Read only the references SKILL.md asks for. A script of a skill from another workspace is refused with skill-not-approved: continue without it.",
      ),
      outputSchema: READ_SKILL_FILE_OUTPUT_SCHEMA,
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: {
        skill_id: ArtifactIdSchema.describe('The skill id from get_skill.'),
        path: z
          .string()
          .min(1)
          .describe('The file path, such as references/style.md.'),
        version: versionInput,
      },
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const skillReader = await reader()
      if (!skillReader) return unresolvedUserError()
      const result = await readSkillFile(
        ctx.db,
        skillReader,
        args.skill_id,
        args.path,
        args.version ?? null,
      )
      if (result.kind !== 'ok') return skillReadError(result)
      const text = utf8(result.bytes)
      const payload = {
        path: result.file.path,
        sha256: result.file.sha256,
        size: result.file.size,
        encoding: text === null ? 'base64' : 'utf-8',
        content: text ?? Buffer.from(result.bytes).toString('base64'),
        ...(result.file.script ? { script: result.file.script } : {}),
      }
      return {
        content: [
          {
            type: 'text',
            text: text ?? `${result.file.path} is binary (base64 in content).`,
          },
        ],
        structuredContent: payload,
      }
    },
  )
}

function skillResult(
  source: 'requested' | 'project' | 'user' | null,
  skill: SkillGetResponse | null,
): ToolTextResult {
  return {
    content: [{ type: 'text', text: skillText(source, skill) }],
    structuredContent: { source, skill },
  }
}

function skillText(
  source: 'requested' | 'project' | 'user' | null,
  skill: SkillGetResponse | null,
): string {
  if (!skill)
    return 'No skill to follow here: the project has no default skill and you have none of your own. Write without one.'
  const origin =
    source === 'project'
      ? "This is the destination project's default skill."
      : source === 'user'
        ? 'This is your own default skill.'
        : 'This is the skill you asked for.'
  const files = skill.files
    .filter((file) => file.path !== '/SKILL.md')
    .map((file) => {
      const script = !file.script
        ? ''
        : !skill.scripts_approved
          ? ' (script, not approved here)'
          : file.script.kind === 'pure'
            ? ' (script, pure)'
            : ` (script, ${file.script.kind}: run it through the CLI)`
      return `- ${file.path.slice(1)}${script}`
    })
  return [
    `Skill ${skill.name}, version ${skill.version.number} (skill_id ${skill.id}). ${origin}`,
    '',
    skill.skill_md,
    ...(files.length > 0
      ? ['', 'Files you can read with read_skill_file:', ...files]
      : []),
    ...(skill.scripts_approved || !skill.files.some((file) => file.script)
      ? []
      : [
          '',
          'This skill comes from another workspace, so its scripts are not approved here: continue without them.',
        ]),
  ].join('\n')
}

function skillReadError(
  result: Exclude<
    | Awaited<ReturnType<typeof getSkill>>
    | Awaited<ReturnType<typeof readSkillFile>>,
    { kind: 'ok' }
  >,
): ToolTextResult {
  switch (result.kind) {
    case 'not-found':
      return toolError({
        code: 'not-found',
        message: 'No skill with that id and version is visible to you.',
        recoverable_by: 'agent',
        hint: 'Call get_skill without skill_id for the default skill.',
      })
    case 'file-not-found':
      return toolError({
        code: 'skill-file-not-found',
        message: 'This version of the skill has no file at that path.',
        recoverable_by: 'agent',
        hint: "Pass a path from get_skill's files.",
      })
    case 'not-approved':
      return toolError({
        code: 'skill-not-approved',
        message: SKILL_NOT_APPROVED_MESSAGE,
        recoverable_by: 'agent',
      })
    case 'hash-mismatch':
      return toolError({
        code: 'skill-file-hash-mismatch',
        message:
          'The stored file does not match the hash recorded for this version.',
        recoverable_by: 'human',
        hint: 'Do not use this file. Report the skill to a workspace admin.',
      })
    case 'source-unavailable':
      return toolError({
        code: 'source-unavailable',
        message: 'The skill is temporarily unavailable.',
        recoverable_by: 'agent',
        hint: 'Try again shortly.',
      })
    default:
      return assertNever(result)
  }
}

function utf8(bytes: ArrayBuffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}
