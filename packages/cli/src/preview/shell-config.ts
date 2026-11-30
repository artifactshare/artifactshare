import type { PREVIEW_MESSAGES } from './messages.generated.js'

export interface PreviewShellConfig {
  fileName: string
  resumeCommand: string
  shareOrigin: string
  messages: typeof PREVIEW_MESSAGES
  readySource: string
  readyKind: string
  helloKind: string
}
