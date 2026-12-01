import { commentLocationFromUrl } from './comment-location.js'
import type { ReporterState } from './state.js'

export function liveCommentLocation(ctx: ReporterState): string | null {
  if (!ctx.locationScoped) return ctx.displayedPath
  try {
    return commentLocationFromUrl(
      ctx.win.location.pathname,
      ctx.win.location.hash,
      ctx.fallbackToIndex,
    )
  } catch (e) {
    return null
  }
}
