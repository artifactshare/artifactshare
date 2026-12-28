import { expect, test } from 'vitest'
import { htmlAppendPoint } from './html-append-point'

function appended(html: string): string {
  const source = new TextEncoder().encode(html)
  const point = htmlAppendPoint(source.buffer)
  if (point.kind !== 'ok') return point.message
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  return `${decode(source.slice(0, point.at))}[+]${decode(source.slice(point.at))}`
}

test.each([
  ['<body>日本語</body></html>', '<body>日本語[+]</body></html>'],
  ['<p>a</p>', '<p>a</p>[+]'],
  ['<body>a</BODY >', '<body>a[+]</BODY >'],
  ['<body>a</body>b</body>', '<body>a</body>b[+]</body>'],
  [
    '<body>a</body><script>w("</body>")</script>',
    '<body>a[+]</body><script>w("</body>")</script>',
  ],
  ['<body>a</body><!-- </body> -->', '<body>a[+]</body><!-- </body> -->'],
  ['<body>a</body><script>1', '<body>a[+]</body><script>1'],
  [
    '<svg><title/><style/></svg><p>a</p></body>',
    '<svg><title/><style/></svg><p>a</p>[+]</body>',
  ],
  [
    '<p title="a > <script>">a</p><!--><p>b 1 < 2</p></body>',
    '<p title="a > <script>">a</p><!--><p>b 1 < 2</p>[+]</body>',
  ],
])('puts appended content where the browser shows it: %s', (html, expected) => {
  expect(appended(html)).toBe(expected)
})

test.each([
  ['<body>\n<script>go()<\\/script>\n</body></html>', '<script> on line 2'],
  ['<body><style>p{}</body>', '<style> on line 1'],
  ['<body>\n\n<!-- note </body>', '<!-- on line 3'],
  ['<body><a href="x>a</a></body>', '<a> on line 1'],
])('names the part that would hide appended content: %s', (html, part) => {
  expect(appended(html)).toContain(
    `Nothing was appended: ${part} of the current source is never closed`,
  )
})
