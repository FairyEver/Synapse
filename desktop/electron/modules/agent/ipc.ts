import { shareDeliveryMethods } from "../../../app-capabilities/agent/main/share-ipc"
import { z } from "zod"

import type { IpcModule } from "../../runtime/ipc/types"
import {
  agentEventTypeSchema,
  agentEventSchema,
  agentEventScopeSchema,
  agentPhaseUpdatePayloadSchema,
} from "./ipc-shared"
import { sessionMethods } from "./ipc-sessions"
import { claudeCodeTerminalMethods } from "./ipc-claude-code-terminal"
import { messageMethods } from "./ipc-messages"
import { draftMethods } from "./ipc-drafts"
import { shareMethods } from "./ipc-share"
import { toolMethods } from "./ipc-tools"
import { generatedUiMethods } from "./ipc-generated-ui"
import { agentWorkspaceTreeEvents, agentWorkspaceTreeMethods } from "./ipc-workspace-tree"

// ─── Event schemas ────────────────────────────────────────────────────────────

const agentEventEnvelopeSchema = z.object({
  conversationId: z.string().optional(),
  turnId: z.string().optional(),
  providerId: z.string().optional(),
  projectId: z.string().optional(),
})

const agentEventWithEnvelopeSchema = z.intersection(
  agentEventSchema,
  agentEventEnvelopeSchema,
)

const agentStreamDomainEventSchema = z.object({
  domain: z.literal("agent"),
  type: agentEventTypeSchema,
  payload: z.object({
    event: agentEventWithEnvelopeSchema,
    projectId: z.string(),
    sessionKey: z.string(),
    platform: z.string(),
    deliveryEpoch: z.string().optional(),
    sequence: z.number().int().positive().optional(),
  }),
  timestamp: z.string(),
  scope: agentEventScopeSchema,
})

const agentConversationUpdatedDomainEventSchema = z.object({
  domain: z.literal("agent"),
  type: z.literal("conversationUpdated"),
  payload: z.object({
    batchId: z.string(),
    projectId: z.string(),
    sessionKey: z.string(),
    platform: z.string(),
    conversationId: z.string(),
  }),
  timestamp: z.string(),
  scope: agentEventScopeSchema,
})

const agentEventBatchDomainEventSchema = z.object({
  domain: z.literal("agent"),
  type: z.literal("eventBatch"),
  payload: z.object({
    projectId: z.string(),
    sessionKey: z.string(),
    platform: z.string(),
    conversationId: z.string(),
    deliveryEpoch: z.string(),
    events: z.array(z.object({
      event: agentEventWithEnvelopeSchema,
      sequence: z.number().int().positive(),
      timestamp: z.string(),
    })).max(128),
    resyncRequired: z.boolean(),
  }),
  timestamp: z.string(),
  scope: agentEventScopeSchema,
})

const agentPhaseUpdateDomainEventSchema = z.object({
  domain: z.literal("agent"),
  type: z.literal("phase.update"),
  payload: agentPhaseUpdatePayloadSchema,
  timestamp: z.string(),
  scope: agentEventScopeSchema,
})

const agentDetachedConversationSchema = z.object({
  projectId: z.string(),
  conversationId: z.string(),
  sessionKey: z.string(),
  title: z.string(),
  windowId: z.number(),
  openedAt: z.string(),
})

// ─── Module assembly ──────────────────────────────────────────────────────────

export const agentIpcModule: IpcModule = {
  id: "agent",
  methods: {
    ...sessionMethods,
    ...claudeCodeTerminalMethods,
    ...messageMethods,
    ...draftMethods,
    ...shareMethods,
    ...shareDeliveryMethods,
    ...toolMethods,
    ...generatedUiMethods,
    ...agentWorkspaceTreeMethods,
  },
  events: {
    event: {
      kind: "event",
      operationId: "app.agent.state.changed",
      payload: z.discriminatedUnion("type", [
        agentStreamDomainEventSchema,
        agentEventBatchDomainEventSchema,
        agentConversationUpdatedDomainEventSchema,
        agentPhaseUpdateDomainEventSchema,
      ]),
    },
    detachedConversationsChanged: {
      kind: "event",
      operationId: "app.agent.operation.detached_conversations_changed",
      payload: z.array(agentDetachedConversationSchema),
    },
    ...agentWorkspaceTreeEvents,
  },
}
