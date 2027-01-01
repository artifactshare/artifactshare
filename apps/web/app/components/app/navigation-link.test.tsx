import { renderToStaticMarkup } from 'react-dom/server'
import { PulseIcon } from '@phosphor-icons/react'
import { describe, expect, test } from 'vitest'
import { NavigationLinkDisabled } from './navigation-link'

describe('NavigationLinkDisabled', () => {
  test('a disabled settings entry is announced and is not a link', () => {
    const html = renderToStaticMarkup(
      <NavigationLinkDisabled icon={PulseIcon} label="Activity" />,
    )

    expect(html).toContain('aria-disabled="true"')
    expect(html).toContain('>Activity<')
    expect(html).not.toContain('<a')
    expect(html).not.toContain('href')
  })
})
