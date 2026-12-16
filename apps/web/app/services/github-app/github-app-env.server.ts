import { env } from 'cloudflare:workers'
import { isFlagOn } from '~/lib/feature-flags.server'
import { readGitHubAppConfig, type GitHubAppConfig } from './github-app.server'

export function gitHubAppConfig(): GitHubAppConfig | null {
  return readGitHubAppConfig(env)
}

export async function gitHubAppForWorkspace(
  workspaceId: string,
): Promise<GitHubAppConfig | null> {
  const config = gitHubAppConfig()
  if (!config) return null
  return (await isFlagOn('github-app', { workspaceId })) ? config : null
}
