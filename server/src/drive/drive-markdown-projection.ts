import { createHash } from "node:crypto"
import type {
  DriveMarkdownProjectionBlockDto,
  DriveMarkdownProjectionDto,
  DriveMarkdownProjectionImageDto,
  DriveMarkdownProjectionSegmentDto,
} from "@synapse/shared"
import { PLATFORM_OBJECT_PATH_PREFIX } from "@synapse/shared"
import { diffArrays } from "diff"
import type { DriveAnnotationTextPositionSelector } from "@synapse/shared"
import { parseDriveMarkdownRelativeImageSrc } from "./drive-markdown-relative-images"

export const DRIVE_MARKDOWN_PROJECTION_SCHEMA_VERSION = 1
export const DRIVE_MARKDOWN_PARSER_VERSION = "remark15-gfm4-img1-html2-lf1-tbl2"

type MarkdownPosition = {
  readonly start: { readonly offset?: number }
  readonly end: { readonly offset?: number }
}

export type MarkdownProjectionNode = {
  readonly type?: string
  readonly value?: unknown
  readonly alt?: unknown
  readonly url?: unknown
  readonly title?: unknown
  readonly identifier?: unknown
  readonly depth?: unknown
  readonly position?: MarkdownPosition
  data?: {
    hName?: string
    hProperties?: Record<string, unknown>
  }
  readonly children?: MarkdownProjectionNode[]
}

type ProjectionBuildOptions = {
  readonly previous?: {
    readonly source: string
    readonly projection: DriveMarkdownProjectionDto
  } | null
}

type MutableProjectionBlock = Omit<DriveMarkdownProjectionBlockDto, "blockId" | "parentBlockId"> & {
  blockId: string
  parentBlockIndex: number | null
}

type MutableProjectionSegment = Omit<DriveMarkdownProjectionSegmentDto, "blockId" | "segmentId"> & {
  readonly blockIndex: number
}

const markdownBlockTypes = new Set([
  "heading",
  "paragraph",
  "blockquote",
  "list",
  "listItem",
  "table",
  "tableRow",
  "code",
  "thematicBreak",
])

const markdownSegmentTypes = new Set(["text", "inlineCode", "code", "image", "break", "html"])
const markdownImageTypes = new Set(["image", "imageReference"])

export function buildDriveMarkdownProjection(
  markdown: string,
  tree: MarkdownProjectionNode,
  options: ProjectionBuildOptions = {},
): DriveMarkdownProjectionDto {
  const sourceSha256 = sha256(markdown)
  const blocks: MutableProjectionBlock[] = []
  const segments: MutableProjectionSegment[] = []
  const pendingImages: Array<{
    readonly blockIndex: number
    readonly segmentIndex: number
    readonly sourceStart: number
    readonly sourceEnd: number
    readonly renderedStart: number
    readonly renderedEnd: number
    readonly source: string
    readonly resourceKey: string
    readonly alt: string
    readonly title: string | null
  }> = []
  const definitions = collectImageDefinitions(tree)
  const utf16ToCodePoint = createUtf16ToCodePointMap(markdown)
  const headingStack: string[] = []
  const hasCrlf = markdown.includes("\r\n")
  let renderedCursor = 0

  const visit = (node: MarkdownProjectionNode, parentBlockIndex: number | null): void => {
    const type = node.type ?? "unknown"
    let currentParentBlockIndex = parentBlockIndex
    const isRootLeafBlock = parentBlockIndex === null && (markdownImageTypes.has(type) || type === "html")
    if ((markdownBlockTypes.has(type) || isRootLeafBlock) && hasOffsets(node)) {
      if (type === "heading") {
        const depth = typeof node.depth === "number" ? node.depth : 1
        headingStack.splice(Math.max(0, depth - 1))
        headingStack[depth - 1] = normalizedVisibleText(node)
      }
      const text = visibleText(node)
      const carriageReturnOffsets = hasCrlf ? Array.from(visibleText(node, false)).flatMap((character, index, points) =>
        character === "\r" && points[index + 1] === "\n" ? [index] : []) : []
      const sourceStart = utf16ToCodePoint(node.position.start.offset ?? 0)
      const sourceEnd = utf16ToCodePoint(node.position.end.offset ?? 0)
      currentParentBlockIndex = blocks.length
      blocks.push({
        blockId: "",
        type,
        parentBlockIndex,
        headingPath: headingStack.filter(Boolean),
        sourceStart,
        sourceEnd,
        renderedStart: renderedCursor,
        renderedEnd: renderedCursor + codePointLength(text),
        textFingerprint: sha256(`${type}\0${normalizeText(text)}`),
        ...(carriageReturnOffsets.length > 0 ? { authoredCarriageReturnOffsets: carriageReturnOffsets } : {}),
      })
    }

    const children = node.children ?? []
    if (children.length > 0) {
      for (const child of children) visit(child, currentParentBlockIndex)
      return
    }

    if ((!markdownSegmentTypes.has(type) && !markdownImageTypes.has(type)) || !hasOffsets(node)) return
    const text = visibleText(node)
    const renderedLength = codePointLength(text)
    const imageSource = markdownImageTypes.has(type) ? resolveImageSource(node, definitions) : null
    if (renderedLength === 0 && type !== "break" && imageSource === null) return
    const blockIndex = currentParentBlockIndex ?? nearestContainingBlock(blocks, utf16ToCodePoint(node.position.start.offset ?? 0))
    if (blockIndex === null) return
    const block = blocks[blockIndex]
    const sourceStart = utf16ToCodePoint(node.position.start.offset ?? 0)
    const sourceEnd = utf16ToCodePoint(node.position.end.offset ?? 0)
    const authoredText = type === "text"
      ? markdown.slice(node.position.start.offset ?? 0, node.position.end.offset ?? 0)
      : ""
    if (authoredText.includes("\r\n") && authoredText.replace(/\r\n?/gu, "\n") === text) {
      segments.push(...splitCrlfTextSegments(authoredText, blockIndex, sourceStart, renderedCursor))
      renderedCursor += renderedLength
      return
    }
    const segmentIndex = segments.length
    segments.push({
      blockIndex,
      sourceStart,
      sourceEnd,
      renderedStart: renderedCursor,
      renderedEnd: renderedCursor + renderedLength,
      mapping: sourceEnd - sourceStart === renderedLength ? "identity" : type === "break" ? "generated" : "markdown_syntax",
    })
    if (imageSource !== null) {
      pendingImages.push({
        blockIndex,
        segmentIndex,
        sourceStart,
        sourceEnd,
        renderedStart: renderedCursor,
        renderedEnd: renderedCursor + renderedLength,
        source: imageSource,
        resourceKey: driveMarkdownImageResourceKey(imageSource),
        alt: typeof node.alt === "string" ? node.alt : "",
        title: resolveImageTitle(node, definitions),
      })
    }
    renderedCursor += renderedLength
  }

  for (const child of tree.children ?? []) visit(child, null)
  inheritBlockIds(markdown, blocks, options.previous ?? null)

  const finalizedBlocks = blocks.map((block) => ({
    blockId: block.blockId,
    type: block.type,
    parentBlockId: block.parentBlockIndex === null ? null : blocks[block.parentBlockIndex]?.blockId ?? null,
    headingPath: block.headingPath,
    sourceStart: block.sourceStart,
    sourceEnd: block.sourceEnd,
    renderedStart: block.renderedStart,
    renderedEnd: block.renderedEnd,
    textFingerprint: block.textFingerprint,
    ...(block.authoredCarriageReturnOffsets ? { authoredCarriageReturnOffsets: block.authoredCarriageReturnOffsets } : {}),
  }))
  const finalizedSegments = segments.map((segment, index) => {
    const blockId = finalizedBlocks[segment.blockIndex]?.blockId ?? finalizedBlocks[0]?.blockId ?? "mdb_root"
    return {
      sourceStart: segment.sourceStart,
      sourceEnd: segment.sourceEnd,
      renderedStart: segment.renderedStart,
      renderedEnd: segment.renderedEnd,
      mapping: segment.mapping,
      blockId,
      segmentId: `mds_${sha256(`${blockId}\0${segment.sourceStart}\0${segment.sourceEnd}\0${index}`).slice(0, 20)}`,
    }
  })
  const blockImageCounts = new Map<string, number>()
  const images: DriveMarkdownProjectionImageDto[] = pendingImages.map((image, documentIndex) => {
    const segment = finalizedSegments[image.segmentIndex]
    const blockId = finalizedBlocks[image.blockIndex]?.blockId ?? segment?.blockId ?? finalizedBlocks[0]?.blockId ?? "mdb_root"
    const imageIndex = blockImageCounts.get(blockId) ?? 0
    blockImageCounts.set(blockId, imageIndex + 1)
    return {
      imageId: `mdimg_${sha256(`${blockId}\0${imageIndex}\0${image.resourceKey}`).slice(0, 24)}`,
      segmentId: segment?.segmentId ?? `mds_${sha256(`${blockId}\0${image.sourceStart}\0${image.sourceEnd}\0image`).slice(0, 20)}`,
      blockId,
      imageIndex,
      documentIndex,
      sourceStart: image.sourceStart,
      sourceEnd: image.sourceEnd,
      renderedStart: image.renderedStart,
      renderedEnd: image.renderedEnd,
      source: image.source,
      resourceKey: image.resourceKey,
      alt: image.alt,
      title: image.title,
    }
  })

  return {
    schemaVersion: DRIVE_MARKDOWN_PROJECTION_SCHEMA_VERSION,
    parserVersion: DRIVE_MARKDOWN_PARSER_VERSION,
    sourceSha256,
    blocks: finalizedBlocks,
    segments: finalizedSegments,
    imageAnchorsVersion: 1,
    images,
  }
}

export function annotateMarkdownProjectionTree(
  tree: MarkdownProjectionNode,
  projection: DriveMarkdownProjectionDto,
  markdown: string,
): void {
  const utf16ToCodePoint = createUtf16ToCodePointMap(markdown)
  const blocksByRange = new Map<string, DriveMarkdownProjectionBlockDto>()
  const segmentsByRange = new Map<string, DriveMarkdownProjectionSegmentDto>()
  const imagesByRange = new Map<string, DriveMarkdownProjectionImageDto>()
  for (const block of projection.blocks) {
    const key = blockRangeKey(block.type, block.sourceStart, block.sourceEnd)
    if (!blocksByRange.has(key)) blocksByRange.set(key, block)
  }
  for (const segment of projection.segments) {
    const key = projectionRangeKey(segment.sourceStart, segment.sourceEnd)
    if (!segmentsByRange.has(key)) segmentsByRange.set(key, segment)
  }
  for (const image of projection.images ?? []) {
    const key = projectionRangeKey(image.sourceStart, image.sourceEnd)
    if (!imagesByRange.has(key)) imagesByRange.set(key, image)
  }
  const visit = (node: MarkdownProjectionNode): void => {
    if (hasOffsets(node)) {
      const sourceStart = utf16ToCodePoint(node.position.start.offset ?? 0)
      const sourceEnd = utf16ToCodePoint(node.position.end.offset ?? 0)
      const block = blocksByRange.get(blockRangeKey(node.type ?? "unknown", sourceStart, sourceEnd))
      const segment = (node.children?.length ?? 0) === 0
        ? segmentsByRange.get(projectionRangeKey(sourceStart, sourceEnd))
        : undefined
      const image = markdownImageTypes.has(node.type ?? "")
        ? imagesByRange.get(projectionRangeKey(sourceStart, sourceEnd))
        : undefined
      if (block || segment || image) {
        node.data = {
          ...(node.data ?? {}),
          hProperties: {
            ...(node.data?.hProperties ?? {}),
            ...(block ? { "data-drive-markdown-block-id": block.blockId } : {}),
            ...(segment ? { "data-drive-markdown-segment-id": segment.segmentId } : {}),
            ...(image ? { "data-drive-markdown-image-id": image.imageId } : {}),
          },
        }
      }
    }
    for (const child of node.children ?? []) visit(child)
  }
  visit(tree)
}

export function codePointLength(value: string): number {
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

export function driveMarkdownImageResourceKey(source: string): string {
  const trimmed = source.trim()
  if (/^data:/iu.test(trimmed)) return `data:${sha256(trimmed)}`

  const fileMatch = /^\/files\/([^/?#]+)(?:[?#]|$)/u.exec(trimmed)
  if (fileMatch) {
    let assetId = fileMatch[1]
    try {
      assetId = decodeURIComponent(assetId)
    } catch {
      // Keep the authored identifier when it is not valid percent encoding.
    }
    return `file:${assetId.normalize("NFC")}`
  }

  const objectMatch = new RegExp(`^${PLATFORM_OBJECT_PATH_PREFIX}/([^/?#]+)(?:[?#]|$)`, "u").exec(trimmed)
  if (objectMatch) {
    let objectId = objectMatch[1]
    try {
      objectId = decodeURIComponent(objectId)
    } catch {
      // Keep the authored identifier when it is not valid percent encoding.
    }
    return `object:${objectId.normalize("NFC")}`
  }

  const relative = parseDriveMarkdownRelativeImageSrc(trimmed)
  if (relative) {
    return `relative:${relative.segments.map((segment) => encodeURIComponent(segment)).join("/")}${relative.suffix}`
  }

  try {
    const url = new URL(trimmed)
    if (url.protocol === "http:" || url.protocol === "https:") {
      return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${url.pathname}${url.search}${url.hash}`
    }
  } catch {
    // Preserve an otherwise unsupported authored source as an opaque identity.
  }
  return `opaque:${trimmed.normalize("NFC")}`
}

export function mapDriveMarkdownSourceRange(
  previousSource: string,
  nextSource: string,
  range: DriveAnnotationTextPositionSelector,
): DriveAnnotationTextPositionSelector | null {
  return mapDriveMarkdownSourceRanges(previousSource, nextSource, [range])[0] ?? null
}

export function mapDriveMarkdownSourceRanges(
  previousSource: string,
  nextSource: string,
  ranges: readonly DriveAnnotationTextPositionSelector[],
): Array<DriveAnnotationTextPositionSelector | null> {
  if (ranges.length === 0) return []
  const previous = Array.from(previousSource)
  const next = Array.from(nextSource)
  const changes = diffArrays(previous, next, { timeout: 500, maxEditLength: 20_000 })
  if (!changes) return ranges.map(() => null)
  const unchanged: Array<{ oldStart: number; oldEnd: number; newStart: number; newEnd: number }> = []
  let oldCursor = 0
  let newCursor = 0
  for (const change of changes) {
    const length = change.value.length
    if (change.added) newCursor += length
    else if (change.removed) oldCursor += length
    else {
      unchanged.push({ oldStart: oldCursor, oldEnd: oldCursor + length, newStart: newCursor, newEnd: newCursor + length })
      oldCursor += length
      newCursor += length
    }
  }
  return ranges.map((range) => {
    if (range.start < 0 || range.end < range.start || range.end > previous.length) return null
    const mapStart = mapSourceBoundary(range.start, unchanged, next.length, "start")
    const mapEnd = mapSourceBoundary(range.end, unchanged, next.length, "end")
    return mapStart === null || mapEnd === null || mapEnd < mapStart ? null : { start: mapStart, end: mapEnd }
  })
}

export function extractDriveMarkdownRenderedText(tree: MarkdownProjectionNode): string {
  const values: string[] = []
  const visit = (node: MarkdownProjectionNode): void => {
    const children = node.children ?? []
    if (children.length > 0) {
      for (const child of children) visit(child)
      return
    }
    if (!markdownSegmentTypes.has(node.type ?? "") && !markdownImageTypes.has(node.type ?? "")) return
    values.push(visibleText(node))
  }
  visit(tree)
  return values.join("")
}

function inheritBlockIds(
  markdown: string,
  blocks: MutableProjectionBlock[],
  previous: ProjectionBuildOptions["previous"],
): void {
  const used = new Set<string>()
  const mappedPreviousRanges = previous ? mapPreviousBlockRanges(previous.source, markdown, previous.projection.blocks) : []
  const exactRangeCandidates = new Map<string, typeof mappedPreviousRanges>()
  for (const candidate of mappedPreviousRanges) {
    const key = blockRangeKey(candidate.block.type, candidate.sourceStart, candidate.sourceEnd)
    let bucket = exactRangeCandidates.get(key)
    if (!bucket) {
      bucket = []
      exactRangeCandidates.set(key, bucket)
    }
    bucket.push(candidate)
  }
  const overlapIndexByType = new Map<
    string,
    Array<{ readonly candidate: (typeof mappedPreviousRanges)[number]; readonly maxSourceEnd: number }>
  >()
  for (const candidate of mappedPreviousRanges) {
    let bucket = overlapIndexByType.get(candidate.block.type)
    if (!bucket) {
      bucket = []
      overlapIndexByType.set(candidate.block.type, bucket)
    }
    bucket.push({ candidate, maxSourceEnd: candidate.sourceEnd })
  }
  for (const bucket of overlapIndexByType.values()) {
    bucket.sort((left, right) => left.candidate.sourceStart - right.candidate.sourceStart)
    let runningMaxEnd = -Infinity
    for (let index = 0; index < bucket.length; index += 1) {
      runningMaxEnd = Math.max(runningMaxEnd, bucket[index]!.candidate.sourceEnd)
      bucket[index] = { candidate: bucket[index]!.candidate, maxSourceEnd: runningMaxEnd }
    }
  }
  const fingerprintCandidates = new Map<string, DriveMarkdownProjectionBlockDto[]>()
  for (const candidate of previous?.projection.blocks ?? []) {
    const key = blockFingerprintKey(candidate)
    let bucket = fingerprintCandidates.get(key)
    if (!bucket) {
      bucket = []
      fingerprintCandidates.set(key, bucket)
    }
    bucket.push(candidate)
  }
  for (const [index, block] of blocks.entries()) {
    const exactCandidates = (exactRangeCandidates.get(blockRangeKey(
      block.type,
      block.sourceStart,
      block.sourceEnd,
    )) ?? []).filter((candidate) => !used.has(candidate.block.blockId))
    if (exactCandidates.length === 1) {
      block.blockId = exactCandidates[0].block.blockId
      used.add(block.blockId)
      continue
    }
    const typedCandidates = overlapIndexByType.get(block.type)
    let bestOverlapCandidate: (typeof mappedPreviousRanges)[number] | null = null
    let bestOverlap = 0
    let secondOverlap = 0
    if (typedCandidates && typedCandidates.length > 0 && block.sourceEnd > block.sourceStart) {
      let low = 0
      let high = typedCandidates.length
      while (low < high) {
        const middle = (low + high) >>> 1
        if (typedCandidates[middle]!.candidate.sourceStart < block.sourceEnd) low = middle + 1
        else high = middle
      }
      for (let cursor = low - 1; cursor >= 0; cursor -= 1) {
        const entry = typedCandidates[cursor]!
        if (entry.maxSourceEnd <= block.sourceStart) break
        if (used.has(entry.candidate.block.blockId)) continue
        const overlap = overlapRatio(block, entry.candidate)
        if (overlap < 0.6) continue
        if (overlap > bestOverlap) {
          secondOverlap = bestOverlap
          bestOverlap = overlap
          bestOverlapCandidate = entry.candidate
        } else if (overlap > secondOverlap) {
          secondOverlap = overlap
        }
      }
    }
    if (bestOverlapCandidate && bestOverlap > secondOverlap) {
      block.blockId = bestOverlapCandidate.block.blockId
      used.add(block.blockId)
      continue
    }

    const matchingFingerprints = (fingerprintCandidates.get(blockFingerprintKey(block)) ?? [])
      .filter((candidate) => !used.has(candidate.blockId))
    if (matchingFingerprints.length === 1) {
      block.blockId = matchingFingerprints[0].blockId
      used.add(block.blockId)
      continue
    }

    block.blockId = `mdb_${sha256(`${block.type}\0${block.textFingerprint}\0${block.sourceStart}\0${index}`).slice(0, 20)}`
    used.add(block.blockId)
  }
}

function blockRangeKey(type: string, sourceStart: number, sourceEnd: number): string {
  return `${type}\0${sourceStart}\0${sourceEnd}`
}

function projectionRangeKey(sourceStart: number, sourceEnd: number): string {
  return `${sourceStart}\0${sourceEnd}`
}

function blockFingerprintKey(block: Pick<
  DriveMarkdownProjectionBlockDto,
  "type" | "textFingerprint" | "headingPath"
>): string {
  return `${block.type}\0${block.textFingerprint}\0${block.headingPath.join("\0")}`
}

function mapPreviousBlockRanges(
  previousSource: string,
  nextSource: string,
  blocks: readonly DriveMarkdownProjectionBlockDto[],
): Array<{ readonly block: DriveMarkdownProjectionBlockDto; readonly sourceStart: number; readonly sourceEnd: number }> {
  const changes = diffArrays(Array.from(previousSource), Array.from(nextSource), { timeout: 75, maxEditLength: 8192 })
  if (!changes) return []
  const unchanged: Array<{ oldStart: number; oldEnd: number; newStart: number; newEnd: number }> = []
  let oldCursor = 0
  let newCursor = 0
  for (const change of changes) {
    const length = change.value.length
    if (change.added) {
      newCursor += length
    } else if (change.removed) {
      oldCursor += length
    } else {
      unchanged.push({ oldStart: oldCursor, oldEnd: oldCursor + length, newStart: newCursor, newEnd: newCursor + length })
      oldCursor += length
      newCursor += length
    }
  }
  return blocks.flatMap((block) => {
    const startChunk = findContainingUnchangedChunk(unchanged, block.sourceStart)
    const endChunk = findContainingUnchangedChunk(unchanged, block.sourceEnd)
    if (!startChunk || !endChunk) return []
    return [{
      block,
      sourceStart: startChunk.newStart + (block.sourceStart - startChunk.oldStart),
      sourceEnd: endChunk.newStart + (block.sourceEnd - endChunk.oldStart),
    }]
  })
}

type UnchangedDiffChunk = {
  readonly oldStart: number
  readonly oldEnd: number
  readonly newStart: number
  readonly newEnd: number
}

function findContainingUnchangedChunk(
  unchanged: readonly UnchangedDiffChunk[],
  offset: number,
): UnchangedDiffChunk | undefined {
  let low = 0
  let high = unchanged.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (unchanged[middle]!.oldEnd < offset) low = middle + 1
    else high = middle
  }
  const candidate = unchanged[low]
  return candidate && offset >= candidate.oldStart && offset <= candidate.oldEnd ? candidate : undefined
}

function mapSourceBoundary(
  offset: number,
  unchanged: readonly UnchangedDiffChunk[],
  nextLength: number,
  affinity: "start" | "end",
): number | null {
  let low = 0
  let high = unchanged.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (unchanged[middle]!.oldEnd < offset) low = middle + 1
    else high = middle
  }
  const candidate = unchanged[low]
  if (candidate && offset >= candidate.oldStart && offset <= candidate.oldEnd) {
    return candidate.newStart + (offset - candidate.oldStart)
  }
  if (affinity === "start") {
    const previous = low > 0 ? unchanged[low - 1] : undefined
    return previous?.newEnd ?? 0
  }
  return candidate && candidate.oldStart >= offset ? candidate.newStart : nextLength
}

function overlapRatio(
  block: Pick<DriveMarkdownProjectionBlockDto, "sourceStart" | "sourceEnd">,
  candidate: { readonly sourceStart: number; readonly sourceEnd: number },
): number {
  const overlap = Math.max(0, Math.min(block.sourceEnd, candidate.sourceEnd) - Math.max(block.sourceStart, candidate.sourceStart))
  const denominator = Math.max(1, Math.max(block.sourceEnd - block.sourceStart, candidate.sourceEnd - candidate.sourceStart))
  return overlap / denominator
}

function nearestContainingBlock(blocks: readonly MutableProjectionBlock[], sourceStart: number): number | null {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]
    if (block.sourceStart <= sourceStart && block.sourceEnd >= sourceStart) return index
  }
  return null
}

function hasOffsets(node: MarkdownProjectionNode): node is MarkdownProjectionNode & { position: MarkdownPosition } {
  return typeof node.position?.start.offset === "number" && typeof node.position?.end.offset === "number"
}

function splitCrlfTextSegments(text: string, blockIndex: number, sourceStart: number, renderedStart: number): MutableProjectionSegment[] {
  const points = Array.from(text)
  const segments: MutableProjectionSegment[] = []
  let start = 0
  let renderedCursor = renderedStart
  const append = (end: number, mapping: MutableProjectionSegment["mapping"]) => {
    if (end === start) return
    const length = mapping === "generated" ? 1 : end - start
    segments.push({
      blockIndex,
      sourceStart: sourceStart + start,
      sourceEnd: sourceStart + end,
      renderedStart: renderedCursor,
      renderedEnd: renderedCursor + length,
      mapping,
    })
    start = end
    renderedCursor += length
  }
  for (let index = 0; index < points.length - 1; index += 1) {
    if (points[index] !== "\r" || points[index + 1] !== "\n") continue
    append(index, "identity")
    append(index + 2, "generated")
    index += 1
  }
  append(points.length, "identity")
  return segments
}

function visibleText(node: MarkdownProjectionNode, normalizeLineEndings = true): string {
  if (node.type === "break") return "\n"
  const value = markdownImageTypes.has(node.type ?? "") && typeof node.alt === "string" ? node.alt : node.value
  // HTML parsing normalizes CRLF and CR without changing the authored source coordinates.
  if (typeof value === "string") return normalizeLineEndings ? value.replace(/\r\n?/gu, "\n") : value
  return (node.children ?? []).map((child) => visibleText(child, normalizeLineEndings)).join("")
}

function collectImageDefinitions(tree: MarkdownProjectionNode): ReadonlyMap<string, { readonly source: string; readonly title: string | null }> {
  const definitions = new Map<string, { readonly source: string; readonly title: string | null }>()
  const visit = (node: MarkdownProjectionNode): void => {
    if (node.type === "definition" && typeof node.identifier === "string" && typeof node.url === "string") {
      definitions.set(normalizeReferenceIdentifier(node.identifier), {
        source: node.url.trim(),
        title: typeof node.title === "string" ? node.title : null,
      })
    }
    for (const child of node.children ?? []) visit(child)
  }
  visit(tree)
  return definitions
}

function resolveImageSource(
  node: MarkdownProjectionNode,
  definitions: ReadonlyMap<string, { readonly source: string; readonly title: string | null }>,
): string | null {
  if (node.type === "image" && typeof node.url === "string") return node.url.trim()
  if (node.type === "imageReference" && typeof node.identifier === "string") {
    return definitions.get(normalizeReferenceIdentifier(node.identifier))?.source ?? null
  }
  return null
}

function resolveImageTitle(
  node: MarkdownProjectionNode,
  definitions: ReadonlyMap<string, { readonly source: string; readonly title: string | null }>,
): string | null {
  if (typeof node.title === "string") return node.title
  if (node.type === "imageReference" && typeof node.identifier === "string") {
    return definitions.get(normalizeReferenceIdentifier(node.identifier))?.title ?? null
  }
  return null
}

function normalizeReferenceIdentifier(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLowerCase()
}

function normalizedVisibleText(node: MarkdownProjectionNode): string {
  return normalizeText(visibleText(node))
}

function normalizeText(value: string): string {
  return value.normalize("NFC").replace(/\s+/gu, " ").trim()
}

function sameHeadingPath(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function createUtf16ToCodePointMap(value: string): (offset: number) => number {
  const offsets = new Array<number>(value.length + 1)
  let utf16Cursor = 0
  let codePointCursor = 0
  offsets[0] = 0
  for (const character of value) {
    const width = character.length
    for (let index = 1; index <= width; index += 1) offsets[utf16Cursor + index] = codePointCursor + 1
    utf16Cursor += width
    codePointCursor += 1
  }
  return (offset) => offsets[Math.max(0, Math.min(value.length, offset))] ?? codePointCursor
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex")
}
