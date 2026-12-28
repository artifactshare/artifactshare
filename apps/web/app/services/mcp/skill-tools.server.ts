import {
  ArtifactIdSchema,
  SkillChoiceSourceSchema,
  SkillDefaultChainSchema,
  SkillListEntrySchema,
  SkillMadeArtifactSchema,
  SkillOfficialEntrySchema,
  SkillGetResponseSchema,
  type SkillChoiceSource,
  type SkillGetResponse,
} from '@artifactshare/contract'
import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { assertNever } from '~/lib/assert-never'
import {
  chooseSkill,
  getSkill,
  readChosenSkill,
  readSkillFile,
  type ChooseSkillResult,
  type SkillReader,
  type SkillRequest,
} from '~/services/skill/skill-read.server'
import type { SkillDefaultChain } from '~/services/skill/skill-default-chain.server'
import { SkillOrOfficialIdSchema } from '~/services/skill/skill-official.server'
import {
  skillCatalog,
  skillCatalogDetail,
} from '~/services/skill/skill-catalog.server'
import {
  skillListBody,
  skillShowBody,
} from '~/services/skill/skill-catalog-responses.server'
import {
  SKILL_NOT_APPROVED_MESSAGE,
  skillGetBody,
  skillWriteForbiddenMessage,
} from '~/services/skill/skill-responses.server'
import {
  SCRIPT_EXTENSIONS,
  SCRIPT_SIZES,
  skillRunLimits,
  type ScriptRunStatus,
  type ScriptRunVerdict,
} from '~/services/skill/skill-run-policy.server'
import {
  sourceProblemText,
  updateSkillToNewerCommit,
} from '~/services/skill/skill-source.server'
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
import { registerSkillDefaultTool } from './skill-default-tools.server'
import { attachSkillsExtension } from './skills-extension.server'
import {
  READ_ONLY_ANNOTATIONS,
  WRITE_ANNOTATIONS,
  jsonResult,
  mcpOutputField,
  perUserLimit,
  toolDescription,
  toolError,
  unresolvedUserError,
  type ToolTextResult,
} from './tool-support.server'

export const SKILL_INSTRUCTIONS =
  "A skill is the instructions an AI follows when it makes a document: a SKILL.md with the workspace's rules for look, structure, and wording, plus reference files, templates, and scripts. Skills live on Artifact Share, so every AI reads the same one. Before writing a document, call get_skill with the destination project_id (or with no project_id for your own default skill; when updating a file, with its artifact_id) and follow the SKILL.md it returns. When the user names a skill, pass that name; when the user says to write without a skill, pass none true. Read only the reference files it needs with read_skill_file. When you share, update, or append what you wrote with it, pass its skill_id. Run the skill's scripts with run_skill_script, and share a file a script wrote by passing its output_ref to share_artifact instead of copying the content. When a script cannot run here, the result names what it needed and gives local_command to run it on the user's machine; if you cannot run commands there, follow SKILL.md's fallback for that step and tell the user the step was skipped. When the user asks which skills there are or which skill their AI uses, call list_skills. When the user asks to change a default skill, call set_default_skill."

const SKILL_PAGE_URL = z
  .string()
  .describe(
    'The skill page in the skills menu, <app>/skills/<id>. Give this to a person; a skill never opens as a file.',
  )

const SKILL_OUTPUT = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  url: SKILL_PAGE_URL,
  version: z.object({
    id: z.string(),
    number: z.number(),
    folder_sha256: z.string(),
    source_url: z.string().nullable(),
  }),
  skill_md: z.string(),
  scripts_approved: z.boolean(),
  files: z.array(
    z.object({
      path: z.string(),
      sha256: z.string(),
      size: z.number(),
      script: z.literal(true).optional(),
    }),
  ),
})

const SKILL_CANDIDATE_OUTPUT = z.object({
  id: z.string(),
  name: z.string(),
  title: z.string(),
  description: z.string(),
})

const SKILL_REF_OUTPUT = z.object({
  id: z.string(),
  name: z.string(),
  title: z.string(),
})

const SKILL_RESOLUTION_OUTPUT = z.object({
  project: SKILL_REF_OUTPUT.nullable(),
  user: SKILL_REF_OUTPUT.nullable(),
  workspace: SKILL_REF_OUTPUT.nullable(),
  used: z.enum(['artifact', 'project', 'user', 'workspace']).nullable(),
})

const GET_SKILL_OUTPUT_SCHEMA = {
  source: SkillChoiceSourceSchema.nullable(),
  skill: mcpOutputField(
    SKILL_OUTPUT.nullable(),
    SkillGetResponseSchema.nullable(),
  ),
  candidates: z.array(SKILL_CANDIDATE_OUTPUT).optional(),
  more_candidates: z.boolean().optional(),
  name_match: z.enum(['none', 'many']).optional(),
  resolution: SKILL_RESOLUTION_OUTPUT.optional(),
}

const SKILL_PROJECT_OUTPUT = z.object({ id: z.string(), name: z.string() })
const SKILL_CHAIN_OUTPUT = z.object({
  project: SKILL_REF_OUTPUT.nullable(),
  user: SKILL_REF_OUTPUT.nullable(),
  workspace: SKILL_REF_OUTPUT.nullable(),
  effective: z.enum(['project', 'user', 'workspace']).nullable(),
})
const SKILL_ENTRY_OUTPUT = mcpOutputField(
  SKILL_REF_OUTPUT.extend({
    description: z.string(),
    url: SKILL_PAGE_URL,
    version: z.number(),
    updated_at: z.string(),
    audience: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('workspace') }),
      z.object({
        kind: z.literal('project'),
        project: SKILL_PROJECT_OUTPUT.nullable(),
      }),
      z.object({ kind: z.literal('people') }),
      z.object({ kind: z.literal('only_owner'), mine: z.boolean() }),
    ]),
    defaults: z.array(
      z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('workspace') }),
        z.object({ kind: z.literal('user') }),
        z.object({ kind: z.literal('project'), project: SKILL_PROJECT_OUTPUT }),
      ]),
    ),
    made_count: z.number(),
    has_scripts: z.boolean(),
    mine: z.boolean(),
  }),
  SkillListEntrySchema,
)

const LIST_SKILLS_OUTPUT_SCHEMA = {
  skills: z.array(SKILL_ENTRY_OUTPUT).optional(),
  officials: mcpOutputField(
    z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        description: z.string(),
        skill_id: z.string().nullable(),
      }),
    ),
    z.array(SkillOfficialEntrySchema),
  ).optional(),
  default_chain: mcpOutputField(SKILL_CHAIN_OUTPUT, SkillDefaultChainSchema),
  skill: SKILL_ENTRY_OUTPUT.optional(),
  asks: z.array(z.object({ prompt: z.string(), when: z.string() })).optional(),
  made: mcpOutputField(
    z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        url: z.string(),
        made_at: z.string(),
        made_by: z.string().nullable(),
        skill_version: z.number(),
      }),
    ),
    z.array(SkillMadeArtifactSchema),
  ).optional(),
}

const UPDATE_SKILL_OUTPUT_SCHEMA = {
  version_number: z.number(),
  commit: z.string(),
}

const READ_SKILL_FILE_OUTPUT_SCHEMA = {
  path: z.string(),
  sha256: z.string(),
  size: z.number(),
  encoding: z.enum(['utf-8', 'base64']),
  content: z.string(),
  script: z.literal(true).optional(),
}

const INPUT_NAME = /^(?:(?!\.\.?\/)[\w.-]+\/)*(?!\.\.?$)[\w.-]+$/u
const MAX_INPUT_FILES = 32
const MAX_INPUT_BYTES = 10 * 1024 * 1024
const MAX_ARGS = 64
const MAX_ARG_CHARS = 4096

const RUN_LIMITS = skillRunLimits('free')
const RUN_SECONDS = RUN_LIMITS.runTimeoutMs / 1000
const BASIC_GB = SCRIPT_SIZES.basic.memoryMiB / 1024
const OUTPUT_MB = RUN_LIMITS.outputMaxBytes / (1024 * 1024)
const OUTPUT_FILES = RUN_LIMITS.outputMaxFiles
const SANDBOX =
  "Node.js built-ins and Python's standard library with PyYAML, Jinja2, and Markdown"

const SKIP_STEP =
  "follow SKILL.md's fallback for this step and tell the user the step was skipped."
const RUN_LOCALLY = `Run it on the user's machine with local_command instead, from the folder it prints and with the same args; if you cannot run commands there, ${SKIP_STEP}`

type RunCode = SkillRunRefusedCode | Exclude<ScriptRunStatus, 'completed'>
type RunFailure = Extract<ScriptRunVerdict, { status: RunCode }>

const RUN_MESSAGES: {
  [Code in RunCode]: (
    failure: Extract<RunFailure, { status: Code }> | { status: Code },
  ) => { message: string; local: boolean }
} = {
  'needs-network': (failure) => ({
    message: `The script tried to reach ${'hosts' in failure ? failure.hosts.join(', ') : 'the network'}, and scripts here have no network, so its result is not usable. ${RUN_LOCALLY}`,
    local: true,
  }),
  'needs-package': (failure) => ({
    message: `The script needs ${'name' in failure ? failure.name : 'a package'}, which is not installed here; there are only ${SANDBOX}. ${RUN_LOCALLY}`,
    local: true,
  }),
  'needs-command': (failure) => ({
    message: `The script runs ${'name' in failure ? failure.name : 'a command'}, which is not installed here. ${RUN_LOCALLY}`,
    local: true,
  }),
  'missing-file': (failure) => ({
    message: `The script looked for ${'path' in failure ? failure.path : 'a file'}, which it was not given. If you have that file's text, pass it in inputs under that path and run the script again. If the file is on the user's machine, ${lowerFirst(RUN_LOCALLY)}`,
    local: true,
  }),
  timeout: () => ({
    message: `The script ran past its ${RUN_SECONDS}-second limit here and was stopped; stdout and stderr hold what it printed before then. ${RUN_LOCALLY}`,
    local: true,
  }),
  'out-of-memory': () => ({
    message: `The script ran out of memory, even with ${BASIC_GB} GB. ${RUN_LOCALLY}`,
    local: true,
  }),
  'output-too-large': () => ({
    message: `The script wrote more than ${OUTPUT_MB} MB of output or more than ${OUTPUT_FILES} files, so its files were not kept. ${RUN_LOCALLY}`,
    local: true,
  }),
  'unsupported-runtime': () => ({
    message: `The server runs only scripts whose name ends in ${SCRIPT_EXTENSIONS}. ${RUN_LOCALLY}`,
    local: true,
  }),
  'skill-not-approved': () => ({
    message: `${SKILL_NOT_APPROVED_MESSAGE} ${upperFirst(SKIP_STEP)}`,
    local: false,
  }),
  'rate-limited': () => ({
    message: `Too many script runs in the last minute. Try again after retry_at, or ${SKIP_STEP}`,
    local: false,
  }),
  repeated: () => ({
    message: `This script already ran ${RUN_LIMITS.sameInputRuns} times with the same input in the last ${RUN_LIMITS.sameInputWindowMs / 60_000} minutes. Reuse an earlier result instead of running it again.`,
    local: false,
  }),
  busy: () => ({
    message: `Every script slot for this workspace stayed in use for ${RUN_LIMITS.queueWaitMs / 1000} seconds. Try again after retry_at, or ${SKIP_STEP}`,
    local: false,
  }),
  'quota-exceeded': () => ({
    message: `This workspace has used this month's script time, so scripts run here again from retry_at. Sharing still works. ${RUN_LOCALLY}`,
    local: true,
  }),
  'runner-unavailable': () => ({
    message: `The script runner is not available right now, so the script did not run. Try again shortly. ${RUN_LOCALLY}`,
    local: true,
  }),
}

const RUN_CODES = Object.keys(RUN_MESSAGES) as [RunCode, ...RunCode[]]

const RUN_SKILL_SCRIPT_OUTPUT_SCHEMA = {
  ok: z.boolean(),
  code: z.enum(RUN_CODES).optional(),
  message: z.string().optional(),
  retry_at: z.string().optional(),
  local_command: z.string().optional(),
  network_hosts: z.array(z.string()).optional(),
  missing_package: z.string().optional(),
  missing_command: z.string().optional(),
  missing_file: z.string().optional(),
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
  attachSkillsExtension(server, ctx, reader)

  server.registerTool(
    'get_skill',
    {
      title: 'Get skill',
      description: toolDescription(
        `Read the skill to follow before writing a document. Pass project_id for the destination project: it returns the project's default skill, else your own, else the workspace's. Omit project_id for your own default skill, else the workspace's. When updating a file, pass its artifact_id instead: it returns the skill the file's latest version followed, else the defaults of the file's project. When the user names a skill, pass name; the official skills (fluent, carbon, dads, or their titles) are always available by name or as skill_id, and the first read adds one to the workspace. Pass skill_id (and optionally version) for a skill you know by id. When the user says to write without a skill, pass none true and write without one. The result has SKILL.md and the list of the skill's files; skill is null when there is none to follow, and then candidates lists skills of the workspace you can open, by name, title, and description: when one fits the document, read it by skill_id. name_match none or many means the name matched no skill or several: ask the user which of candidates to use. ${SKILL_INSTRUCTIONS}`,
      ),
      outputSchema: z.object(GET_SKILL_OUTPUT_SCHEMA),
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: z.object({
        project_id: z
          .string()
          .min(1)
          .optional()
          .describe('The destination project id from list_projects.'),
        artifact_id: ArtifactIdSchema.optional().describe(
          'The file you are updating: read the skill its latest version followed.',
        ),
        skill_id: SkillOrOfficialIdSchema.optional().describe(
          "A specific skill to read instead of the default: an id from list_skills' skills or officials.",
        ),
        name: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "A specific skill to read by the name or title the user gave. Case and full-width or half-width letters don't matter.",
          ),
        version: versionInput,
        none: z
          .literal(true)
          .optional()
          .describe(
            'The user said to write without any skill: record that and read none.',
          ),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const skillReader = await reader()
      if (!skillReader) return unresolvedUserError()
      const given = [
        args.project_id,
        args.artifact_id,
        args.skill_id,
        args.name,
        args.none,
      ].filter((value) => value !== undefined)
      if (given.length > 1)
        return toolError({
          code: 'invalid-input',
          message:
            'Pass one of project_id, artifact_id, skill_id, name, or none.',
          recoverable_by: 'agent',
        })
      if (args.version !== undefined && args.skill_id === undefined)
        return toolError({
          code: 'invalid-input',
          message: 'version needs skill_id.',
          recoverable_by: 'agent',
          hint: 'Pass skill_id with version, or drop version for the default skill.',
        })
      if (args.skill_id !== undefined) {
        const result = await getSkill(
          ctx.db,
          skillReader,
          args.skill_id,
          args.version ?? null,
          'chosen',
        )
        if (result.kind !== 'ok') return skillReadError(result)
        return skillResult('requested', skillGetBody(result.skill, ctx.baseUrl))
      }
      const chosen = await chooseSkill(ctx.db, skillReader, skillRequest(args))
      return await chosenSkillResult(ctx, skillReader, chosen)
    },
  )

  server.registerTool(
    'list_skills',
    {
      title: 'List skills',
      description: toolDescription(
        "List the skills of the workspace you can open: what each makes, who can use it (audience), where it is a default (defaults), and how many files you can open were made with it (made_count). officials lists the official skills, which every workspace has: read one with get_skill by its id even when its skill_id is null. default_chain says which skill your AI reads when the destination project has no default: your own default, else the workspace's. Pass skill_id for one skill: it adds asks, the instructions to give your AI to use it, and made, the latest files made with it. Listing does not read a skill: call get_skill before writing.",
      ),
      outputSchema: z.object(LIST_SKILLS_OUTPUT_SCHEMA),
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: z.object({
        skill_id: ArtifactIdSchema.optional().describe(
          'Describe this one skill instead of listing them all.',
        ),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()
      const viewer = { user: mcpUserAsSessionUser(user), agent: null }
      if (args.skill_id === undefined)
        return jsonResult(
          skillListBody(await skillCatalog(ctx.db, viewer), ctx.baseUrl),
        )
      const detail = await skillCatalogDetail(ctx.db, viewer, args.skill_id)
      if (!detail) return skillReadError({ kind: 'not-found' })
      return jsonResult(skillShowBody(detail, ctx.baseUrl))
    },
  )

  server.registerTool(
    'update_skill',
    {
      title: 'Update skill',
      description: toolDescription(
        "Update a skill pinned to its GitHub source to the source's newer commit, which get_skill names. Call it only after the user agrees. The skill stays pinned: later commits wait for the user again.",
      ),
      outputSchema: z.object(UPDATE_SKILL_OUTPUT_SCHEMA),
      annotations: WRITE_ANNOTATIONS,
      inputSchema: z.object({
        skill_id: ArtifactIdSchema.describe('The skill id from get_skill.'),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()
      const result = await updateSkillToNewerCommit(
        ctx.db,
        mcpUserAsSessionUser(user),
        args.skill_id,
      )
      if (result.kind === 'ok')
        return {
          content: [
            {
              type: 'text',
              text: `The skill is now version ${result.versionNumber}, from commit ${result.commit.slice(0, 7)}. Call get_skill again to read it.`,
            },
          ],
          structuredContent: {
            version_number: result.versionNumber,
            commit: result.commit,
          },
        }
      if (result.kind === 'no-source')
        return toolError({
          code: 'skill-has-no-source',
          message: 'This skill was not published from a GitHub source.',
          recoverable_by: 'agent',
        })
      if (result.kind === 'up-to-date')
        return toolError({
          code: 'skill-up-to-date',
          message: 'The skill already has the newest commit of its source.',
          recoverable_by: 'agent',
          hint: 'Call get_skill and follow it as it is.',
        })
      if (result.kind === 'not-found' || result.kind === 'not-a-skill')
        return skillReadError({ kind: 'not-found' })
      if (result.kind === 'skill-write-forbidden')
        return toolError({
          code: 'skill_write_forbidden',
          message: skillWriteForbiddenMessage(result),
          recoverable_by: 'human',
          hint: 'Tell the user who owns the skill, and follow the current version.',
        })
      return toolError({
        code: 'skill-update-failed',
        message: sourceProblemText(result),
        recoverable_by: 'human',
        hint: 'Tell the user the skill could not be updated and follow the current version.',
      })
    },
  )

  registerSkillDefaultTool(server, ctx, getUser)

  server.registerTool(
    'read_skill_file',
    {
      title: 'Read skill file',
      description: toolDescription(
        "Read one file of a skill, by a path from get_skill's files. Read only the references SKILL.md asks for. A script of a skill from another workspace is refused with skill-not-approved: continue without it.",
      ),
      outputSchema: z.object(READ_SKILL_FILE_OUTPUT_SCHEMA),
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: z.object({
        skill_id: ArtifactIdSchema.describe('The skill id from get_skill.'),
        path: z
          .string()
          .min(1)
          .describe('The file path, such as references/style.md.'),
        version: versionInput,
      }),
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
        `Run one of a skill's scripts on the server, in a sandbox with no network access, and return its exit code, stdout, stderr, and the files it wrote. Any script of the skill can run here first. inputs maps file names to their text, written into the working directory before the script starts; args are its command-line arguments. Each output file has an output_ref: to share one, pass output_ref to share_artifact or update_artifact instead of copying its content. ok is true when the script ran to the end; check exit_code. When it could not run here, ok is false with a code and a message that says what to do: when the script needed the network, a package, a command, or a file the sandbox does not have, the result names it (network_hosts, missing_package, missing_command, missing_file) and gives local_command to run the script on the user's machine. The sandbox has ${SANDBOX}. Limits per run: ${RUN_SECONDS} seconds, ${BASIC_GB} GB of memory, ${OUTPUT_MB} MB of output in up to ${OUTPUT_FILES} files.`,
      ),
      outputSchema: z.object(RUN_SKILL_SCRIPT_OUTPUT_SCHEMA),
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: z.object({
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
      }),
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
            hint: 'Pass the path of a file get_skill lists as a script.',
          })
        case 'refused':
        case 'ran':
        case 'remembered':
          return jsonResult(runPayload(outcome))
        default:
          return assertNever(outcome)
      }
    },
  )
}

function skillRequest(args: {
  project_id?: string
  artifact_id?: string
  name?: string
  none?: true
}): SkillRequest {
  if (args.none) return { kind: 'none' }
  if (args.name !== undefined) return { kind: 'name', name: args.name }
  if (args.artifact_id !== undefined)
    return { kind: 'artifact', artifactId: args.artifact_id }
  return { kind: 'default', projectId: args.project_id ?? null }
}

async function chosenSkillResult(
  ctx: McpRequestContext,
  skillReader: SkillReader,
  chosen: ChooseSkillResult,
): Promise<ToolTextResult> {
  switch (chosen.kind) {
    case 'ok': {
      const read = await readChosenSkill(ctx.db, skillReader, chosen)
      if (read.kind !== 'ok') return skillReadError(read)
      return skillResult(
        chosen.source,
        skillGetBody(read.skill, ctx.baseUrl),
        chosen.chain,
      )
    }
    case 'declined':
      return {
        content: [
          {
            type: 'text',
            text: 'Recorded that the user asked for no skill. Write without one.',
          },
        ],
        structuredContent: { source: null, skill: null },
      }
    case 'no-skill':
      return noSkillResult(chosen)
    case 'project-not-found':
      return toolError({
        code: 'not-found',
        message: 'No project with that id is visible to you.',
        recoverable_by: 'agent',
        hint: 'Call list_projects for the project ids you can use.',
      })
    case 'artifact-not-found':
      return toolError({
        code: 'not-found',
        message: 'No file with that artifact_id is visible to you.',
        recoverable_by: 'agent',
        hint: 'Pass the id of the file you are updating, or project_id instead.',
      })
    default:
      return assertNever(chosen)
  }
}

function skillResult(
  source: SkillChoiceSource,
  skill: SkillGetResponse,
  chain: SkillDefaultChain | null = null,
): ToolTextResult {
  const used = source === 'requested' ? null : source
  return {
    content: [
      {
        type: 'text',
        text: [
          skillText(source, skill),
          ...(chain ? ['', resolutionText(chain, used)] : []),
        ].join('\n'),
      },
    ],
    structuredContent: {
      source,
      skill,
      ...(chain ? { resolution: resolutionOf(chain, used) } : {}),
    },
  }
}

type ResolutionUse = Exclude<SkillChoiceSource, 'requested'> | null

function resolutionOf(chain: SkillDefaultChain, used: ResolutionUse) {
  return {
    project: chain.project,
    user: chain.user,
    workspace: chain.workspace,
    used,
  }
}

const RESOLUTION_LEVELS = [
  ['project', "the project's default"],
  ['user', 'your own default'],
  ['workspace', "the workspace's default"],
] as const

function resolutionText(chain: SkillDefaultChain, used: ResolutionUse): string {
  const levels = RESOLUTION_LEVELS.map(([level, label]) => {
    const skill = chain[level]
    const state = !skill ? 'not set' : level === used ? 'used' : 'not used'
    return `${label} ${skill ? `"${skill.title}" ` : ''}(${state})`
  })
  return `Defaults checked in order: ${levels.join(', ')}.${used === 'artifact' ? " The file's latest version came first." : ''} To use another skill once, pass its name. Change a default only when the user asks, with set_default_skill.`
}

function noSkillResult(
  found: Extract<ChooseSkillResult, { kind: 'no-skill' }>,
): ToolTextResult {
  const listed = found.candidates.map(
    (candidate) =>
      `- ${candidate.title} (name ${candidate.name}, skill_id ${candidate.id}): ${candidate.description}`,
  )
  const more = found.more
    ? ['', 'More skills exist; pass name to read one that is not listed.']
    : []
  const text =
    found.nameMatch === 'many'
      ? [
          'Several skills have that name or title. Ask the user which one to use, then read it with get_skill skill_id.',
          '',
          ...listed,
          ...more,
        ].join('\n')
      : found.nameMatch === 'none'
        ? [
            'No skill you can open has that name or title. Ask the user which skill they meant; these are skills of the workspace.',
            '',
            ...listed,
            ...more,
          ].join('\n')
        : listed.length === 0
          ? 'No skill to follow here: no default skill is set for the project, for you, or for the workspace, and the workspace has no skills you can open. Write without one.'
          : [
              'No default skill is set for the project, for you, or for the workspace. These skills of the workspace may fit. If one matches the document, read it with get_skill skill_id; if none does, write without one.',
              '',
              ...listed,
              ...more,
            ].join('\n')
  return {
    content: [{ type: 'text', text }],
    structuredContent: {
      source: null,
      skill: null,
      candidates: found.candidates,
      more_candidates: found.more,
      ...(found.nameMatch ? { name_match: found.nameMatch } : {}),
      ...(found.chain ? { resolution: resolutionOf(found.chain, null) } : {}),
    },
  }
}

const SKILL_ORIGIN: Record<SkillChoiceSource, string> = {
  requested: 'This is the skill you asked for.',
  artifact: "This is the skill the file's latest version followed.",
  project: "This is the destination project's default skill.",
  user: 'This is your own default skill.',
  workspace: "This is the workspace's default skill.",
}

function skillText(source: SkillChoiceSource, skill: SkillGetResponse): string {
  const origin = SKILL_ORIGIN[source]
  const files = skill.files
    .filter((file) => file.path !== '/SKILL.md')
    .map((file) => {
      const script = !file.executable
        ? ''
        : skill.scripts_approved
          ? ' (script: run it with run_skill_script)'
          : ' (script, not approved here)'
      return `- ${file.path.slice(1)}${script}`
    })
  return [
    `Skill ${skill.name}, version ${skill.version.number} (skill_id ${skill.id}: pass it when you share what you write with this skill). ${origin}${skill.version.source_url ? ` This version was published from ${skill.version.source_url}.` : ''}${followingText(skill.following)}`,
    '',
    skill.skill_md,
    ...(files.length > 0
      ? ['', 'Files you can read with read_skill_file:', ...files]
      : []),
    ...(skill.scripts_approved || !skill.files.some((file) => file.executable)
      ? []
      : [
          '',
          'This skill comes from another workspace, so its scripts are not approved here: continue without them.',
        ]),
  ].join('\n')
}

function followingText(following: SkillGetResponse['following']): string {
  if (following?.newer_commit)
    return ` This skill is pinned to the version published from its source, and the source has a newer commit, ${following.newer_commit.slice(0, 7)}. Before you write, ask the user whether to update the skill to that commit; if they agree, call update_skill with this skill_id, then call get_skill again.`
  if (!following?.rolled_back_commit) return ''
  return ` Scripts failed far more often in the version from commit ${following.rolled_back_commit.slice(0, 7)} of its source, so the skill went back to the version before it.`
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
  outcome: Extract<
    RunSkillScriptOutcome,
    { kind: 'refused' | 'ran' | 'remembered' }
  >,
): Record<string, unknown> {
  const target = {
    skill_id: outcome.target.skillId,
    version: outcome.target.versionNumber,
    script: outcome.target.scriptPath,
  }
  if (outcome.kind === 'refused')
    return {
      ok: false,
      ...failurePayload({ status: outcome.code }, target.skill_id),
      ...(outcome.retryAt === null
        ? {}
        : { retry_at: new Date(outcome.retryAt).toISOString() }),
      ...target,
    }
  if (outcome.kind === 'remembered') {
    const failure = failurePayload(outcome.verdict, target.skill_id)
    return {
      ok: false,
      ...failure,
      message: `An earlier run of this version of the script with the same args ended this way, so it did not run again. ${String(failure.message)}`,
      ...target,
    }
  }
  const { result } = outcome
  const { verdict } = result
  return {
    ok: verdict.status === 'completed',
    ...(verdict.status === 'completed'
      ? {}
      : failurePayload(verdict, target.skill_id)),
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

function failurePayload(
  failure: RunFailure | { status: RunCode },
  skillId: string,
): Record<string, unknown> {
  const { message, local } = (
    RUN_MESSAGES[failure.status] as (
      value: typeof failure,
    ) => ReturnType<(typeof RUN_MESSAGES)[RunCode]>
  )(failure)
  return {
    code: failure.status,
    message,
    ...(local
      ? { local_command: `npx --yes @artifactshare/cli skill path ${skillId}` }
      : {}),
    ...('hosts' in failure ? { network_hosts: failure.hosts } : {}),
    ...(failure.status === 'needs-package' && 'name' in failure
      ? { missing_package: failure.name }
      : {}),
    ...(failure.status === 'needs-command' && 'name' in failure
      ? { missing_command: failure.name }
      : {}),
    ...('path' in failure ? { missing_file: failure.path } : {}),
  }
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1)
}

function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}
