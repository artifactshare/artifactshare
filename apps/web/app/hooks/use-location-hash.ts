import { useLocation } from 'react-router'
import { useHydrated } from './use-hydrated'

export function useLocationHash(): string {
  const { hash } = useLocation()
  return useHydrated() ? hash : ''
}
