import { mkdir, mkdtemp, symlink, truncate, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"

import type { ActorIdentity, AuditSink, PermissionGuard } from "../../runtime/security"
import { CONTENT_SKILL_IDENTITY_MAX_BYTES } from "../../../config"
import {
  readContentSkillIdentityRaw,
} from "../content-skill-local-identity"

const actor: ActorIdentity = { kind: "user", id: "user-1" }

describe("content skill local identity", () => {
  it.skipIf(process.platform === "win32")("rejects a symlinked resource identity", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "synapse-content-skill-id-link-"))
    const outside = await mkdtemp(path.join(os.tmpdir(), "synapse-content-skill-id-outside-"))
    const externalIdentity = path.join(outside, "identity.json")
    await writeFile(externalIdentity, JSON.stringify({ id: "wrong-skill" }), "utf8")
    await symlink(externalIdentity, path.join(root, ".synapse.json"))

    await expect(readContentSkillIdentityRaw(root)).rejects.toThrow("本地 Skill 关联文件不能是符号链接。")
  })

  it("rejects a non-file resource identity", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "synapse-content-skill-id-directory-"))
    await mkdir(path.join(root, ".synapse.json"))

    await expect(readContentSkillIdentityRaw(root)).rejects.toThrow("本地 Skill 关联必须是普通文件。")
  })

  it("checks permission and audits a verified resource identity read", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "synapse-content-skill-id-read-"))
    const target = path.join(root, ".synapse.json")
    const auditSink = auditSinkStub()
    const permissionGuard = permissionGuardStub(true)
    await writeFile(target, JSON.stringify({ id: "skill-1" }), "utf8")

    await expect(readContentSkillIdentityRaw(root, { actor, auditSink, permissionGuard }))
      .resolves.toContain("skill-1")
    expect(permissionGuard.check).toHaveBeenCalledWith(expect.objectContaining({
      action: "fs.read.outside-userdata",
      resource: target,
    }))
    expect(auditSink.record).toHaveBeenCalledWith(expect.objectContaining({
      action: "fs.read.outside-userdata",
      outcome: "allowed",
      resource: target,
    }))
  })

  it("rejects oversized resource identities before permission or full-file reads", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "synapse-content-skill-id-large-"))
    const target = path.join(root, ".synapse.json")
    const auditSink = auditSinkStub()
    const permissionGuard = permissionGuardStub(true)
    await writeFile(target, "", "utf8")
    await truncate(target, CONTENT_SKILL_IDENTITY_MAX_BYTES + 1)

    await expect(readContentSkillIdentityRaw(root, { actor, auditSink, permissionGuard }))
      .rejects.toThrow("本地 Skill 关联文件不能超过 64 KiB。")
    expect(permissionGuard.check).not.toHaveBeenCalled()
    expect(auditSink.record).toHaveBeenCalledWith(expect.objectContaining({
      action: "fs.read.outside-userdata",
      metadata: expect.objectContaining({
        maxBytes: CONTENT_SKILL_IDENTITY_MAX_BYTES,
        reason: "identity-too-large",
      }),
      outcome: "failed",
      resource: target,
    }))
  })
})

function permissionGuardStub(allowed: boolean): PermissionGuard {
  return {
    check: vi.fn(async () => allowed
      ? { allowed: true as const }
      : { allowed: false as const, reason: "denied" }),
    registerPolicy: vi.fn(),
  }
}

function auditSinkStub(): AuditSink {
  return {
    clearForTests: vi.fn(),
    list: vi.fn(() => []),
    record: vi.fn(),
  }
}
