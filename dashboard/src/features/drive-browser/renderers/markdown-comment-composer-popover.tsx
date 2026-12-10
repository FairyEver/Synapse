import { Button, CloseButton, Kbd, Spinner, TextArea } from '@heroui/react'
import { AlertCircle } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'

const COMMENT_COMPOSER_GAP = 8
const COMMENT_COMPOSER_VIEWPORT_INSET = 8
const TEXTAREA_MIN_HEIGHT = 76
const TEXTAREA_MAX_HEIGHT = 192

type CommentComposerRect = Pick<
  DOMRect,
  'top' | 'right' | 'bottom' | 'left' | 'width' | 'height'
>

export type CommentComposerAnchorSummary = {
  readonly kind: 'text' | 'image'
  readonly label: string
}

export type CommentComposerPlacement = 'bottom' | 'top' | 'right' | 'left'

export type CommentComposerAxis = 'vertical' | 'horizontal'

export type CommentComposerPosition = {
  readonly top: number
  readonly left: number
  readonly placement?: CommentComposerPlacement
}

export function MarkdownCommentComposerPopover({
  anchor,
  anchorSummary,
  boundaryRef,
  compact = false,
  value,
  submitting,
  error,
  onValueChange,
  onSubmit,
  onCancel,
}: {
  readonly anchor: Element | Range | null
  readonly anchorSummary?: CommentComposerAnchorSummary | null
  readonly boundaryRef: RefObject<HTMLElement | null>
  readonly compact?: boolean
  readonly value: string
  readonly submitting: boolean
  readonly error: string | null
  readonly onValueChange: (value: string) => void
  readonly onSubmit: () => void
  readonly onCancel: () => void
}) {
  const composerRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const frameRef = useRef<number | null>(null)
  const hasFocusedRef = useRef(false)
  const [position, setPosition] = useState<CommentComposerPosition | null>(null)
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false)
  const [discardAttention, setDiscardAttention] = useState(false)

  const preferredAxis: CommentComposerAxis =
    anchorSummary?.kind === 'image' ? 'horizontal' : 'vertical'
  const isVisible = compact || position !== null
  const hasDraft = value.trim().length > 0

  const measure = useCallback(() => {
    if (compact) return
    const composer = composerRef.current
    const anchorRect = getCommentComposerAnchorRect(anchor)
    if (!composer || !anchorRect) {
      setPosition((current) => (current === null ? current : null))
      return
    }
    const composerRect = composer.getBoundingClientRect()
    if (composerRect.width <= 0 || composerRect.height <= 0) return
    const boundaryRect = getCommentComposerBoundaryRect(boundaryRef.current)
    const next = resolveCommentComposerPosition(
      anchorRect,
      boundaryRect,
      composerRect,
      COMMENT_COMPOSER_GAP,
      preferredAxis
    )
    setPosition((current) => (samePosition(current, next) ? current : next))
  }, [anchor, boundaryRef, compact, preferredAxis])

  const scheduleMeasure = useCallback(() => {
    if (compact || frameRef.current !== null) return
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null
      measure()
    })
  }, [compact, measure])

  useLayoutEffect(() => {
    if (compact) {
      setPosition(null)
      return
    }
    measure()
  }, [compact, measure])

  useLayoutEffect(() => {
    if (!isVisible || hasFocusedRef.current) return
    hasFocusedRef.current = true
    textareaRef.current?.focus({ preventScroll: true })
  }, [isVisible])

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    const supportsFieldSizing =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('field-sizing', 'content')
    if (!supportsFieldSizing) {
      textarea.style.height = 'auto'
      const nextHeight = Math.min(
        TEXTAREA_MAX_HEIGHT,
        Math.max(TEXTAREA_MIN_HEIGHT, textarea.scrollHeight)
      )
      textarea.style.height = `${nextHeight}px`
      scheduleMeasure()
    }
  }, [scheduleMeasure, value])

  useEffect(() => {
    if (!hasDraft && discardConfirmOpen) {
      setDiscardConfirmOpen(false)
    }
  }, [discardConfirmOpen, hasDraft])

  useEffect(() => {
    if (!discardAttention) return
    const timer = window.setTimeout(() => setDiscardAttention(false), 260)
    return () => window.clearTimeout(timer)
  }, [discardAttention])

  const requestClose = useCallback(() => {
    if (submitting) return
    if (!hasDraft) {
      onCancel()
      return
    }
    setDiscardConfirmOpen(true)
    setDiscardAttention(false)
    window.requestAnimationFrame(() => setDiscardAttention(true))
  }, [hasDraft, onCancel, submitting])

  const keepEditing = useCallback(() => {
    setDiscardConfirmOpen(false)
    setDiscardAttention(false)
    textareaRef.current?.focus({ preventScroll: true })
  }, [])

  const confirmDiscard = useCallback(() => {
    if (submitting) return
    setDiscardConfirmOpen(false)
    onCancel()
  }, [onCancel, submitting])

  const triggerSubmit = useCallback(() => {
    if (!hasDraft || submitting) return
    setDiscardConfirmOpen(false)
    onSubmit()
  }, [hasDraft, onSubmit, submitting])

  useEffect(() => {
    if (compact) return
    const composer = composerRef.current
    if (!composer) return
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(scheduleMeasure)
    observer?.observe(composer)
    if (anchor instanceof Element) observer?.observe(anchor)
    if (boundaryRef.current) observer?.observe(boundaryRef.current)
    document.addEventListener('scroll', scheduleMeasure, true)
    window.addEventListener('resize', scheduleMeasure)
    return () => {
      observer?.disconnect()
      document.removeEventListener('scroll', scheduleMeasure, true)
      window.removeEventListener('resize', scheduleMeasure)
      if (frameRef.current !== null)
        window.cancelAnimationFrame(frameRef.current)
    }
  }, [anchor, boundaryRef, compact, scheduleMeasure])

  useEffect(() => {
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const composer = composerRef.current
      if (!composer) return
      const target = event.target
      if (target instanceof Node && composer.contains(target)) return
      requestClose()
    }
    document.addEventListener('pointerdown', handleOutsidePointerDown)
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown)
    }
  }, [requestClose])

  const handleTextareaKeyDown = (
    event: ReactKeyboardEvent<HTMLTextAreaElement>
  ) => {
    const isSubmitKey =
      (event.key === 'Enter' && !event.shiftKey) ||
      (event.key === 'Enter' && (event.metaKey || event.ctrlKey))

    if (isSubmitKey) {
      event.preventDefault()
      if (event.nativeEvent.isComposing || event.keyCode === 229) return
      triggerSubmit()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (discardConfirmOpen) {
        keepEditing()
      } else {
        requestClose()
      }
    }
  }

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    if (discardConfirmOpen) {
      keepEditing()
    } else {
      requestClose()
    }
  }

  const normalizedSummaryLabel = anchorSummary?.label
    ? anchorSummary.label.replace(/\s+/gu, ' ').trim()
    : ''

  return createPortal(
    <div
      ref={composerRef}
      role='dialog'
      aria-label='添加评论'
      aria-hidden={isVisible ? undefined : true}
      data-markdown-comment-composer-popover='true'
      data-markdown-comment-draft-composer='true'
      data-placement={compact ? 'docked' : position?.placement}
      data-discard-confirm={discardConfirmOpen ? 'true' : undefined}
      className={cn(
        'fixed z-50 flex flex-col gap-2.5 rounded-2xl border border-border/80 bg-overlay p-3 text-overlay-foreground shadow-overlay',
        compact
          ? 'inset-x-2 bottom-2 w-auto p-3.5'
          : 'w-[344px] max-w-[calc(100vw-16px)]',
        !isVisible && 'invisible pointer-events-none',
        discardAttention && 'ring-2 ring-warning/60 transition-shadow motion-reduce:transition-none'
      )}
      style={
        compact
          ? undefined
          : { top: position?.top ?? 0, left: position?.left ?? 0 }
      }
      onClick={(event) => event.stopPropagation()}
      onKeyDown={handleDialogKeyDown}
    >
      <div className='flex min-w-0 items-center justify-between gap-2.5 px-0.5'>
        {normalizedSummaryLabel ? (
          <div
            data-markdown-comment-composer-anchor='true'
            title={normalizedSummaryLabel}
            className='flex min-w-0 flex-1 items-center gap-1.5 text-xs leading-snug text-muted'
          >
            <span
              aria-hidden='true'
              className={cn(
                'h-3.5 w-0.5 shrink-0 rounded-full',
                anchorSummary?.kind === 'image' ? 'bg-accent' : 'bg-warning'
              )}
            />
            <span className='shrink-0'>
              {anchorSummary?.kind === 'image' ? '图片' : '引用'}
            </span>
            <span className='min-w-0 truncate font-medium text-foreground'>
              {normalizedSummaryLabel}
            </span>
          </div>
        ) : (
          <span className='text-xs font-medium text-muted'>添加评论</span>
        )}
        <CloseButton
          aria-label='关闭评论框'
          isDisabled={submitting}
          onPress={requestClose}
        />
      </div>

      <TextArea
        fullWidth
        variant='secondary'
        ref={textareaRef}
        rows={3}
        value={value}
        aria-label='添加评论'
        aria-invalid={error ? true : undefined}
        data-invalid={error ? 'true' : undefined}
        placeholder='输入评论内容…'
        disabled={submitting}
        className='min-h-[76px] max-h-48 resize-none field-sizing-content'
        onChange={(event) => {
          if (discardConfirmOpen) setDiscardConfirmOpen(false)
          onValueChange(event.currentTarget.value)
        }}
        onKeyDown={handleTextareaKeyDown}
      />

      {error ? (
        <div
          role='alert'
          className='flex items-start gap-1.5 rounded-xl bg-danger-soft px-3 py-2 text-xs leading-relaxed text-danger'
        >
          <AlertCircle className='mt-0.5 size-3.5 shrink-0' aria-hidden='true' />
          <span>{error}</span>
        </div>
      ) : null}

      {discardConfirmOpen ? (
        <div
          role='region'
          aria-label='确认放弃草稿'
          data-markdown-comment-discard-confirm='true'
          className='flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-secondary py-1.5 pl-3 pr-2'
        >
          <span className='text-xs font-medium text-foreground'>
            放弃这条未发送的评论？
          </span>
          <div className='ml-auto flex items-center gap-1.5'>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              isDisabled={submitting}
              onPress={keepEditing}
            >
              继续编辑
            </Button>
            <Button
              type='button'
              variant='danger-soft'
              size='sm'
              isDisabled={submitting}
              onPress={confirmDiscard}
            >
              放弃
            </Button>
          </div>
        </div>
      ) : (
        <div className='flex items-center justify-between gap-2'>
          {!compact ? (
            <div
              aria-hidden='true'
              className='hidden min-w-0 items-center gap-2 text-xs text-muted sm:inline-flex'
            >
              <span className='inline-flex items-center gap-1 whitespace-nowrap'>
                <Kbd className='h-5 min-w-5 rounded-md px-1.5 text-[11px]'>
                  <Kbd.Abbr keyValue='enter' />
                </Kbd>
                发送
              </span>
              <span className='inline-flex items-center gap-1 whitespace-nowrap'>
                <Kbd className='h-5 rounded-md px-1.5 text-[11px]'>
                  <Kbd.Abbr keyValue='shift' />
                  <Kbd.Abbr keyValue='enter' />
                </Kbd>
                换行
              </span>
            </div>
          ) : null}
          <div className='ml-auto flex items-center gap-1.5'>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              isDisabled={submitting}
              onPress={requestClose}
            >
              取消
            </Button>
            <Button
              data-drive-telemetry-event='web.drive.comment.create'
              type='button'
              variant='primary'
              size='sm'
              isDisabled={!hasDraft || submitting}
              onPress={triggerSubmit}
            >
              {submitting ? (
                <>
                  <Spinner size='sm' color='current' />
                  <span>提交中</span>
                </>
              ) : (
                '评论'
              )}
            </Button>
          </div>
        </div>
      )}
    </div>,
    document.body
  )
}

export function resolveCommentComposerPosition(
  anchorRect: CommentComposerRect,
  boundaryRect: CommentComposerRect,
  composerSize: Pick<DOMRect, 'width' | 'height'>,
  gap = COMMENT_COMPOSER_GAP,
  preferredAxis: CommentComposerAxis = 'vertical'
): CommentComposerPosition | null {
  const maxLeft = boundaryRect.right - composerSize.width
  const maxTop = boundaryRect.bottom - composerSize.height
  if (maxLeft < boundaryRect.left || maxTop < boundaryRect.top) return null

  const centeredTop = clamp(
    anchorRect.top + (anchorRect.height - composerSize.height) / 2,
    boundaryRect.top,
    maxTop
  )
  const alignedLeft = clamp(anchorRect.left, boundaryRect.left, maxLeft)
  const centeredLeft = clamp(
    anchorRect.left + (anchorRect.width - composerSize.width) / 2,
    boundaryRect.left,
    maxLeft
  )

  const verticalLeft = preferredAxis === 'vertical' ? alignedLeft : centeredLeft

  const bottomCandidate = {
    placement: 'bottom' as const,
    available: boundaryRect.bottom - anchorRect.bottom,
    required: composerSize.height + gap,
    position: {
      top: anchorRect.bottom + gap,
      left: verticalLeft,
      placement: 'bottom' as const,
    },
  }
  const topCandidate = {
    placement: 'top' as const,
    available: anchorRect.top - boundaryRect.top,
    required: composerSize.height + gap,
    position: {
      top: anchorRect.top - gap - composerSize.height,
      left: verticalLeft,
      placement: 'top' as const,
    },
  }
  const rightCandidate = {
    placement: 'right' as const,
    available: boundaryRect.right - anchorRect.right,
    required: composerSize.width + gap,
    position: {
      top: centeredTop,
      left: anchorRect.right + gap,
      placement: 'right' as const,
    },
  }
  const leftCandidate = {
    placement: 'left' as const,
    available: anchorRect.left - boundaryRect.left,
    required: composerSize.width + gap,
    position: {
      top: centeredTop,
      left: anchorRect.left - gap - composerSize.width,
      placement: 'left' as const,
    },
  }

  const candidates =
    preferredAxis === 'horizontal'
      ? [rightCandidate, leftCandidate, bottomCandidate, topCandidate]
      : [bottomCandidate, topCandidate, rightCandidate, leftCandidate]

  const fitting = candidates.find(
    (candidate) => candidate.available >= candidate.required
  )
  if (fitting) return fitting.position

  const fallback = candidates.reduce((best, candidate) =>
    candidate.available > best.available ? candidate : best
  )
  return {
    top: clamp(fallback.position.top, boundaryRect.top, maxTop),
    left: clamp(fallback.position.left, boundaryRect.left, maxLeft),
    placement: fallback.placement,
  }
}

function getCommentComposerAnchorRect(
  anchor: Element | Range | null
): CommentComposerRect | null {
  if (!anchor) return null
  if (!(anchor instanceof Element) && typeof anchor.getClientRects === 'function') {
    const rects = Array.from(anchor.getClientRects()).filter(
      (rect) => rect.width > 0 || rect.height > 0
    )
    if (rects.length > 0) {
      const top = Math.min(...rects.map((rect) => rect.top))
      const bottom = Math.max(...rects.map((rect) => rect.bottom))
      const left = rects[0]!.left
      const right = Math.max(...rects.map((rect) => rect.right))
      return {
        top,
        bottom,
        left,
        right,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
      }
    }
  }
  const rect = anchor.getBoundingClientRect()
  return rect.width > 0 || rect.height > 0 ? rect : null
}

function getCommentComposerBoundaryRect(
  boundary: HTMLElement | null
): CommentComposerRect {
  const viewport = {
    top: COMMENT_COMPOSER_VIEWPORT_INSET,
    right: window.innerWidth - COMMENT_COMPOSER_VIEWPORT_INSET,
    bottom: window.innerHeight - COMMENT_COMPOSER_VIEWPORT_INSET,
    left: COMMENT_COMPOSER_VIEWPORT_INSET,
  }
  const boundaryRect = boundary?.getBoundingClientRect()
  const top = Math.max(viewport.top, boundaryRect?.top ?? viewport.top)
  const right = Math.min(viewport.right, boundaryRect?.right ?? viewport.right)
  const bottom = Math.min(
    viewport.bottom,
    boundaryRect?.bottom ?? viewport.bottom
  )
  const left = Math.max(viewport.left, boundaryRect?.left ?? viewport.left)
  return {
    top,
    right,
    bottom,
    left,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function samePosition(
  left: CommentComposerPosition | null,
  right: CommentComposerPosition | null
): boolean {
  return (
    left === right ||
    Boolean(
      left &&
      right &&
      left.top === right.top &&
      left.left === right.left &&
      left.placement === right.placement
    )
  )
}
