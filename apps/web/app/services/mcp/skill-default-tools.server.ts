import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { assertNever } from '~/lib/assert-never'
import type { SessionUser } from '~/lib/user'
import { setDefaultSkill } from '~/services/skill/skill-defaults.server'
import {
  resolveSkillId,
  SkillOrOfficialIdSchema,
  type OfficialSkillRefusal,
} from '~/services/skill/skill-official.server'
import { OFFICIAL_SKILL_REFUSALS } from '~/services/skill/skill-responses.server'
import {
  membersWithoutOwnDefault,
  updateWorkspaceSkillSettings,
} from '~/services/skill/workspace-skill-settings.server'
import {
  mcpUserAsSessionUser,
  type McpRequestContext,
  type McpUser,
} from './identity.server'
import {
  WRITE_ANNOTATIONS,
  perUserLimit,
  toolDescription,
  toolError,
  unresolvedUserError,
  type ToolTextResult,
} from './tool-support.server'

const SKILL_NAME_OUTPUT = z.object({ id: z.string(), name: z.string() })

const SET_DEFAULT_SKILL_OUTPUT_SCHEMA = {
  target: z.enum(['project', 'mine', 'workspace']),
  project: z.object({ id: z.string(), name: z.string() }).nullable(),
  skill: SKILL_NAME_OUTPUT.nullable(),
  members_using: z.number().optional(),
}

type Saved = {
  target: 'project' | 'mine' | 'workspace'
  project: { id: string; name: string } | null
  skill: { id: string; name: string } | null
  members_using?: number
}

export function registerSkillDefaultTool(
  server: McpServer,
  ctx: McpRequestContext,
  getUser: () => Promise<McpUser | null>,
): void {
  server.registerTool(
    'set_default_skill',
    {
      title: 'Set default skill',
      description: toolDescription(
        "Change a default skill. Call it only when the user asks to change a default; to use another skill once, pass its name to get_skill instead. target project sets the default of project_id (its managers and workspace admins only), mine sets your own default, used where the destination project has none, and workspace sets the workspace's default, used by members without their own (workspace admins only). skill_id null clears the default.",
      ),
      outputSchema: z.object(SET_DEFAULT_SKILL_OUTPUT_SCHEMA),
      annotations: WRITE_ANNOTATIONS,
      inputSchema: z.object({
        target: z
          .enum(['project', 'mine', 'workspace'])
          .describe('Whose default to change.'),
        project_id: z
          .string()
          .min(1)
          .optional()
          .describe('The project id from list_projects, for target project.'),
        skill_id: SkillOrOfficialIdSchema.nullable().describe(
          "The skill id from list_skills, an official skill's id from its officials (it is added to the workspace the first time), or null to clear the default.",
        ),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const mcpUser = await getUser()
      if (!mcpUser) return unresolvedUserError()
      const user = mcpUserAsSessionUser(mcpUser)
      if ((args.target === 'project') !== (args.project_id !== undefined))
        return toolError({
          code: 'invalid-input',
          message: 'Pass project_id with target project, and only then.',
          recoverable_by: 'agent',
        })
      const resolved =
        args.skill_id === null
          ? null
          : await resolveSkillId(ctx.db, user, args.skill_id)
      if (resolved && resolved.kind !== 'ok')
        return officialSkillRefusal(resolved)
      const skillId = resolved?.id ?? null
      if (args.target === 'workspace')
        return await setWorkspaceDefault(ctx, user, skillId)
      const projectId = args.project_id ?? null
      const result = await setDefaultSkill(ctx.db, user, {
        projectId,
        skillId,
      })
      switch (result.kind) {
        case 'ok': {
          const project =
            projectId === null
              ? null
              : ((await ctx.db
                  .selectFrom('artifact_containers')
                  .select(['id', 'name'])
                  .where('id', '=', projectId)
                  .executeTakeFirst()) ?? null)
          return savedResult({
            target: project ? 'project' : 'mine',
            project,
            skill: result.skill,
          })
        }
        case 'project-not-found':
          return toolError({
            code: 'not-found',
            message: 'No project with that id is visible to you.',
            recoverable_by: 'agent',
            hint: 'Call list_projects for the project ids you can use.',
          })
        case 'project-archived':
          return toolError({
            code: 'project-archived',
            message:
              'The project is archived; it must be unarchived before its default skill changes.',
            recoverable_by: 'human',
          })
        case 'forbidden':
          return toolError({
            code: 'forbidden',
            message:
              "Only the project's managers or a workspace admin can change its default skill.",
            recoverable_by: 'human',
            hint: 'Tell the user who can change it. To use another skill for this document only, pass its name to get_skill.',
          })
        case 'skill-not-found':
          return skillNotFound()
        case 'skill-not-in-workspace':
          return toolError({
            code: 'skill-not-in-workspace',
            message: 'A default skill must be a skill of this workspace.',
            recoverable_by: 'agent',
            hint: 'Pass a skill_id from list_skills.',
          })
        case 'skill-not-shared-with-project':
          return toolError({
            code: 'skill-not-shared-with-project',
            message:
              "The project's members cannot open this skill, so it cannot be the project's default.",
            recoverable_by: 'human',
            hint: 'Tell the user to share the skill with the project or the workspace first.',
          })
        default:
          return assertNever(result)
      }
    },
  )
}

async function setWorkspaceDefault(
  ctx: McpRequestContext,
  user: SessionUser,
  skillId: string | null,
): Promise<ToolTextResult> {
  const result = await updateWorkspaceSkillSettings(ctx.db, user, {
    defaultSkillId: skillId,
  })
  switch (result.kind) {
    case 'ok': {
      const chosen = result.settings.defaultSkill
      return savedResult({
        target: 'workspace',
        project: null,
        skill: chosen && { id: chosen.id, name: chosen.name },
        members_using: await membersWithoutOwnDefault(ctx.db, user.workspaceId),
      })
    }
    case 'forbidden':
      return toolError({
        code: 'forbidden',
        message:
          "Only a workspace admin can change the workspace's default skill.",
        recoverable_by: 'human',
        hint: 'Tell the user that a workspace admin can change it.',
      })
    case 'skill-not-found':
      return skillNotFound()
    case 'skill-not-shared-with-workspace':
      return toolError({
        code: 'skill-not-shared-with-workspace',
        message:
          "Everyone in the workspace must be able to open the workspace's default skill.",
        recoverable_by: 'human',
        hint: 'Tell the user to share the skill with the workspace first.',
      })
    default:
      return assertNever(result)
  }
}

function officialSkillRefusal(refusal: OfficialSkillRefusal): ToolTextResult {
  const { code, message } = OFFICIAL_SKILL_REFUSALS[refusal.kind]
  return toolError({
    code,
    message,
    recoverable_by: 'human',
    hint:
      refusal.kind === 'self-upload-disabled'
        ? 'Tell the user that a workspace admin must allow adding skills first.'
        : 'Tell the user the official skill could not be added right now.',
  })
}

function skillNotFound(): ToolTextResult {
  return toolError({
    code: 'not-found',
    message: 'No skill with that id is visible to you.',
    recoverable_by: 'agent',
    hint: 'Pass a skill_id from list_skills.',
  })
}

function savedResult(saved: Saved): ToolTextResult {
  return {
    content: [{ type: 'text', text: savedText(saved) }],
    structuredContent: saved,
  }
}

function savedText(saved: Saved): string {
  const skill = saved.skill ? `"${saved.skill.name}"` : null
  switch (saved.target) {
    case 'project':
      return skill
        ? `Saved. Files posted to "${saved.project?.name}" now follow ${skill}, for everyone who posts there.`
        : `Cleared the default skill of "${saved.project?.name}". Files posted there now follow the poster's own default, else the workspace's.`
    case 'mine':
      return skill
        ? `Saved. Your own default skill is now ${skill}. It applies when you post outside a project and to projects without their own default.`
        : "Cleared your own default skill. Where a project has no default, the workspace's default applies."
    case 'workspace': {
      const count = saved.members_using ?? 0
      const members = `${count} ${count === 1 ? 'member has' : 'members have'} no default of their own`
      return skill
        ? `Saved. The workspace's default skill is now ${skill}. ${members} and now use it, in projects without a project default.`
        : `Cleared the workspace's default skill. ${members} and now use no skill, in projects without a project default.`
    }
    default:
      return assertNever(saved.target)
  }
}
