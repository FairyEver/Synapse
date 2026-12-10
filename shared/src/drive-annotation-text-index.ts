import type { DriveAnnotationTextPositionSelector, DriveMarkdownProjectionDto } from './drive.js'

type Block = DriveMarkdownProjectionDto['blocks'][number]
type Segment = DriveMarkdownProjectionDto['segments'][number]
const indexes = new WeakMap<DriveMarkdownProjectionDto, DriveAnnotationTextIndex>()

/** Shared by anchors using the same immutable projection and rendered text. */
export function getDriveAnnotationTextIndex(text: string, projection: DriveMarkdownProjectionDto | null): DriveAnnotationTextIndex {
  const cached = projection ? indexes.get(projection) : undefined
  if (cached?.text === text) return cached
  const index = new DriveAnnotationTextIndex(text, projection)
  if (projection) indexes.set(projection, index)
  return index
}

class DriveAnnotationTextIndex {
  readonly length: number
  private readonly offsets: Uint32Array
  private readonly blocksById = new Map<string, Block>()
  private readonly blocks: Array<{ block: Block; order: number; maximumEnd: number }>
  private readonly segments: readonly Segment[]
  private readonly renderedSegmentsSorted: boolean

  constructor(readonly text: string, projection: DriveMarkdownProjectionDto | null) {
    this.offsets = new Uint32Array(text.length + 1)
    let count = 0
    let offset = 0
    for (let index = 0; index < text.length; index += 1) {
      this.offsets[count++] = index
      const code = text.charCodeAt(index)
      if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
        const next = text.charCodeAt(index + 1)
        if (next >= 0xdc00 && next <= 0xdfff) index += 1
      }
      offset = index + 1
    }
    this.offsets[count] = offset
    this.length = count
    this.blocks = (projection?.blocks ?? []).map((block, order) => {
      if (!this.blocksById.has(block.blockId)) this.blocksById.set(block.blockId, block)
      return { block, order, maximumEnd: block.renderedEnd }
    }).sort((left, right) => left.block.renderedStart - right.block.renderedStart || left.order - right.order)
    let maximumEnd = -Infinity
    for (const entry of this.blocks) {
      maximumEnd = Math.max(maximumEnd, entry.block.renderedEnd)
      entry.maximumEnd = maximumEnd
    }
    this.segments = projection?.segments ?? []
    let sorted = true
    for (let index = 1; index < this.segments.length; index += 1) {
      const prev = this.segments[index - 1]!
      const curr = this.segments[index]!
      if (curr.renderedStart < prev.renderedStart || curr.renderedEnd < prev.renderedEnd) {
        sorted = false
        break
      }
    }
    this.renderedSegmentsSorted = sorted
  }

  renderedToSourceRange(renderedRange: DriveAnnotationTextPositionSelector): DriveAnnotationTextPositionSelector | null {
    const segments = this.segments
    if (segments.length === 0) return null
    let first: Segment | undefined
    let last: Segment | undefined
    if (this.renderedSegmentsSorted) {
      // Binary search first segment with renderedEnd > renderedRange.start
      let low = 0
      let high = segments.length
      while (low < high) {
        const middle = (low + high) >>> 1
        if (segments[middle]!.renderedEnd <= renderedRange.start) low = middle + 1
        else high = middle
      }
      if (low < segments.length && segments[low]!.renderedStart < renderedRange.end) {
        first = segments[low]
        // Binary search last segment with renderedStart < renderedRange.end
        let endLow = low
        let endHigh = segments.length
        while (endLow < endHigh) {
          const middle = (endLow + endHigh) >>> 1
          if (segments[middle]!.renderedStart < renderedRange.end) endLow = middle + 1
          else endHigh = middle
        }
        if (endLow > low) {
          last = segments[endLow - 1]
        }
      }
    } else {
      for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index]!
        if (segment.renderedEnd > renderedRange.start && segment.renderedStart < renderedRange.end) {
          if (!first) first = segment
          last = segment
        }
      }
    }
    if (!first || !last) return null
    return {
      start: first.mapping === 'identity'
        ? first.sourceStart + Math.max(0, renderedRange.start - first.renderedStart)
        : first.sourceStart,
      end: last.mapping === 'identity'
        ? last.sourceStart + Math.max(0, renderedRange.end - last.renderedStart)
        : last.sourceEnd,
    }
  }

  slice(start: number, end = this.length): string {
    const from = this.boundary(start)
    const to = Math.max(from, this.boundary(end))
    return this.text.slice(this.offsets[from], this.offsets[to])
  }

  matches(exact: string): DriveAnnotationTextPositionSelector[] {
    if (!exact) return []
    const matches: DriveAnnotationTextPositionSelector[] = []
    for (let offset = this.text.indexOf(exact); offset !== -1; offset = this.text.indexOf(exact, offset + 1)) {
      const start = this.codePointOffset(offset)
      const end = this.codePointOffset(offset + exact.length)
      // Native indexOf can match half of a surrogate pair; code-point matching cannot.
      if (start !== null && end !== null) matches.push({ start, end })
    }
    return matches
  }

  blockById(id: string): Block | undefined { return this.blocksById.get(id) }

  blockForRange(range: DriveAnnotationTextPositionSelector): Block | undefined {
    let low = 0
    let high = this.blocks.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (this.blocks[middle]!.block.renderedStart <= range.start) low = middle + 1
      else high = middle
    }
    let found: { block: Block; order: number } | undefined
    for (let index = low - 1; index >= 0; index -= 1) {
      const entry = this.blocks[index]!
      if (entry.maximumEnd < range.end) break
      if (entry.block.renderedEnd >= range.end && (!found || entry.order < found.order)) found = entry
    }
    return found?.block
  }

  private boundary(value: number): number {
    const integer = Math.trunc(value) || 0
    return integer < 0 ? Math.max(0, this.length + integer) : Math.min(this.length, integer)
  }

  private codePointOffset(utf16Offset: number): number | null {
    let low = 0
    let high = this.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (this.offsets[middle]! < utf16Offset) low = middle + 1
      else high = middle
    }
    return this.offsets[low] === utf16Offset ? low : null
  }
}
