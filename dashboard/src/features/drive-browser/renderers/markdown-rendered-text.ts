import type { DriveMarkdownProjectionDto } from '@synapse/shared'

type MarkdownRenderedDomPoint = {
  readonly node: Node
  readonly offset: number
}

export type MarkdownRenderedTextSegment = {
  readonly text: string
  readonly start: number
  readonly end: number
  readonly startPoint: MarkdownRenderedDomPoint
  readonly endPoint: MarkdownRenderedDomPoint
  readonly textNode?: Text
}

export type MarkdownRenderedTextModel = {
  readonly text: string
  readonly segments: readonly MarkdownRenderedTextSegment[]
}

const INLINE_TEXT_BLOCK_TAGS = new Set([
  'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'A', 'EM', 'STRONG', 'DEL', 'S',
])

const MARKDOWN_BLOCK_TAGS = new Set([
  'BLOCKQUOTE', 'DIV', 'FIGURE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'OL', 'P', 'PRE', 'TABLE', 'UL',
])

const LIST_OR_CELL_TAGS = new Set(['LI', 'TD', 'TH'])

export function createMarkdownRenderedTextModel(
  root: Node,
  projection?: DriveMarkdownProjectionDto | null,
): MarkdownRenderedTextModel {
  const segments: MarkdownRenderedTextSegment[] = []
  const values: string[] = []
  const projectedLengthBySegmentId = projection?.segments.length
    ? new Map(
        projection.segments.map((segment) => [segment.segmentId, segment.renderedEnd - segment.renderedStart])
      )
    : null
  let offset = 0

  const append = (
    text: string,
    startPoint: MarkdownRenderedDomPoint,
    endPoint: MarkdownRenderedDomPoint,
    textNode?: Text,
  ) => {
    if (!text) return
    const segment = {
      text,
      start: offset,
      end: offset + text.length,
      startPoint,
      endPoint,
      ...(textNode ? { textNode } : {}),
    }
    values.push(text)
    segments.push(segment)
    offset = segment.end
  }

  const rootElement = root instanceof Element ? root : root.parentElement
  const initialInMarker = Boolean(rootElement?.closest('[data-drive-annotation-marker="true"]'))
  const initialInPreOrCode = Boolean(rootElement?.closest('pre, code'))
  const initialInInlineTextBlock = Boolean(rootElement?.closest('p, h1, h2, h3, h4, h5, h6, a, em, strong, del, s'))

  const visit = (
    node: Node,
    inMarker: boolean,
    inPreOrCode: boolean,
    inInlineTextBlock: boolean,
  ): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (inMarker) return
      const textNode = node as Text
      if (isNonRenderedTextFast(textNode, inPreOrCode, inInlineTextBlock)) return
      const text = canonicalTextNodeValue(textNode, projectedLengthBySegmentId)
      const bounds = canonicalTextNodeBounds(textNode, text)
      append(
        text.slice(bounds.start, bounds.end),
        { node: textNode, offset: bounds.start },
        { node: textNode, offset: bounds.end },
        textNode,
      )
      return
    }

    if (node instanceof HTMLElement) {
      if (
        inMarker
        || node.getAttribute('data-drive-mermaid-rendered') === 'true'
        || node.getAttribute('data-drive-markdown-image-fallback-host') === 'true'
        || node.getAttribute('data-drive-annotation-marker') === 'true'
      ) {
        return
      }
      const tag = node.tagName
      if (tag === 'IMG') {
        const points = elementBoundaryPoints(node)
        if (points) append(node.getAttribute('alt') ?? '', points.start, points.end)
        return
      }
      if (tag === 'BR') {
        const points = elementBoundaryPoints(node)
        if (points) append('\n', points.start, points.end)
        return
      }
      const nextInPreOrCode = inPreOrCode || tag === 'PRE' || tag === 'CODE'
      const nextInInlineTextBlock = inInlineTextBlock || INLINE_TEXT_BLOCK_TAGS.has(tag)
      for (let child = node.firstChild; child; child = child.nextSibling) {
        visit(child, false, nextInPreOrCode, nextInInlineTextBlock)
      }
      return
    }

    for (let child = node.firstChild; child; child = child.nextSibling) {
      visit(child, inMarker, inPreOrCode, inInlineTextBlock)
    }
  }

  visit(root, initialInMarker, initialInPreOrCode, initialInInlineTextBlock)
  return { text: values.join(''), segments }
}

export function resolveMarkdownRenderedRangeOffsets(
  model: MarkdownRenderedTextModel,
  range: Range,
): { readonly start: number; readonly end: number } {
  const start = resolveDomPointToRenderedOffset(model, {
    node: range.startContainer,
    offset: range.startOffset,
  })
  const end = resolveDomPointToRenderedOffset(model, {
    node: range.endContainer,
    offset: range.endOffset,
  })
  return { start, end: Math.max(start, end) }
}

function resolveDomPointToRenderedOffset(
  model: MarkdownRenderedTextModel,
  point: MarkdownRenderedDomPoint,
): number {
  const segments = model.segments
  if (segments.length === 0) return 0
  let low = 0
  let high = segments.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (compareDomPoints(segments[middle]!.endPoint, point) <= 0) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  if (low >= segments.length) return model.text.length
  const segment = segments[low]!
  if (compareDomPoints(point, segment.startPoint) <= 0) {
    return segment.start
  }
  if (segment.textNode && point.node === segment.textNode) {
    const clamped = Math.max(
      segment.startPoint.offset,
      Math.min(point.offset, segment.endPoint.offset),
    )
    return segment.start + (clamped - segment.startPoint.offset)
  }
  return segment.end
}

function compareDomPoints(left: MarkdownRenderedDomPoint, right: MarkdownRenderedDomPoint): number {
  if (left.node === right.node) return left.offset - right.offset
  const relation = left.node.compareDocumentPosition(right.node)
  if (relation & Node.DOCUMENT_POSITION_CONTAINED_BY) {
    const childIndex = childIndexContaining(left.node, right.node)
    if (childIndex >= 0) return left.offset <= childIndex ? -1 : 1
  }
  if (relation & Node.DOCUMENT_POSITION_CONTAINS) {
    const childIndex = childIndexContaining(right.node, left.node)
    if (childIndex >= 0) return right.offset <= childIndex ? 1 : -1
  }
  if (relation & Node.DOCUMENT_POSITION_FOLLOWING) return -1
  if (relation & Node.DOCUMENT_POSITION_PRECEDING) return 1
  return 0
}

function childIndexContaining(ancestor: Node, descendant: Node): number {
  let current: Node | null = descendant
  while (current && current.parentNode !== ancestor) {
    current = current.parentNode
  }
  if (!current) return -1
  let index = 0
  for (let sibling = current.previousSibling; sibling; sibling = sibling.previousSibling) {
    index += 1
  }
  return index
}

export function getMarkdownRenderedText(
  root: Node,
  projection?: DriveMarkdownProjectionDto | null,
): string {
  return createMarkdownRenderedTextModel(root, projection).text
}

export function getMarkdownRangeRenderedText(
  range: Range,
  projection?: DriveMarkdownProjectionDto | null,
): string {
  return getMarkdownRenderedText(range.cloneContents(), projection)
}

export function createMarkdownRenderedDomRange(
  root: HTMLElement,
  segments: readonly MarkdownRenderedTextSegment[],
  start: number,
  end: number,
): Range | null {
  if (start >= end) return null
  const startPoint = findRenderedTextPoint(segments, start, 'start')
  const endPoint = findRenderedTextPoint(segments, end, 'end')
  if (!startPoint || !endPoint) return null
  const range = root.ownerDocument.createRange()
  range.setStart(startPoint.node, startPoint.offset)
  range.setEnd(endPoint.node, endPoint.offset)
  return range
}

function canonicalTextNodeValue(
  node: Text,
  projectedLengthBySegmentId: ReadonlyMap<string, number> | null,
): string {
  const value = node.data
  const code = node.parentElement
  if (code?.tagName !== 'CODE' || code.parentElement?.tagName !== 'PRE' || code.childNodes.length !== 1) {
    return value
  }
  const segmentId = projectedLengthBySegmentId ? code.getAttribute('data-drive-markdown-segment-id') : null
  const projectedLength = segmentId ? projectedLengthBySegmentId?.get(segmentId) : undefined
  if (projectedLength !== undefined) {
    return value.endsWith('\n') && countCodePoints(value) === projectedLength + 1
      ? value.slice(0, -1)
      : value
  }
  return value.endsWith('\n') ? value.slice(0, -1) : value
}

function countCodePoints(value: string): number {
  let count = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
    }
    count += 1
  }
  return count
}

function elementBoundaryPoints(element: Element): {
  readonly start: MarkdownRenderedDomPoint
  readonly end: MarkdownRenderedDomPoint
} | null {
  const parent = element.parentNode
  if (!parent) return null
  let index = 0
  for (let sibling = element.previousSibling; sibling; sibling = sibling.previousSibling) {
    index += 1
  }
  return {
    start: { node: parent, offset: index },
    end: { node: parent, offset: index + 1 },
  }
}

function findRenderedTextPoint(
  segments: readonly MarkdownRenderedTextSegment[],
  offset: number,
  affinity: 'start' | 'end',
): MarkdownRenderedDomPoint | null {
  if (segments.length === 0) return null
  let low = 0
  let high = segments.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (segments[middle]!.end < offset) low = middle + 1
    else high = middle
  }
  const segment = segments[low]
  if (!segment || offset < segment.start || offset > segment.end) return null
  if (offset === segment.start) {
    if (affinity === 'end' && low > 0 && segments[low - 1]?.end === offset) {
      return segments[low - 1]?.endPoint ?? segment.startPoint
    }
    return segment.startPoint
  }
  if (offset === segment.end) {
    if (affinity === 'start' && segments[low + 1]?.start === offset) {
      return segments[low + 1]?.startPoint ?? segment.endPoint
    }
    return segment.endPoint
  }
  if (!segment.textNode) return affinity === 'start' ? segment.startPoint : segment.endPoint
  return { node: segment.textNode, offset: segment.startPoint.offset + offset - segment.start }
}

function isNonRenderedTextFast(
  node: Text,
  inPreOrCode: boolean,
  inInlineTextBlock: boolean,
): boolean {
  if (inPreOrCode || node.data.trim().length > 0) return false
  if (inInlineTextBlock) return false
  const parent = node.parentElement
  if (!parent || !LIST_OR_CELL_TAGS.has(parent.tagName)) return true
  return isMarkdownBlockElement(renderedSibling(node, 'previous'))
    || isMarkdownBlockElement(renderedSibling(node, 'next'))
}

function canonicalTextNodeBounds(node: Text, text: string): { readonly start: number; readonly end: number } {
  const parent = node.parentElement
  let start = 0
  let end = text.length
  const previous = renderedSibling(node, 'previous')
  const next = renderedSibling(node, 'next')
  if (previous instanceof HTMLElement && previous.tagName === 'BR') {
    start = text.match(/^\r?\n/u)?.[0].length ?? 0
  }
  if (
    parent?.tagName === 'LI'
    && parent.classList.contains('task-list-item')
    && previous instanceof HTMLInputElement
    && previous.type === 'checkbox'
  ) {
    start = text.match(/^\s*/u)?.[0].length ?? 0
  }
  if (parent && LIST_OR_CELL_TAGS.has(parent.tagName)) {
    if (isMarkdownBlockElement(previous)) start = Math.max(start, text.match(/^\s*/u)?.[0].length ?? 0)
    if (isMarkdownBlockElement(next)) end = text.match(/\s*$/u)?.index ?? end
  }
  return { start, end: Math.max(start, end) }
}

function renderedSibling(node: Node, direction: 'previous' | 'next'): ChildNode | null {
  let sibling = direction === 'previous' ? node.previousSibling : node.nextSibling
  while (sibling instanceof HTMLElement && sibling.getAttribute('data-drive-annotation-marker') === 'true') {
    sibling = direction === 'previous' ? sibling.previousSibling : sibling.nextSibling
  }
  return sibling
}

function isMarkdownBlockElement(node: Node | null): node is HTMLElement {
  return node instanceof HTMLElement && MARKDOWN_BLOCK_TAGS.has(node.tagName)
}
