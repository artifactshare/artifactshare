import {
  createContext,
  use,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useLocation } from 'react-router'

const PreviousPathContext = createContext<string | null>(null)

export function PreviousPathProvider({ children }: { children: ReactNode }) {
  const { key, pathname } = useLocation()
  const [path, setPath] = useState<{
    key: string
    current: string
    previous: string | null
  }>({ key, current: pathname, previous: null })
  if (path.key !== key)
    setPath({ key, current: pathname, previous: path.current })
  return (
    <PreviousPathContext value={path.previous}>{children}</PreviousPathContext>
  )
}

export function useReturnedFrom(artifactId: string) {
  return use(PreviousPathContext) === `/a/${artifactId}`
}

export function useReturnFocus(artifactId: string) {
  const linkRef = useRef<HTMLAnchorElement>(null)
  const returned = useReturnedFrom(artifactId)
  useEffect(() => {
    if (returned) linkRef.current?.focus()
  }, [returned])
  return linkRef
}
