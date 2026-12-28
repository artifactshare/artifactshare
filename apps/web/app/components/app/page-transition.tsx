import { ViewTransition, type ReactNode } from 'react'
import { useNavigation } from 'react-router'
import { useReturnedFrom } from '~/hooks/use-return-focus'

export function PageTransition({
  page,
  children,
}: {
  page: string
  children: ReactNode
}) {
  return (
    <ViewTransition key={page} default="none" enter="auto" exit="auto">
      {children}
    </ViewTransition>
  )
}

export function ArtifactSurface({
  artifactId,
  children,
}: {
  artifactId: string
  children: ReactNode
}) {
  return (
    <ViewTransition
      name={`artifact-${artifactId}-surface`}
      default="none"
      share="auto"
    >
      {children}
    </ViewTransition>
  )
}

export function ArtifactRowSurface({
  artifactId,
  children,
}: {
  artifactId: string
  children: ReactNode
}) {
  const opening = useNavigation().location?.pathname === `/a/${artifactId}`
  const returned = useReturnedFrom(artifactId)
  return (
    <ViewTransition
      name={opening || returned ? `artifact-${artifactId}-surface` : 'auto'}
      default="none"
      share="auto"
    >
      {children}
    </ViewTransition>
  )
}
