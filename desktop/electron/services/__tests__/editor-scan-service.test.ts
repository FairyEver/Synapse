import { chmod, mkdtemp, readFile, rm, writeFile, mkdir, symlink } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AuditSink, PermissionGuard } from "../../runtime/security"
import { applyRuleSection } from "../../../src/definitions/editor/shared-rule-section"

const trashItem = vi.hoisted(() => vi.fn())
const fsMocks = vi.hoisted(() => ({ open: vi.fn() }))
const serviceLogger = vi.hoisted(() => ({
  debug: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  info: vi.fn(),
  trace: vi.fn(),
  warn: vi.fn(),
  child: vi.fn(),
}))
serviceLogger.child.mockReturnValue(serviceLogger)

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return {
    ...actual,
    open: (...args: unknown[]) => fsMocks.open(...args),
  }
})

vi.mock("electron", () => ({
  app: {
    getAppPath: () => "/tmp/synapse-editor-scan-test-app",
    getPath: (which: string) => `/tmp/synapse-editor-scan-test-${which}`,
    getName: () => "synapse-test",
    getVersion: () => "0.0.0-test",
    isPackaged: false,
  },
  shell: {
    trashItem,
  },
}))

vi.mock("../log-store", () => ({
  createMainLogger: () => serviceLogger,
}))

import { scanCodexRules, scanCursorRules } from "../../../src/definitions/editor/shared-rule-scanners"
import { createDefaultConfig } from "../../../src/lib/config"
import { configStore } from "../config-store"
import * as editorScanRoots from "../editor-scan-roots"
import {
  EditorScanCancelledError,
  EDITOR_SCAN_SKILL_FILE_LIST_LIMITS,
  EDITOR_SCAN_SKILL_PREVIEW_LIMITS,
  listSkillFiles,
  readItemContent,
  scanAll,
  scanGlobalEditorById,
  scanSkillDirectories,
  trashScanItem,
} from "../editor-scan-service"

const tempDirs: string[] = []

beforeEach(async () => {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")
  fsMocks.open.mockImplementation((...args: unknown[]) => (
    actual.open as unknown as (...openArgs: unknown[]) => unknown
  )(...args))
  serviceLogger.debug.mockClear()
  serviceLogger.error.mockClear()
  serviceLogger.fatal.mockClear()
  serviceLogger.info.mockClear()
  serviceLogger.trace.mockClear()
  serviceLogger.warn.mockClear()
})

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-editor-scan-"))
  tempDirs.push(dir)
  return dir
}

function createAllowingSecurity() {
  const auditEvents: Array<{
    action: string
    outcome: string
    resource: string
    metadata?: Record<string, unknown>
  }> = []
  const auditSink: AuditSink = {
    record: vi.fn((event) => { auditEvents.push(event) }),
    list: vi.fn(() => []),
    clearForTests: vi.fn(),
  }
  const permissionGuard: PermissionGuard = {
    registerPolicy: vi.fn(() => () => {}),
    check: vi.fn(async () => ({ allowed: true as const })),
  }

  return {
    auditEvents,
    security: {
      actor: { kind: "user" as const },
      auditSink,
      permissionGuard,
    },
  }
}

function createDenyingReadSecurity() {
  const auditEvents: Array<{
    action: string
    outcome: string
    resource: string
    metadata?: Record<string, unknown>
  }> = []
  const auditSink: AuditSink = {
    record: vi.fn((event) => { auditEvents.push(event) }),
    list: vi.fn(() => []),
    clearForTests: vi.fn(),
  }
  const permissionGuard: PermissionGuard = {
    registerPolicy: vi.fn(() => () => {}),
    check: vi.fn(async () => ({
      allowed: false as const,
      policyId: "deny-read",
      reason: "denied by deny-read",
    })),
  }

  return {
    auditEvents,
    security: {
      actor: { kind: "user" as const },
      auditSink,
      permissionGuard,
    },
  }
}

function mockEditorScanProject(projectPath: string) {
  const config = createDefaultConfig()
  config.global.projects = [{
    id: "project-1",
    name: "Project",
    path: projectPath,
  }]
  vi.spyOn(configStore, "load").mockResolvedValue(config)
}

afterEach(async () => {
  vi.restoreAllMocks()
  trashItem.mockReset()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe("editor scan service", () => {
  it("checks read permission before returning scanned item content and attachments", async () => {
    const root = await createTempDir()
    const rulePath = path.join(root, "AGENTS.md")
    const skillDir = path.join(root, "release-helper")
    await writeFile(rulePath, "# Rule\n")
    await mkdir(skillDir, { recursive: true })
    await writeFile(path.join(skillDir, "SKILL.md"), "# Release Helper\n")
    const { auditEvents, security } = createDenyingReadSecurity()

    await expect(readItemContent(rulePath, security)).rejects.toThrow("denied by deny-read")
    await expect(listSkillFiles(skillDir, security)).rejects.toThrow("denied by deny-read")

    expect(security.permissionGuard.check).toHaveBeenCalledTimes(2)
    expect(auditEvents).toEqual([
      expect.objectContaining({ action: "fs.read.outside-userdata", outcome: "denied", resource: rulePath }),
      expect.objectContaining({ action: "fs.read.outside-userdata", outcome: "denied", resource: skillDir }),
    ])
  })

  it("rejects read APIs outside configured editor scan roots", async () => {
    const projectRoot = await createTempDir()
    const rogueRoot = await createTempDir()
    const rogueRulePath = path.join(rogueRoot, "AGENTS.md")
    const rogueSkillDir = path.join(rogueRoot, "release-helper")
    await mkdir(rogueSkillDir, { recursive: true })
    await writeFile(rogueRulePath, "# Rogue Rule\n")
    await writeFile(path.join(rogueSkillDir, "SKILL.md"), "# Rogue Skill\n")
    const { auditEvents, security } = createAllowingSecurity()
    mockEditorScanProject(projectRoot)

    await expect(readItemContent(rogueRulePath, security)).rejects.toThrow("目标不在当前编辑器扫描范围内。")
    await expect(listSkillFiles(rogueSkillDir, security)).rejects.toThrow("目标不在当前编辑器扫描范围内。")

    expect(auditEvents).toEqual([
      expect.objectContaining({ action: "fs.read.outside-userdata", outcome: "failed", resource: rogueRulePath }),
      expect.objectContaining({ action: "fs.read.outside-userdata", outcome: "failed", resource: rogueSkillDir }),
    ])
  })

  it("merges Codex global skill directories and keeps the primary copy for duplicate names", async () => {
    const root = await createTempDir()
    const primaryDir = path.join(root, ".agents", "skills")
    const compatDir = path.join(root, ".codex", "skills")
    await mkdir(path.join(primaryDir, "reviewer"), { recursive: true })
    await mkdir(path.join(compatDir, "reviewer"), { recursive: true })
    await mkdir(path.join(compatDir, "legacy"), { recursive: true })
    await writeFile(path.join(primaryDir, "reviewer", "SKILL.md"), "# Primary Reviewer\n")
    await writeFile(path.join(compatDir, "reviewer", "SKILL.md"), "# Legacy Reviewer\n")
    await writeFile(path.join(compatDir, "legacy", "SKILL.md"), "# Legacy\n")

    const result = await scanSkillDirectories([primaryDir, compatDir])

    expect(result.skills.map((skill) => skill.name)).toEqual(["reviewer", "legacy"])
    expect(result.skills.find((skill) => skill.name === "reviewer")?.path).toBe(path.join(primaryDir, "reviewer"))
    expect(result.skills.find((skill) => skill.name === "reviewer")?.trash).toEqual({
      mode: "path",
    })
    expect(result.duplicateSkillNames).toEqual(["reviewer"])
  })

  it("can preserve duplicate Skill candidates for installation status checks", async () => {
    const root = await createTempDir()
    const primaryDir = path.join(root, ".agents", "skills")
    const compatDir = path.join(root, ".codex", "skills")
    await mkdir(path.join(primaryDir, "reviewer"), { recursive: true })
    await mkdir(path.join(compatDir, "reviewer"), { recursive: true })
    await writeFile(path.join(primaryDir, "reviewer", "SKILL.md"), "# Primary Reviewer\n")
    await writeFile(path.join(compatDir, "reviewer", "SKILL.md"), "# Compat Reviewer\n")

    const result = await scanSkillDirectories(
      [primaryDir, compatDir],
      undefined,
      { preserveDuplicateNames: true },
    )

    expect(result.skills.map((skill) => skill.path)).toEqual([
      path.join(primaryDir, "reviewer"),
      path.join(compatDir, "reviewer"),
    ])
    expect(result.duplicateSkillNames).toEqual(["reviewer"])
  })

  it("excludes retained install directories from Skill status scans", async () => {
    const root = await createTempDir()
    for (const name of [".synapse-install-dir-abcd", ".synapse-install-backup-synapse-skill-1", "synapse-skill"]) {
      const skillDir = path.join(root, name)
      await mkdir(skillDir, { recursive: true })
      await writeFile(path.join(skillDir, "SKILL.md"), "# Synapse Skill\n")
      await writeFile(path.join(skillDir, ".synapse.json"), JSON.stringify({ id: "synapse-skill" }))
    }

    const result = await scanSkillDirectories([root], undefined, { preserveDuplicateNames: true })

    expect(result.skills.map((skill) => skill.name)).toEqual(["synapse-skill"])
  })

  it("keeps global scans non-fatal when an editor detection directory is inaccessible", async () => {
    const root = await createTempDir()
    const blockedHome = path.join(root, "blocked-home")
    await mkdir(blockedHome, { recursive: true })
    await chmod(blockedHome, 0o000)
    vi.spyOn(os, "homedir").mockReturnValue(blockedHome)
    mockEditorScanProject(path.join(root, "missing-project"))

    try {
      await expect(scanAll()).resolves.toMatchObject({
        global: expect.arrayContaining([
          expect.objectContaining({
            status: "not-detected",
          }),
        ]),
      })
    } finally {
      await chmod(blockedHome, 0o700)
    }
  })

  it("scans only the requested global editor", async () => {
    const root = await createTempDir()
    vi.spyOn(os, "homedir").mockReturnValue(root)
    await mkdir(path.join(root, ".agents", "skills", "reviewer"), { recursive: true })
    await writeFile(path.join(root, ".agents", "skills", "reviewer", "SKILL.md"), "# Reviewer\n")

    const result = await scanGlobalEditorById("codex")

    expect(result).toMatchObject({
      editorId: "codex",
      skills: [expect.objectContaining({ name: "reviewer" })],
    })
    await expect(scanGlobalEditorById("missing-editor")).resolves.toBeNull()
  })

  it("stops before scanning when the request is already cancelled", async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(scanAll(controller.signal)).rejects.toBeInstanceOf(EditorScanCancelledError)
  })

  it("stops an in-progress Skill directory scan after cancellation", async () => {
    const root = await createTempDir()
    await mkdir(path.join(root, "reviewer"), { recursive: true })
    await writeFile(path.join(root, "reviewer", "SKILL.md"), "# Reviewer\n")
    const controller = new AbortController()

    const result = scanSkillDirectories([root], controller.signal)
    controller.abort()

    await expect(result).rejects.toBeInstanceOf(EditorScanCancelledError)
  })

  it("reads installed skill repository version from .synapse.json", async () => {
    const root = await createTempDir()
    const skillDir = path.join(root, "reviewer")
    await mkdir(skillDir, { recursive: true })
    await writeFile(path.join(skillDir, "SKILL.md"), "# Reviewer\n")
    await writeFile(path.join(skillDir, ".synapse.json"), JSON.stringify({
      id: "skill-1",
      repositoryVersion: "20260521010101",
    }))

    const result = await scanSkillDirectories([root])

    expect(result.skills).toContainEqual(expect.objectContaining({
      name: "reviewer",
      synapseContentId: "skill-1",
      repositoryVersion: "20260521010101",
    }))
  })

  it("reads installed skill source fingerprint from .synapse.json", async () => {
    const root = await createTempDir()
    const skillDir = path.join(root, "reviewer")
    await mkdir(skillDir, { recursive: true })
    await writeFile(path.join(skillDir, "SKILL.md"), "# Reviewer\n")
    await writeFile(path.join(skillDir, ".synapse.json"), JSON.stringify({
      id: "skill-1",
      sourceFingerprint: "sha256:current",
    }))

    const result = await scanSkillDirectories([root])

    expect(result.skills).toContainEqual(expect.objectContaining({
      name: "reviewer",
      synapseContentId: "skill-1",
      sourceFingerprint: "sha256:current",
    }))
  })

  it.skipIf(process.platform === "win32")("does not trust a symlinked resource identity during Skill scan", async () => {
    const root = await createTempDir()
    const outside = await createTempDir()
    const skillDir = path.join(root, "reviewer")
    const externalIdentity = path.join(outside, "identity.json")
    await mkdir(skillDir, { recursive: true })
    await writeFile(path.join(skillDir, "SKILL.md"), "# Reviewer\n")
    await writeFile(externalIdentity, JSON.stringify({ id: "wrong-skill" }))
    await symlink(externalIdentity, path.join(skillDir, ".synapse.json"))

    const result = await scanSkillDirectories([root])

    expect(result.skills).toContainEqual(expect.objectContaining({
      name: "reviewer",
      source: "external",
      synapseContentId: null,
    }))
  })

  it("bounds skill attachment listing by file count and depth", async () => {
    const root = await createTempDir()
    const skillDir = path.join(root, "large-skill")
    await mkdir(skillDir, { recursive: true })
    await writeFile(path.join(skillDir, "SKILL.md"), "# Large Skill\n")

    await Promise.all(Array.from({ length: EDITOR_SCAN_SKILL_FILE_LIST_LIMITS.maxFiles + 10 }, async (_, index) => {
      await writeFile(path.join(skillDir, `attachment-${String(index).padStart(3, "0")}.txt`), "data")
    }))

    let deepDir = skillDir
    for (let depth = 0; depth <= EDITOR_SCAN_SKILL_FILE_LIST_LIMITS.maxDepth + 1; depth++) {
      deepDir = path.join(deepDir, `nested-${depth}`)
      await mkdir(deepDir)
    }
    await writeFile(path.join(deepDir, "too-deep.txt"), "data")

    const files = await listSkillFiles(skillDir)

    expect(files).toHaveLength(EDITOR_SCAN_SKILL_FILE_LIST_LIMITS.maxFiles)
    expect(files.some((file) => file.name.includes("too-deep.txt"))).toBe(false)
  })

  it.skipIf(process.platform === "win32")("reports unreadable skill roots instead of returning an empty scan", async () => {
    const root = await createTempDir()
    const skillsPath = path.join(root, "skills")
    await mkdir(skillsPath, { recursive: true })
    await chmod(skillsPath, 0o000)

    try {
      const result = await scanSkillDirectories([skillsPath])

      expect(result.skills).toEqual([])
      expect(result.skillScanError).toBe("Skill 目录读取失败")
    } finally {
      await chmod(skillsPath, 0o700)
    }
  })

  it("uses skill frontmatter description as the list preview", async () => {
    const root = await createTempDir()
    const skillDir = path.join(root, "pagespy-log-reader")
    const description = "Read, decode, and summarize PageSpy/o-spy frontend log JSON exports. Use this skill whenever the user mentions PageSpy, o-spy, pagespy.huolala.cn, page-spy-web, rrweb-event, frontend log JSON, web session replay logs, or asks AI to understand a PageSpy exported .json file. This skill helps decode zlib-compressed entries, separate console/network/storage/system/meta/rrweb events, identify user actions, API failures, sensitive tokens, and produce a concise debugging summary."
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      path.join(skillDir, "SKILL.md"),
      [
        "---",
        "name: pagespy-log-reader",
        `description: ${description}`,
        "---",
        "",
        "# PageSpy Log Reader",
        "",
        "## Purpose",
      ].join("\n"),
    )

    const result = await scanSkillDirectories([root])

    expect(result.skills[0]?.preview).toBe(description)
  })

  it("bounds Skill preview reads to a fixed file prefix", async () => {
    const root = await createTempDir()
    const skillDir = path.join(root, "large-preview")
    await mkdir(skillDir, { recursive: true })
    await writeFile(path.join(skillDir, "SKILL.md"), [
      "---",
      "name: large-preview",
      `padding: ${"x".repeat(EDITOR_SCAN_SKILL_PREVIEW_LIMITS.maxPreviewBytes)}`,
      "description: This description is beyond the preview limit.",
      "---",
      "# Large Preview",
    ].join("\n"))

    const result = await scanSkillDirectories([root])

    expect(result.skills[0]?.preview).not.toContain("beyond the preview limit")
    expect((result.skills[0]?.preview ?? "").length)
      .toBeLessThanOrEqual(EDITOR_SCAN_SKILL_PREVIEW_LIMITS.maxPreviewChars)
  })

  it("reports a preview handle close failure without dropping the scanned Skill", async () => {
    const root = await createTempDir()
    const skillDirectory = path.join(root, "reviewer")
    await mkdir(skillDirectory, { recursive: true })
    await writeFile(path.join(skillDirectory, "SKILL.md"), "# Reviewer\n")
    const preview = Buffer.from("# Reviewer\n")
    fsMocks.open.mockResolvedValueOnce({
      close: vi.fn().mockRejectedValue(new Error("close failed with local detail")),
      read: vi.fn(async (buffer: Buffer) => {
        preview.copy(buffer)
        return { buffer, bytesRead: preview.byteLength }
      }),
    })

    await expect(scanSkillDirectories([root])).resolves.toMatchObject({
      skills: [expect.objectContaining({ name: "reviewer", preview: "# Reviewer" })],
    })
    expect(serviceLogger.warn).toHaveBeenCalledWith("Failed to close Skill preview file handle.", {
      errorName: "Error",
      fileName: "SKILL.md",
    })
    expect(JSON.stringify(serviceLogger.warn.mock.calls)).not.toContain("local detail")
  })

  it("caps the number of Skill directories scanned per root", async () => {
    const root = await createTempDir()
    await Promise.all(Array.from(
      { length: EDITOR_SCAN_SKILL_PREVIEW_LIMITS.maxSkillsPerRoot + 1 },
      async (_, index) => {
        const skillDir = path.join(root, `skill-${String(index).padStart(3, "0")}`)
        await mkdir(skillDir, { recursive: true })
        await writeFile(path.join(skillDir, "SKILL.md"), `# Skill ${index}\n`)
      },
    ))

    const result = await scanSkillDirectories([root])

    expect(result.skills).toHaveLength(EDITOR_SCAN_SKILL_PREVIEW_LIMITS.maxSkillsPerRoot)
    expect(result.skillScanError).toContain("Skill 数量超过扫描上限")
  })

  it("keeps the exact content for each Codex rule segment", async () => {
    const root = await createTempDir()
    const filePath = path.join(root, "AGENTS.md")
    await writeFile(
      filePath,
      [
        "<!-- synapse-rule:first:begin -->",
        "# First",
        "",
        "Only first.",
        "<!-- synapse-rule:first:end -->",
        "<!-- synapse-rule:second:begin -->",
        "# Second",
        "",
        "Only second.",
        "<!-- synapse-rule:second:end -->",
      ].join("\n"),
    )

    const items = await scanCodexRules(filePath)

    expect(items.find((item) => item.name === "first")?.content).toBe("# First\n\nOnly first.")
    expect(items.find((item) => item.name === "second")?.content).toBe("# Second\n\nOnly second.")
    expect(items.find((item) => item.name === "first")?.trash).toEqual({
      mode: "rule-section",
      ruleId: "first",
    })
    expect(items.find((item) => item.name === "second")?.trash).toEqual({
      mode: "rule-section",
      ruleId: "second",
    })
  })

  it("marks shared-file handwritten Codex rules as unsupported for trash", async () => {
    const root = await createTempDir()
    const filePath = path.join(root, "AGENTS.md")
    await writeFile(
      filePath,
      [
        "# Handwritten Rule",
        "",
        "Keep this section because it has no Synapse marker boundary.",
      ].join("\n"),
    )

    const items = await scanCodexRules(filePath)

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      name: "Handwritten Rule",
      trash: {
        mode: "unsupported",
        disabledReason: "当前 Rule 没有明确边界，请在 Finder 中处理。",
      },
    })
  })

  it("scans Codex rule segments for builtin rules with file-name-safe IDs", async () => {
    const root = await createTempDir()
    const filePath = path.join(root, "AGENTS.md")
    await writeFile(
      filePath,
      [
        "<!-- synapse-rule:builtin__rule__database-shortcut:begin -->",
        "Use sss.",
        "<!-- synapse-rule:builtin__rule__database-shortcut:end -->",
      ].join("\n"),
    )

    const items = await scanCodexRules(filePath)

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      name: "builtin__rule__database-shortcut",
      source: "synapse",
      synapseContentId: "builtin__rule__database-shortcut",
      content: "Use sss.",
    })
  })

  it("rejects when Codex rule content cannot be read", async () => {
    const root = await createTempDir()
    const filePath = path.join(root, "AGENTS.md")
    await mkdir(filePath)

    await expect(scanCodexRules(filePath)).rejects.toThrow()
  })

  it("recognizes Cursor rules installed from Synapse by file name", async () => {
    const root = await createTempDir()
    const contentId = "abc123"
    await writeFile(
      path.join(root, `synapse_${contentId}.mdc`),
      "---\ndescription: Project rule\n---\n# Rule\n",
    )

    const items = await scanCursorRules(root)

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      source: "synapse",
      synapseContentId: contentId,
    })
  })

  it("uses rule frontmatter description as the list preview", async () => {
    const root = await createTempDir()
    await writeFile(
      path.join(root, "project.mdc"),
      "---\ndescription: Project rule summary\n---\n# Rule\n\nKeep this in the detail body.",
    )

    const items = await scanCursorRules(root)

    expect(items[0]?.preview).toBe("Project rule summary")
  })

  it("marks standalone Cursor rule files as path-trashable", async () => {
    const root = await createTempDir()
    const rulePath = path.join(root, "project.mdc")
    await writeFile(rulePath, "---\ndescription: Project rule\n---\n# Rule\n")

    const items = await scanCursorRules(root)

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      path: rulePath,
      trash: { mode: "path" },
    })
  })

  it.skipIf(process.platform === "win32")("omits Cursor rule files that cannot be read", async () => {
    const root = await createTempDir()
    const rulePath = path.join(root, "project.mdc")
    await writeFile(rulePath, "# Rule\n")
    await chmod(rulePath, 0o000)

    await expect(scanCursorRules(root)).resolves.toEqual([])
  })
})

describe("editor scan trash", () => {
  it("moves a standalone rule file to the system trash", async () => {
    const projectRoot = await createTempDir()
    const rulePath = path.join(projectRoot, ".cursor", "rules", "project.mdc")
    await mkdir(path.dirname(rulePath), { recursive: true })
    await writeFile(rulePath, "# Rule\n")
    trashItem.mockResolvedValue(undefined)
    const { security } = createAllowingSecurity()
    mockEditorScanProject(projectRoot)

    await expect(trashScanItem({
      itemType: "rule",
      itemName: "project.mdc",
      itemPath: rulePath,
      editorId: "cursor",
      scope: "project",
      source: "external",
      trash: { mode: "path" },
      synapseContentId: null,
    }, security)).resolves.toMatchObject({
      trashed: true,
      mode: "path",
      path: rulePath,
    })

    expect(trashItem).toHaveBeenCalledWith(rulePath)
  })

  it("removes only the target Synapse rule section from a shared file", async () => {
    const projectRoot = await createTempDir()
    const filePath = path.join(projectRoot, "AGENTS.md")
    await writeFile(
      filePath,
      [
        "# Handwritten",
        "",
        "Keep this.",
        "",
        "<!-- synapse-rule:first:begin -->",
        "# First",
        "<!-- synapse-rule:first:end -->",
        "",
        "<!-- synapse-rule:second:begin -->",
        "# Second",
        "<!-- synapse-rule:second:end -->",
      ].join("\n"),
    )
    const { security } = createAllowingSecurity()
    mockEditorScanProject(projectRoot)

    await trashScanItem({
      itemType: "rule",
      itemName: "first",
      itemPath: filePath,
      editorId: "codex",
      scope: "project",
      source: "synapse",
      trash: { mode: "rule-section", ruleId: "first" },
      synapseContentId: "first",
    }, security)

    const nextContent = await readFile(filePath, "utf8")
    expect(nextContent).not.toContain("synapse-rule:first")
    expect(nextContent).toContain("# Handwritten")
    expect(nextContent).toContain("synapse-rule:second:begin")
    expect(trashItem).not.toHaveBeenCalled()
  })

  it("keeps a pre-existing empty shared Rule file after uninstalling its only section", async () => {
    const projectRoot = await createTempDir()
    const filePath = path.join(projectRoot, "AGENTS.md")
    await writeFile(filePath, "")
    const installedContent = applyRuleSection(await readFile(filePath, "utf8"), "first", "# First")
    await writeFile(filePath, installedContent)
    const { security } = createAllowingSecurity()
    mockEditorScanProject(projectRoot)
    await trashScanItem({
      itemType: "rule",
      itemName: "first",
      itemPath: filePath,
      editorId: "codex",
      scope: "project",
      source: "synapse",
      trash: { mode: "rule-section", ruleId: "first" },
      synapseContentId: "first",
    }, security)

    expect((await readFile(filePath, "utf8")).trim()).toBe("")
    expect(trashItem).not.toHaveBeenCalled()
  })

  it("rejects unsupported shared-file handwritten rules", async () => {
    const projectRoot = await createTempDir()
    const filePath = path.join(projectRoot, "AGENTS.md")
    await writeFile(filePath, "# Handwritten\n")
    const { security } = createAllowingSecurity()
    mockEditorScanProject(projectRoot)

    await expect(trashScanItem({
      itemType: "rule",
      itemName: "Handwritten",
      itemPath: filePath,
      editorId: "codex",
      scope: "project",
      source: "external",
      trash: {
        mode: "unsupported",
        disabledReason: "当前 Rule 没有明确边界，请在 Finder 中处理。",
      },
      synapseContentId: null,
    }, security)).rejects.toThrow("当前 Rule 没有明确边界，请在 Finder 中处理。")

    expect(trashItem).not.toHaveBeenCalled()
  })

  it("rejects path trash outside configured editor scan roots", async () => {
    const projectRoot = await createTempDir()
    const rogueRoot = await createTempDir()
    const rulePath = path.join(rogueRoot, "project.mdc")
    await writeFile(rulePath, "# Rule\n")
    trashItem.mockResolvedValue(undefined)
    const { security } = createAllowingSecurity()
    mockEditorScanProject(projectRoot)

    await expect(trashScanItem({
      itemType: "rule",
      itemName: "project.mdc",
      itemPath: rulePath,
      editorId: "cursor",
      scope: "project",
      source: "external",
      trash: { mode: "path" },
      synapseContentId: null,
    }, security)).rejects.toThrow("目标不在当前编辑器扫描范围内。")

    expect(trashItem).not.toHaveBeenCalled()
  })

  it("rejects rule-section trash outside configured editor scan roots", async () => {
    const projectRoot = await createTempDir()
    const rogueRoot = await createTempDir()
    const filePath = path.join(rogueRoot, "AGENTS.md")
    const originalContent = [
      "# Handwritten",
      "",
      "<!-- synapse-rule:first:begin -->",
      "# First",
      "<!-- synapse-rule:first:end -->",
    ].join("\n")
    await writeFile(filePath, originalContent)
    const { security } = createAllowingSecurity()
    mockEditorScanProject(projectRoot)

    await expect(trashScanItem({
      itemType: "rule",
      itemName: "first",
      itemPath: filePath,
      editorId: "codex",
      scope: "project",
      source: "synapse",
      trash: { mode: "rule-section", ruleId: "first" },
      synapseContentId: "first",
    }, security)).rejects.toThrow("目标不在当前编辑器扫描范围内。")

    expect(await readFile(filePath, "utf8")).toBe(originalContent)
    expect(trashItem).not.toHaveBeenCalled()
  })

  it("does not trash when permission is denied", async () => {
    const root = await createTempDir()
    const rulePath = path.join(root, "project.md")
    await writeFile(rulePath, "# Rule\n")
    const auditEvents: Array<{ outcome: string; resource: string }> = []
    const auditSink: AuditSink = {
      record: vi.fn((event) => { auditEvents.push(event) }),
      list: vi.fn(() => []),
      clearForTests: vi.fn(),
    }
    const permissionGuard: PermissionGuard = {
      registerPolicy: vi.fn(() => () => {}),
      check: vi.fn(async () => ({ allowed: false as const, reason: "denied" })),
    }
    const security = {
      actor: { kind: "user" as const },
      auditSink,
      permissionGuard,
    }

    await expect(trashScanItem({
      itemType: "rule",
      itemName: "project.md",
      itemPath: rulePath,
      editorId: "claude-code",
      scope: "project",
      source: "external",
      trash: { mode: "path" },
      synapseContentId: null,
    }, security)).rejects.toThrow("没有写入该位置的权限。")

    expect(trashItem).not.toHaveBeenCalled()
    expect(auditEvents.at(-1)).toMatchObject({
      outcome: "denied",
      resource: rulePath,
    })
  })
})
