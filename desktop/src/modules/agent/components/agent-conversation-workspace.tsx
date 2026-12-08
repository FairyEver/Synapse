import { useAgentClaudeCodeContinuation } from "../hooks/use-agent-claude-code-continuation"
import { useAgentConversationDraft } from "../hooks/use-agent-conversation-draft"
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AlertTriangle, CircleHelp, Copy, Download, ExternalLink, LoaderCircle, Share2, ShieldAlert, Terminal } from "lucide-react"
import { toast } from "sonner"

import { createRendererLogger } from "@/app-shell/logging"
import { useAppConfig } from "@/app-shell/config"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { useQuickInputItems } from "@/hooks/use-quick-input-items"
import { getSynapseBridge, requireSynapseBridge } from "@/lib/electron-bridge"
import { redactSessionKey } from "@/lib/agent-redaction"
import { track } from "@/lib/ui-tracking"
import type {
  SynapseAgentDisplayProfile,
  SynapseAgentContextUsage,
  SynapseAgentPendingPermission,
  SynapseAgentPermissionMode,
  SynapseAgentPermissionScope,
  SynapseAgentProviderState,
  SynapseAgentPublishedCommand,
  SynapseAgentSessionSummary,
  SynapseAgentTimelineItem,
} from "@/types/agent"
import type { SynapseAgentPersona } from "@/types/agent-persona"
import type { AgentConversationTarget as ImportedAgentConversationTarget } from "@/types/agent-conversation-window"
import type { SynapseProjectConfig } from "@/types/config"
import type { SynapseQuickInputItem } from "@/types/quick-input"
import type { WorkspaceFileTreeDataSource } from "@/types/workspace-file-tree"
import { type AgentDraftAttachment } from "../attachments"
import { formatCreateSessionName } from "../create-session-name"
import {
  toKnowledgeBaseComposerActions,
  toKnowledgeBaseSlashCandidates,
} from "../knowledge-base-commands"
import {
  enqueuePendingMessage,
  firstQueuedMessageForIdleTarget,
  markPendingMessageFailed,
  markPendingMessageQueued,
  markPendingMessageSending,
  markPendingMessageSteering,
  MAX_PENDING_QUEUE_SIZE,
  pendingMessagesForTarget,
  removePendingMessage,
  replacePendingMessage,
  type PendingMessage,
  type PendingMessageTarget,
} from "../pending-message-queue"
import {
  nextRecentSlashSkills,
  submittedSlashSkillName,
  toAgentSlashCandidates,
  uniqueAgentSlashCandidates,
} from "../slash-menu"
import {
  formatAgentHeaderModelLabel,
  formatAgentTranscript,
  sessionLabel,
} from "../utils"
import {
  CONVERSATION_IDLE_ROLLOVER_PROMPT_MS,
  latestConversationActivityTimestamp,
  shouldShowConversationIdleRolloverPrompt,
} from "../utils/conversation-rollover"
import type {
  PermissionResponseTarget,
  SendMessageOptions,
} from "../hooks/use-chat-connection"
import { useAgentReferenceActions } from "../hooks/use-agent-reference-actions"
import { useAgentProjectTerminalActions } from "../hooks/use-agent-project-terminal-actions"
import { useProjectGitActions } from "../hooks/use-project-git-actions"
import { latestTimelineContentSignal, useStickToBottom } from "../hooks/use-stick-to-bottom"
import { AgentComposer } from "./agent-composer"
import { AgentContextUsageIndicator } from "./agent-context-usage-indicator"
import { AgentSessionRenameDialog } from "./agent-session-rename-dialog"
import { AgentSessionCreateDialog } from "./agent-session-create-dialog"
import { AgentTimeline } from "./agent-timeline"
import { AgentGitCommitDialog } from "./agent-git-commit-dialog"
import { AgentWorkspaceShell } from "./agent-workspace-shell"
import { AgentFileCheckpointPanel } from "./agent-file-checkpoint-panel"
import { useAgentShare } from "../share/use-agent-share"
import { AgentShareSelectionContext, type AgentShareSelection } from "../share/selection-context"
import { AgentShareSelectionBar } from "../share/selection-bar"
import { AgentSharePreviewDialog } from "../share/preview-dialog"

const logger = createRendererLogger("agent")

export type AgentConversationTarget = ImportedAgentConversationTarget

export type AgentConversationWorkspaceController = {
  readonly timeline: readonly SynapseAgentTimelineItem[]
  readonly timelineHasMore: boolean
  readonly loadingOlder: boolean
  readonly timelineHistoryError: string | null
  readonly pendingPermissions: readonly SynapseAgentPendingPermission[]
  readonly sending: boolean
  readonly sendingConversationIds: ReadonlySet<string>
  readonly activeTurnId?: string
  readonly cancelPhase: "idle" | "cancel_pending" | "cancelled"
  readonly error: string | null
  readonly sendMessage: (
    content: string,
    target?: AgentConversationTarget,
    options?: SendMessageOptions,
  ) => Promise<boolean>
  readonly steerMessage: (input: {
    readonly content: string
    readonly target: AgentConversationTarget
    readonly expectedTurnId: string
    readonly clientMessageId: string
    readonly clientSubmittedAt: string
  }) => Promise<"accepted" | "no-active-turn" | "turn-changed" | "permission-pending" | "cancel-pending" | "session-ended" | "unsupported" | "failed">
  readonly createSession: (
    projectId: string,
    providerId?: string,
    mode?: SynapseAgentPermissionMode,
    modelTier?: string,
    name?: string,
    personaId?: string | null,
  ) => Promise<SynapseAgentSessionSummary | undefined>
  readonly setPermissionMode: (
    mode: SynapseAgentPermissionMode,
    target?: AgentConversationTarget,
  ) => Promise<void>
  readonly respondPermission: (
    target: PermissionResponseTarget,
    behavior: "allow" | "deny",
    updatedInput?: Record<string, unknown>,
    message?: string,
    scope?: SynapseAgentPermissionScope,
  ) => Promise<void>
  readonly cancelTurn: (target?: AgentConversationTarget) => Promise<void>
  readonly forceKillTurn: (target?: AgentConversationTarget) => Promise<void>
  readonly refresh: () => Promise<void>
  readonly loadOlderTimeline: () => Promise<void>
  readonly personas: readonly SynapseAgentPersona[]
  readonly personasLoaded: boolean
  readonly contextUsage: SynapseAgentContextUsage | undefined
}

type AgentConversationWorkspaceProps = {
  readonly session: SynapseAgentSessionSummary
  readonly project?: SynapseProjectConfig
  readonly target: AgentConversationTarget
  readonly chat: AgentConversationWorkspaceController
  readonly quickInputs?: readonly SynapseQuickInputItem[]
  readonly commands: readonly SynapseAgentPublishedCommand[]
  readonly providers: SynapseAgentProviderState | null
  readonly currentConversationModel?: string
  readonly displayProfile: SynapseAgentDisplayProfile
  readonly agentIcon?: string
  readonly mode: "embedded" | "window"
  readonly onOpenDetached?: (target: AgentConversationTarget) => void
  readonly onReplaceDetachedTarget?: (session: SynapseAgentSessionSummary) => Promise<boolean> | boolean
  readonly onRename?: (session: SynapseAgentSessionSummary, name: string) => void | Promise<void>
  readonly onUserSessionRequested?: () => void
}

type DirectSendTrackInput = {
  readonly name: "agent-knowledge-base-command-send"
  readonly boundary: string
  readonly content: string
  readonly target: PendingMessageTarget
  readonly sending: boolean
  readonly commandName?: string
}

function AgentConversationWorkspace({
  session,
  project,
  target,
  chat,
  quickInputs,
  commands,
  providers,
  currentConversationModel,
  displayProfile,
  agentIcon,
  mode,
  onOpenDetached,
  onReplaceDetachedTarget,
  onRename,
  onUserSessionRequested,
}: AgentConversationWorkspaceProps) {
  const workspaceTreeBridge = getSynapseBridge()?.agent?.workspaceTree
  const { config, updateConfig } = useAppConfig()
  const referenceActions = useAgentReferenceActions(target.projectId)
  const projectGit = useProjectGitActions(project)
  const draftState = useAgentConversationDraft(target)
  const draft = draftState.text
  const setDraft = draftState.setText
  const [pendingMessages, setPendingMessages] = useState<PendingMessage[]>([])
  const [creatingConversation, setCreatingConversation] = useState(false)
  const [isExportingConversation, setIsExportingConversation] = useState(false)
  const [renameTarget, setRenameTarget] = useState<SynapseAgentSessionSummary | null>(null)
  const renameReturnFocusRef = useRef<HTMLElement | null>(null)
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  const [createMode, setCreateMode] = useState<SynapseAgentPermissionMode | undefined>()
  const [createInitialName, setCreateInitialName] = useState("")
  const { startClaudeCodeTerminal } = useAgentProjectTerminalActions()
  const continuation = useAgentClaudeCodeContinuation(session, chat.refresh)
  const pendingMessageIdRef = useRef(0)
  const recentSlashSkillsRef = useRef(config.agent.recentSlashSkills)
  const pinnedSelectionKeyRef = useRef<string | null>(null)
  const workspaceRef = useRef<HTMLDivElement>(null)
  const shareViewport = useRef<HTMLDivElement>(null)
  const share = useAgentShare({ target, items: chat.timeline, sending: chat.sending, viewport: shareViewport })
  const latestEntry = chat.timeline.at(-1)
  const stick = useStickToBottom({
    contentSignal: [
      chat.timeline.length,
      latestEntry?.id,
      latestEntry?.timestamp,
      latestTimelineContentSignal(latestEntry),
      chat.sending,
    ],
    latestEntryId: latestEntry?.id,
    hasOlderEntries: !share.active && !share.complete && chat.timelineHasMore,
    loadingOlderEntries: chat.loadingOlder,
    historyLoadBlocked: share.active || Boolean(chat.timelineHistoryError),
    suspended: share.active,
    onLoadOlder: chat.loadOlderTimeline,
  })
  const timelineViewportRef = useCallback((node: HTMLDivElement | null) => {
    shareViewport.current = node
    if (typeof stick.viewportRef === "function") stick.viewportRef(node)
    else if (stick.viewportRef) stick.viewportRef.current = node
  }, [stick.viewportRef])
  const shareSelection: AgentShareSelection = {
    active: share.active,
    indexes: new Map(share.messages.map((item, index) => [item.id, index])),
    selected: share.selected,
    onShare: (id) => { void share.enter(id) },
    onChoose: share.choose,
  }
  useEffect(() => {
    if (!share.active || share.preview) return
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) share.exit()
    }
    document.addEventListener("keydown", escape)
    return () => document.removeEventListener("keydown", escape)
  }, [share.active, share.preview, share.exit])
  const showJumpToBottom = !stick.isPinned && stick.hasUnread
  const showIdleJumpToBottom = !stick.isPinned && !stick.hasUnread && !chat.sending
  const fileTreeDataSource = useMemo<WorkspaceFileTreeDataSource | undefined>(() =>
    workspaceTreeBridge ? ({
      open: () => workspaceTreeBridge.open({ projectId: target.projectId }),
      list: workspaceTreeBridge.list,
      close: workspaceTreeBridge.close,
      onChanged: workspaceTreeBridge.onChanged,
    }) : undefined, [target.projectId, workspaceTreeBridge])
  const selectedPendingMessages = pendingMessagesForTarget(pendingMessages, target)
  const latestActivityTimestamp = useMemo(
    () => latestConversationActivityTimestamp(chat.timeline),
    [chat.timeline],
  )
  const [conversationRolloverPromptNow, setConversationRolloverPromptNow] = useState(() => Date.now())
  const canManageKnowledgeSources = canUseManagedKnowledgeBase(project)
  const quickInputItems = useQuickInputItems(quickInputs)
  const knowledgeBaseSlashCandidates = useMemo(
    () => canManageKnowledgeSources ? toKnowledgeBaseSlashCandidates() : [],
    [canManageKnowledgeSources],
  )
  const slashCandidates = useMemo(
    () => uniqueAgentSlashCandidates([
      ...knowledgeBaseSlashCandidates,
      ...toAgentSlashCandidates(commands),
    ]),
    [commands, knowledgeBaseSlashCandidates],
  )
  const recordRecentSlashSkill = useCallback((content: string) => {
    const skillName = submittedSlashSkillName(content, slashCandidates)
    if (!skillName) return
    const current = recentSlashSkillsRef.current
    const next = nextRecentSlashSkills(current, skillName)
    if (next.length === current.length && next.every((name, index) => name === current[index])) return
    recentSlashSkillsRef.current = next
    void updateConfig({ agent: { recentSlashSkills: next } }).catch((error: unknown) => {
      recentSlashSkillsRef.current = config.agent.recentSlashSkills
      logger.error("Agent recent Slash Skill update failed.", {
        boundary: "renderer.agent.slash-recent.update",
        errorName: error instanceof Error ? error.name : typeof error,
        errorLength: error instanceof Error ? error.message.length : String(error).length,
      })
    })
  }, [config.agent.recentSlashSkills, slashCandidates, updateConfig])

  useEffect(() => {
    recentSlashSkillsRef.current = config.agent.recentSlashSkills
  }, [config.agent.recentSlashSkills])

  const personas = chat.personas ?? []
  const activePersona = personas.find((item) => item.id === session.activeMainThreadPersonaId)
  const personaUnavailable = Boolean(
    chat.personasLoaded
    && session.activeMainThreadPersonaId
    && !activePersona,
  )

  useEffect(() => {
    setConversationRolloverPromptNow(Date.now())
    if (!latestActivityTimestamp) return undefined
    const latestActivityTime = Date.parse(latestActivityTimestamp)
    if (!Number.isFinite(latestActivityTime)) return undefined
    const delay = Math.max(0, latestActivityTime + CONVERSATION_IDLE_ROLLOVER_PROMPT_MS - Date.now())
    const timer = window.setTimeout(() => {
      setConversationRolloverPromptNow(Date.now())
    }, delay)
    return () => {
      window.clearTimeout(timer)
    }
  }, [latestActivityTimestamp])

  const showConversationRolloverPrompt = shouldShowConversationIdleRolloverPrompt({
    latestActivityTimestamp,
    now: conversationRolloverPromptNow,
    sending: chat.sending,
    hasStartAction: Boolean(session),
  })

  useEffect(() => {
    const selectionKey = `${target.projectId}:${target.conversationId}`
    if (selectionKey === pinnedSelectionKeyRef.current) return
    pinnedSelectionKeyRef.current = selectionKey
    stick.forcePin()
  }, [target.conversationId, target.projectId])

  useEffect(() => {
    const next = firstQueuedMessageForIdleTarget(pendingMessages, chat.sendingConversationIds)
    if (!next) return
    const sendingMessage = markPendingMessageSending(next)
    setPendingMessages((current) => replacePendingMessage(current, sendingMessage))
    void chat.sendMessage(sendingMessage.content, sendingMessage.target, {
      attachments: sendingMessage.attachments,
    }).then((sent) => {
      if (sent) recordRecentSlashSkill(sendingMessage.content)
      setPendingMessages((current) => sent
        ? removePendingMessage(current, sendingMessage.id)
        : replacePendingMessage(current, markPendingMessageFailed(sendingMessage, "发送失败")))
    })
  }, [chat.sendMessage, chat.sendingConversationIds, pendingMessages, recordRecentSlashSkill])

  const queueMessage = (
    content: string,
    messageTarget: PendingMessageTarget,
    attachments: readonly AgentDraftAttachment[] = [],
  ): boolean => {
    if (pendingMessages.length >= MAX_PENDING_QUEUE_SIZE) {
      toast("待发送队列已满，请等待当前消息发送完成")
      return false
    }
    pendingMessageIdRef.current += 1
    setPendingMessages((current) => [
      ...current,
      enqueuePendingMessage({
        id: `pending:${Date.now()}:${pendingMessageIdRef.current}`,
        content,
        attachments,
        target: messageTarget,
        createdAt: new Date().toISOString(),
      }),
    ])
    return true
  }

  const submitContent = async (
    content: string,
    options: {
      attachments?: readonly AgentDraftAttachment[]
      preserveDraft?: boolean
    } = {},
  ): Promise<boolean> => {
    if (share.active || continuation.readOnly || continuation.continuing) return false
    const attachments = options.attachments ?? []
    if (!content.trim() && attachments.length === 0) return false
    if (!options.preserveDraft) setDraft("", { persist: false })
    stick.forcePin()
    if (chat.sending) {
      const queued = queueMessage(content, target, attachments)
      if (!options.preserveDraft) {
        if (queued) void draftState.flush()
        else {
          setDraft(content)
          void draftState.flush()
        }
      }
      return queued
    }
    const sent = attachments.length > 0
      ? await chat.sendMessage(content, target, { attachments })
      : await chat.sendMessage(content, target)
    if (!sent) {
      if (!options.preserveDraft) {
        setDraft(content)
        void draftState.flush()
      }
      return false
    }
    recordRecentSlashSkill(content)
    if (!options.preserveDraft) void draftState.flush()
    return true
  }

  const submitDraft = (
    attachments: readonly AgentDraftAttachment[] = [],
    /**
     * 录音中直接点发送时，文字还没走完 setDraft 那一轮，父组件的 draft 是旧的，
     * 所以由输入区把这句话显式带过来。
     */
    contentOverride?: string,
  ): Promise<boolean> => {
    return submitContent(contentOverride ?? draft.trim(), { attachments })
  }

  const handleSubmit = (
    event: FormEvent,
    attachments: readonly AgentDraftAttachment[],
    acceptAttachments: () => (() => void) & { complete?: () => void },
    contentOverride?: string,
  ) => {
    event.preventDefault()
    const restoreAttachments = acceptAttachments()
    void submitDraft(attachments, contentOverride).then((accepted) => {
      if (accepted) restoreAttachments.complete?.()
      else restoreAttachments()
    })
  }

  const handleInputKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
    attachments: readonly AgentDraftAttachment[] = [],
    acceptAttachments: () => (() => void) & { complete?: () => void } = () => () => undefined,
  ) => {
    if (event.key !== "Enter" || event.shiftKey) return
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    const restoreAttachments = acceptAttachments()
    void submitDraft(attachments).then((accepted) => {
      if (accepted) restoreAttachments.complete?.()
      else restoreAttachments()
    })
  }

  const handleRemovePendingMessage = (id: string) => {
    setPendingMessages((current) => removePendingMessage(current, id))
  }

  const handleRetryPendingMessage = (id: string) => {
    setPendingMessages((current) => current.map((message) =>
      message.id === id ? enqueuePendingMessage(message) : message))
  }

  const handleSteerPendingMessage = (id: string) => {
    const message = pendingMessages.find((item) => item.id === id)
    const expectedTurnId = chat.activeTurnId
    if (!message || !expectedTurnId || message.status === "steering") return
    setPendingMessages((current) => replacePendingMessage(current, markPendingMessageSteering(message)))
    void chat.steerMessage({
      content: message.content,
      target: message.target,
      expectedTurnId,
      clientMessageId: message.id,
      clientSubmittedAt: message.createdAt,
    }).then((status) => {
      if (status === "accepted") {
        setPendingMessages((current) => removePendingMessage(current, message.id))
        toast("已引导当前任务")
        return
      }
      const error = status === "failed" ? "引导失败，请重试" : undefined
      setPendingMessages((current) => replacePendingMessage(
        current,
        markPendingMessageQueued(message, error),
      ))
      if (status === "no-active-turn" || status === "turn-changed" || status === "session-ended") {
        toast("当前任务已结束，消息将按队列发送")
      } else if (status === "permission-pending") {
        toast("请先处理权限请求")
      } else if (status === "cancel-pending") {
        toast("当前任务正在停止")
      } else if (status === "unsupported") {
        toast("当前任务不支持引导")
      } else {
        toast("引导失败，请重试")
      }
    })
  }

  const handleCopyTranscript = async () => {
    if (chat.timeline.length === 0) return
    try {
      const result = await requireSynapseBridge().agent.getTimeline({
        projectId: target.projectId,
        sessionKey: target.sessionKey,
        conversationId: target.conversationId,
      })
      const transcript = formatAgentTranscript(result.entries)
      if (!transcript.trim()) return
      await window.navigator.clipboard.writeText(transcript)
      toast("已复制")
    } catch (rawError) {
      logger.error("Agent transcript copy failed.", {
        boundary: "renderer.agent.transcript-copy",
        projectId: target.projectId,
        conversationId: target.conversationId,
        sessionKey: redactSessionKey(target.sessionKey),
        ...errorDiagnostic(rawError),
      })
      toast("复制失败")
    }
  }

  const handleExportConversation = async () => {
    if (isExportingConversation || chat.timeline.length === 0) return
    setIsExportingConversation(true)
    try {
      const bridge = requireSynapseBridge()
      const result = await bridge.agent.exportConversationBundle({
        projectId: target.projectId,
        sessionKey: target.sessionKey,
        conversationId: target.conversationId,
      })
      if (result.success) {
        if (result.filePath) {
          void bridge.shell.showItemInFolder(result.filePath).catch((rawError: unknown) => {
            logger.warn("Agent conversation export location open failed.", {
              boundary: "renderer.agent.conversation-export.open-location",
              projectId: target.projectId,
              conversationId: target.conversationId,
              sessionKey: redactSessionKey(target.sessionKey),
              ...errorDiagnostic(rawError),
            })
          })
        }
        toast("对话调试包已导出")
      }
    } catch (rawError) {
      logger.error("Agent conversation export failed.", {
        boundary: "renderer.agent.conversation-export",
        projectId: target.projectId,
        conversationId: target.conversationId,
        sessionKey: redactSessionKey(target.sessionKey),
        ...errorDiagnostic(rawError),
      })
      toast("导出失败")
    } finally {
      setIsExportingConversation(false)
    }
  }

  const currentPendingPermissions = chat.pendingPermissions.filter((item) =>
    item.projectId === target.projectId
    && item.conversationId === target.conversationId
    && item.sessionKey === target.sessionKey)

  const handlePendingPermissionsClick = () => {
    const requestId = currentPendingPermissions.find(isToolPermission)?.requestId
    scrollToPendingRequest(requestId)
  }

  const handlePendingQuestionsClick = () => {
    const requestId = currentPendingPermissions.find(isUserQuestionPending)?.requestId
    scrollToPendingRequest(requestId)
  }

  const scrollToPendingRequest = (requestId: string | undefined) => {
    if (!requestId) return
    const targets = document.querySelectorAll(`[data-agent-permission-request-id="${CSS.escape(requestId)}"]`)
    targets[targets.length - 1]?.scrollIntoView({ block: "center", behavior: "smooth" })
  }

  const handleOpenSourceManager = async () => {
    if (!project) return
    try {
      await requireSynapseBridge().knowledgeBase.openSourceManager({
        projectId: project.id,
        projectName: project.name,
      })
    } catch (rawError) {
      logger.error("Knowledge base source manager open failed.", {
        boundary: "renderer.agent.open-source-manager",
        projectId: project.id,
        ...errorDiagnostic(rawError),
      })
      toast("打开失败")
    }
  }

  const activeProvider = providers?.providers.find((provider) => provider.active)
  const effectiveProviderId = activePersona?.providerModel?.providerId ?? session.providerId
  const effectiveModelTier = activePersona?.providerModel?.modelTier ?? session.modelTier
  const selectedProvider = effectiveProviderId
    ? providers?.providers.find((provider) => provider.id === effectiveProviderId)
    : undefined
  const providerMissing = Boolean(effectiveProviderId && !selectedProvider)
  const headerProvider = selectedProvider ?? activeProvider
  const headerModelLabel = formatAgentHeaderModelLabel({
    currentConversationModel: activePersona?.providerModel ? undefined : currentConversationModel,
    provider: headerProvider,
    modelTier: effectiveModelTier,
  })
  const knowledgeBaseActions = useMemo(
    () => canManageKnowledgeSources ? toKnowledgeBaseComposerActions() : [],
    [canManageKnowledgeSources],
  )
  const selectedPermissionMode = session.mode ?? "default"
  const pendingPermissionCount = currentPendingPermissions.filter(isToolPermission).length
  const pendingQuestionCount = currentPendingPermissions.filter(isUserQuestionPending).length
  const claudeCodeContinuationDisabled = continuation.continuing || !session.hasNativeSession || chat.sending
    || chat.sendingConversationIds.has(target.conversationId)
    || currentPendingPermissions.length > 0
    || selectedPendingMessages.some((message) => message.status !== "failed")
    || chat.cancelPhase === "cancel_pending"
  const continuationIncomplete = session.claudeCodeContinuation?.phase === "stopping"
    || session.claudeCodeContinuation?.phase === "launching"

  const openReference = (reference: string) => {
    const bridge = getSynapseBridge()
    if (!bridge?.agent.openReference) {
      logger.warn("Agent reference open failed.", {
        boundary: "renderer.agent.open-reference",
        projectId: target.projectId,
        conversationId: target.conversationId,
        sessionKey: redactSessionKey(target.sessionKey),
        referenceLength: reference.length,
        errorName: "BridgeUnavailable",
        errorLength: 0,
      })
      toast("打开失败")
      return
    }
    void bridge.agent.openReference({ projectId: target.projectId, reference }).catch((rawError: unknown) => {
      logger.warn("Agent reference open failed.", {
        boundary: "renderer.agent.open-reference",
        projectId: target.projectId,
        conversationId: target.conversationId,
        sessionKey: redactSessionKey(target.sessionKey),
        referenceLength: reference.length,
        ...errorDiagnostic(rawError),
      })
      toast("打开失败")
    })
  }

  const sendComposerCommand = async (commandText: string) => {
    const content = commandText.trim()
    if (!content) return
    trackDirectAgentSend({
      name: "agent-knowledge-base-command-send",
      boundary: "renderer.agent.knowledge-base-command-send",
      content,
      commandName: slashCommandName(content),
      target,
      sending: chat.sending,
    })
    stick.forcePin()
    if (chat.sending) {
      queueMessage(content, target, [])
      return
    }
    const sent = await chat.sendMessage(content, target)
    if (!sent) {
      toast.error("发送失败")
    }
  }

  const openCreateDialog = (nextMode?: SynapseAgentPermissionMode) => {
    onUserSessionRequested?.()
    setCreateMode(nextMode)
    setCreateInitialName(formatCreateSessionName(new Date()))
    setCreateDialogOpen(true)
  }

  const workspacePanels = useMemo(() => [{
    id: "agent.file-diff" as const,
    title: () => "审查文件",
    render: (request: { readonly checkpointId: string; readonly fileId?: string; readonly action?: "review" | "rewind" }) => (
      <AgentFileCheckpointPanel
        projectId={target.projectId}
        conversationId={target.conversationId}
        request={request}
        onRewound={chat.refresh}
      />
    ),
    isSameTarget: (
      left: { readonly checkpointId: string; readonly fileId?: string },
      right: { readonly checkpointId: string; readonly fileId?: string },
    ) => left.checkpointId === right.checkpointId && left.fileId === right.fileId,
  }], [chat.refresh, target.conversationId, target.projectId])

  return (
    <AgentShareSelectionContext.Provider value={shareSelection}>
    <AgentWorkspaceShell
      conversationKey={`${target.projectId}:${target.conversationId}:${target.sessionKey}`}
      mode={mode}
      panels={workspacePanels}
      fileTreeDataSource={fileTreeDataSource}
    >
      <div
      ref={workspaceRef}
      className="relative flex h-full min-h-0 flex-col gap-0 bg-background px-2 py-2.5"
      data-agent-conversation-workspace
    >
      <TooltipProvider>
        <div className="@container/agent-header flex items-center justify-between gap-2 px-0 py-0">
          <div className="flex min-w-0 items-center gap-2">
            <h2
              data-track="agent.session.rename-open"
              data-track-native="true"
              tabIndex={-1}
              className="truncate text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              onDoubleClick={onRename ? (event) => {
                renameReturnFocusRef.current = event.currentTarget
                setRenameTarget(session)
              } : undefined}
            >
              {sessionLabel(session)}
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-0">
            {session.activeMainThreadPersonaId ? (
              <span className={personaUnavailable ? "px-1 text-xs text-destructive" : "px-1 text-xs text-muted-foreground"}>
                {activePersona?.name ?? session.activeMainThreadPersonaName ?? "智能体不可用"}
              </span>
            ) : null}
            {providerMissing ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="flex items-center gap-1 text-xs text-destructive">
                    <AlertTriangle className="size-3" />
                    供应商不可用
                  </span>
                </TooltipTrigger>
                <TooltipContent>该会话的供应商已删除或归档</TooltipContent>
              </Tooltip>
            ) : headerModelLabel ? (
              <span className="text-xs text-muted-foreground">
                {headerModelLabel}
              </span>
            ) : null}

            <AgentContextUsageIndicator contextUsage={chat.contextUsage} />

            {pendingQuestionCount > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-track="agent-pending-questions-focus"
                onClick={handlePendingQuestionsClick}
              >
                <CircleHelp data-icon="inline-start" />
                待回答 {pendingQuestionCount}
              </Button>
            ) : null}

            {pendingPermissionCount > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-track="agent-pending-permissions-focus"
                onClick={handlePendingPermissionsClick}
              >
                <ShieldAlert data-icon="inline-start" />
                权限 {pendingPermissionCount}
              </Button>
            ) : null}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="在 Claude Code 中继续"
                  disabled={claudeCodeContinuationDisabled}
                  onClick={() => void continuation.resume()}
                >
                  {continuation.continuing ? <LoaderCircle className="animate-spin" /> : <Terminal />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>在 Claude Code 中继续</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={chat.timeline.length === 0}
                  onClick={() => void handleCopyTranscript()}
                  aria-label="复制对话"
                >
                  <Copy />
                </Button>
              </TooltipTrigger>
              <TooltipContent>复制对话</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={chat.timeline.length === 0 || isExportingConversation}
                  onClick={() => void handleExportConversation()}
                  aria-label="导出对话"
                >
                  {isExportingConversation ? <LoaderCircle className="animate-spin" /> : <Download />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>导出对话</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button type="button" variant="ghost" size="icon" aria-label={share.active ? "取消分享" : "分享对话"} aria-pressed={share.active} disabled={!share.active && !share.messages.length} onClick={() => { if (share.active) share.exit(); else void share.enter() }}>
                  <Share2 />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{share.active ? "取消分享" : "分享对话"}</TooltipContent>
            </Tooltip>

            {mode === "embedded" && onOpenDetached ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => onOpenDetached(target)}
                    aria-label="新窗口打开"
                  >
                    <ExternalLink />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>新窗口打开</TooltipContent>
              </Tooltip>
            ) : null}
          </div>
        </div>
      </TooltipProvider>

      {onRename ? (
        <AgentSessionRenameDialog
          session={renameTarget}
          onOpenChange={(nextOpen) => { if (!nextOpen) setRenameTarget(null) }}
          onRename={onRename}
          returnFocusRef={renameReturnFocusRef}
        />
      ) : null}

      {chat.error ? (
        <Alert variant="destructive">
          <AlertDescription>{chat.error}</AlertDescription>
        </Alert>
      ) : null}

      {personaUnavailable ? (
        <Alert>
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>该智能体不可用，请新建对话。</span>
            <Button type="button" variant="outline" size="default" onClick={() => openCreateDialog()}>
              新建对话
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <AgentTimeline
        readOnly={share.active || continuation.readOnly || continuation.continuing}
        items={share.items}
        profile={displayProfile}
        agentIcon={agentIcon}
        sending={chat.sending && !share.active}
        pendingPermissions={share.active ? [] : currentPendingPermissions}
        onOpenReference={openReference}
        referenceActions={referenceActions}
        onRespondPermission={(requestId, behavior, updatedInput, message, scope) =>
          chat.respondPermission({ projectId: target.projectId, requestId }, behavior, updatedInput, message, scope)}
        onContinue={share.active || continuation.readOnly ? undefined : () => void submitContent("继续", { preserveDraft: true })}
        viewportRef={timelineViewportRef}
        loadingOlder={!share.active && chat.loadingOlder}
        hasMore={!share.active && !share.complete && chat.timelineHasMore}
        historyError={share.active ? null : chat.timelineHistoryError}
        onRetryHistory={() => void chat.loadOlderTimeline()}
        projectId={target.projectId}
        conversationId={target.conversationId}
        footer={!share.active && continuation.readOnly ? (
          <Button
            type="button"
            variant="outline"
            disabled={claudeCodeContinuationDisabled}
            onClick={() => void continuation.resume()}
          >
            {continuation.continuing
              ? <LoaderCircle data-icon="inline-start" className="animate-spin" />
              : <Terminal data-icon="inline-start" />}
            {continuationIncomplete ? "重试转交" : "打开 Claude Code"}
          </Button>
        ) : undefined}
      />

      {continuation.readOnly || !draftState.ready ? null : <div className={share.active ? "hidden" : "contents"}><AgentComposer
        key={`${target.projectId}:${target.conversationId}:${target.sessionKey}:${draftState.revision}`}
        projectId={target.projectId}
        focusInputKey={`${target.projectId}:${target.conversationId}:${target.sessionKey}`}
        dropTargetRef={workspaceRef}
        draft={draft}
        initialAttachments={draftState.attachments}
        initialDraftScopeId={draftState.draftScopeId}
        onAttachmentsChange={draftState.setAttachments}
        disabled={share.active || !target.projectId || personaUnavailable || continuation.continuing}
        canSend={Boolean(!share.active && draft.trim() && target.projectId && !personaUnavailable && !continuation.continuing)}
        sending={chat.sending}
        creatingConversation={creatingConversation}
        cancelPhase={chat.cancelPhase}
        permissionMode={selectedPermissionMode}
        quickInputs={quickInputItems}
        onPermissionModeChange={(nextMode) => chat.setPermissionMode(nextMode, target)}
        onCreatePermissionModeSession={(nextMode) => {
          openCreateDialog(nextMode)
        }}
        onDraftChange={setDraft}
        slashCandidates={slashCandidates}
        recentSlashSkills={config.agent.recentSlashSkills}
        knowledgeBaseActions={knowledgeBaseActions}
        onKnowledgeBaseCommand={sendComposerCommand}
        onOpenKnowledgeBaseSourceManager={canManageKnowledgeSources
          ? () => void handleOpenSourceManager()
          : undefined}
        gitRepositoryAvailable={projectGit.repository !== null}
        gitBusyAction={projectGit.busyAction}
        gitPreparing={projectGit.preparingCommit}
        onPrepareGitCommit={(action) => void projectGit.prepareCommit(action)}
        onRunGitRemote={(action) => void projectGit.runRemoteAction(action)}
        onCancelGitOperation={() => void projectGit.cancelOperation()}
        onOpenGit={() => void projectGit.openGit()}
        onInputKeyDown={handleInputKeyDown}
        onSubmit={handleSubmit}
        onCancelTurn={() => void chat.cancelTurn(target)}
        onForceKillTurn={() => void chat.forceKillTurn(target)}
        showJumpToBottom={showJumpToBottom}
        showIdleJumpToBottom={showIdleJumpToBottom}
        showConversationRolloverPrompt={showConversationRolloverPrompt}
        onStartNewConversation={() => openCreateDialog()}
        onJumpToBottom={() => stick.scrollToBottom({ behavior: "smooth" })}
        pendingMessages={selectedPendingMessages}
        activeTurnId={chat.activeTurnId}
        steerBlockedReason={currentPendingPermissions.length > 0
          ? "请先处理权限请求"
          : chat.cancelPhase !== "idle" ? "当前任务正在停止" : undefined}
        onSteerPendingMessage={handleSteerPendingMessage}
        onRemovePendingMessage={handleRemovePendingMessage}
        onRetryPendingMessage={handleRetryPendingMessage}
      /></div>}
      {share.active && <AgentShareSelectionBar share={share} />}
      <AgentGitCommitDialog
        pending={projectGit.pendingCommit}
        error={projectGit.commitError}
        busy={projectGit.busyAction === "commit" || projectGit.busyAction === "commit-and-push"}
        onOpenChange={(open) => {
          if (!open) projectGit.dismissCommit()
        }}
        onConfirm={() => void projectGit.confirmCommit()}
        onReprepare={() => void projectGit.reprepareCommit()}
        onCancelOperation={() => void projectGit.cancelOperation()}
      />
      <AgentSessionCreateDialog
        open={createDialogOpen}
        initialName={createInitialName}
        personas={personas}
        defaultSelection={config.agent?.defaultProviderModel ?? undefined}
        onOpenChange={setCreateDialogOpen}
        onCreate={async ({ name, personaId, selection }) => {
          if (creatingConversation) return false
          setCreatingConversation(true)
          try {
            const created = await chat.createSession(
              session.projectId,
              selection.providerId,
              createMode ?? session.mode,
              selection.modelTier,
              name,
              personaId,
            )
            if (!created) return false
            if (mode === "window") await onReplaceDetachedTarget?.(created)
            return true
          } finally {
            setCreatingConversation(false)
          }
        }}
        onCreateTerminal={async ({ selection }) =>
          startClaudeCodeTerminal({ id: session.projectId, selection })}
      />
      </div>
      <AgentSharePreviewDialog share={share} target={target} />
    </AgentWorkspaceShell>
    </AgentShareSelectionContext.Provider>
  )
}

function trackDirectAgentSend(input: DirectSendTrackInput): void {
  track({
    component: "agent",
    name: input.name,
    action: "submit",
    eventKey: input.name,
    metadata: {
      boundary: input.boundary,
      contentLength: input.content.length,
      ...(input.commandName ? { commandName: input.commandName } : {}),
      projectId: input.target.projectId,
      conversationId: input.target.conversationId,
      sessionKey: redactSessionKey(input.target.sessionKey),
      sending: input.sending,
    },
  })
}

function slashCommandName(content: string): string {
  const [commandName] = content.trim().split(/\s+/, 1)
  return commandName?.startsWith("/") ? commandName : "unknown"
}

function errorDiagnostic(error: unknown): { readonly errorName: string; readonly errorLength: number } {
  const message = error instanceof Error ? error.message : String(error)
  return {
    errorName: error instanceof Error ? error.name : typeof error,
    errorLength: message.length,
  }
}

function canUseManagedKnowledgeBase(project: SynapseProjectConfig | undefined): boolean {
  const knowledgeBase = project?.capabilities?.knowledgeBase
  return knowledgeBase?.enabled === true
    && knowledgeBase.managed === true
    && typeof knowledgeBase.runtimeId === "string"
}

function isUserQuestionPending(item: SynapseAgentPendingPermission): boolean {
  return item.toolName === "AskUserQuestion"
}

function isToolPermission(item: SynapseAgentPendingPermission): boolean {
  return !isUserQuestionPending(item)
}

export { AgentConversationWorkspace }
