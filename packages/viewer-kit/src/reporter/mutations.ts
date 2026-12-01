import {
  anchorIgnoreAttribute,
  commentUiAttribute,
  EXCLUSION_CLASS_ATTRIBUTE,
  highlightStyleId,
  ignoredMutationSelector,
} from './anchor-engine.js'
import { schedulePositionBadges } from './badges.js'
import type { ReporterState } from './state.js'
import { anchorRoot } from './dom-path.js'
import { rebuildAfterMutations } from './highlights.js'
import { endInlineEdit } from './inline-edit.js'

export function handleMutations(ctx: ReporterState, records: MutationRecord[]) {
  if (ctx.previewEdit) {
    if (!ctx.previewEdit.element.isConnected) endInlineEdit(ctx, true)
    else {
      for (let i = 0; i < records.length; i++) {
        const record = records[i]
        if (!record) continue
        const target = record.target
        const element =
          target.nodeType === 1
            ? (target as Element)
            : (target as Node).parentElement
        if (
          !element ||
          !ctx.primordials.closest(element, ignoredMutationSelector())
        ) {
          schedulePositionBadges(ctx)
          break
        }
      }
    }
    return
  }
  let root = anchorRoot(ctx)
  let rootReplaced = root !== ctx.observedAnchorRoot
  ctx.observedAnchorRoot = root
  let exclusionChanged = false
  for (let recordIndex = 0; recordIndex < records.length; recordIndex++) {
    const record = records[recordIndex]
    if (!record) continue
    if (
      record.type === 'attributes' &&
      (record.attributeName === anchorIgnoreAttribute() ||
        record.attributeName === commentUiAttribute() ||
        record.attributeName === EXCLUSION_CLASS_ATTRIBUTE)
    ) {
      exclusionChanged = true
      break
    }
  }
  if (rootReplaced || exclusionChanged) ctx.anchorSnapshotGeneration++
  if (
    !root ||
    !ctx.doc.body ||
    (!ctx.pendingHighlights.length && !ctx.pendingAnchors.length)
  )
    return
  let hasRelevant = false
  let hasRelevantContent = false
  for (let recordIndex = 0; recordIndex < records.length; recordIndex++) {
    const record = records[recordIndex]
    if (!record) continue
    if (record.type !== 'attributes' && !root.contains(record.target)) continue
    let element =
      record.target.nodeType === 1
        ? (record.target as Element)
        : record.target.parentElement
    if (element && ctx.primordials.closest(element, ignoredMutationSelector()))
      continue
    if (record.type === 'childList') {
      let hasContentNode = false
      for (let group = 0; group < 2; group++) {
        const nodes = group === 0 ? record.addedNodes : record.removedNodes
        for (let index = 0; index < nodes.length; index++) {
          const node = nodes[index]
          if (!node) continue
          if (
            node.nodeType !== 1 ||
            (!ctx.primordials.hasAttribute(
              node as Element,
              anchorIgnoreAttribute(),
            ) &&
              (node as Element).id !== highlightStyleId())
          )
            hasContentNode = true
        }
      }
      if (!hasContentNode) continue
    }
    hasRelevant = true
    if (record.type !== 'attributes') hasRelevantContent = true
  }
  if (!rootReplaced && !hasRelevant) return
  schedulePositionBadges(ctx)
  if (rootReplaced || hasRelevantContent) {
    rebuildAfterMutations(ctx)
  }
}
export function installAnchorObserver(ctx: ReporterState) {
  ctx.observedAnchorRoot = anchorRoot(ctx)
  const observer = new ctx.win.MutationObserver((records) =>
    handleMutations(ctx, records),
  )
  ctx.anchorObserver = observer
  observer.observe(ctx.doc.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  })
  return observer
}
