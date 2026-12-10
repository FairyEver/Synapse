import { describe, expect, it } from "vitest"
import { EXTENSION_POINT_IDS, registerCoreExtensions } from "../extensions"

describe("registerCoreExtensions (T6.10)", () => {
  it("registers the surviving editor install content types into 'content.types'", () => {
    const { registry, contentTypes } = registerCoreExtensions()
    expect(contentTypes.map((c) => c.id).sort()).toEqual(["rule", "skill"])
    const point = registry.point<{ id: string }>(EXTENSION_POINT_IDS.contentTypes)
    expect(point).not.toBeNull()
    expect(point!.list()).toHaveLength(2)
  })

  it("defines 'editors' and 'editor-scan.providers' points (empty lists for now)", () => {
    const { registry } = registerCoreExtensions()
    const editors = registry.point(EXTENSION_POINT_IDS.editors)
    const editorScan = registry.point(EXTENSION_POINT_IDS.editorScanProviders)
    expect(editors).not.toBeNull()
    expect(editorScan).not.toBeNull()
    expect(editors!.list()).toEqual([])
    expect(editorScan!.list()).toEqual([])
  })

  it("returns the same registry instance when called twice (idempotent definePoint)", () => {
    const { registry } = registerCoreExtensions()
    const result = registerCoreExtensions(registry)
    expect(result.registry).toBe(registry)
    const point = registry.point<{ id: string }>(EXTENSION_POINT_IDS.contentTypes)
    expect(point!.list().length).toBe(4)
  })
})
