import { AGENT_SHARE_SERVICE_ID } from "../../../app-capabilities/agent/shared/share"
import type { AgentShareService } from "../../../app-capabilities/agent/main/share-service"
import type { GeneratedUiStateEntry } from "../../runtime/data-repo/schemas/agent-generated-ui"
import type {
  AgentArtifactEntry,
  AgentCommandEntryV1,
  AgentCompressStateEntryV1,
  AgentConversationDraftEntryV1,
  AgentEventEntryV1,
  AgentFileCheckpointEntryV1,
  AgentTaskProgressEntryV1,
  AgentUsageEntryV1,
  ConversationEntryV1,
  DataRepository,
  OutboxEntryV1,
} from "../../runtime/data-repo"
import { app, nativeImage, shell, type NativeImage } from "electron"
import path from "node:path"
import type { ProjectScopedService } from "../../runtime/project-container"
import {
  createControlledProcessRunner,
} from "../../runtime/process"
import type { AuditSink, PermissionGuard } from "../../runtime/security"
import { ServiceNotFoundError } from "../../runtime/service-registry"
import type { ProcessIsolationResolver } from "../execution-isolation"
import {
  createProviderServiceFromDataRepository,
} from "../provider"
import { getModelPriceDb, listModelPriceRules } from "../model-price"
import { ReplyOutboxService } from "../reply-target"
import { KnowledgeBaseIngestCoordinator } from "../knowledge-base/ingest-finalizer"
import {
  AGENT_CONVERSATION_WINDOW_SERVICE_ID,
  type AgentConversationWindowService,
} from "../agent-conversation-window-service"
import { AgentRuntimeService, type AgentRuntimeServiceDeps } from "./agent-runtime-service"
import type { ClaudeSDKSessionOptions } from "./claude-sdk-session"
import { AgentArtifactStore } from "./artifact-store"
import {
  AttachmentStagingService,
  type AgentAttachmentMetadataEntry,
  type AgentImageDerivativeResult,
} from "./attachment-staging-service"
import { AgentConversationDraftService } from "./agent-conversation-draft-service"
import type { AgentAttachmentImageMimeType } from "../../../src/types/agent-attachment"
import type { SynapseConfig } from "../../../src/types/config"
import {
  MCP_TOOL_ACTIONS,
  getMcpToolDomainId,
} from "../../../synapse-capabilities/shared/registry"
import { mcpClientActorForSource } from "../../../synapse-capabilities/shared/types"
import type { SynapseActionRouter } from "../../capabilities/action-router"
import type { AgentPersonaService } from "../../../app-capabilities/agent-personas/main/service"
import type { ReturnTypeOfConnectorsService } from "../../../app-capabilities/connectors/main/service-types"
import { CustomCommandRegistry } from "./command-registry"
import { createAgentPersonaRuntimeResolver } from "./persona-runtime"
import { validateWorkspaceDirectory } from "./session-manager"
import { SkillRegistry } from "./skill-registry"
import { AGENT_RUNTIME_SERVICE_ID } from "./types"
import type { AgentMessage } from "./types"
import {
  MANAGED_KNOWLEDGE_BASE_NATIVE_SLASH_COMMANDS,
  MANAGED_KNOWLEDGE_BASE_NATIVE_SLASH_PUBLISHED_COMMANDS,
} from "./knowledge-base-native-commands"

export {
  MANAGED_KNOWLEDGE_BASE_NATIVE_SLASH_COMMANDS,
  MANAGED_KNOWLEDGE_BASE_NATIVE_SLASH_COMMAND_NAMES,
  MANAGED_KNOWLEDGE_BASE_NATIVE_SLASH_PUBLISHED_COMMANDS,
} from "./knowledge-base-native-commands"

export {
  AgentRuntimeService,
  conversationId,
  type AgentRuntimeStatus,
  type AgentRuntimeServiceDeps,
} from "./agent-runtime-service"
export {
  AgentCommandRouter,
  modesForAgent,
  parseCommand,
  parseModelSwitchArgs,
  resolveModelTarget,
  type AgentCommandRouterResult,
  type AgentCommandRouterDeps,
  type AgentPromptCommandRoute,
  type RegisteredPromptCommand,
  type RegisteredPromptCommandSource,
} from "./command-router"
export {
  BUILTIN_COMMANDS,
  CustomCommandRegistry,
  commandAllowedOnPlatform,
  expandCustomCommandPrompt,
  normalizeCommandName,
  type PublishedAgentCommand,
} from "./command-registry"
export {
  AgentGovernanceService,
  MessageDedupe,
  OutgoingTokenBucketLimiter,
  RolePolicyManager,
  SlidingWindowRateLimiter,
  type AgentGovernanceConfig,
  type AgentGovernanceDecision,
  type RateLimitConfig,
  type RolePolicyInput,
  type TokenBucketConfig,
} from "./governance"
export {
  AgentSessionRepository,
  type AgentSessionRepositoryOptions,
  type CreateAgentSessionInput,
  type SaveAgentSessionInput,
} from "./session-repository"
export {
  SessionManager,
  type AgentLiveSessionHandle,
  type AgentLiveSessionFactory,
  type CreateAgentLiveSessionInput,
  validateWorkspaceDirectory,
  WorkspacePathUnavailableError,
} from "./session-manager"
export {
  ConversationRouter,
  type ConversationRouterDeps,
} from "./conversation-router"
export {
  AgentArtifactStore,
} from "./artifact-store"
export {
  AttachmentStagingService,
  type AgentAttachmentMetadataEntry,
} from "./attachment-staging-service"
export {
  AgentConversationDraftService,
  type AgentConversationDraftSaveResult,
  type AgentConversationDraftSnapshot,
  type AgentConversationDraftTarget,
} from "./agent-conversation-draft-service"
export {
  SkillRegistry,
  buildSkillInvocationPrompt,
  type AgentSkill,
} from "./skill-registry"
export {
  mergeAgentProjectContributions,
  type AgentProjectContribution,
  type AgentProjectMessageContext,
} from "./project-contributions"
export {
  createAgentPersonaRuntimeResolver,
  sdkAgentNameForPersona,
  type ResolvedPersonaSdkConfig,
} from "./persona-runtime"
export {
  AGENT_RUNTIME_SERVICE_ID,
  type AgentAttachment,
  type AgentContextUsage,
  type AgentEvent,
  type AgentLiveSession,
  type AgentMessage,
  type AgentSteerMessage,
  type AgentSteerResult,
  type AgentTurnAdmissionResult,
  type AgentConversationRuntimeSnapshot,
  type AgentSteerStatus,
  type AgentPendingPermission,
  type AgentPermissionDecision,
  type AgentPermissionRequestEvent,
  type AgentPermissionResponseRequest,
  type AgentRuntimeTurnResult,
  type AgentRuntimeRelayResult,
  type ExpectedTurnStopResult,
  type ScheduledAgentSourcePlatform,
  type AgentUserQuestion,
  type AgentUserQuestionOption,
  type AgentUserQuestionResolution,
  type AgentUserQuestionResolutionAnswer,
  type AgentUserQuestionResolutionStatus,
  type AgentResultMetadata,
  type AgentThinkingEvent,
  type AgentToolUseEvent,
} from "./types"

export function createAgentRuntimeProjectService(): ProjectScopedService<AgentRuntimeService> {
  return {
    id: AGENT_RUNTIME_SERVICE_ID,
    async create(ctx) {
      const permissionGuard = ctx.globalRegistry.get<PermissionGuard>("core.permission-guard")
      const auditSink = ctx.globalRegistry.get<AuditSink>("core.audit-sink")
      const dataRepository = ctx.globalRegistry.get<DataRepository>("core.data-repository")
      const configService = optionalService<{ load(): Promise<SynapseConfig> }>(
        ctx.globalRegistry,
        "core.config",
      )
      const runner = createControlledProcessRunner({ permissionGuard, auditSink })
      const outbox = new ReplyOutboxService({
        projectId: ctx.projectId,
        outbox: ctx.dataRepo.namespace<OutboxEntryV1>("outbox"),
        logger: ctx.logger,
      })
      const providerService = createProviderServiceFromDataRepository({
        dataRepository,
        permissionGuard,
        auditSink,
      })
      const replyTargets = optionalService<NonNullable<AgentRuntimeServiceDeps["replyTargets"]>>(
        ctx.globalRegistry,
        "core.side-channel",
      )
      const executionIsolation = optionalService<ProcessIsolationResolver>(
        ctx.globalRegistry,
        "core.execution-isolation",
      )
      const agentPersonas = optionalService<AgentPersonaService>(
        ctx.globalRegistry,
        "core.agent-personas",
      )
      const personaRuntimeResolver = agentPersonas
        ? createAgentPersonaRuntimeResolver({
          listPersonas: async () => (await agentPersonas.list()).items,
        })
        : undefined
      const customCommands = new CustomCommandRegistry({
        projectId: ctx.projectId,
        commands: ctx.dataRepo.namespace<AgentCommandEntryV1>("agent.commands"),
        workspacePath: ctx.projectMeta.workspacePath,
        logger: ctx.logger,
      })
      const skills = new SkillRegistry({
        projectId: ctx.projectId,
        workspacePath: ctx.projectMeta.workspacePath,
        logger: ctx.logger,
      })
      const isManagedKnowledgeBase = ctx.projectMeta.managedKnowledgeBase === true
      const conversations = ctx.dataRepo.namespace<ConversationEntryV1>("conversations")
      const agentArtifactStore = new AgentArtifactStore({
        rootDirectory: path.join(app.getPath("userData"), "agent-artifacts"),
        artifacts: ctx.dataRepo.namespace<AgentArtifactEntry>("agent.artifacts"),
        logger: ctx.logger,
      })
      const attachmentStagingService = new AttachmentStagingService({
        rootDirectory: path.join(app.getPath("userData"), "agent-artifacts"),
        metadata: ctx.dataRepo.namespace<AgentAttachmentMetadataEntry>("agent.artifacts"),
        permissionGuard,
        auditSink,
        logger: ctx.logger,
        createImageDerivatives: createAgentImageDerivatives,
      })
      void attachmentStagingService.cleanupExpired().catch((error) => {
        ctx.logger.warn("Agent staged attachment cleanup failed.", {
          boundary: "agent-runtime.attachment-staging.cleanup",
          projectId: ctx.projectId,
          errorName: error instanceof Error ? error.name : typeof error,
        })
      })
      const conversationDrafts = new AgentConversationDraftService({
        projectId: ctx.projectId,
        drafts: ctx.dataRepo.namespace<AgentConversationDraftEntryV1>("agent.conversation-drafts"),
        attachments: attachmentStagingService,
        logger: ctx.logger,
      })
      try {
        await agentArtifactStore.retryOrphanCleanup(
          ctx.projectId,
          new Set((await conversations.list()).map((conversation) => conversation.id)),
        )
      } catch (error) {
        ctx.logger.warn("Agent orphan artifact cleanup retry failed.", {
          boundary: "agent-runtime.artifact.orphan-retry",
          projectId: ctx.projectId,
          errorName: error instanceof Error ? error.name : typeof error,
        })
      }
      const hasManagedKnowledgeBaseWorkspace =
        isManagedKnowledgeBase
        && typeof ctx.projectMeta.workspacePath === "string"
        && ctx.projectMeta.workspacePath.length > 0
      const isManagedKnowledgeBaseRuntimeMessage = (message: AgentMessage) =>
        hasManagedKnowledgeBaseWorkspace
        && (message.platform === "local-renderer" || message.platform === "workflow")
      const knowledgeBaseIngest = isManagedKnowledgeBase && typeof ctx.projectMeta.workspacePath === "string"
        ? new KnowledgeBaseIngestCoordinator({
          projectId: ctx.projectId,
          projectPath: ctx.projectMeta.workspacePath,
        })
        : undefined
      const connectorsService = () => optionalService<ReturnTypeOfConnectorsService>(
        ctx.globalRegistry,
        "core.connectors",
      )
      const service = new AgentRuntimeService({
        projectId: ctx.projectId,
        workDir: ctx.projectMeta.workspacePath,
        getDisabledMcpServers: async () => configService ? (await configService.load()).agent.disabledMcpServers ?? [] : [],
        managedKnowledgeBase: isManagedKnowledgeBase,
        validateWorkspacePath: validateWorkspaceDirectory,
        getAllowedWriteDirectories: async () => (
          configService ? (await configService.load()).agent.allowedWriteDirectories : []
        ),
        conversations,
        generatedUiReferencePath: app.isPackaged
          ? path.join(process.resourcesPath, "agent-openui-reference.md")
          : path.join(app.getAppPath(), "resources", "agent-openui-reference.md"),
        generatedUiStates: ctx.dataRepo.namespace<GeneratedUiStateEntry>("agent.generated-ui-state"),
        compressState: ctx.dataRepo.namespace<AgentCompressStateEntryV1>("agent.compress_state"),
        agentEvents: ctx.dataRepo.namespace<AgentEventEntryV1>("agent.events"),
        fileCheckpointEntries: ctx.dataRepo.namespace<AgentFileCheckpointEntryV1>("agent.file-checkpoints"),
        agentUsage: ctx.dataRepo.namespace<AgentUsageEntryV1>("agent.usage"),
        taskProgress: ctx.dataRepo.namespace<AgentTaskProgressEntryV1>("agent.task-progress"),
        agentArtifactStore,
        attachmentStagingService,
        conversationDrafts,
        getUsagePriceRules: () => listModelPriceRules(getModelPriceDb()),
        executeSynapseTool: async (toolName, args, context) => {
          const action = MCP_TOOL_ACTIONS[toolName]
          const domain = getMcpToolDomainId(toolName)
          const startedAt = Date.now()
          if (!action || !domain) throw new Error(`Unknown Synapse MCP tool: ${toolName}`)
          try {
            const result = await ctx.globalRegistry
              .get<{ readonly actionRouter: SynapseActionRouter }>("core.database")
              .actionRouter.dispatch(action, args, {
                source: "mcp-http",
                actor: mcpClientActorForSource("mcp-http"),
                clientId: "synapse-agent-tool-router",
                controllerInstanceId: `agent:${context.conversationId}`,
                abortSignal: context.abortSignal,
              })
            ctx.logger.info("Synapse tool router invocation completed.", {
              boundary: "agent-runtime.synapse-tool-router.invoke",
              toolName,
              domain,
              status: result.ok ? "success" : "failed",
              durationMs: Date.now() - startedAt,
            })
            return result
          } catch (error) {
            ctx.logger.warn("Synapse tool router invocation failed.", {
              boundary: "agent-runtime.synapse-tool-router.invoke",
              toolName,
              domain,
              status: "error",
              durationMs: Date.now() - startedAt,
            })
            throw error
          }
        },
        providerService,
        agentType: "claude-code",
        eventBus: ctx.eventBus,
        onConversationRenamed: (conversation) =>
          ctx.globalRegistry.get<AgentConversationWindowService>(AGENT_CONVERSATION_WINDOW_SERVICE_ID)
            .renameConversationWindow({
              projectId: conversation.projectId,
              conversationId: conversation.id,
            }, conversation.name ?? ""),
        logger: ctx.logger,
        permissionGuard,
        auditSink,
        outbox,
        replyTargets,
        executionIsolation,
        customCommands,
        skills,
        commandRunner: runner,
        registeredPromptCommands: async () => [],
        publishedProjectCommands: async () => isManagedKnowledgeBase
          ? MANAGED_KNOWLEDGE_BASE_NATIVE_SLASH_PUBLISHED_COMMANDS
          : [],
        sdkPlugins: async (message) => isManagedKnowledgeBaseRuntimeMessage(message)
          ? [{ type: "local" as const, path: ctx.projectMeta.workspacePath as string }]
          : [],
        allowPluginHooks: async (message) => isManagedKnowledgeBaseRuntimeMessage(message),
        allowAgentNativeSlash: (name, message) =>
          isManagedKnowledgeBaseRuntimeMessage(message)
          && MANAGED_KNOWLEDGE_BASE_NATIVE_SLASH_COMMANDS.has(name),
        prepareMessage: async (message, context) => {
          const prepared = isManagedKnowledgeBaseRuntimeMessage(message) && knowledgeBaseIngest
            ? await knowledgeBaseIngest.prepareTurn(message, context) : message
          if (message.platform !== "local-renderer" || message.originRendererId === undefined) return prepared
          try {
            const runtimeShareContextRef = await ctx.globalRegistry.get<AgentShareService>(AGENT_SHARE_SERVICE_ID).createContext({
              projectId: message.projectId, conversationId: context.conversationId, turnId: context.turnId, rendererId: message.originRendererId,
            })
            return { ...prepared, runtimeShareContextRef }
          } catch (cause) {
            ctx.logger.warn("Agent share context unavailable.", { errorName: cause instanceof Error ? cause.name : typeof cause })
            return prepared
          }
        },
        afterTurn: (input) =>
          isManagedKnowledgeBaseRuntimeMessage(input.message) && knowledgeBaseIngest
            ? knowledgeBaseIngest.finalizeTurn(input)
            : undefined,
        sdkPersonaConfig: personaRuntimeResolver
          ? (_message, conversation) => personaRuntimeResolver.resolve(conversation)
          : undefined,
        loadEnabledConnectorIds: async () => connectorsService()?.getEnabledConnectorIds() ?? [],
        resolveConnectorContribution: async (_message, conversation) => {
          const connectorIds = connectorIdsForConversation(conversation)
          if (connectorIds.length === 0) return { mcpServers: {}, plugins: [] }
          const connectors = connectorsService()
          if (!connectors) throw new Error("连接器服务不可用。")
          const contribution = connectors.createAgentContribution(connectorIds)
          return {
            mcpServers: Object.fromEntries(
              contribution.mcpServers.map((server) => [server.name, server.config]),
            ) as NonNullable<ClaudeSDKSessionOptions["mcpServers"]>,
            plugins: contribution.skillPackageIds.map((skillPackageId) => ({
              type: "local" as const,
              path: resolveBuiltinConnectorSkillPackageRoot(skillPackageId),
              skipMcpDiscovery: true,
            })),
          }
        },
        onElicitation: async (request) => {
          if (request.mode === "url" && request.url) {
            await shell.openExternal(request.url)
            return { action: "accept" }
          }
          return { action: "decline" }
        },
        resolvePersonaForSessionCreate: personaRuntimeResolver
          ? (personaId) => personaRuntimeResolver.resolve({
            agentConfig: { activeMainThreadPersonaId: personaId },
          })
          : undefined,
        sdkAgents: async () => ({}),
        sdkSubagentToolPolicies: async () => ({}),
      })
      service.startIdleReclaim()
      return service
    },
    async stop(instance) {
      await instance.shutdown()
    },
  }
}

function optionalService<T>(registry: { get<U>(id: string): U }, id: string): T | undefined {
  try {
    return registry.get<T>(id)
  } catch (error) {
    if (!(error instanceof ServiceNotFoundError)) {
      throw error
    }
    return undefined
  }
}

function connectorIdsForConversation(conversation: ConversationEntryV1): readonly string[] {
  const configured = conversation.agentConfig?.connectorIds
  if (configured) return [...new Set(configured)]
  const expectedServerNames = conversation.agentConfig?.expectedMcpServerNames
  if (expectedServerNames) return [...new Set(expectedServerNames)]
  return conversation.agentConfig?.figmaDesktopMcpEnabled === true ? ["figma"] : []
}

export function resolveBuiltinConnectorSkillPackageRoot(skillPackageId: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(skillPackageId)) {
    throw new Error(`Invalid builtin connector skill package id: ${skillPackageId}`)
  }
  return app.isPackaged
    ? path.join(process.resourcesPath, skillPackageId)
    : path.join(app.getAppPath(), "app-capabilities", skillPackageId, "skill-package")
}

const AGENT_IMAGE_PREVIEW_MAX_SIDE = 1568
const AGENT_IMAGE_THUMBNAIL_MAX_SIDE = 256

async function createAgentImageDerivatives(
  bytes: Uint8Array,
  mimeType: AgentAttachmentImageMimeType,
): Promise<AgentImageDerivativeResult> {
  const source = nativeImage.createFromBuffer(Buffer.from(bytes))
  if (source.isEmpty()) throw new Error("无法解码图片附件。")
  const sourceSize = source.getSize()
  if (sourceSize.width <= 0 || sourceSize.height <= 0) throw new Error("无法读取图片尺寸。")
  const preview = resizeImageToFit(source, AGENT_IMAGE_PREVIEW_MAX_SIDE)
  const thumbnail = resizeImageToFit(source, AGENT_IMAGE_THUMBNAIL_MAX_SIDE)
  const previewSize = preview.getSize()
  const previewMimeType: AgentAttachmentImageMimeType = mimeType === "image/jpeg"
    ? "image/jpeg"
    : "image/png"
  return {
    preview: previewMimeType === "image/jpeg"
      ? new Uint8Array(preview.toJPEG(85))
      : new Uint8Array(preview.toPNG()),
    thumbnail: new Uint8Array(thumbnail.toPNG()),
    previewMimeType,
    thumbnailMimeType: "image/png",
    width: sourceSize.width,
    height: sourceSize.height,
    previewWidth: previewSize.width,
    previewHeight: previewSize.height,
  }
}

function resizeImageToFit(image: NativeImage, maxSide: number): NativeImage {
  const size = image.getSize()
  const scale = Math.min(1, maxSide / Math.max(size.width, size.height))
  if (scale === 1) return image
  return image.resize({
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
    quality: "best",
  })
}
