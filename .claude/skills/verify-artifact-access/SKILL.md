---
name: verify-artifact-access
description: Model-check with TLA+ (TLC) that the artifact and project lists show a viewer only what that viewer can open, and that lists keep up with project audience, link suspension, link expiry, archive, and membership changes. Use after a change to an access predicate in apps/web/app/modules/access (facts.ts, roles.ts, open-shareable.ts, visible-shareables.ts), projects.server.ts, project-membership.server.ts, events.server.ts, search-discovery.server.ts, or home.server.ts, and when a list and the artifact page disagree.
---

# Verify artifact access

A viewer meets an artifact in many lists: the home and project pages, the CLI and MCP, the activity feed, search, recents, and project counts. Opening one artifact goes through `openShareable` in `modules/access`, which decides with `viewerAccessAllowed`. Each list starts from `visibleShareables` and reads an SQL copy of that decision (`canOpenSql` or `canListSql`), so a change to one copy, or a fact that a list keeps after access ends (a `project_members` row, a `shareable_viewer_recency` row), makes a list and the artifact page disagree. That happened with link expiry before. Unit tests cover the cases someone wrote down. This check is a TLA+ model of the facts these decisions read and the writes that change them, and TLC tries every combination of facts and every order of writes within the scope below.

## The rules

Each rule is an INVARIANT in `model/ArtifactAccess.tla`. "Open" means `viewerAccessAllowed` on the facts that `facts` loads, which is the decision `openShareable` returns.

| Rule | Plain sentence | Harm if broken |
| --- | --- | --- |
| `WorkspaceListOpens` | An artifact that `visibleShareables` with scope `workspace` lists opens for the viewer. | Titles and owners of artifacts the viewer may not see appear in the home, files page, activity feed, CLI resolve, and MCP lists. |
| `WorkspaceOpenIsListed` | An artifact in the viewer's workspace that the viewer can open is in those lists, except a link file a revoked viewer opens only by holding the link. | A live artifact disappears from lists, as a live link with an unusual expiry format did. |
| `SharedProjectFilesOpen` | Each file on a project page opened by an audience member from another workspace opens for them. | The shared project page leaks files outside the audience's reach. |
| `ProjectFileCountOpens` | The file count on the projects page counts only files that open for the viewer. | The count reveals that hidden files exist. |
| `ActivityFeedOpens` | Each artifact in the activity feed (`listFeedEvents`, slice `mine`) opens for the viewer. | The feed shows titles, and comment text, of artifacts the viewer may not see. |
| `ProjectActivityOpens` | Each artifact in a project page's activity and view ranking (`listFeedEvents` slice `project`, `listProjectViewRanking`) opens for the viewer. | The project page shows titles, comment text and view counts of files the viewer may not open, including an outside audience member seeing the host workspace's own files. |
| `SearchOpens` | Each artifact that search (scope `discoverable`) returns opens for the viewer. | Search shows hidden artifacts. |
| `SearchLinkNeedsGrantOrView` | Search finds a link file outside the viewer's workspace only for its owner, a grantee, or a viewer with a recency row. | Search hands out the URLs of every live link file the viewer could open by URL. |
| `RevokedLinkListNeedsGrant` | A viewer whose workspace access is revoked is listed a link file only through a grant or an active admin row. | A removed member keeps finding every live link file of the workspace. |
| `RevokedOpensOnlyLinks` | A viewer whose workspace access is revoked opens only link files there. A project audience entry or a grant no longer lets them in. | A removed member keeps reading the workspace's private and project files through an old grant or audience entry. |
| `RevokedFindsNoProject` | A viewer whose workspace access is revoked finds no project page there. | A removed member keeps the shared project page with its name, audience and file count. |
| `WorkspaceListIsSearched` | Every unarchived file the workspace lists show is found by search. | A file the files page shows cannot be searched. |
| `RecentOpens` | Each artifact in recents and the search palette (scope `viewed` and `recentShownSql`) opens for the viewer. | Recents show a live row (current title, owner, version and unread counts) for an artifact the viewer may not open, and the search palette matches its current title. |
| `SkillMadeListOpens` | Each file in a skill's made list (`skillCatalogDetail` `made` and `madeCount`, scope `everywhere`) opens for the viewer. | The skill page and `artifactshare skill show` give titles, makers and a count of files the viewer may not open. |
| `ListedLinkNeedsGrant` | A project list or count, the project activity, the activity feed, or a skill's made list shows a link file to a viewer from another workspace only when they own it or were sent it. | Holding a link is not being sent it: the list would hand out the URLs of every live link file in a shared project. |
| `ProjectFileOpenMatchesProjectPage` | A project-visibility file that opens through its project opens only for a viewer whose project page opens. | Someone the project page refuses, such as a removed member or an unverified address in the audience, opens its files. |
| `ProjectListsOpen` | Every unarchived project on the projects page, the shared list, the suggestions, the joined dropdown, and every project the viewer may join or leave has a project page that opens. | Project names leak, or links lead to 404. |
| `OutsideManagesNoProject` | A viewer from another workspace manages no project there, whatever role their audience entry names and whatever `workspace_members` row they hold there. They can view, not manage. | Someone outside the workspace edits a project's audience, archives it, or deletes another poster's file, as outside managers could while external posting existed. |
| `ProjectManageOpens` | A project the viewer may manage (archive, edit the audience, delete another poster's file) has a project page that opens for them. | Someone the project page refuses changes the project's audience or deletes its files. |
| `ProjectOpenIsListed` | Every project whose page opens is on the projects page. | A project the viewer can use cannot be found. |

`TypeOK` holds the facts to the combinations the schema and product allow.

## When to use

Run the check when a change touches any of these. The model describes them as of the sync commit below. All paths are under `apps/web/app/`. `COVERS` in `check.mjs` lists these files and adds every file that imports an access decision (`visibleShareables`, `canListSql`, `canOpenSql`, `userCanOpenShareableSql`, `viewerAccessAllowed`, the role table's `projectActionAllowedSql`, `projectRoleRankSql` and `projectActionReaches`, and the other predicates above) from `~/modules/access`, and every file that imports the skill list scopes `visibleSkills` or `visibleTo` from `services/skill/skill-default-chain.server.ts`. CI runs this check on a pull request that changes one of them, the model, `check.mjs`, or `scripts/lib/tlc-check.mjs`, and in every merge group.

| Code | Model operators |
| --- | --- |
| `modules/access/roles.ts` `projectRoleReaches`, the one project role ladder, as `projectActionAllowedSql` builds it for one action's role and `projectRoleRankSql` for each role: the `inWorkspace`, `workspaceProject`, `creator`, `audience`, `workspaceAdmin` and `active` rungs, for `project.view` and the manager actions | `ProjectRoleRung`, `ProjectRoleReaches`, `ProjectView` |
| `modules/access/facts.ts` `viewerAccessAllowed` and `facts`; `modules/access/open-shareable.ts` `openShareable`, which every single-artifact read calls (the artifact page, downloads, versions, comments, embeds, previews, access requests, Slack unfurls, and the sandbox Worker). The project branch reads the loaded `projectRole` (`projectRoleRankSql`) with `project.view`; no decision reads the loaded `isProjectCreator`, `isProjectAdmin` or `hasProjectGrant` | `Open`, `AnonymousLinkAllowed`, `IsWorkspaceAdmin` |
| `modules/access/facts.ts` `activeLinkExpiry` | `ActiveLinkExpiry` |
| `modules/access/revocation.ts` `workspaceAccessRevokedSql`; `modules/access/facts.ts` `isWorkspaceAccessRevoked`: the removed-member clause. The stopped-bot clause never holds for the model's viewer, who is a person | `Revoked` |
| `modules/access/facts.ts` `projectAccessAllowed`, `projectAccessAllowedSql`, which read `project.view` from `modules/access/roles.ts` (`projectActionAllowedSql`, and `projectRoleRankSql` for the loaded facts) | `ProjectAccessAllowed` |
| `modules/access/facts.ts` `anonymousLinkAllowedSql` | `AnonymousLinkAllowed` |
| `modules/access/visible-shareables.ts` `visibleFiles` (`visibleShareables` without skills, which every file list below starts from) with scope `workspace`: `services/home/home.server.ts` `artifactSelectQuery`, `routes/_home/_protected/files.tsx` `loader`, `services/cli/cli-resolve.server.ts` `artifactCandidates` and `versionCandidates`, `services/events.server.ts` `listFeedEvents` slice `all`. Scope `everywhere`: `services/mcp/artifact-resource.server.ts` `list` and the own files of `services/search/search-palette.server.ts` `searchPalette`, each with its own narrowing | `WorkspaceList` |
| same file, `projectSummaryQuery` via `findWorkspaceProject`, and `sharedProjectSummaryQuery` via `findSharedProjectForViewer` and `listSharedProjects`, which reads `project.view` from `modules/access/roles.ts` | `WorkspaceProjectFound`, `SharedProjectFound`, `SharedListed` |
| `modules/access/facts.ts` `canOpenSql` (equal to `viewerAccessAllowed` on every row of `can-open-sql.test.ts`), whose project branch is `projectActionAllowedSql` with `project.view`, and `userCanOpenShareableSql`, the same predicate keyed on a `users` row (checked against `canOpenSql` on a sample of viewers in the same test) | `CanOpenSql` |
| same file, `canListSql`: `canOpenSql` with the link holder branch limited to the artifact workspace and to viewers whose access is not revoked | `CanListSql` |
| `modules/access/roles.ts` `projectActionAllowedSql` with a manager action, as `modules/access/roles.ts` `unarchivedProjectActionSql` applies it to unarchived projects (settings and audience edits, deleting another poster's file, approving access) and `modules/organize/project-lifecycle.server.ts` `loadProjectForManagement` applies it to archiving | `ProjectManage` |
| `visibleFiles` with scope `project`, and the `ProjectAccess` from `modules/organize/projects.server.ts` `findProjectPage`: `routes/_protected/projects.$id.tsx` `loader` and `loadSharedProject`, `routes/_protected/+lib/project-subpage.server.ts` `projectFileRowsQuery`, `modules/organize/project-pins.server.ts` `listProjectPins`, `services/cli/cli-artifacts.server.ts` `listCliArtifacts` with a project | `ProjectOpen`, `ProjectPageFiles`, `SharedProjectFiles` |
| `visibleFiles` with scope `listedProject`: the file and new counts of `modules/organize/project-membership.server.ts` `listProjectsForIndex` and `listJoinedProjectsForDropdown`, and of `modules/organize/projects.server.ts` `listWorkspaceProjects` and `listSharedProjects` | `IndexListed`, `ProjectFileCount` |
| same file, `suggestProjects`, `listJoinedProjectsForDropdown`, `accessibleProject` | `SuggestListed`, `DropdownListed`, `Joinable` |
| same file, `joinProject`, `leaveProject` | `JoinProject`, `LeaveProject` |
| `modules/organize/project-lifecycle.server.ts` `createProjectContainer`, which inserts the project and the creator's `project_members` row in one D1 batch. Its replay of an earlier create returns the project only while it is unarchived in the creator's workspace and `projectAccessAllowedSql` holds for them (`activeProjectExists`) | `Init` (`joined`), `WorkspaceProjectFound` |
| `services/events.server.ts` `listFeedEvents`, slice `mine` (`FEED_SLICES`, `feedScope`, `readFeedBatch`) and its recounts: `visibleFiles` with scope `everywhere` under the scope filter `mineScopeSql` (`readActivityRows`) or `projectShareConcernsViewerSql` (`readProjectShareRows`, the files shared with a project after they were made), which `readAddRunCandidates` also reads; `readOwnedViewEvents` and `readVersionRunCandidates` read scope `workspace` | `ActivityFeed` |
| same file, `listFeedEvents` slice `project` and `listProjectViewRanking`, which take the `ProjectAccess` and read `visibleFiles` | `ProjectActivity` |
| `visibleFiles` with scope `discoverable` (`canListSql`, or scope `viewed`): `services/search/search-discovery.server.ts` `discoveryQuery` with its `includeArchived` filter, `services/search/search.server.ts` `metadata` and `searchGroup`, `services/search/search-logs.server.ts`, and the grants of `services/search/search-visibility.server.ts` `searchVisibilitySources`. The index prefilter `services/search-index/visibility.ts` `visibilityPredicate`, whose project clause is `projectActionReaches` with `project.view`, is checked against it by the search-lists unit test, not by the model | `Search` |
| `services/home/home.server.ts` `recentShareableAccessPredicate` and `recentShownSql`, the home recents through `viewedShareables`, and the recents of `services/search/search-palette.server.ts` `searchPalette` through `visibleFiles`: scope `viewed` (`modules/access/visible-shareables.ts`) | `Recent` |
| `services/viewer/views.server.ts` `recordViewerRecency` (a row when the viewer opens the page) | `ViewArtifact` |
| Skills (`skills` flag), all under `services/skill/`. Scope `workspace`: `skill-default-chain.server.ts` `visibleSkills`, behind `skillDefaultChain` (the project page's `loadProjectDefaultSkill`, the CLI default chain, `skill-read.server.ts` `skillToFollow`) and `skillDefaultsByProject`, `skill-catalog.server.ts` `skillCatalog` and `skillCatalogDetail` (the skill page loads it first), `skill-existing.server.ts` `skillsAtPlaces`, `skill-read.server.ts` `readableSkillManifests` (the MCP skills extension) and `versionSkillLabels` (through `catalogSkillTitles`; official starter labels need no access), `skill-page.server.ts` `skillFileView` (with `readSkillFile`), and `skill-official.server.ts` `officialIdsAmong` and `findOfficialSkill` (behind `ensureOfficialSkill` and `resolveSkillId`); also `skill-read.server.ts` `skillByName` and `skillCandidates`, `skill-defaults.server.ts` `projectSkillChoices` and `projectDefaultSkills` (the CLI and MCP project lists), and `workspace-skill-settings.server.ts` `workspaceSkillChoices`. `openShareable`: `skill-read.server.ts` `loadSkill` (behind `getSkill`, `readSkillFile`, `openSkillScript`, `chooseSkill`, `skillToFollow` and `skillEntrypointText`; `getSkill` and `skillByName` turn an official skill's id or name into the workspace copy with `ensureOfficialSkill` first) and `artifactSkillContext`, `skill-defaults.server.ts` `openWorkspaceSkill`, and `skill-page.server.ts` `skillPageDetails` (copying, and the owner's settings); `userCanOpenShareableSql` names the source of `skill-page.server.ts` `skillPageDetails` `copiedFrom`. `projectActionAllowedSql` with `project.view`: the project lookups of `skill-default-chain.server.ts` `projectDefault` and `skillDefaultsByProject` (unarchived only), the audience project name in `skill-catalog.server.ts` `loadCatalog`, `skill-page.server.ts` `skillPageDetails` (`defaultFor`, unarchived only), and `skill-defaults.server.ts` `projectEditAccess` | `WorkspaceList`, `Open`, `CanOpenSql`, `ProjectView` |
| `services/skill/skill-catalog.server.ts` `madeVersions`, behind `madeArtifacts` (the files a skill made, on the skill page and in the CLI skill details) and `madeCounts`: `visibleShareables` with scope `everywhere` through `skill-default-chain.server.ts` `visibleTo` | `SkillMadeList` |
| `services/skill/skill-transfer.server.ts` `transferSkill` and `modules/membership/team-management.server.ts` `transferRemovedMemberAssets`, the writes to `shareables.owner_user_id` | `TransferOwnership` |

**Sync commit: `e426b4a7994d6f0b313bb09130b221d55195dea6`.** Every change to covered code up to this commit was read against its operator. To see whether covered code moved since then:

```sh
git diff --stat e426b4a7994d6f0b313bb09130b221d55195dea6 -- $(node -e "import('./.claude/skills/verify-artifact-access/check.mjs').then((m) => console.log(m.COVERS.join(' ')))")
```

These files are large, so a diff there does not always touch a covered function. Read the diff of each covered function against its operator before you trust a pass. A pass on a model that no longer matches the code proves nothing.

## Run

From the repository root:

```sh
pnpm check:access-model
```

It needs Java 11 or later and `curl` on PATH. The runner is `scripts/lib/tlc-check.mjs`; `check.mjs` records what each check should do. The first run downloads `tla2tools.jar` v1.7.4, checks its SHA-256, and caches it in `~/.cache/artifactshare/`. A run takes about 50 seconds on 4 cores. Pass `--keep` (`node .claude/skills/verify-artifact-access/check.mjs --keep`) to keep the TLC output folders.

The command runs three kinds of check and prints one line each:

1. **baseline**: one full exploration with every rule that should hold. Expect `ok ... pass`.
2. **known finding**: each rule in `KNOWN_FINDINGS` in `check.mjs`, which the current code breaks. Expect `ok ... violated` with the recorded path.
3. **mutation**: each entry in `MUTATIONS` is a broken copy of one guard in the code, written as a text change to the model. Expect `ok ... violated` on the rule that guards it. This shows that each rule can still fail.

It ends with `All checks behaved as recorded.` and exit code 0, or names each check that did not, with the path TLC found and its output file, and exits 1.

## Read a result

Read every TLC result with the pstack `/statechart` skill. Give it `model/ArtifactAccess.tla`, the config, and `model/statechart-view.mjs` as the view. The model has more states than a chart can show, so the report gives the shortest path to each broken rule in the viewer's words. It reports the first broken rule and stops checking the rest, so to read a second finding, list only that rule under INVARIANTS in a scratch copy of the config.

Then decide whether the path is a real bug or a modeling error. Replay it against the code as a test on SQLite: `createMigratedInMemoryDb` from `~/test/sqlite-fixture` gives a migrated database. Insert the facts of the path's first state as rows, run each step through the service the coverage table names (or the row write it makes), and compare the list function with `viewerAccessAllowed(await facts(db, { shareableId, viewerUserId, now }))`. `vi.mock('cloudflare:workers', () => ({ env: {} }))` is needed before the service imports. `modules/organize/project-audience-removal.server.test.ts` replays the findings below this way.

If the code does what the path says, it is a real bug: report it with that test, and add it to `KNOWN_FINDINGS` only if the user decides not to fix it now. If the code does not, the model is wrong: fix the model so it matches the code. Never weaken a rule or remove a step to make a check pass.

## Update the model for an intended change

1. Find the operators that the changed functions map to in the table above.
2. Each operator copies one SQL predicate or one TypeScript decision. Copy the guards clause by clause, in the code's order, not a summary of them, and keep the code comment next to a guard that has one. A caller's scope, such as `shareables.workspace_id = user.workspaceId`, becomes `sameWs` in the operator. A project decision that reads the role table calls `ProjectRoleReaches` or `ProjectView`, as the code calls `projectActionAllowedSql`; change a rung in `ProjectRoleRung`, not a copy at a call site.
3. A new fact a decision reads becomes a variable with a write action that changes it. A new list becomes an operator and a `...Opens` rule.
4. If a guard text that a mutation targets changed, update its `find` and `replace` in `MUTATIONS`. The run refuses a mutation whose text is missing. If you add a guard that a rule depends on, add a mutation for it and confirm it breaks that rule.
5. If you add a rule, add it to the INVARIANTS in `model/ArtifactAccess.cfg`, add a row to the rules table, and show it failing on a mutation.
6. Run `pnpm check:access-model` until it reports `All checks behaved as recorded.`
7. Move the sync commit in this file to the commit you checked, only after you confirm that the model describes every covered function at that commit. Update the coverage table if functions were renamed or moved.

## Scope

Verified: every reachable combination of the facts below for one signed-in person, one artifact, and its container, and every order of the writes that change them: visibility (private, workspace, project, link), owner, inbox or project container, project base visibility, project creator, archive, workspace membership (none, member, owner or admin, removed), email verification, artifact grant, project audience, link suspension, link expiry, workspace link sharing, a `project_members` row, and a `shareable_viewer_recency` row. Viewers in the artifact workspace and from another workspace are both covered. About 237,000 states.

Assumed:

- The artifact and its container are in one workspace. A project's creator may live in another workspace, and `creator` stays independent of `sameWs`.
- Email matching is exact. `lowerEmail`, `grantMatchEmail`, and the session's `emailVerified` against the database's `email_verified` are one boolean each.
- Link expiry is one of four classes, read by `activeLinkExpiry`. The string formats behind them are not in the model. Each list, `facts`, and `checkAnonymousLinkAccess` (`modules/access/link-access.ts`) read expiry with `activeLinkExpiry`, so every open, anonymous ones included, decides with it. The search index prefilter builds its expiry clause from the same `linkExpiryShape` (`lib/link-expiry-sql.ts`).
- Every list in the coverage table starts from `visibleShareables`, so the workspace check lives inside `canListSql` and the scope. The session's `workspaceId` that scope `workspace` and the feed's `mineScopeSql` take is the viewer's `users.workspace_id`.
- The model's artifact is a file. The file lists (home, the files page, project pages and counts, pins, the activity feed, search, recents, the CLI, MCP and Slack lists) start from `visibleFiles`, which is `visibleShareables` without skills (`artifact_kind = 'skill'`), and `viewedShareables` leaves skills out of recents. Only the skill services list skills, and the artifact page sends a viewer who can open a skill to its skill page (`routes/a.$id/+loader.server.ts`). Leaving a kind out of a list can hide an artifact but never show one, so the `...Opens` rules hold for skills too; `WorkspaceOpenIsListed` and `WorkspaceListIsSearched` are about files. A skill is never shared by link (migration 0168 and its triggers).
- The viewer's own `users.workspace_id` is what `sameWs` means, not a `workspace_members` row. An active `workspace_members` row outside the holder's own workspace can still exist: `reserveContributorSlot` wrote one in the host workspace when someone from another workspace posted into a shared project, before external posting was removed. `events.server.test.ts` covers that viewer.
- Audience entries have no role in the model. Every verified audience entry reaches the manager role, so `ProjectManage` holds in more states than the code, which can only make `ProjectManageOpens` and `OutsideManagesNoProject` stricter. `project.view` reads no audience role.

Left out:

- Anonymous viewers (they open only through `AnonymousLinkAllowed`), agent credential scopes (`agentReadableShareableSql` and scope `agent`), publisher and installed-app credentials (`modules/access/publisher.ts`), which reach only files their app made for its owner, bot-specific grants, the owner's own list (scope `owned`), and Slack project channel posts (scope `projectChannel`).
- Bot viewers. The browser session, API tokens, and MCP identities refuse a bot user (`services/auth/auth.server.ts`, `middleware/auth.ts`, `services/mcp/identity.server.ts`), and a bot's CLI credential resolves to an agent authority (`services/cli/cli-authority.server.ts`). The model's viewer is therefore a person, and `Revoked` leaves out the stopped-bot clause. A bot reads, lists and searches through the agent rule, which reads only projects where the bot holds an explicit role (`explicitRoleProjectIdsSql`, and `projectActionAllowedSql`, whose workspace rung never holds for a bot). When that rule allows a read, `modules/comment/comment-access.server.ts` `loadShareableViewAccess` serves the artifact even if `openShareable` denies it, so the agent rule must stay inside `Open`. Read against the code, it does, but the model does not check it.
- Contributor actions (`project.post`, `artifact.write`, placement) and the project's `workspace_default_role`, which only they read.
- Manager actions in any archive state: restoring or deleting an archived project (`loadProjectForManagement`) and `project.bots.manage` (`modules/membership/bot-project-roles.server.ts` `projectBotManagerSql`). `ProjectManage` covers unarchived projects only.
- The activity feed's relation filter (the `artifact_created`, owner, and recency branches of slice `mine`). Leaving it out makes the model list more than the code, so it cannot hide a breach of `ActivityFeedOpens`.
- The search palette's own filters and `listRailProjects`. Search index freshness: the model checks the eligibility SQL, not the index.
- The Move dialog's preview (`modules/organize/move-audience-preview.server.ts` `previewMoveAudience`), which names the people who gain or lose access and reads `project.view` to find them. It lists people, not artifacts.
- Who may write: the authority checks on visibility, audience, archive and owner changes, and the skill write rule (`modules/access/write.ts` `skillWriterSql`, which reads `skill_maintainers`; no read decision reads it). Every write is allowed in the model. That includes the move of a private file into a members-only project, which sets `visibility = 'project'` (`modules/organize/shareable-settings.server.ts` `adoptsProjectAudienceSql`, `modules/sharing/shareable-sharing.server.ts` `commitSharingChanges`): it is one `ChangeVisibility` step.
- Which versions of an open file a viewer sees (`modules/access/version-access.ts` `visibleVersionSql`): a version from before the file was shared with them is for the owner only. Every list and read here decides on the file, not on a version.
- Time windows other than link expiry, and the `unread` and `relation` filters on recents.
- The workspace plan. No decision in the coverage table reads it: an owner or admin has the same access on every plan, and plans only switch features on or off.

## Fixed findings

The first run of this check found that a viewer from another workspace who joined a project and was then removed from its audience kept seeing the project's artifacts in the activity feed (slice `mine`) and in recents and the search palette, while the artifact page denied them. The `project_members` row stays after removal, and both lists accepted it in place of a current audience entry. Both lists now read `canListSql` and `canOpenSql`, which ask for the audience entry as `viewerAccessAllowed` does. The mutations `activity-feed-without-can-list` and `recent-without-can-open` remove that read and break `ActivityFeedOpens` and `RecentOpens`.
