#!/usr/bin/env node
// Model-checks what each artifact and project list shows a viewer against what
// that viewer can open, with TLC.
// Usage: node .claude/skills/verify-artifact-access/check.mjs [--keep]
// The runner is scripts/lib/tlc-check.mjs; this file records what to expect.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runModelChecks } from '../../../scripts/lib/tlc-check.mjs'

const LISTED_COVERS = [
  'apps/web/app/modules/access/',
  'apps/web/app/lib/link-expiry-sql.ts',
  'apps/web/app/services/access.server.ts',
  'apps/web/app/modules/organize/projects.server.ts',
  'apps/web/app/modules/organize/project-membership.server.ts',
  'apps/web/app/modules/organize/project-lifecycle.server.ts',
  'apps/web/app/services/events.server.ts',
  'apps/web/app/services/search/search-discovery.server.ts',
  'apps/web/app/services/search/search-visibility.server.ts',
  'apps/web/app/services/search-index/visibility.ts',
  'apps/web/app/services/search/search.server.ts',
  'apps/web/app/services/search/search-logs.server.ts',
  'apps/web/app/services/home/home.server.ts',
  'apps/web/app/services/viewer/views.server.ts',
  'apps/web/app/routes/_protected/projects.$id.tsx',
  'apps/web/app/routes/_protected/+lib/project-subpage.server.ts',
  'apps/web/app/modules/organize/project-pins.server.ts',
  'apps/web/app/services/cli/cli-artifacts.server.ts',
  'apps/web/app/services/cli/cli-resolve.server.ts',
  'apps/web/app/services/search/search-palette.server.ts',
  'apps/web/app/services/mcp/artifact-resource.server.ts',
  'apps/web/app/routes/_home/_protected/files.tsx',
  'apps/web/app/services/skill/skill-transfer.server.ts',
  'apps/web/app/modules/membership/team-management.server.ts',
]

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..')
// Each module that exports access decisions, with the decisions a list reads.
// The skill lists read scope workspace and everywhere through
// skill-default-chain.server.ts visibleSkills and visibleTo.
const ACCESS_DECISIONS = [
  {
    module: /^(?:~\/|(?:\.\.\/)+)modules\/access(?:\/|$)/,
    names:
      /^(visibleShareables|visibleFiles|viewedShareables|canListSql|canOpenSql|userCanOpenShareableSql|viewerAccessAllowed|projectAccessAllowedSql|projectAccessAllowed|projectActionAllowedSql|projectRoleRankSql|projectActionReaches|workspaceAccessRevokedSql|anonymousLinkAllowedSql|activeLinkExpiry)$/,
  },
  {
    module: /(?:^~\/services\/skill\/|^\.\/)skill-default-chain\.server$/,
    names: /^(visibleSkills|visibleTo)$/,
  },
]
const NAMED_IMPORT = /import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g

function* sourceFiles(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'test') yield* sourceFiles(path)
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
      yield path
  }
}

// Every file that imports an access decision a list reads, so a new caller
// joins the check without editing this list.
function accessDecisionImporters() {
  const files = []
  for (const directory of ['apps/web/app', 'apps/web/workers'])
    for (const path of sourceFiles(join(ROOT, directory))) {
      const source = readFileSync(path, 'utf8')
      const importsDecision = [...source.matchAll(NAMED_IMPORT)].some(
        ([, names, from]) =>
          ACCESS_DECISIONS.some(
            (decisions) =>
              decisions.module.test(from) &&
              names
                .split(',')
                .some((name) =>
                  decisions.names.test(name.trim().split(/\s+as\s+/)[0]),
                ),
          ),
      )
      if (importsDecision) files.push(relative(ROOT, path))
    }
  return files
}

export const COVERS = [
  ...LISTED_COVERS,
  ...accessDecisionImporters().filter(
    (path) => !LISTED_COVERS.some((covered) => path.startsWith(covered)),
  ),
]

// Invariants the current code is known to break. Each entry is a reported
// finding, not a pass. Remove the entry when the code is fixed.
const KNOWN_FINDINGS = {}

const MUTATIONS = [
  {
    name: 'open-project-reads-audience-fact',
    code: 'viewerAccessAllowed and canOpenSql read the loaded audience row (hasProjectGrant: any email, any access state) instead of the project.view role',
    find: '    \\/ vis = "project" /\\ kind = "project" /\\ ProjectView',
    replace: '    \\/ vis = "project" /\\ kind = "project" /\\ projectGrant',
    breaks: 'ProjectFileOpenMatchesProjectPage',
  },
  {
    name: 'search-viewed-without-can-open',
    code: 'visibleShareableSql scope viewed keeps the recency row but loses canOpenSql',
    find: '       \\/ recency /\\ CanOpenSql',
    replace: '       \\/ recency',
    breaks: 'SearchOpens',
  },
  {
    name: 'shared-project-lists-every-artifact',
    code: 'projectFileRowsQuery starts from shareables instead of visibleShareables',
    find: '    /\\ ~WorkspaceProjectFound /\\ SharedProjectFound\n    /\\ CanListSql',
    replace: '    /\\ ~WorkspaceProjectFound /\\ SharedProjectFound',
    breaks: 'SharedProjectFilesOpen',
  },
  {
    name: 'file-count-counts-every-file',
    code: 'a project count selects from shareables in the container without visibleShareables',
    find: 'ProjectFileCount == ProjectAccessAllowed /\\ CanListSql',
    replace: 'ProjectFileCount == ProjectAccessAllowed',
    breaks: 'ProjectFileCountOpens',
  },
  {
    name: 'list-link-ignores-workspace',
    code: 'canListSql loses the home workspace check on the link holder branch, so visibleShareables lists every live link file',
    find: 'CanListSql == OpenWith(sameWs /\\ ~Revoked)',
    replace: 'CanListSql == OpenWith(~Revoked)',
    breaks: 'ListedLinkNeedsGrant',
  },
  {
    name: 'role-admin-outside-workspace',
    code: "roles.ts projectRoleReaches: the workspaceAdmin rung loses terms.home, so an active admin row in a workspace that is not the holder's home counts",
    find: '    \\/ sameWs /\\ ActiveAdminRow\n',
    replace: '    \\/ ActiveAdminRow\n',
    breaks: 'OutsideManagesNoProject',
  },
  {
    name: 'search-viewed-without-recency',
    code: 'scope discoverable ORs canOpenSql without the recency row, so search finds every live link file',
    find: '       \\/ recency /\\ CanOpenSql',
    replace: '       \\/ CanOpenSql',
    breaks: 'SearchLinkNeedsGrantOrView',
  },
  {
    name: 'search-without-can-list',
    code: 'scope discoverable keeps only the viewed branch, as the old search did for link files',
    find: '    /\\ \\/ CanListSql\n       \\/ recency /\\ CanOpenSql',
    replace: '    /\\ recency /\\ CanOpenSql',
    breaks: 'WorkspaceListIsSearched',
  },
  {
    name: 'list-link-ignores-revocation',
    code: 'canListSql loses NOT workspaceAccessRevokedSql on the link holder branch',
    find: 'CanListSql == OpenWith(sameWs /\\ ~Revoked)',
    replace: 'CanListSql == OpenWith(sameWs)',
    breaks: 'RevokedLinkListNeedsGrant',
  },
  {
    name: 'role-creator-outside-workspace',
    code: 'roles.ts projectRoleReaches: the creator rung leaves the inWorkspace check',
    find: '    \\/ sameWs /\\ \\/ min = "viewer" /\\ baseVis = "workspace"\n                 \\/ creator\n',
    replace:
      '    \\/ creator\n    \\/ sameWs /\\ \\/ min = "viewer" /\\ baseVis = "workspace"\n',
    breaks: 'OutsideManagesNoProject',
  },
  {
    name: 'role-manager-audience-outside-workspace',
    code: 'roles.ts projectRoleReaches: the audience rung of a role above viewer leaves the inWorkspace check, as it did while external posting let outside managers manage',
    find: '                 \\/ min = "manager" /\\ verified /\\ projectGrant\n    \\/ sameWs /\\ ActiveAdminRow',
    replace:
      '    \\/ min = "manager" /\\ verified /\\ projectGrant\n    \\/ sameWs /\\ ActiveAdminRow',
    breaks: 'OutsideManagesNoProject',
  },
  {
    name: 'manage-archived-project',
    code: 'unarchivedProjectActionSql loses archived_at IS NULL, so a manager edits the audience of an archived project',
    find: 'ProjectManage ==\n    /\\ kind = "project" /\\ ~archived',
    replace: 'ProjectManage ==\n    /\\ kind = "project"',
    breaks: 'ProjectManageOpens',
  },
  {
    name: 'dropdown-lists-archived',
    code: "listJoinedProjectsForDropdown loses .where('c.archived_at', 'is', null)",
    find: '    /\\ joined /\\ kind = "project" /\\ ~archived',
    replace: '    /\\ joined /\\ kind = "project"',
    breaks: 'ProjectListsOpen',
  },
  {
    name: 'project-page-without-viewer',
    code: 'findWorkspaceProject calls projectSummaryQuery without the viewer, so projectAccessAllowedSql is skipped',
    find: 'WorkspaceProjectFound == sameWs /\\ kind = "project" /\\ ~archived /\\ ProjectAccessAllowed',
    replace:
      'WorkspaceProjectFound == sameWs /\\ kind = "project" /\\ ~archived',
    breaks: 'ProjectOpenIsListed',
  },
]

MUTATIONS.push(
  {
    name: 'workspace-list-without-can-list',
    code: 'a workspace list starts from shareables in the workspace instead of visibleShareables',
    find: 'WorkspaceList == sameWs /\\ CanListSql',
    replace: 'WorkspaceList == sameWs',
    breaks: 'WorkspaceListOpens',
  },
  {
    name: 'activity-feed-without-can-list',
    code: "listFeedEvents 'mine' joins shareables directly under its scope filter",
    find: '    /\\ sameWs \\/ joined \\/ (kind = "project" /\\ owner /\\ ~Revoked)\n    /\\ CanListSql',
    replace: '    /\\ sameWs \\/ joined \\/ (kind = "project" /\\ owner /\\ ~Revoked)',
    breaks: 'ActivityFeedOpens',
  },
  {
    name: 'activity-feed-lists-every-link',
    code: "listFeedEvents 'mine' filters with canOpenSql, so a shared project's live link files reach an outside member's feed",
    find: '    /\\ sameWs \\/ joined \\/ (kind = "project" /\\ owner /\\ ~Revoked)\n    /\\ CanListSql',
    replace: '    /\\ sameWs \\/ joined \\/ (kind = "project" /\\ owner /\\ ~Revoked)\n    /\\ CanOpenSql',
    breaks: 'ListedLinkNeedsGrant',
  },
  {
    name: 'project-activity-lists-every-link',
    code: "listFeedEvents slice 'project' filters with canOpenSql in the container",
    find: 'ProjectActivity == ProjectPageFiles',
    replace: 'ProjectActivity == ProjectOpen /\\ CanOpenSql',
    breaks: 'ListedLinkNeedsGrant',
  },
  {
    name: 'open-grant-ignores-revocation',
    code: 'canOpenSql and viewerAccessAllowed: the grant branch loses NOT workspaceAccessRevokedSql',
    find: '    \\/ verified /\\ shareGrant /\\ ~Revoked',
    replace: '    \\/ verified /\\ shareGrant',
    breaks: 'RevokedOpensOnlyLinks',
  },
  {
    name: 'open-audience-ignores-revocation',
    code: 'roles.ts projectRoleReaches: the audience viewer rung escapes the active rung',
    find: 'ProjectRoleReaches(min) == ProjectRoleRung(min) /\\ ~Revoked',
    replace:
      'ProjectRoleReaches(min) ==\n    \\/ ProjectRoleRung(min) /\\ ~Revoked\n    \\/ min = "viewer" /\\ verified /\\ projectGrant',
    breaks: 'RevokedOpensOnlyLinks',
  },
  {
    name: 'shared-project-ignores-revocation',
    code: 'sharedProjectSummaryQuery reads the audience row instead of project.view',
    find: 'SharedProjectFound == kind = "project" /\\ ~archived /\\ ProjectView',
    replace:
      'SharedProjectFound == kind = "project" /\\ ~archived /\\ verified /\\ projectGrant',
    breaks: 'RevokedFindsNoProject',
  },
  {
    name: 'skill-made-list-without-can-list',
    code: 'skill-catalog.server.ts madeVersions joins version_skills to shareables without visibleTo',
    find: 'SkillMadeList == CanListSql',
    replace: 'SkillMadeList == TRUE',
    breaks: 'SkillMadeListOpens',
  },
  {
    name: 'skill-made-list-lists-every-link',
    code: 'skill-catalog.server.ts madeVersions filters with canOpenSql, so every live link file made with the skill is listed, from any workspace',
    find: 'SkillMadeList == CanListSql',
    replace: 'SkillMadeList == CanOpenSql',
    breaks: 'ListedLinkNeedsGrant',
  },
  {
    name: 'recent-without-can-open',
    code: 'recents keep the archive and link narrowing but lose the viewed scope',
    find: '    /\\ recency\n    /\\ CanOpenSql',
    replace: '    /\\ recency',
    breaks: 'RecentOpens',
  },
)

if (import.meta.main)
  await runModelChecks({
    modelDir: join(dirname(fileURLToPath(import.meta.url)), 'model'),
    module: 'ArtifactAccess',
    knownFindings: KNOWN_FINDINGS,
    mutations: MUTATIONS,
  })
