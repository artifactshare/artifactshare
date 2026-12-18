import type { Kysely } from 'kysely'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { ActorChannel } from '~/modules/access'
import type { Visibility } from '~/lib/shareable-types'
import type {
  UpdateStaticSiteBundleResult,
  UploadStaticSiteBundleResult,
} from '~/services/static-site/static-site-upload-session.server'
import type { DB } from '~/types/db'

export type PublishTarget =
  | { kind: 'create' }
  | {
      kind: 'update'
      artifactId: string
      label?: string
      expectedVersionId?: string
    }
  | { kind: 'append'; artifactId: string }

export type StaticSiteContentSessionContext = {
  db: Kysely<DB>
  user: {
    id: string
    email: string | null
    emailVerified: boolean
    workspaceId: string
    hd: string | null
    msTenantId: string | null
  }
  createdVia: ActorChannel['via']
  authority: CliAuthority | null
  target: PublishTarget
  containerId: string | null
  idempotencyKey: string | null
  touchArtifactKeyId: string | null
  waitUntil?: (promise: Promise<unknown>) => void
}

export type StaticSiteContentSessionResult =
  | UploadStaticSiteBundleResult
  | UpdateStaticSiteBundleResult
  | {
      kind: 'static-site-update-ok'
      result: Extract<UpdateStaticSiteBundleResult, { kind: 'ok' }>
      shareUrlVisibility: Visibility
    }
  | { kind: 'copy-forbidden' }
  | { kind: 'static-site-session-not-found' }
  | { kind: 'static-site-visibility-forbidden' }
  | { kind: 'invalid-visibility' }
  | { kind: 'form-link-expiry-invalid' }
  | { kind: 'missing-file' }
  | { kind: 'invalid-grants' }
  | { kind: 'multipart-too-large' }
  | { kind: 'too-many-parts' }
  | { kind: 'invalid-form-data' }

export type StaticSiteContent = {
  kind: 'site'
  session: {
    publish(
      context: StaticSiteContentSessionContext,
    ): Promise<StaticSiteContentSessionResult>
  }
}
