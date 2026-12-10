import { getDriveAnnotationTextIndex } from "./drive-annotation-text-index.js"
import type {
  DriveAnnotationImageSelectorsV2,
  DriveAnnotationPositionStatus,
  DriveAnnotationQuoteStatus,
  DriveAnnotationTextSelectorsV2,
  DriveAnnotationTextPositionSelector,
  DriveMarkdownProjectionDto,
} from "./drive.js"

export interface DriveAnnotationAnchorResolution {
  readonly positionStatus: DriveAnnotationPositionStatus
  readonly quoteStatus: DriveAnnotationQuoteStatus
  readonly sourceRange: DriveAnnotationTextPositionSelector | null
  readonly renderedRange: DriveAnnotationTextPositionSelector | null
  readonly confidence: number
}

export function resolveDriveAnnotationAnchor(input: {
  readonly selectors: DriveAnnotationTextSelectorsV2
  readonly projection: DriveMarkdownProjectionDto | null
  readonly sourceText: string
  readonly renderedText: string
  readonly crdtSourceRange?: DriveAnnotationTextPositionSelector | null
  readonly diffSourceRange?: DriveAnnotationTextPositionSelector | null
}): DriveAnnotationAnchorResolution {
  const projection = input.projection
  if (!projection) return unavailableResolution()
  input = {
    ...input,
    selectors: {
      ...input.selectors,
      quote: {
        exact: input.selectors.quote.exact.replace(/\r\n?/gu, "\n"),
        prefix: input.selectors.quote.prefix.replace(/\r\n?/gu, "\n"),
        suffix: input.selectors.quote.suffix.replace(/\r\n?/gu, "\n"),
      },
    },
  }
  const exact = input.selectors.quote.exact

  const crdtRangeCollapsed = Boolean(input.crdtSourceRange
    && input.crdtSourceRange.start === input.crdtSourceRange.end)

  const crdtCandidate = input.crdtSourceRange && !crdtRangeCollapsed
    ? sourceToRenderedCandidate(projection, input.crdtSourceRange)
    : null
  let relationshipIndicatesDeletion = crdtRangeCollapsed
  if (crdtCandidate) {
    const crdtResolution = classifyCandidate(input, crdtCandidate, 1, true)
    if (crdtResolution?.quoteStatus === "exact") return crdtResolution
    const fuzzyResolution = resolveNearbyModifiedCandidate(input, crdtCandidate.renderedRange, 0.9)
    if (fuzzyResolution) return preferNearbyResolution(input, crdtResolution, fuzzyResolution)
    if (crdtResolution?.positionStatus === "attached") return crdtResolution
    relationshipIndicatesDeletion = true
  }

  const semanticCandidates = semanticCandidateRanges(input.selectors, projection, textIndex(input))
  if (semanticCandidates.requiresExactMatch) {
    const matches = semanticCandidates.candidates.filter((candidate) =>
      textIndex(input).slice(candidate.renderedRange.start, candidate.renderedRange.end) === exact)
    if (matches.length === 1) return classifyCandidate(input, matches[0], 0.97, false)!
    if (matches.length > 1) return {
      positionStatus: "ambiguous",
      quoteStatus: "exact",
      sourceRange: null,
      renderedRange: null,
      confidence: 0,
    }
  }
  const semanticCandidate = semanticCandidates.requiresExactMatch ? null : semanticCandidates.candidates[0]
  if (semanticCandidate) {
    const semanticResolution = classifyCandidate(input, semanticCandidate, 0.97, false)
    if (semanticResolution?.quoteStatus === "exact") return semanticResolution
    const fuzzyResolution = resolveNearbyModifiedCandidate(input, semanticCandidate.renderedRange, 0.88)
    if (fuzzyResolution) return preferNearbyResolution(input, semanticResolution, fuzzyResolution)
    if (semanticResolution) return semanticResolution
  }

  const diffCandidate = input.diffSourceRange
    ? sourceToRenderedCandidate(projection, input.diffSourceRange)
    : null
  if (diffCandidate) {
    const diffResolution = classifyCandidate(input, diffCandidate, 0.92, true, 0.72)
    if (diffResolution?.quoteStatus === "exact") return diffResolution
    const fuzzyResolution = resolveNearbyModifiedCandidate(input, diffCandidate.renderedRange, 0.84)
    if (fuzzyResolution) return preferNearbyResolution(input, diffResolution, fuzzyResolution)
    if (diffResolution?.positionStatus === "attached") return diffResolution
    relationshipIndicatesDeletion = true
  }

  const exactMatches = textIndex(input).matches(exact)
  if (exactMatches.length === 1) {
    return withSourceRange(textIndex(input), exactMatches[0], "attached", "exact", 0.9)
  }
  if (exactMatches.length > 1) {
    const [best, second] = bestQuoteCandidates(input, exactMatches)
    if (best && best.score >= 4 && (!second || best.score - second.score >= 2)) {
      return withSourceRange(textIndex(input), best.range, "attached", "exact", Math.min(0.89, 0.72 + best.score / 40))
    }
    return {
      positionStatus: "ambiguous",
      quoteStatus: "exact",
      sourceRange: null,
      renderedRange: null,
      confidence: 0,
    }
  }

  const contextualMatches = contextualCandidateRanges(input)
  const [contextualBest, contextualSecond] = bestQuoteCandidates(input, contextualMatches)
  if (contextualBest && contextualBest.score >= 10
    && (!contextualSecond || contextualBest.score - contextualSecond.score >= 2)) {
    const sourceRange = textIndex(input).renderedToSourceRange(contextualBest.range)
    if (sourceRange) {
      const resolution = classifyCandidate(input, { sourceRange, renderedRange: contextualBest.range }, 0.82, false)
      if (resolution) return resolution
    }
  }
  if (contextualMatches.length > 1) {
    return {
      positionStatus: "ambiguous",
      quoteStatus: "modified",
      sourceRange: null,
      renderedRange: null,
      confidence: 0,
    }
  }

  return {
    positionStatus: relationshipIndicatesDeletion ? "source_deleted" : "orphaned",
    quoteStatus: "deleted",
    sourceRange: null,
    renderedRange: null,
    confidence: 0,
  }
}

export function resolveDriveImageAnnotationAnchor(input: {
  readonly selectors: DriveAnnotationImageSelectorsV2
  readonly projection: DriveMarkdownProjectionDto | null
  readonly crdtSourceRange?: DriveAnnotationTextPositionSelector | null
  readonly diffSourceRange?: DriveAnnotationTextPositionSelector | null
}): DriveAnnotationAnchorResolution {
  const images = input.projection?.images
  if (!input.projection || !images) return unavailableResolution()
  const resourceKey = input.selectors.identity.resourceKey

  const positionedCandidates = [input.selectors.position, input.crdtSourceRange, input.diffSourceRange]
  for (const range of positionedCandidates) {
    if (!range) continue
    const match = images.find((image) => image.sourceStart === range.start
      && image.sourceEnd === range.end
      && image.resourceKey === resourceKey)
    if (match) return attachedImageResolution(match.sourceStart, match.sourceEnd, range === input.selectors.position ? 1 : 0.96)
  }

  const semanticMatch = images.find((image) => image.blockId === input.selectors.semantic.blockId
    && image.imageIndex === input.selectors.semantic.imageIndex
    && image.resourceKey === resourceKey)
  if (semanticMatch) return attachedImageResolution(semanticMatch.sourceStart, semanticMatch.sourceEnd, 0.92)

  const identityMatches = images.filter((image) => image.resourceKey === resourceKey)
  if (identityMatches.length === 1) {
    const match = identityMatches[0]
    return attachedImageResolution(match.sourceStart, match.sourceEnd, 0.86)
  }
  if (identityMatches.length > 1) {
    return {
      positionStatus: "ambiguous",
      quoteStatus: "deleted",
      sourceRange: null,
      renderedRange: null,
      confidence: 0,
    }
  }
  return {
    positionStatus: "orphaned",
    quoteStatus: "deleted",
    sourceRange: null,
    renderedRange: null,
    confidence: 0,
  }
}

function attachedImageResolution(start: number, end: number, confidence: number): DriveAnnotationAnchorResolution {
  return {
    positionStatus: "attached",
    quoteStatus: "exact",
    sourceRange: { start, end },
    renderedRange: null,
    confidence,
  }
}

function contextualCandidateRanges(
  input: Parameters<typeof resolveDriveAnnotationAnchor>[0],
): DriveAnnotationTextPositionSelector[] {
  const { prefix, suffix, exact } = input.selectors.quote
  if (!prefix && !suffix) return []
  const text = textIndex(input)
  const exactLength = codePointCount(exact)
  const maximumCandidateLength = Math.max(exactLength * 4, exactLength + 256)
  const prefixMatches = prefix ? textIndex(input).matches(prefix) : []
  const suffixMatches = suffix ? textIndex(input).matches(suffix) : []
  const candidates: DriveAnnotationTextPositionSelector[] = []

  if (prefix && suffix) {
    for (const prefixMatch of prefixMatches) {
      for (const suffixMatch of suffixMatches) {
        const length = suffixMatch.start - prefixMatch.end
        if (length > 0 && length <= maximumCandidateLength) {
          candidates.push({ start: prefixMatch.end, end: suffixMatch.start })
        }
      }
    }
    return candidates
  }

  if (prefix) {
    for (const prefixMatch of prefixMatches) {
      const end = Math.min(text.length, prefixMatch.end + exactLength)
      if (end > prefixMatch.end) candidates.push({ start: prefixMatch.end, end })
    }
  } else {
    for (const suffixMatch of suffixMatches) {
      const start = Math.max(0, suffixMatch.start - exactLength)
      if (suffixMatch.start > start) candidates.push({ start, end: suffixMatch.start })
    }
  }
  return candidates
}

export function sliceByCodePoints(value: string, start: number, end?: number): string {
  const rawStart = Math.trunc(start) || 0
  const rawEnd = end === undefined ? undefined : (Math.trunc(end) || 0)
  if (rawStart < 0 || (rawEnd !== undefined && rawEnd < 0)) {
    const total = codePointCount(value)
    const normalizedStart = rawStart < 0 ? Math.max(0, total + rawStart) : Math.min(rawStart, total)
    const normalizedEnd = rawEnd === undefined
      ? total
      : rawEnd < 0 ? Math.max(0, total + rawEnd) : Math.min(rawEnd, total)
    if (normalizedEnd <= normalizedStart) return ""
    return sliceByNonNegativeCodePoints(value, normalizedStart, normalizedEnd)
  }
  if (rawEnd !== undefined && rawEnd <= rawStart) return ""
  return sliceByNonNegativeCodePoints(value, rawStart, rawEnd)
}

function sliceByNonNegativeCodePoints(value: string, start: number, end: number | undefined): string {
  let cpIndex = 0
  let utf16Start = -1
  let utf16End = value.length
  for (let index = 0; index < value.length; index += 1) {
    if (cpIndex === start) {
      utf16Start = index
      if (end === undefined) return value.slice(utf16Start)
    }
    if (end !== undefined && cpIndex === end) {
      utf16End = index
      break
    }
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
    }
    cpIndex += 1
  }
  if (utf16Start === -1) return ""
  return value.slice(utf16Start, utf16End)
}

export function codePointCount(value: string): number {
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

function classifyCandidate(
  input: Parameters<typeof resolveDriveAnnotationAnchor>[0],
  candidate: { readonly sourceRange: DriveAnnotationTextPositionSelector; readonly renderedRange: DriveAnnotationTextPositionSelector },
  confidence: number,
  allowRelationshipEvidence: boolean,
  minimumSimilarity = 0.35,
): DriveAnnotationAnchorResolution | null {
  const selected = textIndex(input).slice(candidate.renderedRange.start, candidate.renderedRange.end)
  if (selected === input.selectors.quote.exact) {
    return { positionStatus: "attached", quoteStatus: "exact", ...candidate, confidence }
  }
  const similarity = quoteSimilarity(selected, input.selectors.quote.exact)
  if (candidate.renderedRange.end > candidate.renderedRange.start
    && (similarity >= minimumSimilarity || preservesQuoteContext(input, candidate.renderedRange))) {
    return { positionStatus: "attached", quoteStatus: "modified", ...candidate, confidence: Math.min(confidence, 0.86) }
  }
  if (allowRelationshipEvidence) return {
    positionStatus: "source_deleted",
    quoteStatus: "deleted",
    sourceRange: null,
    renderedRange: null,
    confidence: 0,
  }
  return null
}

function resolveNearbyModifiedCandidate(
  input: Parameters<typeof resolveDriveAnnotationAnchor>[0],
  origin: DriveAnnotationTextPositionSelector,
  confidence: number,
): DriveAnnotationAnchorResolution | null {
  const exactLength = codePointCount(input.selectors.quote.exact)
  if (exactLength < 6 || exactLength > 128) return null
  const renderedLength = textIndex(input).length
  const windowStart = Math.max(0, origin.start - 96)
  const windowEnd = Math.min(renderedLength, origin.end + 96)
  const match = closestApproximateSubstring(
    textIndex(input).slice(windowStart, windowEnd),
    input.selectors.quote.exact,
    { start: origin.start - windowStart, end: origin.end - windowStart },
  )
  if (!match || match.score < 0.72) return null
  const renderedRange = { start: windowStart + match.start, end: windowStart + match.end }
  const sourceRange = textIndex(input).renderedToSourceRange(renderedRange)
  if (!sourceRange) return null
  const selected = textIndex(input).slice(renderedRange.start, renderedRange.end)
  return {
    positionStatus: "attached",
    quoteStatus: selected === input.selectors.quote.exact ? "exact" : "modified",
    sourceRange,
    renderedRange,
    confidence: Math.min(confidence, match.score * 0.9),
  }
}

function preferNearbyResolution(
  input: Parameters<typeof resolveDriveAnnotationAnchor>[0],
  direct: DriveAnnotationAnchorResolution | null,
  nearby: DriveAnnotationAnchorResolution,
): DriveAnnotationAnchorResolution {
  if (direct?.positionStatus !== "attached" || !direct.renderedRange || !nearby.renderedRange) return nearby
  const exact = Array.from(input.selectors.quote.exact)
  const directScore = editSimilarity(exact, Array.from(textIndex(input).slice(direct.renderedRange.start, direct.renderedRange.end)))
  const nearbyScore = editSimilarity(exact, Array.from(textIndex(input).slice(nearby.renderedRange.start, nearby.renderedRange.end)))
  return nearbyScore - directScore >= 0.08 ? nearby : direct
}

function closestApproximateSubstring(
  textValue: string,
  exactValue: string,
  origin: DriveAnnotationTextPositionSelector,
): { readonly start: number; readonly end: number; readonly score: number } | null {
  const text = Array.from(textValue)
  const exact = Array.from(exactValue)
  const minimumLength = Math.max(2, Math.floor(exact.length * 0.55))
  const maximumLength = Math.min(text.length, Math.ceil(exact.length * 1.55) + 16)
  const startMinimum = Math.max(0, origin.start - 48)
  const startMaximum = Math.min(text.length - minimumLength, origin.start + 48)
  const exactBigrams = bigramCounts(exact)
  const candidates: Array<{ readonly start: number; readonly end: number; readonly score: number }> = []
  for (let start = startMinimum; start <= startMaximum; start += 1) {
    for (let length = minimumLength; length <= maximumLength && start + length <= text.length; length += 1) {
      const score = bigramSimilarity(exact, exactBigrams, text.slice(start, start + length))
      if (score >= 0.5) candidates.push({ start, end: start + length, score })
    }
  }
  candidates.sort((left, right) => right.score - left.score
    || rangeDistance(left, origin) - rangeDistance(right, origin)
    || left.start - right.start)
  const refined = candidates.slice(0, 64).map((candidate) => ({
    ...candidate,
    score: editSimilarity(exact, text.slice(candidate.start, candidate.end)),
  })).sort((left, right) => right.score - left.score
    || rangeDistance(left, origin) - rangeDistance(right, origin)
    || left.start - right.start)
  const best = refined[0]
  if (!best) return null
  const bestDistance = rangeDistance(best, origin)
  if (refined.some((candidate) => (candidate.end <= best.start || candidate.start >= best.end)
    && candidate.score >= best.score - 0.08
    && rangeDistance(candidate, origin) <= bestDistance + 8)) return null
  return best
}

function rangeDistance(
  range: DriveAnnotationTextPositionSelector,
  origin: DriveAnnotationTextPositionSelector,
): number {
  return Math.abs(range.start - origin.start) + Math.abs(range.end - origin.end)
}

function bigramSimilarity(
  left: readonly string[],
  leftPairs: ReadonlyMap<string, number>,
  right: readonly string[],
): number {
  const rightPairs = bigramCounts(right)
  let intersection = 0
  for (const [pair, count] of leftPairs) {
    intersection += Math.min(count, rightPairs.get(pair) ?? 0)
  }
  const denominator = Math.max(1, left.length - 1 + right.length - 1)
  return (2 * intersection) / denominator
}

function editSimilarity(left: readonly string[], right: readonly string[]): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    const current = new Array<number>(right.length + 1)
    current[0] = leftIndex
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      current[rightIndex] = Math.min(
        current[rightIndex - 1]! + 1,
        previous[rightIndex]! + 1,
        previous[rightIndex - 1]! + (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1),
      )
    }
    previous = current
  }
  return 1 - previous[right.length]! / Math.max(1, left.length, right.length)
}

function bigramCounts(value: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (let index = 1; index < value.length; index += 1) {
    const pair = `${value[index - 1]}\0${value[index]}`
    counts.set(pair, (counts.get(pair) ?? 0) + 1)
  }
  return counts
}

function quoteSimilarity(left: string, right: string): number {
  const leftPoints = Array.from(left)
  const rightPoints = Array.from(right)
  const denominator = Math.max(leftPoints.length, rightPoints.length)
  if (denominator === 0) return 1
  let prefix = 0
  while (prefix < Math.min(leftPoints.length, rightPoints.length) && leftPoints[prefix] === rightPoints[prefix]) prefix += 1
  let suffix = 0
  while (suffix < Math.min(leftPoints.length, rightPoints.length) - prefix
    && leftPoints[leftPoints.length - 1 - suffix] === rightPoints[rightPoints.length - 1 - suffix]) suffix += 1
  return (prefix + suffix) / denominator
}

function preservesQuoteContext(
  input: Parameters<typeof resolveDriveAnnotationAnchor>[0],
  range: DriveAnnotationTextPositionSelector,
): boolean {
  const { prefix, suffix } = input.selectors.quote
  if (!prefix && !suffix) return false
  const prefixMatches = !prefix || textIndex(input).slice(Math.max(0, range.start - codePointCount(prefix)), range.start) === prefix
  const suffixMatches = !suffix || textIndex(input).slice(range.end, range.end + codePointCount(suffix)) === suffix
  return prefixMatches && suffixMatches
}

function semanticCandidateRanges(
  selectors: DriveAnnotationTextSelectorsV2,
  projection: DriveMarkdownProjectionDto,
  index: ReturnType<typeof getDriveAnnotationTextIndex>,
): {
  readonly candidates: Array<{ readonly sourceRange: DriveAnnotationTextPositionSelector; readonly renderedRange: DriveAnnotationTextPositionSelector }>
  readonly requiresExactMatch: boolean
} {
  const semantic = selectors.semantic
  if (!semantic) return { candidates: [], requiresExactMatch: false }
  const block = index.blockById(semantic.blockId)
  if (!block) return { candidates: [], requiresExactMatch: false }
  const localRanges: DriveAnnotationTextPositionSelector[] = [semantic]
  const carriageReturns = selectors.renderedTextNormalized ? [] : block.authoredCarriageReturnOffsets ?? []
  const normalized = {
    start: semantic.start - carriageReturns.filter((offset) => offset < semantic.start).length,
    end: semantic.end - carriageReturns.filter((offset) => offset < semantic.end).length,
  }
  const requiresExactMatch = normalized.start !== semantic.start || normalized.end !== semantic.end
  if (requiresExactMatch) localRanges.push(normalized)
  const candidates = localRanges.flatMap((range) => {
    const renderedRange = { start: block.renderedStart + range.start, end: block.renderedStart + range.end }
    if (renderedRange.start < block.renderedStart || renderedRange.end > block.renderedEnd || renderedRange.end < renderedRange.start) return []
    const sourceRange = index.renderedToSourceRange(renderedRange)
    return sourceRange ? [{ sourceRange, renderedRange }] : []
  })
  return { candidates, requiresExactMatch }
}

function sourceToRenderedCandidate(
  projection: DriveMarkdownProjectionDto,
  sourceRange: DriveAnnotationTextPositionSelector,
): { readonly sourceRange: DriveAnnotationTextPositionSelector; readonly renderedRange: DriveAnnotationTextPositionSelector } | null {
  const segments = projection.segments
  let first: DriveMarkdownProjectionDto["segments"][number] | undefined
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!
    if (segment.mapping === "identity" && segment.sourceStart <= sourceRange.start && segment.sourceEnd > sourceRange.start) {
      first = segment
      break
    }
  }
  if (!first) return null
  let last: DriveMarkdownProjectionDto["segments"][number] | undefined
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index]!
    if (segment.mapping === "identity" && segment.sourceStart < sourceRange.end && segment.sourceEnd >= sourceRange.end) {
      last = segment
      break
    }
  }
  if (!last) return null
  return {
    sourceRange,
    renderedRange: {
      start: first.renderedStart + (sourceRange.start - first.sourceStart),
      end: last.renderedStart + (sourceRange.end - last.sourceStart),
    },
  }
}

function withSourceRange(
  index: ReturnType<typeof getDriveAnnotationTextIndex>,
  renderedRange: DriveAnnotationTextPositionSelector,
  positionStatus: DriveAnnotationPositionStatus,
  quoteStatus: DriveAnnotationQuoteStatus,
  confidence: number,
): DriveAnnotationAnchorResolution {
  return {
    positionStatus,
    quoteStatus,
    sourceRange: index.renderedToSourceRange(renderedRange),
    renderedRange,
    confidence,
  }
}

function scoreQuoteCandidate(
  input: Parameters<typeof resolveDriveAnnotationAnchor>[0],
  range: DriveAnnotationTextPositionSelector,
): number {
  let score = 0
  const prefix = input.selectors.quote.prefix
  const suffix = input.selectors.quote.suffix
  if (prefix) {
    const before = textIndex(input).slice(Math.max(0, range.start - codePointCount(prefix)), range.start)
    if (before === prefix) score += 6
  }
  if (suffix) {
    const after = textIndex(input).slice(range.end, range.end + codePointCount(suffix))
    if (after === suffix) score += 6
  }
  const block = textIndex(input).blockForRange(range)
  if (block && input.selectors.semantic?.blockType === block.type) score += 2
  if (block && sameTextArray(input.selectors.semantic?.headingPath ?? [], block.headingPath)) score += 3
  const origin = input.selectors.renderedPosition?.start ?? input.selectors.position.start
  const distance = Math.abs(range.start - origin)
  score += Math.max(0, 2 - distance / Math.max(1, textIndex(input).length))
  return score
}

function textIndex(input: Parameters<typeof resolveDriveAnnotationAnchor>[0]) {
  return getDriveAnnotationTextIndex(input.renderedText, input.projection)
}

function bestQuoteCandidates(
  input: Parameters<typeof resolveDriveAnnotationAnchor>[0],
  ranges: readonly DriveAnnotationTextPositionSelector[],
) {
  type Candidate = { readonly range: DriveAnnotationTextPositionSelector; readonly score: number }
  let best: Candidate | undefined
  let second: Candidate | undefined
  for (const range of ranges) {
    const candidate = { range, score: scoreQuoteCandidate(input, range) }
    // Strict comparison preserves the original stable-sort order for tied scores.
    if (!best || candidate.score > best.score) { second = best; best = candidate }
    else if (!second || candidate.score > second.score) second = candidate
  }
  return [best, second] as const
}

function sameTextArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function unavailableResolution(): DriveAnnotationAnchorResolution {
  return {
    positionStatus: "unavailable",
    quoteStatus: "exact",
    sourceRange: null,
    renderedRange: null,
    confidence: 0,
  }
}
