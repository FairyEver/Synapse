import { describe, expect, it, vi } from "vitest"

import type { AgentAttachmentRef } from "../../../../src/types/agent-attachment"
import type { DataNamespace } from "../../../runtime/data-repo"
import type { AgentConversationDraftEntryV1 } from "../../../runtime/data-repo/schemas/agent-conversation-drafts"
import type { AttachmentStagingService } from "../attachment-staging-service"
import { AgentConversationDraftService } from "../agent-conversation-draft-service"

const target = {
  conversationId: "conversation-1",
  sessionKey: "local:renderer",
}

const attachment: AgentAttachmentRef = {
  version: 2,
  attachmentId: "attachment-1",
  kind: "image",
  name: "screen.png",
  byteSize: 3,
  mimeType: "image/png",
  previewUrl: "synapse-agent-artifact://local/preview.png",
  thumbnailUrl: "synapse-agent-artifact://local/thumbnail.png",
  sha256: "1".repeat(64),
}

function createHarness() {
  const drafts = new MemoryNamespace<AgentConversationDraftEntryV1>("agent.conversation-drafts")
  const attachments = {
    resolveDraftAttachments: vi.fn(async () => ({ refs: [attachment], droppedCount: 0 })),
    discardStaged: vi.fn(async () => undefined),
  } as unknown as AttachmentStagingService
  const service = new AgentConversationDraftService({
    projectId: "project-1",
    drafts,
    attachments,
  })
  return { drafts, attachments, service }
}

describe("AgentConversationDraftService", () => {
  it("round-trips text and staged attachments", async () => {
    const { drafts, service } = createHarness()
    const saved = await service.save({
      ...target,
      text: "未发送的内容",
      draftScopeId: "scope-1",
      attachmentIds: ["attachment-1"],
      clientUpdatedAt: "2026-12-08T00:00:00.000Z",
    })
    expect(saved).toEqual({ persisted: true })
    expect(await drafts.get(rowId(target.conversationId, target.sessionKey))).toMatchObject({
      text: "未发送的内容",
      draftScopeId: "scope-1",
      attachmentIds: ["attachment-1"],
    })

    const loaded = await service.load(target)
    expect(loaded.text).toBe("未发送的内容")
    expect(loaded.draftScopeId).toBe("scope-1")
    expect(loaded.attachments).toEqual([attachment])
  })

  it("removes the row without releasing attachments when text and attachments are empty", async () => {
    const { drafts, attachments, service } = createHarness()
    await service.save({
      ...target,
      text: "会被清空",
      draftScopeId: "scope-1",
      attachmentIds: ["attachment-1"],
      clientUpdatedAt: "2026-12-08T00:00:00.000Z",
    })

    const saved = await service.save({
      ...target,
      text: "",
      draftScopeId: "scope-1",
      attachmentIds: [],
      clientUpdatedAt: "2026-12-08T00:00:01.000Z",
    })
    expect(saved).toEqual({ persisted: true })
    expect(await drafts.list()).toEqual([])
    expect(attachments.discardStaged).not.toHaveBeenCalled()
  })

  it("rejects oversized drafts without writing", async () => {
    const { drafts, service } = createHarness()
    const saved = await service.save({
      ...target,
      text: "x".repeat(300 * 1024),
      draftScopeId: "scope-1",
      attachmentIds: [],
      clientUpdatedAt: "2026-12-08T00:00:00.000Z",
    })
    expect(saved).toEqual({ persisted: false, reason: "too-large" })
    expect(await drafts.list()).toEqual([])
  })

  it("rejects a save that is older than the stored row", async () => {
    const { service } = createHarness()
    await service.save({
      ...target,
      text: "新的内容",
      draftScopeId: "scope-1",
      attachmentIds: [],
      clientUpdatedAt: "2026-12-08T00:00:00.000Z",
    })
    const saved = await service.save({
      ...target,
      text: "迟到的内容",
      draftScopeId: "scope-1",
      attachmentIds: [],
      clientUpdatedAt: "2026-12-07T00:00:00.000Z",
    })
    expect(saved).toEqual({ persisted: false, reason: "stale" })
    expect((await service.load(target)).text).toBe("新的内容")
  })

  it("removes all drafts for a conversation and discards their attachments", async () => {
    const { drafts, attachments, service } = createHarness()
    await service.save({
      ...target,
      text: "内容",
      draftScopeId: "scope-1",
      attachmentIds: ["attachment-1"],
      clientUpdatedAt: "2026-12-08T00:00:00.000Z",
    })
    await service.removeConversation(target.conversationId)

    expect(await drafts.list()).toEqual([])
    expect(attachments.discardStaged).toHaveBeenCalledWith({
      projectId: "project-1",
      draftScopeId: "scope-1",
      attachmentIds: ["attachment-1"],
    })
  })

  it("returns an empty snapshot when the stored row is unreadable", async () => {
    const drafts = new MemoryNamespace<AgentConversationDraftEntryV1>("agent.conversation-drafts")
    drafts.get = async () => {
      throw new Error("corrupt")
    }
    const service = new AgentConversationDraftService({
      projectId: "project-1",
      drafts,
      attachments: {
        resolveDraftAttachments: vi.fn(async () => ({ refs: [], droppedCount: 0 })),
        discardStaged: vi.fn(async () => undefined),
      } as unknown as AttachmentStagingService,
    })
    expect(await service.load(target)).toEqual({
      text: "",
      draftScopeId: null,
      attachments: [],
      updatedAt: null,
    })
  })
})

function rowId(conversationId: string, sessionKey: string): string {
  return ["project-1", conversationId, sessionKey].map((part) => encodeURIComponent(part)).join("|")
}

class MemoryNamespace<T extends { readonly id: string }> implements DataNamespace<T> {
  readonly schemaVersion = 1
  readonly backend = "sqlite" as const
  private readonly rows = new Map<string, T>()

  constructor(readonly name: string) {}

  getSingleton(): Promise<T | null> {
    return Promise.resolve(null)
  }

  setSingleton(_value: T): Promise<void> {
    return Promise.resolve()
  }

  list(filter?: Partial<T>): Promise<T[]> {
    const values = Array.from(this.rows.values())
    if (!filter) return Promise.resolve(values)
    return Promise.resolve(values.filter((row) =>
      Object.entries(filter).every(([key, value]) => row[key as keyof T] === value)))
  }

  get(id: string): Promise<T | null> {
    return Promise.resolve(this.rows.get(id) ?? null)
  }

  upsert(item: T): Promise<void> {
    this.rows.set(item.id, item)
    return Promise.resolve()
  }

  remove(id: string): Promise<void> {
    this.rows.delete(id)
    return Promise.resolve()
  }

  onChange(): () => void {
    return () => {}
  }
}