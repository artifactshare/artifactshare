import { expect, test } from 'vitest'
import { richTextFromClipboard, richTextToMarkdown } from './rich-text-markdown'

async function convert(html: string, plain = 'plain') {
  const data = new DataTransfer()
  data.setData('text/html', html)
  data.setData('text/plain', plain)
  const doc = richTextFromClipboard(data)
  return doc && richTextToMarkdown(doc)
}

test.each([
  [
    'nested and numbered lists',
    '<ul><li>a [1]<ul><li>b</li></ul></li><li>c</li></ul><ol start="3"><li>x</li><li>y</li></ol>',
    '- a \\[1\\]\n  - b\n- c\n\n3. x\n4. y',
  ],
  [
    'tables with line breaks and pipes',
    '<table><thead><tr><th>Who</th><th>When</th></tr></thead><tbody><tr><td><b>Sato</b></td><td>a|b<br>c</td></tr></tbody></table>',
    '| Who | When |\n| --- | --- |\n| **Sato** | a\\|b c |',
  ],
  [
    'checkboxes',
    '<ul><li><input type="checkbox" checked> done</li><li><input type="checkbox"> todo</li></ul>',
    '- [x] done\n- [ ] todo',
  ],
  [
    'code blocks with a toolbar',
    '<pre><div>js<button>Copy</button></div><code class="language-js">a()\nb()</code></pre>',
    '```js\na()\nb()\n```',
  ],
  [
    'a Google Docs selection',
    '<b style="font-weight:normal" id="docs-internal-guid-1"><h2><span style="font-weight:700">Plan</span></h2><ul><li><p><span style="font-weight:700">Price</span><span style="font-weight:400"> stays</span></p></li></ul></b>',
    '## Plan\n\n- **Price** stays',
  ],
  [
    'links, dropping addresses that only work on the source page',
    '<p><a href="https://example.com/a">a</a> <a href="/b">b</a> <a href="javascript:x()">c</a><img src="data:image/png;base64,AA"></p>',
    '[a](https://example.com/a) b c',
  ],
])('keeps %s', async (_name, html, markdown) => {
  expect(await convert(html)).toBe(markdown)
})

test.each([
  [
    'styled code without structure',
    '<div><span style="color:red">const</span> a</div>',
    'const a',
  ],
  ['Markdown source', '<h1>Plan</h1>', '# Plan'],
  ['a Markdown table', '<table><tr><td>a</td></tr></table>', '| a |\n| --- |'],
])('leaves %s as plain text', async (_name, html, plain) => {
  expect(await convert(html, plain)).toBeNull()
})
