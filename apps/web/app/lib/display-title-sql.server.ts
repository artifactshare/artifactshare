import { sql } from 'kysely'

export function displayTitleSql(table: string) {
  return sql<string>`coalesce(${sql.ref(`${table}.title_override`)}, ${sql.ref(`${table}.derived_title`)}, ${sql.ref(`${table}.name`)})`
}
