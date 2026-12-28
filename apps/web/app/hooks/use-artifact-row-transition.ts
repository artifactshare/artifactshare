import { useEffect, useRef } from 'react'
import { useViewTransitionState } from 'react-router'

export function useArtifactRowTransition(artifactId: string) {
  const linkRef = useRef<HTMLAnchorElement | null>(null)
  const wasTransitioningRef = useRef(false)
  const isTransitioning = useViewTransitionState(`/a/${artifactId}`)

  useEffect(() => {
    if (wasTransitioningRef.current && !isTransitioning) {
      linkRef.current?.focus()
    }
    wasTransitioningRef.current = isTransitioning
  }, [isTransitioning])

  return {
    linkRef,
    surfaceStyle: {
      viewTransitionName: isTransitioning
        ? `artifact-${artifactId}-surface`
        : 'none',
    },
  }
}
