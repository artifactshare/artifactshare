import { z } from 'zod'
import { createHash } from 'node:crypto'
import { File as NodeFile } from 'node:buffer'
import { describe, expect, it, vi } from 'vitest'
import {
  CliWorkspaceSchema,
  ApiErrorResponseSchema,
  ArtifactAppendRequestSchema,
  ArtifactAppendResponseSchema,
  ArtifactVersionUpdateResponseSchema,
  ArtifactDeleteResponseSchema,
  ArtifactReadResponseSchema,
  ArtifactUploadResponseSchema,
  CLI_API_ENDPOINTS,
  skillFolderSha256,
  CLI_DEVICE_CLIENT_ID,
  CliDoctorResponseSchema,
  CliAuthRefreshRequestSchema,
  CliAuthRefreshCredentialsRequestSchema,
  CliAuthRefreshResponseSchema,
  CliEditRequestSchema,
  CliEditResponseSchema,
  CliMoveRequestSchema,
  CliMoveResponseSchema,
  CliWhoamiResponseSchema,
  CommentRequestSchema,
  CommentAnchorSchema,
  CommentPostResponseSchema,
  CommentActionResponseSchema,
  CommentDeleteResponseSchema,
  CommentsListResponseSchema,
  DeviceApproveRequestSchema,
  DeviceDenyRequestSchema,
  DeviceVerifyQuerySchema,
  DeviceVerifyResponseSchema,
  DeviceCodeRequestSchema,
  DeviceCodeResponseSchema,
  DeviceTokenRequestSchema,
  DeviceTokenResponseSchema,
  DownloadManifestResponseSchema,
  ArtifactReadQueryParamsSchema,
  ArtifactReadQuerySchema,
  ArtifactUploadFormSchema,
  ArtifactVersionUpdateFormSchema,
  ArtifactVersionUpdateQuerySchema,
  VersionLabelInputSchema,
  VersionLabelSchema,
  ArtifactVersionSchema,
  ArtifactsListQuerySchema,
  ArtifactsListResponseSchema,
  CommentPostRequestSchema,
  ProjectCreateRequestSchema,
  ProjectEditRequestSchema,
  ProjectEditResponseSchema,
  ProjectsListResponseSchema,
  ResolveResponseSchema,
} from './index.js'

const shareUrl = 'https://artifactshare.example/a/abc123def4'

describe('@artifactshare/contract', () => {
  for (const [name, schema] of [
    ['upload', ArtifactUploadFormSchema],
    ['version update', ArtifactVersionUpdateFormSchema],
  ] as const) {
    it(`requires one or more repeated file parts for ${name}`, async () => {
      const form = new FormData()
      form.append('file', new Blob(['# Report']), 'index.md')
      const single = schema.parse({ file: form.getAll('file') })
      expect(single.file).toHaveLength(1)
      expect(single.file[0]).toBe(form.get('file'))
      expect(await single.file[0]!.arrayBuffer()).toEqual(
        await new Blob(['# Report']).arrayBuffer(),
      )

      form.append('file', new Blob(['body {}']), 'assets/style.css')
      const multiple = schema.parse({ file: form.getAll('file') })
      expect(multiple.file.map((file) => file.name)).toEqual([
        'index.md',
        'assets/style.css',
      ])
      for (const invalid of [
        {},
        { file: [] },
        { file: ['text'] },
        { file: [{}] },
      ]) {
        expect(schema.safeParse(invalid).success).toBe(false)
      }
    })
  }

  it('preserves multipart upload metadata wire values', () => {
    const input = {
      file: [new NodeFile([''], 'empty.md')],
      visibility: 'link',
      grant_email: ['reader@example.com', 'editor@example.com'],
      container_id: '',
      link_expires_at: 'null',
      slack_notify: 'false',
    }
    expect(ArtifactUploadFormSchema.parse(input)).toEqual(input)
  })

  it('imports and validates file parts without a global File constructor', async () => {
    vi.stubGlobal('File', undefined)
    vi.resetModules()
    try {
      const contract = await import('./index.js')
      const file = new NodeFile(['# Report'], 'index.md')
      expect(
        contract.ArtifactVersionUpdateFormSchema.parse({ file: [file] })
          .file[0],
      ).toBe(file)
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  })

  it('requires the agent preset for a device project selector', () => {
    const request = {
      client_id: CLI_DEVICE_CLIENT_ID,
      project_selector: 'Launch',
    }
    expect(
      DeviceCodeRequestSchema.parse({ ...request, preset: 'agent' }),
    ).toEqual({
      ...request,
      preset: 'agent',
    })
    expect(DeviceCodeRequestSchema.safeParse(request).success).toBe(false)
    expect(
      DeviceCodeRequestSchema.safeParse({
        ...request,
        preset: 'unrestricted',
      }).success,
    ).toBe(false)
    expect(
      DeviceCodeRequestSchema.parse({ client_id: CLI_DEVICE_CLIENT_ID }),
    ).toEqual({
      client_id: CLI_DEVICE_CLIENT_ID,
    })
  })

  it('accepts only the released CLI client ID on both device requests', () => {
    const token = {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: 'device-code-1',
    }
    for (const client_id of [CLI_DEVICE_CLIENT_ID, 'another-client']) {
      const expected = client_id === CLI_DEVICE_CLIENT_ID
      expect(DeviceCodeRequestSchema.safeParse({ client_id }).success).toBe(
        expected,
      )
      expect(
        DeviceTokenRequestSchema.safeParse({ ...token, client_id }).success,
      ).toBe(expected)
    }
  })

  it('accepts both rotating and legacy refresh wire shapes', () => {
    expect(
      CliAuthRefreshRequestSchema.parse({
        refresh_token: 'asr_legacy',
      }),
    ).toEqual({ refresh_token: 'asr_legacy' })
    expect(
      CliAuthRefreshRequestSchema.parse({
        refresh_token: 'asr_refresh',
        rotation_request_id: 'rotation-1',
      }),
    ).toEqual({
      refresh_token: 'asr_refresh',
      rotation_request_id: 'rotation-1',
    })

    expect(
      CliAuthRefreshResponseSchema.parse({
        access_token: 'ass_session',
        token_type: 'Bearer',
        expires_at: '2026-12-31T00:00:00.000Z',
      }),
    ).toEqual({
      access_token: 'ass_session',
      token_type: 'Bearer',
      expires_at: '2026-12-31T00:00:00.000Z',
    })
    expect(
      CliAuthRefreshResponseSchema.parse({
        access_token: 'ass_session',
        token_type: 'Bearer',
        expires_at: '2026-06-28T00:00:00.000Z',
        refresh_token: 'asr_rotated',
        refresh_token_expires_at: '2026-12-31T00:00:00.000Z',
      }),
    ).toMatchObject({ refresh_token: 'asr_rotated' })
  })

  it('rejects malformed auth and append requests', () => {
    expect(() =>
      CliAuthRefreshRequestSchema.parse({ refresh_token: '' }),
    ).toThrow()
    expect(() =>
      CliAuthRefreshRequestSchema.parse({
        refresh_token: 'asr_refresh',
        rotation_request_id: null,
      }),
    ).toThrow()
    expect(() => ArtifactAppendRequestSchema.parse({ content: '' })).toThrow()
  })

  it('validates representative artifact, upload, and download responses', () => {
    const artifact = ArtifactReadResponseSchema.parse({
      id: 'abc123def4',
      share_url: shareUrl,
      version_id: 'ver123',
      title: 'Report',
      visibility: 'private',
      format: 'markdown',
      content: '# Report',
      size_bytes: 8,
      truncated: false,
      next_offset: null,
      link_expires_at: null,
      project_id: null,
      versions: [
        {
          version_id: 'ver123',
          status: 'published',
          size_bytes: 8,
          created_at: '2026-06-18T00:00:00.000Z',
          published_at: '2026-06-18T00:00:01.000Z',
          is_current: true,
          creator: {
            kind: 'human',
            name: 'Owner',
            email: 'owner@example.com',
            agent_profile_id: null,
          },
        },
      ],
      versions_has_more: false,
    })
    expect(artifact.id).toBe('abc123def4')
    expect(() =>
      ArtifactReadResponseSchema.parse({ ...artifact, comments: [{}] }),
    ).toThrow()
    expect(
      ArtifactReadQueryParamsSchema.parse({
        offset: '200000',
        include: ['versions, comments'],
      }),
    ).toEqual({ offset: '200000', include: ['versions, comments'] })
    expect(() =>
      ArtifactReadQueryParamsSchema.parse({ include: ['versions, owners'] }),
    ).toThrow()

    expect(
      ArtifactUploadResponseSchema.parse({
        id: 'abc123def4',
        versionId: 'ver123',
        artifactKind: 'markdown_page',
        visibility: 'private',
        link_expires_at: null,
        containerId: null,
        shareUrl,
        created: true,
        warnings: [
          {
            code: 'slack_reauthorization_required',
            message: 'Reconnect Slack before the next notification.',
          },
        ],
      }),
    ).toMatchObject({ artifactKind: 'markdown_page' })
    expect(
      ArtifactUploadResponseSchema.parse({
        id: 'site123abc',
        versionId: 'ver123',
        artifactKind: 'static_site',
        shareUrl,
      }),
    ).toMatchObject({ artifactKind: 'static_site' })

    expect(
      DownloadManifestResponseSchema.parse({
        id: 'site123abc',
        share_url: shareUrl,
        version_id: 'ver123',
        artifact_kind: 'static_site',
        files: [
          {
            path: '/index.html',
            size_bytes: 24,
            content_type: 'text/html',
            sha256: 'sha-index',
          },
        ],
        total_size_bytes: 24,
        project_id: 'prj1',
      }),
    ).toMatchObject({ files: [{ path: '/index.html' }] })

    expect(() =>
      DownloadManifestResponseSchema.parse({
        id: 'site123abc',
        share_url: shareUrl,
        version_id: 'ver123',
        artifact_kind: 'static_site',
        files: [{ path: '/index.html', size_bytes: '24' }],
        total_size_bytes: 24,
        project_id: null,
      }),
    ).toThrow()
  })

  it('accepts omitted response metadata supported by existing CLI callers', () => {
    // packages/cli/src/artifacts-get.test.ts and output.ts accept these omissions.
    const artifact = {
      id: 'abc123def4',
      share_url: shareUrl,
      version_id: 'ver123',
      title: 'Report',
      visibility: 'private',
      format: 'markdown',
      content: '# Report',
      size_bytes: 8,
      truncated: false,
      next_offset: null,
    }
    expect(ArtifactReadResponseSchema.parse(artifact)).toEqual(artifact)

    // artifactsListSuccessFields still requires project_id and pagination fields.
    const list = {
      artifacts: [
        {
          id: 'abc123def4',
          title: 'Weekly report',
          share_url: shareUrl,
          visibility: 'private',
          updated_at: '2026-06-18T00:00:00.000Z',
          project_id: null,
        },
      ],
      limit: 50,
      has_more: false,
      next_cursor: null,
    }
    expect(ArtifactsListResponseSchema.parse(list)).toEqual(list)
    expect(
      ArtifactsListResponseSchema.safeParse({
        ...list,
        artifacts: [{ ...list.artifacts[0], project_id: undefined }],
      }).success,
    ).toBe(false)
    expect(
      ArtifactsListResponseSchema.safeParse({
        ...list,
        artifacts: [{ ...list.artifacts[0], artifact_kind: null }],
      }).success,
    ).toBe(false)
    expect(
      ArtifactsListResponseSchema.parse({
        ...list,
        artifacts: [{ ...list.artifacts[0], link_expires_at: null }],
      }).artifacts[0]?.link_expires_at,
    ).toBeNull()

    // packages/cli/src/download.test.ts serves manifests without project_id.
    const manifest = {
      id: 'abc123def4',
      share_url: shareUrl,
      version_id: 'ver123',
      artifact_kind: 'markdown_page',
      files: [
        {
          path: '/index.md',
          size_bytes: 8,
          content_type: 'text/markdown',
          sha256: 'sha-index',
        },
      ],
      total_size_bytes: 8,
    }
    expect(DownloadManifestResponseSchema.parse(manifest)).toEqual(manifest)
    expect(
      DownloadManifestResponseSchema.parse({
        ...manifest,
        project_id: null,
      }).project_id,
    ).toBeNull()

    // packages/cli/src/comments.test.ts serves this minimal list response.
    const comments = { artifact_id: 'abc123def4', comments: [] }
    expect(CommentsListResponseSchema.parse(comments)).toEqual(comments)
    expect(
      CommentsListResponseSchema.parse({
        ...comments,
        share_url: null,
      }).share_url,
    ).toBeNull()
  })

  it('accepts null or omitted edit and move metadata without changing the wire shape', () => {
    // editData and moveData normalize missing URLs; editData also fills missing expiry.
    for (const artifact of [
      { id: 'abc123def4' },
      { id: 'abc123def4', url: null },
      { id: 'abc123def4', url: shareUrl },
    ]) {
      for (const share of [
        { visibility: 'private' },
        { visibility: 'private', link_expires_at: null },
        { visibility: 'link', link_expires_at: '2026-12-31T00:00:00.000Z' },
      ]) {
        const edit = {
          artifact,
          title: 'Report',
          destination: { type: 'home', project_id: null },
          share,
        }
        expect(CliEditResponseSchema.parse(edit)).toEqual(edit)
      }
      const move = {
        artifact,
        destination: { type: 'home', project_id: null },
        share: { visibility: 'private', project_audience_may_change: false },
      }
      expect(CliMoveResponseSchema.parse(move)).toEqual(move)
    }
  })

  it('accepts null or omitted share URLs for every comment mutation', () => {
    // Each comment mutation runner passes share_url through configString.
    const thread = {
      id: 'thr1',
      message_count: 0,
      reply_count: 0,
      older_cursor: null,
      status: 'open',
      resolved_at: null,
      created_at: '2026-06-10T00:00:00.000Z',
      updated_at: '2026-06-10T00:00:00.000Z',
      anchor: { kind: 'artifact', quoted_text: null, state: null },
      messages: [],
    }
    const base = { artifact_id: 'abc123def4', thread_id: 'thr1' }
    for (const [schema, response] of [
      [CommentPostResponseSchema, { ...base, thread, reply: false }],
      [CommentActionResponseSchema, { ...base, thread }],
      [
        CommentDeleteResponseSchema,
        { ...base, deleted: true, thread_deleted: true },
      ],
    ] as const) {
      for (const metadata of [
        {},
        { share_url: null },
        { share_url: shareUrl },
      ]) {
        const payload = { ...response, ...metadata }
        expect(schema.parse(payload)).toEqual(payload)
      }
      expect(schema.safeParse({ ...response, share_url: 123 }).success).toBe(
        false,
      )
    }
  })

  it('accepts whoami identity responses with or without auth metadata', () => {
    const identity = {
      user: { id: 'u1', email: 'owner@example.com' },
      workspace: { id: 'w1', hosted_domain: null },
    }
    expect(CliWhoamiResponseSchema.parse(identity)).toEqual(identity)
    const full = { ...identity, auth: { kind: 'bearer_or_session' } }
    expect(CliWhoamiResponseSchema.parse(full)).toEqual(full)
    for (const invalid of [
      { user: identity.user },
      { workspace: identity.workspace },
      { ...identity, user: { email: identity.user.email } },
      { ...identity, workspace: { id: 'w1' } },
      { ...identity, auth: {} },
      { ...identity, auth: null },
    ]) {
      expect(CliWhoamiResponseSchema.safeParse(invalid).success).toBe(false)
    }
  })

  it('accepts minimal doctor responses and preserves full route metadata', () => {
    // doctor.test.ts serves the minimal response and authority without auth.kind.
    const minimal = {
      auth: { ok: true },
      user: { email: 'owner@example.com' },
      upload: { ok: true },
    }
    expect(CliDoctorResponseSchema.parse(minimal)).toEqual(minimal)
    const authority = { preset: 'agent', project_id: 'prj1' }
    const scoped = { ...minimal, auth: { ...minimal.auth, authority } }
    expect(CliDoctorResponseSchema.parse(scoped)).toEqual(scoped)
    const full = {
      ...minimal,
      user: { ...minimal.user, id: 'u1' },
      workspace: { id: 'w1', hosted_domain: null },
      auth: { ...minimal.auth, kind: 'bearer_or_session', authority },
    }
    expect(CliDoctorResponseSchema.parse(full)).toEqual(full)
    // Doctor compatibility must not relax whoami's separate identity contract.
    expect(CliWhoamiResponseSchema.safeParse(minimal).success).toBe(false)
  })

  for (const [name, schema] of [
    ['append', ArtifactAppendResponseSchema],
    ['version update', ArtifactVersionUpdateResponseSchema],
  ] as const) {
    it(`accepts a version-only ${name} response before CLI fallback`, () => {
      // Both runners fill id/shareUrl before updateSuccessFields checks version.id.
      const minimal = { versionId: 'ver123' }
      expect(schema.parse(minimal)).toEqual(minimal)
      const full = {
        ...minimal,
        id: 'abc123def4',
        shareUrl,
        artifactKind: 'markdown_page',
      }
      expect(schema.parse(full)).toEqual(full)
      for (const invalid of [{}, { versionId: null }, { versionId: '' }]) {
        expect(schema.safeParse(invalid).success).toBe(false)
      }
    })
  }

  it('bounds trimmed project selectors by Unicode code points without changing the wire value', () => {
    // loginProjectSelector and normalizeProjectSelector both trim and count code points.
    for (const project_selector of [
      '😀'.repeat(61),
      '😀'.repeat(120),
      `  ${'界'.repeat(120)}  `,
      ` \t${'😀'.repeat(120)}\n`,
      ' x ',
    ]) {
      const request = {
        client_id: 'artifactshare-cli',
        preset: 'agent',
        project_selector,
      }
      expect(DeviceCodeRequestSchema.parse(request)).toEqual(request)
    }
    for (const project_selector of [
      '',
      ' \t\n',
      '😀'.repeat(121),
      ` ${'界'.repeat(121)} `,
    ]) {
      expect(
        DeviceCodeRequestSchema.safeParse({
          client_id: 'artifactshare-cli',
          preset: 'agent',
          project_selector,
        }).success,
      ).toBe(false)
    }
  })

  it('bounds agents after trimming and preserves empty or padded wire values', () => {
    // The comments route treats trimmed empty strings as absent and uses string.length.
    for (const agent of [
      '',
      ' '.repeat(31),
      ' \t\n',
      `  ${'a'.repeat(30)}  `,
      ` ${'😀'.repeat(15)} `,
    ]) {
      const request = { body: 'Comment', agent }
      expect(CommentPostRequestSchema.parse(request)).toEqual(request)
      expect(CommentRequestSchema.parse(request)).toEqual(request)
    }
    for (const agent of [` ${'a'.repeat(31)} `, '😀'.repeat(16)]) {
      const request = { body: 'Comment', agent }
      expect(CommentPostRequestSchema.safeParse(request).success).toBe(false)
      expect(CommentRequestSchema.safeParse(request).success).toBe(false)
    }
  })

  for (const [name, schema] of [
    ['comment post', CommentPostRequestSchema],
    ['comment request', CommentRequestSchema],
  ] as const) {
    it(`rejects quotes on replies and requires quotes for context in ${name}`, () => {
      for (const context of [
        {},
        { quote_before: 'lead ' },
        { quote_after: ' tail' },
        { quote_before: 'lead ', quote_after: ' tail' },
      ]) {
        const quoted = { body: 'Comment', quote: 'exact text', ...context }
        expect(schema.parse(quoted)).toEqual(quoted)
        expect(schema.safeParse({ ...quoted, reply_to: 'thr1' }).success).toBe(
          false,
        )
      }
      const reply = { body: 'Reply', reply_to: 'thr1' }
      expect(schema.parse(reply)).toEqual(reply)
      for (const context of [
        { quote_before: 'lead ' },
        { quote_after: ' tail' },
        { quote_before: 'lead ', quote_after: ' tail' },
      ]) {
        expect(schema.safeParse({ body: 'Comment', ...context }).success).toBe(
          false,
        )
        expect(schema.safeParse({ ...reply, ...context }).success).toBe(false)
      }
    })
  }

  it('keeps comment actions separate from post payloads', () => {
    const list = CommentsListResponseSchema.parse({
      artifact_id: 'abc123def4',
      share_url: shareUrl,
      comments: [
        {
          id: 'thr1',
          message_count: 1,
          reply_count: 0,
          older_cursor: null,
          status: 'open',
          resolved_at: null,
          created_at: '2026-06-10T00:00:00.000Z',
          updated_at: '2026-06-10T00:00:00.000Z',
          anchor: { kind: 'artifact', quoted_text: null, state: null },
          messages: [
            {
              message_id: 'msg1',
              author_name: 'Coji',
              author_email: 'owner@example.com',
              agent: null,
              body: 'First comment',
              created_at: '2026-06-10T00:00:00.000Z',
              updated_at: '2026-06-10T00:00:00.000Z',
            },
          ],
        },
      ],
      has_more: false,
    })
    expect(list.comments).toHaveLength(1)

    expect(
      CommentRequestSchema.parse({
        body: 'Please fix this',
        quote: 'exact text',
        quote_before: 'lead ',
        quote_after: ' tail',
      }),
    ).toMatchObject({ quote: 'exact text' })
    expect(
      CommentRequestSchema.parse({
        action: 'delete',
        thread_id: 'thr1',
      }),
    ).toEqual({ action: 'delete', thread_id: 'thr1' })
    expect(() =>
      CommentRequestSchema.parse({
        body: 'missing quote',
        quote_before: 'context',
      }),
    ).toThrow()
    expect(() =>
      CommentRequestSchema.parse({ action: 'resolve', thread_id: '' }),
    ).toThrow()
  })

  it('preserves edit dispatch and rejects malformed actions instead of posting', () => {
    const edit = { action: 'edit', message_id: 'msg1', body: 'Updated comment' }
    expect(CommentRequestSchema.parse(edit)).toEqual(edit)
    for (const payload of [
      { ...edit, message_id: '' },
      { action: 'edit', body: 'Missing message id' },
      { ...edit, body: '' },
      { ...edit, action: 'unknown' },
      { ...edit, action: null },
    ]) {
      expect(CommentRequestSchema.safeParse(payload).success).toBe(false)
    }
    expect(CommentRequestSchema.parse({ body: 'New comment' })).toEqual({
      body: 'New comment',
    })
  })

  it('describes the existing browser device verification and decision payloads', () => {
    expect(DeviceVerifyQuerySchema.parse({ user_code: 'ABCD1234' })).toEqual({
      user_code: 'ABCD1234',
    })
    expect(DeviceDenyRequestSchema.parse({ userCode: 'ABCD1234' })).toEqual({
      userCode: 'ABCD1234',
    })
    expect(DeviceApproveRequestSchema.parse({ userCode: 'ABCD1234' })).toEqual({
      userCode: 'ABCD1234',
    })
    expect(
      DeviceApproveRequestSchema.parse({
        userCode: 'ABCD1234',
        project_id: 'prj1',
      }),
    ).toEqual({ userCode: 'ABCD1234', project_id: 'prj1' })
    for (const status of [
      'pending',
      'approved',
      'denied',
      'expired',
      'used',
      'already_handled',
    ]) {
      expect(DeviceVerifyResponseSchema.parse({ status })).toEqual({ status })
    }
    expect(DeviceVerifyResponseSchema.parse({})).toEqual({})
    for (const value of [null, { status: 1 }]) {
      expect(DeviceVerifyResponseSchema.safeParse(value).success).toBe(false)
    }
    for (const value of [
      {},
      { user_code: '' },
      { user_code: null },
      { userCode: 'ABCD1234' },
    ]) {
      expect(DeviceVerifyQuerySchema.safeParse(value).success).toBe(false)
    }
    for (const value of [
      {},
      { userCode: '' },
      { userCode: null },
      { user_code: 'ABCD1234' },
    ]) {
      expect(DeviceDenyRequestSchema.safeParse(value).success).toBe(false)
    }
    expect(CLI_API_ENDPOINTS.deviceVerify).toMatchObject({
      path: '/api/auth/device',
      method: 'GET',
      auth: 'public',
      errorStatuses: [400],
    })
    expect(CLI_API_ENDPOINTS.deviceDeny).toMatchObject({
      path: '/api/auth/device/deny',
      method: 'POST',
      auth: 'session',
      errorStatuses: [400, 401, 403],
    })
    expect(CLI_API_ENDPOINTS.deviceApproval.auth).toBe('session')
    expect(CLI_API_ENDPOINTS.deviceApprove.auth).toBe('session')
  })

  it('includes concrete route and adapter failure statuses', () => {
    for (const endpoint of [
      CLI_API_ENDPOINTS.artifactAppend,
      CLI_API_ENDPOINTS.artifactVersionUpdate,
      CLI_API_ENDPOINTS.artifactUpload,
    ]) {
      expect(endpoint.errorStatuses).toContain(404)
    }
    expect(CLI_API_ENDPOINTS.artifactAppend.errorStatuses).toContain(415)
    expect(CLI_API_ENDPOINTS.artifactUpload.errorStatuses).toContain(500)
    for (const endpoint of [
      CLI_API_ENDPOINTS.commentsPostOrAction,
      CLI_API_ENDPOINTS.projectsCreate,
      CLI_API_ENDPOINTS.projectEdit,
      CLI_API_ENDPOINTS.artifactEdit,
      CLI_API_ENDPOINTS.artifactMove,
    ]) {
      expect(endpoint.errorStatuses).toContain(405)
    }
    for (const endpoint of [
      CLI_API_ENDPOINTS.artifactDownloadManifest,
      CLI_API_ENDPOINTS.artifactDownloadFile,
    ]) {
      expect(endpoint.errorStatuses).toContain(400)
    }
    // A valid scoped bearer can be rejected before any route adapter runs.
    for (const endpoint of Object.values(CLI_API_ENDPOINTS)) {
      if (endpoint.auth === 'bearer_or_session') {
        expect(endpoint.errorStatuses).toContain(403)
      }
    }
  })

  it('validates mutation and identity response contracts', () => {
    expect(
      ArtifactDeleteResponseSchema.parse({
        id: 'abc123def4',
        deleted: true,
      }),
    ).toEqual({ id: 'abc123def4', deleted: true })
    expect(CliMoveRequestSchema.parse({ destination: 'home' })).toEqual({
      destination: 'home',
    })
    expect(
      CliMoveResponseSchema.parse({
        artifact: { id: 'abc123def4', url: shareUrl },
        destination: { type: 'home', project_id: null },
        share: { visibility: 'private', project_audience_may_change: false },
      }),
    ).toMatchObject({ destination: { type: 'home' } })
    expect(() =>
      CliEditRequestSchema.parse({ visibility: 'unsupported' }),
    ).toThrow()
    expect(() => ProjectEditRequestSchema.parse({})).toThrow()
    expect(
      ProjectCreateRequestSchema.parse({
        name: 'Launch review',
        description: null,
        base_visibility: 'private',
      }),
    ).toMatchObject({ base_visibility: 'private' })
    expect(
      CliWhoamiResponseSchema.parse({
        user: { id: 'u1', email: 'owner@example.com' },
        workspace: { id: 'w1', hosted_domain: null },
        auth: { kind: 'bearer_or_session' },
      }),
    ).toMatchObject({ workspace: { id: 'w1' } })
    expect(
      CliDoctorResponseSchema.parse({
        user: { id: 'u1', email: 'owner@example.com' },
        workspace: { id: 'w1', hosted_domain: 'example.com' },
        auth: {
          kind: 'bearer_or_session',
          ok: true,
          authority: { preset: 'agent', project_id: 'prj1' },
        },
        upload: {
          ok: false,
          code: 'self-upload-disabled',
          message: 'Sign in.',
        },
      }),
    ).toMatchObject({ auth: { authority: { preset: 'agent' } } })
  })

  it('validates project, resolve, device auth, and shared error payloads', () => {
    expect(
      ProjectsListResponseSchema.parse({
        projects: [
          {
            id: 'prj1',
            name: 'Launch review',
            description: null,
            base_visibility: 'workspace',
            file_count: 3,
            updated_at: '2026-06-09T00:00:00.000Z',
          },
        ],
      }),
    ).toMatchObject({ projects: [{ id: 'prj1' }] })
    expect(
      ProjectEditResponseSchema.parse({
        project: {
          id: 'prj1',
          name: 'Launch review',
          description: null,
          base_visibility: 'workspace',
          file_count: 3,
          archived: false,
        },
        audience: ['viewer@example.com'],
      }),
    ).toMatchObject({ project: { archived: false } })
    expect(
      ResolveResponseSchema.parse({
        query: 'Weekly report',
        candidates: [
          {
            kind: 'artifact',
            id: 'abc123def4',
            title: 'Weekly report',
            artifact_kind: 'html_page',
            visibility: 'private',
            project: null,
            owner: { id: 'u1', email: 'owner@example.com' },
            updated_at: '2026-06-18T00:00:00.000Z',
            match: { kind: 'title', confidence: 'exact' },
          },
        ],
        has_more: false,
      }),
    ).toMatchObject({ candidates: [{ kind: 'artifact' }] })

    expect(
      DeviceCodeRequestSchema.parse({
        client_id: 'artifactshare-cli',
        preset: 'agent',
        device_name: 'laptop',
        project_selector: 'Launch review',
      }),
    ).toMatchObject({ preset: 'agent' })
    expect(
      DeviceCodeResponseSchema.parse({
        device_code: 'device-code-1',
        user_code: 'ABCD1234',
        verification_uri: 'https://artifactshare.example/device',
        expires_in: 600,
        interval: 5,
      }),
    ).toMatchObject({ user_code: 'ABCD1234' })
    expect(
      DeviceTokenRequestSchema.parse({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: 'device-code-1',
        client_id: 'artifactshare-cli',
      }),
    ).toMatchObject({ client_id: 'artifactshare-cli' })
    expect(
      DeviceTokenResponseSchema.parse({
        access_token: 'ass_session',
        token_type: 'Bearer',
        expires_in: 3600,
      }),
    ).toMatchObject({ access_token: 'ass_session' })
    expect(() =>
      DeviceTokenResponseSchema.parse({
        access_token: 'ass_session',
        token_type: 'Basic',
      }),
    ).toThrow()

    expect(
      ApiErrorResponseSchema.parse({
        error: {
          code: 'validation-failed',
          message: 'Invalid request.',
          details: { field: 'name' },
        },
      }),
    ).toMatchObject({ error: { code: 'validation-failed' } })
    expect(CLI_API_ENDPOINTS.authRefresh.errorStatuses).toContain(401)
    expect(CLI_API_ENDPOINTS.artifactUpload.path).toBe(
      '/api/shareables/uploads',
    )
  })

  it('preserves the old payload field names instead of normalizing them', () => {
    const parsed = CliEditRequestSchema.parse({
      title: 'Renamed',
      link_expires_at: null,
      destination: { project_id: 'prj1' },
    })
    expect(parsed).toEqual({
      title: 'Renamed',
      link_expires_at: null,
      destination: { project_id: 'prj1' },
    })
  })
})

describe('version labels', () => {
  it.each([0, -1, 1.5, null, '2'])(
    'rejects invalid update number %j',
    (number) => {
      expect(
        ArtifactVersionUpdateResponseSchema.safeParse({
          versionId: 'ver123',
          number,
        }).success,
      ).toBe(false)
    },
  )
  it.each([null, 'Stored label'])(
    'accepts legacy update label %j without a number',
    (label) => {
      const response = { versionId: 'ver123', label }
      expect(ArtifactVersionUpdateResponseSchema.parse(response)).toEqual(
        response,
      )
    },
  )
  it.each(['Cafe\u0301', null])(
    'preserves update response label %j',
    (label) => {
      const response = { versionId: 'ver123', label, number: 2 }
      expect(ArtifactVersionUpdateResponseSchema.parse(response)).toEqual(
        response,
      )
    },
  )
  it('normalizes only input and preserves omission', () => {
    expect(ArtifactVersionUpdateQuerySchema.parse({})).toEqual({})
    expect(
      VersionLabelInputSchema.parse('\u3000Cafe\u0301  日本語 👩‍💻\u00a0'),
    ).toBe('Café  日本語 👩‍💻')
    expect(VersionLabelSchema.parse('Cafe\u0301')).toBe('Cafe\u0301')
    expect(VersionLabelInputSchema.parse('😀'.repeat(80))).toBe('😀'.repeat(80))
    expect(VersionLabelInputSchema.parse('e\u0301'.repeat(80))).toBe(
      'é'.repeat(80),
    )
    expect(VersionLabelInputSchema.parse('\u0301')).toBe('\u0301')
  })
  it('preserves optional output fields without normalizing stored labels', () => {
    const version = {
      version_id: 'v1',
      status: 'published',
      size_bytes: 1,
      created_at: '2026-09-01T00:00:00Z',
      published_at: null,
      is_current: true,
      creator: null,
    }
    expect(ArtifactVersionSchema.parse(version)).toEqual(version)
    expect(
      ArtifactVersionSchema.parse({ ...version, label: 'Cafe\u0301' }).label,
    ).toBe('Cafe\u0301')
  })
  it.each([
    '',
    ' \u3000',
    'x'.repeat(81),
    '😀'.repeat(81),
    'x\ny',
    'x\n',
    'x\r',
    'x\u2028',
    'x\ty',
    'x\ry',
    '\u0000',
    '\u007f',
    '\u202e',
    '\u2066',
    '\ud800',
    '\udc00',
    '\u200b',
    '\u200d',
    '\u200d \u200d',
    '\u034f',
    '\ufe0f',
    '\u115f',
    '\u200d\ufe0f\u034f',
    '\u2028',
  ])('rejects invalid label %j', (label) => {
    expect(VersionLabelInputSchema.safeParse(label).success).toBe(false)
  })
})

describe('comment position compatibility', () => {
  it('parses older text anchors and retains optional position states', () => {
    const old = {
      kind: 'text',
      quoted_text: 'original quote',
      state: 'orphaned',
    }
    expect(CommentAnchorSchema.parse(old)).toEqual(old)
    for (const position_state of ['attached', 'needs-check', 'unchecked']) {
      const anchor = {
        ...old,
        state: position_state === 'attached' ? 'attached' : 'orphaned',
        position_state,
      }
      expect(CommentAnchorSchema.parse(anchor)).toEqual(anchor)
    }
    expect(
      CommentAnchorSchema.safeParse({ ...old, position_state: 'checking' })
        .success,
    ).toBe(false)
  })
  it('PDF page anchors keep the artifact kind and carry page and version together', () => {
    const page = {
      kind: 'artifact',
      quoted_text: null,
      state: null,
      page_number: 12,
      version_id: 'v1',
      version_number: 3,
    }
    expect(CommentAnchorSchema.parse(page)).toEqual(page)
    const deleted = { ...page, version_id: null, version_number: null }
    expect(CommentAnchorSchema.parse(deleted)).toEqual(deleted)
    for (const malformed of [
      { ...page, page_number: 0 },
      { ...page, page_number: 100_001 },
      { ...page, page_number: 1.5 },
      { ...page, version_number: undefined },
      { ...page, version_id: undefined },
      { kind: 'artifact', quoted_text: null, state: null, version_id: 'v1' },
      { kind: 'text', quoted_text: 'w', state: 'attached', page_number: 12 },
    ])
      expect(CommentAnchorSchema.safeParse(malformed).success).toBe(false)
    // A released client's artifact anchor parses the page anchor unchanged.
    const released = z.union([
      z.object({
        kind: z.literal('artifact'),
        quoted_text: z.null(),
        state: z.null(),
      }),
      z.object({
        kind: z.literal('text'),
        quoted_text: z.string(),
        state: z.enum(['attached', 'orphaned']),
      }),
    ])
    expect(released.parse(page)).toEqual({
      kind: 'artifact',
      quoted_text: null,
      state: null,
    })
  })
  it('older non-strict clients strip new fields without rejecting responses', () => {
    const legacy = z.object({
      kind: z.literal('text'),
      quoted_text: z.string(),
      state: z.enum(['attached', 'orphaned']),
    })
    const old = { kind: 'text', quoted_text: 'word', state: 'attached' }
    expect(
      legacy.parse({
        ...old,
        quote_before: '',
        quote_after: ' tail',
        version_id: null,
        ambiguous_at_creation: false,
      }),
    ).toEqual(old)
  })
  it('retains optional stored metadata and strips internal fields', () => {
    const old = { kind: 'text', quoted_text: 'word', state: 'orphaned' }
    for (const ambiguous_at_creation of [false, true]) {
      for (const version_id of ['v1', null]) {
        const anchor = {
          ...old,
          locus: { headings: ['Teams', 'Training'], block_text: 'text' },
          quote_before: ' lead ',
          quote_after: '',
          version_id,
          ambiguous_at_creation,
        }
        expect(
          CommentAnchorSchema.parse({
            ...anchor,
            css_path: 'p',
            text_start: 1,
          }),
        ).toEqual(anchor)
      }
    }
    // Static-site page locations round-trip; older anchors omit them.
    for (const target_path of ['/docs/page.html', '/index.html#/billing']) {
      const anchor = { ...old, target_path }
      expect(CommentAnchorSchema.parse(anchor)).toEqual(anchor)
    }
    for (const field of [
      'quote_before',
      'quote_after',
      'version_id',
      'target_path',
      'ambiguous_at_creation',
    ]) {
      expect(
        CommentAnchorSchema.safeParse({ ...old, [field]: 42 }).success,
      ).toBe(false)
    }
  })
  it('accepts exact context boundary spaces up to 400 characters and empty context', () => {
    for (const context of ['', 'a'.repeat(399) + ' ']) {
      const input = {
        body: 'Check',
        quote: 'text',
        quote_before: context,
        quote_after: ' after',
      }
      expect(CommentRequestSchema.parse(input)).toEqual(input)
    }
    expect(
      CommentRequestSchema.safeParse({
        body: 'Check',
        quote: 'text',
        quote_before: 'a'.repeat(401),
      }).success,
    ).toBe(false)
  })
})

describe('version retention edit contract', () => {
  it.each([1, 2, 8760, null])('accepts retention %s', (retain_versions) => {
    expect(CliEditRequestSchema.parse({ retain_versions })).toEqual({
      retain_versions,
    })
  })
  it.each([0, -1, 1.5, '2', Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid retention %s',
    (retain_versions) => {
      expect(CliEditRequestSchema.safeParse({ retain_versions }).success).toBe(
        false,
      )
    },
  )
})

it('static-site inheritance query requires a single nonempty base and matching expectation', () => {
  expect(
    ArtifactVersionUpdateQuerySchema.parse({
      artifact_kind: 'static_site',
      base_version: 'v1',
      delete_path: ['data/old.parquet', 'old.js'],
    }),
  ).toMatchObject({ base_version: 'v1' })
  for (const input of [
    { base_version: 'v1' },
    { artifact_kind: 'static_site', base_version: '' },
    { artifact_kind: 'static_site', base_version: ['v1', 'v2'] },
    { artifact_kind: 'static_site', delete_path: ['old.js'] },
    {
      artifact_kind: 'static_site',
      base_version: 'v1',
      expected_version: 'v2',
    },
  ])
    expect(ArtifactVersionUpdateQuerySchema.safeParse(input).success).toBe(
      false,
    )
  expect(ArtifactVersionUpdateFormSchema.safeParse({ file: [] }).success).toBe(
    false,
  )
})

it.each(['', '   '])(
  'treats empty expected_version %j as absent with or without a base',
  (expected_version) => {
    for (const base_version of [undefined, 'v1']) {
      expect(
        ArtifactVersionUpdateQuerySchema.parse({
          artifact_kind: 'static_site',
          base_version,
          expected_version,
        }),
      ).toMatchObject({ expected_version: undefined, base_version })
    }
  },
)

it.each(['private', 'workspace', 'project', 'link'])(
  'accepts edit visibility %s with any syntactic destination',
  (visibility) => {
    for (const destination of [undefined, 'home', { project_id: 'prj1' }]) {
      const input = {
        visibility,
        ...(destination === undefined ? {} : { destination }),
      }
      expect(CliEditRequestSchema.parse(input)).toEqual(input)
    }
  },
)
it('rejects unsupported visibility and empty edits', () => {
  expect(
    CliEditRequestSchema.safeParse({ visibility: 'unsupported' }).success,
  ).toBe(false)
  expect(CliEditRequestSchema.safeParse({}).success).toBe(false)
})

describe('publisher device contracts', () => {
  const request = { client_id: CLI_DEVICE_CLIENT_ID, preset: 'publisher' }
  it.each([
    undefined,
    null,
    '',
    ' ',
    '<script>',
    'a/b',
    'a\nb',
    'a\u0000b',
    'x'.repeat(101),
    '\u0301',
    ...[
      '\u3164',
      '\u115f',
      '\u1160',
      '\u034f',
      '\u17b4',
      '\u17b5',
      '\uffa0',
      '\ufe0f',
      '\u200d',
    ].flatMap((character) => [character, `Reports${character}`]),
  ])('rejects invalid publisher name %j', (device_name) => {
    expect(
      DeviceCodeRequestSchema.safeParse({ ...request, device_name }).success,
    ).toBe(false)
  })
  it('normalizes names and counts Unicode code points', () => {
    expect(
      DeviceCodeRequestSchema.parse({
        ...request,
        device_name: '  Cafe\u0301 (Reports)_1  ',
      }).device_name,
    ).toBe('Café (Reports)_1')
    expect(
      DeviceCodeRequestSchema.safeParse({
        ...request,
        device_name: '𐐀'.repeat(100),
      }).success,
    ).toBe(true)
    expect(
      DeviceCodeRequestSchema.safeParse({
        ...request,
        device_name: '𐐀'.repeat(101),
      }).success,
    ).toBe(false)
    expect(
      DeviceCodeRequestSchema.safeParse({
        ...request,
        device_name: 'Reports',
        project_selector: 'Project',
      }).success,
    ).toBe(false)
  })
  it('requires an explicit approval choice without forged new-client ids', () => {
    expect(
      DeviceApproveRequestSchema.safeParse({
        userCode: 'ABCD1234',
        publisher: { mode: 'create-new', client_id: 'forged' },
      }).success,
    ).toBe(false)
    expect(
      DeviceApproveRequestSchema.safeParse({
        userCode: 'ABCD1234',
        publisher: { mode: 'continue-existing' },
      }).success,
    ).toBe(false)
    expect(
      DeviceApproveRequestSchema.parse({
        userCode: 'ABCD1234',
        publisher: { mode: 'continue-existing', client_id: 'client1' },
      }).publisher,
    ).toEqual({ mode: 'continue-existing', client_id: 'client1' })
  })
})

describe('refresh credential device names', () => {
  it.each([undefined, null, '', 'x'.repeat(100)])(
    'accepts bounded optional name %j',
    (device_name) => {
      expect(
        CliAuthRefreshCredentialsRequestSchema.safeParse({ device_name })
          .success,
      ).toBe(true)
    },
  )
  it('rejects names longer than 100 characters', () => {
    expect(
      CliAuthRefreshCredentialsRequestSchema.safeParse({
        device_name: 'x'.repeat(101),
      }).success,
    ).toBe(false)
  })
})

it('publisher readback extends the legacy object without widening its shape', async () => {
  const c = await import('./index.js')
  expect(c.ArtifactReadResponseSchema.shape.content).toBeDefined()
  const metadata = {
    id: 'abc123def4',
    share_url: 'https://example.test/s/abc123def4',
    version_id: 'version1',
    artifact_kind: 'static_site',
    title: 'Report',
    visibility: 'private',
    project_id: null,
    link_expires_at: null,
    retain_versions: 2,
    version_count: 2,
    total_size_bytes: 100,
  }
  expect(
    c.PublisherArtifactReadResponseSchema.safeParse(metadata).success,
  ).toBe(true)
  expect(c.ArtifactReadResponseSchema.safeParse(metadata).success).toBe(false)
  for (const value of [
    {},
    { retain_versions: 0 },
    { retain_versions: 1, title: '' },
    { retain_versions: null, visibility: null },
  ])
    expect(c.PublisherRetentionRequestSchema.safeParse(value).success).toBe(
      false,
    )
  for (const retain_versions of [1, 24, null])
    expect(
      c.PublisherRetentionRequestSchema.safeParse({ retain_versions }).success,
    ).toBe(true)
  expect(
    c.PublisherAdoptRequestSchema.safeParse({ publisher_client_id: 'client1' })
      .success,
  ).toBe(true)
  expect(
    c.PublisherAdoptRequestSchema.safeParse({
      publisher_client_id: 'client1',
      owner: 'owner1',
    }).success,
  ).toBe(false)
})

it('adoption documents JSON content type rejection', () => {
  expect(CLI_API_ENDPOINTS.artifactAdopt.errorStatuses).toContain(415)
})

it('artifact IDs use exactly ten lowercase ASCII letters or digits', async () => {
  const { ArtifactIdSchema, ArtifactsListEntrySchema } =
    await import('./index.js')
  for (const id of ['abc123def4', '0123456789', 'abcdefghij']) {
    expect(ArtifactIdSchema.safeParse(id).success).toBe(true)
  }
  for (const id of [
    null,
    123,
    '',
    'short',
    'abcdefghijk',
    '.',
    '..',
    'a/b',
    'a\\b',
    '/abs',
    'C:x',
    '\\\\server\\x',
    '\0',
    'CON',
    'abc123def.',
    'abc123def ',
    'ABC123DEF4',
  ]) {
    expect(ArtifactIdSchema.safeParse(id).success).toBe(false)
    expect(ArtifactsListEntrySchema.shape.id.safeParse(id).success).toBe(false)
    expect(DownloadManifestResponseSchema.shape.id.safeParse(id).success).toBe(
      false,
    )
  }
})

it('preserves shared skill identities in actions and nested automatic updates', async () => {
  const { SkillsActionDataSchema, SkillAutoUpdateContainerSchema } =
    await import('./index.js')
  const aliases = [
    {
      tool: 'codex',
      scope: 'user',
      path: '/synthetic/agents/SKILL.md',
      folder_path: '/synthetic/agents',
    },
    {
      tool: 'claude',
      scope: 'user',
      path: '/synthetic/claude/SKILL.md',
      folder_path: '/synthetic/claude',
    },
  ]
  const target = {
    ...aliases[0],
    aliases,
    resolved_folder_path: '/synthetic/agents',
    action: 'updated',
    installed_version: 1,
    bundled_version: 2,
  }
  expect(
    SkillsActionDataSchema.parse({ dry_run: false, targets: [target] })
      .targets[0]?.aliases,
  ).toEqual(aliases)
  expect(
    SkillAutoUpdateContainerSchema.parse({
      skills: { auto_update: { targets: [target] } },
    }).skills?.auto_update?.targets[0]?.resolved_folder_path,
  ).toBe('/synthetic/agents')
  const unavailable = {
    tool: 'claude',
    scope: 'user',
    path: null,
    folder_path: null,
    aliases: [{ tool: 'claude', scope: 'user', path: null, folder_path: null }],
    resolved_folder_path: null,
    action: 'skipped',
    hint: 'Restore the directory link.',
  }
  expect(
    SkillsActionDataSchema.parse({ dry_run: false, targets: [unavailable] })
      .targets[0],
  ).toEqual(unavailable)
})

it('preserves interrupted update diagnostics in doctor target rows', async () => {
  const { DoctorSkillsDataSchema } = await import('./index.js')
  const parsed = DoctorSkillsDataSchema.parse({
    bundled_version: 2,
    update_available: true,
    update_command: 'artifactshare ai-tools update --json',
    targets: [
      {
        tool: 'codex',
        scope: 'user',
        path: '/synthetic/agents/SKILL.md',
        folder_path: '/synthetic/agents',
        complete: false,
        current: false,
        older_version: true,
        missing_files: [],
        different_files: [],
        modified_files: [],
        ownership_manifest: 'valid',
        installed: true,
        managed: true,
        installed_version: 1,
        update_available: true,
        update_command:
          'artifactshare ai-tools update --tool codex --scope user --json',
        interrupted_update: true,
      },
    ],
  })
  expect(parsed.targets[0]?.interrupted_update).toBe(true)
})

it('preserves optional ignored user links and partial skill failure rows', async () => {
  const { SkillFolderDiagnosticSchema, SkillsActionDataSchema } =
    await import('./index.js')
  const diagnostic = {
    folder_path: '.agents/skills/artifactshare',
    complete: true,
    current: true,
    older_version: false,
    missing_files: [],
    different_files: [],
    modified_files: [],
    ownership_manifest: 'valid',
  }
  expect(SkillFolderDiagnosticSchema.parse(diagnostic)).not.toHaveProperty(
    'user_links',
  )
  expect(
    SkillFolderDiagnosticSchema.parse({
      ...diagnostic,
      user_links: ['notes', 'references/local'],
    }).user_links,
  ).toEqual(['notes', 'references/local'])
  const failed = {
    tool: 'codex',
    scope: 'project',
    path: '.agents/skills/artifactshare/SKILL.md',
    folder_path: diagnostic.folder_path,
    action: 'failed',
    code: 'skill_update_conflict',
    hint: 'Replace references with a regular file or directory or remove it.',
  }
  expect(
    SkillsActionDataSchema.parse({ dry_run: false, targets: [failed] }).targets,
  ).toEqual([failed])
})

it('accepts optional workspace capability without conflating false and omission', () => {
  for (const capability of [true, false, undefined]) {
    const workspace = {
      id: 'ws1',
      hosted_domain: null,
      ...(capability === undefined ? {} : { visibility_available: capability }),
    }
    expect(CliWorkspaceSchema.parse(workspace)).toEqual(workspace)
  }
  expect(
    CliWorkspaceSchema.safeParse({
      id: 'ws1',
      hosted_domain: null,
      visibility_available: null,
    }).success,
  ).toBe(false)
})

it('read query preserves opaque historical ids and rejects empty selections', () => {
  for (const schema of [
    ArtifactReadQuerySchema,
    ArtifactReadQueryParamsSchema,
  ]) {
    expect(schema.parse({ version_id: ' v1 ' }).version_id).toBe('v1')
    expect(schema.parse({}).version_id).toBeUndefined()
    for (const version_id of ['', '   '])
      expect(schema.safeParse({ version_id }).success).toBe(false)
  }
})

it('bounds page-derived locus while preserving optional absence', () => {
  const anchor = { kind: 'text', quoted_text: 'word', state: 'attached' }
  const locus = {
    headings: Array(6).fill('h'.repeat(120)),
    block_text: 'b'.repeat(600),
  }
  expect(CommentAnchorSchema.parse({ ...anchor, locus })).toEqual({
    ...anchor,
    locus,
  })
  expect(CommentAnchorSchema.parse(anchor)).not.toHaveProperty('locus')
  for (const invalid of [
    null,
    { ...locus, headings: Array(7).fill('h') },
    { ...locus, headings: ['h'.repeat(121)] },
    { ...locus, block_text: 'b'.repeat(601) },
  ]) {
    expect(
      CommentAnchorSchema.safeParse({ ...anchor, locus: invalid }).success,
    ).toBe(false)
  }
})

it('validates optional keyed visibility assertions', async () => {
  const { ArtifactUploadQuerySchema } = await import('./index.js')
  expect(
    ArtifactUploadQuerySchema.parse({
      publish_key: 'report',
      key_visibility: 'private',
    }),
  ).toEqual({ publish_key: 'report', key_visibility: 'private' })
  expect(
    ArtifactUploadQuerySchema.parse({ publish_key: 'report' }),
  ).not.toHaveProperty('key_visibility')
  expect(
    ArtifactUploadQuerySchema.safeParse({ key_visibility: 'unknown' }).success,
  ).toBe(false)
})

it('validates complete version summaries and source-free static get', async () => {
  const {
    ArtifactVersionSummarySchema,
    ArtifactVersionsResponseSchema,
    ArtifactGetResponseSchema,
  } = await import('./index.js')
  const summary = {
    retain_versions: null,
    version_count: 0,
    total_size_bytes: 0,
  }
  expect(ArtifactVersionSummarySchema.parse(summary)).toEqual(summary)
  expect(
    ArtifactVersionSummarySchema.safeParse({ ...summary, retain_versions: 0 })
      .success,
  ).toBe(false)
  const page = {
    ...summary,
    id: 'abc123def4',
    versions: [],
    limit: 50,
    has_more: false,
    next_cursor: null,
  }
  expect(ArtifactVersionsResponseSchema.parse(page)).toEqual(page)
  expect(
    ArtifactVersionsResponseSchema.safeParse({
      ...page,
      version_count: undefined,
    }).success,
  ).toBe(false)
  expect(
    ArtifactGetResponseSchema.safeParse({
      ...summary,
      id: 'abc123def4',
      title: 'Site',
      share_url: shareUrl,
      version_id: 'v1',
      artifact_kind: 'static_site',
      visibility: 'private',
      project_id: null,
      link_expires_at: null,
    }).success,
  ).toBe(true)
})

it('artifact search filters normalize owners and reject conflicting modes and periods', () => {
  expect(
    ArtifactsListQuerySchema.parse({
      q: 'body',
      owner_user_ids: ['b', 'a', 'b'],
      date_field: 'updated',
      days: '7',
    }).owner_user_ids,
  ).toEqual(['a', 'b'])
  for (const value of [
    { q: '', query: 'title' },
    { query: 'title', owner_user_ids: ['a'] },
    { days: '7' },
    { date_field: 'viewed', from: '2026-02-30' },
    { date_field: 'updated', from: '2026-03-03', to: '2026-03-01' },
    { date_field: 'updated', days: '7', to: '2026-01-01' },
    { owner_user_ids: [''] },
  ])
    expect(ArtifactsListQuerySchema.safeParse(value).success).toBe(false)
  const empty = {
    artifacts: [],
    limit: 50,
    has_more: false,
    next_cursor: null,
    total: { value: 0, relation: 'eq' },
    search_hint:
      'Rephrase the query and search again before concluding that nothing exists.',
  }
  expect(ArtifactsListResponseSchema.parse(empty)).toEqual(empty)
  const populated = {
    ...empty,
    artifacts: [
      {
        id: 'search0001',
        title: 'Report',
        share_url: 'https://example.test/a/search0001',
        visibility: 'private',
        updated_at: '2026-09-15T00:00:00.000Z',
        project_id: null,
        owner_user_id: 'owner-a',
        excerpt: 'Body match',
        group_size: 2,
        group_size_relation: 'eq',
      },
    ],
    total: { value: 1, relation: 'eq' },
    search_hint: undefined,
  }
  expect(ArtifactsListResponseSchema.parse(populated)).toEqual(populated)
})

describe('skill folder hash', () => {
  const skillMd = { path: '/SKILL.md', sha256: 'a'.repeat(43) }
  const script = { path: '/scripts/run.py', sha256: 'b'.repeat(43) }

  it('hashes the sorted path NUL sha256 newline lines as base64url SHA-256', async () => {
    const manifest = '/SKILL.md\0' + 'a'.repeat(43) + '\n'
    const scriptLine = '/scripts/run.py\0' + 'b'.repeat(43) + '\n'
    const expected = createHash('sha256')
      .update(manifest + scriptLine)
      .digest('base64url')
    expect(await skillFolderSha256([script, skillMd])).toBe(expected)
    expect(expected).toBe('Ms5OiCRjTdYZj3vncQxT81dHFZO9nghWhoEphXvBBc8')
  })

  it('names the folder, not the order its files were listed in', async () => {
    expect(await skillFolderSha256([skillMd, script])).toBe(
      await skillFolderSha256([script, skillMd]),
    )
  })

  it('changes when one file changes, moves, or is added', async () => {
    const base = await skillFolderSha256([skillMd, script])
    const variants = [
      [skillMd, { ...script, sha256: 'c'.repeat(43) }],
      [skillMd, { ...script, path: '/scripts/main.py' }],
      [skillMd, script, { path: '/references/a.md', sha256: 'd'.repeat(43) }],
    ]
    for (const files of variants)
      expect(await skillFolderSha256(files)).not.toBe(base)
  })
})
