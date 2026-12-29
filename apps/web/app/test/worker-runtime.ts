import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { d1OnSqlite } from './d1-on-sqlite'
import { requestTimeD1 } from './request-time-d1'
import { createMigratedInMemoryDb } from './sqlite-fixture'

const d1 = requestTimeD1()

// The `cloudflare:workers` module is the Worker runtime boundary: the entry's
// module graph reads `env` at import time and extends the Durable Object and
// Workflow base classes. Everything behind it runs for real in the worker
// suites, with `env.DB` a D1 binding over an in-memory SQLite database.
export const workerRuntimeEnv = {
  APP_ENV: 'production',
  BETTER_AUTH_URL: 'https://artifactshare.com',
  BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
  DB: d1.binding,
}

export function workerRuntimeModule() {
  return {
    env: workerRuntimeEnv,
    waitUntil: () => {},
    DurableObject: class {
      ctx: DurableObjectState
      env: Cloudflare.Env

      constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
        this.ctx = ctx
        this.env = env
      }
    },
    WorkflowEntrypoint: class {},
    WorkerEntrypoint: class {
      ctx: ExecutionContext
      env: Cloudflare.Env

      constructor(ctx: ExecutionContext, env: Cloudflare.Env) {
        this.ctx = ctx
        this.env = env
      }
    },
  }
}

/**
 * Point `env.DB` at a fresh schema database and hand back the raw handle, so a
 * suite can seed rows and read back what the Worker wrote.
 */
export function startWorkerDatabase(): DatabaseSync {
  const { sqlite } = createMigratedInMemoryDb()
  d1.connect(d1OnSqlite(sqlite))
  return sqlite
}

const CREATED_AT = '2026-05-26T00:00:00.000Z'

export function seedWorkspaceMember(
  sqlite: DatabaseSync,
  { workspaceId, userId }: { workspaceId: string; userId: string },
): void {
  sqlite
    .prepare(
      `INSERT INTO workspaces (id, name, created_at, plan) VALUES (?, 'Example', ?, 'free')
       ON CONFLICT (id) DO NOTHING`,
    )
    .run(workspaceId, CREATED_AT)
  sqlite
    .prepare(
      `INSERT INTO users (id, email, email_verified, name, workspace_id, created_at, updated_at)
       VALUES (?, ?, 1, 'Owner', ?, ?, ?)`,
    )
    .run(userId, `${userId}@example.com`, workspaceId, CREATED_AT, CREATED_AT)
  sqlite
    .prepare(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
       VALUES (?, ?, 'member', 'active', ?, ?)`,
    )
    .run(workspaceId, userId, CREATED_AT, CREATED_AT)
  sqlite
    .prepare(
      `INSERT INTO artifact_containers
         (id, workspace_id, kind, owner_user_id, created_by_id, name, base_visibility, created_at, updated_at)
       VALUES (?, ?, 'inbox', ?, ?, 'Inbox', 'workspace', ?, ?)`,
    )
    .run(
      inboxContainerId(userId),
      workspaceId,
      userId,
      userId,
      CREATED_AT,
      CREATED_AT,
    )
}

function inboxContainerId(userId: string): string {
  return `inbox-${userId}`
}

export function seedShareable(
  sqlite: DatabaseSync,
  {
    shareableId,
    workspaceId,
    ownerUserId,
    visibility = 'workspace',
    published = false,
  }: {
    shareableId: string
    workspaceId: string
    ownerUserId: string
    visibility?: string
    published?: boolean
  },
): void {
  sqlite
    .prepare(
      `INSERT INTO shareables
         (id, workspace_id, owner_user_id, container_id, name, artifact_kind, visibility, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Artifact', 'markdown_page', ?, ?, ?)`,
    )
    .run(
      shareableId,
      workspaceId,
      ownerUserId,
      inboxContainerId(ownerUserId),
      visibility,
      CREATED_AT,
      CREATED_AT,
    )
  if (!published) return
  const versionId = `v-${shareableId}`
  sqlite
    .prepare(
      `INSERT INTO versions
         (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key,
          size_bytes, sha256, created_by_id, created_at, published_at)
       VALUES (?, ?, 'markdown_page', 'published', '/index.md', ?, 12, 'sha',
         ?, ?, ?)`,
    )
    .run(versionId, shareableId, versionId, ownerUserId, CREATED_AT, CREATED_AT)
  sqlite
    .prepare('UPDATE shareables SET current_version_id = ? WHERE id = ?')
    .run(versionId, shareableId)
}
