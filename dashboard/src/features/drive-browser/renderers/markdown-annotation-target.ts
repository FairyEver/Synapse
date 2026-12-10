import {
  DRIVE_ANNOTATION_QUOTE_EXACT_MAX_LENGTH,
  sliceByCodePoints,
  type DriveAnnotationSelectorsV2,
  type DriveAnnotationImageTargetV1,
  type DriveMarkdownProjectionImageDto,
  type DriveAnnotationTextRangeTargetV1,
  type DriveMarkdownProjectionDto,
} from '@synapse/shared'
import * as Y from 'yjs'
import {
  createMarkdownRenderedTextModel,
  resolveMarkdownRenderedRangeOffsets,
  type MarkdownRenderedTextModel,
} from './markdown-rendered-text'

export { getMarkdownRenderedText } from './markdown-rendered-text'

const CONTEXT_LENGTH = 80

type IntlGraphemeSegmenter = {
  segment: (input: string) => Iterable<{ readonly index: number }>
}

const sharedGraphemeSegmenter: IntlGraphemeSegmenter | null = (() => {
  const Segmenter = (Intl as typeof Intl & {
    readonly Segmenter?: new (
      locale?: string,
      options?: { readonly granularity: 'grapheme' }
    ) => IntlGraphemeSegmenter
  }).Segmenter
  return Segmenter ? new Segmenter(undefined, { granularity: 'grapheme' }) : null
})()

export function createMarkdownAnnotationTargetFromSelection(
  root: HTMLElement,
  selection: Selection | null,
): DriveAnnotationTextRangeTargetV1 | null {
  return createMarkdownAnnotationSelectionSnapshot(root, selection)?.target ?? null
}

function createMarkdownAnnotationSelectionSnapshot(
  root: HTMLElement,
  selection: Selection | null,
  projection?: DriveMarkdownProjectionDto | null,
  cachedModel?: MarkdownRenderedTextModel | null,
): {
  readonly target: DriveAnnotationTextRangeTargetV1
  readonly renderedText: string
} | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  if (!rootContainsRange(root, range)) return null

  const model = cachedModel ?? createMarkdownRenderedTextModel(root, projection)
  const { start, end } = resolveMarkdownRenderedRangeOffsets(model, range)
  const renderedText = model.text
  const exact = renderedText.slice(start, end)
  if (!exact.trim()) return null
  if (exact.length > DRIVE_ANNOTATION_QUOTE_EXACT_MAX_LENGTH) return null

  return {
    renderedText,
    target: {
      schemaVersion: 1,
      kind: 'textRange',
      surface: 'markdownRenderedText',
      range: { start, end },
      quote: {
        exact,
        prefix: renderedText.slice(Math.max(0, start - CONTEXT_LENGTH), start),
        suffix: renderedText.slice(end, end + CONTEXT_LENGTH),
      },
    },
  }
}

export function createMarkdownAnnotationAnchorFromSelection(input: {
  readonly root: HTMLElement
  readonly selection: Selection | null
  readonly projection: DriveMarkdownProjectionDto | null | undefined
  readonly renderedTextModel?: MarkdownRenderedTextModel | null
  readonly epoch?: string | null
  readonly yText?: Y.Text | null
}): { readonly target: DriveAnnotationTextRangeTargetV1; readonly selectors: DriveAnnotationSelectorsV2 } | null {
  const snapshot = createMarkdownAnnotationSelectionSnapshot(
    input.root,
    input.selection,
    input.projection,
    input.renderedTextModel,
  )
  if (!snapshot) return null
  const { renderedText, target } = snapshot
  if (!hasGraphemeBoundaries(renderedText, target.range.start, target.range.end)) return null
  const startCodePoints = countCodePointsInSlice(renderedText, 0, target.range.start)
  const exactCodePoints = countCodePointsInSlice(renderedText, target.range.start, target.range.end)
  const renderedPosition = {
    start: startCodePoints,
    end: startCodePoints + exactCodePoints,
  }
  if (!input.projection) {
    return {
      target,
      selectors: {
        schemaVersion: 2,
        renderedTextNormalized: true,
        position: renderedPosition,
        renderedPosition,
        quote: {
          exact: target.quote.exact,
          prefix: sliceByCodePoints(renderedText, Math.max(0, renderedPosition.start - CONTEXT_LENGTH), renderedPosition.start),
          suffix: sliceByCodePoints(renderedText, renderedPosition.end, renderedPosition.end + CONTEXT_LENGTH),
        },
      },
    }
  }
  const position = renderedToSourceRangeFromSegments(input.projection.segments, renderedPosition)
  if (!position) return null
  let block: DriveMarkdownProjectionDto['blocks'][number] | undefined
  let bestBlockSpan = Infinity
  for (const candidate of input.projection.blocks) {
    if (candidate.renderedStart <= renderedPosition.start && candidate.renderedEnd >= renderedPosition.end) {
      const span = candidate.renderedEnd - candidate.renderedStart
      if (span < bestBlockSpan) {
        bestBlockSpan = span
        block = candidate
      }
    }
  }
  const quote = {
    exact: target.quote.exact,
    prefix: sliceCodePointsBeforeUtf16(renderedText, target.range.start, CONTEXT_LENGTH),
    suffix: sliceCodePointsAfterUtf16(renderedText, target.range.end, CONTEXT_LENGTH),
  }
  const crdt = input.yText?.doc && input.epoch
    ? buildCrdtRangeSelector(input.yText, input.epoch, position.start, position.end)
    : undefined
  return {
    target,
    selectors: {
      schemaVersion: 2,
      renderedTextNormalized: true,
      ...(crdt ? { crdt } : {}),
      ...(block ? {
        semantic: {
          blockId: block.blockId,
          start: renderedPosition.start - block.renderedStart,
          end: renderedPosition.end - block.renderedStart,
          blockType: block.type,
          headingPath: block.headingPath,
        },
      } : {}),
      position,
      renderedPosition,
      quote,
    },
  }
}

export function createMarkdownImageAnnotationAnchor(input: {
  readonly image: DriveMarkdownProjectionImageDto
  readonly projection: DriveMarkdownProjectionDto
  readonly epoch?: string | null
  readonly yText?: Y.Text | null
}): { readonly target: DriveAnnotationImageTargetV1; readonly selectors: DriveAnnotationSelectorsV2 } {
  const blockIndex = input.projection.blocks.findIndex((candidate) => candidate.blockId === input.image.blockId)
  const block = blockIndex >= 0 ? input.projection.blocks[blockIndex] : undefined
  const semantic = {
    blockId: input.image.blockId,
    imageIndex: input.image.imageIndex,
    headingPath: block?.headingPath ?? [],
  }
  const crdt = input.yText?.doc && input.epoch
    ? buildCrdtRangeSelector(input.yText, input.epoch, input.image.sourceStart, input.image.sourceEnd)
    : undefined
  return {
    target: {
      schemaVersion: 1,
      kind: 'image',
      surface: 'markdownRenderedImage',
      imageId: input.image.imageId,
      resourceKey: input.image.resourceKey,
      source: { startOffset: input.image.sourceStart, endOffset: input.image.sourceEnd },
      snapshot: { src: input.image.source, alt: input.image.alt, title: input.image.title },
      blockHint: {
        ...semantic,
        blockIndex: Math.max(0, blockIndex),
      },
    },
    selectors: {
      schemaVersion: 2,
      kind: 'image',
      ...(crdt ? { crdt } : {}),
      position: { start: input.image.sourceStart, end: input.image.sourceEnd },
      semantic,
      identity: { imageId: input.image.imageId, resourceKey: input.image.resourceKey },
    },
  }
}

function buildCrdtRangeSelector(
  yText: Y.Text,
  epoch: string,
  startCodePoint: number,
  endCodePoint: number,
) {
  const sourceText = yText.toString()
  const { startUtf16, endUtf16 } = codePointPairToUtf16(sourceText, startCodePoint, endCodePoint)
  return {
    epoch,
    start: encodeRelativePosition(Y.createRelativePositionFromTypeIndex(yText, startUtf16)),
    end: encodeRelativePosition(Y.createRelativePositionFromTypeIndex(yText, endUtf16)),
  }
}

function rootContainsRange(root: HTMLElement, range: Range): boolean {
  return rootContainsNode(root, range.startContainer)
    && rootContainsNode(root, range.endContainer)
    && rootContainsNode(root, range.commonAncestorContainer)
}

function rootContainsNode(root: HTMLElement, node: Node): boolean {
  return node === root || root.contains(node)
}

function isGraphemeBoundaryAt(value: string, utf16Offset: number): boolean {
  if (utf16Offset === 0 || utf16Offset === value.length) return true
  if (value.charCodeAt(utf16Offset - 1) === 13 && value.charCodeAt(utf16Offset) === 10) return false
  if (!sharedGraphemeSegmenter) return true
  const prevNl = value.lastIndexOf('\n', utf16Offset - 1)
  const lineStart = prevNl >= 0 ? prevNl + 1 : 0
  const nextNl = value.indexOf('\n', utf16Offset)
  const lineEnd = nextNl >= 0 ? nextNl : value.length
  const targetOffset = utf16Offset - lineStart
  if (targetOffset === 0 || targetOffset === lineEnd - lineStart) return true
  const line = value.slice(lineStart, lineEnd)
  for (const segment of sharedGraphemeSegmenter.segment(line)) {
    if (segment.index === targetOffset) return true
    if (segment.index > targetOffset) return false
  }
  return false
}

function hasGraphemeBoundaries(value: string, startUtf16: number, endUtf16: number): boolean {
  if (!sharedGraphemeSegmenter) return true
  return isGraphemeBoundaryAt(value, startUtf16) && isGraphemeBoundaryAt(value, endUtf16)
}

function encodeRelativePosition(position: Y.RelativePosition): string {
  const bytes = Y.encodeRelativePosition(position)
  let binary = ''
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index] ?? 0)
  return btoa(binary)
}

function countCodePointsInSlice(value: string, start: number, end: number): number {
  let count = 0
  for (let index = start; index < end; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < end) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
    }
    count += 1
  }
  return count
}

function renderedToSourceRangeFromSegments(
  segments: DriveMarkdownProjectionDto['segments'],
  renderedRange: { readonly start: number; readonly end: number },
): { readonly start: number; readonly end: number } | null {
  if (segments.length === 0) return null
  let low = 0
  let high = segments.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (segments[middle]!.renderedEnd <= renderedRange.start) low = middle + 1
    else high = middle
  }
  if (low >= segments.length || segments[low]!.renderedStart >= renderedRange.end) return null
  const first = segments[low]!
  let endLow = low
  let endHigh = segments.length
  while (endLow < endHigh) {
    const middle = (endLow + endHigh) >>> 1
    if (segments[middle]!.renderedStart < renderedRange.end) endLow = middle + 1
    else endHigh = middle
  }
  const last = segments[endLow - 1]
  if (!last) return null
  return {
    start: first.mapping === 'identity'
      ? first.sourceStart + Math.max(0, renderedRange.start - first.renderedStart)
      : first.sourceStart,
    end: last.mapping === 'identity'
      ? last.sourceStart + Math.max(0, renderedRange.end - last.renderedStart)
      : last.sourceEnd,
  }
}

function sliceCodePointsBeforeUtf16(value: string, utf16End: number, maxCodePoints: number): string {
  let cursor = utf16End
  let remaining = maxCodePoints
  while (cursor > 0 && remaining > 0) {
    cursor -= 1
    const code = value.charCodeAt(cursor)
    if (code >= 0xdc00 && code <= 0xdfff && cursor > 0) {
      const prev = value.charCodeAt(cursor - 1)
      if (prev >= 0xd800 && prev <= 0xdbff) cursor -= 1
    }
    remaining -= 1
  }
  return value.slice(cursor, utf16End)
}

function sliceCodePointsAfterUtf16(value: string, utf16Start: number, maxCodePoints: number): string {
  let cursor = utf16Start
  let remaining = maxCodePoints
  while (cursor < value.length && remaining > 0) {
    const code = value.charCodeAt(cursor)
    cursor += 1
    if (code >= 0xd800 && code <= 0xdbff && cursor < value.length) {
      const next = value.charCodeAt(cursor)
      if (next >= 0xdc00 && next <= 0xdfff) cursor += 1
    }
    remaining -= 1
  }
  return value.slice(utf16Start, cursor)
}

function codePointPairToUtf16(
  value: string,
  startCodePoint: number,
  endCodePoint: number,
): { readonly startUtf16: number; readonly endUtf16: number } {
  const targetStart = Math.max(0, startCodePoint)
  const targetEnd = Math.max(targetStart, endCodePoint)
  let cp = 0
  let startUtf16 = targetStart === 0 ? 0 : value.length
  let endUtf16 = targetEnd === 0 ? 0 : value.length
  for (let index = 0; index < value.length && cp < targetEnd; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
    }
    cp += 1
    if (cp === targetStart) startUtf16 = index + 1
    if (cp === targetEnd) endUtf16 = index + 1
  }
  return { startUtf16, endUtf16 }
}
