import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import type { DriveMarkdownOutlineItemDto } from '@synapse/shared'
import type { DriveDocumentEditorOutlineController } from '../drive-document-editor-comments'
import { flattenDriveDocumentOutline } from '../drive-document-outline'

const TIPTAP_HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6'
const TIPTAP_CONTENT_ROOT_SELECTOR = '.drive-tiptap-content'
const TIPTAP_HEADING_ID_PREFIX = 'tiptap-heading-'
const OUTLINE_HEADING_GAP = 24
const HEADING_POSITION_EPSILON = 1

type MutableOutlineItem = {
  id: string
  text: string
  depth: number
  children: MutableOutlineItem[]
}

export type DriveTipTapOutlineController = DriveDocumentEditorOutlineController & {
  readonly handleContentHostChange: (element: HTMLDivElement | null) => void
  readonly notifyEditorUpdate: () => void
}

/**
 * Independent outline controller for `DriveTipTapRenderer`.
 * Scans `.drive-tiptap-content` for h1-h6 headings and keeps active scroll tracking in sync.
 */
export function useDriveTipTapOutline({
  enabled,
  isCompact,
  scrollRef,
  stateResetKey,
}: {
  readonly enabled: boolean
  readonly isCompact: boolean
  readonly scrollRef: RefObject<HTMLDivElement | null>
  readonly stateResetKey: string
}): DriveTipTapOutlineController {
  const headingElementsRef = useRef(new Map<string, HTMLElement>())
  const outlineFrameRef = useRef<number | null>(null)
  const scrollFrameRef = useRef<number | null>(null)
  const outlineScrollRef = useRef<HTMLElement | null>(null)
  const contentHostRef = useRef<HTMLDivElement | null>(null)
  const contentObserverRef = useRef<MutationObserver | null>(null)
  const itemsRef = useRef<readonly DriveMarkdownOutlineItemDto[]>([])
  const hasMeasuredInitialActiveRef = useRef(false)
  const [items, setItems] = useState<readonly DriveMarkdownOutlineItemDto[]>([])
  const [activeItemId, setActiveItemId] = useState<string | null>(null)
  const [open, setOpen] = useState(true)
  const [compactOpen, setCompactOpen] = useState(false)
  const flatItems = useMemo(() => flattenDriveDocumentOutline(items), [items])

  const updateActiveItem = useCallback(
    (nextItems: readonly DriveMarkdownOutlineItemDto[]) => {
      const scroller = scrollRef.current
      if (!scroller || nextItems.length === 0) {
        setActiveItemId((current) => (current === null ? current : null))
        return
      }
      let nextActiveId = nextItems[0]?.id ?? null
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1) {
        nextActiveId = nextItems[nextItems.length - 1]?.id ?? nextActiveId
      } else {
        const threshold = editorHeadingViewportTop(scroller) + HEADING_POSITION_EPSILON
        let low = 0
        let high = nextItems.length - 1
        let bestIndex = -1
        while (low <= high) {
          const mid = (low + high) >>> 1
          let probe = mid
          let heading = headingElementsRef.current.get(nextItems[probe]!.id)
          while (!heading && probe > low) {
            probe -= 1
            heading = headingElementsRef.current.get(nextItems[probe]!.id)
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
          nextActiveId = nextItems[bestIndex]!.id
        }
      }
      setActiveItemId((current) => (current === nextActiveId ? current : nextActiveId))
    },
    [scrollRef],
  )

  const refreshOutline = useCallback(() => {
    outlineFrameRef.current = null
    if (!enabled) return
    const contentRoot = contentHostRef.current?.querySelector<HTMLElement>(
      TIPTAP_CONTENT_ROOT_SELECTOR,
    )
    if (!contentRoot) return

    const nextElements = new Map<string, HTMLElement>()
    const flatOutline = Array.from(
      contentRoot.querySelectorAll<HTMLElement>(TIPTAP_HEADING_SELECTOR),
    ).flatMap((heading, index) => {
      const text = normalizeHeadingText(heading.textContent ?? '')
      if (!text) return []
      const id = `${TIPTAP_HEADING_ID_PREFIX}${index + 1}`
      nextElements.set(id, heading)
      return [
        {
          id,
          text,
          depth: Number(heading.tagName.slice(1)),
          children: [],
        } satisfies MutableOutlineItem,
      ]
    })

    const nextItems = nestOutlineItems(flatOutline)
    const elementsChanged = !headingMapsEqual(headingElementsRef.current, nextElements)
    headingElementsRef.current = nextElements
    const itemsChanged = !outlineItemsEqual(itemsRef.current, nextItems)
    if (itemsChanged) {
      itemsRef.current = nextItems
      setItems(nextItems)
    }
    if (elementsChanged || itemsChanged || !hasMeasuredInitialActiveRef.current) {
      hasMeasuredInitialActiveRef.current = true
      updateActiveItem(flatOutline)
    }
  }, [enabled, updateActiveItem])

  const notifyEditorUpdate = useCallback(() => {
    if (!enabled || outlineFrameRef.current !== null) return
    outlineFrameRef.current = window.requestAnimationFrame(refreshOutline)
  }, [enabled, refreshOutline])

  const observeContentHost = useCallback(
    (element: HTMLDivElement | null) => {
      contentObserverRef.current?.disconnect()
      contentObserverRef.current = null
      if (!enabled || !element) return
      notifyEditorUpdate()
      const observer = new MutationObserver((records) => {
        if (hasRelevantOutlineMutation(records)) {
          notifyEditorUpdate()
        }
      })
      observer.observe(element, {
        characterData: true,
        childList: true,
        subtree: true,
      })
      contentObserverRef.current = observer
    },
    [enabled, notifyEditorUpdate],
  )

  const handleContentHostChange = useCallback(
    (element: HTMLDivElement | null) => {
      contentHostRef.current = element
      observeContentHost(element)
    },
    [observeContentHost],
  )

  const handleEditorScroll = useCallback(() => {
    if (!enabled || scrollFrameRef.current !== null) return
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null
      updateActiveItem(flatItems)
    })
  }, [enabled, flatItems, updateActiveItem])

  const selectItem = useCallback(
    (itemId: string) => {
      const scroller = scrollRef.current
      const heading = headingElementsRef.current.get(itemId)
      if (!scroller || !heading) return
      const top = Math.max(
        0,
        scroller.scrollTop +
          heading.getBoundingClientRect().top -
          editorHeadingViewportTop(scroller),
      )
      setActiveItemId(itemId)
      if (typeof scroller.scrollTo === 'function') {
        scroller.scrollTo({ top, behavior: 'instant' })
      } else {
        scroller.scrollTop = top
      }
      if (isCompact) setCompactOpen(false)
    },
    [isCompact, scrollRef],
  )

  const setPanelOpen = useCallback(
    (nextOpen: boolean) => {
      if (isCompact) setCompactOpen(nextOpen)
      else setOpen(nextOpen)
    },
    [isCompact],
  )

  useLayoutEffect(() => {
    if (outlineFrameRef.current !== null) {
      window.cancelAnimationFrame(outlineFrameRef.current)
      outlineFrameRef.current = null
    }
    if (scrollFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollFrameRef.current)
      scrollFrameRef.current = null
    }
    itemsRef.current = []
    hasMeasuredInitialActiveRef.current = false
    setItems([])
    setActiveItemId(null)
    setOpen(true)
    setCompactOpen(false)
    headingElementsRef.current.clear()
  }, [stateResetKey])

  useLayoutEffect(() => {
    if (enabled) return
    if (outlineFrameRef.current !== null) {
      window.cancelAnimationFrame(outlineFrameRef.current)
      outlineFrameRef.current = null
    }
    if (scrollFrameRef.current !== null) {
      window.cancelAnimationFrame(scrollFrameRef.current)
      scrollFrameRef.current = null
    }
    headingElementsRef.current.clear()
    hasMeasuredInitialActiveRef.current = false
    if (itemsRef.current.length > 0) {
      itemsRef.current = []
      setItems([])
    }
    setActiveItemId((current) => (current === null ? current : null))
  }, [enabled])

  useEffect(() => {
    observeContentHost(contentHostRef.current)
    return () => {
      contentObserverRef.current?.disconnect()
      contentObserverRef.current = null
    }
  }, [observeContentHost, stateResetKey])

  useEffect(() => {
    if (!activeItemId) return
    const outlineScroller = outlineScrollRef.current
    const activeLink = outlineScroller
      ? Array.from(
          outlineScroller.querySelectorAll<HTMLElement>('[data-markdown-outline-id]'),
        ).find((element) => element.dataset.markdownOutlineId === activeItemId)
      : null
    if (!outlineScroller || !activeLink) return
    const scrollerRect = outlineScroller.getBoundingClientRect()
    const linkRect = activeLink.getBoundingClientRect()
    if (linkRect.top < scrollerRect.top) {
      outlineScroller.scrollTop += linkRect.top - scrollerRect.top
    } else if (linkRect.bottom > scrollerRect.bottom) {
      outlineScroller.scrollTop += linkRect.bottom - scrollerRect.bottom
    }
  }, [activeItemId, compactOpen, open])

  useEffect(
    () => () => {
      if (outlineFrameRef.current !== null) {
        window.cancelAnimationFrame(outlineFrameRef.current)
        outlineFrameRef.current = null
      }
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current)
        scrollFrameRef.current = null
      }
    },
    [],
  )

  return {
    activeItemId,
    compactOpen,
    enabled: enabled && items.length > 0,
    items,
    open,
    outlineScrollRef,
    handleContentHostChange,
    handleEditorScroll,
    notifyEditorUpdate,
    selectItem,
    setPanelOpen,
  }
}

function editorHeadingViewportTop(scroller: HTMLElement): number {
  return scroller.getBoundingClientRect().top + OUTLINE_HEADING_GAP
}

function isHeadingMutationTarget(node: Node | null): boolean {
  const element = node instanceof Element ? node : node?.parentElement ?? null
  return Boolean(element?.closest(TIPTAP_HEADING_SELECTOR))
}

function nodeContainsOrIsHeading(node: Node): boolean {
  return (
    node instanceof Element &&
    (node.matches(TIPTAP_HEADING_SELECTOR) ||
      node.querySelector(TIPTAP_HEADING_SELECTOR) !== null)
  )
}

function hasRelevantOutlineMutation(records: readonly MutationRecord[]): boolean {
  return records.some((record) => {
    if (record.type === 'characterData') {
      return isHeadingMutationTarget(record.target)
    }
    if (record.type === 'childList') {
      if (isHeadingMutationTarget(record.target)) return true
      for (const node of record.addedNodes) {
        if (nodeContainsOrIsHeading(node)) return true
      }
      for (const node of record.removedNodes) {
        if (nodeContainsOrIsHeading(node)) return true
      }
      return false
    }
    return true
  })
}

function headingMapsEqual(
  left: ReadonlyMap<string, HTMLElement>,
  right: ReadonlyMap<string, HTMLElement>,
): boolean {
  if (left.size !== right.size) return false
  for (const [id, element] of left) {
    if (right.get(id) !== element) return false
  }
  return true
}

function normalizeHeadingText(value: string): string {
  return value.replace(/\s+/gu, ' ').trim()
}

function nestOutlineItems(
  flatItems: readonly MutableOutlineItem[],
): readonly DriveMarkdownOutlineItemDto[] {
  const roots: MutableOutlineItem[] = []
  for (const item of flatItems) {
    let siblings = roots
    while (true) {
      const parent = siblings[siblings.length - 1]
      if (!parent || parent.depth >= item.depth) {
        siblings.push(item)
        break
      }
      siblings = parent.children
    }
  }
  return roots
}

function outlineItemsEqual(
  left: readonly DriveMarkdownOutlineItemDto[],
  right: readonly DriveMarkdownOutlineItemDto[],
): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const other = right[index]
      return (
        Boolean(other) &&
        item.id === other.id &&
        item.text === other.text &&
        item.depth === other.depth &&
        outlineItemsEqual(item.children, other.children)
      )
    })
  )
}
