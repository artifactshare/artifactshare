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
  PURE_SCRIPT_EXTENSIONS,
  SCRIPT_SIZES,
  skillRunLimits,
  type ScriptRunStatus,
} from '~/services/skill/skill-run-policy.server'
import {
  runSkillScript,
  type RunSkillScriptOutcome,
  type SkillRunRefusedCode,
} from '~/services/skill/skill-run.server'
import {
  mcpUserAsSessionUser,
  type McpRequestContext,
  type McpUser,
} from './identity.server'
import {
  READ_ONLY_ANNOTATIONS,
  jsonResult,
  mcpOutputField,
  perUserLimit,
  toolDescription,
  toolError,
  unresolvedUserError,
  type ToolTextResult,
} from './tool-support.server'

export const SKILL_INSTRUCTIONS =
  "Before writing a document, call get_skill with the destination project_id (or with no project_id for your own default skill) and follow the SKILL.md it returns. Read only the reference files it needs with read_skill_file. Run a script whose kind is pure with run_skill_script, and share a file it wrote by passing its output_ref to share_artifact instead of copying the content. A script whose kind is not pure needs the user's machine: run it through the Artifact Share CLI (`npx --yes @artifactshare/cli skill path <skill-id>`), never here. When a script cannot run, follow SKILL.md's fallback for that step and tell the user the step was skipped."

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

const INPUT_NAME = /^(?:(?!\.\.?\/)[\w.-]+\/)*(?!\.\.?$)[\w.-]+$/u
const MAX_INPUT_FILES = 32
const MAX_INPUT_BYTES = 10 * 1024 * 1024
const MAX_ARGS = 64
const MAX_ARG_CHARS = 4096

const RUN_LIMITS = skillRunLimits('free')
const RUN_SECONDS = RUN_LIMITS.runTimeoutMs / 1000
const LITE_MB = SCRIPT_SIZES.lite.memoryMiB
const BASIC_GB = SCRIPT_SIZES.basic.memoryMiB / 1024
const OUTPUT_MB = RUN_LIMITS.outputMaxBytes / (1024 * 1024)
const OUTPUT_FILES = RUN_LIMITS.outputMaxFiles

const SKIP_STEP =
  "Follow SKILL.md's fallback for this step and tell the user the step was skipped."
const RUN_ON_CLI =
  "The user's own agent can run it on their machine with the Artifact Share CLI."

const RUN_MESSAGES = {
  'cli-only': `This script needs the user's machine or the network, so it does not run here. ${SKIP_STEP} ${RUN_ON_CLI}`,
  'unsupported-runtime': `This script is declared pure, but the server runs only scripts whose name ends in ${PURE_SCRIPT_EXTENSIONS}, so it does not run here. ${SKIP_STEP} ${RUN_ON_CLI}`,
  'skill-not-approved': `${SKILL_NOT_APPROVED_MESSAGE} ${SKIP_STEP}`,
  'rate-limited': `Too many script runs in the last minute. Try again after retry_at, or ${lowerFirst(SKIP_STEP)}`,
  repeated: `This script already ran ${RUN_LIMITS.sameInputRuns} times with the same input in the last ${RUN_LIMITS.sameInputWindowMs / 60_000} minutes. Reuse an earlier result instead of running it again.`,
  busy: `Every script slot for this workspace stayed in use for ${RUN_LIMITS.queueWaitMs / 1000} seconds. Try again after retry_at, or ${lowerFirst(SKIP_STEP)}`,
  'quota-exceeded': `This workspace has used this month's script time, so scripts run here again from retry_at. Sharing still works. ${SKIP_STEP} ${RUN_ON_CLI}`,
  'runner-unavailable': `The script runner is not available here, so the script did not run. ${SKIP_STEP} ${RUN_ON_CLI}`,
  timeout: `The script ran past its ${RUN_SECONDS}-second limit and was stopped; stdout and stderr hold what it printed before then. ${SKIP_STEP} ${RUN_ON_CLI}`,
  'out-of-memory': `The script ran out of memory (${LITE_MB} MB, or ${BASIC_GB} GB for a script declared basic). ${SKIP_STEP} ${RUN_ON_CLI}`,
  'output-too-large': `The script wrote more than ${OUTPUT_MB} MB of output or more than ${OUTPUT_FILES} files, so its files were not kept. ${SKIP_STEP} ${RUN_ON_CLI}`,
} as const satisfies Record<
  SkillRunRefusedCode | Exclude<ScriptRunStatus, 'completed'>,
  string
>

const RUN_CODES = Object.keys(RUN_MESSAGES) as [
  keyof typeof RUN_MESSAGES,
  ...(keyof typeof RUN_MESSAGES)[],
]

const RUN_SKILL_SCRIPT_OUTPUT_SCHEMA = {
  ok: z.boolean(),
  code: z.enum(RUN_CODES).optional(),
  message: z.string().optional(),
  retry_at: z.string().optional(),
  skill_id: z.string(),
  version: z.number(),
  script: z.string(),
  exit_code: z.number().optional(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  stdout_truncated: z.boolean().optional(),
  stderr_truncated: z.boolean().optional(),
  outputs: z
    .array(
      z.object({
        name: z.string(),
        size: z.number(),
        output_ref: z.string(),
        text: z.string().optional(),
      }),
    )
    .optional(),
  timing: z
    .object({
      queued_ms: z.number(),
      setup_ms: z.number(),
      run_ms: z.number(),
      total_ms: z.number(),
      cold_start: z.boolean(),
    })
    .optional(),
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

  server.registerTool(
    'run_skill_script',
    {
      title: 'Run skill script',
      description: toolDescription(
        `Run one of a skill's scripts whose kind is pure on the server, in a sandbox with no network access, and return its exit code, stdout, stderr, and the files it wrote. inputs maps file names to their text, written into the working directory before the script starts; args are its command-line arguments. Each output file has an output_ref: to share one, pass output_ref to share_artifact or update_artifact instead of copying its content. ok is true when the script ran to the end; check exit_code. When it could not run or was stopped, ok is false with a code and a message that says what to do instead: follow SKILL.md's fallback for that step and tell the user the step was skipped. The sandbox has Node.js built-ins and Python's standard library with PyYAML, Jinja2, and Markdown; a script that fails to import anything else needs the CLI. Limits per run: ${RUN_SECONDS} seconds, ${LITE_MB} MB of memory (${BASIC_GB} GB for a script declared basic), ${OUTPUT_MB} MB of output in up to ${OUTPUT_FILES} files.`,
      ),
      outputSchema: RUN_SKILL_SCRIPT_OUTPUT_SCHEMA,
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: {
        skill_id: ArtifactIdSchema.describe('The skill id from get_skill.'),
        script: z
          .string()
          .min(1)
          .describe(
            "The script's path from get_skill's files, such as scripts/count.py.",
          ),
        args: z
          .array(z.string().max(MAX_ARG_CHARS))
          .max(MAX_ARGS)
          .optional()
          .describe('Command-line arguments for the script.'),
        inputs: z
          .record(z.string().max(200).regex(INPUT_NAME), z.string())
          .optional()
          .describe(
            'Files to place in the working directory before the script starts, as name to text, such as {"draft.md": "..."}.',
          ),
        version: versionInput,
      },
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()
      const inputs = args.inputs ?? {}
      const names = Object.keys(inputs)
      const inputBytes = Object.values(inputs).reduce(
        (total, text) => total + new TextEncoder().encode(text).byteLength,
        0,
      )
      if (names.length > MAX_INPUT_FILES || inputBytes > MAX_INPUT_BYTES)
        return toolError({
          code: 'invalid-input',
          message: `inputs can hold at most ${MAX_INPUT_FILES} files and 10 MB in all.`,
          recoverable_by: 'agent',
        })
      const outcome = await runSkillScript(
        ctx.db,
        { user: mcpUserAsSessionUser(user), surface: 'mcp', agent: null },
        user.plan,
        {
          skillId: args.skill_id,
          script: args.script,
          version: args.version ?? null,
          args: args.args ?? [],
          inputs,
        },
      )
      switch (outcome.kind) {
        case 'not-found':
        case 'file-not-found':
          return skillReadError(outcome)
        case 'not-a-script':
          return toolError({
            code: 'not-a-script',
            message: 'That file of the skill is not a script.',
            recoverable_by: 'agent',
            hint: 'Pass the path of a file get_skill lists with a script kind.',
          })
        case 'refused':
        case 'ran':
          return jsonResult(runPayload(outcome))
        default:
          return assertNever(outcome)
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
            ? ' (script, pure: run it with run_skill_script)'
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

function runPayload(
  outcome: Extract<RunSkillScriptOutcome, { kind: 'refused' | 'ran' }>,
): Record<string, unknown> {
  const target = {
    skill_id: outcome.target.skillId,
    version: outcome.target.versionNumber,
    script: outcome.target.scriptPath,
  }
  if (outcome.kind === 'refused')
    return {
      ok: false,
      code: outcome.code,
      message: RUN_MESSAGES[outcome.code],
      ...(outcome.retryAt === null
        ? {}
        : { retry_at: new Date(outcome.retryAt).toISOString() }),
      ...target,
    }
  const { result } = outcome
  return {
    ok: result.status === 'completed',
    ...(result.status === 'completed'
      ? {}
      : { code: result.status, message: RUN_MESSAGES[result.status] }),
    ...target,
    exit_code: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    stdout_truncated: result.stdoutTruncated,
    stderr_truncated: result.stderrTruncated,
    outputs: result.outputs.map((output) => ({
      name: output.name,
      size: output.size,
      output_ref: output.ref,
      ...(output.text === null ? {} : { text: output.text }),
    })),
    timing: {
      queued_ms: result.timing.queuedMs,
      setup_ms: result.timing.setupMs,
      run_ms: result.timing.runMs,
      total_ms: result.timing.totalMs,
      cold_start: result.timing.coldStart,
    },
  }
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1)
}
