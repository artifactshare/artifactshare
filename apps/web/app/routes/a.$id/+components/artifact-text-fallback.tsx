import { useT } from '~/hooks/use-t'
import type { ViewerArtifactText } from '../+loader.server'

export function ArtifactTextFallback({
  artifactId,
  text,
}: {
  artifactId: string
  text: ViewerArtifactText
}) {
  const { t } = useT()
  const href = `/a/${encodeURIComponent(artifactId)}/text`
  return (
    <div inert className="absolute inset-0 -z-10 overflow-clip">
      <div className="whitespace-pre-wrap">{text.text}</div>
      {text.truncated ? (
        <p>
          {t('vw.artifactText.truncated')} <a href={href}>{href}</a>
        </p>
      ) : null}
    </div>
  )
}
