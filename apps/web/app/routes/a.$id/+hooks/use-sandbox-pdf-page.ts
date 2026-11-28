import { use, useCallback, useEffect, useRef } from 'react'
import { useLatestRef } from '~/hooks/use-latest-ref'
import {
  createSandboxChallenge,
  type PdfPageChangedMessage,
} from '~/lib/csp-reporter'
import { type SandboxLoadState } from '~/lib/sandbox-frame-state'
import {
  pdfOpenPageMessage,
  pdfPageSyncMessage,
} from '~/viewers/shared/pdf-page'
import { PdfPageContext } from '../+components/pdf-page-context'

type PdfPage = { pageNumber: number; pageCount: number }

export type SandboxPdfPageInput = {
  frameRef: { current: HTMLIFrameElement | null }
  renderType: string | null
  versionId: string
  loadState: SandboxLoadState
  trustedMessageOrigin: string
}

export type SandboxPdfPage = {
  reset: () => void
  startPageSync: () => void
  acceptPageChanged: (message: PdfPageChangedMessage) => void
}

export function useSandboxPdfPage({
  frameRef,
  renderType,
  versionId,
  loadState,
  trustedMessageOrigin,
}: SandboxPdfPageInput): SandboxPdfPage {
  const bridge = use(PdfPageContext)
  const bridgeRef = useLatestRef(bridge)
  const pageRef = useRef<PdfPage | null>(null)
  const tokenRef = useRef<string | null>(null)
  const setPage = useCallback(
    (page: PdfPage | null) => {
      const current = pageRef.current
      if (
        current?.pageNumber === page?.pageNumber &&
        current?.pageCount === page?.pageCount
      )
        return
      pageRef.current = page
      bridgeRef.current?.onPageChange(versionId, page)
    },
    [bridgeRef, versionId],
  )

  useEffect(() => {
    if (loadState !== 'ready') setPage(null)
  }, [loadState, setPage])
  useEffect(() => () => setPage(null), [setPage])

  const openRequest = bridge?.openRequest ?? null
  const handledOpenRef = useRef(openRequest)
  useEffect(() => {
    if (!openRequest || handledOpenRef.current === openRequest) return
    handledOpenRef.current = openRequest
    const shown = pageRef.current
    if (
      renderType !== 'pdf' ||
      loadState !== 'ready' ||
      !shown ||
      openRequest.versionId !== versionId ||
      openRequest.pageNumber > shown.pageCount
    )
      return
    frameRef.current?.contentWindow?.postMessage(
      pdfOpenPageMessage(openRequest.pageNumber),
      trustedMessageOrigin,
    )
  }, [
    frameRef,
    openRequest,
    renderType,
    loadState,
    trustedMessageOrigin,
    versionId,
  ])

  const reset = useCallback(() => {
    tokenRef.current = null
    setPage(null)
  }, [setPage])
  const startPageSync = useCallback(() => {
    if (renderType !== 'pdf') return
    tokenRef.current = createSandboxChallenge()
    frameRef.current?.contentWindow?.postMessage(
      pdfPageSyncMessage(tokenRef.current),
      trustedMessageOrigin,
    )
  }, [frameRef, renderType, trustedMessageOrigin])
  const acceptPageChanged = useCallback(
    (message: PdfPageChangedMessage) => {
      if (
        renderType !== 'pdf' ||
        !tokenRef.current ||
        message.token !== tokenRef.current
      )
        return
      setPage(
        message.state === 'ready'
          ? { pageNumber: message.pageNumber, pageCount: message.pageCount }
          : null,
      )
    },
    [renderType, setPage],
  )

  return { reset, startPageSync, acceptPageChanged }
}
