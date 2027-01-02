import { ViewTransition, type ReactNode } from 'react'
import { Outlet, useMatches, useNavigation } from 'react-router'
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

export function PageSwap({
  page,
  children,
}: {
  page: string
  children: ReactNode
}) {
  return (
    <ViewTransition key={page} default="none" enter="page-swap">
      {children}
    </ViewTransition>
  )
}

export type PageFrameHandle = {
  pageFrame: (loaderData: unknown, page: ReactNode) => ReactNode
}

const FRAMED = 'framed'

type Match = ReturnType<typeof useMatches>[number]

const frameHandle = ({ handle }: Match) =>
  handle as Partial<PageFrameHandle> | undefined

const frameIndex = (matches: Match[]) =>
  matches.findIndex(
    (match) => match.loaderData && frameHandle(match)?.pageFrame,
  )

function pageUnderFrame(matches: Match[]) {
  const page = matches[frameIndex(matches) + 1]
  return `${page?.id}:${page?.pathname}`
}

export function FramedOutlet() {
  const matches = useMatches()
  const page = (
    <PageSwap page={pageUnderFrame(matches)}>
      <Outlet />
    </PageSwap>
  )
  const framed = matches[frameIndex(matches)]
  const frame =
    framed && frameHandle(framed)?.pageFrame?.(framed.loaderData, page)
  return (
    <PageTransition page={frame ? FRAMED : (matches[1]?.id ?? 'root')}>
      {frame || <Outlet />}
    </PageTransition>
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
