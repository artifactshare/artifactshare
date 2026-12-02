export async function applyD1MigrationsWithBaselineColumns(worker: {
  getEnv(): Promise<{ DB: D1Database }>
  applyD1Migrations(binding: 'DB'): Promise<unknown>
}): Promise<D1Database> {
  await worker.applyD1Migrations('DB')
  const database = (await worker.getEnv()).DB
  await database.batch([
    database.prepare('ALTER TABLE workspaces ADD COLUMN ms_tenant_id TEXT'),
    database.prepare('ALTER TABLE workspaces ADD COLUMN email_domain TEXT'),
  ])
  return database
}
