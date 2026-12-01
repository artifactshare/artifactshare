import { sql } from 'kysely'

export function displayTitleSql(table: string) {
  return sql<string>`coalesce(nullif(${sql.ref(`${table}.title_override`)},''), nullif(${sql.ref(`${table}.derived_title`)},''), ${sql.ref(`${table}.name`)})`
}
