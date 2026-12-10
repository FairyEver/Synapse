// @vitest-environment jsdom

import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MarkdownCommentComposerPopover,
  type CommentComposerAnchorSummary,
} from './markdown-comment-composer-popover'

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let activeRoot: Root | null = null
let activeHost: HTMLElement | null = null
let activeBoundary: HTMLElement | null = null

afterEach(() => {
  act(() => {
    activeRoot?.unmount()
  })
  activeRoot = null
  activeHost?.remove()
  activeHost = null
  activeBoundary?.remove()
  activeBoundary = null
  vi.restoreAllMocks()
})

function domRect(input: {
  readonly left?: number
  readonly top?: number
  readonly width: number
  readonly height: number
}): DOMRect {
  const left = input.left ?? 0
  const top = input.top ?? 0
  return {
    x: left,
    y: top,
    left,
    top,
    width: input.width,
    height: input.height,
    right: left + input.width,
    bottom: top + input.height,
    toJSON: () => ({}),
  } as DOMRect
}

function renderComposer({
  initialValue = '',
  submitting = false,
  error = null,
  compact = false,
  anchorSummary = { kind: 'text', label: '新增券主图预览与校验' },
  onSubmit = vi.fn(),
  onCancel = vi.fn(),
}: {
  readonly initialValue?: string
  readonly submitting?: boolean
  readonly error?: string | null
  readonly compact?: boolean
  readonly anchorSummary?: CommentComposerAnchorSummary | null
  readonly onSubmit?: () => void
  readonly onCancel?: () => void
} = {}) {
  const host = document.createElement('div')
  const boundary = document.createElement('div')
  const anchor = document.createElement('span')
  anchor.textContent = '新增券主图预览与校验'
  boundary.appendChild(anchor)
  document.body.appendChild(boundary)
  document.body.appendChild(host)
  activeBoundary = boundary
  activeHost = host

  const nativeRect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function () {
      if (this === boundary) return domRect({ left: 0, top: 0, width: 900, height: 700 })
      if (this === anchor) return domRect({ left: 120, top: 140, width: 160, height: 22 })
      if (this.hasAttribute('data-markdown-comment-composer-popover')) {
        return domRect({ width: 344, height: 184 })
      }
      return nativeRect.call(this)
    }
  )

  const boundaryRef = { current: boundary }

  function Harness() {
    const [value, setValue] = useState(initialValue)
    return (
      <MarkdownCommentComposerPopover
        anchor={anchor}
        anchorSummary={anchorSummary}
        boundaryRef={boundaryRef}
        compact={compact}
        value={value}
        submitting={submitting}
        error={error}
        onValueChange={setValue}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />
    )
  }

  activeRoot = createRoot(host)
  act(() => {
    activeRoot!.render(<Harness />)
  })

  return { host, boundary, anchor, onSubmit, onCancel }
}

function popoverEl(): HTMLElement {
  const el = document.querySelector<HTMLElement>(
    '[data-markdown-comment-composer-popover="true"]'
  )
  if (!el) throw new Error('Expected composer popover')
  return el
}

function textareaEl(): HTMLTextAreaElement {
  const el = popoverEl().querySelector<HTMLTextAreaElement>('textarea')
  if (!el) throw new Error('Expected composer textarea')
  return el
}

function buttonByText(label: string): HTMLButtonElement {
  const button = Array.from(popoverEl().querySelectorAll('button')).find(
    (candidate) => candidate.textContent?.trim() === label
  )
  if (!button) throw new Error(`Missing button: ${label}`)
  return button
}

function typeIntoTextarea(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'value'
  )?.set
  act(() => {
    setter?.call(textarea, value)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function pressButton(button: HTMLButtonElement) {
  act(() => {
    button.click()
  })
}

describe('MarkdownCommentComposerPopover', () => {
  it('renders a full-width secondary HeroUI textarea, overlay shadow, and anchor context', () => {
    renderComposer({
      anchorSummary: { kind: 'text', label: '  新增券主图\n  预览与校验  ' },
    })

    const popover = popoverEl()
    const textarea = textareaEl()
    const anchorContext = popover.querySelector(
      '[data-markdown-comment-composer-anchor="true"]'
    )

    expect(popover.className).toContain('shadow-overlay')
    expect(popover.className).toContain('rounded-2xl')
    expect(popover.getAttribute('data-placement')).toBe('bottom')
    expect(textarea.className).toContain('textarea--secondary')
    expect(textarea.className).toContain('textarea--full-width')
    expect(anchorContext?.textContent).toContain('引用')
    expect(anchorContext?.textContent).toContain('新增券主图 预览与校验')
  })

  it('renders image anchor context and uses horizontal placement', () => {
    renderComposer({
      anchorSummary: { kind: 'image', label: '券主图示例.png' },
    })

    const popover = popoverEl()
    const anchorContext = popover.querySelector(
      '[data-markdown-comment-composer-anchor="true"]'
    )
    expect(anchorContext?.textContent).toContain('图片')
    expect(anchorContext?.textContent).toContain('券主图示例.png')
    expect(popover.getAttribute('data-placement')).toBe('right')
  })

  it('guards Enter submission against IME composition and Safari keyCode 229, while supporting Enter and Cmd/Ctrl+Enter', () => {
    const onSubmit = vi.fn()
    renderComposer({ initialValue: '检查主图尺寸', onSubmit })
    const textarea = textareaEl()

    // Shift+Enter should not submit
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })
      )
    })
    expect(onSubmit).not.toHaveBeenCalled()

    // Active IME composition should not submit
    act(() => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      Object.defineProperty(event, 'isComposing', { value: true })
      textarea.dispatchEvent(event)
    })
    expect(onSubmit).not.toHaveBeenCalled()

    // Safari WebKit bug 165004 fallback (keyCode 229) should not submit
    act(() => {
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        keyCode: 229,
        bubbles: true,
      })
      textarea.dispatchEvent(event)
    })
    expect(onSubmit).not.toHaveBeenCalled()

    // Normal Enter submits
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      )
    })
    expect(onSubmit).toHaveBeenCalledTimes(1)

    // Ctrl+Enter also submits
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })
      )
    })
    expect(onSubmit).toHaveBeenCalledTimes(2)
  })

  it('closes immediately on Escape, cancel, close button, or outside click when draft is empty', () => {
    const onCancel = vi.fn()
    const { boundary } = renderComposer({ onCancel })

    act(() => {
      boundary.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(onCancel).toHaveBeenCalledTimes(1)

    pressButton(buttonByText('取消'))
    expect(onCancel).toHaveBeenCalledTimes(2)

    const closeBtn = popoverEl().querySelector<HTMLButtonElement>(
      'button[aria-label="关闭评论框"]'
    )
    expect(closeBtn).not.toBeNull()
    pressButton(closeBtn!)
    expect(onCancel).toHaveBeenCalledTimes(3)
  })

  it('shows inline discard confirmation instead of silently dropping a non-empty draft', () => {
    const onCancel = vi.fn()
    const { boundary } = renderComposer({ initialValue: '重要评审意见', onCancel })
    const textarea = textareaEl()

    // Outside click triggers inline discard confirmation
    act(() => {
      boundary.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(onCancel).not.toHaveBeenCalled()
    expect(
      popoverEl().querySelector('[data-markdown-comment-discard-confirm="true"]')
    ).not.toBeNull()

    // Clicking 继续编辑 returns focus to textarea and keeps draft
    pressButton(buttonByText('继续编辑'))
    expect(
      popoverEl().querySelector('[data-markdown-comment-discard-confirm="true"]')
    ).toBeNull()
    expect(document.activeElement).toBe(textarea)
    expect(textarea.value).toBe('重要评审意见')

    // Pressing Escape asks for confirmation; typing dismisses confirmation
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    })
    expect(
      popoverEl().querySelector('[data-markdown-comment-discard-confirm="true"]')
    ).not.toBeNull()
    typeIntoTextarea(textarea, '重要评审意见（补充）')
    expect(
      popoverEl().querySelector('[data-markdown-comment-discard-confirm="true"]')
    ).toBeNull()

    // Confirming 放弃 invokes onCancel
    pressButton(buttonByText('取消'))
    pressButton(buttonByText('放弃'))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('renders error feedback with invalid textarea state and disables controls while submitting', () => {
    const onCancel = vi.fn()
    renderComposer({
      initialValue: '待发送内容',
      error: '网络异常，请重试',
      submitting: true,
      onCancel,
    })

    const alert = popoverEl().querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('网络异常，请重试')
    expect(textareaEl().getAttribute('aria-invalid')).toBe('true')
    expect(textareaEl().disabled).toBe(true)
    expect(popoverEl().textContent).toContain('提交中')

    act(() => {
      popoverEl().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    })
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('docks cleanly in compact mode and omits desktop keyboard shortcut hints', () => {
    renderComposer({ compact: true })
    const popover = popoverEl()
    expect(popover.getAttribute('data-placement')).toBe('docked')
    expect(popover.className).toContain('bottom-2')
    expect(popover.querySelector('kbd')).toBeNull()
  })
})
