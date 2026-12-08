/**
 * @vitest-environment jsdom
 */
import { act, useEffect } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { AgentAttachmentRef } from "@/types/agent-attachment"
import type { AgentConversationTarget } from "@/types/agent-conversation-window"
import {
  resetAgentConversationDraftCacheForTests,
  useAgentConversationDraft,
} from "../use-agent-conversation-draft"

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const target: AgentConversationTarget = {
  projectId: "project-1",
  conversationId: "conversation-1",
  sessionKey: "local:renderer",
}

const secondTarget: AgentConversationTarget = {
  projectId: "project-1",
  conversationId: "conversation-2",
  sessionKey: "local:conversation-2",
}

const imageAttachment: AgentAttachmentRef = {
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

let roots: Root[] = []
let getConversationDraft: ReturnType<typeof vi.fn>
let saveConversationDraft: ReturnType<typeof vi.fn>

beforeEach(() => {
  resetAgentConversationDraftCacheForTests()
  results.length = 0
  getConversationDraft = vi.fn(async () => ({
    text: "",
    draftScopeId: null,
    attachments: [],
    updatedAt: null,
  }))
  saveConversationDraft = vi.fn(async () => ({ persisted: true }))
  Object.defineProperty(window, "synapse", {
    configurable: true,
    writable: true,
    value: { agent: { getConversationDraft, saveConversationDraft } },
  })
})

afterEach(() => {
  for (const root of roots) {
    act(() => root.unmount())
  }
  roots = []
  document.body.innerHTML = ""
  delete (window as unknown as { synapse?: unknown }).synapse
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe("useAgentConversationDraft", () => {
  it("hydrates the persisted draft and attachments", async () => {
    getConversationDraft.mockResolvedValue({
      text: "恢复的内容",
      draftScopeId: "scope-restored",
      attachments: [imageAttachment],
      updatedAt: "2026-12-08T00:00:00.000Z",
    })
    const { container, result } = renderProbe(target)
    await act(async () => {
      await Promise.resolve()
    })

    expect(result().ready).toBe(true)
    expect(result().text).toBe("恢复的内容")
    expect(result().draftScopeId).toBe("scope-restored")
    expect(result().attachments.map((attachment) => attachment.attachmentId)).toEqual(["attachment-1"])
    expect(container.textContent).toContain("恢复的内容")
  })

  it("keeps a warm draft when switching away and back", async () => {
    getConversationDraft.mockResolvedValue({
      text: "原始内容",
      draftScopeId: "scope-1",
      attachments: [],
      updatedAt: "2026-12-08T00:00:00.000Z",
    })
    const { root } = renderProbe(target)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      root.render(<Probe target={secondTarget} />)
      await Promise.resolve()
    })
    expect(getConversationDraft).toHaveBeenCalledTimes(2)

    await act(async () => {
      root.render(<Probe target={target} />)
      await Promise.resolve()
    })
    expect(getConversationDraft).toHaveBeenCalledTimes(3)
    expect(latestResult()?.text).toBe("原始内容")
  })

  it("adopts newer content saved by another window when remounting", async () => {
    getConversationDraft.mockResolvedValueOnce({
      text: "主窗口内容",
      draftScopeId: "scope-1",
      attachments: [],
      updatedAt: "2026-12-08T00:00:00.000Z",
    })
    const { root } = renderProbe(target)
    await act(async () => {
      await Promise.resolve()
    })

    getConversationDraft.mockResolvedValue({
      text: "独立窗口改过的内容",
      draftScopeId: "scope-1",
      attachments: [],
      updatedAt: "2026-12-08T00:00:05.000Z",
    })
    await act(async () => {
      root.render(<Probe target={secondTarget} />)
      await Promise.resolve()
    })
    await act(async () => {
      root.render(<Probe target={target} />)
      await Promise.resolve()
    })

    expect(latestResult()?.text).toBe("独立窗口改过的内容")
  })

  it("saves edits after the debounce", async () => {
    vi.useFakeTimers()
    const { root } = renderProbe(target)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      root.render(<Probe target={target} action="type" />)
      await Promise.resolve()
    })
    expect(saveConversationDraft).not.toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(300)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(saveConversationDraft).toHaveBeenCalledWith(expect.objectContaining({
      ...target,
      text: "typed",
    }))
  })

  it("flushes immediately when asked", async () => {
    const { root } = renderProbe(target)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      root.render(<Probe target={target} action="type" />)
      await Promise.resolve()
    })
    await act(async () => {
      root.render(<Probe target={target} action="flush" />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(saveConversationDraft).toHaveBeenCalledWith(expect.objectContaining({ text: "typed" }))
  })

  it("does not save an empty draft before the stored draft has loaded", async () => {
    getConversationDraft.mockReturnValue(new Promise(() => undefined))
    const { root } = renderProbe(target)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      root.render(<Probe target={secondTarget} />)
      await Promise.resolve()
    })

    expect(saveConversationDraft).not.toHaveBeenCalled()
  })

  it("becomes ready even when the bridge has no draft methods", async () => {
    Object.defineProperty(window, "synapse", {
      configurable: true,
      writable: true,
      value: { agent: {} },
    })
    const { result } = renderProbe(target)
    await act(async () => {
      await Promise.resolve()
    })
    expect(result().ready).toBe(true)
    expect(result().text).toBe("")
  })
})

type ProbeResult = {
  readonly ready: boolean
  readonly text: string
  readonly draftScopeId: string
  readonly attachments: readonly AgentAttachmentRef[]
  readonly setText: (value: string, options?: { readonly persist?: boolean }) => void
  readonly flush: () => Promise<void>
}

const results: ProbeResult[] = []

function latestResult(): ProbeResult | undefined {
  return results.at(-1)
}

function renderProbe(
  probeTarget: AgentConversationTarget,
  options: { readonly action?: "type" | "flush" } = {},
): { readonly container: HTMLElement; readonly root: Root; readonly result: () => ProbeResult } {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  roots.push(root)
  act(() => {
    root.render(<Probe target={probeTarget} action={options.action} />)
  })
  return { container, root, result: () => latestResult() as ProbeResult }
}

function Probe({
  target: probeTarget,
  action,
}: {
  readonly target: AgentConversationTarget
  readonly action?: "type" | "flush"
}) {
  const draft = useAgentConversationDraft(probeTarget)
  results.push(draft)
  const { setText, flush } = draft
  useEffect(() => {
    if (action === "type") setText("typed")
    if (action === "flush") void flush()
  }, [action, flush, setText])
  return (
    <div>
      <span>{draft.ready ? "ready" : "loading"}</span>
      <span>{draft.text}</span>
      <span>{draft.attachments.map((attachment) => attachment.name).join(",")}</span>
    </div>
  )
}