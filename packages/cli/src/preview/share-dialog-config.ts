export interface ShareDialogConfig {
  messages: { en: Record<string, string>; ja: Record<string, string> }
  artifactOrigin: string
  fileName: string
  mutationHeader: string
  mutationHeaderValue: string
}
