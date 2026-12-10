import '@/styles/globals.css'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import {
  MarkdownCommentComposerPopover,
  type CommentComposerAnchorSummary,
} from './markdown-comment-composer-popover'

const LONG_UNBROKEN_QUOTE =
  'https://example.com/very-long-unbroken-segment-for-coupon-preview-validation-rules-that-must-truncate-inside-header'

afterEach(() => {
  vi.restoreAllMocks()
})

function ComposerFixture({
  compact = false,
  anchorSummary = { kind: 'text', label: LONG_UNBROKEN_QUOTE },
  error = null,
  onSubmit = vi.fn(),
  onCancel = vi.fn(),
}: {
  readonly compact?: boolean
  readonly anchorSummary?: CommentComposerAnchorSummary
  readonly error?: string | null
  readonly onSubmit?: () => void
  readonly onCancel?: () => void
}) {
  const boundaryRef = useRef<HTMLDivElement | null>(null)
  const [anchorEl, setAnchorEl] = useState<HTMLSpanElement | null>(null)
  const [value, setValue] = useState('')

  return (
    <div
      ref={boundaryRef}
      className='relative h-[680px] w-full overflow-auto bg-surface p-6'
    >
      <p className='text-sm text-foreground'>
        创建优惠券时，原有的券名称与面额规则保持不变，
        <span
          ref={setAnchorEl}
          data-testid='anchor-span'
          className='rounded bg-warning/25 px-1'
        >
          新增券主图预览与校验
        </span>
        ，上传后实时回显裁剪效果。
      </p>
      {anchorEl ? (
        <MarkdownCommentComposerPopover
          anchor={anchorEl}
          anchorSummary={anchorSummary}
          boundaryRef={boundaryRef}
          compact={compact}
          value={value}
          submitting={false}
          error={error}
          onValueChange={setValue}
          onSubmit={onSubmit}
          onCancel={onCancel}
        />
      ) : null}
    </div>
  )
}

async function waitForElement<T extends HTMLElement>(selector: string): Promise<T> {
  let element: T | null = null
  await expect
    .poll(() => {
      element = document.querySelector<T>(selector)
      return element !== null
    })
    .toBe(true)
  return element!
}

describe('MarkdownCommentComposerPopover geometry in Chromium', () => {
  it('renders full-width textarea, concentric radii, overlay shadow, auto-grow, and inline discard guard on desktop', async () => {
    await page.viewport(1280, 900)
    const onCancel = vi.fn()
    await render(<ComposerFixture onCancel={onCancel} />)

    const popover = await waitForElement<HTMLElement>(
      '[data-markdown-comment-composer-popover="true"]'
    )
    const textarea = await waitForElement<HTMLTextAreaElement>(
      '[data-markdown-comment-composer-popover="true"] textarea'
    )
    const closeButton = await waitForElement<HTMLButtonElement>(
      '[data-markdown-comment-composer-popover="true"] button[aria-label="关闭评论框"]'
    )
    const submitButton = Array.from(popover.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === '评论'
    )!

    await expect
      .poll(() => popover.getAttribute('aria-hidden'))
      .toBeNull()

    const popoverStyle = getComputedStyle(popover)
    const textareaStyle = getComputedStyle(textarea)
    const popoverRect = popover.getBoundingClientRect()
    const textareaRect = textarea.getBoundingClientRect()
    const closeRect = closeButton.getBoundingClientRect()
    const submitRect = submitButton.getBoundingClientRect()
    const innerWidth =
      popoverRect.width -
      parseFloat(popoverStyle.paddingLeft) -
      parseFloat(popoverStyle.paddingRight) -
      parseFloat(popoverStyle.borderLeftWidth) -
      parseFloat(popoverStyle.borderRightWidth)

    // TextArea fills the popover content width (fixes the missing fullWidth regression)
    expect(Math.abs(textareaRect.width - innerWidth)).toBeLessThanOrEqual(2)
    // Outer radius exceeds inner field radius and has HeroUI overlay shadow
    expect(parseFloat(popoverStyle.borderTopLeftRadius)).toBeGreaterThan(
      parseFloat(textareaStyle.borderTopLeftRadius)
    )
    expect(popoverStyle.boxShadow).not.toBe('none')
    // Long unbroken quote truncates cleanly without pushing CloseButton or Submit out
    expect(closeRect.right).toBeLessThanOrEqual(popoverRect.right + 0.5)
    expect(submitRect.right).toBeLessThanOrEqual(popoverRect.right + 0.5)
    expect(popover.scrollWidth).toBeLessThanOrEqual(popover.clientWidth + 1)

    // Typing multi-line content expands the auto-growing textarea
    const initialHeight = textarea.getBoundingClientRect().height
    await userEvent.type(
      textarea,
      '第一行评论内容{Shift>}{Enter}{/Shift}第二行内容{Shift>}{Enter}{/Shift}第三行内容{Shift>}{Enter}{/Shift}第四行内容{Shift>}{Enter}{/Shift}第五行内容'
    )
    await expect
      .poll(() => textarea.getBoundingClientRect().height)
      .toBeGreaterThan(initialHeight)

    // Clicking outside with non-empty draft opens inline discard confirmation
    const anchorSpan = await waitForElement<HTMLElement>(
      '[data-testid="anchor-span"]'
    )
    await userEvent.click(anchorSpan)

    const discardBar = await waitForElement<HTMLElement>(
      '[data-markdown-comment-discard-confirm="true"]'
    )
    expect(discardBar.getBoundingClientRect().right).toBeLessThanOrEqual(
      popover.getBoundingClientRect().right + 0.5
    )
    expect(onCancel).not.toHaveBeenCalled()

    const discardButton = Array.from(discardBar.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === '放弃'
    )!
    await userEvent.click(discardButton)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('docks cleanly inside a 390px narrow viewport without overflow', async () => {
    await page.viewport(390, 844)
    await render(<ComposerFixture compact error='网络异常，请重试' />)

    const popover = await waitForElement<HTMLElement>(
      '[data-markdown-comment-composer-popover="true"]'
    )
    const textarea = await waitForElement<HTMLTextAreaElement>(
      '[data-markdown-comment-composer-popover="true"] textarea'
    )

    const popoverRect = popover.getBoundingClientRect()
    const popoverStyle = getComputedStyle(popover)
    const innerWidth =
      popoverRect.width -
      parseFloat(popoverStyle.paddingLeft) -
      parseFloat(popoverStyle.paddingRight) -
      parseFloat(popoverStyle.borderLeftWidth) -
      parseFloat(popoverStyle.borderRightWidth)

    expect(popover.getAttribute('data-placement')).toBe('docked')
    expect(popoverRect.left).toBeGreaterThanOrEqual(0)
    expect(popoverRect.right).toBeLessThanOrEqual(390.5)
    expect(popoverRect.bottom).toBeLessThanOrEqual(844.5)
    expect(Math.abs(textarea.getBoundingClientRect().width - innerWidth)).toBeLessThanOrEqual(2)
    expect(popover.scrollWidth).toBeLessThanOrEqual(popover.clientWidth + 1)
  })
})
