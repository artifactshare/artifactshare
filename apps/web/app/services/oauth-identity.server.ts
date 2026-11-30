import { decodeBase64Url } from '~/lib/base64url'
import type { MicrosoftEntraIDProfile } from 'better-auth/social-providers'
import {
  normalizeEmailDomain,
  isPublicEmailDomain,
} from '~/lib/workspace-domains'
import { env } from 'cloudflare:workers'
import { createSessionDb } from './auth-session-db.server'
import { ensureDomainClaimWorkspace } from './workspace-domain-claims.server'
import { nowIso } from '~/lib/datetime'

const UTF8_DECODER = new TextDecoder()

export interface GoogleIdTokenPayload {
  email?: string
  email_verified?: boolean
  hd?: string
}

interface MicrosoftProfile {
  sub: string
  oid: string
  tid: string
  email?: string
  preferred_username: string
  upn?: string
  name?: string
  picture?: string
  given_name?: string
  family_name?: string
  email_verified?: boolean
  xms_edov?: boolean
  verified_primary_email?: string[]
  verified_secondary_email?: string[]
}

interface MicrosoftVerifiedDomain {
  name?: string
  isInitial?: boolean
}

interface MicrosoftOrganization {
  id?: string
  displayName?: string
  verifiedDomains?: MicrosoftVerifiedDomain[]
}

function decodeBase64UrlUtf8Json<T>(segment: string): T {
  return JSON.parse(UTF8_DECODER.decode(decodeBase64Url(segment))) as T
}

export function decodeMicrosoftIdTokenPayload(
  idToken: string,
): MicrosoftEntraIDProfile {
  const payloadSegment = idToken.split('.')[1]
  if (!payloadSegment) {
    throw new Error('Invalid Microsoft ID token')
  }
  return decodeBase64UrlUtf8Json<MicrosoftEntraIDProfile>(payloadSegment)
}

export function decodeGoogleIdTokenPayload(
  idToken: string,
): GoogleIdTokenPayload {
  const payloadSegment = idToken.split('.')[1]
  if (!payloadSegment) {
    throw new Error('Invalid Google ID token')
  }
  return decodeBase64UrlUtf8Json<GoogleIdTokenPayload>(payloadSegment)
}

export function mapMicrosoftProfileToUser(profile: MicrosoftProfile) {
  if (!profile.tid?.trim() || !profile.oid?.trim()) {
    throw new Error('Microsoft profile missing tid or oid')
  }
  const email = resolveMicrosoftEmail(profile)
  if (!email) {
    throw new Error('Microsoft profile missing email')
  }
  const emailVerified = resolveMicrosoftEmailVerified(profile, email)
  return {
    name:
      profile.name ??
      (`${profile.given_name ?? ''} ${profile.family_name ?? ''}`.trim() ||
        email),
    email,
    emailVerified,
    image: undefined,
  }
}

export async function getMicrosoftUserInfo(token: {
  idToken?: string | null
  accessToken?: string | null
}): Promise<{
  user: ReturnType<typeof mapMicrosoftProfileToUser>
  data: MicrosoftEntraIDProfile
} | null> {
  if (!token.idToken) return null
  const profile = decodeMicrosoftIdTokenPayload(token.idToken)
  // The custom user-info hook bypasses the provider's built-in oid guard.
  // Return no profile so Better Auth responds with an authentication failure.
  if (
    typeof profile.oid !== 'string' ||
    !profile.oid.trim() ||
    typeof profile.tid !== 'string' ||
    !profile.tid.trim()
  )
    return null
  const user = mapMicrosoftProfileToUser(profile)
  const microsoftVerifiedDomain = user.emailVerified
    ? await resolveMicrosoftVerifiedEmailDomain({
        accessToken: token.accessToken ?? null,
        email: user.email,
      })
    : null
  if (microsoftVerifiedDomain) {
    await persistMicrosoftVerifiedDomainClaim({
      domain: microsoftVerifiedDomain,
      tenantId: profile.tid,
    })
  }
  return { user, data: profile }
}

function resolveMicrosoftEmail(profile: MicrosoftProfile): string | null {
  if (profile.email) return profile.email
  if (profile.verified_primary_email?.[0])
    return profile.verified_primary_email[0]
  if (profile.preferred_username?.includes('@'))
    return profile.preferred_username
  return null
}

function resolveMicrosoftEmailVerified(
  profile: MicrosoftProfile,
  resolvedEmail: string,
): boolean {
  if (profile.email_verified === true) return true
  if (profile.xms_edov === true) return true
  // The resolved email may land in either verified list; compare
  // case-insensitively (Microsoft can return mixed case across claims).
  const target = resolvedEmail.toLowerCase()
  const listed = (list: string[] | undefined) =>
    list?.some((entry) => entry.toLowerCase() === target) ?? false
  return (
    listed(profile.verified_primary_email) ||
    listed(profile.verified_secondary_email)
  )
}

async function resolveMicrosoftVerifiedEmailDomain(input: {
  accessToken: string | null
  email: string
}): Promise<string | null> {
  if (!input.accessToken) return null
  const emailDomain = normalizeEmailDomain(input.email)
  if (!emailDomain || isPublicEmailDomain(emailDomain)) return null

  let organization = await fetchMicrosoftOrganization(input.accessToken, true)
  if (!organization?.verifiedDomains) {
    organization = await fetchMicrosoftOrganization(input.accessToken, false)
  }
  const matchingDomain = organization?.verifiedDomains?.find((domain) => {
    const name = normalizeEmailDomain(domain.name)
    return name === emailDomain && domain.isInitial === false
  })
  return normalizeEmailDomain(matchingDomain?.name)
}

async function fetchMicrosoftOrganization(
  accessToken: string,
  selectVerifiedDomains: boolean,
): Promise<MicrosoftOrganization | null> {
  const url = selectVerifiedDomains
    ? 'https://graph.microsoft.com/v1.0/organization?$select=id,displayName,verifiedDomains'
    : 'https://graph.microsoft.com/v1.0/organization'
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(2500),
    })
    if (!response.ok) return null
    const body = (await response.json()) as { value?: MicrosoftOrganization[] }
    return body.value?.[0] ?? null
  } catch {
    return null
  }
}

async function persistMicrosoftVerifiedDomainClaim(input: {
  domain: string
  tenantId: string
}) {
  if (!(env as { DB?: D1Database }).DB) return
  const db = createSessionDb()
  try {
    await ensureDomainClaimWorkspace(db, {
      domain: input.domain,
      source: 'microsoft_verified_domain',
      providerTenantId: input.tenantId,
      now: nowIso(),
    })
  } finally {
    await db.destroy()
  }
}
