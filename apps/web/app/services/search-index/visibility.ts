import { linkExpiryShape } from '../../lib/link-expiry-sql'
import { projectActionReaches } from '../../modules/access'
import { bindAllowedIds, SearchCapacityError } from './query'

export type SearchVisibility = {
  protocol: 2
  actor: string
  ownWorkspace: boolean
  teamAdmin: boolean
  identity: boolean
  grants: string[]
  defaults: string[]
  recency: Array<{ id: string; at: string | null }>
  now: string
  includeArchived?: boolean
  home?: boolean
  viewed?: { from?: string; to?: string }
  agent?: boolean
}

export function visibilityPredicate(input: SearchVisibility) {
  if (input.protocol !== 2) throw new SearchCapacityError()
  const bindings: Array<string | number> = []
  const value = (v: string | number) => {
    bindings.push(v)
    return '?'
  }
  const member = (column: string, ids: string[]) =>
    '(' +
    bindAllowedIds(ids)
      .map(
        (json) => `${column} IN (SELECT value FROM json_each(${value(json)}))`,
      )
      .join(' OR ') +
    ')'
  const identity = () => value(Number(input.identity))
  const ownWorkspace = () => value(Number(input.ownWorkspace))
  const teamAdmin = () => value(Number(input.teamAdmin))
  const projectView = () =>
    projectActionReaches<string>('project.view', {
      inWorkspace: () => `${ownWorkspace()}=1`,
      active: () => `${identity()}=1`,
      workspaceProject: () => "c.base='workspace'",
      creator: () => `c.creator=${value(input.actor)}`,
      workspaceAdmin: () => `${teamAdmin()}=1`,
      audience: () => member('c.id', input.defaults),
      all: (parts) => `(${parts.join(' AND ')})`,
      any: (parts) => `(${parts.join(' OR ')})`,
    })
  let predicate = `(${member('p.id', input.grants)}
    OR (${identity()}=1 AND (p.owner=${value(input.actor)} OR (${ownWorkspace()}=1 AND p.visibility='workspace')))
    OR (p.visibility='project' AND c.kind='project' AND ${projectView()})
    OR (p.visibility='link' AND (${teamAdmin()}=1 OR (((${identity()}=1 AND ${ownWorkspace()}=1) OR ${member(
      'p.id',
      input.recency.map((r) => r.id),
    )}) AND p.suspended IS NULL
      AND (p.expires IS NULL OR (${linkExpiryShape(String.raw, 'p.expires')}
        AND julianday(p.expires)>julianday(${value(input.now)}))) AND w.links=1))))`
  if (!input.includeArchived)
    predicate += " AND (c.kind IS NOT 'project' OR c.archived IS NULL)"
  if (input.home) predicate += " AND c.kind='inbox'"
  if (input.agent)
    predicate += ` AND ${ownWorkspace()}=1 AND c.kind='project' AND c.archived IS NULL AND
    (p.visibility='workspace' OR (p.visibility='project' AND (c.base='workspace' OR ${member('c.id', input.defaults)})))`
  if (input.viewed) {
    const eligible = input.recency.filter(
      (r) =>
        r.at !== null &&
        (!input.viewed?.from || r.at >= input.viewed.from) &&
        (!input.viewed?.to || r.at < input.viewed.to),
    )
    predicate += ` AND ${member(
      'p.id',
      eligible.map((r) => r.id),
    )}`
  }
  if (bindings.length > 80) throw new SearchCapacityError()
  return {
    sql: `EXISTS (SELECT 1 FROM file_policy p LEFT JOIN container_policy c ON c.id=p.container LEFT JOIN workspace_policy w ON w.singleton=1 WHERE p.id=d.shareable AND (${predicate}))
      OR NOT EXISTS (SELECT 1 FROM file_policy p LEFT JOIN container_policy c ON c.id=p.container JOIN workspace_policy w ON w.singleton=1 WHERE p.id=d.shareable AND (p.container IS NULL OR c.id IS NOT NULL))`,
    bindings,
  }
}

export const LOCAL_VISIBILITY_SCHEMA = `
      CREATE TABLE IF NOT EXISTS file_policy (id TEXT PRIMARY KEY, owner TEXT NOT NULL, container TEXT, visibility TEXT NOT NULL, expires TEXT, suspended TEXT);
      CREATE TABLE IF NOT EXISTS container_policy (id TEXT PRIMARY KEY, kind TEXT NOT NULL, base TEXT, creator TEXT, archived TEXT);
      CREATE TABLE IF NOT EXISTS workspace_policy (singleton INTEGER PRIMARY KEY CHECK(singleton=1), links INTEGER NOT NULL);
`
