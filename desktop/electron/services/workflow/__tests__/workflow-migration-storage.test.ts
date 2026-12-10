import { createHash } from "node:crypto"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

const readFileMock = vi.hoisted(() => vi.fn())
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:fs/promises")>(),
  readFile: readFileMock,
}))

import { WorkflowMigrationStorage } from "../workflow-migration-storage"
import {
  WORKFLOW_LEGACY_BASELINE_VERSION,
  WORKFLOW_SCHEMA_VERSION,
} from "../workflow-document-migration"

const roots: string[] = []

afterEach(async () => {
  readFileMock.mockReset()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe("workflow migration storage", () => {
  it("retries backup verification after an earlier failure is repaired", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "workflow-migration-backup-retry-"))
    roots.push(root)
    const storePath = path.join(root, "workflows.json")
    const backupDirectoryPath = path.join(root, "backups")
    const source = Buffer.from('{"workflows":[]}\n')
    const sourceDigest = createHash("sha256").update(source).digest("hex")
    const backupPath = path.join(
      backupDirectoryPath,
      [
        "workflows",
        WORKFLOW_LEGACY_BASELINE_VERSION,
        "to",
        WORKFLOW_SCHEMA_VERSION,
        sourceDigest,
        "json",
      ].join("."),
    )
    await mkdir(backupDirectoryPath, { recursive: true })
    await writeFile(storePath, source)
    await writeFile(backupPath, "corrupt backup")
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")
    readFileMock.mockImplementation((...args: unknown[]) => (
      actual.readFile as unknown as (...readArgs: unknown[]) => Promise<Buffer>
    )(...args))

    const storage = new WorkflowMigrationStorage(storePath, backupDirectoryPath)
    await expect(storage.ensureCurrentStoreBackup())
      .rejects.toThrow("Workflow migration backup verification failed")

    await writeFile(backupPath, source)
    const retried = await storage.ensureCurrentStoreBackup()

    expect(Buffer.from(retried ?? [])).toEqual(source)
  })
})
