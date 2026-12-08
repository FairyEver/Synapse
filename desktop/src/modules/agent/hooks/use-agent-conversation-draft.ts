import { useCallback, useEffect, useSyncExternalStore } from "react"

import { createRendererLogger } from "@/app-shell/logging"
import { getSynapseBridge } from "@/lib/electron-bridge"
import type { AgentConversationTarget } from "@/types/agent-conversation-window"
import type { SynapseAgentConversationDraftSnapshot } from "@/types/bridge"
import type { AgentDraftAttachment } from "../attachments"
import { createDraftScopeId } from "../draft-scope"

const SAVE_DEBOUNCE_MS = 300
const MAX_CACHED_DRAFTS = 64
const logger = createRendererLogger("agent.draft")

type DraftState = {
  readonly text: string
  readonly draftScopeId: string
  readonly attachments: readonly AgentDraftAttachment[]
  readonly ready: boolean
  /** 只在采用磁盘上的新内容时递增，供调用方重建依赖附件初始值的输入区。 */
  readonly revision: number
}

type DraftEntry = {
  readonly key: string
  readonly target: AgentConversationTarget
  state: DraftState
  dirty: boolean
  lastPersistedFingerprint: string | null
  loadToken: number
  saveTimer: number | null
  saveChain: Promise<void>
  readonly listeners: Set<() => void>
  lastAccess: number
}

const entries = new Map<string, DraftEntry>()
let globalFlushInstalled = false

export function useAgentConversationDraft(target: AgentConversationTarget): {
  readonly ready: boolean
  readonly text: string
  readonly draftScopeId: string
  readonly attachments: readonly AgentDraftAttachment[]
  readonly revision: number
  readonly setText: (value: string, options?: { readonly persist?: boolean }) => void
  readonly setAttachments: (
    attachments: readonly AgentDraftAttachment[],
    draftScopeId: string,
  ) => void
  readonly flush: () => Promise<void>
} {
  const entry = getOrCreateEntry(target)
  const subscribe = useCallback((listener: () => void) => {
    entry.listeners.add(listener)
    return () => {
      entry.listeners.delete(listener)
    }
  }, [entry])
  const getSnapshot = useCallback(() => entry.state, [entry])
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    installGlobalFlush()
    const token = entry.loadToken + 1
    entry.loadToken = token
    const refreshing = entry.state.ready
    const load = async () => {
      const api = getSynapseBridge()?.agent
      const getDraft = api?.getConversationDraft
      if (!getDraft) {
        if (!refreshing) finishLoad(entry, token, null)
        return
      }
      try {
        const snapshot = await getDraft({ ...entry.target })
        if (refreshing) applyRefresh(entry, token, snapshot)
        else finishLoad(entry, token, snapshot)
      } catch (error) {
        logger.warn("Agent conversation draft load failed.", {
          boundary: "renderer.agent.draft.load",
          projectId: entry.target.projectId,
          conversationId: entry.target.conversationId,
          errorName: error instanceof Error ? error.name : typeof error,
        })
        if (!refreshing) finishLoad(entry, token, null)
      }
    }
    void load()
  }, [entry])

  useEffect(() => () => {
    void persistEntry(entry)
  }, [entry])

  const setText = useCallback((value: string, options?: { readonly persist?: boolean }) => {
    if (entry.state.text !== value) {
      setState(entry, { ...entry.state, text: value })
      entry.dirty = true
    }
    if (options?.persist === false) {
      if (entry.saveTimer !== null) {
        window.clearTimeout(entry.saveTimer)
        entry.saveTimer = null
      }
      return
    }
    scheduleSave(entry)
  }, [entry])

  const setAttachments = useCallback((
    attachments: readonly AgentDraftAttachment[],
    draftScopeId: string,
  ) => {
    if (sameAttachmentIds(entry.state.attachments, attachments) && entry.state.draftScopeId === draftScopeId) {
      return
    }
    setState(entry, {
      ...entry.state,
      attachments: [...attachments],
      draftScopeId,
    })
    entry.dirty = true
    scheduleSave(entry)
  }, [entry])

  const flush = useCallback(async () => persistEntry(entry), [entry])

  return {
    ready: state.ready,
    text: state.text,
    draftScopeId: state.draftScopeId,
    attachments: state.attachments,
    revision: state.revision,
    setText,
    setAttachments,
    flush,
  }
}

export function resetAgentConversationDraftCacheForTests(): void {
  for (const entry of entries.values()) {
    if (entry.saveTimer !== null) window.clearTimeout(entry.saveTimer)
  }
  entries.clear()
}

function draftKey(target: AgentConversationTarget): string {
  return [target.projectId, target.conversationId, target.sessionKey].map((part) => encodeURIComponent(part)).join("|")
}

function getOrCreateEntry(target: AgentConversationTarget): DraftEntry {
  const key = draftKey(target)
  let entry = entries.get(key)
  if (!entry) {
    entry = {
      key,
      target: { ...target },
      state: {
        text: "",
        draftScopeId: createDraftScopeId(),
        attachments: [],
        ready: false,
        revision: 0,
      },
      dirty: false,
      lastPersistedFingerprint: null,
      loadToken: 0,
      saveTimer: null,
      saveChain: Promise.resolve(),
      listeners: new Set(),
      lastAccess: Date.now(),
    }
    entries.set(key, entry)
    pruneEntries()
  }
  entry.lastAccess = Date.now()
  return entry
}

function pruneEntries(): void {
  if (entries.size <= MAX_CACHED_DRAFTS) return
  const removable = [...entries.values()]
    .filter((entry) => entry.listeners.size === 0 && !entry.dirty && entry.saveTimer === null)
    .sort((left, right) => left.lastAccess - right.lastAccess)
  for (const entry of removable) {
    if (entries.size <= MAX_CACHED_DRAFTS) break
    entries.delete(entry.key)
  }
}

function setState(entry: DraftEntry, next: DraftState): void {
  entry.state = next
  for (const listener of entry.listeners) listener()
}

function finishLoad(
  entry: DraftEntry,
  token: number,
  snapshot: SynapseAgentConversationDraftSnapshot | null,
): void {
  if (token !== entry.loadToken || entry.state.ready) return
  if (entry.dirty) {
    setState(entry, { ...entry.state, ready: true })
    scheduleSave(entry)
    return
  }
  setState(entry, {
    text: snapshot?.text ?? "",
    draftScopeId: snapshot?.draftScopeId ?? entry.state.draftScopeId,
    attachments: snapshot?.attachments ?? [],
    ready: true,
    revision: entry.state.revision,
  })
  entry.lastPersistedFingerprint = fingerprintOf(entry.state)
}

function applyRefresh(
  entry: DraftEntry,
  token: number,
  snapshot: SynapseAgentConversationDraftSnapshot,
): void {
  // 另一个窗口（例如独立会话窗口）可能已经改过草稿；没有本地未保存修改时才采用磁盘内容。
  if (token !== entry.loadToken || entry.dirty) return
  const next: DraftState = {
    text: snapshot.text,
    draftScopeId: snapshot.draftScopeId ?? entry.state.draftScopeId,
    attachments: snapshot.attachments,
    ready: true,
    revision: entry.state.revision + 1,
  }
  const fingerprint = fingerprintOf(next)
  if (fingerprint === fingerprintOf(entry.state)) return
  setState(entry, next)
  entry.lastPersistedFingerprint = fingerprint
}

function scheduleSave(entry: DraftEntry): void {
  if (entry.saveTimer !== null) window.clearTimeout(entry.saveTimer)
  entry.saveTimer = window.setTimeout(() => {
    entry.saveTimer = null
    void persistEntry(entry)
  }, SAVE_DEBOUNCE_MS)
}

function persistEntry(entry: DraftEntry): Promise<void> {
  if (entry.saveTimer !== null) {
    window.clearTimeout(entry.saveTimer)
    entry.saveTimer = null
  }
  const run = entry.saveChain.then(async () => {
    const state = entry.state
    // 还没读到磁盘上的草稿时不能写：否则切换会话或 StrictMode 的提前卸载会用空内容覆盖它。
    if (!state.ready) return
    const fingerprint = fingerprintOf(state)
    if (fingerprint === entry.lastPersistedFingerprint) return
    const saveDraft = getSynapseBridge()?.agent?.saveConversationDraft
    if (!saveDraft) return
    try {
      const result = await saveDraft({
        ...entry.target,
        text: state.text,
        draftScopeId: state.draftScopeId,
        attachmentIds: state.attachments.map((attachment) => attachment.attachmentId),
        clientUpdatedAt: new Date().toISOString(),
      })
      if (!result.persisted) return
      entry.lastPersistedFingerprint = fingerprint
      if (fingerprintOf(entry.state) === fingerprint) entry.dirty = false
    } catch (error) {
      logger.warn("Agent conversation draft save failed.", {
        boundary: "renderer.agent.draft.save",
        projectId: entry.target.projectId,
        conversationId: entry.target.conversationId,
        errorName: error instanceof Error ? error.name : typeof error,
      })
    }
  })
  entry.saveChain = run.catch(() => undefined)
  return run
}

function fingerprintOf(state: DraftState): string {
  return JSON.stringify([state.text, state.draftScopeId, state.attachments.map((attachment) => attachment.attachmentId)])
}

function sameAttachmentIds(
  left: readonly AgentDraftAttachment[],
  right: readonly AgentDraftAttachment[],
): boolean {
  if (left.length !== right.length) return false
  return left.every((attachment, index) => attachment.attachmentId === right[index]?.attachmentId)
}

function installGlobalFlush(): void {
  if (globalFlushInstalled || typeof window === "undefined") return
  globalFlushInstalled = true
  const flushAll = () => {
    for (const entry of entries.values()) void persistEntry(entry)
  }
  window.addEventListener("pagehide", flushAll)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushAll()
  })
}