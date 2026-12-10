import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type {
  DriveAnnotationTextQuoteSelector,
  DriveAnnotationThreadDto,
  DriveMarkdownProjectionDto,
} from '@synapse/shared'

const GEOMETRY_EPSILON = 0.5
const DEFAULT_CONTENT_ROOT_SELECTOR = '.drive-mdxeditor-content'
export const DRIVE_EDITOR_COMMENT_IGNORED_SELECTOR = [
  '[data-toolbar-item="true"]',
  '[data-drive-markdown-comment-excluded="true"]',
].join(', ')

type TextRange = { readonly start: number; readonly end: number }

type DriveEditorDomBoundary = {
  readonly parent: Node
  readonly startOffset: number
  readonly endOffset: number
}

type DriveEditorTextSegment = {
  readonly start: number
  readonly end: number
  readonly node: Text | null
  readonly unmeasurable?: boolean
  readonly domBoundary?: DriveEditorDomBoundary
}

type CodeMirrorContentElement = HTMLElement & {
  readonly cmTile?: {
    readonly view?: {
      readonly state?: {
        readonly doc?: {
          toString(): string
        }
      }
    }
  }
}

export type DriveEditorCommentOverlayRect = {
  readonly key: string
  readonly threadId: string
  readonly top: number
  readonly left: number
  readonly width: number
  readonly height: number
}

export type DriveEditorCommentGeometry = {
  readonly anchorTopByThreadId: Readonly<Record<string, number | null>>
  readonly overlayRects: readonly DriveEditorCommentOverlayRect[]
  readonly naturalHeight: number
}

export type DriveEditorCodeBlockTextReader = () => ReadonlyMap<HTMLElement, string>

export type DriveEditorCommentGeometryInput = {
  readonly enabled: boolean
  readonly layoutKey: string
  readonly resetKey: string
  readonly threads: readonly DriveAnnotationThreadDto[]
  readonly projection: DriveMarkdownProjectionDto | null | undefined
  readonly imagePreviewUrls: ReadonlyMap<string, string | null>
  readonly scrollRef: RefObject<HTMLDivElement | null>
  readonly contentHostRef: RefObject<HTMLDivElement | null>
  readonly codeBlockTextReaderRef?: RefObject<DriveEditorCodeBlockTextReader | null>
  readonly isClean?: boolean
  readonly contentRootSelector?: string
}

const EMPTY_GEOMETRY: DriveEditorCommentGeometry = {
  anchorTopByThreadId: {},
  overlayRects: [],
  naturalHeight: 0,
}

export function useDriveEditorCommentGeometry(input: DriveEditorCommentGeometryInput) {
  const inputRef = useRef(input)
  inputRef.current = input
  const frameRef = useRef<number | null>(null)
  const modelDirtyRef = useRef(true)
  const geometryDirtyRef = useRef(true)
  const previousTextRef = useRef<string | null>(null)
  const workingRangesRef = useRef(new Map<string, TextRange | null>())
  const modelRef = useRef<DriveEditorTextModel | null>(null)
  const resetKeyRef = useRef(input.resetKey)
  const codeBlockReaderReadyRef = useRef(false)
  const resizeObserverRef = useRef<ResizeObserver | null>(null)
  const observedImagesRef = useRef(new WeakSet<HTMLImageElement>())
  const [geometry, setGeometry] = useState<DriveEditorCommentGeometry>(EMPTY_GEOMETRY)

  const hasThreads = input.threads.length > 0
  const active = input.enabled && hasThreads

  const measure = useCallback(() => {
    const current = inputRef.current
    const scroller = current.scrollRef.current
    const contentHost = current.contentHostRef.current
    const contentRootSelector = current.contentRootSelector ?? DEFAULT_CONTENT_ROOT_SELECTOR
    const contentRoot = contentHost?.querySelector<HTMLElement>(contentRootSelector) ?? null
    if (!current.enabled || current.threads.length === 0 || !scroller || !contentHost || !contentRoot) {
      setGeometry((existing) => sameGeometry(existing, EMPTY_GEOMETRY) ? existing : EMPTY_GEOMETRY)
      return
    }

    const codeBlockReader = current.codeBlockTextReaderRef?.current ?? null
    const codeBlockReaderAttached = codeBlockReader !== null && !codeBlockReaderReadyRef.current
    const reset = resetKeyRef.current !== current.resetKey || codeBlockReaderAttached
    if (reset) {
      resetKeyRef.current = current.resetKey
      codeBlockReaderReadyRef.current = codeBlockReader !== null
      previousTextRef.current = null
      workingRangesRef.current = new Map()
      modelDirtyRef.current = true
    } else if (codeBlockReader === null) {
      codeBlockReaderReadyRef.current = false
    }

    if (modelDirtyRef.current || !modelRef.current) {
      const codeBlockTextByElement = codeBlockReader?.() ?? null
      const nextModel = createDriveEditorTextModel(contentRoot, codeBlockTextByElement)
      const previousText = previousTextRef.current
      if (previousText === null || (current.isClean && previousText !== nextModel.text)) {
        workingRangesRef.current = initialWorkingRanges(current.threads, nextModel.text)
      } else if (previousText !== nextModel.text) {
        workingRangesRef.current = mapWorkingRanges(previousText, nextModel.text, workingRangesRef.current)
      }
      previousTextRef.current = nextModel.text
      modelRef.current = nextModel
      modelDirtyRef.current = false
      geometryDirtyRef.current = true
    }

    if (!geometryDirtyRef.current || !modelRef.current) return
    const nextGeometry = measureGeometry({
      contentHost,
      contentRoot,
      imagePreviewUrls: current.imagePreviewUrls,
      model: modelRef.current,
      projection: current.projection,
      scroller,
      threads: current.threads,
      workingRanges: workingRangesRef.current,
    })
    geometryDirtyRef.current = false
    setGeometry((existing) => sameGeometry(existing, nextGeometry) ? existing : nextGeometry)
  }, [])

  const schedule = useCallback((modelDirty: boolean) => {
    const current = inputRef.current
    if (!current.enabled || current.threads.length === 0) return
    if (modelDirty) modelDirtyRef.current = true
    geometryDirtyRef.current = true
    if (frameRef.current !== null) return
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null
      measure()
    })
  }, [measure])

  const notifyEditorUpdate = useCallback(() => schedule(true), [schedule])
  const scheduleGeometry = useCallback(() => schedule(false), [schedule])

  useLayoutEffect(() => {
    const current = inputRef.current
    const scroller = current.scrollRef.current
    const contentHost = current.contentHostRef.current
    if (!active || !scroller || !contentHost) {
      previousTextRef.current = null
      codeBlockReaderReadyRef.current = false
      workingRangesRef.current = new Map()
      modelRef.current = null
      modelDirtyRef.current = true
      geometryDirtyRef.current = true
      setGeometry((existing) => sameGeometry(existing, EMPTY_GEOMETRY) ? existing : EMPTY_GEOMETRY)
      return
    }

    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => schedule(false))
    const observedImages = new WeakSet<HTMLImageElement>()
    resizeObserverRef.current = resizeObserver
    observedImagesRef.current = observedImages
    resizeObserver?.observe(scroller)
    resizeObserver?.observe(contentHost)

    let observedContentRoot: HTMLElement | null = null
    const updateObservedContentRoot = (scanImages: boolean) => {
      if (observedContentRoot?.isConnected) {
        if (scanImages) observeContentImages(observedContentRoot, resizeObserver, observedImages)
        return false
      }
      const contentRootSelector = inputRef.current.contentRootSelector ?? DEFAULT_CONTENT_ROOT_SELECTOR
      const nextContentRoot = contentHost.querySelector<HTMLElement>(contentRootSelector)
      if (nextContentRoot === observedContentRoot) {
        if (nextContentRoot && scanImages) observeContentImages(nextContentRoot, resizeObserver, observedImages)
        return false
      }
      if (observedContentRoot) {
        resizeObserver?.unobserve(observedContentRoot)
        observedContentRoot.querySelectorAll<HTMLImageElement>('img:not(.ProseMirror-separator)').forEach((image) => {
          observedImages.delete(image)
          resizeObserver?.unobserve(image)
        })
      }
      observedContentRoot = nextContentRoot
      if (nextContentRoot) {
        resizeObserver?.observe(nextContentRoot)
        observeContentImages(nextContentRoot, resizeObserver, observedImages)
      }
      return true
    }
    const mutationObserver = new MutationObserver((records) => {
      const hasCodeBlockReader = Boolean(inputRef.current.codeBlockTextReaderRef?.current)
      // CodeMirror virtualizes .cm-line DOM nodes on scroll; skip all DOM scanning
      // when every mutation is confined inside .cm-editor and the root is still connected.
      if (
        hasCodeBlockReader
        && observedContentRoot?.isConnected
        && records.every((record) => isInsideCodeMirror(record.target))
      ) {
        return
      }
      const rootChanged = updateObservedContentRoot(false)
      if (rootChanged) {
        schedule(true)
        return
      }
      if (!observedContentRoot) return
      let contentChanged = false
      let addedImageNodes = false
      for (const record of records) {
        if (record.target !== observedContentRoot && !observedContentRoot.contains(record.target)) {
          continue
        }
        if (hasCodeBlockReader && isInsideCodeMirror(record.target)) continue
        contentChanged = true
        if (!addedImageNodes && record.type === 'childList' && record.addedNodes.length > 0) {
          for (const addedNode of record.addedNodes) {
            if (
              addedNode instanceof HTMLImageElement
              || (addedNode instanceof Element && addedNode.querySelector('img:not(.ProseMirror-separator)') !== null)
            ) {
              addedImageNodes = true
              break
            }
          }
        }
      }
      if (addedImageNodes) {
        observeContentImages(observedContentRoot, resizeObserver, observedImages)
      }
      if (contentChanged) schedule(true)
    })
    mutationObserver.observe(contentHost, { characterData: true, childList: true, subtree: true })

    const handleAssetLayout = () => schedule(false)
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') schedule(false)
    }
    const handleContentAssetLayout = (event: Event) => {
      if (event.target instanceof Node && observedContentRoot?.contains(event.target)) handleAssetLayout()
    }
    contentHost.addEventListener('load', handleContentAssetLayout, true)
    contentHost.addEventListener('error', handleContentAssetLayout, true)
    contentHost.addEventListener('scroll', handleContentAssetLayout, { capture: true, passive: true })
    document.addEventListener('visibilitychange', handleVisibilityChange)
    document.fonts?.addEventListener?.('loadingdone', handleAssetLayout)
    if (updateObservedContentRoot(true)) schedule(true)

    return () => {
      mutationObserver.disconnect()
      resizeObserver?.disconnect()
      resizeObserverRef.current = null
      contentHost.removeEventListener('load', handleContentAssetLayout, true)
      contentHost.removeEventListener('error', handleContentAssetLayout, true)
      contentHost.removeEventListener('scroll', handleContentAssetLayout, { capture: true })
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      document.fonts?.removeEventListener?.('loadingdone', handleAssetLayout)
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
    }
  }, [active, input.layoutKey, input.resetKey, input.contentRootSelector, schedule])

  return { geometry, notifyEditorUpdate, scheduleGeometry }
}

export type DriveEditorTextModel = {
  readonly text: string
  readonly segments: readonly DriveEditorTextSegment[]
}

export function createDriveEditorTextModel(
  root: HTMLElement,
  codeBlockTextByElement?: ReadonlyMap<HTMLElement, string> | null,
): DriveEditorTextModel {
  const values: string[] = []
  const segments: DriveEditorTextSegment[] = []
  let cursor = 0

  const appendText = (node: Text, value = node.data) => {
    if (!value) return
    const length = codePointLength(value)
    segments.push({ start: cursor, end: cursor + length, node })
    values.push(value)
    cursor += length
  }
  const appendSynthetic = (
    value: string,
    options?: {
      readonly unmeasurable?: boolean
      readonly domBoundary?: DriveEditorDomBoundary
    },
  ) => {
    if (!value) return
    const length = codePointLength(value)
    segments.push({
      start: cursor,
      end: cursor + length,
      node: null,
      unmeasurable: options?.unmeasurable ?? true,
      ...(options?.domBoundary ? { domBoundary: options.domBoundary } : {}),
    })
    values.push(value)
    cursor += length
  }
  const visit = (node: Node) => {
    if (node instanceof Text) {
      appendText(node)
      return
    }
    if (!(node instanceof HTMLElement)) return
    const codeBlockText = codeBlockTextByElement?.get(node)
    if (codeBlockText !== undefined) {
      appendSynthetic(normalizeAnnotationText(codeBlockText))
      return
    }
    if (
      node.getAttribute('data-drive-markdown-image-fallback') === 'true'
      && node.hasAttribute('data-drive-markdown-image-alt')
    ) {
      if (!node.hidden) {
        appendSynthetic(node.getAttribute('data-drive-markdown-image-alt') ?? '')
      }
      return
    }
    if (
      node.hidden
      || node.getAttribute('aria-hidden') === 'true'
      || node.tagName === 'TEXTAREA'
      || node.classList.contains('cm-gutters')
      || node.classList.contains('ProseMirror-separator')
      || isIgnoredEditorCommentElement(node)
    ) return
    if (node instanceof HTMLImageElement) {
      appendSynthetic(node.alt)
      return
    }
    if (node.tagName === 'BR') {
      if (isEditorPlaceholderBreak(node)) return
      appendSynthetic('\n', {
        unmeasurable: false,
        domBoundary: elementDomBoundary(node) ?? undefined,
      })
      return
    }
    if (node.classList.contains('cm-content')) {
      const codeMirrorDoc = (node as CodeMirrorContentElement).cmTile?.view?.state?.doc?.toString()
      if (typeof codeMirrorDoc === 'string') {
        appendSynthetic(normalizeAnnotationText(codeMirrorDoc))
        return
      }
      const lines = Array.from(node.querySelectorAll<HTMLElement>(':scope > .cm-line'))
      appendSynthetic(lines.map((line) => line.textContent ?? '').join('\n'))
      return
    }
    node.childNodes.forEach(visit)
  }

  root.childNodes.forEach(visit)
  return { text: values.join(''), segments }
}

const PLACEHOLDER_BREAK_BLOCK_TAGS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'BLOCKQUOTE',
  'TD',
  'TH',
])

function observeContentImages(
  root: HTMLElement,
  resizeObserver: ResizeObserver | null,
  observedImages: WeakSet<HTMLImageElement>,
): void {
  if (!resizeObserver) return
  root.querySelectorAll<HTMLImageElement>('img:not(.ProseMirror-separator)').forEach((image) => {
    if (observedImages.has(image)) return
    observedImages.add(image)
    resizeObserver.observe(image)
  })
}

function isIgnoredEditorCommentElement(element: HTMLElement): boolean {
  return element.getAttribute('data-toolbar-item') === 'true'
    || element.getAttribute('data-drive-markdown-comment-excluded') === 'true'
}

function isInsideCodeMirror(target: Node): boolean {
  const element = target instanceof HTMLElement ? target : target.parentElement
  return Boolean(element?.closest('.cm-editor'))
}

function isEditorPlaceholderBreak(node: HTMLElement): boolean {
  if (node.classList.contains('ProseMirror-trailingBreak')) return true
  const parent = node.parentElement
  if (!parent || !PLACEHOLDER_BREAK_BLOCK_TAGS.has(parent.tagName)) return false
  if (!node.nextSibling && node.previousSibling instanceof HTMLElement
    && node.previousSibling.dataset.driveMarkdownHtmlSource === 'true') return true
  const siblings = Array.from(parent.childNodes).filter((sibling) => sibling !== node)
  if (siblings.length === 0) return true
  return siblings.every((sibling) => (
    sibling instanceof HTMLElement
    && (
      sibling.getAttribute('data-lexical-decorator') === 'true'
      || isIgnoredEditorCommentElement(sibling)
      || (parent.tagName === 'LI' && (sibling.tagName === 'UL' || sibling.tagName === 'OL'))
    )
  ))
}

type TextChangeWindow = {
  readonly prefix: number
  readonly previousChangeEnd: number
  readonly delta: number
}

function computeTextChangeWindow(previousText: string, nextText: string): TextChangeWindow {
  let prevUtf16 = 0
  let nextUtf16 = 0
  let prefix = 0
  while (prevUtf16 < previousText.length && nextUtf16 < nextText.length) {
    const prevCp = previousText.codePointAt(prevUtf16)!
    const nextCp = nextText.codePointAt(nextUtf16)!
    if (prevCp !== nextCp) break
    const width = prevCp > 0xffff ? 2 : 1
    prevUtf16 += width
    nextUtf16 += width
    prefix += 1
  }

  let prevEndUtf16 = previousText.length
  let nextEndUtf16 = nextText.length
  while (prevEndUtf16 > prevUtf16 && nextEndUtf16 > nextUtf16) {
    const prevWidth = trailingCodePointWidth(previousText, prevEndUtf16, prevUtf16)
    const nextWidth = trailingCodePointWidth(nextText, nextEndUtf16, nextUtf16)
    if (prevWidth !== nextWidth) break
    const prevCp = previousText.codePointAt(prevEndUtf16 - prevWidth)!
    const nextCp = nextText.codePointAt(nextEndUtf16 - nextWidth)!
    if (prevCp !== nextCp) break
    prevEndUtf16 -= prevWidth
    nextEndUtf16 -= nextWidth
  }

  const previousMiddle = codePointLengthSlice(previousText, prevUtf16, prevEndUtf16)
  const nextMiddle = codePointLengthSlice(nextText, nextUtf16, nextEndUtf16)
  return {
    prefix,
    previousChangeEnd: prefix + previousMiddle,
    delta: nextMiddle - previousMiddle,
  }
}

function applyTextChangeWindow(change: TextChangeWindow, range: TextRange): TextRange | null {
  if (range.end <= change.prefix) return range
  if (range.start >= change.previousChangeEnd) {
    return { start: range.start + change.delta, end: range.end + change.delta }
  }
  return null
}

export function mapWorkingRange(
  previousText: string,
  nextText: string,
  range: TextRange,
): TextRange | null {
  return applyTextChangeWindow(computeTextChangeWindow(previousText, nextText), range)
}

function mapWorkingRanges(
  previousText: string,
  nextText: string,
  ranges: ReadonlyMap<string, TextRange | null>,
): Map<string, TextRange | null> {
  const change = computeTextChangeWindow(previousText, nextText)
  return new Map([...ranges].map(([threadId, range]) => [
    threadId,
    range ? applyTextChangeWindow(change, range) : null,
  ]))
}

export function initialWorkingRanges(
  threads: readonly DriveAnnotationThreadDto[],
  renderedText: string,
): Map<string, TextRange | null> {
  const normalizedRenderedText = normalizeAnnotationText(renderedText)
  const utf16Offsets = codePointUtf16Offsets(normalizedRenderedText)
  const renderedLength = utf16Offsets.length - 1
  let codePointByUtf16: readonly number[] | null = null
  const getCodePointByUtf16 = () => {
    codePointByUtf16 ??= codePointOffsetsByUtf16(normalizedRenderedText)
    return codePointByUtf16
  }
  const sliceRange = (start: number, end: number) =>
    normalizedRenderedText.slice(utf16Offsets[start] ?? 0, utf16Offsets[end] ?? normalizedRenderedText.length)

  const results = new Map<string, TextRange | null>()
  const pendingModified: Array<{
    readonly threadId: string
    readonly range: TextRange | null
    readonly quote: DriveAnnotationTextQuoteSelector
  }> = []
  let hasExactDrift = false

  for (const thread of threads) {
    if (thread.anchorStatus === 'orphaned' || thread.target.kind !== 'textRange') {
      results.set(thread.id, null)
      continue
    }
    const range = thread.anchor?.resolvedRenderedRange ?? null
    const quote = thread.anchor && thread.anchor.selectors.kind !== 'image'
      ? thread.anchor.selectors.quote
      : thread.target.quote
    const bounded = Boolean(range && range.end > range.start && range.start >= 0 && range.end <= renderedLength)
    if (thread.anchor && thread.anchor.quoteStatus !== 'exact') {
      pendingModified.push({
        threadId: thread.id,
        range: bounded ? range : null,
        quote,
      })
      continue
    }
    const exact = normalizeAnnotationText(quote.exact)
    if (bounded && range && sliceRange(range.start, range.end) === exact) {
      results.set(thread.id, range)
      continue
    }
    hasExactDrift = true
    results.set(
      thread.id,
      relocateWorkingRange(
        normalizedRenderedText,
        utf16Offsets,
        getCodePointByUtf16(),
        quote,
      ),
    )
  }

  for (const item of pendingModified) {
    results.set(
      item.threadId,
      resolveModifiedWorkingRange({
        renderedText: normalizedRenderedText,
        utf16Offsets,
        getCodePointByUtf16,
        range: item.range,
        quote: item.quote,
        hasExactDrift,
      }),
    )
  }

  return results
}

function relocateWorkingRange(
  renderedText: string,
  utf16Offsets: readonly number[],
  codePointByUtf16: readonly number[],
  quote: DriveAnnotationTextQuoteSelector,
): TextRange | null {
  const exact = normalizeAnnotationText(quote.exact)
  if (!exact) return null
  const prefix = normalizeAnnotationText(quote.prefix)
  const suffix = normalizeAnnotationText(quote.suffix)
  const matches: TextRange[] = []
  let cursor = 0
  while (cursor <= renderedText.length) {
    const index = renderedText.indexOf(exact, cursor)
    if (index === -1) break
    matches.push({
      start: codePointByUtf16[index]!,
      end: codePointByUtf16[index + exact.length]!,
    })
    cursor = index + 1
  }
  if (matches.length === 0) return null
  if (matches.length === 1) return matches[0]!
  const scored = matches
    .map((match) => {
      let context = 0
      const startUtf16 = utf16Offsets[match.start] ?? 0
      const endUtf16 = utf16Offsets[match.end] ?? renderedText.length
      if (prefix && startUtf16 >= prefix.length && renderedText.slice(startUtf16 - prefix.length, startUtf16) === prefix) {
        context += 1
      }
      if (suffix && renderedText.slice(endUtf16, endUtf16 + suffix.length) === suffix) {
        context += 1
      }
      return { match, context }
    })
    .sort((left, right) => right.context - left.context)
  const best = scored[0]
  const second = scored[1]
  if (!best || best.context === 0) return null
  if (second && second.context === best.context) return null
  return best.match
}

function resolveModifiedWorkingRange(input: {
  readonly renderedText: string
  readonly utf16Offsets: readonly number[]
  readonly getCodePointByUtf16: () => readonly number[]
  readonly range: TextRange | null
  readonly quote: DriveAnnotationTextQuoteSelector
  readonly hasExactDrift: boolean
}): TextRange | null {
  const exact = normalizeAnnotationText(input.quote.exact)
  const prefix = normalizeAnnotationText(input.quote.prefix)
  const suffix = normalizeAnnotationText(input.quote.suffix)
  if (input.range) {
    const startUtf16 = input.utf16Offsets[input.range.start] ?? 0
    const endUtf16 = input.utf16Offsets[input.range.end] ?? input.renderedText.length
    const current = input.renderedText.slice(startUtf16, endUtf16)
    if (!prefix && !suffix && !input.hasExactDrift) return input.range
    if (matchesModifiedContext(input.renderedText, startUtf16, endUtf16, current, exact, prefix, suffix)) {
      return input.range
    }
  }
  return relocateModifiedRangeByContext(
    input.renderedText,
    input.getCodePointByUtf16(),
    exact,
    prefix,
    suffix,
  )
}

function matchesModifiedContext(
  renderedText: string,
  startUtf16: number,
  endUtf16: number,
  current: string,
  exact: string,
  prefix: string,
  suffix: string,
): boolean {
  const prefixProbe = tailProbe(prefix)
  if (prefixProbe && startUtf16 >= prefixProbe.length
    && renderedText.slice(startUtf16 - prefixProbe.length, startUtf16) === prefixProbe) {
    return true
  }
  const suffixProbe = headProbe(suffix)
  if (suffixProbe && renderedText.slice(endUtf16, endUtf16 + suffixProbe.length) === suffixProbe) {
    return true
  }
  return bigramOverlap(current, exact) >= 0.35
}

function relocateModifiedRangeByContext(
  renderedText: string,
  codePointByUtf16: readonly number[],
  exact: string,
  prefix: string,
  suffix: string,
): TextRange | null {
  const prefixProbe = tailProbe(prefix, 16)
  const suffixProbe = headProbe(suffix, 16)
  if (!prefixProbe || !suffixProbe) return null
  const exactLength = Math.max(1, exact.length)
  const maxSpan = Math.max(exactLength * 4, exactLength + 256)
  const strongContext = codePointLength(prefixProbe) >= 8 && codePointLength(suffixProbe) >= 8
  const matches: TextRange[] = []
  let cursor = 0
  while (cursor <= renderedText.length) {
    const prefixIndex = renderedText.indexOf(prefixProbe, cursor)
    if (prefixIndex === -1) break
    const spanStart = prefixIndex + prefixProbe.length
    const searchLimit = Math.min(renderedText.length, spanStart + maxSpan + suffixProbe.length)
    const windowText = renderedText.slice(spanStart, searchLimit)
    const relativeSuffixIndex = windowText.indexOf(suffixProbe)
    if (relativeSuffixIndex > 0) {
      if (windowText.indexOf(suffixProbe, relativeSuffixIndex + 1) !== -1) return null
      const candidate = windowText.slice(0, relativeSuffixIndex)
      if (strongContext || bigramOverlap(candidate, exact) >= 0.2) {
        matches.push({
          start: codePointByUtf16[spanStart]!,
          end: codePointByUtf16[spanStart + relativeSuffixIndex]!,
        })
        if (matches.length > 1) return null
      }
    }
    cursor = prefixIndex + 1
  }
  return matches.length === 1 ? matches[0]! : null
}

const MIN_MODIFIED_CONTEXT_PROBE_POINTS = 4

function tailProbe(value: string, maxChars = 8): string {
  if (!value) return ''
  const points = Array.from(value)
  if (points.length < MIN_MODIFIED_CONTEXT_PROBE_POINTS) return ''
  return points.slice(-Math.min(maxChars, points.length)).join('')
}

function headProbe(value: string, maxChars = 8): string {
  if (!value) return ''
  const points = Array.from(value)
  if (points.length < MIN_MODIFIED_CONTEXT_PROBE_POINTS) return ''
  return points.slice(0, Math.min(maxChars, points.length)).join('')
}

function bigramOverlap(left: string, right: string): number {
  const leftPoints = Array.from(left)
  const rightPoints = Array.from(right)
  if (leftPoints.length < 2 || rightPoints.length < 2) {
    return left && left === right ? 1 : 0
  }
  const counts = new Map<string, number>()
  for (let index = 0; index < leftPoints.length - 1; index += 1) {
    const gram = `${leftPoints[index]}${leftPoints[index + 1]}`
    counts.set(gram, (counts.get(gram) ?? 0) + 1)
  }
  let shared = 0
  for (let index = 0; index < rightPoints.length - 1; index += 1) {
    const gram = `${rightPoints[index]}${rightPoints[index + 1]}`
    const remaining = counts.get(gram) ?? 0
    if (remaining > 0) {
      shared += 1
      counts.set(gram, remaining - 1)
    }
  }
  return (2 * shared) / (leftPoints.length - 1 + rightPoints.length - 1)
}

function codePointOffsetsByUtf16(value: string): readonly number[] {
  const offsets = new Array<number>(value.length + 1)
  let codePointOffset = 0
  for (let index = 0; index < value.length; index += 1) {
    offsets[index] = codePointOffset
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        offsets[index + 1] = codePointOffset
        index += 1
      }
    }
    codePointOffset += 1
  }
  offsets[value.length] = codePointOffset
  return offsets
}

function normalizeAnnotationText(value: string): string {
  return value.replace(/\r\n?/gu, '\n')
}

function measureGeometry(input: {
  readonly contentHost: HTMLElement
  readonly contentRoot: HTMLElement
  readonly imagePreviewUrls: ReadonlyMap<string, string | null>
  readonly model: DriveEditorTextModel
  readonly projection: DriveMarkdownProjectionDto | null | undefined
  readonly scroller: HTMLElement
  readonly threads: readonly DriveAnnotationThreadDto[]
  readonly workingRanges: ReadonlyMap<string, TextRange | null>
}): DriveEditorCommentGeometry {
  const hostRect = input.contentHost.getBoundingClientRect()
  const scrollerRect = input.scroller.getBoundingClientRect()
  const anchorTopByThreadId: Record<string, number | null> = {}
  const overlayRects: DriveEditorCommentOverlayRect[] = []
  const measuredRanges = new Map<string, readonly DOMRect[]>()
  let imageCandidates: readonly DriveEditorImageCandidate[] | null = null
  let imageCandidateRectByElement: Map<HTMLElement, DOMRect> | null = null

  for (const thread of input.threads) {
    const positionUnavailable = thread.anchor
      ? thread.anchor.positionStatus !== 'attached'
      : thread.anchorStatus === 'orphaned'
    if (positionUnavailable) {
      anchorTopByThreadId[thread.id] = null
      continue
    }
    if (thread.target.kind === 'image') {
      if (!imageCandidates) {
        imageCandidates = collectDriveEditorImageCandidates(input.contentRoot)
        imageCandidateRectByElement = new Map()
        for (const candidate of imageCandidates) {
          if (candidate.rect) {
            imageCandidateRectByElement.set(candidate.element, candidate.rect)
          }
        }
      }
      const image = findDriveEditorCommentImage(
        input.contentRoot,
        thread,
        input.projection,
        input.imagePreviewUrls,
        imageCandidates,
      )
      if (!image) {
        anchorTopByThreadId[thread.id] = null
        continue
      }
      const rect = imageCandidateRectByElement?.get(image) ?? image.getBoundingClientRect()
      if ((hostRect.width > 0 || hostRect.height > 0) && (rect.width <= 0 || rect.height <= 0)) {
        anchorTopByThreadId[thread.id] = null
        continue
      }
      anchorTopByThreadId[thread.id] = rect.top - scrollerRect.top + input.scroller.scrollTop
      overlayRects.push(toOverlayRect(`${thread.id}-image`, thread.id, rect, hostRect))
      continue
    }

    const range = input.workingRanges.get(thread.id) ?? null
    if (!range) {
      anchorTopByThreadId[thread.id] = null
      continue
    }
    const rangeKey = `${range.start}:${range.end}`
    let rects = measuredRanges.get(rangeKey)
    if (!rects) {
      rects = measureTextRange(input.model, range)
      measuredRanges.set(rangeKey, rects)
    }
    const first = rects[0]
    if (!first) {
      anchorTopByThreadId[thread.id] = null
      continue
    }
    anchorTopByThreadId[thread.id] = first.top - scrollerRect.top + input.scroller.scrollTop
    rects.forEach((rect, index) => {
      overlayRects.push(toOverlayRect(`${thread.id}-${index}`, thread.id, rect, hostRect))
    })
  }

  return {
    anchorTopByThreadId,
    overlayRects,
    naturalHeight: hostRect.height,
  }
}

function elementDomBoundary(element: Element): DriveEditorDomBoundary | null {
  const parent = element.parentNode
  if (!parent) return null
  const index = Array.prototype.indexOf.call(parent.childNodes, element) as number
  if (index < 0) return null
  return { parent, startOffset: index, endOffset: index + 1 }
}

function measureTextRange(model: DriveEditorTextModel, range: TextRange): readonly DOMRect[] {
  const start = findBoundary(model.segments, range.start, 'start')
  const end = findBoundary(model.segments, range.end, 'end')
  if (!start || !end) return []
  for (let index = start.index; index <= end.index; index += 1) {
    const segment = model.segments[index]!
    if (segment.unmeasurable && segment.start < range.end && segment.end > range.start) return []
  }
  const startPoint = resolveSegmentDomPoint(start.segment, start.offset, 'start')
  const endPoint = resolveSegmentDomPoint(end.segment, end.offset, 'end')
  if (!startPoint || !endPoint) return []

  const domRange = document.createRange()
  domRange.setStart(startPoint.node, startPoint.offset)
  domRange.setEnd(endPoint.node, endPoint.offset)
  return Array.from(domRange.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0)
}

function resolveSegmentDomPoint(
  segment: DriveEditorTextSegment,
  offset: number,
  bias: 'start' | 'end',
): { readonly node: Node; readonly offset: number } | null {
  if (segment.node) {
    const fallback = bias === 'start' ? 0 : segment.node.length
    const resolvedOffset = codePointOffsetToUtf16InText(segment.node.data, offset)
    return { node: segment.node, offset: resolvedOffset ?? fallback }
  }
  if (!segment.unmeasurable && segment.domBoundary) {
    return {
      node: segment.domBoundary.parent,
      offset: offset === 0 ? segment.domBoundary.startOffset : segment.domBoundary.endOffset,
    }
  }
  return null
}

function codePointOffsetToUtf16InText(value: string, targetCodePoint: number): number | null {
  if (targetCodePoint < 0) return null
  if (targetCodePoint === 0) return 0
  let cp = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
    }
    cp += 1
    if (cp === targetCodePoint) return index + 1
  }
  return null
}

function findBoundary(
  segments: readonly DriveEditorTextSegment[],
  offset: number,
  bias: 'start' | 'end',
): { readonly index: number; readonly segment: DriveEditorTextSegment; readonly offset: number } | null {
  let low = 0
  let high = segments.length - 1
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const segment = segments[middle]
    const before = bias === 'start' ? offset >= segment.end : offset > segment.end
    if (before) {
      low = middle + 1
    } else if (offset < segment.start) {
      high = middle - 1
    } else {
      return { index: middle, segment, offset: Math.max(0, Math.min(offset - segment.start, segment.end - segment.start)) }
    }
  }
  return null
}

export function findDriveEditorCommentImage(
  root: HTMLElement,
  thread: DriveAnnotationThreadDto,
  projection: DriveMarkdownProjectionDto | null | undefined,
  imagePreviewUrls: ReadonlyMap<string, string | null>,
  precollectedCandidates?: readonly DriveEditorImageCandidate[],
): HTMLElement | null {
  if (thread.target.kind !== 'image') return null
  const target = thread.target
  const projectionImages = projection?.images
  if (!projectionImages) return null
  const anchor = thread.anchor
  const resourceKey = anchor?.selectors.kind === 'image'
    ? anchor.selectors.identity.resourceKey
    : target.resourceKey
  let projectionImage: NonNullable<DriveMarkdownProjectionDto['images']>[number] | undefined
  if (anchor) {
    const resolvedSourceRange = anchor.resolvedSourceRange
    if (anchor.selectors.kind !== 'image'
      || anchor.positionStatus !== 'attached'
      || anchor.quoteStatus !== 'exact'
      || !resolvedSourceRange) return null
    const resolvedMatches = projectionImages.filter((image) => (
      image.sourceStart === resolvedSourceRange.start
      && image.sourceEnd === resolvedSourceRange.end
      && image.resourceKey === resourceKey
    ))
    if (resolvedMatches.length !== 1) return null
    projectionImage = resolvedMatches[0]
  } else {
    projectionImage = projectionImages.find((image) => image.imageId === target.imageId)
    if (!projectionImage || projectionImage.resourceKey !== resourceKey) return null
  }
  if (!projectionImage) return null
  const candidates = precollectedCandidates ?? collectDriveEditorImageCandidates(root)
  const matching = candidates.filter((candidate) =>
    candidateMatchesProjectedSource(candidate, projectionImage, imagePreviewUrls),
  )
  const projectedMatches = projectionImages
    .filter((image) => image.resourceKey === resourceKey)
  if (matching.length !== projectedMatches.length) return null
  if (projectedMatches.length === 1) return matching[0]?.element ?? null
  // Editor DOM has no imageId. Metadata only proves that a distinguishable duplicate sequence is unchanged.
  const targetDescriptorMatches = projectedMatches
    .filter((image) => sameProjectedImageDescriptor(image, projectionImage, imagePreviewUrls))
  if (targetDescriptorMatches.length !== 1) return null
  if (projectedMatches.some((image, index) => !sameProjectedImage(matching[index], image, imagePreviewUrls))) return null
  const ordinal = projectedMatches
    .filter((image) => image.documentIndex < projectionImage.documentIndex)
    .length
  return matching[ordinal]?.element ?? null
}

type DriveEditorImageCandidate = {
  readonly element: HTMLElement
  readonly imageElement: HTMLImageElement | null
  readonly fallbackAuthoredSrc: string | null
  readonly alt: string
  readonly title: string | null
  readonly rect: DOMRect | null
}

function resolvePreviewImageSource(
  authoredSource: string,
  imagePreviewUrls: ReadonlyMap<string, string | null>,
): string | null {
  if (!imagePreviewUrls.has(authoredSource)) return authoredSource
  return imagePreviewUrls.get(authoredSource) ?? null
}

function measureVisibleCommentElementRect(
  element: HTMLElement,
  rootHasLayout: boolean,
): { readonly visible: boolean; readonly rect: DOMRect | null } {
  if (
    element.hidden
    || element.hasAttribute('hidden')
    || element.getAttribute('aria-hidden') === 'true'
    || Boolean(element.closest('[hidden], [aria-hidden="true"]'))
  ) {
    return { visible: false, rect: null }
  }
  if (element.style.display === 'none') return { visible: false, rect: null }
  if (element.isConnected && element.offsetParent === null) {
    const view = element.ownerDocument.defaultView
    if (view?.getComputedStyle(element).display === 'none') {
      return { visible: false, rect: null }
    }
  }
  if (rootHasLayout) {
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return { visible: false, rect: null }
    return { visible: true, rect }
  }
  return { visible: true, rect: null }
}

function collectDriveEditorImageCandidates(root: HTMLElement): readonly DriveEditorImageCandidate[] {
  const rootRect = root.getBoundingClientRect()
  const rootHasLayout = rootRect.width > 0 || rootRect.height > 0
  const seenWrappers = new Set<Element>()
  const candidates: DriveEditorImageCandidate[] = []

  for (const element of root.querySelectorAll<HTMLElement>(
    'img[src]:not(.ProseMirror-separator), [data-drive-markdown-image-fallback="true"]',
  )) {
    const visibility = measureVisibleCommentElementRect(element, rootHasLayout)
    if (!visibility.visible) continue
    if (element instanceof HTMLImageElement) {
      const wrapper = element.closest('[data-drive-image-wrapper="true"]')
      if (wrapper) seenWrappers.add(wrapper)
      candidates.push({
        element,
        imageElement: element,
        fallbackAuthoredSrc: null,
        alt: element.alt,
        title: normalizeImageTitle(element.getAttribute('title')),
        rect: visibility.rect,
      })
      continue
    }
    const wrapper = element.closest('[data-drive-image-wrapper="true"]')
    if (wrapper && seenWrappers.has(wrapper)) continue
    const siblingImg = wrapper?.querySelector<HTMLImageElement>('img[src]:not(.ProseMirror-separator)') ?? null
    const fallbackAuthoredSrc = element.getAttribute('data-drive-image-src')
    const alt = element.getAttribute('data-drive-markdown-image-alt') ?? siblingImg?.alt ?? ''
    const title = normalizeImageTitle(
      element.getAttribute('data-drive-image-title') ?? siblingImg?.getAttribute('title'),
    )
    if (wrapper) seenWrappers.add(wrapper)
    candidates.push({
      element,
      imageElement: siblingImg,
      fallbackAuthoredSrc,
      alt,
      title,
      rect: visibility.rect,
    })
  }

  return candidates
}

function candidateMatchesProjectedSource(
  candidate: DriveEditorImageCandidate,
  projected: NonNullable<DriveMarkdownProjectionDto['images']>[number],
  imagePreviewUrls: ReadonlyMap<string, string | null>,
): boolean {
  const previewSource = resolvePreviewImageSource(projected.source, imagePreviewUrls)
  if (candidate.fallbackAuthoredSrc !== null) {
    if (
      candidate.fallbackAuthoredSrc === projected.source
      || sameImageSourceValue(candidate.fallbackAuthoredSrc, projected.source)
    ) {
      return true
    }
  }
  if (previewSource !== null && candidate.imageElement) {
    return sameImageSource(candidate.imageElement, previewSource)
  }
  return false
}

function sameProjectedImageDescriptor(
  left: NonNullable<DriveMarkdownProjectionDto['images']>[number],
  right: NonNullable<DriveMarkdownProjectionDto['images']>[number],
  imagePreviewUrls: ReadonlyMap<string, string | null>,
): boolean {
  const leftSource = resolvePreviewImageSource(left.source, imagePreviewUrls)
  const rightSource = resolvePreviewImageSource(right.source, imagePreviewUrls)
  const sameSource =
    leftSource !== null && rightSource !== null
      ? sameImageSourceValue(leftSource, rightSource)
      : leftSource === null && rightSource === null && sameImageSourceValue(left.source, right.source)
  return sameSource
    && left.alt === right.alt
    && normalizeImageTitle(left.title) === normalizeImageTitle(right.title)
}

function sameProjectedImage(
  candidate: DriveEditorImageCandidate | undefined,
  projected: NonNullable<DriveMarkdownProjectionDto['images']>[number],
  imagePreviewUrls: ReadonlyMap<string, string | null>,
): boolean {
  if (!candidate) return false
  return candidateMatchesProjectedSource(candidate, projected, imagePreviewUrls)
    && candidate.alt === projected.alt
    && candidate.title === normalizeImageTitle(projected.title)
}

function normalizeImageTitle(value: string | null | undefined): string | null {
  return value ? value : null
}

function sameImageSource(image: HTMLImageElement, expected: string): boolean {
  const authored = image.getAttribute('src') ?? ''
  if (authored === expected || image.currentSrc === expected) return true
  return sameImageSourceValue(authored, expected)
}

function sameImageSourceValue(actual: string, expected: string): boolean {
  try {
    return new URL(actual, document.baseURI).href === new URL(expected, document.baseURI).href
  } catch {
    return false
  }
}

function toOverlayRect(
  key: string,
  threadId: string,
  rect: Pick<DOMRect, 'top' | 'left' | 'width' | 'height'>,
  hostRect: Pick<DOMRect, 'top' | 'left'>,
): DriveEditorCommentOverlayRect {
  return {
    key,
    threadId,
    top: rect.top - hostRect.top,
    left: rect.left - hostRect.left,
    width: rect.width,
    height: rect.height,
  }
}

function codePointUtf16Offsets(value: string): readonly number[] {
  const offsets: number[] = [0]
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
    }
    offsets.push(index + 1)
  }
  return offsets
}

function codePointLength(value: string): number {
  return codePointLengthSlice(value, 0, value.length)
}

function codePointLengthSlice(value: string, start: number, end: number): number {
  let count = 0
  for (let index = start; index < end; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < end) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
    }
    count += 1
  }
  return count
}

function trailingCodePointWidth(value: string, end: number, minStart: number): number {
  if (end - 2 >= minStart) {
    const low = value.charCodeAt(end - 1)
    const high = value.charCodeAt(end - 2)
    if (low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff) return 2
  }
  return 1
}

function sameGeometry(left: DriveEditorCommentGeometry, right: DriveEditorCommentGeometry): boolean {
  if (!near(left.naturalHeight, right.naturalHeight)) return false
  const leftEntries = Object.entries(left.anchorTopByThreadId)
  const rightEntries = Object.entries(right.anchorTopByThreadId)
  if (leftEntries.length !== rightEntries.length) return false
  for (const [threadId, leftTop] of leftEntries) {
    const rightTop = right.anchorTopByThreadId[threadId]
    if (leftTop === null || rightTop === null) {
      if (leftTop !== rightTop) return false
    } else if (!near(leftTop, rightTop)) return false
  }
  if (left.overlayRects.length !== right.overlayRects.length) return false
  return left.overlayRects.every((rect, index) => {
    const other = right.overlayRects[index]
    return rect.key === other?.key
      && rect.threadId === other.threadId
      && near(rect.top, other.top)
      && near(rect.left, other.left)
      && near(rect.width, other.width)
      && near(rect.height, other.height)
  })
}

function near(left: number, right: number): boolean {
  return Math.abs(left - right) < GEOMETRY_EPSILON
}
