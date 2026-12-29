import type { ComponentProps, ReactNode } from 'react'
import { Alert, AlertDescription } from '@artifactshare/ui/alert'
import { FocusedFlowBrand } from '~/components/app/focused-flow-brand'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { cn } from '@artifactshare/ui/utils'

export function AuthCard({
  mark = false,
  wide = false,
  title,
  sub,
  children,
  footer,
  'data-regression-region': regressionRegion,
  contentRegion,
}: {
  mark?: boolean
  wide?: boolean
  title: ReactNode
  sub: ReactNode
  children: ReactNode
  footer?: ReactNode
  'data-regression-region'?: string
  contentRegion?: string
}) {
  return (
    <Stack gap="0" align="center" justify="center" asChild>
      <main
        className="bg-surface-warm flex min-h-screen flex-col"
        data-regression-region={regressionRegion}
      >
        <div className="flex w-full flex-1 items-center justify-center px-6 py-12">
          <Stack
            gap="0"
            className={cn('w-full text-center', wide ? 'max-w-md' : 'max-w-80')}
            data-regression-region={contentRegion}
          >
            {mark ? <FocusedFlowBrand /> : null}
            <h1 className="text-foreground m-0 text-xl font-semibold text-balance">
              {title}
            </h1>
            <p className="text-muted-foreground m-0 mt-2 text-sm text-pretty">
              {sub}
            </p>
            {children}
          </Stack>
        </div>
        {footer}
      </main>
    </Stack>
  )
}

export function AuthBlock({ children }: { children: ReactNode }) {
  return (
    <div className="max-w-auth-block-max mx-auto w-full">
      <Stack gap="3">{children}</Stack>
    </div>
  )
}

export function AuthAlert({ children }: { children: ReactNode }) {
  return (
    <Alert variant="destructive" className="mt-4 text-left">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  )
}

export function AuthFormStack({ children, ...props }: ComponentProps<'div'>) {
  return (
    <div className="mt-5">
      <Stack gap="2" {...props}>
        {children}
      </Stack>
    </div>
  )
}

export function AuthProviders({ children }: { children: ReactNode }) {
  return <div className="mt-5">{children}</div>
}

export function AuthLinksRow({ children }: { children: ReactNode }) {
  return (
    <div className="mt-2">
      <Inline gap="4" align="center" justify="between">
        {children}
      </Inline>
    </div>
  )
}

export function AuthDivider({ children }: { children: ReactNode }) {
  return (
    <div className="mt-5">
      <Inline gap="3" align="center">
        <span className="bg-divider h-px flex-1" />
        <span className="text-faint text-xs tracking-wide whitespace-nowrap uppercase">
          {children}
        </span>
        <span className="bg-divider h-px flex-1" />
      </Inline>
    </div>
  )
}

export function AuthHint({
  children,
  ...props
}: Pick<ComponentProps<'p'>, 'id' | 'role' | 'children'>) {
  return (
    <p className="text-muted-foreground mb-1 text-center text-sm" {...props}>
      {children}
    </p>
  )
}

export function AuthFootnote({ children }: { children: ReactNode }) {
  return <div className="mt-5">{children}</div>
}

export function AuthMaintenanceNotice({
  id,
  children,
}: {
  id?: string
  children: ReactNode
}) {
  return (
    <p id={id} className="text-muted-foreground mt-4 text-xs">
      {children}
    </p>
  )
}
