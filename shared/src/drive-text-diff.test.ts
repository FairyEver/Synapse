import { describe, expect, it } from "vitest"
import {
  buildDriveCollapsedDiffBlocks,
  buildDriveSplitDiffRows,
  buildDriveUnifiedDiffHunks,
  computeDriveTextLineDiff,
  getDriveTextDiffStats,
  type DiffLineOp,
} from "./drive-text-diff.js"

function applyDiffToReconstruct(ops: readonly DiffLineOp[]): { readonly oldLines: string[]; readonly newLines: string[] } {
  const oldLines: string[] = []
  const newLines: string[] = []
  for (const op of ops) {
    if (op.type === "eq") {
      oldLines.push(op.text)
      newLines.push(op.text)
    } else if (op.type === "del") {
      oldLines.push(op.text)
    } else {
      newLines.push(op.text)
    }
  }
  return { oldLines, newLines }
}

describe("drive-text-diff (Myers linear-space engine)", () => {
  it("accurately diffs large 12,000-line documents with simultaneous head and tail edits without degrading", () => {
    const lines = Array.from({ length: 12_000 }, (_, i) => `section line ${i + 1}: stable markdown content`)
    const oldText = lines.join("\n")
    const modified = [...lines]
    modified[0] = "section line 1: updated header"
    modified[5_999] = "section line 6000: middle revision"
    modified[11_999] = "section line 12000: appended footer"
    modified.push("brand new final line")
    const newText = modified.join("\n")

    const startedAt = Date.now()
    const ops = computeDriveTextLineDiff(oldText, newText, { inline: false })
    const elapsedMs = Date.now() - startedAt

    expect(getDriveTextDiffStats(ops)).toEqual({ additions: 4, deletions: 3 })
    expect(applyDiffToReconstruct(ops)).toEqual({ oldLines: lines, newLines: modified })
    expect(elapsedMs).toBeLessThan(1_000)

    const hunks = buildDriveUnifiedDiffHunks(ops, { contextLines: 2 })
    expect(hunks.totalHunks).toBe(3)
    expect(hunks.hunks.map((h) => h.oldStart)).toEqual([1, 5998, 11998])
  })

  it("preserves exact reconstruction across varied insert/delete/reorder/empty patterns", () => {
    const cases: Array<[string, string]> = [
      ["", ""],
      ["", "a\nb\nc"],
      ["a\nb\nc", ""],
      ["same", "same"],
      ["a\nb\nc\nd\ne", "x\nb\ny\nd\nz"],
      ["1\n2\n3\n4\n5", "5\n4\n3\n2\n1"],
      ["a\na\nb\na\na", "a\nb\nb\na"],
      ["line1\r\nline2\rline3\n", "line1\nline2-mod\nline3\nline4"],
    ]

    for (const [oldText, newText] of cases) {
      const ops = computeDriveTextLineDiff(oldText, newText)
      const normalizedOld = oldText === "" ? [] : oldText.replace(/\r\n?/gu, "\n").replace(/\n$/u, "").split("\n")
      const normalizedNew = newText === "" ? [] : newText.replace(/\r\n?/gu, "\n").replace(/\n$/u, "").split("\n")
      expect(applyDiffToReconstruct(ops)).toEqual({ oldLines: normalizedOld, newLines: normalizedNew })

      // Verify monotonic line numbers
      let expectedOld = 1
      let expectedNew = 1
      for (const op of ops) {
        if (op.type === "eq") {
          expect(op.oldLineNumber).toBe(expectedOld++)
          expect(op.newLineNumber).toBe(expectedNew++)
        } else if (op.type === "del") {
          expect(op.oldLineNumber).toBe(expectedOld++)
          expect(op.newLineNumber).toBeNull()
        } else {
          expect(op.oldLineNumber).toBeNull()
          expect(op.newLineNumber).toBe(expectedNew++)
        }
      }
    }
  })

  it("supports hunk pagination, summaryOnly, and maxBytes truncation", () => {
    const lines = Array.from({ length: 60 }, (_, i) => `row-${i + 1}`)
    const next = [...lines]
    next[2] = "row-3-changed"
    next[25] = "row-26-changed"
    next[55] = "row-56-changed"
    const ops = computeDriveTextLineDiff(lines.join("\n"), next.join("\n"), { inline: false })

    const page1 = buildDriveUnifiedDiffHunks(ops, { contextLines: 1, hunkOffset: 0, hunkLimit: 2 })
    expect(page1.totalHunks).toBe(3)
    expect(page1.hunks).toHaveLength(2)
    expect(page1.hasMoreHunks).toBe(true)
    expect(page1.nextHunkOffset).toBe(2)
    expect(page1.hunks[0]?.patch).toContain("-row-3\n+row-3-changed")

    const page2 = buildDriveUnifiedDiffHunks(ops, { contextLines: 1, hunkOffset: 2, hunkLimit: 2 })
    expect(page2.hunks).toHaveLength(1)
    expect(page2.hasMoreHunks).toBe(false)
    expect(page2.nextHunkOffset).toBeNull()

    const summary = buildDriveUnifiedDiffHunks(ops, { contextLines: 1, summaryOnly: true })
    expect(summary.totalHunks).toBe(3)
    expect(summary.hunks.every((h) => h.patch === undefined)).toBe(true)

    const bigOld = Array.from({ length: 40 }, (_, i) => `old-${i}-${"x".repeat(80)}`).join("\n")
    const bigNew = Array.from({ length: 40 }, (_, i) => `new-${i}-${"y".repeat(80)}`).join("\n")
    const bigOps = computeDriveTextLineDiff(bigOld, bigNew, { inline: false })
    const clipped = buildDriveUnifiedDiffHunks(bigOps, { maxBytes: 512 })
    expect(clipped.truncated).toBe(true)
    expect(clipped.hunks).toHaveLength(1)
    expect(clipped.hunks[0]?.patch?.length).toBeGreaterThan(0)
  })

  it("computes inline word highlights, collapsed blocks, and split rows", () => {
    const ops = computeDriveTextLineDiff("alpha beta gamma", "alpha delta gamma")
    expect(ops[0]?.segments?.some((s) => s.changed && s.text === "beta")).toBe(true)
    expect(ops[1]?.segments?.some((s) => s.changed && s.text === "delta")).toBe(true)

    const blocks = buildDriveCollapsedDiffBlocks(ops, { expandedGapKeys: new Set(), keyPrefix: "k" })
    expect(blocks).toHaveLength(1)
    const split = buildDriveSplitDiffRows(ops)
    expect(split).toHaveLength(1)
    expect(split[0]?.left?.text).toBe("alpha beta gamma")
    expect(split[0]?.right?.text).toBe("alpha delta gamma")
  })

  it("attaches Markdown sectionHeading to hunks while ignoring headings inside fenced code blocks", () => {
    const oldDoc = [
      "# 文档标题",
      "引言",
      "## 权限模型",
      "```md",
      "# 代码块里的假标题",
      "```",
      "旧规则说明",
      "",
      "## 缓存策略",
      "旧缓存 1",
    ].join("\n")
    const newDoc = [
      "# 文档标题",
      "引言",
      "## 权限模型",
      "```md",
      "# 代码块里的假标题",
      "```",
      "新规则说明",
      "",
      "## 缓存策略",
      "新缓存 2",
    ].join("\n")
    const ops = computeDriveTextLineDiff(oldDoc, newDoc, { inline: false })
    const result = buildDriveUnifiedDiffHunks(ops, { contextLines: 0, includeMarkdownHeadings: true })
    expect(result.hunks).toHaveLength(2)
    expect(result.hunks[0]?.sectionHeading).toBe("## 权限模型")
    expect(result.hunks[0]?.header).toContain("## 权限模型")
    expect(result.hunks[1]?.sectionHeading).toBe("## 缓存策略")
    expect(result.hunks[1]?.header).toContain("## 缓存策略")
  })

  it("supports incremental top/bottom partial expansion of large collapsed gaps", () => {
    const base = Array.from({ length: 100 }, (_, i) => `line-${i + 1}`)
    const next = [...base]
    next[0] = "line-1-changed"
    next[99] = "line-100-changed"
    const ops = computeDriveTextLineDiff(base.join("\n"), next.join("\n"), { inline: false })

    const initial = buildDriveCollapsedDiffBlocks(ops, { contextLines: 2, keyPrefix: "p" })
    const initialGap = initial.find((b) => b.kind === "gap")
    expect(initialGap).toEqual({
      kind: "gap",
      key: "p:gap:0",
      count: 94,
      canExpandTop: true,
      canExpandBottom: true,
    })

    const partial = buildDriveCollapsedDiffBlocks(ops, {
      contextLines: 2,
      gapExpansions: new Map([["p:gap:0", { top: 20, bottom: 20 }]]),
      keyPrefix: "p",
    })
    const partialGap = partial.find((b) => b.kind === "gap")
    expect(partialGap).toMatchObject({ kind: "gap", key: "p:gap:0", count: 54 })
  })
})
