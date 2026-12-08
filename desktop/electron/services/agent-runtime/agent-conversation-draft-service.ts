import { DATA_REPO_ATOMIC_MAX_BYTES } from "../../../config"
import type { AgentAttachmentRef } from "../../../src/types/agent-attachment"
import type { DataNamespace } from "../../runtime/data-repo"
import type { AgentConversationDraftEntryV1 } from "../../runtime/data-repo/schemas/agent-conversation-drafts"
import type { StructuredLogger } from "../../runtime/service-registry"
import type { AttachmentStagingService } from "./attachment-staging-service"

const MAX_DRAFT_ATTACHMENT_IDS = 256

export interface AgentConversationDraftTarget {
  readonly projectId: string
  readonly conversationId: string
  readonly sessionKey: string
}

export interface AgentConversationDraftSnapshot {
  readonly text: string
  readonly draftScopeId: string | null
  readonly attachments: readonly AgentAttachmentRef[]
  readonly updatedAt: string | null
}

export interface AgentConversationDraftSaveInput {
  readonly conversationId: string
  readonly sessionKey: string
  readonly text: string
  readonly draftScopeId: string
  readonly attachmentIds: readonly string[]
  readonly clientUpdatedAt: string
}

export type AgentConversationDraftSaveResult =
  | { readonly persisted: true }
  | {
    readonly persisted: false
    readonly reason: "stale" | "too-large" | "conversation-missing" | "unavailable"
  }

const EMPTY_SNAPSHOT: AgentConversationDraftSnapshot = {
  text: "",
  draftScopeId: null,
  attachments: [],
  updatedAt: null,
}

export class AgentConversationDraftService {
  private mutationTail: Promise<unknown> = Promise.resolve()

  constructor(private readonly deps: {
    readonly projectId: string
    readonly drafts: DataNamespace<AgentConversationDraftEntryV1>
    readonly attachments: AttachmentStagingService
    readonly logger?: Pick<StructuredLogger, "warn">
  }) {}

  async load(input: { readonly conversationId: string; readonly sessionKey: string }): Promise<AgentConversationDraftSnapshot> {
    const id = this.draftId(input.conversationId, input.sessionKey)
    let row: AgentConversationDraftEntryV1 | null
    try {
      row = await this.deps.drafts.get(id)
    } catch (error) {
      this.deps.logger?.warn("Agent conversation draft read failed.", {
        boundary: "agent.draft.load",
        projectId: this.deps.projectId,
        errorName: error instanceof Error ? error.name : typeof error,
      })
      return EMPTY_SNAPSHOT
    }
    if (!row) return EMPTY_SNAPSHOT
    const resolved = await this.deps.attachments.resolveDraftAttachments({
      projectId: this.deps.projectId,
      draftScopeId: row.draftScopeId,
      attachmentIds: row.attachmentIds,
    })
    return {
      text: row.text,
      draftScopeId: row.draftScopeId,
      attachments: resolved.refs,
      updatedAt: row.updatedAt,
    }
  }

  async save(input: AgentConversationDraftSaveInput): Promise<AgentConversationDraftSaveResult> {
    const attachmentIds = dedupeAttachmentIds(input.attachmentIds)
    return this.enqueue(async () => {
      const id = this.draftId(input.conversationId, input.sessionKey)
      let existing: AgentConversationDraftEntryV1 | null
      try {
        existing = await this.deps.drafts.get(id)
      } catch {
        existing = null
      }
      const clientTime = Date.parse(input.clientUpdatedAt)
      if (!Number.isFinite(clientTime)) {
        return { persisted: false, reason: "stale" as const }
      }
      if (existing && Date.parse(existing.updatedAt) > clientTime) {
        return { persisted: false, reason: "stale" as const }
      }
      if (input.text.length === 0 && attachmentIds.length === 0) {
        // 发送流程会 commit 附件；这里只删除草稿行，绝不释放文件。
        if (existing) await this.deps.drafts.remove(id)
        return { persisted: true as const }
      }
      const row: AgentConversationDraftEntryV1 = {
        id,
        schemaVersion: 1,
        projectId: this.deps.projectId,
        conversationId: input.conversationId,
        sessionKey: input.sessionKey,
        text: input.text,
        draftScopeId: input.draftScopeId,
        attachmentIds,
        updatedAt: input.clientUpdatedAt,
      }
      if (Buffer.byteLength(JSON.stringify(row), "utf8") > DATA_REPO_ATOMIC_MAX_BYTES) {
        this.deps.logger?.warn("Agent conversation draft skipped: too large.", {
          boundary: "agent.draft.save",
          projectId: this.deps.projectId,
          textLength: input.text.length,
          attachmentCount: attachmentIds.length,
        })
        return { persisted: false, reason: "too-large" as const }
      }
      await this.deps.drafts.upsert(row)
      return { persisted: true as const }
    })
  }

  async removeConversation(conversationId: string): Promise<void> {
    await this.enqueue(async () => {
      let rows: AgentConversationDraftEntryV1[]
      try {
        rows = await this.deps.drafts.list({ projectId: this.deps.projectId, conversationId })
      } catch (error) {
        this.deps.logger?.warn("Agent conversation draft cleanup listing failed.", {
          boundary: "agent.draft.remove-conversation",
          projectId: this.deps.projectId,
          errorName: error instanceof Error ? error.name : typeof error,
        })
        return
      }
      for (const row of rows) {
        await this.deps.attachments.discardStaged({
          projectId: this.deps.projectId,
          draftScopeId: row.draftScopeId,
          attachmentIds: row.attachmentIds,
        }).catch((error: unknown) => {
          this.deps.logger?.warn("Agent conversation draft attachment cleanup failed.", {
            boundary: "agent.draft.remove-conversation.attachments",
            projectId: this.deps.projectId,
            conversationId,
            errorName: error instanceof Error ? error.name : typeof error,
          })
        })
        await this.deps.drafts.remove(row.id).catch((error: unknown) => {
          this.deps.logger?.warn("Agent conversation draft row cleanup failed.", {
            boundary: "agent.draft.remove-conversation.row",
            projectId: this.deps.projectId,
            conversationId,
            errorName: error instanceof Error ? error.name : typeof error,
          })
        })
      }
    })
  }

  private draftId(conversationId: string, sessionKey: string): string {
    return [this.deps.projectId, conversationId, sessionKey].map((part) => encodeURIComponent(part)).join("|")
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.mutationTail.then(task, task)
    this.mutationTail = run.catch(() => undefined)
    return run
  }
}

function dedupeAttachmentIds(attachmentIds: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const id of attachmentIds) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
    if (result.length >= MAX_DRAFT_ATTACHMENT_IDS) break
  }
  return result
}