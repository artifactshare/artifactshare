import type { ReactNode } from 'react'

// agent-allow(comment): the part of a label that a narrow window only reads out
export const Wide = ({ children }: { children: ReactNode }) => (
  <span className="max-tablet:sr-only">{children}</span>
)
