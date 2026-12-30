import { z } from 'zod'
import {
  ANY_BODY_ERRORS,
  ANY_OPERATION_ERRORS,
  API_V1_PATH,
  ApiErrorBodySchema,
  ERRORS,
  IdempotencyKeySchema,
  operations,
  SCOPES,
  type ErrorCode,
  type Operation,
} from './src/v1/index.ts'

type Json = Record<string, unknown>

const COMPONENTS = '#/components/schemas/'

const openToNewFields = (key: string, value: unknown) =>
  key === 'additionalProperties' && value === false ? undefined : value

function components(schemas: Record<string, Json>) {
  return (schema: z.ZodType, io: 'input' | 'output'): Json => {
    const {
      $defs,
      $schema: _,
      id,
      ...root
    } = z.toJSONSchema(schema, { io }) as {
      $defs?: Record<string, Json>
      $schema?: string
      id?: string
    } & Json
    const tidy = (value: Json): Json =>
      JSON.parse(
        JSON.stringify(
          value,
          io === 'output' ? openToNewFields : undefined,
        ).replaceAll('#/$defs/', COMPONENTS),
      )
    for (const [name, { id: _id, ...definition }] of Object.entries(
      $defs ?? {},
    ))
      schemas[name] = tidy(definition)
    if (!id) return tidy(root)
    schemas[id] = tidy(root)
    return { $ref: `${COMPONENTS}${id}` }
  }
}

export function openApiV1(origin: string) {
  const schemas: Record<string, Json> = {}
  const reference = components(schemas)
  const json = (schema: Json) => ({ 'application/json': { schema } })
  const paths: Record<string, Json> = {}
  const list = Object.entries(operations) as [string, Operation][]
  for (const [id, operation] of list) {
    const codes = [
      ...ANY_OPERATION_ERRORS,
      ...(operation.body ? ANY_BODY_ERRORS : []),
      ...operation.errors,
    ]
    const statuses = new Set<number>(codes.map((code) => ERRORS[code][0]))
    const describe = (status: number) =>
      codes
        .filter((code: ErrorCode) => ERRORS[code][0] === status)
        .map((code) => `\`${code}\`: ${ERRORS[code][1]}`)
        .join(' ')
    paths[operation.path] = {
      ...paths[operation.path],
      [operation.method.toLowerCase()]: {
        operationId: id,
        summary: operation.summary,
        description: `Costs ${operation.points} of the points an app has for each person per minute.`,
        security: [{ app: operation.scope === 'any' ? [] : [operation.scope] }],
        parameters: [
          ...Object.entries(operation.params.shape).map(([name, schema]) => ({
            name,
            in: 'path',
            required: true,
            schema: reference(schema as z.ZodType, 'input'),
          })),
          ...(operation.idempotent
            ? [
                {
                  name: 'Idempotency-Key',
                  in: 'header',
                  required: true,
                  description:
                    'Sending the same key again answers with the file that the first call made.',
                  schema: reference(IdempotencyKeySchema, 'input'),
                },
              ]
            : []),
        ],
        ...(operation.body && {
          requestBody: {
            description: `At most ${operation.body.maxBytes} bytes.`,
            required: true,
            content: json(reference(operation.body.schema, 'input')),
          },
        }),
        responses: {
          200: {
            description: 'Done.',
            content: json(reference(operation.response, 'output')),
          },
          ...Object.fromEntries(
            [...statuses].map((status) => [
              status,
              {
                description: describe(status),
                ...([429, 503].includes(status) && {
                  headers: {
                    'Retry-After': {
                      description: 'Seconds to wait.',
                      schema: { type: 'integer' },
                    },
                  },
                }),
                content: json(reference(ApiErrorBodySchema, 'output')),
              },
            ]),
          ),
        },
      },
    }
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Artifact Share API',
      version: '1',
      description:
        'Fields and operations can be added to version 1. Ignore the fields and error codes you do not know.',
    },
    servers: [{ url: `${origin}${API_V1_PATH}` }],
    paths,
    components: {
      schemas,
      securitySchemes: {
        app: {
          type: 'oauth2',
          flows: {
            authorizationCode: {
              authorizationUrl: `${origin}/api/auth/oauth2/authorize`,
              tokenUrl: `${origin}/api/auth/oauth2/token`,
              refreshUrl: `${origin}/api/auth/oauth2/token`,
              scopes: SCOPES,
            },
          },
        },
      },
    },
  }
}
