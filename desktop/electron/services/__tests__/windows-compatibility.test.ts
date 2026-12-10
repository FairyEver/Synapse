import { describe, expect, it } from "vitest"

import { inspectWindowsConfiguredPaths } from "../windows-compatibility"

describe("inspectWindowsConfiguredPaths", () => {
  it("accepts Windows extended-length drive and UNC prefixes", () => {
    const summary = inspectWindowsConfiguredPaths([
      {
        kind: "app",
        id: "app-1",
        name: "App",
        path: "\\\\?\\C:\\very\\long\\app",
      },
      {
        kind: "project",
        id: "project-1",
        name: "Project",
        path: "\\\\?\\UNC\\server\\share\\deep\\project",
      },
    ])

    expect(summary.unsafeEntryCount).toBe(0)
    expect(summary.nonAbsoluteEntryCount).toBe(0)
    expect(summary.nonFullyQualifiedEntryCount).toBe(0)
    expect(summary.entries.map((entry) => entry.unsafeSegments)).toEqual([[], []])
  })
})
