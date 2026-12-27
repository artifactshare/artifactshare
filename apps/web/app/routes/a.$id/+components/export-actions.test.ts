import { strFromU8, unzipSync } from 'fflate'
import { afterEach, describe, expect, test, vi } from 'vitest'
import * as exportActions from './export-actions'
import {
  fetchExportSource,
  resolveMarkdownDownload,
  markdownDownloadFileName,
  normalizeExportPath,
  normalizeReadabilityUrls,
  normalizeStaticSiteFramePath,
  sourceDirectory,
} from './export-actions'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('export-actions helpers', () => {
  test('exposes text downloads without a print or PDF entry point', () => {
    expect(exportActions.downloadFile).toBeTypeOf('function')
    expect(
      Object.keys(exportActions).filter((name) => /print|pdf/i.test(name)),
    ).toEqual([])
  })

  test('normalizeExportPath defaults empty paths', () => {
    expect(normalizeExportPath('', '/index.html')).toBe('/index.html')
    expect(normalizeExportPath('/', '/index.html')).toBe('/index.html')
    expect(normalizeExportPath('notes/page.html')).toBe('/notes/page.html')
    expect(normalizeExportPath('/notes/page.html?q=1#top')).toBe(
      '/notes/page.html',
    )
  })

  test('normalizeStaticSiteFramePath maps root to index.html', () => {
    expect(normalizeStaticSiteFramePath('/')).toBe('/index.html')
    expect(normalizeStaticSiteFramePath('/about.html')).toBe('/about.html')
  })

  test('normalizeStaticSiteFramePath decodes browser pathnames', () => {
    expect(normalizeStaticSiteFramePath('/docs/my%20page.html')).toBe(
      '/docs/my page.html',
    )
  })

  test('markdownDownloadFileName replaces extension with .md', () => {
    expect(markdownDownloadFileName('report.html')).toBe('report.md')
    expect(markdownDownloadFileName('notes')).toBe('notes.md')
  })

  test('normalizeReadabilityUrls strips temporary base origin', () => {
    const markdown = 'See [home](https://artifactshare.local/docs/page.html).'
    expect(normalizeReadabilityUrls(markdown, '/docs/page.html')).toBe(
      'See [home](page.html).',
    )
  })

  test('sourceDirectory keeps trailing slash directory', () => {
    expect(sourceDirectory('/docs/page.html')).toBe('/docs/')
    expect(sourceDirectory('/index.html')).toBe('/')
  })

  test('a Markdown download is a plain file, and a ZIP that keeps its paths when it has images', async () => {
    const requested: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      requested.push(url)
      return new Response(new Uint8Array([1, 2, 3]), {
        status: url.includes('gone') ? 404 : 200,
      })
    })
    const data = {
      kind: 'markdown',
      artifactKind: 'markdown_page',
      path: '/週報.md',
      versionId: 'v1',
      source: '# Plan\n\n![](images/図-1.png)',
      fileName: '週報.md',
    } as const
    await expect(resolveMarkdownDownload('a1', data)).resolves.toEqual({
      fileName: '週報.md',
      content: data.source,
      type: 'text/markdown;charset=utf-8',
    })
    const zip = await resolveMarkdownDownload('a1', {
      ...data,
      images: ['/images/図-1.png'],
    })
    expect([zip?.fileName, zip?.type]).toEqual(['週報.zip', 'application/zip'])
    expect(requested).toEqual([
      '/api/shareables/a1/export-asset/images/%E5%9B%B3-1.png',
    ])
    const files = unzipSync(zip!.content as Uint8Array)
    expect(Object.keys(files)).toEqual(['週報.md', 'images/図-1.png'])
    expect(strFromU8(files['週報.md']!)).toBe(data.source)
    expect(Array.from(files['images/図-1.png']!)).toEqual([1, 2, 3])
    await expect(
      resolveMarkdownDownload('a1', { ...data, images: ['/gone.png'] }),
    ).rejects.toThrow()
  })

  test('fetchExportSource maps structured unsupported-kind errors', async () => {
    vi.stubGlobal('window', {
      location: { origin: 'https://artifactshare.test' },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json(
          {
            error: {
              code: 'unsupported-kind',
              message: 'This artifact kind does not support export.',
            },
          },
          { status: 400 },
        ),
      ),
    )

    await expect(fetchExportSource('abc123', '/index.html')).resolves.toEqual({
      ok: false,
      reason: 'unsupported',
    })
  })
})
