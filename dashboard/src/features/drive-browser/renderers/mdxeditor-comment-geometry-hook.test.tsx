// @vitest-environment jsdom

import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DriveAnnotationThreadDto } from '@synapse/shared'
import {
  useDriveEditorCommentGeometry,
  type DriveEditorCodeBlockTextReader,
} from './drive-editor-comment-geometry'
;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement | null = null

afterEach(() => {
  if (root) act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(document, 'fonts')
})

describe('useDriveEditorCommentGeometry', () => {
  it('batches resize work by frame and measures duplicate ranges once', async () => {
    const frames = new Map<number, FrameRequestCallback>()
    let frameId = 0
    const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      frameId += 1
      frames.set(frameId, callback)
      return frameId
    })
    vi.stubGlobal('requestAnimationFrame', requestAnimationFrame)
    vi.stubGlobal(
      'cancelAnimationFrame',
      vi.fn((id: number) => frames.delete(id))
    )
    TestResizeObserver.instances = []
    vi.stubGlobal('ResizeObserver', TestResizeObserver)
    const getClientRects = vi.fn(() => [
      rect({ top: 80, left: 20, width: 50, height: 18 }),
    ])
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: getClientRects,
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function () {
        if (this.hasAttribute('data-test-scroll'))
          return rect({ top: 10, left: 0, width: 600, height: 400 })
        if (this.hasAttribute('data-test-host'))
          return rect({ top: 10, left: 0, width: 600, height: 300 })
        return rect({})
      }
    )

    renderHook([commentThread('thread-1'), commentThread('thread-2')])
    expect(frames.size).toBe(1)
    await flushFrames(frames)

    expect(getClientRects).toHaveBeenCalledTimes(1)
    expect(resultElement().dataset.anchors).toBe('thread-1:70,thread-2:70')
    const observer = TestResizeObserver.instances[0]
    if (!observer) throw new Error('Missing ResizeObserver')

    observer.emit()
    observer.emit()
    expect(frames.size).toBe(1)
    await flushFrames(frames)

    expect(getClientRects).toHaveBeenCalledTimes(2)
    expect(requestAnimationFrame).toHaveBeenCalledTimes(2)

    const scroller = document.querySelector<HTMLElement>(
      '[data-test-scroll="true"]'
    )
    if (!scroller) throw new Error('Missing editor scroller')
    scroller.dispatchEvent(new Event('scroll'))

    expect(frames.size).toBe(0)
    expect(getClientRects).toHaveBeenCalledTimes(2)
  })

  it('cancels pending geometry work when the editor unmounts', () => {
    const frames = new Map<number, FrameRequestCallback>()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(1, callback)
      return 1
    })
    const cancelAnimationFrame = vi.fn((id: number) => frames.delete(id))
    vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame)
    TestResizeObserver.instances = []
    vi.stubGlobal('ResizeObserver', TestResizeObserver)

    renderHook([commentThread('thread-1')])
    expect(frames.size).toBe(1)
    act(() => root?.unmount())
    root = null

    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
    expect(frames.size).toBe(0)
    expect(TestResizeObserver.instances[0]?.disconnected).toBe(true)
  })

  it('trusts a bounded server range when the authoritative quote status is modified', async () => {
    const frames = new Map<number, FrameRequestCallback>()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = frames.size + 1
      frames.set(id, callback)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    vi.stubGlobal('ResizeObserver', TestResizeObserver)
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [rect({ top: 80, left: 20, width: 50, height: 18 })],
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function () {
        if (this.hasAttribute('data-test-scroll'))
          return rect({ top: 10, left: 0, width: 600, height: 400 })
        if (this.hasAttribute('data-test-host'))
          return rect({ top: 10, left: 0, width: 600, height: 300 })
        return rect({})
      }
    )
    const source = commentThread('thread-1')
    if (source.target.kind !== 'textRange')
      throw new Error('Expected text range thread')
    const modified: DriveAnnotationThreadDto = {
      ...source,
      target: {
        ...source.target,
        quote: { exact: 'Older', prefix: '', suffix: '' },
      },
      anchor: source.anchor
        ? { ...source.anchor, quoteStatus: 'modified' as const }
        : null,
    }

    renderHook([modified])
    await flushFrames(frames)

    expect(resultElement().dataset.anchors).toBe('thread-1:70')
  })

  it('ignores CodeMirror DOM virtualization mutations when a CodeBlockNode reader is attached', async () => {
    const frames = new Map<number, FrameRequestCallback>()
    let frameId = 0
    const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      frameId += 1
      frames.set(frameId, callback)
      return frameId
    })
    vi.stubGlobal('requestAnimationFrame', requestAnimationFrame)
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    vi.stubGlobal('ResizeObserver', TestResizeObserver)
    const getClientRects = vi.fn(() => [
      rect({ top: 120, left: 20, width: 50, height: 18 }),
    ])
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: getClientRects,
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function () {
        if (this.hasAttribute('data-test-scroll'))
          return rect({ top: 10, left: 0, width: 600, height: 400 })
        if (this.hasAttribute('data-test-host'))
          return rect({ top: 10, left: 0, width: 600, height: 300 })
        return rect({})
      }
    )

    const fullCode = 'line-1\nline-2\nline-3'
    const start = fullCode.length
    const thread = commentThread('thread-after-code', { start, end: start + 5 }, 'Notes')

    let readerCalls = 0
    const codeBlockReader: DriveEditorCodeBlockTextReader = () => {
      readerCalls += 1
      const block = document.querySelector<HTMLElement>('[data-test-codeblock="true"]')
      return block ? new Map([[block, fullCode]]) : new Map()
    }

    renderHook([thread], { withCodeMirror: true, codeBlockReader })
    await flushFrames(frames)

    expect(readerCalls).toBe(1)
    expect(resultElement().dataset.anchors).toBe('thread-after-code:110')
    expect(getClientRects).toHaveBeenCalledTimes(1)

    const observer = TestResizeObserver.instances[0]
    if (!observer) throw new Error('Missing ResizeObserver')
    const observedTargetCount = observer.observedTargets.length

    const cmContent = document.querySelector<HTMLElement>('.cm-content')!
    await act(async () => {
      const virtualizedLine = document.createElement('div')
      virtualizedLine.className = 'cm-line'
      virtualizedLine.textContent = 'line-2'
      cmContent.append(virtualizedLine)
      await Promise.resolve()
    })

    expect(frames.size).toBe(0)
    expect(readerCalls).toBe(1)
    expect(getClientRects).toHaveBeenCalledTimes(1)
    expect(observer.observedTargets.length).toBe(observedTargetCount)
    expect(resultElement().dataset.anchors).toBe('thread-after-code:110')
  })

  it('measures comments spanning inline <br> elements and re-seeds clean documents after async decorator hydration', async () => {
    const frames = new Map<number, FrameRequestCallback>()
    let nextFrameId = 1
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      const id = nextFrameId
      nextFrameId += 1
      frames.set(id, callback)
      return id
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      frames.delete(id)
    })
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function () {
      return [rect({ top: 140, left: 20, width: 100, height: 18 })] as unknown as DOMRectList
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function () {
        if (this.hasAttribute('data-test-scroll'))
          return rect({ top: 10, left: 0, width: 600, height: 400 })
        if (this.hasAttribute('data-test-host'))
          return rect({ top: 10, left: 0, width: 600, height: 300 })
        return rect({})
      }
    )

    // Exact quote "目标" appears twice; thread-2 has stale context, so it only matches
    // once the async image decorator hydrates "示意图" (3 chars) and aligns offset to 11..13.
    const repeatedThread: DriveAnnotationThreadDto = {
      ...commentThread('thread-repeat', { start: 11, end: 13 }, '目标'),
      target: {
        schemaVersion: 1,
        kind: 'textRange',
        surface: 'markdownRenderedText',
        range: { start: 11, end: 13 },
        quote: { exact: '目标', prefix: '旧前缀', suffix: '旧后缀' },
      },
      anchor: {
        ...commentThread('thread-repeat', { start: 11, end: 13 }, '目标').anchor!,
        selectors: {
          schemaVersion: 2,
          kind: 'textRange',
          position: { start: 11, end: 13 },
          quote: { exact: '目标', prefix: '旧前缀', suffix: '旧后缀' },
        },
      },
    }
    const brThread = commentThread('thread-br', { start: 15, end: 22 }, '第一行\n第二行')

    renderHook([repeatedThread, brThread], {
      isClean: true,
      customContent: (
        <>
          <span data-lexical-decorator='true' data-test-img-portal='true' />
          <p>甲目标乙丙新前缀目标新后缀</p>
          <p>第一行<br />第二行</p>
        </>
      ),
    })
    await flushFrames(frames)

    // Before portal hydrates, "示意图" (3 chars) is missing -> offset drifted by -3
    expect(resultElement().dataset.anchors).toBe('thread-repeat:null,thread-br:130')

    // Async React portal mounts <img alt="示意图"> inside the empty decorator span
    await act(async () => {
      const portal = document.querySelector('[data-test-img-portal="true"]')!
      const img = document.createElement('img')
      img.src = '/asset.png'
      img.alt = '示意图'
      portal.append(img)
      await Promise.resolve()
    })
    await flushFrames(frames)

    // Clean document re-seeds working ranges on hydration -> both threads positioned
    expect(resultElement().dataset.anchors).toBe('thread-repeat:130,thread-br:130')
  })

  it('skips observer attachment and DOM geometry measurement when there are no comment threads', async () => {
    const requestAnimationFrame = vi.fn(() => 1)
    vi.stubGlobal('requestAnimationFrame', requestAnimationFrame)
    TestResizeObserver.instances = []
    vi.stubGlobal('ResizeObserver', TestResizeObserver)

    renderHook([])

    const content = document.querySelector<HTMLElement>('.drive-mdxeditor-content')!
    await act(async () => {
      const paragraph = document.createElement('p')
      paragraph.textContent = 'Typing without any comment threads'
      content.append(paragraph)
      await Promise.resolve()
    })

    expect(TestResizeObserver.instances).toHaveLength(0)
    expect(requestAnimationFrame).not.toHaveBeenCalled()
    expect(resultElement().dataset.anchors).toBe('')
  })
})

function GeometryHarness({
  threads,
  withCodeMirror = false,
  codeBlockReader = null,
  isClean,
  customContent,
}: {
  readonly threads: readonly DriveAnnotationThreadDto[]
  readonly withCodeMirror?: boolean
  readonly codeBlockReader?: DriveEditorCodeBlockTextReader | null
  readonly isClean?: boolean
  readonly customContent?: React.ReactNode
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentHostRef = useRef<HTMLDivElement | null>(null)
  const codeBlockTextReaderRef = useRef<DriveEditorCodeBlockTextReader | null>(
    codeBlockReader
  )
  codeBlockTextReaderRef.current = codeBlockReader
  const { geometry } = useDriveEditorCommentGeometry({
    enabled: true,
    layoutKey: 'wide:open',
    resetKey: 'version-1',
    threads,
    projection: null,
    imagePreviewUrls: new Map(),
    scrollRef,
    contentHostRef,
    ...(codeBlockReader ? { codeBlockTextReaderRef } : {}),
    ...(isClean !== undefined ? { isClean } : {}),
  })
  const anchors = Object.entries(geometry.anchorTopByThreadId)
    .map(([threadId, top]) => `${threadId}:${top}`)
    .join(',')
  return (
    <div ref={scrollRef} data-test-scroll='true'>
      <div ref={contentHostRef} data-test-host='true'>
        <div className='drive-mdxeditor-content'>
          {customContent ?? (
            <>
              {withCodeMirror ? (
                <>
                  <img src='/asset.png' alt='' />
                  <div data-test-codeblock='true'>
                    <div className='cm-editor'>
                      <div className='cm-content'>
                        <div className='cm-line'>line-1</div>
                      </div>
                    </div>
                  </div>
                </>
              ) : null}
              Notes
            </>
          )}
        </div>
      </div>
      <output data-test-result='true' data-anchors={anchors} />
    </div>
  )
}

function renderHook(
  threads: readonly DriveAnnotationThreadDto[],
  options?: {
    readonly withCodeMirror?: boolean
    readonly codeBlockReader?: DriveEditorCodeBlockTextReader | null
    readonly isClean?: boolean
    readonly customContent?: React.ReactNode
  }
) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() =>
    root?.render(
      <GeometryHarness
        threads={threads}
        withCodeMirror={options?.withCodeMirror}
        codeBlockReader={options?.codeBlockReader}
        isClean={options?.isClean}
        customContent={options?.customContent}
      />
    )
  )
}

function resultElement(): HTMLOutputElement {
  const element = document.querySelector('[data-test-result="true"]')
  if (!(element instanceof HTMLOutputElement))
    throw new Error('Missing result element')
  return element
}

function commentThread(
  id: string,
  range: { readonly start: number; readonly end: number } = {
    start: 0,
    end: 5,
  },
  quote = 'Notes'
): DriveAnnotationThreadDto {
  return {
    id,
    itemId: 'file',
    baseVersionId: 'version-1',
    targetKind: 'textRange',
    target: {
      schemaVersion: 1,
      kind: 'textRange',
      surface: 'markdownRenderedText',
      range,
      quote: { exact: quote, prefix: '', suffix: '' },
    },
    anchorStatus: 'attached',
    anchor: {
      schemaVersion: 2,
      baseVersionId: 'version-1',
      selectors: {
        schemaVersion: 2,
        kind: 'textRange',
        position: { start: 0, end: 7 },
        quote: { exact: quote, prefix: '', suffix: '' },
        semantic: {
          blockId: 'block-1',
          start: range.start,
          end: range.end,
          headingPath: [],
        },
      },
      positionStatus: 'attached',
      quoteStatus: 'exact',
      resolvedSourceRange: { start: 2, end: 7 },
      resolvedRenderedRange: range,
      confidence: 1,
      lastResolvedVersionId: 'version-1',
    },
    author: { id: 'user-1', email: null, handle: 'author' },
    comments: [],
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    status: 'open',
    permissions: { canDelete: true, canChangeStatus: true },
  }
}

class TestResizeObserver implements ResizeObserver {
  static instances: TestResizeObserver[] = []
  disconnected = false
  readonly observedTargets: Element[] = []
  private readonly callback: ResizeObserverCallback

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    TestResizeObserver.instances.push(this)
  }

  observe(target: Element) {
    this.observedTargets.push(target)
  }
  unobserve() {}
  disconnect() {
    this.disconnected = true
  }
  emit() {
    this.callback([], this)
  }
}

function rect(input: Partial<DOMRect>): DOMRect {
  const top = input.top ?? 0
  const left = input.left ?? 0
  const width = input.width ?? 0
  const height = input.height ?? 0
  return {
    x: left,
    y: top,
    top,
    left,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  }
}

async function flushFrames(frames: Map<number, FrameRequestCallback>) {
  while (frames.size > 0) {
    const pending = [...frames]
    frames.clear()
    await act(async () => {
      pending.forEach(([, callback]) => callback(0))
    })
  }
}
