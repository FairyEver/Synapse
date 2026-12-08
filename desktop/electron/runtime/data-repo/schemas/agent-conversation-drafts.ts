import { DATA_REPO_ATOMIC_MAX_BYTES } from "../../../../config"
import type { NamespaceSchema } from "../types"

/**
 * 未发送的 Agent 会话草稿：按 (projectId, conversationId, sessionKey) 每个目标一行。
 * 只保存在本机，不进入配置备份，也不同步到其它设备。
 */
export interface AgentConversationDraftEntryV1 extends Record<string, unknown> {
  id: string
  schemaVersion: 1
  projectId: string
  conversationId: string
  sessionKey: string
  text: string
  draftScopeId: string
  attachmentIds: string[]
  /** 客户端写入时间；用于拒绝跨窗口的迟到保存。 */
  updatedAt: string
}

export const agentConversationDraftsSchema: NamespaceSchema<AgentConversationDraftEntryV1> = {
  name: "agent.conversation-drafts",
  backend: "sqlite",
  currentVersion: 1,
  migrations: [],
  encrypted: false,
  transferPolicy: "local-only",
  sqlite: {
    fields: [
      "id",
      "schemaVersion",
      "projectId",
      "conversationId",
      "sessionKey",
      "text",
      "draftScopeId",
      "attachmentIds",
      "updatedAt",
    ],
    maxRecordBytes: DATA_REPO_ATOMIC_MAX_BYTES,
    atomic: false,
    indexes: [
      { name: "target", fields: ["projectId", "conversationId", "sessionKey"] },
      { name: "conversation", fields: ["projectId", "conversationId"] },
    ],
  },
  validate(value): value is AgentConversationDraftEntryV1 {
    if (!value || typeof value !== "object") return false
    const row = value as AgentConversationDraftEntryV1
    return row.schemaVersion === 1
      && [row.id, row.projectId, row.conversationId, row.sessionKey].every((item) => typeof item === "string" && item.length > 0)
      && typeof row.text === "string"
      && typeof row.draftScopeId === "string"
      && Array.isArray(row.attachmentIds)
      && row.attachmentIds.every((item) => typeof item === "string" && item.length > 0)
      && new Set(row.attachmentIds).size === row.attachmentIds.length
      && typeof row.updatedAt === "string"
      && Number.isFinite(Date.parse(row.updatedAt))
      && Buffer.byteLength(JSON.stringify(value), "utf8") <= DATA_REPO_ATOMIC_MAX_BYTES
  },
}