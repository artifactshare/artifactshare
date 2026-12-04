import { env } from 'cloudflare:workers'
import { extractPage, isMarkdownPath } from '~/services/search-index/extract'
import { getArtifactPrefixText } from '~/services/storage.server'

export type ArtifactText = { format: 'markdown' | 'text'; text: string }

const MAX_SOURCE_BYTES = 1024 * 1024

function textFormat(
  artifactKind: string | null,
  entrypointPath: string,
): ArtifactText['format'] | null {
  if (artifactKind === 'markdown_page') return 'markdown'
  if (artifactKind === 'html_page') return 'text'
  if (artifactKind === 'static_site')
    return isMarkdownPath(entrypointPath) ? 'markdown' : 'text'
  return null
}

export async function readArtifactText(version: {
  r2_key: string
  entrypoint_path: string | null
  artifact_kind: string | null
}): Promise<ArtifactText | null> {
  const path = version.entrypoint_path ?? ''
  const format = textFormat(version.artifact_kind, path)
  if (!format) return null
  const source = await getArtifactPrefixText(
    env.BUCKET,
    version.r2_key,
    MAX_SOURCE_BYTES,
  )
  if (source === null) return null
  if (format === 'markdown') return { format, text: source }
  return { format, text: (await extractPage(source, path)).body }
}
