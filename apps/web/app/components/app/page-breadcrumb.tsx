import type { ComponentProps } from 'react'
import { Breadcrumb } from '@artifactshare/ui/breadcrumb'
import { cn } from '@artifactshare/ui/utils'

export function PageBreadcrumb({
  className,
  ...props
}: ComponentProps<typeof Breadcrumb>) {
  return <Breadcrumb className={cn('mb-2', className)} {...props} />
}
