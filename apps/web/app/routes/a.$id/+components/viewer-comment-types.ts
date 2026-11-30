import { type TextLocus, type TextSelectionMessage } from '~/lib/csp-reporter'

export type PendingTextAnchor = Pick<
  TextSelectionMessage,
  | 'quotedText'
  | 'prefixText'
  | 'suffixText'
  | 'textStart'
  | 'textEnd'
  | 'cssPath'
  | 'rect'
  | 'targetPath'
> & { locus?: TextLocus | undefined } & Partial<
    Pick<
      TextSelectionMessage,
      'selectorFormat' | 'textHash' | 'ambiguousAtCreation' | 'versionId'
    >
  >
