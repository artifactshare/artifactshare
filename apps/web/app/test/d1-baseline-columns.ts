import { D1_MIGRATIONS } from './d1-test-server'
export async function applyD1MigrationsWithBaselineColumns(worker: {
  getEnv(): Promise<{ DB: D1Database }>
  applyD1Migrations(binding: 'DB', options: { dir: string }): Promise<unknown>
}): Promise<D1Database> {
  await worker.applyD1Migrations('DB', D1_MIGRATIONS)
  const database = (await worker.getEnv()).DB
  await database.batch([
    database.prepare('ALTER TABLE workspaces ADD COLUMN ms_tenant_id TEXT'),
    database.prepare('ALTER TABLE workspaces ADD COLUMN email_domain TEXT'),
  ])
  return database
}
