import type { CliCommand } from './types.js'
import { CLI_DEVICE_CLIENT_ID, CLI_INVOCATION } from '@artifactshare/contract'

export { CLI_INVOCATION }

export const SCHEMA_VERSION = 2
export const DEFAULT_BASE_URL = 'https://artifactshare.com'
export const DEVICE_CLIENT_ID = CLI_DEVICE_CLIENT_ID
const AGENT_DOWNLOAD_OUTPUT = './artifact'
export const TOKEN_ENV_VAR = 'ARTIFACTSHARE_TOKEN'
export const TOKEN_OPTION = '--token'
export const IGNORED_FILENAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
])
export const EXCLUDED_DIR_NAMES = new Set([
  'node_modules',
  '.git',
  '.artifactshare',
  '.turbo',
])
export const COMMAND_NAMES = new Set<CliCommand>([
  'login',
  'logout',
  'share',
  'open',
  'update',
  'append',
  'edit',
  'delete',
  'resolve',
  'download',
  'move',
  'artifacts',
  'artifacts versions',
  'comments',
  'whoami',
  'doctor',
  'profiles',
  'projects',
  'ai-tools',
  'skill',
  'init',
  'changelog',
  'config',
  'preview',
  'preview start',
  'preview next',
  'preview done',
  'preview reply',
  'preview history',
  'preview stop',
])
export const SUBCOMMANDS: Record<string, readonly string[]> = {
  artifacts: ['list', 'get', 'versions', 'delete'],
  comments: ['list', 'post', 'edit', 'resolve', 'reopen', 'delete'],
  profiles: ['list', 'use', 'import-token', 'delete'],
  projects: ['list', 'create', 'edit'],
  'ai-tools': ['install', 'list', 'update', 'remove', 'ensure'],
  skill: [
    'publish',
    'get',
    'file',
    'path',
    'default',
    'transfer',
    'restore',
    'copy',
    'init',
  ],
  config: ['get', 'set', 'unset'],
  preview: ['start', 'next', 'done', 'reply', 'history', 'stop'],
}
export const UPDATE_OPTION_KEYS = new Set([
  'allowPlaintextTokenStore',
  'baseUrl',
  'expectedVersion',
  'label',
  'help',
  'insecureLocalhost',
  'json',
  'profile',
  'skill',
  'token',
  'withoutSkill',
])

export function agentDownloadCommand(target: string): string {
  return `${CLI_INVOCATION} download ${target} --output ${AGENT_DOWNLOAD_OUTPUT} --json`
}

export const BOT_TOKEN_PREFIX = 'asb_'
