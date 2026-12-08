import { z } from "zod"

import type { IpcMethodDescriptor } from "../../runtime/ipc/types"
import { attachmentRefSchema } from "./ipc-messages"
import { resolveProjectAgent } from "./ipc-shared"

const conversationDraftTargetSchema = z.object({
  projectId: z.string().min(1),
  conversationId: z.string().min(1),
  sessionKey: z.string().min(1),
})

const conversationDraftSnapshotSchema = z.object({
  text: z.string(),
  draftScopeId: z.string().min(1).nullable(),
  attachments: z.array(attachmentRefSchema).max(256),
  updatedAt: z.string().nullable(),
})

const saveConversationDraftRequestSchema = conversationDraftTargetSchema.extend({
  text: z.string().max(262_144),
  draftScopeId: z.string().min(1).max(200),
  attachmentIds: z.array(z.string().min(1).max(200)).max(256),
  clientUpdatedAt: z.string().refine((value) => Number.isFinite(Date.parse(value)), "invalid timestamp"),
})

const saveConversationDraftResultSchema = z.object({
  persisted: z.boolean(),
  reason: z.enum(["stale", "too-large", "conversation-missing", "unavailable"]).optional(),
})

export const draftMethods = {
  getConversationDraft: {
    kind: "invoke",
    operationId: "app.agent.operation.get_conversation_draft",
    request: conversationDraftTargetSchema,
    response: conversationDraftSnapshotSchema,
    maxResponseBytes: 512 * 1024,
    handler: async (ctx, input: z.infer<typeof conversationDraftTargetSchema>) => {
      const { agent } = await resolveProjectAgent(ctx.resolve, input.projectId)
      return agent.loadConversationDraft({
        conversationId: input.conversationId,
        sessionKey: input.sessionKey,
      })
    },
  },
  saveConversationDraft: {
    kind: "invoke",
    operationId: "app.agent.operation.save_conversation_draft",
    request: saveConversationDraftRequestSchema,
    response: saveConversationDraftResultSchema,
    maxResponseBytes: 4096,
    handler: async (ctx, input: z.infer<typeof saveConversationDraftRequestSchema>) => {
      const { agent } = await resolveProjectAgent(ctx.resolve, input.projectId)
      return agent.saveConversationDraft({
        conversationId: input.conversationId,
        sessionKey: input.sessionKey,
        text: input.text,
        draftScopeId: input.draftScopeId,
        attachmentIds: input.attachmentIds,
        clientUpdatedAt: input.clientUpdatedAt,
      })
    },
  },
} satisfies Record<string, IpcMethodDescriptor>