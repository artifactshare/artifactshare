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
  'apps/web/app/services/project/projects.server.ts',
  'apps/web/app/services/project/project-membership.server.ts',
  'apps/web/app/services/project/project-lifecycle.server.ts',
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
  'apps/web/app/services/project/project-pins.server.ts',
  'apps/web/app/services/cli/cli-artifacts.server.ts',
  'apps/web/app/services/cli/cli-resolve.server.ts',
  'apps/web/app/services/search/search-palette.server.ts',
  'apps/web/app/services/mcp/artifact-resource.server.ts',
  'apps/web/app/routes/_home/_protected/files.tsx',
]

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const ACCESS_DECISIONS =
  /^(visibleShareables|viewedShareables|canListSql|canOpenSql|viewerAccessAllowed|projectAccessAllowedSql|projectAccessAllowed|workspaceAccessRevokedSql|anonymousLinkAllowedSql|activeLinkExpiry)$/
const ACCESS_IMPORT =
  /import\s*\{([^}]*)\}\s*from\s*'(?:~\/modules\/access|(?:\.\.\/)+modules\/access)(?:\/[^']*)?'/g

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
      const imported = [...source.matchAll(ACCESS_IMPORT)].flatMap((match) =>
        match[1].split(',').map((name) => name.trim().split(/\s+as\s+/)[0]),
      )
      if (imported.some((name) => ACCESS_DECISIONS.test(name)))
        files.push(relative(ROOT, path))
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
    name: 'open-creator-ignores-revocation',
    code: 'viewerAccessAllowed: the project creator branch loses !facts.workspaceAccessRevoked',
    find: '         \\/ IsProjectCreator /\\ ~Revoked',
    replace: '         \\/ IsProjectCreator',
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
    name: 'open-creator-outside-workspace',
    code: 'access_is_project_creator and the canOpenSql creator branch lose the workspace check',
    find: 'IsProjectCreator == kind = "project" /\\ creator /\\ sameWs',
    replace: 'IsProjectCreator == kind = "project" /\\ creator',
    breaks: 'ProjectFileOpenMatchesProjectPage',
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
    name: 'manage-creator-outside-workspace',
    code: 'projectRoleRankSql: the creator branch loses the home workspace check',
    find: '    /\\ \\/ creator /\\ sameWs /\\ ~Revoked\n       \\/ verified /\\ projectGrant',
    replace: '    /\\ \\/ creator /\\ ~Revoked\n       \\/ verified /\\ projectGrant',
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
    replace: 'WorkspaceProjectFound == sameWs /\\ kind = "project" /\\ ~archived',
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
    find: '    /\\ sameWs \\/ joined\n    /\\ CanListSql',
    replace: '    /\\ sameWs \\/ joined',
    breaks: 'ActivityFeedOpens',
  },
  {
    name: 'activity-feed-lists-every-link',
    code: "listFeedEvents 'mine' filters with canOpenSql, so a shared project's live link files reach an outside member's feed",
    find: '    /\\ sameWs \\/ joined\n    /\\ CanListSql',
    replace: '    /\\ sameWs \\/ joined\n    /\\ CanOpenSql',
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
    find: '         \\/ verified /\\ projectGrant /\\ ~Revoked',
    replace: '         \\/ verified /\\ projectGrant',
    breaks: 'RevokedOpensOnlyLinks',
  },
  {
    name: 'shared-project-ignores-revocation',
    code: 'sharedProjectSummaryQuery reads the audience row instead of project.view',
    find: 'SharedProjectFound == kind = "project" /\\ ~archived /\\ ProjectAccessAllowed',
    replace: 'SharedProjectFound == kind = "project" /\\ ~archived /\\ verified /\\ projectGrant',
    breaks: 'RevokedFindsNoProject',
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
