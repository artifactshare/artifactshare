import { mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { CLI_INVOCATION } from '../constants.js'
import { cliError, validationError } from '../errors.js'
import { writeFailure, writeSuccess } from '../output.js'
import type { OutputMode, ParsedArgs } from '../types.js'

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const NAME_MAX_CHARS = 64

const skillMd = (name: string) => `---
name: ${name}
description: Writes <what this skill makes>, such as <an example document>. Use it when the user asks for <when to use it>.
---

# ${name}

Follow these steps when you make <what this skill makes>.

## Steps

1. Ask for anything the user has not given yet: <the facts you need>.
2. Write the document in the structure below.
3. Check it against the rules before you share it.

## Structure

- <The first section, and what goes in it>
- <The next section>

## Rules

- <A rule every document must follow, such as the tone or the length>
- <A word or format to use, or one to avoid>

## References

- \`references/example.md\` is an example of a finished document. Read it to
  match its structure and tone.

## What to change

Replace each <...> above with your own words, and put a real example in
\`references/example.md\`. Keep \`description\` to one or two sentences: AI
reads it to decide when to use this skill.
`

const EXAMPLE_MD = `# Example

Paste a finished document here that shows the structure and tone you want,
or delete this file and the References section of SKILL.md.
`

export async function runSkillInit(
  parsed: ParsedArgs,
  mode: OutputMode,
): Promise<void> {
  const command = 'skill init'
  const name = parsed.positionals[0]?.trim()
  if (!name)
    return writeFailure(
      command,
      validationError(
        'Skill name is required.',
        'Pass a name such as skill init weekly-report.',
      ),
      mode,
    )
  if (name.length > NAME_MAX_CHARS || !NAME_PATTERN.test(name))
    return writeFailure(
      command,
      validationError(
        `Skill name "${name}" is not valid.`,
        `Use at most ${NAME_MAX_CHARS} lowercase letters, digits, and single hyphens, such as weekly-report.`,
      ),
      mode,
    )
  const dir = parsed.options.dir
  if (dir !== undefined && (typeof dir !== 'string' || dir.trim() === ''))
    return writeFailure(
      command,
      validationError(
        '--dir must not be empty.',
        'Pass the folder to create the skill in, or omit --dir for the current folder.',
      ),
      mode,
    )
  const folder = resolve(typeof dir === 'string' ? dir : process.cwd(), name)
  if (!(await isEmptyOrMissing(folder)))
    return writeFailure(
      command,
      cliError({
        code: 'output_exists',
        message: `${folder} already exists and is not an empty folder.`,
        why: 'skill init does not overwrite files.',
        hint: 'Pick another name or --dir, or publish the existing folder with skill publish.',
        agentRecoverable: true,
        requiresHuman: false,
        recovery: { kind: 'change_input' },
        details: { path: folder },
      }),
      mode,
    )
  const files = [
    { path: 'SKILL.md', content: skillMd(name) },
    { path: 'references/example.md', content: EXAMPLE_MD },
  ]
  await mkdir(join(folder, 'references'), { recursive: true })
  for (const file of files)
    await writeFile(join(folder, file.path), file.content, { flag: 'wx' })
  return writeSuccess(
    command,
    {
      name,
      path: folder,
      files: files.map((file) => file.path),
      next_command: `${CLI_INVOCATION} skill publish ${quoted(folder)}`,
    },
    mode,
  )
}

async function isEmptyOrMissing(path: string): Promise<boolean> {
  const found = await stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (found === null) return true
  if (!found.isDirectory()) return false
  return (await readdir(path)).length === 0
}

function quoted(path: string): string {
  return /^[\w./:@-]+$/u.test(path) ? path : JSON.stringify(path)
}
