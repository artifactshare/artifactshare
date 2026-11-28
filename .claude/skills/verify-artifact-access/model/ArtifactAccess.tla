---------------------------- MODULE ArtifactAccess ----------------------------
(***************************************************************************)
(* One signed-in viewer, one artifact (a shareables row), and the         *)
(* container it sits in, as stored in D1. Every variable is one database  *)
(* fact that a list or an open check reads. Each step is one write that   *)
(* the product makes to that fact. The rules compare, in every reachable  *)
(* state, what each list shows the viewer with what the viewer can open.  *)
(*                                                                         *)
(* Open (what the artifact page and the sandbox delivery allow):          *)
(*   apps/web/app/services/access.server.ts      viewerAccessAllowed      *)
(*   apps/web/app/modules/access/facts.ts        facts                    *)
(* Lists, one operator each (the code is quoted next to each):            *)
(*   WorkspaceList      projects.server.ts visibleShareableToViewer       *)
(*   SharedProjectFiles visible-shareables.ts visibleShareables         *)
(*   ProjectFileCount   visibleShareables, scope listedProject            *)
(*   ActivityFeed       events.server.ts, slice 'mine'                    *)
(*   ProjectActivity    visibleShareables, scope project                  *)
(*   Search             search-discovery.server.ts discoveryEligibility   *)
(*   Recent             home.server.ts recentShareableAccessPredicate     *)
(* Projects: projectAccessAllowed, findWorkspaceProject,                  *)
(*   findSharedProjectForViewer, listSharedProjects, suggestProjects,     *)
(*   listJoinedProjectsForDropdown, visibleProjectContainerToViewerSql.   *)
(*                                                                         *)
(* The artifact and its container are in the same workspace, the          *)
(* "artifact workspace". sameWs says whether the viewer's users.workspace_id *)
(* is that workspace. Every list caller that scopes by                     *)
(* shareables.workspace_id = user.workspaceId is written as sameWs /\ ... *)
(* Email matching (lowerEmail, grantMatchEmail) is one boolean per grant.  *)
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
    teamPlan,      \* workspaces.plan is in the team tier (planInTierSql ['team'])
    botStopped,    \* the viewer is a bot with bot_stopped_at set
    verified,      \* users.email_verified = 1
    shareGrant,    \* a shareable_grants row for the viewer's email
    projectGrant,  \* a project_share_defaults row for the viewer's email (the audience)
    suspended,     \* shareables.link_suspended_at IS NOT NULL
    expiry,        \* shareables.link_expires_at (see Expiries)
    linkSharing,   \* workspaces.link_sharing_enabled = 1
    joined,        \* a project_members row for the viewer
    recency        \* a shareable_viewer_recency row for the viewer

vars == <<vis, owner, sameWs, kind, baseVis, creator, archived, member,
          teamPlan, botStopped, verified, shareGrant, projectGrant, suspended,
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
    /\ member \in Memberships /\ teamPlan \in BOOLEAN /\ botStopped \in BOOLEAN
    /\ verified \in BOOLEAN /\ shareGrant \in BOOLEAN /\ projectGrant \in BOOLEAN
    /\ suspended \in BOOLEAN /\ expiry \in Expiries /\ linkSharing \in BOOLEAN
    /\ joined \in BOOLEAN /\ recency \in BOOLEAN
    /\ Valid

-----------------------------------------------------------------------------
(* Shared pieces, each one function in the code. *)

(* modules/access/facts.ts activeLinkExpiry *)
ActiveLinkExpiry(e) == e \in {"none", "future", "futureFrac"}

(* modules/access/facts.ts workspaceAccessRevokedSql / isWorkspaceAccessRevoked:
   a removed member, or a stopped bot. *)
Revoked == member = "removed" \/ botStopped

(* EXISTS workspace_members ... status = 'active' AND role IN ('owner','admin')
   AND planInTierSql(plan, ['team']), in the artifact workspace. *)
ActiveAdminRow == member = "admin" /\ teamPlan

(* projects.server.ts shareableLinkAccessToViewer *)
ListLinkAccess ==
    /\ vis = "link"
    /\ ~suspended                          \* link_suspended_at IS NULL
    /\ linkSharing                         \* link_sharing_enabled = 1
    /\ ActiveLinkExpiry(expiry)            \* activeLinkExpiry(now)

-----------------------------------------------------------------------------
(* Opening the artifact. facts.ts facts -> access.server.ts viewerAccessAllowed *)

(* facts: anonymous_link_allowed *)
AnonymousLinkAllowed ==
    vis = "link" /\ ~suspended /\ ActiveLinkExpiry(expiry) /\ linkSharing
(* facts: is_team_admin also requires access_viewer.workspace_id = shareables.workspace_id *)
IsTeamAdmin == sameWs /\ ActiveAdminRow
(* projectAccessFactSelections: access_is_project_creator also requires
   access_viewer.workspace_id = the container's workspace_id *)
IsProjectCreator == kind = "project" /\ creator /\ sameWs
IsProjectAdmin == kind = "project" /\ sameWs /\ ActiveAdminRow

(* canOpenSql passes TRUE for the link holder; canListSql passes the viewer's
   home workspace being the artifact workspace. *)
OpenWith(linkHolder) ==
    \/ vis = "link" /\ AnonymousLinkAllowed /\ linkHolder
    \/ owner /\ ~Revoked
    \/ vis = "link" /\ IsTeamAdmin
    \/ vis = "workspace" /\ sameWs /\ ~Revoked
    \/ vis = "project" /\ kind = "project" /\
         \/ ~Revoked /\ baseVis = "workspace" /\ sameWs
         \/ IsProjectCreator /\ ~Revoked
         \/ IsProjectAdmin
         \/ verified /\ projectGrant
    \/ verified /\ shareGrant
Open == OpenWith(TRUE)

-----------------------------------------------------------------------------
(* Lists of artifacts. *)

(* projects.server.ts visibleShareableToViewer, under the caller's
   shareables.workspace_id = user.workspaceId (home, CLI list and resolve,
   MCP, activity feed 'all'). *)
WorkspaceListPredicate ==
    \/ ListLinkAccess
    \/ vis = "workspace" /\ ~Revoked
    \/ owner /\ ~Revoked
    \/ shareGrant /\ verified                                  \* grantMatchEmail(viewer)
    \/ vis = "project" /\                                      \* workspaceScopedProjectVisibility
         \/ kind = "project" /\
              \/ ~Revoked /\ baseVis = "workspace"
              \/ ~Revoked /\ creator
              \/ ActiveAdminRow
         \/ projectGrant /\ verified
    \/ vis = "link" /\ ActiveAdminRow
WorkspaceList == sameWs /\ WorkspaceListPredicate

(* Project lookups. modules/access/facts.ts projectAccessAllowed / projectAccessAllowedSql *)
ProjectAccessAllowed ==
    /\ kind = "project"
    /\ IF sameWs
         THEN \/ ~Revoked /\ (baseVis = "workspace" \/ creator)
              \/ IsProjectAdmin
              \/ verified /\ projectGrant
         ELSE ~archived /\ verified /\ projectGrant
(* projects.server.ts findWorkspaceProject (projectSummaryQuery, archived = false) *)
WorkspaceProjectFound == sameWs /\ kind = "project" /\ ~archived /\ ProjectAccessAllowed
(* projects.server.ts findSharedProjectForViewer (sharedProjectSummaryQuery) *)
SharedProjectFound == kind = "project" /\ ~archived /\ verified /\ projectGrant
(* projects.$id.tsx loader: findWorkspaceProject, else findSharedProjectForViewer, else 404 *)
ProjectOpen == WorkspaceProjectFound \/ SharedProjectFound

(* modules/access/facts.ts canOpenSql. can-open-sql.test.ts shows it decides
   every enumerated row the way viewerAccessAllowed does. *)
CanOpenSql == Open
(* modules/access/facts.ts canListSql: a link holder outside the artifact
   workspace is not listed. *)
CanListSql == OpenWith(sameWs)

(* modules/access/visible-shareables.ts visibleShareables: canListSql in the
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

(* events.server.ts listFeedEvents slice 'mine', outside the viewer's workspace:
   visibleSharedProjectShareableToViewerSql. A 'project' artifact needs a
   current audience entry: the project_members row stays after the viewer
   leaves the audience, so it is not enough. *)
SharedVisible ==
    \/ vis = "project" /\ verified /\ projectGrant
    \/ shareGrant /\ verified

(* events.server.ts listFeedEvents, slice 'mine': the scope
   (shareables.workspace_id = user.workspaceId OR a project_members row), then
   visibleShareableToViewerSql in the workspace, and outside it
   (mineFeedVisibleSql) a project_members row AND either
   visibleSharedProjectShareableToViewerSql, which asks a 'project' artifact
   for a current audience entry, or the viewer's own artifact. *)
ActivityFeed ==
    /\ sameWs \/ joined
    /\ \/ sameWs /\ WorkspaceListPredicate
       \/ ~sameWs /\ joined /\ (SharedVisible \/ (owner /\ ~Revoked))

(* events.server.ts listFeedEvents slice 'project' and listProjectViewRanking
   take the ProjectAccess and read visibleShareables. *)
ProjectActivity == ProjectPageFiles

(* search-discovery.server.ts discoveryEligibility, with the
   includeArchived = false filter (c.kind IS NOT 'project' OR c.archived_at IS NULL). *)
Search ==
    /\ kind # "project" \/ ~archived
    /\ \/ owner /\ ~Revoked
       \/ shareGrant /\ verified
       \/ vis = "workspace" /\ sameWs /\ ~Revoked
       \/ vis = "project" /\ kind = "project" /\
            \/ projectGrant /\ verified
            \/ baseVis = "workspace" /\ sameWs /\ ~Revoked
            \/ creator /\ sameWs /\ ~Revoked /\ joined
       \/ vis = "link" /\ ~suspended /\ ActiveLinkExpiry(expiry)
            /\ recency /\ linkSharing

(* home.server.ts recentShareableAccessPredicate (recent page, home recents,
   search palette). The callers join shareable_viewer_recency, so a row is needed. *)
ArchivedContainer == kind = "project" /\ archived
Recent ==
    /\ recency
    /\ \/ owner /\ ~Revoked
       \/ shareGrant /\ verified                                     \* direct
       \/ sameWs /\ WorkspaceListPredicate /\                        \* sameWorkspaceAccess
            \/ vis = "workspace" /\ ~ArchivedContainer
            \/ vis = "private"
            \/ ListLinkAccess
            \/ vis = "project" /\ ~ArchivedContainer
       \/ ~sameWs /\                                                 \* crossProject / activeLink
            \/ ~ArchivedContainer /\ vis = "project" /\ projectGrant /\ verified
            \/ ListLinkAccess

-----------------------------------------------------------------------------
(* Lists of projects. *)

(* listProjectsForIndex: projectAccessAllowedSql. Archived rows link to
   /projects/archived, not to the project page. *)
IndexListed == ProjectAccessAllowed
(* projects.server.ts listSharedProjects *)
SharedListed == ~sameWs /\ SharedProjectFound
(* project-membership.server.ts suggestProjects (includeArchived = false) *)
SuggestListed == ProjectAccessAllowed /\ ~archived
(* project-membership.server.ts listJoinedProjectsForDropdown *)
DropdownListed ==
    /\ joined /\ kind = "project" /\ ~archived
    /\ \/ sameWs /\
            \/ ~Revoked /\ (baseVis = "workspace" \/ creator)
            \/ projectGrant /\ verified
            \/ ActiveAdminRow
       \/ ~sameWs /\ projectGrant /\ verified
(* project-membership.server.ts visibleProjectContainerToViewerSql: join and
   leave (accessibleProject) and the membership resource route. *)
(* projects.server.ts projectContainerEditAuthoritySql, the creator and
   manager branches: archive, audience edits and deleting another poster's
   file. A manager is an audience entry with the manager role. *)
ProjectManage ==
    /\ kind = "project" /\ ~archived
    /\ \/ creator /\ sameWs /\ ~Revoked
       \/ verified /\ projectGrant
Joinable ==
    /\ kind = "project" /\ ~archived
    /\ \/ sameWs /\
            \/ ~Revoked /\ (baseVis = "workspace" \/ creator)
            \/ projectGrant /\ verified
            \/ ActiveAdminRow
       \/ ~sameWs /\ projectGrant /\ verified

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

(* A project list shows a link file outside the viewer's workspace only to its
   owner or a grantee: holding the link is not being sent it. *)
ListedLinkNeedsGrant ==
    ((ProjectPageFiles \/ ProjectFileCount) /\ vis = "link" /\ ~sameWs)
        => owner \/ (verified /\ shareGrant)

(* Opening a project-visibility file through the project agrees with the
   project page. *)
ProjectFileOpenMatchesProjectPage ==
    (vis = "project" /\ kind = "project" /\ ~archived /\ Open
        /\ ~owner /\ ~(verified /\ shareGrant))
        => ProjectAccessAllowed

(* Whatever the viewer can open in their own workspace, the workspace lists show. *)
WorkspaceOpenIsListed == (sameWs /\ Open) => WorkspaceList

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

-----------------------------------------------------------------------------
(* Writes. Each changes one fact; UNCHANGED covers the rest. *)

Facts == <<vis, owner, sameWs, kind, baseVis, creator, archived, member,
           teamPlan, botStopped, verified, shareGrant, projectGrant, suspended,
           expiry, linkSharing>>

(* Start from any valid set of facts. A project's creator joins it when it is
   created (projects.server.ts insertCreatorMembershipOrRollback). *)
Init ==
    /\ vis \in Visibilities /\ owner \in BOOLEAN /\ sameWs \in BOOLEAN
    /\ kind \in {"inbox", "project"} /\ baseVis \in {"workspace", "private"}
    /\ creator \in BOOLEAN /\ archived \in BOOLEAN /\ member \in Memberships
    /\ teamPlan \in BOOLEAN /\ botStopped \in BOOLEAN /\ verified \in BOOLEAN
    /\ shareGrant \in BOOLEAN /\ projectGrant \in BOOLEAN
    /\ suspended \in BOOLEAN /\ expiry \in Expiries /\ linkSharing \in BOOLEAN
    /\ joined = (kind = "project" /\ creator)
    /\ recency = FALSE
    /\ Valid

ChangeVisibility == \E x \in Visibilities : vis' = x
    /\ UNCHANGED <<owner, sameWs, kind, baseVis, creator, archived, member, teamPlan,
                   botStopped, verified, shareGrant, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
SuspendOrResumeLink == suspended' = ~suspended
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member, teamPlan,
                   botStopped, verified, shareGrant, projectGrant, expiry,
                   linkSharing, joined, recency>>
(* Setting or reopening an expiry, or time passing it. *)
ChangeExpiry == \E x \in Expiries : expiry' = x
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member, teamPlan,
                   botStopped, verified, shareGrant, projectGrant, suspended,
                   linkSharing, joined, recency>>
ToggleLinkSharing == linkSharing' = ~linkSharing
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member, teamPlan,
                   botStopped, verified, shareGrant, projectGrant, suspended, expiry,
                   joined, recency>>
ChangeBaseVisibility == kind = "project"
    /\ baseVis' = (IF baseVis = "workspace" THEN "private" ELSE "workspace")
    /\ UNCHANGED <<vis, owner, sameWs, kind, creator, archived, member, teamPlan,
                   botStopped, verified, shareGrant, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
ArchiveOrRestoreProject == kind = "project" /\ archived' = ~archived
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, member, teamPlan,
                   botStopped, verified, shareGrant, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
ChangeAudience == kind = "project" /\ projectGrant' = ~projectGrant
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member, teamPlan,
                   botStopped, verified, shareGrant, suspended, expiry,
                   linkSharing, joined, recency>>
ChangeArtifactGrant == shareGrant' = ~shareGrant
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member, teamPlan,
                   botStopped, verified, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
(* Removing, restoring, promoting or demoting the member. *)
ChangeMembership == \E m \in Memberships : member' = m /\ (sameWs => m # "none")
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, teamPlan,
                   botStopped, verified, shareGrant, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
ChangePlan == teamPlan' = ~teamPlan
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member,
                   botStopped, verified, shareGrant, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
StopOrRestartBot == botStopped' = ~botStopped
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member, teamPlan,
                   verified, shareGrant, projectGrant, suspended, expiry,
                   linkSharing, joined, recency>>
(* Sign-in with a provider that does or does not assert a verified email. *)
ChangeEmailVerification == verified' = ~verified
    /\ UNCHANGED <<vis, owner, sameWs, kind, baseVis, creator, archived, member, teamPlan,
                   botStopped, shareGrant, projectGrant, suspended, expiry,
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
    \/ ChangeArtifactGrant \/ ChangeMembership \/ ChangePlan \/ StopOrRestartBot
    \/ ChangeEmailVerification \/ JoinProject \/ LeaveProject \/ ViewArtifact

Spec == Init /\ [][Next]_vars
=============================================================================
