import { describe, expect, it } from "vitest"

import { getProjectNameFromPath } from "../path-utils"

describe("getProjectNameFromPath", () => {
  it("reads the last segment from Windows paths", () => {
    expect(getProjectNameFromPath("C:\\Users\\Ada\\SynapseProject")).toBe("SynapseProject")
    expect(getProjectNameFromPath("C:\\Users\\Ada\\SynapseProject\\")).toBe("SynapseProject")
  })
})
