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

export type Operation = {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  path: `/${string}`
  summary: string
  scope: Scope | 'any'
  points: number
  params: z.ZodObject
  response: z.ZodObject
  errors: readonly ErrorCode[]
}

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
}
export type OperationId = keyof typeof operations
