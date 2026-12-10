import '../reader.css'
import {
  Panel,
  Separator as PanelSeparator,
  Group,
} from 'react-resizable-panels'
import { Drawer } from '@heroui/react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import 'github-markdown-css/github-markdown-light.css'
import {
  MARKDOWN_READER_BODY_CLASSNAME,
  MARKDOWN_READING_BODY_CLASSNAME,
} from './markdown-body-presentation'
import {
  isDriveCommentableMarkdownItem,
  type DriveAnnotationSelectorsV2,
  type DriveAnnotationTargetDto,
  type DriveBrowserCollaborationCapabilityDto,
  type DriveBrowserEditDto,
  type DriveBrowserItemDto,
  type DriveBrowserPreviewDto,
  type DriveMarkdownOutlineItemDto,
  type DriveMarkdownProjectionImageDto,
  type DriveCollaborationJoinContext,
} from '@synapse/shared'
import { ListTree, MessageSquare, MessageSquarePlus } from 'lucide-react'
import {
  ImageLightbox,
  type ImageLightboxPreview,
} from '@/components/image-lightbox'
import { useFilePreviewLayoutMode } from '@/features/file-browser/preview/file-preview-layout'
import { createBrowserUuid } from '@/lib/browser-compat'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'
import type { DriveAnnotationContext } from '../use-drive-annotations'
import { useDriveAnnotations } from '../use-drive-annotations'
import { useDriveMessages } from '../use-drive-messages'
import { usePendingDriveDiscussion } from '../use-drive-discussion-location'
import { DriveMessagesSection } from '../drive-messages-section'
import { useDriveCollaboration } from '../collaboration/use-drive-collaboration'
import { DriveCodeRenderer } from './lazy-drive-renderers'
import { syncDriveHierarchicalListMarkers } from './drive-hierarchical-list-markers'
import type { DriveRendererEditContext } from './drive-renderer-shell'
import {
  renderMarkdownAnnotationHtml,
  resolveMarkdownAnnotationTextRange,
} from './markdown-annotation-render'
import {
  createMarkdownAnnotationAnchorFromSelection,
  createMarkdownImageAnnotationAnchor,
} from './markdown-annotation-target'
import {
  DriveCommentsRail,
  getCommentActionErrorMessage,
  type DriveCommentsRailItem,
} from '../drive-comments-rail'
import { MarkdownImageFallbacks } from './markdown-image-fallback'
import {
  MarkdownImageCommentsOverlay,
  type MarkdownImageThreadMarker,
} from './markdown-image-comments-overlay'
import {
  MarkdownCommentComposerPopover,
  type CommentComposerAnchorSummary,
} from './markdown-comment-composer-popover'
import { InlineToolbar, type InlineToolbarAction } from './inline-toolbar'
import {
  renderDriveMermaidDiagrams,
  restoreDriveMermaidDiagrams,
} from './markdown-mermaid-renderer'
import {
  createMarkdownRenderedDomRange,
  createMarkdownRenderedTextModel,
  type MarkdownRenderedTextModel,
  type MarkdownRenderedTextSegment,
} from './markdown-rendered-text'
import {
  DriveDocumentOutlineTree,
  flattenDriveDocumentOutline,
} from './drive-document-outline'
import {
  useRegisterDriveRendererToolbarItems,
  type DriveRendererToolbarItem,
} from './drive-renderer-toolbar-context'
// Keep compact defaults while allowing the outline to expand with the viewport.
const MARKDOWN_OUTLINE_PANEL_DEFAULT_SIZE = '224px'
const MARKDOWN_OUTLINE_PANEL_MIN_SIZE = '160px'
const MARKDOWN_OUTLINE_PANEL_MAX_SIZE = '50%'
const MARKDOWN_COMMENTS_PANEL_DEFAULT_SIZE = '384px'
const MARKDOWN_COMMENTS_PANEL_MIN_SIZE = '320px'
const MARKDOWN_COMMENTS_PANEL_MAX_SIZE = '480px'
const COMMENT_SCROLL_SAFE_INSET = 24
const USER_DOCUMENT_SCROLL_IDLE_DELAY_MS = 160
type MarkdownDocumentScrollSource = 'idle' | 'user' | 'outline'
type MarkdownWidthMode = 'reading' | 'wide'
type MarkdownAnnotationOverlayRect = {
  readonly key: string
  readonly kind: 'thread' | 'pending'
  readonly threadId: string | null
  readonly visible: boolean
  readonly top: number
  readonly left: number
  readonly width: number
  readonly height: number
}
type DriveMarkdownRendererProps = {
  readonly current: DriveBrowserItemDto
  readonly preview: DriveBrowserPreviewDto
  readonly edit?: DriveBrowserEditDto | null
  readonly annotationContext?: DriveAnnotationContext
  readonly editContext?: DriveRendererEditContext
  readonly collaboration?: DriveBrowserCollaborationCapabilityDto | null
  readonly collaborationContext?: DriveCollaborationJoinContext
}
export function DriveMarkdownRenderer(props: DriveMarkdownRendererProps) {
  const renderedHtml = props.preview.html?.trim()
  if (!renderedHtml) {
    return (
      <DriveCodeRenderer
        current={props.current}
        preview={props.preview}
        edit={props.edit}
        editContext={props.editContext}
        collaboration={props.collaboration}
        collaborationContext={props.collaborationContext}
      />
    )
  }
  return <DriveMarkdownBody {...props} renderedHtml={renderedHtml} />
}
const EMPTY_OUTLINE: readonly DriveMarkdownOutlineItemDto[] = []
const EMPTY_PROJECTION_IMAGES: readonly DriveMarkdownProjectionImageDto[] = []

function DriveMarkdownBody({
  current,
  preview,
  edit,
  annotationContext,
  editContext,
  collaboration,
  collaborationContext,
  renderedHtml,
}: DriveMarkdownRendererProps & {
  readonly renderedHtml: string
}) {
  const liveCollaboration = useDriveCollaboration({
    itemId: current.id,
    context: collaborationContext ?? { kind: 'owner', itemId: current.id },
    capability: collaboration,
    onEpochReloadRequired: editContext?.reload,
  })
  const livePreviewHtml = liveCollaboration.state?.preview?.html
  const effectiveRenderedHtml = useMemo(
    () =>
      livePreviewHtml !== undefined
        ? restoreDriveMarkdownRelativeImageSources(
            livePreviewHtml,
            preview.relativeImages ?? []
          )
        : renderedHtml,
    [livePreviewHtml, preview.relativeImages, renderedHtml]
  )
  const outline =
    liveCollaboration.state?.preview?.outline ?? preview.outline ?? EMPTY_OUTLINE
  const projection =
    liveCollaboration.state?.preview?.projection ?? preview.markdownProjection
  const collaborationTextMatchesProjection =
    Boolean(liveCollaboration.session) &&
    (liveCollaboration.state?.preview
      ? liveCollaboration.state.preview.stateVector ===
        liveCollaboration.session!.getEncodedStateVector()
      : preview.text === liveCollaboration.session!.getText())
  const documentScrollRef = useRef<HTMLDivElement | null>(null)
  const documentInnerRef = useRef<HTMLDivElement | null>(null)
  const documentContentRef = useRef<HTMLDivElement | null>(null)
  const outlineScrollRef = useRef<HTMLElement | null>(null)
  const commentAnchorLayerRef = useRef<HTMLDivElement | null>(null)
  const documentScrollFrameRef = useRef<number | null>(null)
  const documentScrollSourceRef = useRef<MarkdownDocumentScrollSource>('idle')
  const userDocumentScrollIdleTimerRef = useRef<number | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const messagesSectionRef = useRef<HTMLElement | null>(null)
  const selectionRangeRef = useRef<Range | null>(null)
  const commentsTouchedRef = useRef(false)
  const renderedTextModelCacheRef = useRef<{
    readonly root: HTMLElement
    readonly html: string
    readonly projection: typeof projection
    readonly model: MarkdownRenderedTextModel
  } | null>(null)
  const layoutMode = useFilePreviewLayoutMode()
  const isCompact = layoutMode === 'compact'
  const outlineItems = useMemo(
    () => flattenDriveDocumentOutline(outline),
    [outline]
  )
  const isAuthenticated = useAuthStore((state) => state.auth.isAuthenticated)
  const annotationsEnabled = isDriveCommentableMarkdownItem(current)
  const effectiveAnnotationContext = annotationsEnabled
    ? annotationContext
    : undefined
  const annotationStateKey = driveMarkdownAnnotationStateKey(
    current.id,
    edit?.currentVersionId ?? null,
    effectiveAnnotationContext
  )
  const annotations = useDriveAnnotations(effectiveAnnotationContext)
  const messages = useDriveMessages(effectiveAnnotationContext)
  const [outlineOpen, setOutlineOpen] = useState(true)
  const [commentsOpen, setCommentsOpen] = useState(false)
  const [compactPanel, setCompactPanel] = useState<
    'outline' | 'comments' | null
  >(null)
  const [widthMode, setWidthMode] = useState<MarkdownWidthMode>('reading')
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null)
  const pendingDiscussion = usePendingDriveDiscussion()
  useEffect(() => {
    const target = pendingDiscussion?.location
    if (
      !pendingDiscussion ||
      target?.kind !== 'annotation' ||
      annotations.loading ||
      annotations.refreshing ||
      annotations.error
    )
      return
    const thread = 'shortCode' in target
      ? annotations.threads.find((entry) =>
          entry.comments.some(
            (comment) => !comment.deleted && comment.shortCode === target.shortCode
          )
        )
      : annotations.threads.find((entry) => entry.id === target.threadId)
    if (!thread) {
      pendingDiscussion.unavailable('该评论已删除')
      return
    }
    setActiveThreadId(thread.id)
    if (isCompact) setCompactPanel('comments')
    else setCommentsOpen(true)
  }, [
    annotations.error,
    annotations.loading,
    annotations.refreshing,
    annotations.threads,
    isCompact,
    pendingDiscussion,
  ])
  const [pendingTarget, setPendingTarget] = useState<{
    readonly target: DriveAnnotationTargetDto
    readonly selectors: DriveAnnotationSelectorsV2
  } | null>(null)
  const [commentDraftOpen, setCommentDraftOpen] = useState(false)
  const [commentBody, setCommentBody] = useState('')
  const [commentCreateError, setCommentCreateError] = useState<string | null>(
    null
  )
  const [commentAnchorBaseOffset, setCommentAnchorBaseOffset] = useState(0)
  const [commentAnchoredDocumentHeight, setCommentAnchoredDocumentHeight] =
    useState(0)
  const [documentNaturalHeight, setDocumentNaturalHeight] = useState(0)
  const [activeOutlineId, setActiveOutlineId] = useState<string | null>(null)
  const [threadAnchorTopById, setThreadAnchorTopById] = useState<
    Record<string, number>
  >({})
  const [threadOverlayRects, setThreadOverlayRects] = useState<
    readonly MarkdownAnnotationOverlayRect[]
  >([])
  const [pendingOverlayRects, setPendingOverlayRects] = useState<
    readonly MarkdownAnnotationOverlayRect[]
  >([])
  const annotationOverlayRects = useMemo(
    () =>
      pendingOverlayRects.length === 0
        ? threadOverlayRects
        : [...threadOverlayRects, ...pendingOverlayRects],
    [pendingOverlayRects, threadOverlayRects]
  )
  const annotationOverlayRectsRef = useRef(annotationOverlayRects)
  annotationOverlayRectsRef.current = annotationOverlayRects
  const [textSelectionActive, setTextSelectionActive] = useState(false)
  const [previewImage, setPreviewImage] = useState<ImageLightboxPreview | null>(
    null
  )
  useEffect(() => {
    setActiveThreadId(null)
    setPendingTarget(null)
    selectionRangeRef.current = null
    setCommentDraftOpen(false)
    setCommentBody('')
    setCommentCreateError(null)
    setCommentAnchoredDocumentHeight(0)
    setDocumentNaturalHeight(0)
    setThreadAnchorTopById({})
    setThreadOverlayRects([])
    setPendingOverlayRects([])
    setTextSelectionActive(false)
    setPreviewImage(null)
    window.getSelection()?.removeAllRanges()
  }, [annotationStateKey])
  useEffect(() => {
    setActiveOutlineId((current) =>
      current && outlineItems.some((item) => item.id === current)
        ? current
        : (outlineItems[0]?.id ?? null)
    )
  }, [outlineItems])
  useEffect(() => {
    setCompactPanel(null)
  }, [layoutMode])
  const annotated = useMemo(
    () =>
      renderMarkdownAnnotationHtml(
        effectiveRenderedHtml,
        annotations.threads,
        liveCollaboration.state?.checkpointVersionId ??
          edit?.currentVersionId ??
          null,
        collaborationTextMatchesProjection &&
          liveCollaboration.session &&
          projection
          ? {
              sourceText: liveCollaboration.session.text.toString(),
              projection,
              resolveCrdtRange: liveCollaboration.session.resolveRelativeRange,
            }
          : null,
        projection
      ),
    [
      annotations.threads,
      collaborationTextMatchesProjection,
      edit?.currentVersionId,
      effectiveRenderedHtml,
      liveCollaboration.session,
      liveCollaboration.state?.checkpointVersionId,
      liveCollaboration.state?.preview?.stateVector,
      projection,
    ]
  )
  const annotatedHtmlProperty = useMemo(
    () => ({ __html: annotated.html }),
    [annotated.html]
  )
  useLayoutEffect(() => {
    const root = bodyRef.current
    if (root) syncDriveHierarchicalListMarkers(root)
  }, [annotated.html, isCompact])
  const getRenderedTextModel = useCallback(
    (root: HTMLElement): MarkdownRenderedTextModel => {
      const cached = renderedTextModelCacheRef.current
      if (
        cached &&
        cached.root === root &&
        cached.html === annotated.html &&
        cached.projection === projection &&
        isRenderedTextModelConnected(cached.model)
      ) {
        return cached.model
      }
      const model = createMarkdownRenderedTextModel(root, projection)
      renderedTextModelCacheRef.current = {
        root,
        html: annotated.html,
        projection,
        model,
      }
      return model
    },
    [annotated.html, projection]
  )
  useEffect(() => {
    const root = bodyRef.current
    if (!root) return
    const controller = new AbortController()
    void renderDriveMermaidDiagrams({ root, signal: controller.signal }).then(
      (mutated) => {
        if (!controller.signal.aborted && mutated) {
          renderedTextModelCacheRef.current = null
        }
      }
    )
    return () => {
      controller.abort()
      if (restoreDriveMermaidDiagrams(root)) {
        renderedTextModelCacheRef.current = null
      }
    }
  }, [annotated.html, isCompact])
  const canCommentAnnotations =
    effectiveAnnotationContext?.context === 'owner' ||
    Boolean(effectiveAnnotationContext?.canComment)
  const canCreateAnnotation =
    annotationsEnabled &&
    Boolean(effectiveAnnotationContext) &&
    canCommentAnnotations &&
    (effectiveAnnotationContext?.context === 'owner' || isAuthenticated)
  const resolvedByThreadId = useMemo(
    () => new Map(annotated.resolved.map((item) => [item.threadId, item])),
    [annotated.resolved]
  )
  const sortedThreads = useMemo(() => {
    return [...annotations.threads].sort((a, b) => {
      const first = resolvedByThreadId.get(a.id)
      const second = resolvedByThreadId.get(b.id)
      const firstPosition = first?.range?.start
      const secondPosition = second?.range?.start
      if (
        typeof firstPosition === 'number' &&
        typeof secondPosition === 'number' &&
        firstPosition !== secondPosition
      ) {
        return firstPosition - secondPosition
      }
      if (
        typeof firstPosition === 'number' &&
        typeof secondPosition !== 'number'
      )
        return -1
      if (
        typeof firstPosition !== 'number' &&
        typeof secondPosition === 'number'
      )
        return 1
      return Date.parse(a.createdAt) - Date.parse(b.createdAt)
    })
  }, [annotations.threads, resolvedByThreadId])
  const effectiveThreads = useMemo(
    () =>
      sortedThreads.map((thread) => {
        const resolved = resolvedByThreadId.get(thread.id)
        const effectiveAnchor =
          thread.anchor && resolved?.positionStatus
            ? {
                ...thread.anchor,
                positionStatus: resolved.positionStatus,
                quoteStatus: resolved.quoteStatus ?? thread.anchor.quoteStatus,
                resolvedSourceRange: resolved.sourceRange ?? null,
                resolvedRenderedRange:
                  resolved.renderedRange ?? thread.anchor.resolvedRenderedRange,
                confidence: resolved.confidence ?? thread.anchor.confidence,
              }
            : thread.anchor
        return !resolved
          ? thread
          : {
              ...thread,
              anchorStatus: resolved.anchorStatus,
              anchor: effectiveAnchor,
            }
      }),
    [resolvedByThreadId, sortedThreads]
  )
  const railThreads = useMemo(
    (): readonly DriveCommentsRailItem[] =>
      effectiveThreads.map((effectiveThread) => {
        const resolved = resolvedByThreadId.get(effectiveThread.id)
        return {
          thread: effectiveThread,
          placement:
            resolved?.anchorStatus !== 'orphaned' &&
            typeof threadAnchorTopById[effectiveThread.id] === 'number'
              ? {
                  status: 'positioned',
                  anchorTop: threadAnchorTopById[effectiveThread.id],
                }
              : { status: 'unavailable' },
        }
      }),
    [effectiveThreads, resolvedByThreadId, threadAnchorTopById]
  )
  const navigableThreadIds = useMemo(
    () =>
      railThreads
        .filter(
          (item) =>
            item.placement.status === 'positioned' &&
            item.thread.anchorStatus !== 'orphaned'
        )
        .map((item) => item.thread.id),
    [railThreads]
  )
  const activeNavigableIndex = activeThreadId
    ? navigableThreadIds.indexOf(activeThreadId)
    : -1
  const previousThreadId =
    activeNavigableIndex > 0
      ? (navigableThreadIds[activeNavigableIndex - 1] ?? null)
      : null
  const nextThreadId =
    activeNavigableIndex === -1
      ? (navigableThreadIds[0] ?? null)
      : (navigableThreadIds[activeNavigableIndex + 1] ?? null)
  const commentCount = railThreads.length
  const imageThreadMarkers = useMemo<
    readonly MarkdownImageThreadMarker[]
  >(() => {
    const threadIdsByImageId = new Map<string, string[]>()
    for (const thread of sortedThreads) {
      const resolved = resolvedByThreadId.get(thread.id)
      if (
        thread.target.kind !== 'image' ||
        resolved?.anchorStatus !== 'attached' ||
        !resolved.imageId
      )
        continue
      const threadIds = threadIdsByImageId.get(resolved.imageId) ?? []
      threadIds.push(thread.id)
      threadIdsByImageId.set(resolved.imageId, threadIds)
    }
    return [...threadIdsByImageId].map(([imageId, threadIds]) => ({
      imageId,
      threadIds,
    }))
  }, [resolvedByThreadId, sortedThreads])
  const activeImageId = activeThreadId
    ? (resolvedByThreadId.get(activeThreadId)?.imageId ?? null)
    : null
  useEffect(() => {
    if (
      !activeThreadId ||
      railThreads.some((item) => item.thread.id === activeThreadId)
    )
      return
    setActiveThreadId(null)
  }, [activeThreadId, railThreads])
  const measureAnnotationLayout = useCallback(() => {
    const root = bodyRef.current
    if (!root) return
    const rootRect = root.getBoundingClientRect()
    const documentScroller = documentScrollRef.current
    const scrollerRect = documentScroller?.getBoundingClientRect()
    if (documentScroller && scrollerRect) {
      const nextBaseOffset = Math.round(
        rootRect.top - scrollerRect.top + documentScroller.scrollTop
      )
      setCommentAnchorBaseOffset((current) =>
        current === nextBaseOffset ? current : nextBaseOffset
      )
      const contentHeight =
        documentContentRef.current?.getBoundingClientRect().height ?? 0
      const documentInnerStyle = documentInnerRef.current
        ? window.getComputedStyle(documentInnerRef.current)
        : null
      const paddingBottom = documentInnerStyle
        ? Number.parseFloat(documentInnerStyle.paddingBottom) || 0
        : 0
      const messagesHeight =
        messagesSectionRef.current?.getBoundingClientRect().height ?? 0
      const nextNaturalHeight = Math.ceil(
        nextBaseOffset + contentHeight + messagesHeight + paddingBottom
      )
      setDocumentNaturalHeight((current) =>
        current === nextNaturalHeight ? current : nextNaturalHeight
      )
    }
    let hasAttachedTextThreads = false
    let hasAttachedImageThreads = false
    for (const item of annotated.resolved) {
      if (item.anchorStatus === 'orphaned') continue
      if (item.imageId) hasAttachedImageThreads = true
      else if (item.range) hasAttachedTextThreads = true
    }
    const nextAnchors: Record<string, number> = {}
    const nextRects: MarkdownAnnotationOverlayRect[] = []
    if (hasAttachedTextThreads || hasAttachedImageThreads) {
      const renderedTextModel = hasAttachedTextThreads
        ? getRenderedTextModel(root)
        : null
      const renderedTextSegments = renderedTextModel?.segments ?? []
      const visibleImagesById = hasAttachedImageThreads
        ? collectVisibleMarkdownCommentImages(root)
        : null
      for (const item of annotated.resolved) {
        if (item.anchorStatus === 'orphaned') continue
        if (item.imageId) {
          const imageElement = visibleImagesById?.get(item.imageId) ?? null
          if (imageElement)
            nextAnchors[item.threadId] =
              imageElement.getBoundingClientRect().top - rootRect.top
          continue
        }
        if (!item.range) continue
        const rects = measureRenderedTextRange(
          root,
          renderedTextSegments,
          item.range,
          rootRect
        )
        if (rects.length === 0) continue
        nextAnchors[item.threadId] = rects[0].top
        rects.forEach((rect, index) => {
          nextRects.push({
            key: `${item.threadId}-${index}`,
            kind: 'thread',
            threadId: item.threadId,
            ...rect,
          })
        })
      }
    }
    setThreadAnchorTopById((current) =>
      sameNumberRecord(current, nextAnchors) ? current : nextAnchors
    )
    setThreadOverlayRects((current) =>
      sameOverlayRects(current, nextRects) ? current : nextRects
    )
  }, [annotated.resolved, getRenderedTextModel])
  const measurePendingTargetOverlay = useCallback(() => {
    const root = bodyRef.current
    if (!root || pendingTarget?.target.kind !== 'textRange') {
      setPendingOverlayRects((current) =>
        current.length === 0 ? current : []
      )
      return
    }
    const rootRect = root.getBoundingClientRect()
    const renderedTextModel = getRenderedTextModel(root)
    const pending = resolveMarkdownAnnotationTextRange(
      pendingTarget.target,
      renderedTextModel.text
    )
    const nextRects: MarkdownAnnotationOverlayRect[] = []
    if (pending.range) {
      measureRenderedTextRange(
        root,
        renderedTextModel.segments,
        pending.range,
        rootRect
      ).forEach((rect, index) => {
        nextRects.push({
          key: `pending-${index}`,
          kind: 'pending',
          threadId: null,
          ...rect,
        })
      })
    }
    setPendingOverlayRects((current) =>
      sameOverlayRects(current, nextRects) ? current : nextRects
    )
  }, [getRenderedTextModel, pendingTarget])
  const measureAnnotationLayoutRef = useRef(measureAnnotationLayout)
  measureAnnotationLayoutRef.current = measureAnnotationLayout
  const measurePendingTargetOverlayRef = useRef(measurePendingTargetOverlay)
  measurePendingTargetOverlayRef.current = measurePendingTargetOverlay
  useEffect(() => {
    if (!liveCollaboration.state?.annotationRevision) return
    void annotations.invalidate()
  }, [liveCollaboration.state?.annotationRevision])
  useEffect(() => {
    if (!liveCollaboration.state?.messageRevision) return
    void messages.invalidate()
  }, [liveCollaboration.state?.messageRevision])
  useLayoutEffect(() => {
    measureAnnotationLayout()
  }, [commentsOpen, isCompact, measureAnnotationLayout, outlineOpen, widthMode])
  useLayoutEffect(() => {
    measurePendingTargetOverlay()
  }, [
    commentsOpen,
    isCompact,
    measurePendingTargetOverlay,
    outlineOpen,
    widthMode,
  ])
  useEffect(() => {
    const root = bodyRef.current
    if (!root || typeof ResizeObserver === 'undefined') return
    let frame: number | null = null
    const scheduleMeasurement = () => {
      if (frame !== null) return
      frame = window.requestAnimationFrame(() => {
        frame = null
        measureAnnotationLayoutRef.current()
        measurePendingTargetOverlayRef.current()
      })
    }
    const handleInnerScroll = (event: Event) => {
      const target = event.target
      if (
        target instanceof HTMLElement &&
        target !== root &&
        !target.hasAttribute('data-drive-markdown-table-scroll') &&
        target.tagName !== 'PRE'
      ) {
        return
      }
      scheduleMeasurement()
    }
    const observer = new ResizeObserver(scheduleMeasurement)
    observer.observe(root)
    if (messagesSectionRef.current) observer.observe(messagesSectionRef.current)
    root.addEventListener('scroll', handleInnerScroll, {
      capture: true,
      passive: true,
    })
    return () => {
      observer.disconnect()
      root.removeEventListener('scroll', handleInnerScroll, true)
      if (frame !== null) window.cancelAnimationFrame(frame)
    }
  }, [isCompact])
  useEffect(() => {
    if (
      isCompact ||
      commentsTouchedRef.current ||
      annotations.threads.length === 0
    )
      return
    setCommentsOpen(true)
  }, [annotations.threads.length, isCompact])
  const setCommentPanelOpen = useCallback(
    (open: boolean) => {
      if (isCompact) {
        setCompactPanel(open ? 'comments' : null)
        return
      }
      commentsTouchedRef.current = true
      setCommentsOpen(open)
    },
    [isCompact]
  )
  const setOutlinePanelOpen = useCallback(
    (open: boolean) => {
      if (isCompact) {
        setCompactPanel(open ? 'outline' : null)
        return
      }
      setOutlineOpen(open)
    },
    [isCompact]
  )
  const clearPendingComment = useCallback(() => {
    setPendingTarget(null)
    selectionRangeRef.current = null
    setTextSelectionActive(false)
    setCommentDraftOpen(false)
    setCommentBody('')
    setCommentCreateError(null)
    window.getSelection()?.removeAllRanges()
    window.requestAnimationFrame(() => {
      document
        .querySelector<HTMLButtonElement>(
          '[data-markdown-comments-header="true"] button[aria-label="刷新评论"]'
        )
        ?.focus({ preventScroll: true })
    })
  }, [])
  const clearPendingSelectionAction = useCallback(() => {
    setPendingTarget(null)
    selectionRangeRef.current = null
    setTextSelectionActive(false)
    setCommentCreateError(null)
  }, [])
  const selectionToolbarActions = useMemo<readonly InlineToolbarAction[]>(
    () => [
      {
        id: 'add-comment',
        label: '添加评论',
        icon: MessageSquarePlus,
        onSelect: () => {
          setTextSelectionActive(false)
          window.getSelection()?.removeAllRanges()
          setCommentDraftOpen(true)
        },
      },
    ],
    []
  )
  const toolbarItems = useMemo<readonly DriveRendererToolbarItem[]>(() => {
    const items: DriveRendererToolbarItem[] = []
    if (outline.length > 0) {
      items.push({
        kind: 'toggle',
        id: 'markdown-outline',
        group: '文档导航',
        label: '目录',
        icon: ListTree,
        compactPlacement: 'primary',
        pressed: isCompact ? compactPanel === 'outline' : outlineOpen,
        onPressedChange: setOutlinePanelOpen,
      })
    }
    if (annotationsEnabled) {
      items.push({
        kind: 'toggle',
        id: 'markdown-comments',
        group: '文档导航',
        label: `批注 ${commentCount}`,
        icon: MessageSquare,
        compactPlacement: 'primary',
        pressed: isCompact ? compactPanel === 'comments' : commentsOpen,
        onPressedChange: setCommentPanelOpen,
      })
    }
    if (annotationsEnabled) {
      items.push({
        kind: 'button',
        id: 'markdown-messages',
        group: '文档导航',
        label: `留言 ${messages.messages.length}`,
        icon: MessageSquarePlus,
        compactPlacement: 'primary',
        variant: 'tertiary',
        onClick: () => {
          const section = messagesSectionRef.current
          if (!section) return
          section.scrollIntoView({ block: 'start', behavior: 'instant' })
          section.focus({ preventScroll: true })
        },
      })
    }
    if (!isCompact) {
      items.push({
        kind: 'menu',
        id: 'markdown-width-mode',
        label: '宽度',
        compactPlacement: 'primary',
        variant: 'ghost',
        selectedItemId: widthMode,
        items: [
          {
            id: 'reading',
            label: '阅读',
            onSelect: () => setWidthMode('reading'),
          },
          { id: 'wide', label: '宽屏', onSelect: () => setWidthMode('wide') },
        ],
      })
    }
    return items
  }, [
    annotationsEnabled,
    commentCount,
    commentsOpen,
    compactPanel,
    isCompact,
    messages.messages.length,
    outline.length,
    outlineOpen,
    setCommentPanelOpen,
    setOutlinePanelOpen,
    widthMode,
  ])
  useRegisterDriveRendererToolbarItems('markdown', toolbarItems)
  const scrollToThread = useCallback(
    (threadId: string) => {
      pendingDiscussion?.cancel()
      setActiveThreadId(threadId)
      const root = bodyRef.current
      const imageId = resolvedByThreadId.get(threadId)?.imageId
      const imageElement =
        root && imageId ? findVisibleMarkdownCommentImage(root, imageId) : null
      if (root && imageElement) {
        const rootRect = root.getBoundingClientRect()
        const imageRect = imageElement.getBoundingClientRect()
        scrollPreviewContainerToRect(root, {
          top: imageRect.top - rootRect.top,
          height: imageRect.height,
        })
        return
      }
      const overlayRect = findOverlayRectByThreadId(
        annotationOverlayRectsRef.current,
        threadId,
        root
      )
      if (!root || !overlayRect) return
      scrollPreviewContainerToRect(root, overlayRect)
    },
    [pendingDiscussion?.cancel, resolvedByThreadId]
  )
  const focusThreadFromDocument = (threadId: string) => {
    pendingDiscussion?.cancel()
    setCommentPanelOpen(true)
    setActiveThreadId(threadId)
  }
  const focusThreadFromRail = useCallback(
    (threadId: string) => {
      pendingDiscussion?.cancel()
      if (resolvedByThreadId.get(threadId)?.anchorStatus === 'orphaned') {
        setActiveThreadId(threadId)
        return
      }
      scrollToThread(threadId)
    },
    [pendingDiscussion?.cancel, resolvedByThreadId, scrollToThread]
  )
  const navigatePreviousThread = useMemo(
    () => (previousThreadId ? () => scrollToThread(previousThreadId) : undefined),
    [previousThreadId, scrollToThread]
  )
  const navigateNextThread = useMemo(
    () => (nextThreadId ? () => scrollToThread(nextThreadId) : undefined),
    [nextThreadId, scrollToThread]
  )
  const handleRefreshAnnotations = useCallback(() => {
    void annotations.refresh()
  }, [annotations.refresh])
  const syncSelectionActionFromCurrentSelection = useCallback(() => {
    if (!canCreateAnnotation || commentDraftOpen) return
    const root = bodyRef.current
    if (!root) return
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      if (!commentDraftOpen) clearPendingSelectionAction()
      return
    }
    const target = createMarkdownAnnotationAnchorFromSelection({
      root,
      selection,
      projection,
      renderedTextModel: getRenderedTextModel(root),
      epoch: liveCollaboration.state?.epoch,
      yText:
        liveCollaboration.session && collaborationTextMatchesProjection
          ? liveCollaboration.session.text
          : null,
    })
    if (!target) {
      if (!commentDraftOpen) clearPendingSelectionAction()
      return
    }
    pendingDiscussion?.cancel()
    selectionRangeRef.current = selection.getRangeAt(0).cloneRange()
    setPendingTarget((current) => {
      if (
        current &&
        current.target.kind === 'textRange' &&
        target.target.kind === 'textRange' &&
        current.target.range.start === target.target.range.start &&
        current.target.range.end === target.target.range.end &&
        current.target.quote.exact === target.target.quote.exact
      ) {
        return current
      }
      return target
    })
  }, [
    canCreateAnnotation,
    clearPendingSelectionAction,
    collaborationTextMatchesProjection,
    commentDraftOpen,
    getRenderedTextModel,
    liveCollaboration.session,
    liveCollaboration.state?.epoch,
    pendingDiscussion?.cancel,
    projection,
  ])
  useEffect(() => {
    if (!canCreateAnnotation) return
    const handleKeyUp = (event: KeyboardEvent) => {
      if (isEditableEventTarget(event.target)) return
      syncSelectionActionFromCurrentSelection()
    }
    document.addEventListener('keyup', handleKeyUp)
    return () => {
      document.removeEventListener('keyup', handleKeyUp)
    }
  }, [canCreateAnnotation, syncSelectionActionFromCurrentSelection])
  useEffect(() => {
    const syncTextSelectionState = () => {
      const root = bodyRef.current
      setTextSelectionActive(root ? hasSelectionWithin(root) : false)
    }
    document.addEventListener('selectionchange', syncTextSelectionState)
    return () =>
      document.removeEventListener('selectionchange', syncTextSelectionState)
  }, [])
  const updateActiveOutline = useCallback(() => {
    const scroller = documentScrollRef.current
    const body = bodyRef.current
    if (!scroller || !body || outlineItems.length === 0) return
    let nextActiveId = outlineItems[0]?.id ?? null
    if (
      scroller.scrollTop + scroller.clientHeight >=
      scroller.scrollHeight - 1
    ) {
      nextActiveId = outlineItems[outlineItems.length - 1]?.id ?? nextActiveId
    } else {
      const threshold = scroller.getBoundingClientRect().top + 24
      let low = 0
      let high = outlineItems.length - 1
      let bestIndex = -1
      while (low <= high) {
        const mid = (low + high) >>> 1
        let probe = mid
        let heading = findMarkdownHeadingById(body, outlineItems[probe]!.id)
        while (!heading && probe > low) {
          probe -= 1
          heading = findMarkdownHeadingById(body, outlineItems[probe]!.id)
        }
        if (!heading) {
          low = mid + 1
          continue
        }
        if (heading.getBoundingClientRect().top <= threshold) {
          bestIndex = probe
          low = mid + 1
        } else {
          high = probe - 1
        }
      }
      if (bestIndex >= 0) {
        nextActiveId = outlineItems[bestIndex]!.id
      }
    }
    setActiveOutlineId((current) =>
      current === nextActiveId ? current : nextActiveId
    )
  }, [outlineItems])
  const scheduleUserDocumentScrollIdle = useCallback(() => {
    if (userDocumentScrollIdleTimerRef.current !== null) {
      window.clearTimeout(userDocumentScrollIdleTimerRef.current)
    }
    userDocumentScrollIdleTimerRef.current = window.setTimeout(() => {
      userDocumentScrollIdleTimerRef.current = null
      if (documentScrollSourceRef.current === 'user')
        documentScrollSourceRef.current = 'idle'
    }, USER_DOCUMENT_SCROLL_IDLE_DELAY_MS)
  }, [])
  const markDocumentScrollAsUserControlled = useCallback(() => {
    pendingDiscussion?.cancel()
    documentScrollSourceRef.current = 'user'
    scheduleUserDocumentScrollIdle()
  }, [scheduleUserDocumentScrollIdle, pendingDiscussion?.cancel])
  const flushDocumentScrollEffects = useCallback(() => {
    documentScrollFrameRef.current = null
    const scroller = documentScrollRef.current
    if (!scroller) return
    if (documentScrollSourceRef.current === 'user') updateActiveOutline()
    if (documentScrollSourceRef.current === 'outline')
      documentScrollSourceRef.current = 'idle'
    setCommentAnchorLayerScrollTransform(
      commentAnchorLayerRef.current,
      scroller.scrollTop
    )
  }, [updateActiveOutline])
  const scheduleDocumentScrollEffects = useCallback(() => {
    if (documentScrollFrameRef.current !== null) return
    documentScrollFrameRef.current = window.requestAnimationFrame(
      flushDocumentScrollEffects
    )
  }, [flushDocumentScrollEffects])
  const handleDocumentScroll = useCallback(() => {
    if (documentScrollSourceRef.current === 'user')
      scheduleUserDocumentScrollIdle()
    scheduleDocumentScrollEffects()
  }, [scheduleDocumentScrollEffects, scheduleUserDocumentScrollIdle])
  const handleDocumentScrollKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (isMarkdownDocumentScrollKey(event.key))
        markDocumentScrollAsUserControlled()
    },
    [markDocumentScrollAsUserControlled]
  )
  useEffect(
    () => () => {
      if (documentScrollFrameRef.current !== null)
        window.cancelAnimationFrame(documentScrollFrameRef.current)
      if (userDocumentScrollIdleTimerRef.current !== null)
        window.clearTimeout(userDocumentScrollIdleTimerRef.current)
    },
    []
  )
  useLayoutEffect(() => {
    setCommentAnchorLayerScrollTransform(
      commentAnchorLayerRef.current,
      documentScrollRef.current?.scrollTop ?? 0
    )
  }, [commentsOpen, isCompact, outlineOpen, widthMode])
  useEffect(() => {
    if (!activeOutlineId) return
    const outlineScroller = outlineScrollRef.current
    const escapedId =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(activeOutlineId)
        : activeOutlineId.replace(/["\\]/gu, '\\$&')
    const activeLink =
      outlineScroller?.querySelector<HTMLElement>(
        `[data-markdown-outline-id="${escapedId}"]`
      ) ?? null
    if (!outlineScroller || !activeLink) return
    const scrollerRect = outlineScroller.getBoundingClientRect()
    const linkRect = activeLink.getBoundingClientRect()
    if (
      linkRect.top < scrollerRect.top ||
      linkRect.bottom > scrollerRect.bottom
    ) {
      activeLink.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    }
  }, [activeOutlineId])
  const scrollToOutlineItem = useCallback(
    (itemId: string) => {
      pendingDiscussion?.cancel()
      const scroller = documentScrollRef.current
      const body = bodyRef.current
      const heading = body ? findMarkdownHeadingById(body, itemId) : null
      if (!scroller || !heading) return
      const targetTop = Math.max(
        0,
        scroller.scrollTop +
          heading.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top -
          24
      )
      setActiveOutlineId(itemId)
      if (userDocumentScrollIdleTimerRef.current !== null) {
        window.clearTimeout(userDocumentScrollIdleTimerRef.current)
        userDocumentScrollIdleTimerRef.current = null
      }
      documentScrollSourceRef.current = 'outline'
      if (typeof scroller.scrollTo === 'function') {
        scroller.scrollTo({ top: targetTop, behavior: 'instant' })
      } else {
        scroller.scrollTop = targetTop
      }
      scheduleDocumentScrollEffects()
    },
    [scheduleDocumentScrollEffects, pendingDiscussion?.cancel]
  )
  const setCommentAnchorLayerRef = useCallback(
    (element: HTMLDivElement | null) => {
      commentAnchorLayerRef.current = element
      setCommentAnchorLayerScrollTransform(
        element,
        documentScrollRef.current?.scrollTop ?? 0
      )
    },
    []
  )
  const handleCommentsWheel = useCallback(
    (event: WheelEvent) => {
      if (event.deltaY === 0) return
      pendingDiscussion?.cancel()
      const scroller = documentScrollRef.current
      if (!scroller) return
      event.preventDefault()
      scroller.scrollTop += normalizeWheelDelta(event, scroller.clientHeight)
      scheduleDocumentScrollEffects()
    },
    [scheduleDocumentScrollEffects]
  )
  const startImageComment = useCallback(
    (image: DriveMarkdownProjectionImageDto) => {
      if (!projection) return
      const pending = createMarkdownImageAnnotationAnchor({
        image,
        projection,
        epoch: liveCollaboration.state?.epoch,
        yText:
          liveCollaboration.session && collaborationTextMatchesProjection
            ? liveCollaboration.session.text
            : null,
      })
      setPendingTarget(pending)
      selectionRangeRef.current = null
      setCommentCreateError(null)
      setCommentDraftOpen(true)
    },
    [
      collaborationTextMatchesProjection,
      liveCollaboration.session,
      liveCollaboration.state?.epoch,
      projection,
    ]
  )
  const focusImageThreads = useCallback(
    (marker: MarkdownImageThreadMarker) => {
      setCommentPanelOpen(true)
      const currentThreadIsOnImage = activeThreadId
        ? marker.threadIds.includes(activeThreadId)
        : false
      if (!currentThreadIsOnImage)
        setActiveThreadId(marker.threadIds[0] ?? null)
    },
    [activeThreadId, setCommentPanelOpen]
  )
  const openImagePreview = (image: HTMLImageElement) => {
    const root = bodyRef.current
    if (!root) return
    const entries = Array.from(
      root.querySelectorAll<HTMLImageElement>('img[src]')
    ).flatMap((element) => {
      const src = element.currentSrc || element.getAttribute('src')
      return src ? [{ element, image: { alt: element.alt, src } }] : []
    })
    const initialIndex = entries.findIndex((entry) => entry.element === image)
    if (initialIndex < 0) return
    setPreviewImage({
      images: entries.map((entry) => entry.image),
      initialIndex,
      trigger: image,
    })
  }
  const handleBodyClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const image = findMarkdownPreviewImage(event.target, event.currentTarget)
    if (image) {
      event.preventDefault()
      openImagePreview(image)
      return
    }
    if (hasSelectionWithin(event.currentTarget)) return
    const threadId =
      findOverlayThreadAtPoint(
        annotationOverlayRects,
        event.clientX,
        event.clientY,
        bodyRef.current
      ) ??
      findRenderedOverlayThreadAtPoint(
        event.clientX,
        event.clientY,
        bodyRef.current
      )
    if (!threadId) return
    focusThreadFromDocument(threadId)
  }
  const handleBodyKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const image = findMarkdownPreviewImage(event.target, event.currentTarget)
    if (!image) return
    event.preventDefault()
    openImagePreview(image)
  }
  const closeImagePreview = () => {
    setPreviewImage(null)
  }
  const outlinePanelOpen = outline.length > 0 && outlineOpen
  const outlinePanelDefaultSize = MARKDOWN_OUTLINE_PANEL_DEFAULT_SIZE
  const outlinePanelMinSize = MARKDOWN_OUTLINE_PANEL_MIN_SIZE
  const outlinePanelMaxSize = MARKDOWN_OUTLINE_PANEL_MAX_SIZE
  const commentsPanelDefaultSize = MARKDOWN_COMMENTS_PANEL_DEFAULT_SIZE
  const commentsPanelMinSize = MARKDOWN_COMMENTS_PANEL_MIN_SIZE
  const commentsPanelMaxSize = MARKDOWN_COMMENTS_PANEL_MAX_SIZE
  const commentBottomCompensation =
    commentsOpen && !isCompact
      ? Math.max(
          0,
          Math.ceil(commentAnchoredDocumentHeight - documentNaturalHeight)
        )
      : 0
  const createThread = async () => {
    if (!pendingTarget || !commentBody.trim()) return
    setCommentCreateError(null)
    try {
      const thread = await annotations.createThread({
        ...((liveCollaboration.state?.checkpointVersionId ??
        edit?.currentVersionId)
          ? {
              baseVersionId:
                liveCollaboration.state?.checkpointVersionId ??
                edit?.currentVersionId,
            }
          : {}),
        epoch: liveCollaboration.state?.epoch ?? null,
        stateVector: liveCollaboration.session
          ? liveCollaboration.session.getEncodedStateVector()
          : null,
        selectors: pendingTarget.selectors,
        idempotencyKey: createBrowserUuid(),
        targetKind: pendingTarget.target.kind,
        target: pendingTarget.target,
        body: commentBody,
      })
      setActiveThreadId(thread.id)
      setCommentPanelOpen(true)
      setPendingTarget(null)
      selectionRangeRef.current = null
      setCommentDraftOpen(false)
      setCommentBody('')
      window.getSelection()?.removeAllRanges()
    } catch (cause) {
      setCommentCreateError(getCommentActionErrorMessage(cause))
    }
  }
  const documentView = (
    <div
      ref={documentScrollRef}
      data-testid='markdown-document-scroll'
      className='h-full min-h-0 min-w-0 overflow-y-auto overscroll-contain bg-surface'
      onScroll={handleDocumentScroll}
      onWheelCapture={markDocumentScrollAsUserControlled}
      onTouchMoveCapture={markDocumentScrollAsUserControlled}
      onKeyDownCapture={handleDocumentScrollKeyDown}
      onPointerDownCapture={(event) => {
        if (event.target === event.currentTarget)
          markDocumentScrollAsUserControlled()
      }}
    >
      <div ref={documentInnerRef} className='min-h-full px-4 py-6 md:px-8'>
        <div
          ref={documentContentRef}
          data-markdown-width-mode={widthMode}
          className='relative mx-auto w-full max-w-none'
        >
          <div
            ref={bodyRef}
            data-testid='markdown-body'
            className={cn(
              MARKDOWN_READER_BODY_CLASSNAME,
              widthMode === 'reading' && MARKDOWN_READING_BODY_CLASSNAME
            )}
            onClick={handleBodyClick}
            onKeyDown={handleBodyKeyDown}
            onPointerUp={syncSelectionActionFromCurrentSelection}
            dangerouslySetInnerHTML={annotatedHtmlProperty}
          />
          <MarkdownImageFallbacks
            contentKey={annotated.html}
            rootRef={bodyRef}
          />
          <MarkdownImageCommentsOverlay
            contentKey={`${annotated.html}\0${layoutMode}\0${widthMode}`}
            rootRef={bodyRef}
            containerRef={documentContentRef}
            scrollRef={documentScrollRef}
            images={projection?.images ?? EMPTY_PROJECTION_IMAGES}
            markers={imageThreadMarkers}
            activeImageId={activeImageId}
            commentTargetImageId={
              pendingTarget?.target.kind === 'image'
                ? pendingTarget.target.imageId
                : null
            }
            canCreate={
              canCreateAnnotation &&
              !isCompact &&
              !commentDraftOpen &&
              !annotations.creatingThread
            }
            onAddComment={startImageComment}
            onFocusThreads={focusImageThreads}
          />
          {annotationOverlayRects.length > 0 ? (
            <div
              aria-hidden
              data-drive-annotation-overlay-layer='true'
              className={cn(
                'pointer-events-none absolute inset-0',
                textSelectionActive && 'opacity-0'
              )}
            >
              {annotationOverlayRects
                .filter((rect) => rect.visible)
                .map((rect) => (
                  <div
                    key={rect.key}
                    data-drive-annotation-overlay-kind={rect.kind}
                    data-drive-annotation-overlay-thread-id={
                      rect.threadId ?? undefined
                    }
                    className={cn(
                      'absolute mix-blend-multiply',
                      rect.kind === 'pending'
                        ? 'bg-warning/25 ring-1 ring-warning'
                        : rect.threadId === activeThreadId
                          ? 'bg-accent/20 ring-2 ring-accent'
                          : 'bg-warning/20'
                    )}
                    style={{
                      top: rect.top,
                      left: rect.left,
                      width: rect.width,
                      height: rect.height,
                    }}
                  />
                ))}
            </div>
          ) : null}
          {preview.truncated ? (
            <div
              className={cn(
                'mx-auto mt-4 border-t pt-2 text-xs text-muted',
                widthMode === 'reading' && 'max-w-3xl'
              )}
            >
              内容已截断
            </div>
          ) : null}
        </div>
        {annotationsEnabled ? (
          <DriveMessagesSection
            key={current.id}
            messages={messages}
            fieldVariant='secondary'
            sectionRef={messagesSectionRef}
          />
        ) : null}
        {commentBottomCompensation > 0 ? (
          <div
            aria-hidden
            data-markdown-comment-bottom-compensation='true'
            style={{ height: commentBottomCompensation }}
          />
        ) : null}
      </div>
    </div>
  )
  const commentComposerAnchor = useMemo(
    () =>
      commentDraftOpen && pendingTarget
        ? pendingTarget.target.kind === 'textRange'
          ? selectionRangeRef.current
          : bodyRef.current
            ? findVisibleMarkdownCommentImage(
                bodyRef.current,
                pendingTarget.target.imageId
              )
            : null
        : null,
    [commentDraftOpen, pendingTarget]
  )
  const commentComposerAnchorSummary: CommentComposerAnchorSummary | null =
    commentDraftOpen && pendingTarget
      ? pendingTarget.target.kind === 'image'
        ? {
            kind: 'image',
            label: formatImageCommentAnchorLabel(pendingTarget.target.snapshot),
          }
        : {
            kind: 'text',
            label: pendingTarget.target.quote.exact,
          }
      : null
  const renderCommentsRail = (mode: 'anchored' | 'list') => (
    <DriveCommentsRail
      mode={mode}
      threads={railThreads}
      activeThreadId={activeThreadId}
      canReply={canCreateAnnotation}
      loading={
        annotations.loading ||
        Boolean(pendingDiscussion?.location && annotations.refreshing)
      }
      anchorBaseOffset={commentAnchorBaseOffset}
      anchorLayerRef={
        mode === 'anchored' ? setCommentAnchorLayerRef : undefined
      }
      onAnchoredHeightChange={
        mode === 'anchored' ? setCommentAnchoredDocumentHeight : undefined
      }
      onAnchoredWheel={mode === 'anchored' ? handleCommentsWheel : undefined}
      onFocusThread={focusThreadFromRail}
      onNavigatePrevious={navigatePreviousThread}
      onNavigateNext={navigateNextThread}
      onRefresh={handleRefreshAnnotations}
      onReply={annotations.reply}
      onUpdateComment={annotations.updateComment}
      onUpdateThreadStatus={annotations.updateThreadStatus}
      onDeleteComment={annotations.deleteComment}
    />
  )
  return (
    <div className='h-full min-h-0 overflow-hidden bg-background'>
      {commentDraftOpen && pendingTarget ? (
        <MarkdownCommentComposerPopover
          anchor={commentComposerAnchor}
          anchorSummary={commentComposerAnchorSummary}
          boundaryRef={documentScrollRef}
          compact={isCompact}
          value={commentBody}
          submitting={annotations.creatingThread}
          error={commentCreateError}
          onValueChange={(value) => {
            setCommentBody(value)
            if (commentCreateError) setCommentCreateError(null)
          }}
          onSubmit={() => {
            void createThread()
          }}
          onCancel={clearPendingComment}
        />
      ) : null}
      {selectionRangeRef.current &&
      pendingTarget?.target.kind === 'textRange' &&
      !commentDraftOpen ? (
        <InlineToolbar
          data-drive-annotation-selection-action
          anchor={selectionRangeRef.current}
          actions={selectionToolbarActions}
        />
      ) : null}
      <div
        data-testid='markdown-layout'
        className='h-full min-h-0 w-full overflow-hidden'
      >
        {isCompact ? (
          documentView
        ) : (
          <Group
            data-markdown-resizable-group='true'
            orientation='horizontal'
            className='h-full min-h-0 overflow-hidden'
          >
            {outlinePanelOpen ? (
              <>
                <Panel
                  defaultSize={outlinePanelDefaultSize}
                  minSize={outlinePanelMinSize}
                  maxSize={outlinePanelMaxSize}
                  data-panel-size={outlinePanelDefaultSize}
                  data-panel-min-size={outlinePanelMinSize}
                  data-panel-max-size={outlinePanelMaxSize}
                  data-markdown-resizable-panel='outline'
                  className='h-full min-h-0 overflow-hidden'
                >
                  <aside className='flex h-full min-h-0 flex-col overflow-hidden py-6'>
                    <p className='mb-2 shrink-0 px-4 text-xs font-medium text-muted md:px-6'>
                      目录
                    </p>
                    <nav
                      ref={outlineScrollRef}
                      className='min-h-0 flex-1 overflow-y-auto px-4 md:px-6'
                      aria-label='目录'
                    >
                      <DriveDocumentOutlineTree
                        items={outline}
                        activeItemId={activeOutlineId}
                        onSelect={scrollToOutlineItem}
                      />
                    </nav>
                  </aside>
                </Panel>
                <PanelSeparator
                  data-markdown-resizable-divider='true'
                  className='drive-document-divider'
                />
              </>
            ) : null}
            <Panel
              minSize='35%'
              data-markdown-resizable-panel='document'
              className='h-full min-h-0 min-w-0 overflow-hidden'
            >
              {documentView}
            </Panel>
            {commentsOpen ? (
              <>
                <PanelSeparator
                  data-markdown-resizable-divider='true'
                  className='drive-document-divider'
                />
                <Panel
                  defaultSize={commentsPanelDefaultSize}
                  minSize={commentsPanelMinSize}
                  maxSize={commentsPanelMaxSize}
                  data-panel-size={commentsPanelDefaultSize}
                  data-panel-min-size={commentsPanelMinSize}
                  data-panel-max-size={commentsPanelMaxSize}
                  data-markdown-resizable-panel='comments'
                  className='h-full min-h-0 overflow-hidden'
                >
                  <aside className='h-full min-h-0 self-stretch overflow-hidden bg-background'>
                    {renderCommentsRail('anchored')}
                  </aside>
                </Panel>
              </>
            ) : null}
          </Group>
        )}
      </div>
      {isCompact && outline.length > 0 ? (
        <Drawer.Backdrop
          isOpen={compactPanel === 'outline'}
          onOpenChange={(open) => setOutlinePanelOpen(open)}
        >
          <Drawer.Content placement={'left'}>
            <Drawer.Dialog
              data-drive-telemetry-scope='portal'
              data-markdown-sheet='outline'
              className='gap-0 overflow-hidden'
            >
              <Drawer.CloseTrigger />
              <Drawer.Header className='pr-14'>
                <Drawer.Heading>目录</Drawer.Heading>
                <p className='sr-only'>跳转到文档标题</p>
              </Drawer.Header>
              <nav
                className='min-h-0 flex-1 overflow-auto px-4 pb-4'
                aria-label='目录'
              >
                <DriveDocumentOutlineTree
                  items={outline}
                  compact
                  activeItemId={activeOutlineId}
                  onSelect={(itemId) => {
                    scrollToOutlineItem(itemId)
                    setCompactPanel(null)
                  }}
                />
              </nav>
            </Drawer.Dialog>
          </Drawer.Content>
        </Drawer.Backdrop>
      ) : null}
      {isCompact && annotationsEnabled ? (
        <Drawer.Backdrop
          isOpen={compactPanel === 'comments'}
          onOpenChange={(open) => setCommentPanelOpen(open)}
        >
          <Drawer.Content placement={'right'}>
            <Drawer.Dialog
              data-drive-telemetry-scope='portal'
              data-markdown-sheet='comments'
              className='gap-0 overflow-hidden pt-12'
            >
              <Drawer.CloseTrigger className='z-10' />
              <Drawer.Header className='sr-only'>
                <Drawer.Heading>批注</Drawer.Heading>
                <p>查看和管理文档评论</p>
              </Drawer.Header>
              <div
                className='min-h-0 flex-1 overflow-auto'
                onKeyDown={(event) => {
                  if (
                    event.key === 'Escape' &&
                    isMarkdownCommentComposerTarget(event.target)
                  )
                    event.stopPropagation()
                }}
              >
                {renderCommentsRail('list')}
              </div>
            </Drawer.Dialog>
          </Drawer.Content>
        </Drawer.Backdrop>
      ) : null}
      {annotations.error ? (
        <div className='border-t px-3 py-2 text-xs text-muted'>
          {annotations.error}
        </div>
      ) : null}
      {previewImage ? (
        <ImageLightbox preview={previewImage} onClose={closeImagePreview} />
      ) : null}
      {annotated.resolved.some((item) => item.anchorStatus === 'orphaned') ? (
        <div className='sr-only'>原文已修改或删除</div>
      ) : null}
    </div>
  )
}
function findMarkdownPreviewImage(
  target: EventTarget | null,
  root: HTMLElement
): HTMLImageElement | null {
  return target instanceof HTMLImageElement &&
    root.contains(target) &&
    target.hasAttribute('src')
    ? target
    : null
}
function isMarkdownDocumentScrollKey(key: string): boolean {
  return (
    key === 'ArrowUp' ||
    key === 'ArrowDown' ||
    key === 'PageUp' ||
    key === 'PageDown' ||
    key === 'Home' ||
    key === 'End' ||
    key === ' '
  )
}
function isRenderedTextModelConnected(model: MarkdownRenderedTextModel): boolean {
  const count = model.segments.length
  if (count === 0) return false
  const first = model.segments[0]!
  const last = model.segments[count - 1]!
  return (first.textNode ?? first.startPoint.node).isConnected
    && (last.textNode ?? last.endPoint.node).isConnected
}
function collectVisibleMarkdownCommentImages(
  root: HTMLElement,
): Map<string, HTMLElement> {
  const byId = new Map<string, HTMLElement>()
  for (const element of root.querySelectorAll<HTMLElement>('[data-drive-markdown-image-id]')) {
    if (element.hidden) continue
    const imageId = element.dataset.driveMarkdownImageId
    if (!imageId) continue
    if (element.hasAttribute('data-drive-markdown-image-fallback-host')) {
      byId.set(imageId, element)
      continue
    }
    if (element.tagName === 'IMG' && !byId.has(imageId)) {
      byId.set(imageId, element)
    }
  }
  return byId
}
function findVisibleMarkdownCommentImage(
  root: HTMLElement,
  imageId: string
): HTMLElement | null {
  let fallbackImg: HTMLElement | null = null
  for (const element of root.querySelectorAll<HTMLElement>('[data-drive-markdown-image-id]')) {
    if (element.hidden || element.dataset.driveMarkdownImageId !== imageId) continue
    if (element.hasAttribute('data-drive-markdown-image-fallback-host')) return element
    if (!fallbackImg && element.tagName === 'IMG') fallbackImg = element
  }
  return fallbackImg
}
function formatImageCommentAnchorLabel(snapshot: {
  readonly alt: string
  readonly title: string | null
  readonly src: string
}): string {
  const alt = snapshot.alt.trim()
  if (alt) return alt
  const title = snapshot.title?.trim()
  if (title) return title
  const source = snapshot.src.split(/[?#]/u)[0] ?? ''
  const segments = source.split(/[\\/]/u)
  const fileName = segments[segments.length - 1]?.trim()
  return fileName || '图片'
}
function findMarkdownHeadingById(
  root: HTMLElement,
  itemId: string
): HTMLElement | null {
  const element = root.ownerDocument.getElementById(itemId)
  return element && root.contains(element) ? element : null
}
function setCommentAnchorLayerScrollTransform(
  element: HTMLElement | null,
  scrollTop: number
): void {
  if (!element) return
  element.style.transform = `translate3d(0, ${-scrollTop}px, 0)`
}
function normalizeWheelDelta(
  event: Pick<WheelEvent, 'deltaMode' | 'deltaY'>,
  pageHeight: number
): number {
  if (event.deltaMode === 1) return event.deltaY * 16
  if (event.deltaMode === 2) return event.deltaY * pageHeight
  return event.deltaY
}
function driveMarkdownAnnotationStateKey(
  currentId: string,
  currentVersionId: string | null,
  annotationContext: DriveAnnotationContext | undefined
): string {
  if (!annotationContext) return `${currentId}\0${currentVersionId ?? ''}\0none`
  if (annotationContext.context === 'owner') {
    return `${currentId}\0${currentVersionId ?? ''}\0owner\0${annotationContext.itemId ?? ''}`
  }
  return `${currentId}\0${currentVersionId ?? ''}\0share\0${annotationContext.shareId}\0${annotationContext.itemId ?? ''}`
}
function restoreDriveMarkdownRelativeImageSources(
  html: string,
  relativeImages: readonly {
    readonly src: string
    readonly resolvedUrl: string | null
  }[]
): string {
  if (!html.includes('data-drive-markdown-relative-src')) return html
  const template = document.createElement('template')
  template.innerHTML = html
  const resolvedUrls = new Map(
    relativeImages.map((image) => [
      relativeImageSourceKey(image.src),
      image.resolvedUrl,
    ])
  )
  for (const image of template.content.querySelectorAll<HTMLImageElement>(
    'img[data-drive-markdown-relative-src]'
  )) {
    const source = image.getAttribute('data-drive-markdown-relative-src') ?? ''
    const resolvedUrl = resolvedUrls.get(relativeImageSourceKey(source))
    if (resolvedUrl) image.setAttribute('src', resolvedUrl)
    else image.removeAttribute('src')
  }
  return template.innerHTML
}
function relativeImageSourceKey(source: string): string {
  const trimmed = source.trim()
  const queryIndex = trimmed.indexOf('?')
  const fragmentIndex = trimmed.indexOf('#')
  const suffixStart =
    queryIndex < 0
      ? fragmentIndex
      : fragmentIndex < 0
        ? queryIndex
        : Math.min(queryIndex, fragmentIndex)
  const path = suffixStart < 0 ? trimmed : trimmed.slice(0, suffixStart)
  const suffix = suffixStart < 0 ? '' : trimmed.slice(suffixStart)
  try {
    return JSON.stringify([
      path
        .split('/')
        .map((segment) => decodeURIComponent(segment).normalize('NFC')),
      suffix,
    ])
  } catch {
    return trimmed
  }
}
function measureRenderedTextRange(
  root: HTMLElement,
  segments: readonly MarkdownRenderedTextSegment[],
  range: {
    readonly start: number
    readonly end: number
  },
  rootRect: DOMRect
): Array<Omit<MarkdownAnnotationOverlayRect, 'key' | 'kind' | 'threadId'>> {
  const domRange = createMarkdownRenderedDomRange(
    root,
    segments,
    range.start,
    range.end
  )
  if (!domRange) return []
  const rects =
    typeof domRange.getClientRects === 'function'
      ? Array.from(domRange.getClientRects())
      : [domRange.getBoundingClientRect()]
  const clipRect = findMarkdownTableScrollClipRect(domRange, root)
  domRange.detach()
  const preciseRects = removeContainerOverlayRects(
    rects.filter((rect) =>
      clipRect
        ? rect.width > 2 && rect.height > 0
        : isUsableOverlayRect(rect, rootRect)
    )
  )
  return preciseRects.map((rect) => {
    const clipped = clipRect ? intersectOverlayRect(rect, clipRect) : rect
    const visible = Boolean(clipped && isUsableOverlayRect(clipped, rootRect))
    const measured = visible && clipped ? clipped : rect
    return {
      visible,
      top: measured.top - rootRect.top,
      left: measured.left - rootRect.left,
      width: measured.width,
      height: measured.height,
    }
  })
}
type OverlayClientRect = Pick<
  DOMRect,
  'top' | 'right' | 'bottom' | 'left' | 'width' | 'height'
>
function findMarkdownTableScrollClipRect(
  range: Range,
  root: HTMLElement
): DOMRect | null {
  const ancestor = range.commonAncestorContainer
  const element =
    ancestor instanceof Element ? ancestor : ancestor.parentElement
  const tableScroller = element?.closest<HTMLElement>(
    '[data-drive-markdown-table-scroll="true"]'
  )
  return tableScroller && root.contains(tableScroller)
    ? tableScroller.getBoundingClientRect()
    : null
}
function intersectOverlayRect(
  rect: OverlayClientRect,
  clipRect: OverlayClientRect
): OverlayClientRect | null {
  const left = Math.max(rect.left, clipRect.left)
  const top = Math.max(rect.top, clipRect.top)
  const right = Math.min(rect.right, clipRect.right)
  const bottom = Math.min(rect.bottom, clipRect.bottom)
  const width = right - left
  const height = bottom - top
  return width > 2 && height > 0
    ? { left, top, right, bottom, width, height }
    : null
}
function isUsableOverlayRect(
  rect: OverlayClientRect,
  rootRect: OverlayClientRect
): boolean {
  if (rect.width <= 2 || rect.height <= 0) return false
  if (rootRect.width <= 0 && rootRect.height <= 0) return true
  return (
    rect.right >= rootRect.left &&
    rect.left <= rootRect.right &&
    rect.bottom >= rootRect.top &&
    rect.top <= rootRect.bottom
  )
}
function removeContainerOverlayRects(
  rects: readonly OverlayClientRect[]
): readonly OverlayClientRect[] {
  return rects.filter((rect, index) => {
    return !rects.some((other, otherIndex) => {
      return (
        index !== otherIndex &&
        containsOverlayRect(rect, other) &&
        isMeaningfullyBroaderRect(rect, other)
      )
    })
  })
}
function containsOverlayRect(
  container: OverlayClientRect,
  inner: OverlayClientRect
): boolean {
  return (
    inner.left >= container.left - 0.5 &&
    inner.right <= container.right + 0.5 &&
    inner.top >= container.top - 0.5 &&
    inner.bottom <= container.bottom + 0.5
  )
}
function isMeaningfullyBroaderRect(
  container: OverlayClientRect,
  inner: OverlayClientRect
): boolean {
  const containerArea = container.width * container.height
  const innerArea = inner.width * inner.height
  return (
    containerArea > innerArea * 1.2 &&
    (container.width > inner.width + 4 || container.height > inner.height + 4)
  )
}
function findOverlayThreadAtPoint(
  rects: readonly MarkdownAnnotationOverlayRect[],
  clientX: number,
  clientY: number,
  root: HTMLElement | null
): string | null {
  if (!root) return null
  const rootRect = root.getBoundingClientRect()
  const x = clientX - rootRect.left
  const y = clientY - rootRect.top
  const hit = rects.find(
    (rect) =>
      rect.kind === 'thread' &&
      rect.visible &&
      rect.threadId &&
      x >= rect.left &&
      x <= rect.left + rect.width &&
      y >= rect.top &&
      y <= rect.top + rect.height
  )
  return hit?.threadId ?? null
}
function findOverlayRectByThreadId(
  rects: readonly MarkdownAnnotationOverlayRect[],
  threadId: string,
  root: HTMLElement | null
): MarkdownAnnotationOverlayRect | null {
  const match = rects.find(
    (rect) => rect.kind === 'thread' && rect.threadId === threadId
  )
  if (match) return match
  if (!root) return null
  const element = findRenderedOverlayByThreadId(root, threadId)
  if (!element) return null
  const rect = readRenderedOverlayRect(element)
  if (!rect) return null
  return {
    key: `rendered-${threadId}`,
    kind: 'thread',
    threadId,
    ...rect,
  }
}
function findRenderedOverlayThreadAtPoint(
  clientX: number,
  clientY: number,
  root: HTMLElement | null
): string | null {
  if (!root) return null
  const rootRect = root.getBoundingClientRect()
  const x = clientX - rootRect.left
  const y = clientY - rootRect.top
  const overlays =
    root.parentElement?.querySelectorAll<HTMLElement>(
      '[data-drive-annotation-overlay-kind="thread"]'
    ) ?? []
  for (const element of overlays) {
    const rect = readRenderedOverlayRect(element)
    const threadId = element.getAttribute(
      'data-drive-annotation-overlay-thread-id'
    )
    if (!rect || !threadId) continue
    if (
      x >= rect.left &&
      x <= rect.left + rect.width &&
      y >= rect.top &&
      y <= rect.top + rect.height
    )
      return threadId
  }
  return null
}
function findRenderedOverlayByThreadId(
  root: HTMLElement,
  threadId: string
): HTMLElement | null {
  const overlays =
    root.parentElement?.querySelectorAll<HTMLElement>(
      '[data-drive-annotation-overlay-kind="thread"]'
    ) ?? []
  return (
    Array.from(overlays).find(
      (element) =>
        element.getAttribute('data-drive-annotation-overlay-thread-id') ===
        threadId
    ) ?? null
  )
}
function readRenderedOverlayRect(
  element: HTMLElement
): Omit<MarkdownAnnotationOverlayRect, 'key' | 'kind' | 'threadId'> | null {
  const top = Number.parseFloat(element.style.top)
  const left = Number.parseFloat(element.style.left)
  const width = Number.parseFloat(element.style.width)
  const height = Number.parseFloat(element.style.height)
  if (![top, left, width, height].every(Number.isFinite)) return null
  return { visible: true, top, left, width, height }
}
function scrollPreviewContainerToRect(
  root: HTMLElement,
  rect: Pick<MarkdownAnnotationOverlayRect, 'top' | 'height'>
): void {
  const container = findNearestScrollContainer(root)
  if (!container) return
  const rootRect = root.getBoundingClientRect()
  const containerRect = container.getBoundingClientRect()
  const rectTop = rootRect.top + rect.top
  const rectBottom = rectTop + rect.height
  const safeTop = containerRect.top + COMMENT_SCROLL_SAFE_INSET
  const safeBottom = containerRect.bottom - COMMENT_SCROLL_SAFE_INSET
  if (rectTop >= safeTop && rectBottom <= safeBottom) return
  const targetTop = Math.max(0, container.scrollTop + rectTop - safeTop)
  if (typeof container.scrollTo === 'function') {
    const reduceMotion =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    container.scrollTo({
      top: targetTop,
      behavior: reduceMotion ? 'auto' : 'smooth',
    })
    return
  }
  container.scrollTop = targetTop
}
function hasSelectionWithin(element: HTMLElement): boolean {
  const selection = element.ownerDocument.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0)
    return false
  const containsAnchor =
    selection.anchorNode !== null && element.contains(selection.anchorNode)
  const containsFocus =
    selection.focusNode !== null && element.contains(selection.focusNode)
  if (!containsAnchor && !containsFocus) return false
  return Boolean(selection.toString())
}
function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  )
}
function isMarkdownCommentComposerTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    Boolean(
      target.closest(
        [
          '[data-markdown-comment-draft-composer="true"]',
          '[data-markdown-comment-reply-composer="true"]',
          '[data-markdown-comment-edit-composer="true"]',
        ].join(', ')
      )
    )
  )
}
function findNearestScrollContainer(element: HTMLElement): HTMLElement | null {
  let current = element.parentElement
  while (current) {
    const style = window.getComputedStyle(current)
    if (
      !isResizableLayoutElement(current) &&
      /(auto|scroll|overlay)/u.test(`${style.overflowY} ${style.overflow}`)
    )
      return current
    current = current.parentElement
  }
  return document.scrollingElement instanceof HTMLElement
    ? document.scrollingElement
    : null
}
function isResizableLayoutElement(element: HTMLElement): boolean {
  const slot = element.getAttribute('data-slot')
  return (
    element.classList.contains('!overflow-visible') ||
    element.hasAttribute('data-markdown-resizable-panel') ||
    slot === 'resizable-panel' ||
    slot === 'resizable-panel-group' ||
    slot === 'resizable-handle'
  )
}
function sameNumberRecord(
  left: Record<string, number>,
  right: Record<string, number>
): boolean {
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key) => left[key] === right[key])
}
function sameOverlayRects(
  left: readonly MarkdownAnnotationOverlayRect[],
  right: readonly MarkdownAnnotationOverlayRect[]
): boolean {
  if (left.length !== right.length) return false
  return left.every((item, index) => {
    const other = right[index]
    return (
      Boolean(other) &&
      item.key === other.key &&
      item.kind === other.kind &&
      item.threadId === other.threadId &&
      item.visible === other.visible &&
      item.top === other.top &&
      item.left === other.left &&
      item.width === other.width &&
      item.height === other.height
    )
  })
}
