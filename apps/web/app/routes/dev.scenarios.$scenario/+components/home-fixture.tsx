import { Topbar } from '~/routes/_home/+components/topbar'
import { AppShell } from '~/routes/_protected/+components/app-shell'
import { RecentContent } from '~/routes/_home/+components/recent-content'
import type { FileRowData } from '~/lib/file-row-data'
import { listMainClassName } from '~/components/app/page-shell-styles'
import type { UserInfo } from '~/lib/user'

const FIXTURE_USER: UserInfo = {
  id: 'fixture-user',
  email: 'viewer@example.test',
  name: 'Fixture Viewer',
  image: null,
  initial: 'F',
}

function createRecentFixtureFile(
  overrides: Partial<FileRowData> = {},
): FileRowData {
  return {
    id: 'fixture-file',
    fileName: 'fixture.md',
    derivedTitle: null,
    titleOverride: null,
    artifactKind: 'markdown_page',
    ownerEmail: 'author@example.test',
    ownerId: 'fixture-author',
    ownerName: 'Fixture Author',
    ownerImage: null,
    ownerInitial: 'F',
    ownerIsExternal: false,
    modifiedTime: null,
    registeredByMe: true,
    visibility: 'workspace',
    viewCount: 4,
    commentCount: 0,
    ...overrides,
  }
}

export function HomeFixture({ content }: { content: boolean }) {
  const files = content
    ? [
        createRecentFixtureFile({
          id: 'fixture-long-file',
          versionCount: 3,
          badgeVersionNumber: null,
          latestPublishedAt: null,
          unreadVersionCount: 0,
          fileName: 'quarterly-planning-review-with-a-name-that-keeps-going.md',
          derivedTitle: null,
          projectId: 'fixture-project',
          projectName:
            'A project name long enough to test the compact topbar and row boundaries',
        }),
      ]
    : []
  const layoutData = {
    signedIn: true as const,
    workspaceName:
      'A workspace name that is intentionally long for regression coverage',
    selfUploadEnabled: true,
    openUploadDialog: () => undefined,
    user: FIXTURE_USER,
  }
  return (
    <>
      <div data-regression-region="header">
        <Topbar workspaceName={layoutData.workspaceName} user={FIXTURE_USER} />
      </div>
      <main
        data-regression-region="main"
        className={listMainClassName}
        tabIndex={-1}
      >
        <RecentContent layoutData={layoutData} files={files} unreadEnabled />
      </main>
    </>
  )
}

export function LeftNavFixture() {
  return (
    <AppShell
      data={{
        workspaceName: 'Example workspace',
        user: FIXTURE_USER,
        joinedProjects: LEFT_NAV_PROJECTS,
        skills: true,
        leftNav: true,
      }}
    >
      <main
        data-regression-region="main"
        className={listMainClassName}
        aria-label="Home"
      >
        <h1 className="text-xl font-semibold">Home</h1>
      </main>
    </AppShell>
  )
}

const LEFT_NAV_PROJECTS = Array.from({ length: 9 }, (_, index) => ({
  id: `fixture-project-${index}`,
  name: `Project ${index + 1}`,
  newCount: index === 1 ? 3 : 0,
  workspaceName: index === 2 ? 'partner.example' : undefined,
}))
