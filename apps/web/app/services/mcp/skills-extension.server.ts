import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server'
import type { McpServer } from '@modelcontextprotocol/server'
import {
  SkillsExtension,
  type Skill,
  type SkillReadResult,
  type SkillSource,
} from '@modelcontextprotocol/server/ext/skills'
import { assertNever } from '~/lib/assert-never'
import { decodeBase64Url } from '~/lib/base64url'
import {
  getSkill,
  readSkillFile,
  readableSkillManifests,
  type SkillManifest,
  type SkillReader,
} from '~/services/skill/skill-read.server'
import { SKILL_ENTRYPOINT } from '~/services/skill/skill-manifest.server'
import type { McpRequestContext } from './identity.server'

const SKILL_URI_ROOT = 'skill://'

type SkillFileUri = { skillId: string; path: string }

function skillFileUri(manifest: SkillManifest, path: string): string {
  const encoded = path
    .split('/')
    .filter((segment) => segment !== '')
    .map(encodeURIComponent)
    .join('/')
  return `${SKILL_URI_ROOT}${manifest.id}/${manifest.name}/${encoded}`
}

function parseSkillFileUri(uri: string): SkillFileUri | null {
  if (!uri.startsWith(SKILL_URI_ROOT)) return null
  const [skillId, name, ...path] = uri.slice(SKILL_URI_ROOT.length).split('/')
  if (!skillId || !name || path.length === 0) return null
  try {
    return { skillId, path: `/${path.map(decodeURIComponent).join('/')}` }
  } catch {
    return null
  }
}

function hexDigest(base64UrlSha256: string): string {
  const hex = [...decodeBase64Url(base64UrlSha256)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
  return `sha256:${hex}`
}

function skillEntryOf(manifest: SkillManifest): Skill {
  return {
    uri: skillFileUri(manifest, SKILL_ENTRYPOINT),
    frontmatter: manifest.frontmatter as Skill['frontmatter'],
    resources: manifest.files.map((file) => ({
      uri: skillFileUri(manifest, file.path),
      digest: hexDigest(file.sha256),
      size: file.size,
    })),
  }
}

function fileContent(bytes: ArrayBuffer, mimeType: string): SkillReadResult {
  try {
    return {
      text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        bytes,
      ),
      mimeType,
    }
  } catch {
    return { bytes: new Uint8Array(bytes), mimeType }
  }
}

function unreadable(uri: string, kind: string): ProtocolError {
  return new ProtocolError(
    ProtocolErrorCode.InternalError,
    `The skill file ${uri} could not be read (${kind}).`,
  )
}

export function attachSkillsExtension(
  server: McpServer,
  ctx: McpRequestContext,
  reader: () => Promise<SkillReader | null>,
): void {
  const manifests = async (skillId: string | null) => {
    const skillReader = await reader()
    return skillReader
      ? await readableSkillManifests(ctx.db, skillReader, skillId)
      : []
  }

  const source: SkillSource = {
    async list() {
      return { skills: (await manifests(null)).map(skillEntryOf) }
    },
    async get(uri) {
      const parsed = parseSkillFileUri(uri)
      if (!parsed || parsed.path !== SKILL_ENTRYPOINT) return undefined
      const [manifest] = await manifests(parsed.skillId)
      return manifest ? skillEntryOf(manifest) : undefined
    },
    async read(uri) {
      const parsed = parseSkillFileUri(uri)
      const skillReader = await reader()
      if (!parsed || !skillReader) return undefined
      if (parsed.path === SKILL_ENTRYPOINT) {
        const result = await getSkill(
          ctx.db,
          skillReader,
          parsed.skillId,
          null,
          'chosen',
        )
        if (result.kind === 'not-found') return undefined
        if (result.kind !== 'ok') throw unreadable(uri, result.kind)
        return { text: result.skill.skillMd, mimeType: 'text/markdown' }
      }
      const result = await readSkillFile(
        ctx.db,
        skillReader,
        parsed.skillId,
        parsed.path,
        null,
      )
      switch (result.kind) {
        case 'ok':
          return fileContent(result.bytes, result.file.mimeType)
        case 'not-found':
        case 'file-not-found':
        case 'not-approved':
          return undefined
        case 'source-unavailable':
        case 'hash-mismatch':
          throw unreadable(uri, result.kind)
        default:
          return assertNever(result)
      }
    },
  }

  new SkillsExtension({ source }).attach(server)
}
