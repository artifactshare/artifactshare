import type { ComponentProps } from 'react'
import { Link, useLocation } from 'react-router'
import { currentGalleryReturnTo } from '~/lib/viewer-return'

export function ArtifactLink({
  artifactId,
  ...props
}: { artifactId: string } & Omit<
  ComponentProps<typeof Link>,
  'to' | 'state' | 'viewTransition'
>) {
  const location = useLocation()
  return (
    <Link
      {...props}
      to={`/a/${artifactId}`}
      state={{ galleryReturnTo: currentGalleryReturnTo(location) }}
      viewTransition
    />
  )
}
