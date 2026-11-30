import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  access,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
} from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isRecord } from './validators.js'

export type JsonRecordRead =
  | { kind: 'ok'; value: Record<string, unknown> }
  | { kind: 'missing' }
  | { kind: 'corrupt' }
  | { kind: 'unreadable'; cause: unknown }

const LOCK_WAIT_MS = 10_000
const LOCK_STALE_MS = 30_000
const LOCK_POLL_MS = 20

export async function readJsonRecord(path: string): Promise<JsonRecordRead> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT')
      return { kind: 'missing' }
    return { kind: 'unreadable', cause }
  }
  if (text.trim() === '') return { kind: 'corrupt' }
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? { kind: 'ok', value } : { kind: 'corrupt' }
  } catch {
    return { kind: 'corrupt' }
  }
}

export async function writeJsonAtomic(
  path: string,
  value: unknown,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await access(path, constants.W_OK).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  const staged = `${path}.${randomUUID()}.tmp`
  try {
    await writeStaged(staged, `${JSON.stringify(value, null, 2)}\n`)
    await rename(staged, path)
  } catch (error) {
    await rm(staged, { force: true })
    throw error
  }
}

async function writeStaged(path: string, text: string): Promise<void> {
  const handle = await open(path, 'wx', 0o600)
  try {
    await handle.writeFile(text, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
}

export async function withFileLock<T>(
  path: string,
  update: () => Promise<T>,
): Promise<T> {
  const lock = `${path}.lock`
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      const handle = await open(lock, 'wx', 0o600)
      await handle.close()
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const age = await stat(lock).then(
      (info) => Date.now() - info.mtimeMs,
      () => 0,
    )
    if (age > LOCK_STALE_MS) {
      await rm(lock, { force: true })
      continue
    }
    if (Date.now() > deadline)
      throw new Error(
        `Timed out waiting for ${lock}. Remove it if no other artifactshare command is running.`,
      )
    // agent-allow(timer): another process holds the lock file, and nothing signals its release.
    await delay(LOCK_POLL_MS)
  }
  try {
    return await update()
  } finally {
    await rm(lock, { force: true })
  }
}
