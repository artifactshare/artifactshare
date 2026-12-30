import { z } from 'zod'

export const API_V1_PATH = '/api/v1' as const

export const SCOPES = {
  'files:app':
    'Create, read, update, move, and delete the files this app made.',
  'meetings:write': 'Attach the record of a meeting to a file this app made.',
} as const
export type Scope = keyof typeof SCOPES

export const ERRORS = {
  'invalid-request': [400, 'The request does not match the documented shape.'],
  unauthenticated: [401, 'The access token is missing, expired, or revoked.'],
  'insufficient-scope': [403, 'The app was not granted this operation.'],
  'not-found': [404, 'Nothing is here, or this app may not see it.'],
  'unknown-operation': [404, 'There is no such operation.'],
  'method-not-allowed': [405, 'This path does not take this method.'],
  'project-not-allowed': [
    403,
    'The person did not choose this project for the app, or cannot post there.',
  ],
  'posting-not-allowed': [
    403,
    'The person cannot add files to this workspace now.',
  ],
  'feature-unavailable': [403, 'The workspace does not have this feature.'],
  'shared-elsewhere': [
    409,
    'The file is shared somewhere this app may not change. The person can change it on its page.',
  ],
  'version-conflict': [
    409,
    'The file has a newer version. Read it before you replace it.',
  ],
  'idempotency-key-used': [
    409,
    'This Idempotency-Key belongs to a file this app may not see.',
  ],
  'quota-exceeded': [413, 'The workspace has no storage left.'],
  'file-too-large': [413, 'The body is larger than this operation takes.'],
  'rate-limited': [429, 'Too many requests. Wait before retrying.'],
  'service-error': [500, 'The server failed. Try again later.'],
  maintenance: [503, 'Artifact Share is currently under maintenance.'],
  'service-unavailable': [503, 'The server cannot answer now. Try again.'],
} as const satisfies Record<string, readonly [number, string]>
export type ErrorCode = keyof typeof ERRORS

export const ANY_OPERATION_ERRORS = [
  'unauthenticated',
  'insufficient-scope',
  'rate-limited',
  'service-error',
  'maintenance',
  'service-unavailable',
] as const satisfies readonly ErrorCode[]

export const ApiErrorBodySchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      request_id: z.string(),
      details: z.record(z.string(), z.unknown()).optional(),
    }),
  })
  .meta({ id: 'Error' })

export const ANY_BODY_ERRORS = [
  'invalid-request',
  'file-too-large',
] as const satisfies readonly ErrorCode[]

export type Operation = {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  path: `/${string}`
  summary: string
  scope: Scope | 'any'
  points: number
  params: z.ZodObject
  idempotent?: true
  body?: { schema: z.ZodObject; maxBytes: number }
  response: z.ZodObject
  errors: readonly ErrorCode[]
}

const MAX_CONTENT_BODY_BYTES = 10_000_000
export const IdempotencyKeySchema = z.string().trim().min(1).max(128)

const id = z.string().min(1)
const ArtifactParams = z.object({ id })

const ArtifactSchema = z
  .object({
    id,
    title: z.string(),
    url: z.url(),
    format: z.enum(['markdown', 'html']),
    version_id: id,
    visibility: z.enum(['private', 'project', 'workspace', 'link']),
    project_id: id.nullable(),
  })
  .meta({ id: 'Artifact' })

export const MeetingContentSchema = z.strictObject({
  transcript: z.array(
    z.strictObject({
      start: z.number().nonnegative(),
      speaker: z.string().max(80),
      text: z.string(),
    }),
  ),
  notes: z.string(),
  app_data: z.record(z.string(), z.unknown()).optional(),
})

const operation = <const O extends Operation>(value: O) => value

export const operations = {
  getConnection: operation({
    method: 'GET',
    path: '/connection',
    summary:
      'Read who is signed in, in which workspace, and what the app may do',
    scope: 'any',
    points: 1,
    params: z.object({}),
    response: z
      .object({
        app: z.object({ id: z.string() }),
        person: z.object({
          id: z.string(),
          email: z.string(),
          name: z.string().nullable(),
        }),
        workspace: z.object({
          id: z.string(),
          name: z.string(),
          domain: z.string().nullable(),
        }),
        scopes: z.array(z.string()),
        features: z.object({ meetings: z.boolean() }),
      })
      .meta({ id: 'Connection' }),
    errors: [],
  }),
  createArtifact: operation({
    method: 'POST',
    path: '/artifacts',
    summary: 'Make a file that only the person can open',
    scope: 'files:app',
    points: 10,
    params: z.object({}),
    idempotent: true,
    body: {
      schema: z
        .strictObject({
          name: z.string().trim().min(1).max(200),
          format: z.enum(['markdown', 'html']),
          content: z.string(),
        })
        .meta({ id: 'NewArtifact' }),
      maxBytes: MAX_CONTENT_BODY_BYTES,
    },
    response: ArtifactSchema,
    errors: ['posting-not-allowed', 'quota-exceeded', 'idempotency-key-used'],
  }),
  createArtifactVersion: operation({
    method: 'POST',
    path: '/artifacts/{id}/versions',
    summary: 'Replace the text of a file with a new version',
    scope: 'files:app',
    points: 10,
    params: ArtifactParams,
    body: {
      schema: z
        .strictObject({ expected_version: id, content: z.string() })
        .meta({ id: 'NewVersion' }),
      maxBytes: MAX_CONTENT_BODY_BYTES,
    },
    response: ArtifactSchema,
    errors: [
      'not-found',
      'posting-not-allowed',
      'quota-exceeded',
      'version-conflict',
    ],
  }),
  getArtifact: operation({
    method: 'GET',
    path: '/artifacts/{id}',
    summary: 'Read the state of a file',
    scope: 'files:app',
    points: 1,
    params: ArtifactParams,
    response: ArtifactSchema,
    errors: ['not-found'],
  }),
  getArtifactContent: operation({
    method: 'GET',
    path: '/artifacts/{id}/content',
    summary: 'Read the whole text of the current version of a file',
    scope: 'files:app',
    points: 2,
    params: ArtifactParams,
    response: z
      .object({ version_id: id, content: z.string() })
      .meta({ id: 'ArtifactContent' }),
    errors: ['not-found'],
  }),
  deleteArtifact: operation({
    method: 'DELETE',
    path: '/artifacts/{id}',
    summary: 'Delete a file and all its versions',
    scope: 'files:app',
    points: 5,
    params: ArtifactParams,
    response: z.object({ id }).meta({ id: 'DeletedArtifact' }),
    errors: ['not-found'],
  }),
  listProjects: operation({
    method: 'GET',
    path: '/projects',
    summary: 'List the projects the person chose for this app',
    scope: 'files:app',
    points: 1,
    params: z.object({}),
    response: z
      .object({
        items: z.array(
          z
            .object({
              id,
              name: z.string(),
              base_visibility: z.enum(['workspace', 'private']),
              has_guests: z.boolean(),
              slack_channel: z.string().nullable(),
              can_post: z.boolean(),
            })
            .meta({ id: 'Project' }),
        ),
        next_cursor: z.string().nullable(),
        choose_url: z.url(),
      })
      .meta({ id: 'ProjectList' }),
    errors: [],
  }),
  setArtifactLocation: operation({
    method: 'PUT',
    path: '/artifacts/{id}/location',
    summary: 'Share a file with a project, or make it private again',
    scope: 'files:app',
    points: 5,
    params: ArtifactParams,
    body: {
      schema: z
        .strictObject({
          project_id: id.nullable(),
          notify: z.boolean().default(true),
        })
        .meta({ id: 'ArtifactLocation' }),
      maxBytes: 10_000,
    },
    response: ArtifactSchema,
    errors: ['not-found', 'project-not-allowed', 'shared-elsewhere'],
  }),
  setArtifactMeeting: operation({
    method: 'PUT',
    path: '/artifacts/{id}/meeting',
    summary: 'Attach the record of a meeting to a file, or replace it',
    scope: 'meetings:write',
    points: 10,
    params: ArtifactParams,
    body: {
      schema: MeetingContentSchema.extend({
        started_at: z.iso.datetime(),
        seconds: z.number().int().nonnegative(),
      }).meta({ id: 'Meeting' }),
      maxBytes: 1_500_000,
    },
    response: z.object({ artifact_id: id }).meta({ id: 'SavedMeeting' }),
    errors: ['not-found', 'feature-unavailable'],
  }),
}
export type OperationId = keyof typeof operations
