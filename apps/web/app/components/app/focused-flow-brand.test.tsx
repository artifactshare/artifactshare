import { describe, expect, test } from 'vitest'
import { renderLocaleMarkup } from '~/test/locale-render'
import { FocusedFlowBrand } from './focused-flow-brand'

describe('FocusedFlowBrand', () => {
  test.each([
    ['en', 'Artifact Share home'],
    ['ja', 'Artifact Share のホーム'],
  ] as const)(
    'renders the shared brand contract for %s',
    (locale, homeLabel) => {
      const html = renderLocaleMarkup(<FocusedFlowBrand />, { locale })

      expect(html).toContain('href="/"')
      expect(html).toContain(`aria-label="${homeLabel}"`)
      expect(html).toContain('>Artifact Share<')
    },
  )
})
