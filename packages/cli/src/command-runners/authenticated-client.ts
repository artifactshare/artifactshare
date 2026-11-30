import type {
  ApiErrorOptions,
  CliError,
  CliOptions,
  FetchInit,
} from '../types.js'
import { baseUrlOf, requestConfig } from '../api.js'
import { resolveCredential } from '../credentials.js'
import {
  resolveProjectConfig,
  type ProjectConfigResolution,
} from '../destination.js'
import {
  runAuthenticatedApi,
  type AuthenticatedCredential,
} from './auto-login.js'

export type AuthenticatedCall = {
  token: string
  init: FetchInit
  errors: ApiErrorOptions
}

type Outcome<T> = { data: T; error?: never } | { error: CliError; data?: never }

export type AuthenticatedClient = {
  credential: AuthenticatedCredential
  init: FetchInit
  run<T>(
    request: (call: AuthenticatedCall) => Promise<Outcome<T>>,
  ): ReturnType<typeof runAuthenticatedApi<T>>
}

export async function withAuthenticatedClient(
  options: CliOptions,
  project?: ProjectConfigResolution,
): Promise<
  | { client: AuthenticatedClient; error?: never }
  | { error: CliError; client?: never }
> {
  const credential = await resolveCredential(
    options,
    project ?? (await resolveProjectConfig()),
  )
  if (!credential.ok) return { error: credential.error }
  const request = requestConfig(options)
  if (request.error) return { error: request.error }
  const { init } = request
  const baseUrl = baseUrlOf(options)
  return {
    client: {
      credential,
      init,
      run: (send) =>
        runAuthenticatedApi(credential, options, (current) =>
          send({
            token: current.token,
            init,
            errors: {
              authenticated: true,
              baseUrl,
              credentialSource: current.source,
              profile: current.profile,
              profileCredentialKind: current.profileCredentialKind,
              botProfile: current.botProfile,
            },
          }),
        ),
    },
  }
}
