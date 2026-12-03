import type { Icon, IconWeight } from '@phosphor-icons/react'
import { renderToStaticMarkup } from 'react-dom/server'

export function iconGlyph(icon: Icon, weight?: IconWeight) {
  const Glyph = icon
  return renderToStaticMarkup(<Glyph weight={weight} />).replace(
    /^<svg[^>]*>|<\/svg>$/g,
    '',
  )
}
