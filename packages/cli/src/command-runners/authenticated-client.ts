import type {
  ApiErrorOptions,
  CliCommand,
  CliError,
  CliOptions,
  FetchInit,
  OutputMode,
} from '../types.js'
import { baseUrlOf, requestConfig } from '../api.js'
import { resolveCredential } from '../credentials.js'
import {
  resolveProjectConfig,
  type ProjectConfigResolution,
} from '../destination.js'
import { writeFailure } from '../output.js'
import {
  handleAuthenticatedCredentialFailure,
  handleCredentialFailure,
  runAuthenticatedApi,
  type AuthenticatedCredential,
} from './auto-login.js'

export type AuthenticatedCall = {
  token: string
  init: FetchInit
  errors: ApiErrorOptions
}

type Outcome<T> = { data: T; error?: never } | { error: CliError; data?: never }

type RunOutcome<T> =
  | { data: T; error?: never; recover?: never }
  | { error: CliError; recover: () => Promise<void>; data?: never }

export type AuthenticatedClient = {
  credential: AuthenticatedCredential
  init: FetchInit
  run<T>(
    request: (call: AuthenticatedCall) => Promise<Outcome<T>>,
  ): Promise<RunOutcome<T>>
}

type CredentialRecovery = {
  rerun: () => Promise<void>
  isRetry: boolean
  interactiveLogin?: false
}

export type AuthenticatedClientRequest = {
  command: CliCommand
  options: CliOptions
  mode: OutputMode
  project?: ProjectConfigResolution
  recovery?: CredentialRecovery
}

export async function withAuthenticatedClient({
  command,
  options,
  mode,
  project,
  recovery,
}: AuthenticatedClientRequest): Promise<AuthenticatedClient | null> {
  const credential = await resolveCredential(
    options,
    project ?? (await resolveProjectConfig()),
  )
  if (!credential.ok) {
    if (!recovery || (recovery.interactiveLogin === false && !mode.json)) {
      writeFailure(command, credential.error, mode)
      return null
    }
    await handleCredentialFailure(
      command,
      credential,
      options,
      mode,
      recovery.rerun,
      recovery.isRetry,
    )
    return null
  }
  const request = await requestConfig(options)
  if (request.error) {
    writeFailure(command, request.error, mode)
    return null
  }
  const { init } = request
  const baseUrl = baseUrlOf(options)
  let refreshedCredential = credential
  return {
    credential,
    init,
    async run(send) {
      const result = await runAuthenticatedApi(
        refreshedCredential,
        options,
        (current) => {
          refreshedCredential = current
          return send({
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
          })
        },
      )
      if (!result.error) return { data: result.data }
      const { error } = result
      return {
        error,
        recover: async () => {
          if (!recovery) return writeFailure(command, error, mode)
          return await handleAuthenticatedCredentialFailure(
            command,
            error,
            refreshedCredential,
            options,
            mode,
            recovery.rerun,
            recovery.isRetry,
          )
        },
      }
    },
  }
}
