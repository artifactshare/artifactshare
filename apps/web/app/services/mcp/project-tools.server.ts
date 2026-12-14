import {
  ProjectCreateResponseSchema,
  ProjectEditResponseSchema,
  ProjectBaseVisibilitySchema,
  ProjectListEntrySchema,
  ProjectCreateRequestSchema,
  ProjectIdParamsSchema,
  ProjectEditRequestSchema,
} from '@artifactshare/contract'
import {
  mcpOutputField,
  toolDescription,
  READ_ONLY_ANNOTATIONS,
  perUserLimit,
  unresolvedUserError,
  jsonResult,
  projectScopeLabel,
  WRITE_ANNOTATIONS,
  permissionError,
  PUBLIC_IDEMPOTENT_DESTRUCTIVE_ANNOTATIONS,
  type ToolTextResult,
  toolError,
} from './tool-support.server'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import type { McpRequestContext, McpUser } from './identity.server'
import {
  listPlacementProjects,
  normalizeProjectName,
  normalizeProjectDescription,
  parseProjectBaseVisibility,
  createProjectContainer,
  editProjectContainerSettings,
  type EditProjectContainerSettingsResult,
} from '~/modules/organize'
import { projectDefaultSkills } from '~/services/skill/skill-defaults.server'
import { checkUploadAccess } from '~/services/upload/upload-access.server'
import { buildUpgradeRequest } from '~/services/upgrade-request.server'
import { isSupportedLocale, DEFAULT_LOCALE } from '~/i18n/messages'
import { MAX_GRANT_EMAILS } from '~/lib/grant-emails'

const PROJECT_CREATE_FIELDS = ProjectCreateResponseSchema.shape.project.shape

const PROJECT_EDIT_FIELDS = ProjectEditResponseSchema.shape.project.shape

const PROJECT_OUTPUT_FIELDS = {
  id: mcpOutputField(z.string(), PROJECT_CREATE_FIELDS.id),
  name: PROJECT_CREATE_FIELDS.name,
  description: PROJECT_CREATE_FIELDS.description,
  base_visibility: ProjectBaseVisibilitySchema,
  base_visibility_label: z.string(),
  file_count: mcpOutputField(
    z.number(),
    ProjectListEntrySchema.shape.file_count.unwrap(),
  ),
}

const LIST_PROJECTS_OUTPUT_SCHEMA = {
  projects: z.array(
    z.object({
      ...PROJECT_OUTPUT_FIELDS,
      default_skill: mcpOutputField(
        z.object({ id: z.string(), name: z.string() }).nullable(),
        ProjectListEntrySchema.shape.default_skill.unwrap(),
      ).optional(),
    }),
  ),
}

const CREATE_PROJECT_OUTPUT_SCHEMA = PROJECT_OUTPUT_FIELDS

const EDIT_PROJECT_OUTPUT_SCHEMA = {
  id: mcpOutputField(z.string(), PROJECT_EDIT_FIELDS.id),
  name: PROJECT_EDIT_FIELDS.name,
  description: PROJECT_EDIT_FIELDS.description,
  base_visibility: PROJECT_EDIT_FIELDS.base_visibility,
  base_visibility_label: z.string(),
  workspace_default_role: PROJECT_EDIT_FIELDS.workspace_default_role.unwrap(),
  file_count: mcpOutputField(
    z.number(),
    PROJECT_EDIT_FIELDS.file_count.unwrap(),
  ),
  archived: PROJECT_EDIT_FIELDS.archived,
  audience: ProjectEditResponseSchema.shape.audience,
}

export function registerProjectTools(
  server: McpServer,
  ctx: McpRequestContext,
  getUser: () => Promise<McpUser | null>,
): void {
  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description: toolDescription(
        'List the active projects in your workspace that you can post into, each with its id, name, and sharing scope. Private destinations require creator access, active team-plan owner/admin access, or a verified contributor/manager grant. Free/plus admin status, viewer access and artifact-only grants do not authorize placement. Sharing scope is "workspace" (everyone in your workspace can view the project\'s artifacts) or "private" (only the project audience can). Projects group related artifacts; the unfiled inbox is not a project and is not listed. Where the workspace has skills on, each project also carries default_skill: the skill to read with get_skill before writing into it, or null.',
      ),
      outputSchema: z.object(LIST_PROJECTS_OUTPUT_SCHEMA),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()
      const [projects, skills] = await Promise.all([
        listPlacementProjects(ctx.db, user.workspaceId, user),
        ctx.skillsEnabled
          ? projectDefaultSkills(ctx.db, {
              kind: 'workspace',
              viewerUserId: user.id,
              workspaceId: user.workspaceId,
            })
          : null,
      ])
      return jsonResult({
        projects: projects.map((project) => ({
          id: project.id,
          name: project.name,
          description: project.description,
          base_visibility: project.baseVisibility,
          base_visibility_label: projectScopeLabel(
            project.baseVisibility,
            user.locale,
          ),
          file_count: project.fileCount,
          ...(skills && { default_skill: skills.get(project.id) ?? null }),
        })),
      })
    },
  )

  server.registerTool(
    'create_project',
    {
      title: 'Create project',
      description: toolDescription(
        'Create a project in your workspace to group related artifacts, and get its id back. Use the id with share_artifact or edit_artifact to file artifacts under it. base_visibility sets the sharing scope for the project\'s artifacts: "workspace" = everyone in the company can view them, "private" = only the project audience (set audience with edit_project). Defaults to "workspace".',
      ),
      outputSchema: z.object(CREATE_PROJECT_OUTPUT_SCHEMA),
      annotations: WRITE_ANNOTATIONS,
      inputSchema: z.object({
        name: ProjectCreateRequestSchema.shape.name.describe(
          'Project name (up to 120 characters).',
        ),
        description: ProjectCreateRequestSchema.shape.description
          .unwrap()
          .unwrap()
          .optional()
          .describe('Optional description (up to 500 characters).'),
        base_visibility: ProjectCreateRequestSchema.shape.base_visibility
          .unwrap()
          .unwrap()
          .optional()
          .describe(
            'Sharing scope for the project\'s artifacts. Defaults to "workspace".',
          ),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()
      const permission = await checkUploadAccess(user)
      if (permission.kind !== 'allowed') return permissionError(permission)

      const name = normalizeProjectName(args.name)
      if (!name) return invalidProjectNameError()
      const description = normalizeProjectDescription(args.description ?? null)
      const baseVisibility = parseProjectBaseVisibility(args.base_visibility)
      const created = await createProjectContainer(
        ctx.db,
        user.workspaceId,
        user.id,
        {
          name,
          description,
          baseVisibility,
        },
      )
      if (created.kind === 'project-name-conflict') {
        return projectNameConflictError()
      }
      if (created.kind === 'project-limit-reached') {
        return projectLimitReachedError(ctx, user, created)
      }
      return jsonResult({
        id: created.id,
        name,
        description,
        base_visibility: baseVisibility,
        base_visibility_label: projectScopeLabel(baseVisibility, user.locale),
        file_count: 0,
      })
    },
  )

  server.registerTool(
    'edit_project',
    {
      title: 'Edit project',
      description: toolDescription(
        "Change a project's settings in one call: rename it, edit its description, change its sharing scope, choose whether people in the workspace can post to a workspace-scope project, add or remove people from its audience, and archive or unarchive it. Pass only the fields you want to change; omitted fields are left as-is. The audience (add_emails / remove_emails) is who can view the project's private-scoped artifacts, including people outside the workspace. Set archived to true to hide the project from the active list, or false to bring it back. Only the project's creator, an audience member with the manager role (shown as Can manage), or a workspace admin can edit it. Editing a project's name, description, scope, or audience requires it to be active — pass archived: false in the same call to unarchive and edit it together.",
      ),
      outputSchema: z.object(EDIT_PROJECT_OUTPUT_SCHEMA),
      annotations: PUBLIC_IDEMPOTENT_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: z.object({
        id: ProjectIdParamsSchema.shape.id.describe(
          'The project id from list_projects or create_project.',
        ),
        name: ProjectEditRequestSchema.shape.name.describe(
          'New project name (up to 120 characters).',
        ),
        description: ProjectEditRequestSchema.shape.description
          .unwrap()
          .unwrap()
          .optional()
          .describe(
            'New description (up to 500 characters). Pass an empty string to clear it.',
          ),
        base_visibility: ProjectEditRequestSchema.shape.base_visibility
          .unwrap()
          .unwrap()
          .optional()
          .describe(
            'Sharing scope for the project\'s artifacts: "workspace" = everyone in the company, "private" = only the audience.',
          ),
        workspace_default_role:
          ProjectEditRequestSchema.shape.workspace_default_role.describe(
            'The role that people in the workspace hold on a workspace-scope project when the audience gives them none higher: "contributor" (shown as Can post, the default) can post and edit other people\'s files, "viewer" (shown as View only) can only view. Audience members with Can post or Can manage keep their role either way.',
          ),
        add_emails: ProjectEditRequestSchema.shape.add_emails.describe(
          "Email addresses to add to the project audience. People in the workspace join with the contributor role (shown as Can post) and can edit the project's files; people outside it join as viewers (shown as View only).",
        ),
        remove_emails: ProjectEditRequestSchema.shape.remove_emails.describe(
          'Email addresses to remove from the project audience.',
        ),
        archived: ProjectEditRequestSchema.shape.archived.describe(
          'Set to true to archive (hide from the active list), false to unarchive. Omit to leave the archive state unchanged.',
        ),
      }),
    },
    async (args) => {
      const limited = await perUserLimit(ctx)
      if (limited) return limited
      const user = await getUser()
      if (!user) return unresolvedUserError()

      const result = await editProjectContainerSettings(
        ctx.db,
        user.workspaceId,
        args.id,
        user,
        {
          name: args.name,
          description: args.description,
          baseVisibility:
            args.base_visibility !== undefined
              ? parseProjectBaseVisibility(args.base_visibility)
              : undefined,
          workspaceDefaultRole: args.workspace_default_role,
          addEmails: args.add_emails,
          removeEmails: args.remove_emails,
          archived: args.archived,
        },
      )
      if (result.kind !== 'ok') return projectEditError(ctx, user, result)

      const state = result.project
      return jsonResult({
        id: state.id,
        name: state.name,
        description: state.description,
        base_visibility: state.baseVisibility,
        base_visibility_label: projectScopeLabel(
          state.baseVisibility,
          user.locale,
        ),
        workspace_default_role: state.workspaceDefaultRole,
        file_count: state.fileCount,
        archived: state.archivedAt !== null,
        audience: result.audience,
      })
    },
  )
}

function invalidProjectNameError(): ToolTextResult {
  return toolError({
    code: 'invalid-name',
    message: 'A project name is required.',
    recoverable_by: 'agent',
    hint: 'Pass a non-empty name.',
  })
}

async function projectLimitReachedError(
  ctx: McpRequestContext,
  user: McpUser,
  result: {
    limit: number
    billingWorkspaceId: string
    observedPlan: 'free' | 'plus'
  },
): Promise<ToolTextResult> {
  const upgradeRequest = await buildUpgradeRequest({
    db: ctx.db,
    actor: user,
    billingWorkspaceId: result.billingWorkspaceId,
    limitType: 'projects',
    observedPlan: result.observedPlan,
    locale: isSupportedLocale(user.locale) ? user.locale : DEFAULT_LOCALE,
    appBaseUrl: ctx.baseUrl,
  })
  return toolError({
    code: 'project-limit-reached',
    message: `You've reached your plan's project limit (${result.limit} projects). Upgrade your plan or archive existing projects. See /settings/billing for upgrade options.`,
    recoverable_by: 'human',
    hint: 'Archive an existing project or upgrade the workspace plan in billing settings.',
    ...(upgradeRequest && { upgrade_request: upgradeRequest }),
  })
}

function invalidProjectEditInputError(): ToolTextResult {
  return toolError({
    code: 'invalid-name',
    message: 'Project name or audience input is invalid.',
    recoverable_by: 'agent',
    hint: 'Pass a non-empty name and valid audience changes.',
  })
}

function projectNotFoundError(): ToolTextResult {
  return toolError({
    code: 'not-found',
    message: 'No project with that id is in your workspace.',
    recoverable_by: 'agent',
    hint: 'Call list_projects for the project ids you can use.',
  })
}

function projectForbiddenError(): ToolTextResult {
  return toolError({
    code: 'forbidden',
    message: 'You do not have permission to edit that project.',
    recoverable_by: 'human',
    hint: "Only the project's creator, an audience member with the manager role (shown as Can manage), or a workspace admin can edit it.",
  })
}

function projectArchivedError(): ToolTextResult {
  return toolError({
    code: 'project-archived',
    message: 'That project is archived, so its settings cannot be changed.',
    recoverable_by: 'agent',
    hint: 'Pass archived: false in the same call to unarchive and edit it together.',
  })
}

function projectNameConflictError(): ToolTextResult {
  return toolError({
    code: 'project-name-conflict',
    message: 'An active project with this name already exists.',
    recoverable_by: 'agent',
    hint: 'Choose another name or archive the existing project first.',
  })
}

function tooManyAudienceError(): ToolTextResult {
  return toolError({
    code: 'too-many-audience',
    message: `A project audience can have at most ${MAX_GRANT_EMAILS} people.`,
    recoverable_by: 'agent',
  })
}

async function projectEditError(
  ctx: McpRequestContext,
  user: McpUser,
  result: Exclude<EditProjectContainerSettingsResult, { kind: 'ok' }>,
): Promise<ToolTextResult> {
  switch (result.kind) {
    case 'not-found':
      return projectNotFoundError()
    case 'forbidden':
      return projectForbiddenError()
    case 'project-archived':
      return projectArchivedError()
    case 'project-name-conflict':
      return projectNameConflictError()
    case 'project-limit-reached':
      return await projectLimitReachedError(ctx, user, result)
    case 'too-many-grants':
      return tooManyAudienceError()
    case 'validation-failed':
      return invalidProjectEditInputError()
    case 'bot-grant-rejected':
      return toolError({
        code: result.code,
        message:
          result.code === 'bot-stopped-grant-rejected'
            ? 'This bot has been stopped and cannot receive grants.'
            : 'This grant change is not allowed for a bot.',
        recoverable_by: 'human',
      })
  }
}
