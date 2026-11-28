#!/usr/bin/env node
// Model-checks what each artifact and project list shows a viewer against what
// that viewer can open, with TLC.
// Usage: node .claude/skills/verify-artifact-access/check.mjs [--keep]
// The runner is scripts/lib/tlc-check.mjs; this file records what to expect.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runModelChecks } from '../../../scripts/lib/tlc-check.mjs'

export const COVERS = [
  'apps/web/app/modules/access/',
  'apps/web/app/services/access.server.ts',
  'apps/web/app/services/projects.server.ts',
  'apps/web/app/services/project-membership.server.ts',
  'apps/web/app/services/events.server.ts',
  'apps/web/app/services/search-discovery.server.ts',
  'apps/web/app/services/search-visibility.server.ts',
  'apps/web/app/services/home.server.ts',
  'apps/web/app/services/views.server.ts',
  'apps/web/app/routes/_protected/projects.$id.tsx',
  'apps/web/app/routes/_protected/+lib/project-subpage.server.ts',
  'apps/web/app/services/project-pins.server.ts',
  'apps/web/app/services/cli-artifacts.server.ts',
]

// Invariants the current code is known to break. Each entry is a reported
// finding, not a pass. Remove the entry when the code is fixed.
const KNOWN_FINDINGS = {}

const MUTATIONS = [
  {
    name: 'list-link-ignores-suspension',
    code: "shareableLinkAccessToViewer loses eb('shareables.link_suspended_at', 'is', null)",
    find: '    /\\ ~suspended                          \\* link_suspended_at IS NULL',
    replace: '    /\\ TRUE',
    breaks: 'WorkspaceListOpens',
  },
  {
    name: 'list-link-old-expiry-rule',
    code: 'shareableLinkAccessToViewer reads expiry with the old validLinkExpirySql (0 or 3 fraction digits only)',
    find: '    /\\ ActiveLinkExpiry(expiry)            \\* activeLinkExpiry(now)',
    replace: '    /\\ expiry \\in {"none", "future"}',
    breaks: 'WorkspaceOpenIsListed',
  },
  {
    name: 'list-workspace-ignores-revocation',
    code: "visibleShareableToViewer: the visibility = 'workspace' branch loses NOT workspaceAccessRevoked",
    find: '    \\/ vis = "workspace" /\\ ~Revoked\n',
    replace: '    \\/ vis = "workspace"\n',
    breaks: 'WorkspaceListOpens',
  },
  {
    name: 'list-grant-ignores-email-verification',
    code: 'visibleShareableToViewer matches shareable_grants on the email without grantMatchEmail',
    find: '    \\/ shareGrant /\\ verified                                  \\* grantMatchEmail(viewer)',
    replace: '    \\/ shareGrant',
    breaks: 'WorkspaceListOpens',
  },
  {
    name: 'open-creator-ignores-revocation',
    code: 'viewerAccessAllowed: the project creator branch loses !facts.workspaceAccessRevoked',
    find: '         \\/ IsProjectCreator /\\ ~Revoked',
    replace: '         \\/ IsProjectCreator',
    breaks: 'WorkspaceOpenIsListed',
  },
  {
    name: 'search-link-ignores-expiry',
    code: 'discoveryEligibility: the link branch loses activeLinkExpiry',
    find: '       \\/ vis = "link" /\\ ~suspended /\\ ActiveLinkExpiry(expiry)\n            /\\ recency',
    replace: '       \\/ vis = "link" /\\ ~suspended\n            /\\ recency',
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
    find: 'CanListSql == OpenWith(sameWs)',
    replace: 'CanListSql == OpenWith(TRUE)',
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
    name: 'search-creator-outside-workspace',
    code: 'discoveryEligibility: the creator branch loses c.workspace_id = the viewer workspace',
    find: '            \\/ creator /\\ sameWs /\\ ~Revoked /\\ joined',
    replace: '            \\/ creator /\\ ~Revoked /\\ joined',
    breaks: 'SearchOpens',
  },
  {
    name: 'manage-creator-outside-workspace',
    code: 'projectContainerEditAuthoritySql: the creator branch loses the home workspace check',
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
  {
    name: 'activity-feed-cross-workspace-unfiltered',
    code: "listFeedEvents 'mine' drops visibleSharedProjectShareableToViewerSql from the cross-workspace branch",
    find: '       \\/ ~sameWs /\\ joined /\\ (SharedVisible \\/ (owner /\\ ~Revoked))',
    replace: '       \\/ ~sameWs /\\ joined',
    breaks: 'ActivityFeedOpens',
  },
  {
    name: 'recent-cross-workspace-any-visibility',
    code: "recentShareableAccessPredicate: crossProject loses shareables.visibility = 'project'",
    find: '            \\/ ~ArchivedContainer /\\ vis = "project" /\\ projectGrant /\\ verified',
    replace: '            \\/ ~ArchivedContainer /\\ projectGrant /\\ verified',
    breaks: 'RecentOpens',
  },
  {
    name: 'recent-grant-ignores-email-verification',
    code: 'recentShareableAccessPredicate: direct matches shareable_grants without grantMatchEmail',
    find: '       \\/ shareGrant /\\ verified                                     \\* direct',
    replace: '       \\/ shareGrant',
    breaks: 'RecentOpens',
  },
  {
    name: 'activity-feed-trusts-project-members-row',
    code: "visibleSharedProjectShareableToViewerSql lists every 'project' artifact without a project_share_defaults row, so the feed trusts the project_members row left after audience removal",
    find: '    \\/ vis = "project" /\\ verified /\\ projectGrant\n    \\/ shareGrant /\\ verified\n',
    replace: '    \\/ vis = "project"\n    \\/ shareGrant /\\ verified\n',
    breaks: 'ActivityFeedOpens',
  },
  {
    name: 'recent-trusts-project-members-row',
    code: 'recentShareableAccessPredicate: crossProject accepts a project_members row in place of the audience entry',
    find: '            \\/ ~ArchivedContainer /\\ vis = "project" /\\ projectGrant /\\ verified',
    replace: '            \\/ ~ArchivedContainer /\\ vis = "project" /\\ ((~Revoked /\\ joined) \\/ (projectGrant /\\ verified))',
    breaks: 'RecentOpens',
  },
  {
    name: 'project-activity-uses-the-member-predicate',
    code: "listFeedEvents slice 'project' filters with visibleShareableToViewerSql, the workspace list predicate, for every viewer whose project page opens",
    find: 'ProjectActivity == ProjectPageFiles',
    replace: 'ProjectActivity == ProjectOpen /\\ WorkspaceListPredicate',
    breaks: 'ProjectActivityOpens',
  },
  {
    name: 'activity-feed-owner-ignores-revocation',
    code: "mineFeedVisibleSql: the owner clause loses NOT workspaceAccessRevoked",
    find: '       \\/ ~sameWs /\\ joined /\\ (SharedVisible \\/ (owner /\\ ~Revoked))',
    replace: '       \\/ ~sameWs /\\ joined /\\ (SharedVisible \\/ owner)',
    breaks: 'ActivityFeedOpens',
  },
]

if (import.meta.main)
  await runModelChecks({
    modelDir: join(dirname(fileURLToPath(import.meta.url)), 'model'),
    module: 'ArtifactAccess',
    knownFindings: KNOWN_FINDINGS,
    mutations: MUTATIONS,
  })
