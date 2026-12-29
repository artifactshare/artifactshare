// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { t } from '~/lib/i18n'
import type { FileRowData } from '~/lib/file-row-data'
import { renderLocaleMarkup } from '~/test/locale-render'
import { FileRow } from './file-row'

const file: FileRowData = {
  id: 'private-file',
  fileName: 'report.html',
  derivedTitle: null,
  titleOverride: null,
  artifactKind: 'html_page',
  ownerId: 'owner',
  ownerEmail: 'owner@example.com',
  ownerName: 'Owner',
  ownerImage: null,
  ownerInitial: 'O',
  ownerIsExternal: false,
  registeredByMe: true,
  isOwner: true,
  visibility: 'private',
  viewCount: 0,
  commentCount: 0,
  modifiedTime: null,
}

test.each(['en', 'ja'] as const)(
  '%s list rows render grant-aware labels and titles in both responsive chips',
  (locale) => {
    const privateLabel = t(locale, 'table.visibilityOnlyMe')
    const specificLabel = t(locale, 'table.visibilityPrivate')
    for (const hasDirectGrants of [false, true, undefined]) {
      const doc = new DOMParser().parseFromString(
        renderLocaleMarkup(
          <TooltipProvider>
            <FileRow data={{ ...file, hasDirectGrants }} />
          </TooltipProvider>,
          { locale },
        ),
        'text/html',
      )
      const label = hasDirectGrants === false ? privateLabel : specificLabel
      const mobile = doc.querySelector(
        '[data-regression-responsive="mobile-only"] [data-slot="badge"]',
      )
      const desktop = doc.querySelector(
        '[data-regression-responsive="desktop-only"][data-slot="badge"]',
      )
      for (const chip of [mobile, desktop]) {
        expect(chip).not.toBeNull()
        expect(chip?.textContent).toBe(label)
        expect(chip?.getAttribute('title')).toBe(label)
      }
    }
  },
)
