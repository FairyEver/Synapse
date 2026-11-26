export type DiffLineKind = "eq" | "add" | "del"

export interface InlineDiffSegment {
  readonly text: string
  readonly changed: boolean
}

export interface DiffLineOp {
  readonly type: DiffLineKind
  readonly oldLineNumber: number | null
  readonly newLineNumber: number | null
  readonly text: string
  readonly segments?: readonly InlineDiffSegment[]
}

export interface GapExpansionRange {
  readonly top: number
  readonly bottom: number
  readonly all?: boolean
}

export type CollapsedDiffBlock =
  | { readonly kind: "ops"; readonly ops: readonly DiffLineOp[] }
  | {
      readonly kind: "gap"
      readonly key: string
      readonly count: number
      readonly canExpandTop: boolean
      readonly canExpandBottom: boolean
    }

export interface SplitDiffRow {
  readonly left: DiffLineOp | null
  readonly right: DiffLineOp | null
}

export interface DiffStats {
  readonly additions: number
  readonly deletions: number
}

export interface ComputeDriveTextLineDiffOptions {
  readonly inline?: boolean
  readonly maxEditDistance?: number
}

export interface UnifiedDiffHunk {
  readonly index: number
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  readonly additions: number
  readonly deletions: number
  readonly sectionHeading?: string | null
  readonly header: string
  readonly patch?: string
}

export interface BuildUnifiedDiffHunksOptions {
  readonly contextLines?: number
  readonly hunkOffset?: number
  readonly hunkLimit?: number
  readonly maxBytes?: number
  readonly summaryOnly?: boolean
  readonly includeMarkdownHeadings?: boolean
}

export interface BuildUnifiedDiffHunksResult {
  readonly hunks: readonly UnifiedDiffHunk[]
  readonly totalHunks: number
  readonly hasMoreHunks: boolean
  readonly nextHunkOffset: number | null
  readonly truncated: boolean
}

export const DRIVE_TEXT_DIFF_DEFAULT_MAX_EDIT_DISTANCE = 4_000
export const DRIVE_TEXT_DIFF_DEFAULT_HUNK_LIMIT = 20
export const DRIVE_TEXT_DIFF_MAX_HUNK_LIMIT = 50
export const DRIVE_TEXT_DIFF_DEFAULT_MAX_BYTES = 64 * 1024
export const DRIVE_TEXT_DIFF_MAX_BYTES = 128 * 1024

const MAX_INLINE_CELLS = 40_000
const MAX_INLINE_PAIRS = 200

function splitDocumentLines(text: string): string[] {
  if (text.length === 0) return []
  const normalized = text.replace(/\r\n?/gu, "\n")
  const trimmedTrailingNewline = normalized.endsWith("\n")
    ? normalized.slice(0, -1)
    : normalized
  return trimmedTrailingNewline.split("\n")
}

interface RawLineOp {
  readonly type: DiffLineKind
  readonly text: string
}

interface MiddleSnake {
  readonly x: number
  readonly y: number
  readonly u: number
  readonly v: number
}

function findMiddleSnake(
  a: readonly string[],
  aStart: number,
  aEnd: number,
  b: readonly string[],
  bStart: number,
  bEnd: number,
  vf: Int32Array,
  vb: Int32Array,
  offset: number,
  maxD: number,
): MiddleSnake | null {
  const n = aEnd - aStart
  const m = bEnd - bStart
  const delta = n - m
  const odd = (delta & 1) !== 0
  const limit = Math.min(Math.ceil((n + m) / 2), maxD)

  vf[offset + 1] = 0
  vb[offset + 1] = 0

  for (let d = 0; d <= limit; d += 1) {
    // Forward search
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && vf[offset + k - 1]! < vf[offset + k + 1]!)) {
        x = vf[offset + k + 1]!
      } else {
        x = vf[offset + k - 1]! + 1
      }
      let y = x - k
      const x0 = x
      const y0 = y
      while (x < n && y < m && a[aStart + x] === b[bStart + y]) {
        x += 1
        y += 1
      }
      vf[offset + k] = x
      if (odd) {
        const bk = delta - k
        if (bk >= -(d - 1) && bk <= d - 1) {
          const bx = n - vb[offset + bk]!
          if (x >= bx) {
            return {
              x: aStart + x0,
              y: bStart + y0,
              u: aStart + x,
              v: bStart + y,
            }
          }
        }
      }
    }

    // Backward search
    for (let bk = -d; bk <= d; bk += 2) {
      let rx: number
      if (bk === -d || (bk !== d && vb[offset + bk - 1]! < vb[offset + bk + 1]!)) {
        rx = vb[offset + bk + 1]!
      } else {
        rx = vb[offset + bk - 1]! + 1
      }
      let ry = rx - bk
      const rx0 = rx
      const ry0 = ry
      while (rx < n && ry < m && a[aEnd - 1 - rx] === b[bEnd - 1 - ry]) {
        rx += 1
        ry += 1
      }
      vb[offset + bk] = rx
      if (!odd) {
        const fk = delta - bk
        if (fk >= -d && fk <= d) {
          const fx = vf[offset + fk]!
          const bx = n - rx
          if (fx >= bx) {
            return {
              x: aStart + n - rx,
              y: bStart + m - ry,
              u: aStart + n - rx0,
              v: bStart + m - ry0,
            }
          }
        }
      }
    }
  }

  return null
}

function computeMyersRaw(
  a: readonly string[],
  b: readonly string[],
  maxEditDistance: number,
): RawLineOp[] {
  const out: RawLineOp[] = []
  const maxDim = a.length + b.length
  const maxHalfD = Math.min(Math.ceil(maxDim / 2), Math.ceil(maxEditDistance / 2))
  const bufferSize = maxHalfD * 2 + 4
  const offset = maxHalfD + 1
  const vf = new Int32Array(bufferSize)
  const vb = new Int32Array(bufferSize)

  const recurse = (aStart: number, aEnd: number, bStart: number, bEnd: number): void => {
    let as = aStart
    let ae = aEnd
    let bs = bStart
    let be = bEnd

    while (as < ae && bs < be && a[as] === b[bs]) {
      out.push({ type: "eq", text: a[as]! })
      as += 1
      bs += 1
    }

    const suffixStart = ae
    while (ae > as && be > bs && a[ae - 1] === b[be - 1]) {
      ae -= 1
      be -= 1
    }

    const n = ae - as
    const m = be - bs

    if (n === 0) {
      for (let j = bs; j < be; j += 1) out.push({ type: "add", text: b[j]! })
    } else if (m === 0) {
      for (let i = as; i < ae; i += 1) out.push({ type: "del", text: a[i]! })
    } else {
      const snake = findMiddleSnake(a, as, ae, b, bs, be, vf, vb, offset, maxHalfD)
      if (!snake) {
        for (let i = as; i < ae; i += 1) out.push({ type: "del", text: a[i]! })
        for (let j = bs; j < be; j += 1) out.push({ type: "add", text: b[j]! })
      } else {
        recurse(as, snake.x, bs, snake.y)
        for (let i = snake.x; i < snake.u; i += 1) out.push({ type: "eq", text: a[i]! })
        recurse(snake.u, ae, snake.v, be)
      }
    }

    for (let i = ae; i < suffixStart; i += 1) {
      out.push({ type: "eq", text: a[i]! })
    }
  }

  recurse(0, a.length, 0, b.length)
  return out
}

export function computeDriveTextLineDiff(
  oldText: string,
  newText: string,
  options: ComputeDriveTextLineDiffOptions = {},
): DiffLineOp[] {
  const a = splitDocumentLines(oldText)
  const b = splitDocumentLines(newText)
  const m = a.length
  const n = b.length

  let prefix = 0
  while (prefix < m && prefix < n && a[prefix] === b[prefix]) prefix += 1

  let suffix = 0
  while (
    suffix < m - prefix &&
    suffix < n - prefix &&
    a[m - 1 - suffix] === b[n - 1 - suffix]
  ) {
    suffix += 1
  }

  const ops: DiffLineOp[] = []
  let oldLn = 1
  let newLn = 1

  for (let index = 0; index < prefix; index += 1) {
    ops.push({
      type: "eq",
      oldLineNumber: oldLn++,
      newLineNumber: newLn++,
      text: a[index]!,
    })
  }

  const midA = a.slice(prefix, m - suffix)
  const midB = b.slice(prefix, n - suffix)
  if (midA.length > 0 || midB.length > 0) {
    const rawMid = computeMyersRaw(
      midA,
      midB,
      options.maxEditDistance ?? DRIVE_TEXT_DIFF_DEFAULT_MAX_EDIT_DISTANCE,
    )
    for (const raw of rawMid) {
      if (raw.type === "eq") {
        ops.push({ type: "eq", oldLineNumber: oldLn++, newLineNumber: newLn++, text: raw.text })
      } else if (raw.type === "del") {
        ops.push({ type: "del", oldLineNumber: oldLn++, newLineNumber: null, text: raw.text })
      } else {
        ops.push({ type: "add", oldLineNumber: null, newLineNumber: newLn++, text: raw.text })
      }
    }
  }

  for (let index = m - suffix; index < m; index += 1) {
    ops.push({
      type: "eq",
      oldLineNumber: oldLn++,
      newLineNumber: newLn++,
      text: a[index]!,
    })
  }

  return options.inline === false ? ops : decorateInlineDiff(ops)
}

function tokenizeInline(line: string): string[] {
  return line.match(/[A-Za-z0-9_`./:-]+|\s+|./gu) ?? []
}

function mergeSegments(parts: readonly InlineDiffSegment[]): InlineDiffSegment[] {
  const merged: InlineDiffSegment[] = []
  for (const part of parts) {
    const last = merged[merged.length - 1]
    if (last && last.changed === part.changed) {
      merged[merged.length - 1] = {
        text: last.text + part.text,
        changed: last.changed,
      }
    } else {
      merged.push(part)
    }
  }
  return merged
}

function diffInlinePair(
  oldLine: string,
  newLine: string,
): {
  readonly oldSegments: readonly InlineDiffSegment[]
  readonly newSegments: readonly InlineDiffSegment[]
} {
  const aFull = tokenizeInline(oldLine)
  const bFull = tokenizeInline(newLine)
  if (aFull.length === 0 || bFull.length === 0) {
    return {
      oldSegments: [{ text: oldLine, changed: false }],
      newSegments: [{ text: newLine, changed: false }],
    }
  }

  let prefix = 0
  while (prefix < aFull.length && prefix < bFull.length && aFull[prefix] === bFull[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < aFull.length - prefix &&
    suffix < bFull.length - prefix &&
    aFull[aFull.length - 1 - suffix] === bFull[bFull.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const a = aFull.slice(prefix, aFull.length - suffix)
  const b = bFull.slice(prefix, bFull.length - suffix)
  if (a.length * b.length > MAX_INLINE_CELLS) {
    const prefixText = aFull.slice(0, prefix).join("")
    const suffixText = suffix > 0 ? aFull.slice(aFull.length - suffix).join("") : ""
    const oldMid = a.join("")
    const newMid = b.join("")
    return {
      oldSegments: mergeSegments([
        ...(prefixText ? [{ text: prefixText, changed: false }] : []),
        ...(oldMid ? [{ text: oldMid, changed: true }] : []),
        ...(suffixText ? [{ text: suffixText, changed: false }] : []),
      ]),
      newSegments: mergeSegments([
        ...(prefixText ? [{ text: prefixText, changed: false }] : []),
        ...(newMid ? [{ text: newMid, changed: true }] : []),
        ...(suffixText ? [{ text: suffixText, changed: false }] : []),
      ]),
    }
  }

  const m = a.length
  const n = b.length
  const width = n + 1
  const dp = new Uint16Array((m + 1) * width)

  for (let i = m - 1; i >= 0; i -= 1) {
    const rowOffset = i * width
    const nextRowOffset = (i + 1) * width
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1
      } else {
        const down = dp[nextRowOffset + j]!
        const right = dp[rowOffset + j + 1]!
        dp[rowOffset + j] = down >= right ? down : right
      }
    }
  }

  const oldParts: InlineDiffSegment[] = []
  const newParts: InlineDiffSegment[] = []
  if (prefix > 0) {
    const prefixText = aFull.slice(0, prefix).join("")
    oldParts.push({ text: prefixText, changed: false })
    newParts.push({ text: prefixText, changed: false })
  }

  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      oldParts.push({ text: a[i]!, changed: false })
      newParts.push({ text: b[j]!, changed: false })
      i += 1
      j += 1
    } else if (dp[(i + 1) * width + j]! >= dp[i * width + j + 1]!) {
      oldParts.push({ text: a[i++]!, changed: true })
    } else {
      newParts.push({ text: b[j++]!, changed: true })
    }
  }
  while (i < m) oldParts.push({ text: a[i++]!, changed: true })
  while (j < n) newParts.push({ text: b[j++]!, changed: true })

  if (suffix > 0) {
    const suffixText = aFull.slice(aFull.length - suffix).join("")
    oldParts.push({ text: suffixText, changed: false })
    newParts.push({ text: suffixText, changed: false })
  }

  return {
    oldSegments: mergeSegments(oldParts),
    newSegments: mergeSegments(newParts),
  }
}

function decorateInlineDiff(ops: readonly DiffLineOp[]): DiffLineOp[] {
  const result = ops.map((op) => ({ ...op }))
  let index = 0
  let totalPairs = 0
  while (index < result.length && totalPairs < MAX_INLINE_PAIRS) {
    if (result[index]!.type === "del") {
      const delStart = index
      while (index < result.length && result[index]!.type === "del") index += 1
      const addStart = index
      while (index < result.length && result[index]!.type === "add") index += 1
      const pairCount = Math.min(
        addStart - delStart,
        index - addStart,
        MAX_INLINE_PAIRS - totalPairs,
      )
      for (let offset = 0; offset < pairCount; offset += 1) {
        const delOp = result[delStart + offset]!
        const addOp = result[addStart + offset]!
        const { oldSegments, newSegments } = diffInlinePair(delOp.text, addOp.text)
        result[delStart + offset] = { ...delOp, segments: oldSegments }
        result[addStart + offset] = { ...addOp, segments: newSegments }
        totalPairs += 1
      }
    } else {
      index += 1
    }
  }
  return result
}

export function getDriveTextDiffStats(ops: readonly DiffLineOp[]): DiffStats {
  let additions = 0
  let deletions = 0
  for (const op of ops) {
    if (op.type === "add") additions += 1
    else if (op.type === "del") deletions += 1
  }
  return { additions, deletions }
}

export function buildDriveCollapsedDiffBlocks(
  ops: readonly DiffLineOp[],
  options: {
    readonly contextLines?: number
    readonly expandedGapKeys?: ReadonlySet<string>
    readonly gapExpansions?: ReadonlyMap<string, GapExpansionRange>
    readonly keyPrefix: string
  },
): CollapsedDiffBlock[] {
  const contextLines = options.contextLines ?? 3
  const visible = new Array<boolean>(ops.length).fill(false)
  for (let i = 0; i < ops.length; i += 1) {
    if (ops[i]!.type !== "eq") {
      const from = Math.max(0, i - contextLines)
      const to = Math.min(ops.length - 1, i + contextLines)
      for (let cursor = from; cursor <= to; cursor += 1) {
        visible[cursor] = true
      }
    }
  }

  const blocks: CollapsedDiffBlock[] = []
  let index = 0
  let gapIndex = 0
  while (index < ops.length) {
    if (visible[index]) {
      const chunk: DiffLineOp[] = []
      while (index < ops.length && visible[index]) chunk.push(ops[index++]!)
      blocks.push({ kind: "ops", ops: chunk })
    } else {
      const start = index
      while (index < ops.length && !visible[index]) index += 1
      const hidden = ops.slice(start, index)
      const key = `${options.keyPrefix}:gap:${gapIndex++}`
      const expansion = options.gapExpansions?.get(key)
      const expandAll = Boolean(options.expandedGapKeys?.has(key) || expansion?.all)
      const top = Math.max(0, Math.floor(expansion?.top ?? 0))
      const bottom = Math.max(0, Math.floor(expansion?.bottom ?? 0))
      const remaining = hidden.length - top - bottom
      if (expandAll || remaining <= 2) {
        blocks.push({ kind: "ops", ops: hidden })
      } else {
        if (top > 0) {
          blocks.push({ kind: "ops", ops: hidden.slice(0, top) })
        }
        blocks.push({
          kind: "gap",
          key,
          count: remaining,
          canExpandTop: start > 0,
          canExpandBottom: index < ops.length,
        })
        if (bottom > 0) {
          blocks.push({ kind: "ops", ops: hidden.slice(hidden.length - bottom) })
        }
      }
    }
  }
  return blocks
}

export function buildDriveSplitDiffRows(ops: readonly DiffLineOp[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = []
  let index = 0
  while (index < ops.length) {
    const current = ops[index]!
    if (current.type === "eq") {
      rows.push({ left: current, right: current })
      index += 1
      continue
    }
    const dels: DiffLineOp[] = []
    const adds: DiffLineOp[] = []
    while (index < ops.length && ops[index]!.type === "del") dels.push(ops[index++]!)
    while (index < ops.length && ops[index]!.type === "add") adds.push(ops[index++]!)
    const maxLen = Math.max(dels.length, adds.length)
    for (let offset = 0; offset < maxLen; offset += 1) {
      rows.push({
        left: dels[offset] ?? null,
        right: adds[offset] ?? null,
      })
    }
  }
  return rows
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

function truncateUtf8ToBytes(value: string, maxBytes: number): { readonly text: string; readonly truncated: boolean } {
  if (maxBytes <= 0) return { text: "", truncated: value.length > 0 }
  const encoder = new TextEncoder()
  const bytes = encoder.encode(value)
  if (bytes.byteLength <= maxBytes) return { text: value, truncated: false }
  let end = maxBytes
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1
  return {
    text: new TextDecoder().decode(bytes.subarray(0, end)),
    truncated: true,
  }
}

function buildMarkdownHeadingByOpIndex(ops: readonly DiffLineOp[]): Array<string | null> {
  const headings = new Array<string | null>(ops.length).fill(null)
  let currentHeading: string | null = null
  let activeFenceChar: "`" | "~" | null = null
  let activeFenceLength = 0

  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i]!
    // Track headings along the resulting (eq/add) document timeline; fallback to del if needed.
    if (op.type !== "del") {
      const line = op.text
      const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)
      if (fenceMatch) {
        const marker = fenceMatch[1]!
        const fenceChar = marker[0] as "`" | "~"
        if (!activeFenceChar) {
          activeFenceChar = fenceChar
          activeFenceLength = marker.length
        } else if (activeFenceChar === fenceChar && marker.length >= activeFenceLength && /^\s{0,3}[`~]+\s*$/u.test(line)) {
          activeFenceChar = null
          activeFenceLength = 0
        }
      } else if (!activeFenceChar) {
        const headingMatch = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/u.exec(line)
        if (headingMatch) {
          const text = `${headingMatch[1]} ${headingMatch[2]!.trim()}`
          currentHeading = text.length > 120 ? `${text.slice(0, 119)}…` : text
        }
      }
    }
    headings[i] = currentHeading
  }
  return headings
}

export function buildDriveUnifiedDiffHunks(
  ops: readonly DiffLineOp[],
  options: BuildUnifiedDiffHunksOptions = {},
): BuildUnifiedDiffHunksResult {
  const contextLines = Math.max(0, Math.min(10, Math.floor(options.contextLines ?? 3)))
  const hunkOffset = Math.max(0, Math.floor(options.hunkOffset ?? 0))
  const hunkLimit = Math.max(
    1,
    Math.min(DRIVE_TEXT_DIFF_MAX_HUNK_LIMIT, Math.floor(options.hunkLimit ?? DRIVE_TEXT_DIFF_DEFAULT_HUNK_LIMIT)),
  )
  const maxBytes = Math.max(
    512,
    Math.min(DRIVE_TEXT_DIFF_MAX_BYTES, Math.floor(options.maxBytes ?? DRIVE_TEXT_DIFF_DEFAULT_MAX_BYTES)),
  )
  const summaryOnly = Boolean(options.summaryOnly)
  const headingsByIndex = options.includeMarkdownHeadings ? buildMarkdownHeadingByOpIndex(ops) : null

  const visible = new Array<boolean>(ops.length).fill(false)
  for (let i = 0; i < ops.length; i += 1) {
    if (ops[i]!.type !== "eq") {
      const from = Math.max(0, i - contextLines)
      const to = Math.min(ops.length - 1, i + contextLines)
      for (let cursor = from; cursor <= to; cursor += 1) visible[cursor] = true
    }
  }

  const rawHunks: Array<{ readonly startIndex: number; readonly chunk: readonly DiffLineOp[] }> = []
  let cursor = 0
  while (cursor < ops.length) {
    if (!visible[cursor]) {
      cursor += 1
      continue
    }
    const startIndex = cursor
    const chunk: DiffLineOp[] = []
    while (cursor < ops.length && visible[cursor]) {
      chunk.push(ops[cursor++]!)
    }
    rawHunks.push({ startIndex, chunk })
  }

  const totalHunks = rawHunks.length
  const hunks: UnifiedDiffHunk[] = []
  let usedBytes = 0
  let truncated = false
  let stoppedAtIndex = hunkOffset

  for (let i = hunkOffset; i < Math.min(totalHunks, hunkOffset + hunkLimit); i += 1) {
    const { startIndex, chunk } = rawHunks[i]!
    let oldStart = 0
    let oldLines = 0
    let newStart = 0
    let newLines = 0
    let additions = 0
    let deletions = 0
    for (const op of chunk) {
      if (op.oldLineNumber !== null) {
        if (oldStart === 0) oldStart = op.oldLineNumber
        oldLines += 1
      }
      if (op.newLineNumber !== null) {
        if (newStart === 0) newStart = op.newLineNumber
        newLines += 1
      }
      if (op.type === "add") additions += 1
      else if (op.type === "del") deletions += 1
    }
    const sectionHeading = headingsByIndex
      ? (headingsByIndex[startIndex] ?? headingsByIndex[startIndex + chunk.length - 1] ?? null)
      : undefined
    const baseHeader = `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`
    const header = sectionHeading ? `${baseHeader} ${sectionHeading}` : baseHeader
    if (summaryOnly) {
      hunks.push({
        index: i,
        oldStart,
        oldLines,
        newStart,
        newLines,
        additions,
        deletions,
        ...(sectionHeading !== undefined ? { sectionHeading } : {}),
        header,
      })
      stoppedAtIndex = i + 1
      continue
    }

    const patchBody = chunk
      .map((op) => `${op.type === "add" ? "+" : op.type === "del" ? "-" : " "}${op.text}`)
      .join("\n")
    const entryBytes = utf8ByteLength(header) + utf8ByteLength(patchBody) + 64
    if (usedBytes + entryBytes > maxBytes) {
      if (hunks.length === 0) {
        const remaining = Math.max(256, maxBytes - utf8ByteLength(header) - 64)
        const clipped = truncateUtf8ToBytes(patchBody, remaining)
        hunks.push({
          index: i,
          oldStart,
          oldLines,
          newStart,
          newLines,
          additions,
          deletions,
          ...(sectionHeading !== undefined ? { sectionHeading } : {}),
          header,
          patch: clipped.text,
        })
        stoppedAtIndex = i + 1
      }
      truncated = true
      break
    }

    usedBytes += entryBytes
    hunks.push({
      index: i,
      oldStart,
      oldLines,
      newStart,
      newLines,
      additions,
      deletions,
      ...(sectionHeading !== undefined ? { sectionHeading } : {}),
      header,
      patch: patchBody,
    })
    stoppedAtIndex = i + 1
  }

  const hasMoreHunks = stoppedAtIndex < totalHunks
  return {
    hunks,
    totalHunks,
    hasMoreHunks,
    nextHunkOffset: hasMoreHunks ? stoppedAtIndex : null,
    truncated,
  }
}
