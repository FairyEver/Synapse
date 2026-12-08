/**
 * @vitest-environment jsdom
 */
import { act, type ComponentProps, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type Ref, useRef, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AgentComposer as AgentComposerImpl } from "../components/agent-composer"
import type { AgentDraftAttachment } from "../attachments"
import { getPermissionModeCapability } from "../permission-mode-capability"
import { MicrophonePermissionError } from "@/modules/voice/microphone-capture"
import {
  WORKSPACE_FILE_TREE_DRAG_TYPE,
  writeWorkspaceFileTreeDrag,
} from "@/lib/workspace-file-tree-drag"

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as typeof globalThis & { ResizeObserver: typeof ResizeObserver }).ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.defineProperty(URL, "createObjectURL", {
  configurable: true,
  value: vi.fn(() => "blob:agent-composer-image"),
})
Object.defineProperty(URL, "revokeObjectURL", {
  configurable: true,
  value: vi.fn(),
})

const track = vi.hoisted(() => vi.fn())
const toast = vi.hoisted(() => vi.fn())

/**
 * 录音态要真的进得去：真 `VoiceSession` 要麦克风和 WebSocket，jsdom 里起不来。
 * 只换掉它，`useVoiceInput` 本身照跑 —— 录音态的判断和失败回退都在那一层。
 */
const voiceSession = vi.hoisted(() => ({
  events: null as null | {
    onTranscript: (transcript: { stable: string; unstable: string; combined: string }) => void
    onFailure: (failure: string) => void
  },
  startError: null as Error | null,
  confirmResult: "",
  finish: vi.fn<() => Promise<string>>(),
}))

vi.mock("@/modules/voice/voice-session", () => ({
  VoiceSession: {
    begin: vi.fn(async (events: typeof voiceSession.events) => {
      if (voiceSession.startError) throw voiceSession.startError
      voiceSession.events = events
      return {
        cancel: () => {},
        finish: () => voiceSession.finish(),
      }
    }),
  },
}))

const logger = vi.hoisted(() => ({
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}))

function AgentComposer(props: ComponentProps<typeof AgentComposerImpl>) {
  return <AgentComposerImpl projectId="project-1" {...props} />
}

beforeEach(() => {
  installShellBridge()
  voiceSession.events = null
  voiceSession.startError = null
  voiceSession.confirmResult = ""
  voiceSession.finish.mockReset().mockImplementation(async () => voiceSession.confirmResult)
})

vi.mock("@/lib/ui-tracking", () => ({
  extractLabel: () => "button",
  mergeRefs: (...refs: Array<Ref<HTMLElement> | undefined>) => (node: HTMLElement | null) => {
    for (const ref of refs) {
      if (typeof ref === "function") ref(node)
      else if (ref) ref.current = node
    }
  },
  track,
}))

vi.mock("sonner", () => ({
  toast,
}))

vi.mock("@/app-shell/logging", () => ({
  createRendererLogger: () => logger,
}))

let roots: Root[] = []

afterEach(() => {
  for (const root of roots) {
    act(() => {
      root.unmount()
    })
  }
  roots = []
  document.body.innerHTML = ""
  delete (window as unknown as { synapse?: unknown }).synapse
  vi.clearAllMocks()
})

describe("AgentComposer 语音输入", () => {
  async function renderVoiceComposer(options?: {
    readonly voiceAvailable?: boolean
    readonly draft?: string
    readonly onDraftChange?: (value: string) => void
    readonly onSubmit?: ComponentProps<typeof AgentComposerImpl>["onSubmit"]
  }) {
    installShellBridge(undefined, options)
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(
        <AgentComposer
          draft={options?.draft ?? ""}
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={options?.onDraftChange ?? vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={options?.onSubmit ?? ((event) => event.preventDefault())}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })
    return container
  }

  function buttonByAriaLabel(container: HTMLElement, label: string): HTMLButtonElement | null {
    return container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  }

  async function clickButton(button: HTMLButtonElement | null): Promise<void> {
    await act(async () => {
      button?.click()
      await Promise.resolve()
    })
  }

  /** 点麦克风进录音态。真 VoiceSession 要麦克风，这里由文件头的替身接管。 */
  async function startVoice(container: HTMLElement): Promise<void> {
    await clickButton(buttonByAriaLabel(container, "语音输入"))
  }

  function emitTranscript(stable: string, unstable: string): void {
    act(() => {
      voiceSession.events?.onTranscript({ stable, unstable, combined: `${stable}${unstable}` })
    })
  }

  it("凭据没配好时不显示麦克风入口", async () => {
    const container = await renderVoiceComposer({ voiceAvailable: false })
    expect(container.querySelector('button[aria-label="语音输入"]')).toBeNull()
  })

  it("凭据配好后才出现麦克风入口", async () => {
    const container = await renderVoiceComposer()
    expect(container.querySelector('button[aria-label="语音输入"]')).toBeTruthy()
  })

  it("麦克风入口在发送按钮左边", async () => {
    const container = await renderVoiceComposer()
    const mic = container.querySelector('button[aria-label="语音输入"]')
    const send = container.querySelector('button[aria-label="发送"]')
    expect(mic).toBeTruthy()
    expect(send).toBeTruthy()
    if (!mic || !send) throw new Error("Expected mic and send buttons")
    // compareDocumentPosition 返回 FOLLOWING(4) 表示 send 排在 mic 之后。
    expect(mic.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  /**
   * 录音落在输入区本体上，底栏整组换成 ✗ 和 ✓ —— 文件、快捷输入、跳过权限确认
   * 这几秒里一个也用不上。
   */
  it("录音时输入区换成展示节点，底栏只剩取消和确认", async () => {
    const container = await renderVoiceComposer()
    await startVoice(container)

    expect(container.querySelector("[data-voice-live]")).toBeTruthy()
    expect(container.querySelector(".agent-composer__input")).toBeNull()
    // 按前缀匹配：当前是哪个权限模式无所谓，录音期间这一组整个不该在。
    expect(container.querySelector('button[aria-label^="权限模式："]')).toBeNull()
    expect(buttonByAriaLabel(container, "语音输入")).toBeNull()
    expect(container.querySelector('button[aria-label="发送"]')).toBeNull()

    const cancel = buttonByAriaLabel(container, "取消语音输入")
    const confirm = buttonByAriaLabel(container, "完成语音输入")
    expect(cancel).toBeTruthy()
    expect(confirm).toBeTruthy()
    if (!cancel || !confirm) throw new Error("Expected voice actions")
    // PC 两个面一致：取消也在右侧，排在确认前面。
    expect(cancel.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("录音时先占位聆听中，出字后按定稿与未定稿分开显示", async () => {
    const container = await renderVoiceComposer()
    await startVoice(container)

    expect(container.querySelector("[data-voice-live]")?.textContent).toBe("聆听中")

    emitTranscript("跑一下 ", "pnpm dev")
    const live = container.querySelector("[data-voice-live]")
    expect(live?.textContent).toBe("跑一下 pnpm dev")
    // 未定稿的那半边单独包着一个次要色的节点。
    const unstable = live?.querySelector("span")
    expect(unstable?.textContent).toBe("pnpm dev")
    expect(unstable?.className).toContain("text-muted-foreground")
  })

  it("没出字时确定键置灰", async () => {
    const container = await renderVoiceComposer()
    await startVoice(container)

    expect(buttonByAriaLabel(container, "完成语音输入")?.disabled).toBe(true)

    emitTranscript("跑一下", "")
    expect(buttonByAriaLabel(container, "完成语音输入")?.disabled).toBe(false)
  })

  it("取消回到点麦克风之前的内容", async () => {
    const onDraftChange = vi.fn()
    const container = await renderVoiceComposer({ draft: "先跑测试", onDraftChange })
    await startVoice(container)
    emitTranscript("这半句不要", "")

    const cancel = buttonByAriaLabel(container, "取消语音输入")
    // 取消和确定在底栏那一排里，不是另外浮出来的一条。
    expect(cancel?.closest(".agent-composer-input-box__toolbar")).toBeTruthy()
    await clickButton(cancel)

    // 转写只在确认时才落进草稿，取消天然回滚 —— 已经打好的那半句一个字没动。
    expect(onDraftChange).not.toHaveBeenCalled()
    expect(container.querySelector("[data-voice-live]")).toBeNull()
    expect(container.querySelector(".agent-composer__input")).toBeTruthy()
  })

  it("确认留下原内容加转写，不自动发送", async () => {
    voiceSession.confirmResult = "再 git status 看看"
    const onDraftChange = vi.fn()
    const container = await renderVoiceComposer({ draft: "先跑测试", onDraftChange })
    await startVoice(container)
    emitTranscript("再 git status 看看", "")

    const confirm = buttonByAriaLabel(container, "完成语音输入")
    // 确认键就在发送键原来的位置上（底栏那一排的右端）。
    expect(confirm?.closest(".agent-composer-input-box__toolbar")).toBeTruthy()
    await clickButton(confirm)

    expect(onDraftChange).toHaveBeenCalledTimes(1)
    expect(onDraftChange).toHaveBeenCalledWith("先跑测试 再 git status 看看")
    expect(container.querySelector("[data-voice-live]")).toBeNull()
  })

  it("录音中按回车收尾后提交完整草稿，并恢复输入焦点", async () => {
    voiceSession.confirmResult = "把日志拉出来"
    const onDraftChange = vi.fn()
    const onSubmit = vi.fn<ComponentProps<typeof AgentComposerImpl>["onSubmit"]>((event) => event.preventDefault())
    const container = await renderVoiceComposer({ draft: "先看代码", onDraftChange, onSubmit })
    await startVoice(container)
    emitTranscript("把日志拉出来", "")

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      await Promise.resolve()
    })

    expect(onDraftChange).toHaveBeenCalledWith("先看代码 把日志拉出来")
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0]).toEqual([expect.anything(), [], expect.any(Function), "先看代码 把日志拉出来"])
    expect(container.querySelector("[data-voice-live]")).toBeNull()
    expect(document.activeElement).toBe(container.querySelector("textarea"))
  })

  it("收尾期间多次回车和点击完成只发送最终识别结果一次", async () => {
    let finish!: (text: string) => void
    voiceSession.finish.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const onSubmit = vi.fn<ComponentProps<typeof AgentComposerImpl>["onSubmit"]>((event) => event.preventDefault())
    const container = await renderVoiceComposer({ onSubmit })
    await startVoice(container)
    emitTranscript("", "草稿")
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }))
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    await clickButton(buttonByAriaLabel(container, "完成语音输入"))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(voiceSession.finish).toHaveBeenCalledTimes(1)
    await act(async () => { finish("最终结果") })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0]?.[3]).toBe("最终结果")
    expect(container.querySelector("[data-voice-live]")).toBeNull()
    expect(document.activeElement).toBe(container.querySelector("textarea"))
  })

  it("尚未出字也能按回车结束，空识别不发送已有草稿", async () => {
    const onSubmit = vi.fn<ComponentProps<typeof AgentComposerImpl>["onSubmit"]>((event) => event.preventDefault())
    const onDraftChange = vi.fn()
    const container = await renderVoiceComposer({ draft: "原草稿", onSubmit, onDraftChange })
    await startVoice(container)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    expect(voiceSession.finish).toHaveBeenCalledTimes(1)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(onDraftChange).not.toHaveBeenCalled()
    expect(container.querySelector("[data-voice-live]")).toBeNull()
    expect(document.activeElement).toBe(container.querySelector("textarea"))
  })

  it("收尾期间取消后不发送迟到的识别结果", async () => {
    let finish!: (text: string) => void
    voiceSession.finish.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const onSubmit = vi.fn<ComponentProps<typeof AgentComposerImpl>["onSubmit"]>((event) => event.preventDefault())
    const container = await renderVoiceComposer({ onSubmit })
    await startVoice(container)
    emitTranscript("文本", "")
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    await clickButton(buttonByAriaLabel(container, "取消语音输入"))
    await act(async () => { finish("迟到的结果") })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(container.querySelector("[data-voice-live]")).toBeNull()
  })

  /**
   * 权限被拒时录音根本没起来、phase 回到 idle：旧实现只按 phase 渲染，界面上
   * 什么都不会发生。失败提示现在落在常驻的输入区上。
   */
  it("麦克风起不来时输入区说明是哪种情况，取消后回到普通输入态", async () => {
    voiceSession.startError = new MicrophonePermissionError()
    const container = await renderVoiceComposer()
    await startVoice(container)

    expect(container.querySelector(".agent-composer__input")).toBeNull()
    expect(container.querySelector("[data-voice-live]")?.textContent).toBe("麦克风权限未开启")
    const retry = buttonByAriaLabel(container, "重试语音输入")
    expect(retry).toBeTruthy()
    // 要去系统设置里解决，原地再点一次不会变。
    expect(retry?.disabled).toBe(true)

    await clickButton(buttonByAriaLabel(container, "取消语音输入"))

    expect(container.querySelector("[data-voice-live]")).toBeNull()
    expect(container.querySelector(".agent-composer__input")).toBeTruthy()
  })
})

describe("AgentComposer", () => {
  it("does not transfer send-button focus to the stop action while a turn starts", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    const renderComposer = (sending: boolean) => (
      <AgentComposer
        draft={sending ? "" : "run"}
        disabled={false}
        canSend={!sending}
        sending={sending}
        cancelPhase="idle"
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={(event) => event.preventDefault()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />
    )

    await act(async () => {
      root.render(renderComposer(false))
    })
    const sendButton = container.querySelector<HTMLButtonElement>('button[aria-label="发送"]')
    expect(sendButton).toBeTruthy()
    if (!sendButton) throw new Error("Expected send button")
    sendButton.focus()
    expect(document.activeElement).toBe(sendButton)

    await act(async () => {
      root.render(renderComposer(true))
    })

    expect(document.activeElement).not.toBe(
      container.querySelector<HTMLButtonElement>('button[aria-label="停止"]'),
    )
  })

  it("focuses the textarea when the conversation focus key changes", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    const renderComposer = (focusInputKey: string) => (
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        focusInputKey={focusInputKey}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />
    )

    await act(async () => {
      root.render(renderComposer("project-1:conversation-1"))
    })
    await act(async () => {
      await wait(0)
    })
    const textarea = container.querySelector("textarea")
    expect(document.activeElement).toBe(textarea)

    const outsideButton = document.createElement("button")
    document.body.appendChild(outsideButton)
    outsideButton.focus()
    expect(document.activeElement).toBe(outsideButton)

    await act(async () => {
      root.render(renderComposer("project-1:conversation-2"))
    })
    await act(async () => {
      await wait(0)
    })
    expect(document.activeElement).toBe(textarea)
  })

  it("keeps draft attachments staged when the conversation focus key changes", async () => {
    let attachmentSequence = 0
    const chooseAttachments = vi.fn(async (_input: { readonly draftScopeId: string }) => {
      attachmentSequence += 1
      return {
        attachments: [{
          sourceIndex: 0,
          ref: {
            version: 2 as const,
            attachmentId: `conversation-file-${attachmentSequence}`,
            kind: "file" as const,
            name: `conversation-${attachmentSequence}.txt`,
            byteSize: attachmentSequence,
            sha256: String(attachmentSequence).repeat(64),
          },
        }],
        rejectedCount: 0,
      }
    })
    installShellBridge(undefined, { chooseAttachments })
    const releaseAttachments = (window as unknown as {
      synapse: { agent: { releaseAttachments: ReturnType<typeof vi.fn> } }
    }).synapse.agent.releaseAttachments
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    const renderComposer = (
      focusInputKey: string,
      restored?: {
        readonly attachments: readonly {
          readonly version: 2
          readonly attachmentId: string
          readonly kind: "file"
          readonly name: string
          readonly byteSize: number
          readonly sha256: string
        }[]
        readonly draftScopeId: string
      },
    ) => (
      <AgentComposer
        key={focusInputKey}
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        focusInputKey={focusInputKey}
        initialAttachments={restored?.attachments}
        initialDraftScopeId={restored?.draftScopeId}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />
    )

    await act(async () => {
      root.render(renderComposer("project-1:conversation-1:local"))
    })
    openAttachmentMenu(container)
    await act(async () => {
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent?.trim() === "附加文件")
        ?.click()
      await wait(20)
    })
    const firstDraftScopeId = chooseAttachments.mock.calls[0]?.[0].draftScopeId
    expect(container.textContent).toContain("conversation-1.txt")

    await act(async () => {
      root.render(renderComposer("project-1:conversation-2:local", {
        draftScopeId: firstDraftScopeId,
        attachments: [{
          version: 2 as const,
          attachmentId: "conversation-file-1",
          kind: "file" as const,
          name: "conversation-1.txt",
          byteSize: 1,
          sha256: "1".repeat(64),
        }],
      }))
      await wait(0)
    })

    expect(container.textContent).toContain("conversation-1.txt")
    expect(releaseAttachments).not.toHaveBeenCalled()

    openAttachmentMenu(container)
    await act(async () => {
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent?.trim() === "附加文件")
        ?.click()
      await wait(20)
    })
    expect(chooseAttachments.mock.calls[1]?.[0].draftScopeId).toBe(firstDraftScopeId)
  })

  it("requires a new session when switching a non-bypass conversation to bypassPermissions", () => {
    expect(getPermissionModeCapability({
      currentMode: "default",
      targetMode: "bypassPermissions",
    })).toBe("requiresNewSession")
  })

  it("treats selecting the current bypassPermissions mode as current", () => {
    expect(getPermissionModeCapability({
      currentMode: "bypassPermissions",
      targetMode: "bypassPermissions",
    })).toBe("current")
  })

  it("keeps auto as confirmable", () => {
    expect(getPermissionModeCapability({
      currentMode: "default",
      targetMode: "auto",
    })).toBe("confirmable")
  })

  it("renders a Claude-style input box with an icon-only send button", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft="你好"
        disabled={false}
        canSend={true}
        sending={false}
        cancelPhase="idle"
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    expect(html).toContain("agent-composer")
    expect(html).toContain("agent-composer-input-box")
    expect(html).toContain("agent-composer-input-box__editor")
    expect(html).toContain("agent-composer-input-box__toolbar")
    expect(html).toContain("agent-composer__input")
    expect(html).toContain("agent-composer__send")
    expect(html).toContain("agent-composer__permission-trigger")
    expect(html).toContain("按需询问")
    expect(html).toContain("lucide-chevron-down")
    expect(html).toContain('aria-label="发送"')
    expect(html).toContain('aria-label="添加附件"')
    expect(html).toContain("lucide-plus")
    expect(html).toContain('placeholder="输入消息"')
    expect(html).toContain("你好")
    expect(html).not.toContain(">发送</button>")
    expect(html).not.toContain("lucide-shield-check")
  })

  it("opens the attachment menu from the leftmost toolbar action and adds selected folders", async () => {
    const chooseAttachments = vi.fn(async () => ({
      attachments: [{
        sourceIndex: 0,
        ref: {
          version: 2 as const,
          attachmentId: "directory-1",
          kind: "directory" as const,
          path: "/Users/liyang/Downloads/materials",
          name: "materials",
          byteSize: 0,
        },
      }],
      rejectedCount: 0,
    }))
    installShellBridge(undefined, { chooseAttachments })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          quickInputs={[quickInputItem("quick-1", "检查变更")]}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const toolbar = container.querySelector(".agent-composer-input-box__toolbar")
    const leadingActions = toolbar?.querySelector('[role="group"][aria-label="输入工具"]')
    const attachmentTrigger = toolbar?.querySelector<HTMLButtonElement>('button[aria-label="添加附件"]')
    const quickInputTrigger = toolbar?.querySelector<HTMLButtonElement>('button[aria-label="快捷输入"]')
    expect(leadingActions?.classList.contains("gap-0")).toBe(true)
    expect(attachmentTrigger).toBeTruthy()
    expect(quickInputTrigger).toBeTruthy()
    expect(attachmentTrigger?.classList.contains("-mr-1")).toBe(false)
    expect(attachmentTrigger!.compareDocumentPosition(quickInputTrigger!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    openAttachmentMenu(container)
    const attachmentItems = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(attachmentItems.some((item) => item.textContent?.trim() === "附加文件")).toBe(true)
    const folderItem = attachmentItems
      .find((item) => item.textContent?.includes("附加文件夹"))
    expect(folderItem).toBeTruthy()
    await act(async () => {
      folderItem?.click()
      await wait(20)
    })

    expect(chooseAttachments).toHaveBeenCalledWith(expect.objectContaining({
      projectId: "project-1",
      kind: "directory",
      draftScopeId: expect.any(String),
    }))
    expect(container.textContent).toContain("materials")
    expect(container.textContent).toContain("文件夹")
    expect(container.innerHTML).not.toContain("/Users/liyang/Downloads/materials")
    expect(container.querySelector("textarea")).toBe(document.activeElement)
  })

  it("ignores and releases a file selected twice in the same draft", async () => {
    let sequence = 0
    const chooseAttachments = vi.fn(async () => {
      sequence += 1
      return {
        attachments: [{
          sourceIndex: 0,
          ref: {
            version: 2 as const,
            attachmentId: `duplicate-${sequence}`,
            kind: "file" as const,
            name: "brief.md",
            byteSize: 7,
            mimeType: "text/markdown",
            sha256: "a".repeat(64),
          },
        }],
        rejectedCount: 0,
      }
    })
    installShellBridge(undefined, { chooseAttachments })
    const releaseAttachments = (window as unknown as {
      synapse: { agent: { releaseAttachments: ReturnType<typeof vi.fn> } }
    }).synapse.agent.releaseAttachments
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    for (let index = 0; index < 2; index += 1) {
      openAttachmentMenu(container)
      const fileItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent?.trim() === "附加文件")
      await act(async () => {
        fileItem?.click()
        await wait(20)
      })
    }

    expect(container.querySelectorAll('button[aria-label="删除附件 brief.md"]')).toHaveLength(1)
    expect(releaseAttachments).toHaveBeenCalledWith(expect.objectContaining({
      attachmentIds: ["duplicate-2"],
    }))
  })

  it("ignores a directory staging identity selected twice without releasing it", async () => {
    const chooseAttachments = vi.fn(async () => ({
      attachments: [{
        sourceIndex: 0,
        ref: {
          version: 2 as const,
          attachmentId: "directory-1",
          kind: "directory" as const,
          name: "materials",
          byteSize: 0,
        },
      }],
      rejectedCount: 0,
    }))
    installShellBridge(undefined, { chooseAttachments })
    const releaseAttachments = (window as unknown as {
      synapse: { agent: { releaseAttachments: ReturnType<typeof vi.fn> } }
    }).synapse.agent.releaseAttachments
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    for (let index = 0; index < 2; index += 1) {
      openAttachmentMenu(container)
      const folderItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent?.includes("附加文件夹"))
      await act(async () => {
        folderItem?.click()
        await wait(20)
      })
    }

    expect(container.querySelectorAll('button[aria-label="删除附件 materials"]')).toHaveLength(1)
    expect(releaseAttachments).not.toHaveBeenCalled()
  })

  it("returns focus to the composer after removing an attachment", async () => {
    installShellBridge(undefined, {
      chooseAttachments: vi.fn(async () => ({
        attachments: [{
          sourceIndex: 0,
          ref: {
            version: 2 as const,
            attachmentId: "directory-1",
            kind: "directory" as const,
            name: "materials",
            byteSize: 0,
          },
        }],
        rejectedCount: 0,
      })),
    })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    openAttachmentMenu(container)
    await act(async () => {
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent?.trim() === "附加文件夹")
        ?.click()
      await wait(20)
    })
    const removeButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="删除附件 materials"]',
    )
    removeButton?.focus()
    expect(document.activeElement).toBe(removeButton)

    await act(async () => {
      removeButton?.click()
      await wait(0)
    })

    expect(document.activeElement).toBe(container.querySelector("textarea"))
  })

  it("rotates the draft attachment scope after a submitted attachment batch is accepted", async () => {
    let attachmentSequence = 0
    const chooseAttachments = vi.fn(async (_request: { readonly draftScopeId: string }) => {
      attachmentSequence += 1
      return {
        attachments: [{
          sourceIndex: 0,
          ref: {
            version: 2 as const,
            attachmentId: `file-${attachmentSequence}`,
            kind: "file" as const,
            name: `file-${attachmentSequence}.txt`,
            byteSize: attachmentSequence,
            sha256: String(attachmentSequence).repeat(64),
          },
        }],
        rejectedCount: 0,
      }
    })
    installShellBridge(undefined, { chooseAttachments })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft="发送附件"
          disabled={false}
          canSend={true}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={(_event, _attachments, acceptAttachments) => {
            acceptAttachments().complete?.()
          }}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    openAttachmentMenu(container)
    await act(async () => {
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent?.trim() === "附加文件")
        ?.click()
      await wait(20)
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="发送"]')?.click()
      await wait(0)
    })
    openAttachmentMenu(container)
    await act(async () => {
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent?.trim() === "附加文件")
        ?.click()
      await wait(20)
    })

    expect(chooseAttachments).toHaveBeenCalledTimes(2)
    expect(chooseAttachments.mock.calls[0]?.[0].draftScopeId).not.toBe(
      chooseAttachments.mock.calls[1]?.[0].draftScopeId,
    )
  })

  it("does not render a persona selector in the composer", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    expect(html).not.toContain("agent-composer__persona-trigger")
    expect(html).not.toContain("智能体：")
  })

  it("does not render the jump-to-bottom pill unless there are unread messages", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        showJumpToBottom={false}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    expect(html).not.toContain("↓ 新消息")
    expect(html).not.toContain("跳到最新消息")
  })

  it("renders the jump-to-bottom pill at the composer top-right", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        showJumpToBottom
        onJumpToBottom={vi.fn()}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    expect(html).toContain("↓ 新消息")
    expect(html).toContain('aria-label="跳到最新消息"')
    expect(html).toContain("-top-11")
    expect(html).toContain("right-0")
  })

  it("renders the idle jump-to-bottom icon centered above the composer", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        showIdleJumpToBottom
        onJumpToBottom={vi.fn()}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    expect(html).toContain('aria-label="滚动到底部"')
    expect(html).toContain("absolute -top-11 left-1/2")
    expect(html).toContain("-translate-x-1/2")
    expect(html).not.toContain("↓ 新消息")
  })

  it("keeps the unread jump button ahead of the idle jump icon", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        showJumpToBottom
        showIdleJumpToBottom
        onJumpToBottom={vi.fn()}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    expect(html).toContain("↓ 新消息")
    expect(html).toContain('aria-label="跳到最新消息"')
    expect(html).not.toContain('aria-label="滚动到底部"')
  })

  it("renders the one-hour context cache reminder inside the input box", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        showConversationRolloverPrompt
        onStartNewConversation={vi.fn()}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    const promptIndex = html.indexOf("已空闲较久，继续对话可能无法命中缓存")
    const inputBoxIndex = html.indexOf("agent-composer-input-box")
    const noticeIndex = html.indexOf("agent-composer-input-box__notice")
    const editorIndex = html.indexOf("agent-composer-input-box__editor")

    expect(promptIndex).toBeGreaterThan(-1)
    expect(inputBoxIndex).toBeGreaterThan(-1)
    expect(noticeIndex).toBeGreaterThan(inputBoxIndex)
    expect(editorIndex).toBeGreaterThan(-1)
    expect(promptIndex).toBeGreaterThan(noticeIndex)
    expect(editorIndex).toBeGreaterThan(promptIndex)
    expect(html).toContain("agent-composer-input-box__notice flex min-w-0 justify-center bg-muted/50")
    expect(html).toContain('aria-label="新建对话"')
    expect(html).toContain(">新建对话</button>")
    expect(html).not.toContain("继续当前对话可能按完整上下文计费")
    expect(html).not.toContain("继续会按完整上下文计费")
    expect(html).not.toContain("这个对话已经很长")
    expect(html).not.toContain("开始新对话")
  })

  it("keeps the one-hour reminder after the jump button and within the input box", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        showJumpToBottom
        showConversationRolloverPrompt
        onJumpToBottom={vi.fn()}
        onStartNewConversation={vi.fn()}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    const jumpIndex = html.indexOf("跳到最新消息")
    const promptIndex = html.indexOf("已空闲较久，继续对话可能无法命中缓存")
    const inputBoxIndex = html.indexOf("agent-composer-input-box")

    expect(jumpIndex).toBeGreaterThan(-1)
    expect(inputBoxIndex).toBeGreaterThan(jumpIndex)
    expect(promptIndex).toBeGreaterThan(inputBoxIndex)
  })

  it("orders notice, pending messages, attachments, and editor as separate regions", async () => {
    installShellBridge()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={true}
          cancelPhase="idle"
          showConversationRolloverPrompt
          pendingMessages={[{
            id: "pending-1",
            target: {
              projectId: "project-1",
              conversationId: "conversation-1",
              sessionKey: "local:renderer",
            },
            content: "待发送内容",
            createdAt: "2026-08-04T08:00:00.000Z",
            status: "queued",
          }]}
          onStartNewConversation={vi.fn()}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
          onRemovePendingMessage={vi.fn()}
        />,
      )
    })

    const file = withPath(
      new File([new Uint8Array(1024)], "report.pdf", { type: "application/pdf" }),
      "/Users/liyang/Desktop/report.pdf",
    )
    await act(async () => {
      container.querySelector("form")?.dispatchEvent(createDropEvent([file]))
      await wait(0)
    })

    const inputBox = container.querySelector(".agent-composer-input-box")
    const notice = inputBox?.querySelector(".agent-composer-input-box__notice")
    const pending = inputBox?.querySelector(".agent-composer-input-box__pending")
    const attachments = inputBox?.querySelector(".agent-composer-input-box__attachments")
    const editor = inputBox?.querySelector(".agent-composer-input-box__editor")
    expect(notice).toBeTruthy()
    expect(pending).toBeTruthy()
    expect(attachments).toBeTruthy()
    expect(editor).toBeTruthy()
    if (!notice || !pending || !attachments || !editor) throw new Error("Composer regions are missing")
    expect(attachments.classList.contains("px-1")).toBe(true)
    expect(attachments.classList.contains("pt-1")).toBe(true)
    expect(notice.compareDocumentPosition(pending) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(pending.compareDocumentPosition(attachments) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(attachments.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("calls onStartNewConversation from the one-hour reminder link", async () => {
    const onStartNewConversation = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          showConversationRolloverPrompt
          onStartNewConversation={onStartNewConversation}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const button = container.querySelector('button[aria-label="新建对话"]')
    expect(button).toBeTruthy()
    await act(async () => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(onStartNewConversation).toHaveBeenCalledTimes(1)
  })

  it("tracks the jump-to-bottom action from the composer", async () => {
    const onJumpToBottom = vi.fn()
    const container = document.createElement("div")
    const root = createRoot(container)
    roots.push(root)
    track.mockClear()

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          showJumpToBottom
          onJumpToBottom={onJumpToBottom}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const button = container.querySelector('button[aria-label="跳到最新消息"]')
    expect(button).toBeTruthy()
    await act(async () => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(onJumpToBottom).toHaveBeenCalledTimes(1)
    expect(track).toHaveBeenCalledWith({
      component: "button",
      eventKey: "agent-timeline-jump-to-bottom",
      name: "agent-timeline-jump-to-bottom",
      action: "click",
    })
  })

  it("uses the same jump action for the idle jump icon", async () => {
    const onJumpToBottom = vi.fn()
    const container = document.createElement("div")
    const root = createRoot(container)
    roots.push(root)
    track.mockClear()

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          showIdleJumpToBottom
          onJumpToBottom={onJumpToBottom}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const button = container.querySelector('button[aria-label="滚动到底部"]')
    expect(button).toBeTruthy()
    await act(async () => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(onJumpToBottom).toHaveBeenCalledTimes(1)
    expect(track).toHaveBeenCalledWith({
      component: "button",
      eventKey: "agent-timeline-idle-jump-to-bottom",
      name: "agent-timeline-idle-jump-to-bottom",
      action: "click",
    })
  })

  it("places the permission mode selector next to the send button with the selected label", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft="run"
        disabled={false}
        canSend={true}
        sending={false}
        cancelPhase="idle"
        permissionMode="bypassPermissions"
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    const permissionIndex = html.indexOf("agent-composer__permission-trigger")
    const sendIndex = html.indexOf("agent-composer__send")

    expect(permissionIndex).toBeGreaterThan(-1)
    expect(sendIndex).toBeGreaterThan(permissionIndex)
    expect(html).toContain('aria-label="权限模式：跳过权限确认"')
    expect(html).toContain(">跳过权限确认")
    expect(html).toContain("lucide-chevron-down")
  })

  it("keeps the composer visual treatment isolated in the input box component", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    expect(html).toContain("agent-composer-input-box rounded-2xl border border-border bg-card")
    expect(html).toContain("focus-within:border-ring")
    expect(html).toContain("agent-composer-input-box__toolbar flex items-center justify-between")
    expect(html).toContain("agent-composer__input max-h-40 min-h-9")
    expect(html).toContain("px-2")
    expect(html).toContain("py-2")
  })

  it("renders a non-interactive background fade behind the composer", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain("agent-composer-fade")
    expect(html).toContain("pointer-events-none")
    expect(html).toContain("absolute inset-x-0 bottom-0")
    expect(html).toContain("bg-gradient-to-b")
    expect(html).toContain("from-background/0")
    expect(html).toContain("to-background")
    expect(html).not.toContain("to-background/80")
    expect(html).toContain("h-56")
  })

  it("disables send button when canSend is false", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    expect(html).toContain("disabled")
  })

  it("renders a pasted image attachment and lets users delete it", async () => {
    installShellBridge()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()
    const image = imageFile([1, 2, 3], "screen.png", "image/png")

    await act(async () => {
      textarea!.dispatchEvent(createPasteEvent({
        items: [{
          kind: "file",
          type: "image/png",
          getAsFile: () => image,
        }],
      }))
      await wait(0)
    })

    expect(container.textContent).toContain("screen.png")
    expect(container.textContent).toContain("PNG · 3 B")
    const previewButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="预览图片 screen.png"]',
    )
    expect(previewButton).toBeTruthy()
    expect(previewButton?.querySelector("img")?.getAttribute("src")).toBe("synapse-agent-artifact://local/clipboard/thumbnail.png")
    expect(container.querySelector('button[aria-label^="删除附件"]')).toBeTruthy()

    await act(async () => previewButton?.click())
    expect(document.querySelector("[data-image-lightbox]")).toBeTruthy()
    expect(document.querySelector("[data-image-lightbox-active]")?.getAttribute("src"))
      .toBe("synapse-agent-artifact://local/clipboard/preview.png")

    await act(async () => {
      container.querySelector('button[aria-label^="删除附件"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(container.textContent).not.toContain("screen.png")
  })

  it("closes an image lightbox without removing the attachment", async () => {
    installShellBridge()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!
    await act(async () => {
      textarea.dispatchEvent(createPasteEvent({
        items: [{
          kind: "file",
          type: "image/png",
          getAsFile: () => imageFile([7, 8], "failure.png", "image/png"),
        }],
      }))
      await wait(0)
    })

    await act(async () => {
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="预览图片 failure.png"]',
      )?.click()
      await wait(0)
    })

    expect(document.querySelector("[data-image-lightbox]")).toBeTruthy()
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[aria-label="关闭图片预览"]')?.click()
      await wait(0)
    })

    expect(document.querySelector("[data-image-lightbox]")).toBeNull()
    expect(container.textContent).toContain("failure.png")
  })

  it("renders pasted non-image files with names, metadata, and full path titles", async () => {
    const filePathForDroppedFile = installShellBridge((file) =>
      file.name === "课堂内容.md" ? "/Users/liyang/Desktop/课堂内容.md" : null)
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()
    const file = new File(["content"], "课堂内容.md", { type: "text/markdown" })

    await act(async () => {
      textarea!.dispatchEvent(createPasteEvent({
        items: [{
          kind: "file",
          type: "text/markdown",
          getAsFile: () => file,
        }],
        text: "课堂内容.md",
      }))
      await wait(0)
    })

    expect(filePathForDroppedFile).toHaveBeenCalledWith(file)
    expect(container.textContent).toContain("课堂内容.md")
    expect(container.textContent).toContain("Markdown · 7 B")
    expect(container.querySelector('[title="课堂内容.md"]')).toBeTruthy()
    expect(container.textContent).not.toContain("课堂内容.md片段")
    expect(container.querySelectorAll('button[aria-label^="删除附件"]')).toHaveLength(1)
  })

  it("submits pasted non-image files with their resolved full paths", async () => {
    installShellBridge((file) =>
      file.name === "课堂内容.md" ? "/Users/liyang/Desktop/课堂内容.md" : null)
    const onSubmit = vi.fn((
      event: FormEvent,
      _attachments: readonly AgentDraftAttachment[],
    ) => event.preventDefault())
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={onSubmit}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()

    await act(async () => {
      textarea!.dispatchEvent(createPasteEvent({
        items: [{
          kind: "file",
          type: "text/markdown",
          getAsFile: () => new File(["content"], "课堂内容.md", { type: "text/markdown" }),
        }],
        text: "课堂内容.md",
      }))
      await wait(0)
    })

    const sendButton = container.querySelector<HTMLButtonElement>('button[aria-label="发送"]')
    expect(sendButton).toBeTruthy()

    await act(async () => {
      sendButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0]?.[1]).toEqual([
      expect.objectContaining({
        kind: "file",
        name: "课堂内容.md",
      }),
    ])
  })

  it("uses main-process path metadata to distinguish copied folders from empty files", async () => {
    const emptyPath = "/Users/liyang/Desktop/empty"
    const folderPath = "/Users/liyang/Desktop/materials"
    const resolveAttachmentPaths = vi.fn(async () => ({
      attachments: [
        {
          sourceIndex: 0,
          ref: {
            version: 2 as const,
            attachmentId: "file-empty",
            kind: "file" as const,
            name: "empty",
            byteSize: 0,
            sha256: "1".repeat(64),
          },
        },
        {
          sourceIndex: 1,
          ref: {
            version: 2 as const,
            attachmentId: "directory-materials",
            kind: "directory" as const,
            path: folderPath,
            name: "materials",
            byteSize: 0,
          },
        },
      ],
      rejectedCount: 0,
    }))
    installShellBridge(
      (file) => file.name === "empty" ? emptyPath : folderPath,
      { resolveAttachmentPaths },
    )
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    const emptyFile = new File([], "empty")
    const folder = new File([], "materials")
    await act(async () => {
      textarea?.dispatchEvent(createPasteEvent({
        items: [emptyFile, folder].map((file) => ({
          kind: "file",
          type: "",
          getAsFile: () => file,
        })),
      }))
      await wait(0)
    })

    expect(resolveAttachmentPaths).toHaveBeenCalledWith(expect.objectContaining({
      projectId: "project-1",
      draftScopeId: expect.any(String),
      paths: [emptyPath, folderPath],
    }))
    expect(container.querySelector('[title="empty"]')).toBeTruthy()
    expect(container.querySelector('[title="materials"]')).toBeTruthy()
    expect(container.innerHTML).not.toContain("/Users/liyang/Desktop/materials")
    expect(container.textContent).toContain("文件 · 0 B")
    expect(container.textContent).toContain("文件夹")
  })

  it("does not create pasted file attachments when the full path cannot be resolved", async () => {
    const filePathForDroppedFile = installShellBridge(() => null)
    const onSubmit = vi.fn((
      event: FormEvent,
      _attachments: readonly AgentDraftAttachment[],
    ) => event.preventDefault())
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={onSubmit}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()
    const file = new File(["content"], "课堂内容.md", { type: "text/markdown" })

    await act(async () => {
      textarea!.dispatchEvent(createPasteEvent({
        items: [{
          kind: "file",
          type: "text/markdown",
          getAsFile: () => file,
        }],
        text: "课堂内容.md",
      }))
      await wait(0)
    })

    expect(filePathForDroppedFile).toHaveBeenCalledWith(file)
    expect(toast).toHaveBeenCalledWith("无法添加附件")
    expect(container.querySelectorAll('button[aria-label^="删除附件"]')).toHaveLength(0)
    expect(container.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("")

    const sendButton = container.querySelector<HTMLButtonElement>('button[aria-label="发送"]')
    expect(sendButton?.disabled).toBe(true)
  })

  it("renders dropped path files and folders as path context", async () => {
    const filePathForDroppedFile = installShellBridge()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const file = withPath(new File(["content"], "brief.md", { type: "text/markdown" }), "/Users/liyang/Desktop/brief.md")
    const folder = withPath(new File([], "materials"), "/Users/liyang/Downloads/materials")
    const form = container.querySelector("form")
    expect(form).toBeTruthy()

    await act(async () => {
      form!.dispatchEvent(createDropEvent([file, folder]))
      await wait(0)
    })

    expect(container.textContent).toContain("brief.md")
    expect(container.textContent).toContain("Markdown · 7 B")
    expect(container.textContent).toContain("materials")
    expect(container.textContent).toContain("文件夹")
    expect(container.querySelector('[title="brief.md"]')).toBeTruthy()
    expect(container.querySelector('[title="materials"]')).toBeTruthy()
    expect(container.innerHTML).not.toContain("/Users/liyang/Downloads/materials")
    expect(container.querySelectorAll('button[aria-label^="删除附件"]')).toHaveLength(2)
    expect(filePathForDroppedFile).toHaveBeenCalledTimes(2)
  })

  it("accepts mixed file drops from the whole conversation workspace and shows drop feedback", async () => {
    installShellBridge()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    function WorkspaceHarness() {
      const dropTargetRef = useRef<HTMLDivElement>(null)
      return (
        <div ref={dropTargetRef} data-testid="conversation-workspace">
          <div data-testid="timeline" />
          <AgentComposer
            dropTargetRef={dropTargetRef}
            draft=""
            disabled={false}
            canSend={false}
            sending={false}
            cancelPhase="idle"
            onDraftChange={vi.fn()}
            onInputKeyDown={vi.fn()}
            onSubmit={vi.fn()}
            onCancelTurn={vi.fn()}
            onForceKillTurn={vi.fn()}
          />
        </div>
      )
    }

    await act(async () => {
      root.render(<WorkspaceHarness />)
    })

    const timeline = container.querySelector<HTMLElement>('[data-testid="timeline"]')
    const file = withPath(new File(["content"], "brief.md", { type: "text/markdown" }), "/Users/liyang/Desktop/brief.md")
    const folder = withPath(new File([], "materials"), "/Users/liyang/Desktop/materials")
    const dragOver = createFileDragEvent("dragover", [file, folder])
    await act(async () => {
      timeline?.dispatchEvent(dragOver)
    })
    expect(dragOver.defaultPrevented).toBe(true)
    expect(container.querySelector(".agent-composer-input-box")?.getAttribute("data-drop-active")).toBe("true")

    const drop = createDropEvent([file, folder])
    await act(async () => {
      timeline?.dispatchEvent(drop)
      await wait(0)
    })
    expect(drop.defaultPrevented).toBe(true)
    expect(container.textContent).toContain("brief.md")
    expect(container.textContent).toContain("materials")
    expect(container.querySelector(".agent-composer-input-box")?.hasAttribute("data-drop-active")).toBe(false)
  })

  it("inserts file-tree paths at the current cursor without creating attachments", async () => {
    const resolveWorkspaceTreePaths = vi.fn(async () => ({
      scopeId: "scope-1",
      paths: ["/repo/src/first.ts", "/repo/docs/second file.md"],
    }))
    const resolveAttachmentPaths = vi.fn()
    installShellBridge(undefined, { resolveAttachmentPaths, resolveWorkspaceTreePaths })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    function WorkspaceHarness() {
      const dropTargetRef = useRef<HTMLDivElement>(null)
      const [draft, setDraft] = useState("Run  now")
      return (
        <div ref={dropTargetRef} data-testid="conversation-workspace" className="relative">
          <div data-testid="timeline" />
          <AgentComposer
            dropTargetRef={dropTargetRef}
            draft={draft}
            disabled={false}
            canSend={false}
            sending={false}
            cancelPhase="idle"
            onDraftChange={setDraft}
            onInputKeyDown={vi.fn()}
            onSubmit={vi.fn()}
            onCancelTurn={vi.fn()}
            onForceKillTurn={vi.fn()}
          />
        </div>
      )
    }

    await act(async () => root.render(<WorkspaceHarness />))
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!
    textarea.setSelectionRange(4, 4)
    act(() => textarea.dispatchEvent(new MouseEvent("click", { bubbles: true })))
    textarea.setSelectionRange(textarea.value.length, textarea.value.length)
    const timeline = container.querySelector<HTMLElement>('[data-testid="timeline"]')!
    const dragPayload = { scopeId: "scope-1", relativePaths: ["src/first.ts", "docs/second file.md"] }
    const payload = JSON.stringify(dragPayload)
    writeWorkspaceFileTreeDrag({
      effectAllowed: "none",
      setData: vi.fn(),
    } as unknown as DataTransfer, dragPayload)

    const dragOver = createWorkspaceTreeDragEvent("dragover", payload, [])
    act(() => timeline.dispatchEvent(dragOver))
    expect(dragOver.defaultPrevented).toBe(true)
    expect(container.textContent).toContain("松开插入路径")

    const drop = createWorkspaceTreeDragEvent("drop", "", [])
    await act(async () => {
      timeline.dispatchEvent(drop)
      await wait(0)
    })

    expect(resolveWorkspaceTreePaths).toHaveBeenCalledWith({
      scopeId: "scope-1",
      relativePaths: ["src/first.ts", "docs/second file.md"],
    })
    expect(textarea.value).toBe("Run /repo/src/first.ts /repo/docs/second file.md now")
    expect(resolveAttachmentPaths).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain("松开插入路径")
  })

  it("does not intercept non-file or disabled workspace drops", async () => {
    installShellBridge()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    function DisabledWorkspaceHarness() {
      const dropTargetRef = useRef<HTMLDivElement>(null)
      return (
        <div ref={dropTargetRef} data-testid="conversation-workspace">
          <div data-testid="timeline" />
          <AgentComposer
            dropTargetRef={dropTargetRef}
            draft=""
            disabled
            canSend={false}
            sending={false}
            cancelPhase="idle"
            onDraftChange={vi.fn()}
            onInputKeyDown={vi.fn()}
            onSubmit={vi.fn()}
            onCancelTurn={vi.fn()}
            onForceKillTurn={vi.fn()}
          />
        </div>
      )
    }

    await act(async () => {
      root.render(<DisabledWorkspaceHarness />)
    })

    const timeline = container.querySelector<HTMLElement>('[data-testid="timeline"]')
    const textDrop = createFileDragEvent("drop", [], ["text/plain"])
    const fileDrop = createDropEvent([
      withPath(new File(["content"], "brief.md"), "/Users/liyang/Desktop/brief.md"),
    ])
    await act(async () => {
      timeline?.dispatchEvent(textDrop)
      timeline?.dispatchEvent(fileDrop)
      await wait(0)
    })

    expect(textDrop.defaultPrevented).toBe(false)
    expect(fileDrop.defaultPrevented).toBe(false)
    expect(container.textContent).not.toContain("brief.md")
  })

  it("resolves dropped file paths through the bridge before legacy file path fallback", async () => {
    const filePathForDroppedFile = installShellBridge((file) =>
      file.name === "bridge.md" ? "/Users/liyang/Bridge/bridge.md" : null)
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const file = withPath(new File(["content"], "bridge.md", { type: "text/markdown" }), "/legacy/bridge.md")
    const form = container.querySelector("form")
    expect(form).toBeTruthy()

    await act(async () => {
      form!.dispatchEvent(createDropEvent([file]))
      await wait(0)
    })

    expect(filePathForDroppedFile).toHaveBeenCalledWith(file)
    expect(container.textContent).toContain("bridge.md")
    expect(container.querySelector('[title="bridge.md"]')).toBeTruthy()
    expect(container.querySelector('[title="/legacy/bridge.md"]')).toBeNull()
  })

  it("does not create dropped path attachments from unresolved file names", async () => {
    const filePathForDroppedFile = installShellBridge(() => null)
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const file = new File(["content"], "brief.md", { type: "text/markdown" })
    const form = container.querySelector("form")
    expect(form).toBeTruthy()

    await act(async () => {
      form!.dispatchEvent(createDropEvent([file]))
      await wait(0)
    })

    expect(filePathForDroppedFile).toHaveBeenCalledWith(file)
    expect(toast).toHaveBeenCalledWith("无法添加附件")
    expect(container.textContent).not.toContain("brief.md")
    expect(container.querySelectorAll('button[aria-label^="删除附件"]')).toHaveLength(0)
  })

  it("submits attachment-only drafts when canSend is false because text is empty", async () => {
    const onSubmit = vi.fn((
      event: FormEvent,
      _attachments: readonly AgentDraftAttachment[],
    ) => event.preventDefault())
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={onSubmit}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()
    const image = imageFile([4, 5], "visual.webp", "image/webp")

    await act(async () => {
      textarea!.dispatchEvent(createPasteEvent({
        items: [{
          kind: "file",
          type: "image/webp",
          getAsFile: () => image,
        }],
      }))
      await wait(0)
    })

    const sendButton = container.querySelector<HTMLButtonElement>('button[aria-label="发送"]')
    expect(sendButton).toBeTruthy()
    expect(sendButton!.disabled).toBe(false)

    await act(async () => {
      sendButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0]?.[1]).toHaveLength(1)
  })

  it("clears attachment rows after an accepted click submit", async () => {
    const onSubmit = vi.fn((
      event: FormEvent,
      _attachments: readonly AgentDraftAttachment[],
      accept: () => void,
    ) => {
      event.preventDefault()
      accept()
    })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={onSubmit}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()

    await act(async () => {
      textarea!.dispatchEvent(createPasteEvent({
        items: [{
          kind: "file",
          type: "image/png",
          getAsFile: () => imageFile([8, 9], "accepted.png", "image/png"),
        }],
      }))
      await wait(0)
    })

    expect(container.textContent).toContain("accepted.png")
    const sendButton = container.querySelector<HTMLButtonElement>('button[aria-label="发送"]')
    expect(sendButton).toBeTruthy()

    await act(async () => {
      sendButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(container.textContent).not.toContain("accepted.png")
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="发送"]')?.disabled).toBe(true)
  })

  it("keeps attachment rows when submit is not accepted", async () => {
    const onSubmit = vi.fn<ComponentProps<typeof AgentComposerImpl>["onSubmit"]>((event) => event.preventDefault())
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={onSubmit}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()

    await act(async () => {
      textarea!.dispatchEvent(createPasteEvent({
        items: [{
          kind: "file",
          type: "image/png",
          getAsFile: () => imageFile([1, 1], "rejected.png", "image/png"),
        }],
      }))
      await wait(0)
    })

    const sendButton = container.querySelector<HTMLButtonElement>('button[aria-label="发送"]')
    expect(sendButton).toBeTruthy()

    await act(async () => {
      sendButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain("rejected.png")
  })

  it("restores attachment rows when an accepted submit is restored", async () => {
    const onSubmit = vi.fn((
      event: FormEvent,
      _attachments: readonly AgentDraftAttachment[],
      accept: () => () => void,
    ) => {
      event.preventDefault()
      const restore = accept()
      restore()
      restore()
    })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={onSubmit}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()

    await act(async () => {
      textarea!.dispatchEvent(createPasteEvent({
        items: [{
          kind: "file",
          type: "image/png",
          getAsFile: () => imageFile([3, 3], "restore.png", "image/png"),
        }],
      }))
      await wait(0)
    })

    const sendButton = container.querySelector<HTMLButtonElement>('button[aria-label="发送"]')
    expect(sendButton).toBeTruthy()

    await act(async () => {
      sendButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain("restore.png")
    expect(container.querySelectorAll('button[aria-label^="删除附件"]')).toHaveLength(1)
  })

  it("clears attachment rows after an accepted Enter submit", async () => {
    const onInputKeyDown = vi.fn((
      event: ReactKeyboardEvent<HTMLTextAreaElement>,
      _attachments: readonly AgentDraftAttachment[],
      accept: () => void,
    ) => {
      if (event.key !== "Enter") return
      event.preventDefault()
      accept()
    })
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={onInputKeyDown}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()

    await act(async () => {
      textarea!.dispatchEvent(createPasteEvent({
        items: [{
          kind: "file",
          type: "image/png",
          getAsFile: () => imageFile([2, 2], "enter-accepted.png", "image/png"),
        }],
      }))
      await wait(0)
    })

    expect(container.textContent).toContain("enter-accepted.png")

    await act(async () => {
      textarea!.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
      }))
    })

    expect(onInputKeyDown).toHaveBeenCalledTimes(1)
    expect(container.textContent).not.toContain("[Image #1]")
  })

  it("passes current attachments to Enter submissions", async () => {
    const onInputKeyDown = vi.fn((
      _event: unknown,
      _attachments: readonly AgentDraftAttachment[],
    ) => undefined)
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={onInputKeyDown}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()
    const image = imageFile([6, 7], "enter.png", "image/png")

    await act(async () => {
      textarea!.dispatchEvent(createPasteEvent({
        items: [{
          kind: "file",
          type: "image/png",
          getAsFile: () => image,
        }],
      }))
      await wait(0)
    })

    await act(async () => {
      textarea!.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
      }))
    })

    expect(onInputKeyDown).toHaveBeenCalledTimes(1)
    const [, attachments] = onInputKeyDown.mock.calls[0] ?? []
    expect(attachments).toHaveLength(1)
    expect(attachments?.[0]).toMatchObject({
      kind: "image",
      name: "enter.png",
      mimeType: "image/png",
      byteSize: 3,
    })
  })

  it("keeps pasted absolute paths as textarea text instead of path attachments", async () => {
    const onSubmit = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    const onDraftChange = vi.fn()

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={onDraftChange}
          onInputKeyDown={vi.fn()}
          onSubmit={onSubmit}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()
    const pasteEvent = createPasteEvent({
      items: [],
      text: "/Users/liyang/Documents/code/github/patent-stream-chat",
    })

    await act(async () => {
      textarea!.dispatchEvent(pasteEvent)
    })

    expect(pasteEvent.defaultPrevented).toBe(false)
    expect(container.querySelectorAll('button[aria-label^="删除附件"]')).toHaveLength(0)
    expect(onDraftChange).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("keeps pasted Windows UNC paths as textarea text instead of path attachments", async () => {
    const onSubmit = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    const onDraftChange = vi.fn()

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          onDraftChange={onDraftChange}
          onInputKeyDown={vi.fn()}
          onSubmit={onSubmit}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()
    const pasteEvent = createPasteEvent({
      items: [],
      text: "\\\\server\\share\\docs\\guide.md\n//server/share/docs/",
    })

    await act(async () => {
      textarea!.dispatchEvent(pasteEvent)
    })

    expect(pasteEvent.defaultPrevented).toBe(false)
    expect(container.querySelectorAll('button[aria-label^="删除附件"]')).toHaveLength(0)
    expect(onDraftChange).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("renders queued and failed messages above the input", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={true}
        cancelPhase="idle"
        pendingMessages={[
          {
            id: "pending-1",
            target: {
              projectId: "project-1",
              conversationId: "conversation-1",
              sessionKey: "local:renderer",
            },
            content: "queued message",
            createdAt: "2026-05-13T10:00:00.000Z",
            status: "queued",
          },
          {
            id: "pending-2",
            target: {
              projectId: "project-1",
              conversationId: "conversation-1",
              sessionKey: "local:renderer",
            },
            content: "sending message",
            createdAt: "2026-05-13T10:00:01.000Z",
            status: "sending",
          },
          {
            id: "pending-3",
            target: {
              projectId: "project-1",
              conversationId: "conversation-1",
              sessionKey: "local:renderer",
            },
            content: "failed message",
            createdAt: "2026-05-13T10:00:02.000Z",
            status: "failed",
            error: "发送失败",
          },
        ]}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
        onRemovePendingMessage={vi.fn()}
        onRetryPendingMessage={vi.fn()}
      />,
    )

    expect(html).toContain("queued message")
    expect(html).toContain("failed message")
    expect(html).toContain("发送失败")
    expect(html).not.toContain("sending message")
    expect(html).toContain('aria-label="删除待发送消息"')
    expect(html).toContain('aria-label="重试发送"')
  })

  it("allows an eligible text message to steer the active turn", async () => {
    const onSteerPendingMessage = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={true}
          cancelPhase="idle"
          activeTurnId="turn-1"
          pendingMessages={[{
            id: "pending-steer",
            target: {
              projectId: "project-1",
              conversationId: "conversation-1",
              sessionKey: "local:renderer",
            },
            content: "先修复测试",
            createdAt: "2026-05-13T10:00:00.000Z",
            status: "queued",
          }]}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
          onSteerPendingMessage={onSteerPendingMessage}
        />,
      )
    })

    const steer = container.querySelector<HTMLButtonElement>('button[aria-label="引导当前任务"]')
    expect(steer?.disabled).toBe(false)
    await act(async () => steer?.click())
    expect(onSteerPendingMessage).toHaveBeenCalledWith("pending-steer")
  })

  it("disables steering for attachments, commands, and a second in-flight steer", async () => {
    const target = {
      projectId: "project-1",
      conversationId: "conversation-1",
      sessionKey: "local:renderer",
    }
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => {
      root.render(<AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={true}
        cancelPhase="idle"
        activeTurnId="turn-1"
        pendingMessages={[
          {
            id: "pending-steering",
            target,
            content: "正在引导",
            createdAt: "2026-05-13T10:00:00.000Z",
            status: "steering",
          },
          {
            id: "pending-command",
            target,
            content: "/save",
            createdAt: "2026-05-13T10:00:01.000Z",
            status: "queued",
          },
          {
            id: "pending-attachment",
            target,
            content: "检查附件",
            attachments: [{
              version: 2,
              attachmentId: "file-1",
              kind: "file",
              name: "brief.md",
              byteSize: 10,
              sha256: "0".repeat(64),
            }],
            createdAt: "2026-05-13T10:00:02.000Z",
            status: "queued",
          },
        ]}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
        onSteerPendingMessage={vi.fn()}
      />)
    })

    const steerButtons = Array.from(container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="引导中"], button[aria-label="引导当前任务"]',
    ))
    expect(steerButtons).toHaveLength(3)
    expect(steerButtons.every((button) => button.disabled)).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="删除待发送消息"]')?.disabled).toBe(true)
  })

  it("renders queued messages without per-message persona labels", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={true}
        cancelPhase="idle"
        pendingMessages={[
          {
            id: "pending-translator",
            target: {
              projectId: "project-1",
              conversationId: "conversation-1",
              sessionKey: "local:renderer",
            },
            content: "hello",
            createdAt: "2026-06-30T10:00:00.000Z",
            status: "queued",
          },
          {
            id: "pending-ordinary",
            target: {
              projectId: "project-1",
              conversationId: "conversation-1",
              sessionKey: "local:renderer",
            },
            content: "普通问题",
            createdAt: "2026-06-30T10:00:01.000Z",
            status: "queued",
          },
        ]}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
        onRemovePendingMessage={vi.fn()}
        onRetryPendingMessage={vi.fn()}
      />,
    )

    const wrapper = document.createElement("div")
    wrapper.innerHTML = html
    expect(wrapper.textContent).toContain("hello")
    expect(wrapper.textContent).toContain("普通问题")
    expect(wrapper.textContent).not.toContain("中英翻译")
  })

  it("keeps pending message actions visible while long content truncates", () => {
    const longContent = "这是一条很长的待发送消息".repeat(20)
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={true}
        cancelPhase="idle"
        pendingMessages={[
          {
            id: "pending-long",
            target: {
              projectId: "project-1",
              conversationId: "conversation-1",
              sessionKey: "local:renderer",
            },
            content: longContent,
            createdAt: "2026-07-11T12:00:00.000Z",
            status: "queued",
          },
        ]}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
        onRemovePendingMessage={vi.fn()}
      />,
    )
    const wrapper = document.createElement("div")
    wrapper.innerHTML = html

    const viewport = wrapper.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]')
    expect(viewport?.className).toContain("overflow-x-hidden")
    expect(viewport?.className).toContain("[&>div]:!block")

    const content = [...wrapper.querySelectorAll("p")]
      .find((element) => element.textContent === longContent)
    expect(content).toBeDefined()
    expect(content?.classList.contains("truncate")).toBe(true)
    expect(content?.classList.contains("whitespace-nowrap")).toBe(true)
    expect(content?.parentElement?.classList.contains("min-w-0")).toBe(true)
    expect(content?.parentElement?.classList.contains("flex-1")).toBe(true)
    expect(content?.parentElement?.previousElementSibling?.classList.contains("shrink-0")).toBe(true)

    const removeButton = wrapper.querySelector<HTMLButtonElement>('button[aria-label="删除待发送消息"]')
    expect(removeButton?.parentElement?.classList.contains("shrink-0")).toBe(true)

    const pendingRow = removeButton?.parentElement?.parentElement
    expect(pendingRow?.classList.contains("py-1")).toBe(true)
    expect(pendingRow?.classList.contains("py-1.5")).toBe(false)

    const pendingSection = wrapper.querySelector<HTMLElement>(".agent-composer-input-box__pending")
    expect(pendingSection?.classList.contains("pb-1")).toBe(true)
    expect(pendingSection?.classList.contains("pb-2")).toBe(false)
  })

  it("renders all permission modes in the selector", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          permissionMode="default"
          onPermissionModeChange={vi.fn()}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    openPermissionMenu(container)

    expect(container.innerHTML).toContain("权限模式")
    expect(document.body.textContent).toContain("按需询问")
    expect(document.body.textContent).toContain("自动接受编辑")
    expect(document.body.textContent).toContain("只读计划")
    expect(document.body.textContent).toContain("自动判定")
    expect(document.body.textContent).toContain("不询问并拒绝")
    expect(document.body.textContent).toContain("跳过权限确认")
  })

  it("shows the original SDK mode name and description in a left-side hover card", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          permissionMode="default"
          onPermissionModeChange={vi.fn()}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    openPermissionMenu(container)
    const item = getPermissionModeItem("bypassPermissions")
    expect(item.textContent).toContain("跳过权限确认")

    await hoverElement(item)

    expect(document.body.textContent).toContain("bypassPermissions")
    expect(document.body.textContent).toContain("Bypass all permission checks")
    expect(document.body.textContent).toContain("跳过所有权限确认")
  })

  it("shows provider availability only for modes with provider limitations", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          permissionMode="default"
          onPermissionModeChange={vi.fn()}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    openPermissionMenu(container)
    await hoverPermissionMode("auto")

    expect(document.body.textContent).toContain("部分服务不可用")
    expect(document.body.textContent).toContain("切换失败时请换其他模式")

    await hoverPermissionMode("default")

    expect(document.body.textContent).not.toContain("部分服务不可用")
  })

  it("opens a new-session dialog for bypassPermissions instead of switching live mode", async () => {
    const onPermissionModeChange = vi.fn(async () => {})
    const onCreatePermissionModeSession = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          permissionMode="default"
          onPermissionModeChange={onPermissionModeChange}
          onCreatePermissionModeSession={onCreatePermissionModeSession}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    openPermissionMenu(container)
    const dangerousItem = getPermissionModeItem("bypassPermissions")
    await act(async () => {
      dangerousItem.click()
    })

    expect(onPermissionModeChange).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain("需要新会话")
    expect(document.body.textContent).toContain("跳过权限只能在会话启动时启用。")

    const confirm = Array.from(document.querySelectorAll("button"))
      .find((button) => button.textContent === "新建会话") as HTMLButtonElement
    await act(async () => {
      confirm.click()
    })

    expect(onPermissionModeChange).not.toHaveBeenCalled()
    expect(onCreatePermissionModeSession).toHaveBeenCalledWith("bypassPermissions")
  })

  it("marks primary Agent composer actions for renderer action diagnostics", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft="run"
          disabled={false}
          canSend={true}
          sending={false}
          cancelPhase="idle"
          pendingMessages={[{
            id: "pending-1",
            target: {
              projectId: "project-1",
              conversationId: "conversation-1",
              sessionKey: "local:renderer",
            },
            content: "failed message",
            createdAt: "2026-05-13T10:00:02.000Z",
            status: "failed",
            error: "发送失败",
          }]}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={(event) => event.preventDefault()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
          onRemovePendingMessage={vi.fn()}
          onRetryPendingMessage={vi.fn()}
        />,
      )
    })

    clickButton(container, "发送")
    clickButton(container, "重试发送")
    clickButton(container, "删除待发送消息")

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={true}
          cancelPhase="idle"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })
    clickButton(container, "停止")

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={true}
          cancelPhase="cancel_pending"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })
    clickButton(container, "强制停止")

    expect(track).toHaveBeenCalledWith({ component: "button", eventKey: "agent-message-send", name: "agent-message-send", action: "click" })
    expect(track).toHaveBeenCalledWith({ component: "button", eventKey: "agent-pending-message-retry", name: "agent-pending-message-retry", action: "click" })
    expect(track).toHaveBeenCalledWith({ component: "button", eventKey: "agent-pending-message-remove", name: "agent-pending-message-remove", action: "click" })
    expect(track).toHaveBeenCalledWith({ component: "button", eventKey: "agent-turn-stop", name: "agent-turn-stop", action: "click" })
    expect(track).toHaveBeenCalledWith({ component: "button", eventKey: "agent-turn-force-stop", name: "agent-turn-force-stop", action: "click" })
  })

  it("tracks composer submits without recording message content", async () => {
    const onSubmit = vi.fn<ComponentProps<typeof AgentComposerImpl>["onSubmit"]>((event) => event.preventDefault())
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft="secret prompt text"
          disabled={false}
          canSend={true}
          sending={true}
          cancelPhase="idle"
          pendingMessages={[{
            id: "pending-1",
            target: {
              projectId: "project-1",
              conversationId: "conversation-1",
              sessionKey: "local:renderer",
            },
            content: "queued message",
            createdAt: "2026-05-13T10:00:02.000Z",
            status: "queued",
          }]}
          permissionMode="auto"
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={onSubmit}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const form = container.querySelector("form")
    expect(form).toBeTruthy()
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(track).toHaveBeenCalledWith({
      component: "agent",
      name: "agent-message-submit",
      action: "submit",
      eventKey: "agent.message.submit",
      metadata: {
        boundary: "renderer.agent.composer-submit",
        draftLength: 18,
        attachmentCount: 0,
        canSend: true,
        sending: true,
        pendingCount: 1,
        permissionMode: "auto",
      },
    })
    expect(JSON.stringify(track.mock.calls)).not.toContain("secret prompt text")
  })

  it("opens the slash menu and inserts the highlighted item with Enter", async () => {
    const onDraftChange = vi.fn()
    const onSubmit = vi.fn<ComponentProps<typeof AgentComposerImpl>["onSubmit"]>((event) => event.preventDefault())
    const onInputKeyDown = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft="Please /rev now"
          disabled={false}
          canSend={true}
          sending={false}
          cancelPhase="idle"
          slashCandidates={[
            {
              name: "review-code",
              description: "Review code changes",
              kind: "skill",
              source: "skill",
            },
          ]}
          onDraftChange={onDraftChange}
          onInputKeyDown={onInputKeyDown}
          onSubmit={onSubmit}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()
    textarea!.setSelectionRange(11, 11)

    await act(async () => {
      textarea!.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
      }))
    })

    expect(onDraftChange).toHaveBeenCalledWith("Please /review-code now")
    expect(onSubmit).not.toHaveBeenCalled()
    expect(onInputKeyDown).not.toHaveBeenCalled()
  })

  it("uses the displayed recent-first order for keyboard selection", async () => {
    const onDraftChange = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft="/"
          disabled={false}
          canSend={true}
          sending={false}
          cancelPhase="idle"
          slashCandidates={[
            { name: "status", kind: "command", source: "builtin" },
            { name: "review-code", kind: "skill", source: "skill", skillOrigin: "synapse-installed" },
            { name: "openai-docs", kind: "skill", source: "skill" },
          ]}
          recentSlashSkills={["openai-docs"]}
          onDraftChange={onDraftChange}
          onInputKeyDown={vi.fn()}
          onSubmit={(event) => event.preventDefault()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    textarea!.focus()
    textarea!.setSelectionRange(1, 1)
    await act(async () => {
      textarea!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })

    expect(onDraftChange).toHaveBeenCalledWith("/openai-docs")
  })

  it("inserts knowledge base slash candidates without submitting", async () => {
    const onDraftChange = vi.fn()
    const onSubmit = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft="/wiki-q"
          disabled={false}
          canSend={true}
          sending={false}
          cancelPhase="idle"
          slashCandidates={[{
            name: "wiki-query",
            description: "查询知识库并基于已有页面回答",
            kind: "knowledgeBase",
            insertText: "/wiki-query ",
          }]}
          onDraftChange={onDraftChange}
          onInputKeyDown={vi.fn()}
          onSubmit={onSubmit}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()
    textarea!.setSelectionRange(7, 7)
    await act(async () => {
      textarea!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    expect(container.textContent).toContain("知识库")
    expect(container.textContent).toContain("/wiki-query")
    expect(container.textContent).toContain("查询知识库并基于已有页面回答")

    await act(async () => {
      textarea!.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
      }))
    })

    expect(onDraftChange).toHaveBeenCalledWith("/wiki-query ")
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it("does not render the quick input menu when no quick inputs exist", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        quickInputs={[]}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    expect(html).not.toContain("快捷输入")
  })

  it("renders the quick input menu before knowledge base actions", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          quickInputs={[quickInputItem("quick-1", "常用输入")]}
        knowledgeBaseActions={[{
          label: "查询知识库",
          description: "插入查询指令，继续输入要检索的问题。",
          action: "insert",
          commandText: "/wiki query ",
        }]}
        onKnowledgeBaseCommand={vi.fn()}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    expect(html.indexOf("快捷输入")).toBeGreaterThan(-1)
    expect(html.indexOf("知识库")).toBeGreaterThan(html.indexOf("快捷输入"))
  })

  it("renders Git actions after knowledge base actions only when a repository is available", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        quickInputs={[quickInputItem("quick-1", "常用输入")]}
        knowledgeBaseActions={[{
          label: "查询知识库",
          action: "insert",
          commandText: "/wiki query ",
        }]}
        gitRepositoryAvailable
        onPrepareGitCommit={vi.fn()}
        onRunGitRemote={vi.fn()}
        onCancelGitOperation={vi.fn()}
        onOpenGit={vi.fn()}
        onKnowledgeBaseCommand={vi.fn()}
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    expect(html.indexOf("Git")).toBeGreaterThan(html.indexOf("知识库"))
    expect(renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )).not.toContain('aria-label="Git"')
  })

  it("runs Git menu callbacks without submitting the Agent draft", async () => {
    const onPrepareGitCommit = vi.fn()
    const onSubmit = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft="用户草稿"
          disabled={false}
          canSend
          sending={false}
          cancelPhase="idle"
          gitRepositoryAvailable
          onPrepareGitCommit={onPrepareGitCommit}
          onRunGitRemote={vi.fn()}
          onCancelGitOperation={vi.fn()}
          onOpenGit={vi.fn()}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={onSubmit}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    openGitMenu(container)
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((node) => node.textContent === "提交全部改动")
    expect(item).toBeTruthy()
    await act(async () => {
      item?.click()
    })

    expect(onPrepareGitCommit).toHaveBeenCalledWith("commit")
    expect(onSubmit).not.toHaveBeenCalled()
    expect(container.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("用户草稿")
  })

  it("restores focus to the Git trigger after opening the Git window", async () => {
    const onOpenGit = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          gitRepositoryAvailable
          onPrepareGitCommit={vi.fn()}
          onRunGitRemote={vi.fn()}
          onCancelGitOperation={vi.fn()}
          onOpenGit={onOpenGit}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Git"]')
    expect(trigger).toBeTruthy()
    trigger?.focus()
    openGitMenu(container)
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((node) => node.textContent === "在 Git 中打开")
    expect(item).toBeTruthy()

    await act(async () => {
      item?.click()
      await Promise.resolve()
    })

    expect(onOpenGit).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(trigger)
  })

  it("appends a quick input to the draft without sending", async () => {
    const onDraftChange = vi.fn()
    const onSubmit = vi.fn<ComponentProps<typeof AgentComposerImpl>["onSubmit"]>((event) => event.preventDefault())
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft="用户正在输入"
          disabled={false}
          canSend={true}
          sending={false}
          cancelPhase="idle"
          quickInputs={[quickInputItem("quick-1", "继续")]}
          onDraftChange={onDraftChange}
          onInputKeyDown={vi.fn()}
          onSubmit={onSubmit}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector("textarea")
    textarea?.setSelectionRange(2, 2)
    openQuickInputMenu(container)
    const item = document.querySelector('[role="menuitem"][aria-label="追加快捷输入：继续"]') as HTMLElement | null
    expect(item).toBeTruthy()

    await act(async () => {
      item?.click()
      await wait(0)
    })

    expect(onDraftChange).toHaveBeenCalledWith("用户正在输入 继续")
    expect(onSubmit).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(textarea)
  })

  it("returns focus to the quick input trigger after cancelling the menu with Escape", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          quickInputs={[quickInputItem("quick-1", "继续")]}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="快捷输入"]')
    trigger?.focus()
    openQuickInputMenu(container)

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }))
      await wait(200)
    })

    expect(document.activeElement).toBe(trigger)
  })

  it("truncates quick input menu labels without leading item icons", async () => {
    const longContent = "这是一段非常长的片段内容，用来验证菜单中只显示预览"
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          quickInputs={[quickInputItem("quick-1", longContent)]}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    openQuickInputMenu(container)
    const menu = document.querySelector('[data-slot="dropdown-menu-content"]') as HTMLElement | null
    const item = document.querySelector('[role="menuitem"][aria-label^="追加快捷输入："]') as HTMLElement | null
    expect(menu?.className).toContain("w-80")
    expect(menu?.getAttribute("data-side")).toBe("top")
    expect(item).toBeTruthy()
    expect(item?.textContent).toBe("这是一段非常长的片段内容，用来验证菜单中只显示预…")
    expect(item?.querySelector('[data-quick-input-action="send"]')).toBeNull()
  })

  it("does not render the knowledge base action button without actions", () => {
    const html = renderToStaticMarkup(
      <AgentComposer
        draft=""
        disabled={false}
        canSend={false}
        sending={false}
        cancelPhase="idle"
        onDraftChange={vi.fn()}
        onInputKeyDown={vi.fn()}
        onSubmit={vi.fn()}
        onCancelTurn={vi.fn()}
        onForceKillTurn={vi.fn()}
      />,
    )

    expect(html).not.toContain("知识库")
  })

  it("sends direct knowledge base actions from the composer menu", async () => {
    const onSendCommand = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          knowledgeBaseActions={[{
            label: "汲取来源",
            description: "扫描 .raw/ 变更来源并导入到 wiki。",
            action: "send",
            commandText: "/wiki ingest",
          }]}
          onKnowledgeBaseCommand={onSendCommand}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    openKnowledgeBaseMenu(container)
    const item = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((node) => node.textContent === "汲取来源") as HTMLElement
    expect(item).toBeTruthy()

    await act(async () => {
      item.click()
    })

    expect(onSendCommand).toHaveBeenCalledWith("/wiki ingest")
  })

  it("opens source manager from the knowledge base menu without sending a command", async () => {
    const onOpenSourceManager = vi.fn()
    const onSendCommand = vi.fn()
    const onDraftChange = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          knowledgeBaseActions={[{
            label: "汲取来源",
            description: "扫描 .raw/ 变更来源并导入到 wiki。",
            action: "send",
            commandText: "/wiki ingest",
          }]}
          onKnowledgeBaseCommand={onSendCommand}
          onOpenKnowledgeBaseSourceManager={onOpenSourceManager}
          onDraftChange={onDraftChange}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    openKnowledgeBaseMenu(container)
    const item = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((node) => node.textContent === "资料管理") as HTMLElement
    expect(item).toBeTruthy()

    await act(async () => {
      item.click()
    })

    expect(onOpenSourceManager).toHaveBeenCalledTimes(1)
    expect(onSendCommand).not.toHaveBeenCalled()
    expect(onDraftChange).not.toHaveBeenCalled()
  })

  it("shows knowledge base command descriptions in hover cards", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          knowledgeBaseActions={[{
            label: "汲取来源",
            description: "扫描 .raw/ 变更来源并导入到 wiki。",
            action: "send",
            commandText: "/wiki ingest",
          }]}
          onKnowledgeBaseCommand={vi.fn()}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    openKnowledgeBaseMenu(container)
    const item = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((node) => node.textContent === "汲取来源") as HTMLElement
    expect(item).toBeTruthy()

    await hoverElement(item)

    expect(document.body.textContent).toContain("/wiki ingest")
    expect(document.body.textContent).toContain("扫描 .raw/ 变更来源并导入到 wiki。")
  })

  it("sends hot refresh from the knowledge base action menu", async () => {
    const onSendCommand = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={false}
          cancelPhase="idle"
          knowledgeBaseActions={[{
            label: "刷新热点",
            description: "更新 wiki/hot.md 的近期事实和活跃主题。",
            action: "send",
            commandText: "/wiki hot",
          }]}
          onKnowledgeBaseCommand={onSendCommand}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    openKnowledgeBaseMenu(container)
    const item = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((node) => node.textContent === "刷新热点") as HTMLElement
    expect(item).toBeTruthy()

    await act(async () => {
      item.click()
    })

    expect(onSendCommand).toHaveBeenCalledWith("/wiki hot")
  })

  it("keeps knowledge base actions available while a turn is sending", async () => {
    const onSendCommand = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft=""
          disabled={false}
          canSend={false}
          sending={true}
          cancelPhase="idle"
          knowledgeBaseActions={[{
            label: "汲取来源",
            description: "扫描 .raw/ 变更来源并导入到 wiki。",
            action: "send",
            commandText: "/wiki ingest",
          }]}
          onKnowledgeBaseCommand={onSendCommand}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="知识库"]')
    expect(trigger).toBeTruthy()
    expect(trigger?.disabled).toBe(false)

    openKnowledgeBaseMenu(container)
    const item = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((node) => node.textContent === "汲取来源") as HTMLElement
    expect(item).toBeTruthy()

    await act(async () => {
      item.click()
    })

    expect(onSendCommand).toHaveBeenCalledWith("/wiki ingest")
  })

  it("inserts query command and focuses the composer textarea", async () => {
    const onDraftChange = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft="请 "
          disabled={false}
          canSend={true}
          sending={false}
          cancelPhase="idle"
          knowledgeBaseActions={[{
            label: "查询知识库",
            description: "插入查询指令，继续输入要检索的问题。",
            action: "insert",
            commandText: "/wiki query ",
          }]}
          onKnowledgeBaseCommand={vi.fn()}
          onDraftChange={onDraftChange}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()
    textarea!.focus()
    textarea!.setSelectionRange(2, 2)
    openKnowledgeBaseMenu(container)
    const item = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((node) => node.textContent === "查询知识库") as HTMLElement
    expect(item).toBeTruthy()

    await act(async () => {
      item.click()
      await wait(0)
    })

    expect(onDraftChange).toHaveBeenCalledWith("请 /wiki query ")
    expect(document.activeElement?.tagName).toBe("TEXTAREA")
  })

  it("closes the slash menu with Escape without changing the draft", async () => {
    const onDraftChange = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft="Run /status"
          disabled={false}
          canSend={true}
          sending={false}
          cancelPhase="idle"
          slashCandidates={[
            {
              name: "status",
              description: "Show agent status",
              kind: "command",
              source: "builtin",
            },
          ]}
          onDraftChange={onDraftChange}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()
    textarea!.setSelectionRange(11, 11)
    textarea!.dispatchEvent(new Event("select", { bubbles: true }))
    expect(container.textContent).toContain("/status")

    await act(async () => {
      textarea!.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
      }))
    })

    expect(onDraftChange).not.toHaveBeenCalled()
    expect(container.querySelector('[aria-label="Agent slash menu"]')).toBeNull()
  })

  it("keeps normal Enter submission when no slash menu is active", async () => {
    const onInputKeyDown = vi.fn()
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft="Send this message"
          disabled={false}
          canSend={true}
          sending={false}
          cancelPhase="idle"
          slashCandidates={[
            {
              name: "status",
              description: "Show agent status",
              kind: "command",
              source: "builtin",
            },
          ]}
          onDraftChange={vi.fn()}
          onInputKeyDown={onInputKeyDown}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()

    await act(async () => {
      textarea!.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
      }))
    })

    expect(onInputKeyDown).toHaveBeenCalled()
  })

  it("closes the slash menu when clicking outside the composer", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const outside = document.createElement("button")
    outside.type = "button"
    outside.textContent = "outside"
    document.body.appendChild(outside)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AgentComposer
          draft="Run /status"
          disabled={false}
          canSend={true}
          sending={false}
          cancelPhase="idle"
          slashCandidates={[
            {
              name: "status",
              description: "Show agent status",
              kind: "command",
              source: "builtin",
            },
          ]}
          onDraftChange={vi.fn()}
          onInputKeyDown={vi.fn()}
          onSubmit={vi.fn()}
          onCancelTurn={vi.fn()}
          onForceKillTurn={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")
    expect(textarea).not.toBeNull()
    textarea!.setSelectionRange(11, 11)
    await act(async () => {
      textarea!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    expect(container.textContent).toContain("Show agent status")

    await act(async () => {
      outside.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }))
    })

    expect(container.textContent).not.toContain("Show agent status")
  })
})

function clickButton(container: HTMLElement, label: string) {
  const button = container.querySelector(`button[aria-label="${label}"]`)
  expect(button).toBeTruthy()
  act(() => {
    button?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function openPermissionMenu(container: HTMLElement) {
  const trigger = container.querySelector('button[aria-label^="权限模式"]')
  expect(trigger).toBeTruthy()
  act(() => {
    trigger?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }))
    trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

function openAttachmentMenu(container: HTMLElement) {
  const trigger = container.querySelector('button[aria-label="添加附件"]')
  expect(trigger).toBeTruthy()
  act(() => {
    trigger?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }))
    trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

function openKnowledgeBaseMenu(container: HTMLElement) {
  const trigger = container.querySelector('button[aria-label="知识库"]')
  expect(trigger).toBeTruthy()
  act(() => {
    trigger?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }))
    trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

function openGitMenu(container: HTMLElement) {
  const trigger = container.querySelector('button[aria-label="Git"]')
  expect(trigger).toBeTruthy()
  act(() => {
    trigger?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }))
    trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

function openQuickInputMenu(container: HTMLElement) {
  const trigger = container.querySelector('button[aria-label="快捷输入"]')
  expect(trigger).toBeTruthy()
  act(() => {
    trigger?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }))
    trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

function getPermissionModeItem(mode: string) {
  const item = document.querySelector(`[data-mode="${mode}"]`)
  expect(item).toBeTruthy()
  return item as HTMLElement
}

async function hoverPermissionMode(mode: string) {
  await hoverElement(getPermissionModeItem(mode))
}

async function hoverElement(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }))
    element.dispatchEvent(new MouseEvent("pointerenter", { bubbles: false }))
    element.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }))
    element.focus()
    await wait(120)
  })
}

function withPath<T extends File>(file: T, path: string): T {
  Object.defineProperty(file, "path", {
    configurable: true,
    value: path,
  })
  return file
}

function quickInputItem(id: string, content: string) {
  return {
    id,
    schemaVersion: 1 as const,
    content,
    sortOrder: 10,
    createdAt: "2026-06-25T00:00:00.000Z",
    updatedAt: "2026-06-25T00:00:00.000Z",
  }
}

function imageFile(bytes: readonly number[], name: string, type: "image/png" | "image/webp"): File {
  const file = new File([new Uint8Array(bytes)], name, { type })
  Object.defineProperty(file, "arrayBuffer", {
    configurable: true,
    value: () => Promise.resolve(new Uint8Array(bytes).buffer),
  })
  return file
}

function createPasteEvent(input: {
  readonly items: Array<{
    readonly kind: string
    readonly type: string
    readonly getAsFile: () => File | null
  }>
  readonly text?: string
}): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true })
  Object.defineProperty(event, "clipboardData", {
    configurable: true,
    value: {
      items: input.items,
      getData: (type: string) => type === "text/plain" ? input.text ?? "" : "",
    },
  })
  return event
}

function createDropEvent(files: readonly File[]): Event {
  return createFileDragEvent("drop", files)
}

function createFileDragEvent(
  type: "dragover" | "drop",
  files: readonly File[],
  types: readonly string[] = ["Files"],
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, "dataTransfer", {
    configurable: true,
    value: {
      files,
      types,
      dropEffect: "none",
    },
  })
  return event
}

function createWorkspaceTreeDragEvent(
  type: "dragover" | "drop",
  payload: string,
  types = [WORKSPACE_FILE_TREE_DRAG_TYPE],
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, "dataTransfer", {
    configurable: true,
    value: {
      files: [],
      types,
      dropEffect: "none",
      getData: (requestedType: string) => requestedType === WORKSPACE_FILE_TREE_DRAG_TYPE ? payload : "",
    },
  })
  return event
}

function installShellBridge(
  filePathForDroppedFile: (file: File) => string | null = (file) =>
    (file as File & { readonly path?: string }).path ?? null,
  options?: {
    readonly chooseAttachments?: ReturnType<typeof vi.fn>
    readonly resolveAttachmentPaths?: ReturnType<typeof vi.fn>
    readonly resolveWorkspaceTreePaths?: ReturnType<typeof vi.fn>
    readonly voiceAvailable?: boolean
  },
) {
  const filesByPath = new Map<string, File>()
  const filePathForDroppedFileMock = vi.fn((file: File) => {
    const resolvedPath = filePathForDroppedFile(file)
    if (resolvedPath) filesByPath.set(resolvedPath, file)
    return resolvedPath
  })
  const resolveAttachmentPaths = options?.resolveAttachmentPaths ?? vi.fn(async ({ paths }: {
    readonly paths: readonly string[]
  }) => ({
    attachments: paths.map((path, sourceIndex) => {
      const file = filesByPath.get(path)
      const directory = file?.size === 0 && !file.type
      return {
        sourceIndex,
        ref: directory ? {
          version: 2 as const,
          attachmentId: `directory-${sourceIndex}`,
          kind: "directory" as const,
          path,
          name: file?.name ?? path.split("/").at(-1) ?? path,
          byteSize: 0,
        } : {
          version: 2 as const,
          attachmentId: `file-${sourceIndex}`,
          kind: "file" as const,
          name: file?.name ?? path.split("/").at(-1) ?? path,
          byteSize: file?.size ?? 0,
          mimeType: file?.type || undefined,
          sha256: "1".repeat(64),
        },
      }
    }),
    rejectedCount: 0,
  }))
  const chooseAttachments = options?.chooseAttachments ?? vi.fn(async () => ({
    attachments: [],
    rejectedCount: 0,
  }))
  const stageClipboardImage = vi.fn(async ({ name }: { readonly name?: string }) => ({
    attachments: [{
      sourceIndex: 0,
      ref: {
        version: 2 as const,
        attachmentId: `clipboard-${name ?? "image"}`,
        kind: "image" as const,
        name: name ?? "clipboard.png",
        byteSize: 3,
        mimeType: "image/png" as const,
        previewUrl: "synapse-agent-artifact://local/clipboard/preview.png",
        thumbnailUrl: "synapse-agent-artifact://local/clipboard/thumbnail.png",
        sha256: "1".repeat(64),
      },
    }],
    rejectedCount: 0,
  }))
  const releaseAttachments = vi.fn().mockResolvedValue({ releasedCount: 1 })
  ;(window as unknown as {
    synapse?: {
      shell: {
        filePathForDroppedFile: typeof filePathForDroppedFileMock
      }
      voice: {
        status: { get: () => Promise<unknown> }
        session: { sign: () => Promise<unknown> }
      }
      agent: {
        chooseAttachments: typeof chooseAttachments
        resolveAttachmentPaths: typeof resolveAttachmentPaths
        workspaceTree: {
          resolve: NonNullable<typeof options>["resolveWorkspaceTreePaths"]
        }
        stageClipboardImage: typeof stageClipboardImage
        releaseAttachments: typeof releaseAttachments
      }
    }
  }).synapse = {
    shell: {
      filePathForDroppedFile: filePathForDroppedFileMock,
    },
    voice: {
      status: {
        get: vi.fn(async () => ({ available: options?.voiceAvailable ?? true })),
      },
      session: {
        sign: vi.fn(async () => ({ url: "wss://asr.example/session", voiceId: "voice-1", expiredAt: 0 })),
      },
    },
    agent: {
      chooseAttachments,
      resolveAttachmentPaths,
      workspaceTree: {
        resolve: options?.resolveWorkspaceTreePaths ?? vi.fn(async () => ({ scopeId: "scope-1", paths: [] })),
      },
      stageClipboardImage,
      releaseAttachments,
    },
  }
  return filePathForDroppedFileMock
}
