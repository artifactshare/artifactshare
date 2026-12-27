import { describe, expect, test } from 'vitest'
import { validateBundlePath } from '../../workers/lib/path-validator'
import { isStaticSiteUpload, validateFiles } from './upload-artifact-validation'
import { pastedMarkdownFile } from './pasted-markdown'

const party = '\u{1F389}'

describe('pastedMarkdownFile', () => {
  test.each([
    ['a heading', '# Weekly report\n\nBody', 'Weekly report.md'],
    ['a frontmatter title', '---\ntitle: Plan\n---\n# Other', 'Plan.md'],
    ['a heading below other text', 'Intro\n\n## Notes', 'Notes.md'],
    ['a slash heading', '# TCP/IP and C:\\temp', 'TCP IP and C temp.md'],
    ['reserved characters', '# What? #1 * "a" <b> | c', 'What 1 a b c.md'],
    ['a parent path heading', '# ../../etc/passwd', 'etc passwd.md'],
    ['control characters', '# a\u0000b\u007f\tc', 'a b c.md'],
    ['an executable name', '# install.sh', 'install.sh.md'],
    [
      'a heading-less transcript',
      '\n\n  Alice: hello / hi?\r\nBob: hey',
      'Alice hello hi.md',
    ],
    [
      'emoji across the cap',
      `# ${'a'.repeat(79)}${party}${party}`,
      `${'a'.repeat(79)}${party}.md`,
    ],
    ['a space at the cap', `# ${'a'.repeat(79)} tail`, `${'a'.repeat(79)}.md`],
    ['a caption after a picture', '![](images/a.png)\n\nSales', 'Sales.md'],
    ['a described picture', '![Sales chart](images/a.png)', 'Sales chart.md'],
    ['only a picture', '![](images/a.png)', 'markdown.md'],
    ['only symbols', '***\n???', 'markdown.md'],
    ['only dots', '# ...', 'markdown.md'],
    ['an index heading', '# index', 'index.md'],
  ])('names the file after %s', async (_case, text, name) => {
    const file = pastedMarkdownFile(text)
    expect(file.name).toBe(name)
    expect(file.type).toBe('text/markdown')
    expect(await file.text()).toBe(text)
    expect(validateBundlePath(file.name)).toEqual({ kind: 'ok' })
    expect(isStaticSiteUpload([file])).toBe(false)
    expect(validateFiles([file], (key) => key)).toBeNull()
  })
})
