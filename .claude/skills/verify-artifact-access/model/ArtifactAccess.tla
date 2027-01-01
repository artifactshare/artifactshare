---------------------------- MODULE ArtifactAccess ----------------------------
(***************************************************************************)
(* One signed-in viewer, one artifact (a shareables row), and the         *)
(* container it sits in, as stored in D1. Every variable is one database  *)
(* fact that a list or an open check reads. Each step is one write that   *)
(* the product makes to that fact. The rules compare, in every reachable  *)
(* state, what each list shows the viewer with what the viewer can open.  *)
(*                                                                         *)
(* Open (what openShareable allows every single-artifact read):           *)
(*   apps/web/app/modules/access/open-shareable.ts openShareable          *)
(*   apps/web/app/modules/access/facts.ts        viewerAccessAllowed      *)
(*   apps/web/app/modules/access/facts.ts        facts                    *)
(* Lists, one operator each (the code is quoted next to each):            *)
(*   WorkspaceList      visibleShareables, scope workspace                *)
(*   SharedProjectFiles visible-shareables.ts visibleShareables         *)
(*   ProjectFileCount   visibleShareables, scope listedProject            *)
(*   ActivityFeed       visibleShareables, scope everywhere ('mine')      *)
(*   ProjectActivity    visibleShareables, scope project                  *)
(*   Search             visibleShareables, scope discoverable (search)    *)
(*   Recent             visibleShareableSql, scope viewed (recents)       *)
(*   SkillMadeList      visibleShareables, scope everywhere (skill made)  *)
(* The file lists call visibleFiles, which is visibleShareables without   *)
(* skills, and the skill lists call visibleShareables through             *)
(* skill-default-chain.server.ts visibleSkills and visibleTo. The         *)
(* artifact here is a file.                                               *)
(* Projects: roles.ts projectRoleReaches (the project role ladder),        *)
(*   projectAccessAllowed, findWorkspaceProject,                          *)
(*   findSharedProjectForViewer, listSharedProjects, suggestProjects,     *)
(*   listJoinedProjectsForDropdown, accessibleProject.                    *)
(*                                                                         *)
(* The artifact and its container are in the same workspace, the          *)
(* "artifact workspace". sameWs says whether the viewer's users.workspace_id *)
(* is that workspace. Every list caller that scopes by                     *)
(* shareables.workspace_id = user.workspaceId is written as sameWs /\ ... *)
(* Email matching (lowerEmail, grantMatchEmail) is one boolean per grant.  *)
(* The viewer is a person, never a bot: a session or API token of a bot    *)
(* user is refused, and a bot's CLI credential reads through the agent     *)
(* rule, which the model leaves out.                                       *)
(***************************************************************************)

Visibilities == {"private", "workspace", "project", "link"}
(* link_expires_at, by how activeLinkExpiry (SQL) reads it at "now".       *)
(*   none        NULL                                                      *)
(*   future      a later instant with 0 or 3 fraction digits               *)
(*   futureFrac  a later instant with another number of fraction digits,   *)
(*               such as 2026-06-15T00:00:00.5Z                            *)
(*   past        now or earlier, or a value activeLinkExpiry rejects       *)
Expiries == {"none", "future", "futureFrac", "past"}
(* workspace_members row of the viewer in the artifact workspace.          *)
(*   admin = status 'active' and role owner or admin                       *)
Memberships == {"none", "member", "admin", "removed"}

VARIABLES
    vis,           \* shareables.visibility
    owner,         \* shareables.owner_user_id = viewer
    sameWs,        \* users.workspace_id of the viewer = the artifact workspace
    kind,          \* artifact_containers.kind: "inbox" or "project"
    baseVis,       \* artifact_containers.base_visibility: "workspace" or "private"
    creator,       \* artifact_containers.created_by_id = viewer
    archived,      \* artifact_containers.archived_at IS NOT NULL
    member,        \* workspace_members row of the viewer (see Memberships)
    verified,      \* users.email_verified = 1
    shareGrant,    \* a shareable_grants row for the viewer's email
    projectGrant,  \* a project_share_defaults row for the viewer's email (the audience)
    suspended,     \* shareables.link_suspended_at IS NOT NULL
    expiry,        \* shareables.link_expires_at (see Expiries)
    linkSharing,   \* workspaces.link_sharing_enabled = 1
    joined,        \* a project_members row for the viewer
    recency        \* a shareable_viewer_recency row for the viewer

vars == <<vis, owner, sameWs, kind, baseVis, creator, archived, member,
          verified, shareGrant, projectGrant, suspended,
          expiry, linkSharing, joined, recency>>

(* Facts that the schema and the product keep together. *)
Valid ==
    /\ kind = "inbox" => (baseVis = "workspace" /\ ~creator /\ ~archived
                          /\ ~projectGrant /\ ~joined)
    /\ sameWs => member # "none"

TypeOK ==
    /\ vis \in Visibilities
    /\ owner \in BOOLEAN /\ sameWs \in BOOLEAN
    /\ kind \in {"inbox", "project"} /\ baseVis \in {"workspace", "private"}
    /\ creator \in BOOLEAN /\ archived \in BOOLEAN
    /\ member \in Memberships
    /\ verified \in BOOLEAN /\ shareGrant \in BOOLEAN /\ projectGrant \in BOOLEAN
    /\ suspended \in BOOLEAN /\ expiry \in Expiries /\ linkSharing \in BOOLEAN
    /\ joined \in BOOLEAN /\ recency \in BOOLEAN
    /\ Valid

-----------------------------------------------------------------------------
(* Shared pieces, each one function in the code. *)

(* modules/access/facts.ts activeLinkExpiry *)
ActiveLinkExpiry(e) == e \in {"none", "future", "futureFrac"}

(* modules/access/revocation.ts workspaceAccessRevokedSql and facts.ts
   isWorkspaceAccessRevoked: a removed member, or a bot with bot_stopped_at
   set. The viewer is a person, so only the removed member applies. *)
Revoked == member = "removed"

(* EXISTS workspace_members ... status = 'active' AND role IN ('owner','admin'),
   in the artifact workspace, on every plan. *)
ActiveAdminRow == member = "admin"

-----------------------------------------------------------------------------
(* The project role. roles.ts projectRoleReaches(min) is the one ladder that
   every project decision reads: projectActionAllowedSql builds it for one
   action's role, projectRoleRankSql for each role in turn (the role that
   facts loads), and the search index prefilter through
   projectActionReaches. The model reads two roles: "viewer" (project.view)
   and "manager" (the manager actions). It has no audience roles, so a
   verified audience entry reaches the manager role too, which lets the
   manager ladder hold in more states than the code. The workspace rung
   holds for nobody whose users.kind is 'bot', on every path; the model's
   viewer is never a bot (see Left out). *)

(* The rungs, in the code's order: inside the project workspace (inWorkspace,
   the viewer's users.workspace_id) a workspace project for roles up to
   contributor, the creator, or an audience entry of the role; an active
   owner or admin row of the project workspace when it is the viewer's home
   (workspaceAdmin); and, for view only, a verified audience entry from any
   workspace. *)
ProjectRoleRung(min) ==
    \/ sameWs /\ \/ min = "viewer" /\ baseVis = "workspace"
                 \/ creator
                 \/ min = "manager" /\ verified /\ projectGrant
    \/ sameWs /\ ActiveAdminRow
    \/ min = "viewer" /\ verified /\ projectGrant
(* rungs.all([rungs.any(...), rungs.active()]): no rung holds while the
   viewer's access to the project workspace is revoked. *)
ProjectRoleReaches(min) == ProjectRoleRung(min) /\ ~Revoked
ProjectView == ProjectRoleReaches("viewer")

-----------------------------------------------------------------------------
(* Opening the artifact. openShareable: facts.ts facts -> viewerAccessAllowed *)

(* facts.ts anonymousLinkAllowedSql: facts' anonymous_link_allowed, the link
   holder branch of canOpenSql and canListSql, and the recents link rule. *)
AnonymousLinkAllowed ==
    vis = "link" /\ ~suspended /\ ActiveLinkExpiry(expiry) /\ linkSharing
(* facts: is_workspace_admin also requires access_viewer.workspace_id = shareables.workspace_id *)
IsWorkspaceAdmin == sameWs /\ ActiveAdminRow

(* viewerAccessAllowed, in its order. The project branch reads the project
   role that facts loads with projectRoleRankSql, through projectRoleAllows
   with project.view; canOpenSql's project branch is projectActionAllowedSql
   with project.view. Neither reads the loaded isProjectCreator,
   isProjectAdmin or hasProjectGrant. canOpenSql passes TRUE for the link
   holder; canListSql passes the viewer's home workspace being the artifact
   workspace, with access not revoked. *)
OpenWith(linkHolder) ==
    \/ vis = "link" /\ AnonymousLinkAllowed /\ linkHolder
    \/ owner /\ ~Revoked
    \/ vis = "link" /\ IsWorkspaceAdmin
    \/ vis = "workspace" /\ sameWs /\ ~Revoked
    \/ vis = "project" /\ kind = "project" /\ ProjectView
    \/ verified /\ shareGrant /\ ~Revoked
Open == OpenWith(TRUE)

-----------------------------------------------------------------------------
(* Lists of artifacts. *)

(* Project lookups. modules/access/facts.ts projectAccessAllowedSql (and
   projectAccessAllowed on the loaded role): a project, inside the viewer's
   workspace in any archive state and outside it only while not archived,
   and roles.ts project.view. *)
ProjectAccessAllowed ==
    /\ kind = "project"
    /\ sameWs \/ ~archived
    /\ ProjectView
(* projects.server.ts findWorkspaceProject (projectSummaryQuery, archived = false) *)
WorkspaceProjectFound == sameWs /\ kind = "project" /\ ~archived /\ ProjectAccessAllowed
(* projects.server.ts findSharedProjectForViewer (sharedProjectSummaryQuery):
   an unarchived project and roles.ts projectActionAllowedSql with project.view *)
SharedProjectFound == kind = "project" /\ ~archived /\ ProjectView
(* projects.$id.tsx loader: findWorkspaceProject, else findSharedProjectForViewer, else 404 *)
ProjectOpen == WorkspaceProjectFound \/ SharedProjectFound

(* modules/access/facts.ts canOpenSql. can-open-sql.test.ts shows it decides
   every enumerated row the way viewerAccessAllowed does. *)
CanOpenSql == Open
(* modules/access/facts.ts canListSql: a link holder outside the artifact
   workspace, or whose access to it is revoked, is not listed. *)
CanListSql == OpenWith(sameWs /\ ~Revoked)

(* modules/access/visible-shareables.ts visibleShareables, scope workspace:
   canListSql with shareables.workspace_id = the viewer's workspace. The home
   own files, the files page, the activity feed 'all' and its recounts, and
   CLI resolve start from it; the own-file lists add owner = viewer. *)
WorkspaceList == sameWs /\ CanListSql

(* visibleShareables, scope project: canListSql in the
   project's container. Every list of one project's files starts from it with
   the ProjectAccess that projects.server.ts findProjectPage returns: the
   project page files, the files tab, pins, the activity slice 'project', the
   view ranking and the CLI project list. *)
ProjectPageFiles == ProjectOpen /\ CanListSql
SharedProjectFiles ==
    /\ ~WorkspaceProjectFound /\ SharedProjectFound
    /\ CanListSql

(* The file and new counts of listProjectsForIndex, listJoinedProjectsForDropdown,
   listWorkspaceProjects and listSharedProjects: visibleShareables with scope
   listedProject, under each list's own project filter. *)
ProjectFileCount == ProjectAccessAllowed /\ CanListSql

(* events.server.ts listFeedEvents, slice 'mine', and its add recount:
   visibleShareables with scope everywhere (canListSql), under the slice's own
   scope. readActivityRows: shareables.workspace_id = user.workspaceId OR a
   project_members row (mineScopeSql). readProjectShareRows, the files shared
   with a project after they were made (project_arrivals): a project_members
   row, or the viewer's own file while their access is not revoked
   (projectShareConcernsViewerSql), in any workspace. *)
ActivityFeed ==
    /\ sameWs \/ joined \/ (kind = "project" /\ owner /\ ~Revoked)
    /\ CanListSql

(* events.server.ts listFeedEvents slice 'project' and listProjectViewRanking
   take the ProjectAccess and read visibleShareables. *)
ProjectActivity == ProjectPageFiles

(* search-discovery.server.ts discoveryQuery and the search metadata read
   visibleShareables with scope discoverable: canListSql, or scope viewed (a
   shareable_viewer_recency row AND canOpenSql), so a link file outside the
   viewer's workspace needs a recency row. The includeArchived = false filter
   (c.kind IS NOT 'project' OR c.archived_at IS NULL) narrows it. The search
   index predicate (search-index/visibility.ts) is a prefilter that
   search-lists.server.test.ts checks against this set. *)
Search ==
    /\ kind # "project" \/ ~archived
    /\ \/ CanListSql
       \/ recency /\ CanOpenSql

(* home.server.ts recentShareableAccessPredicate (recent page, home recents)
   and the search palette: visibleShareableSql scope viewed, which is a
   shareable_viewer_recency row AND canOpenSql (the viewer already held the
   link), then recentShownSql: an archived project hides workspace and project
   files, and a link that does not open anonymously shows only to its owner or
   grantee. *)
ArchivedContainer == kind = "project" /\ archived
Recent ==
    /\ recency
    /\ CanOpenSql
    /\ \/ owner /\ ~Revoked
       \/ shareGrant /\ verified
       \/ /\ vis \in {"private", "link"} \/ ~ArchivedContainer
          /\ vis # "link" \/ AnonymousLinkAllowed

(* skill-catalog.server.ts madeVersions, behind madeArtifacts (the files a
   skill made, on the skill page and in the CLI skill details) and
   madeCounts: visibleShareables with scope everywhere (canListSql in any
   workspace) through skill-default-chain.server.ts visibleTo, joined to the
   version_skills rows of the skill. The agent rule only narrows it. *)
SkillMadeList == CanListSql

-----------------------------------------------------------------------------
(* Lists of projects. *)

(* listProjectsForIndex: projectAccessAllowedSql. Archived rows link to
   /projects/archived, not to the project page. *)
IndexListed == ProjectAccessAllowed
(* projects.server.ts listSharedProjects *)
SharedListed == ~sameWs /\ SharedProjectFound
(* project-membership.server.ts suggestProjects (includeArchived = false) *)
SuggestListed == ProjectAccessAllowed /\ ~archived
(* project-membership.server.ts listJoinedProjectsForDropdown: a
   project_members row, an unarchived project, and roles.ts
   projectActionAllowedSql with project.view *)
DropdownListed ==
    /\ joined /\ kind = "project" /\ ~archived
    /\ ProjectView
(* roles.ts projectActionAllowedSql with a manager action, on an unarchived
   project: access/roles.ts unarchivedProjectActionSql (settings and
   audience edits, deleting another poster's file, approving access), and
   project-lifecycle.server.ts loadProjectForManagement archiving a project
   that is not archived. Restore and delete of an archived project, and
   project.bots.manage, apply the same role in any archive state and are not
   in ProjectManage. *)
ProjectManage ==
    /\ kind = "project" /\ ~archived
    /\ ProjectRoleReaches("manager")
(* project-membership.server.ts accessibleProject: join, leave and the
   membership resource route, roles.ts projectActionAllowedSql with
   project.view on a project that is not archived. *)
Joinable ==
    /\ kind = "project" /\ ~archived
    /\ ProjectView

-----------------------------------------------------------------------------
(* Rules. Each is checked in every reachable state. *)

(* Whatever a list shows, the viewer can open. *)
WorkspaceListOpens == WorkspaceList => Open
SharedProjectFilesOpen == SharedProjectFiles => Open
ProjectFileCountOpens == ProjectFileCount => Open
ActivityFeedOpens == ActivityFeed => Open
ProjectActivityOpens == ProjectActivity => Open
SearchOpens == Search => Open
RecentOpens == Recent => Open
SkillMadeListOpens == SkillMadeList => Open

(* A list shows a link file outside the viewer's workspace only to its owner
   or a grantee: holding the link is not being sent it. *)
ListedLinkNeedsGrant ==
    ((ProjectPageFiles \/ ProjectFileCount \/ ProjectActivity \/ ActivityFeed
        \/ SkillMadeList)
        /\ vis = "link" /\ ~sameWs)
        => owner \/ (verified /\ shareGrant)

(* Search shows a link file outside the viewer's workspace only to its owner,
   a grantee, or a viewer who already opened it. *)
SearchLinkNeedsGrantOrView ==
    (Search /\ vis = "link" /\ ~sameWs)
        => owner \/ (verified /\ shareGrant) \/ recency

(* A viewer whose workspace access is revoked is listed a link file only
   through a grant or an active admin row, never by holding the link. *)
RevokedLinkListNeedsGrant ==
    (CanListSql /\ vis = "link" /\ Revoked)
        => (verified /\ shareGrant) \/ IsWorkspaceAdmin

(* A viewer whose access to the workspace is revoked has no project role and
   no grant there, so they open only a link file and no project page. *)
RevokedOpensOnlyLinks == (Open /\ Revoked) => vis = "link"
RevokedFindsNoProject == Revoked => ~ProjectOpen

(* Whatever the workspace lists show, search finds, unless archived. *)
WorkspaceListIsSearched ==
    (WorkspaceList /\ (kind # "project" \/ ~archived)) => Search

(* Opening a project-visibility file through the project agrees with the
   project page. *)
ProjectFileOpenMatchesProjectPage ==
    (vis = "project" /\ kind = "project" /\ ~archived /\ Open
        /\ ~owner /\ ~(verified /\ shareGrant))
        => ProjectAccessAllowed

(* Whatever the viewer can open in their own workspace, the workspace lists
   show, except a link file a revoked viewer opens only by holding the link. *)
WorkspaceOpenIsListed ==
    (sameWs /\ Open) => WorkspaceList \/ (Revoked /\ vis = "link")

(* Every project list links only to projects whose page opens, and every
   project whose page opens is on the projects page. *)
ProjectListsOpen ==
    /\ (IndexListed /\ ~archived) => ProjectOpen
    /\ SharedListed => ProjectOpen
    /\ SuggestListed => ProjectOpen
    /\ DropdownListed => ProjectOpen
    /\ Joinable => ProjectOpen
ProjectManageOpens == ProjectManage => ProjectOpen
ProjectOpenIsListed == ProjectOpen => (IndexListed \/ SharedListed)

(* A viewer from another workspace manages no project there, whatever role
   their audience entry names and whatever workspace_members row they hold
   there: they can view, not manage. *)
OutsideManagesNoProject == ProjectManage => sameWs

-----------------------------------------------------------------------------
(* Writes. Each changes one fact; UNCHANGED covers the rest. *)

Facts == <<vis, owner, sameWs, kind, baseVis, creator, archived, member,
           verified, shareGrant, projectGrant, suspended,
           expiry, linkSharing>>

(* Start from any valid set of facts. A project's creator joins it when it is
   created: project-lifecycle.server.ts createProjectContainer inserts the
   project and the creator's project_members row in one D1 batch. *)
Init ==
    /\ vis \in Visibilities /\ owner \in BOOLEAN /\ sameWs \in BOOLEAN
    /\ kind \in {"inbox", "project"} /\ baseVis \in {"workspace", "private"}
    /\ creator \in BOOLEAN /\ archived \in BOOLEAN /\ member \in Memberships
    /\ verified \in BOOLEAN
    /\ shareGrant \in BOOLEAN /\ projectGrant \in BOOLEAN
    /\ suspended \in BOOLEAN /\ expiry \in Expiries /\ linkSharing \in BOOLEAN
    /\ joined = (kind = "project" /\ creator)
    /\ recency = FALSE
    /\ Valid

ChangeVisibility == \E x \in Visibilities : vis' = x
    /\ UNCHANGED <<owner, sameWs, kind, baseVis, creator, archived, member,
                   verified, shareGrant, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
SuspendOrResumeLink == suspended' = ~suspended
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member,
                   verified, shareGrant, projectGrant, expiry,
                   linkSharing, joined, recency>>
(* Setting or reopening an expiry, or time passing it. *)
ChangeExpiry == \E x \in Expiries : expiry' = x
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member,
                   verified, shareGrant, projectGrant, suspended,
                   linkSharing, joined, recency>>
ToggleLinkSharing == linkSharing' = ~linkSharing
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member,
                   verified, shareGrant, projectGrant, suspended, expiry,
                   joined, recency>>
ChangeBaseVisibility == kind = "project"
    /\ baseVis' = (IF baseVis = "workspace" THEN "private" ELSE "workspace")
    /\ UNCHANGED <<vis, owner, sameWs, kind, creator, archived, member,
                   verified, shareGrant, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
ArchiveOrRestoreProject == kind = "project" /\ archived' = ~archived
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, member,
                   verified, shareGrant, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
ChangeAudience == kind = "project" /\ projectGrant' = ~projectGrant
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member,
                   verified, shareGrant, suspended, expiry,
                   linkSharing, joined, recency>>
(* Handing the artifact to another person, which moves the viewer in or out
   of shareables.owner_user_id: skill-transfer.server.ts transferSkill (a
   skill, to an active member who can open it; an inbox skill moves to the
   recipient's inbox, still an inbox) and team-management.server.ts
   transferRemovedMemberAssets (a removed member's files). The model lets
   every owner change happen, which the code narrows. *)
TransferOwnership == owner' = ~owner
    /\ UNCHANGED <<vis, sameWs, kind, baseVis, creator, archived, member,
                   verified, shareGrant, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
ChangeArtifactGrant == shareGrant' = ~shareGrant
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member,
                   verified, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
(* Removing, restoring, promoting or demoting the member. *)
ChangeMembership == \E m \in Memberships : member' = m /\ (sameWs => m # "none")
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived,
                   verified, shareGrant, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
(* Sign-in with a provider that does or does not assert a verified email. *)
ChangeEmailVerification == verified' = ~verified
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member,
                   shareGrant, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
(* project-membership.server.ts joinProject / leaveProject: both call
   accessibleProject first and return 'not-found' without it. *)
JoinProject == Joinable /\ ~joined /\ joined' = TRUE
    /\ UNCHANGED <<Facts, recency>>
LeaveProject == Joinable /\ joined /\ joined' = FALSE
    /\ UNCHANGED <<Facts, recency>>
(* views.server.ts records a shareable_viewer_recency row when the viewer
   opens the artifact page. *)
ViewArtifact == Open /\ ~recency /\ recency' = TRUE
    /\ UNCHANGED <<Facts, joined>>

Next ==
    \/ ChangeVisibility \/ SuspendOrResumeLink \/ ChangeExpiry \/ ToggleLinkSharing
    \/ ChangeBaseVisibility \/ ArchiveOrRestoreProject \/ ChangeAudience
    \/ TransferOwnership \/ ChangeArtifactGrant \/ ChangeMembership
    \/ ChangeEmailVerification \/ JoinProject \/ LeaveProject \/ ViewArtifact

Spec == Init /\ [][Next]_vars
=============================================================================
