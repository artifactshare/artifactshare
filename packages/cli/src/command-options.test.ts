import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  ARTIFACTS_LIST_OPTIONS,
  ARTIFACTS_VERSIONS_OPTIONS,
  ARTIFACT_READ_OPTIONS,
  COMMENTS_LIST_OPTIONS,
  EDIT_OPTIONS,
  MOVE_OPTIONS,
  SHARE_OPTIONS,
  parseCommandOptions,
} from './command-options.js'

test('a rule carries its own message, hint, and error code', () => {
  const result = parseCommandOptions(MOVE_OPTIONS, {
    projectId: 'prj1',
    home: true,
  })

  assert.deepEqual(
    { ...result.error, details: undefined },
    {
      code: 'destination_conflict',
      message: 'Move destination is required.',
      why: 'The command input is not valid.',
      hint: 'Choose exactly one destination: --project-id <id> or --home.',
      agent_recoverable: true,
      requires_human: false,
      recovery: { kind: 'change_input' },
      details: undefined,
    },
  )
})

test('a rule without a code falls back to validation_failed', () => {
  const result = parseCommandOptions(ARTIFACTS_VERSIONS_OPTIONS, {
    cursor: '  ',
  })

  assert.equal(result.error?.code, 'validation_failed')
  assert.equal(result.error?.hint, 'Restart without --cursor.')
})

test('the first failing rule decides the error', () => {
  const result = parseCommandOptions(EDIT_OPTIONS, {
    retainVersions: 'none',
    visibility: 'nonsense',
    projectId: 'prj1',
    home: true,
  })

  assert.equal(
    result.error?.message,
    '--retain-versions must be a positive integer or all.',
  )
})

test('a field rule is reported before the command rules', () => {
  const result = parseCommandOptions(COMMENTS_LIST_OPTIONS, {
    limit: '0',
    before: 'msg1',
  })

  assert.equal(result.error?.message, 'Invalid comment page options.')
})

test('accepted options arrive trimmed, typed, and deduplicated', () => {
  const read = parseCommandOptions(ARTIFACT_READ_OPTIONS, {
    artifactVersion: ' v2 ',
    offset: '40',
    include: ['versions,comments', ' versions '],
  })

  assert.deepEqual(read.value, {
    versionId: 'v2',
    offset: '40',
    include: ['versions', 'comments'],
  })
})

test('edit options become the request body the API expects', () => {
  const edit = parseCommandOptions(EDIT_OPTIONS, {
    retainVersions: 'all',
    visibility: ' link ',
    grantEmail: [' reader@example.com ', '  '],
    home: true,
  })

  assert.deepEqual(edit.value, {
    retain_versions: null,
    visibility: 'link',
    add_emails: ['reader@example.com'],
    destination: 'home',
  })
})

test('share key and project options are normalized once', () => {
  const share = parseCommandOptions(SHARE_OPTIONS, {
    key: ' pr-482 ',
    project: ' Weekly report ',
    visibility: 'link',
  })

  assert.deepEqual(share.value, {
    shareKey: 'pr-482',
    linkExpiresAt: undefined,
    noLinkExpiry: false,
    projectName: 'Weekly report',
    visibility: 'link',
    keyVisibility: 'link',
  })
})

test('artifact list filters keep the order the query string uses', () => {
  const list = parseCommandOptions(ARTIFACTS_LIST_OPTIONS, {
    q: ' notes ',
    ownerUserIds: [' usr1 '],
    dateField: 'updated',
    days: '7',
    cursor: ' c1 ',
  })
  assert.equal(list.error, undefined)

  assert.deepEqual(Object.keys(list.value!.search), [
    'q',
    'owner_user_ids',
    'date_field',
    'days',
    'from',
    'to',
  ])
  assert.deepEqual(list.value, {
    home: false,
    projectId: undefined,
    query: undefined,
    search: {
      q: 'notes',
      owner_user_ids: ['usr1'],
      date_field: 'updated',
      days: '7',
      from: undefined,
      to: undefined,
    },
    cursor: 'c1',
  })
})
