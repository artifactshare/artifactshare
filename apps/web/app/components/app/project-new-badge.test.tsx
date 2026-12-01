import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import { ProjectNewBadge } from './project-new-badge'

describe('ProjectNewBadge', () => {
  test.each([
    [0, ''],
    [1, '1 new'],
    [100, '99+ new'],
  ])('renders the expected badge for count %s', (count, label) => {
    const html = renderToStaticMarkup(<ProjectNewBadge count={count} />)

    expect(html).toContain(label)
    if (count === 0) expect(html).toBe('')
  })
})
