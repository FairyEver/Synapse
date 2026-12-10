import { createHash } from "node:crypto"
import path from "node:path"
import {
  fileExists,
  readBinaryFile,
  writeBinaryFileAtomic,
} from "../../runtime/data-repo"
import {
  WORKFLOW_LEGACY_BASELINE_VERSION,
  WORKFLOW_SCHEMA_VERSION,
} from "./workflow-document-migration"

export class WorkflowMigrationStorage {
  private readonly backupPromises = new Map<string, Promise<void>>()

  constructor(
    private readonly currentStoreFilePath?: string,
    private readonly backupDirectoryPath?: string,
  ) {}

  async ensureCurrentStoreBackup(): Promise<Uint8Array | null | undefined> {
    if (!this.currentStoreFilePath || !this.backupDirectoryPath) return undefined
    const source = await readBinaryFile(this.currentStoreFilePath)
    if (source === null) return null
    const sourceDigest = digestBytes(source)
    let backup = this.backupPromises.get(sourceDigest)
    if (!backup) {
      backup = this.createAndVerifyBackup(source, sourceDigest)
      this.backupPromises.set(sourceDigest, backup)
    }
    try {
      await backup
    } catch (error) {
      if (this.backupPromises.get(sourceDigest) === backup) {
        this.backupPromises.delete(sourceDigest)
      }
      throw error
    }
    return source
  }

  private async createAndVerifyBackup(source: Uint8Array, sourceDigest: string): Promise<void> {
    const sourcePath = this.currentStoreFilePath!
    const backupName = [
      "workflows",
      WORKFLOW_LEGACY_BASELINE_VERSION,
      "to",
      WORKFLOW_SCHEMA_VERSION,
      sourceDigest,
      "json",
    ].join(".")
    const target = path.join(this.backupDirectoryPath!, backupName)
    if (!(await fileExists(target))) {
      await writeBinaryFileAtomic(target, source)
    }

    const backup = await readBinaryFile(target)
    if (backup === null || backup.byteLength !== source.byteLength || digestBytes(backup) !== sourceDigest) {
      throw new Error("Workflow migration backup verification failed.")
    }
    const current = await readBinaryFile(sourcePath)
    if (current === null || current.byteLength !== source.byteLength || digestBytes(current) !== sourceDigest) {
      throw new Error("Workflow store changed while preparing its migration backup.")
    }
  }
}

function digestBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}
