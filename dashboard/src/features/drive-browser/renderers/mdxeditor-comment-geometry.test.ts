// @vitest-environment jsdom

import { act, createElement, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type {
  DriveAnnotationThreadDto,
  DriveMarkdownProjectionDto,
} from '@synapse/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDriveEditorTextModel,
  findDriveEditorCommentImage,
  initialWorkingRanges,
  mapWorkingRange,
  useDriveEditorCommentGeometry,
} from './drive-editor-comment-geometry'

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let hookRoot: Root | null = null
let hookHost: HTMLDivElement | null = null

afterEach(() => {
  if (hookRoot) act(() => hookRoot?.unmount())
  hookHost?.remove()
  hookRoot = null
  hookHost = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('MDXEditor comment geometry', () => {
  it('builds Unicode code-point offsets across formatted and nested editor text', () => {
    const root = document.createElement('div')
    root.innerHTML = '<p>前缀<strong>目标🙂</strong></p><table><tbody><tr><td>单元格</td></tr></tbody></table>'

    const model = createDriveEditorTextModel(root)

    expect(model.text).toBe('前缀目标🙂单元格')
    expect(model.segments.at(-1)?.end).toBe(Array.from(model.text).length)
  })

  it('preserves rendered offsets for image alt text and line breaks without treating them as DOM text', () => {
    const root = document.createElement('div')
    root.innerHTML = '<p>之前<img src="/asset.png" alt="示意图">之后<br>末尾</p>'

    const model = createDriveEditorTextModel(root)

    expect(model.text).toBe('之前示意图之后\n末尾')
    expect(model.segments.filter((segment) => segment.node === null)).toHaveLength(2)
  })

  it('ignores ProseMirror trailing breaks and separator imgs while keeping real line breaks', () => {
    const root = document.createElement('div')
    root.innerHTML = [
      '<p><span class="node-driveImage"><img src="/a.png" alt="图"></span><img class="ProseMirror-separator" alt=""><br class="ProseMirror-trailingBreak"></p>',
      '<p>前段<br><br class="ProseMirror-trailingBreak"></p>',
      '<p>后段</p>',
    ].join('')

    const model = createDriveEditorTextModel(root)

    expect(model.text).toBe('图前段\n后段')
  })

  it('keeps CodeMirror text in the offset model without exposing a precise DOM range', () => {
    const root = document.createElement('div')
    root.innerHTML = '<p>之前</p><div class="cm-content"><div class="cm-line"><span>const value = 1</span></div><div class="cm-line">return value</div></div><p>之后</p>'

    const model = createDriveEditorTextModel(root)

    expect(model.text).toBe('之前const value = 1\nreturn value之后')
    expect(model.segments.find((segment) => segment.start === 2)?.node).toBeNull()
  })

  it('moves a comment after an insertion while keeping comments before it stable', () => {
    expect(mapWorkingRange('前面目标后面', '新增前面目标后面', { start: 2, end: 4 })).toEqual({ start: 4, end: 6 })
    expect(mapWorkingRange('前面目标后面', '前面目标后面新增', { start: 2, end: 4 })).toEqual({ start: 2, end: 4 })
  })

  it('stops local positioning when an edit overlaps the comment range', () => {
    expect(mapWorkingRange('前面目标后面', '前面改动后面', { start: 2, end: 4 })).toBeNull()
  })

  it('uses code-point rather than UTF-16 offsets', () => {
    expect(mapWorkingRange('🙂目标', '前🙂目标', { start: 1, end: 3 })).toEqual({ start: 2, end: 4 })
  })

  it('relocates an exact anchor whose cached rendered offset drifted in the editor text', () => {
    const text = '前言译文目标正文后续'
    const ranges = initialWorkingRanges(
      [commentThread({ exact: '目标', cached: { start: 0, end: 2 } })],
      text,
    )

    expect(ranges.get('thread-drift')).toEqual({ start: 4, end: 6 })
  })

  it('keeps the cached range when the quote still matches it', () => {
    const text = '前言目标正文后续'
    const ranges = initialWorkingRanges(
      [commentThread({ exact: '目标', cached: { start: 2, end: 4 } })],
      text,
    )

    expect(ranges.get('thread-drift')).toEqual({ start: 2, end: 4 })
  })

  it('uses prefix and suffix context to relocate a repeated quote', () => {
    const text = '甲字段名甲说明乙字段名乙说明'
    const ranges = initialWorkingRanges(
      [commentThread({
        exact: '字段名',
        prefix: '乙',
        suffix: '乙',
        cached: { start: 2, end: 5 },
      })],
      text,
    )

    expect(ranges.get('thread-drift')).toEqual({ start: 8, end: 11 })
  })

  it('leaves a repeated quote without matching context unlocated', () => {
    const text = '甲字段名甲说明乙字段名乙说明'
    const ranges = initialWorkingRanges(
      [commentThread({ exact: '字段名', cached: { start: 2, end: 5 } })],
      text,
    )

    expect(ranges.get('thread-drift')).toBeNull()
  })

  it('keeps code-point offsets when a surrogate pair precedes the relocated quote', () => {
    const text = '🙂前言目标后续'
    const ranges = initialWorkingRanges(
      [commentThread({ exact: '目标', cached: { start: 0, end: 2 } })],
      text,
    )

    expect(ranges.get('thread-drift')).toEqual({ start: 3, end: 5 })
  })

  it('relocates when the cached range falls beyond a shorter editor text', () => {
    const ranges = initialWorkingRanges(
      [commentThread({ exact: '目标', cached: { start: 20, end: 22 } })],
      '前言目标后续',
    )

    expect(ranges.get('thread-drift')).toEqual({ start: 2, end: 4 })
  })

  it('uses authoritative CodeBlockNode text instead of virtualized CodeMirror DOM lines', () => {
    const root = document.createElement('div')
    root.innerHTML = [
      '<p>之前</p>',
      '<div data-lexical-decorator="true">',
      '<div class="cm-editor"><div class="cm-content"><div class="cm-line">line 1</div></div></div>',
      '</div>',
      '<p>之后</p>',
    ].join('')
    const codeBlockHost = root.querySelector<HTMLElement>('[data-lexical-decorator="true"]')!
    const fullCode = 'line 1\nline 2\nline 3\nline 4'

    const model = createDriveEditorTextModel(root, new Map([[codeBlockHost, fullCode]]))

    expect(model.text).toBe(`之前${fullCode}之后`)
    const codeSegment = model.segments.find((segment) => segment.start === 2)
    expect(codeSegment?.node).toBeNull()
    expect(codeSegment?.end).toBe(2 + fullCode.length)
  })

  it('ignores empty placeholder breaks in headings, list items, and blockquotes while keeping real breaks', () => {
    const root = document.createElement('div')
    root.innerHTML = [
      '<p>前文</p>',
      '<h5><br></h5>',
      '<ul><li><br></li></ul>',
      '<blockquote><br></blockquote>',
      '<table><tbody><tr><td><p>第一行<br>第二行</p></td></tr></tbody></table>',
      '<p>后文</p>',
    ].join('')

    const model = createDriveEditorTextModel(root)

    expect(model.text).toBe('前文第一行\n第二行后文')
  })

  it('leaves overlapping or context-tied repeated quotes unlocated instead of guessing by drifted offset', () => {
    expect(
      initialWorkingRanges(
        [commentThread({ exact: 'aa', cached: { start: 10, end: 12 } })],
        'aaa',
      ).get('thread-drift'),
    ).toBeNull()

    expect(
      initialWorkingRanges(
        [commentThread({
          exact: '字段名',
          prefix: '已被改写的旧前文',
          suffix: '展示规则',
          cached: { start: 0, end: 3 },
        })],
        '表一字段名展示规则中间内容表二字段名展示规则',
      ).get('thread-drift'),
    ).toBeNull()
  })

  it('ignores short single-char context probes and ambiguous modified brackets after drift', () => {
    expect(
      initialWorkingRanges(
        [commentThread({
          exact: '原文已经被改写',
          prefix: '：',
          suffix: '。',
          cached: { start: 3, end: 10 },
          quoteStatus: 'modified',
        })],
        '无关：完全不相关的另一段文字。结尾',
      ).get('thread-drift'),
    ).toBeNull()

    expect(
      initialWorkingRanges(
        [commentThread({
          exact: '目标原文内容',
          prefix: '固定前置上下文甲',
          suffix: '重复后置',
          cached: { start: 0, end: 6 },
          quoteStatus: 'modified',
        })],
        '前言固定前置上下文甲第一段重复后置第二段重复后置结束',
      ).get('thread-drift'),
    ).toBeNull()
  })

  it('does not relocate an orphaned thread', () => {
    const ranges = initialWorkingRanges(
      [commentThread({ exact: '目标', cached: { start: 0, end: 2 }, anchorStatus: 'orphaned' })],
      '前言目标后续',
    )

    expect(ranges.get('thread-drift')).toBeNull()
  })

  it('keeps an aligned modified thread and refuses to mis-highlight unrelated text after offset drift', () => {
    const aligned = '每张卡片代表一个栋在筛选时间范围内的各批次剖检记录汇总。卡片结构：字段名'
    const start = Array.from('每张卡片代表一个栋').length
    const end = start + Array.from('在筛选时间范围内的各批次剖检记录汇总。').length
    const modifiedThread = commentThread({
      exact: '在筛选时间范围内的剖检记录汇总。',
      prefix: '每张卡片代表一个栋',
      suffix: '卡片结构：字段名',
      cached: { start, end },
      quoteStatus: 'modified',
    })

    expect(initialWorkingRanges([modifiedThread], aligned).get('thread-drift')).toEqual({ start, end })

    const driftedWithoutBracket = '无关前文无关段落甲无关段落乙无关段落丙无关段落丁无关段落戊无关段落己'
    const driftedRanges = initialWorkingRanges(
      [commentThread({
        exact: '在筛选时间范围内的剖检记录汇总。',
        prefix: '每张卡片代表一个栋',
        suffix: '卡片结构：字段名',
        cached: { start: 4, end: 23 },
        quoteStatus: 'modified',
      })],
      driftedWithoutBracket,
    )
    expect(driftedRanges.get('thread-drift')).toBeNull()

    const driftedWithUniqueBracket = `新增前言${aligned}`
    const recovered = initialWorkingRanges(
      [commentThread({
        exact: '在筛选时间范围内的剖检记录汇总。',
        prefix: '每张卡片代表一个栋',
        suffix: '卡片结构：字段名',
        cached: { start: 0, end: 19 },
        quoteStatus: 'modified',
      })],
      driftedWithUniqueBracket,
    ).get('thread-drift')
    expect(recovered).toEqual({ start: start + 4, end: end + 4 })
  })

  it('marks inline line breaks as measurable and reads CodeMirror cmTile docs when no Lexical map is supplied', () => {
    const root = document.createElement('div')
    root.innerHTML = '<p>第一行<br>第二行</p><div class="cm-content"><div class="cm-line">visible-only</div></div><p>尾部</p>'
    const cmContent = root.querySelector<HTMLElement>('.cm-content') as HTMLElement & {
      cmTile?: { view: { state: { doc: { toString(): string } } } }
    }
    cmContent.cmTile = {
      view: { state: { doc: { toString: () => 'line-1\nline-2\nline-3' } } },
    }

    const model = createDriveEditorTextModel(root)
    expect(model.text).toBe('第一行\n第二行line-1\nline-2\nline-3尾部')
    const brSegment = model.segments.find((segment) => segment.start === 3 && segment.end === 4)
    expect(brSegment?.node).toBeNull()
    expect(brSegment?.unmeasurable).toBe(false)
    expect(brSegment?.domBoundary).toBeDefined()
    const codeSegment = model.segments.find((segment) => segment.start === 7)
    expect(codeSegment?.unmeasurable).toBe(true)
  })

  it('normalizes empty image title attributes when matching duplicate-src images by unique alt', () => {
    const root = document.createElement('div')
    root.innerHTML = [
      '<img src="/files/asset_dup" alt="" title="">',
      '<img src="/files/asset_dup" alt="" title="">',
      '<img src="/files/asset_dup" alt="独立原始图片说明" title="">',
    ].join('')

    const projection: DriveMarkdownProjectionDto = {
      parserVersion: 'test',
      blocks: [],
      segments: [],
      images: [
        {
          imageId: 'img-empty-1',
          segmentId: 'seg-1',
          blockId: 'blk-1',
          documentIndex: 0,
          sourceStart: 0,
          sourceEnd: 50,
          renderedStart: 0,
          renderedEnd: 0,
          source: '/files/asset_dup',
          resourceKey: 'file:asset_dup',
          alt: '',
          title: null,
        },
        {
          imageId: 'img-empty-2',
          segmentId: 'seg-2',
          blockId: 'blk-2',
          documentIndex: 1,
          sourceStart: 60,
          sourceEnd: 110,
          renderedStart: 10,
          renderedEnd: 10,
          source: '/files/asset_dup',
          resourceKey: 'file:asset_dup',
          alt: '',
          title: null,
        },
        {
          imageId: 'img-unique-alt',
          segmentId: 'seg-3',
          blockId: 'blk-3',
          documentIndex: 2,
          sourceStart: 120,
          sourceEnd: 180,
          renderedStart: 20,
          renderedEnd: 28,
          source: '/files/asset_dup',
          resourceKey: 'file:asset_dup',
          alt: '独立原始图片说明',
          title: null,
        },
      ],
    }

    const uniqueAltThread = imageCommentThread({
      id: 'thread-img-alt',
      imageId: 'img-unique-alt',
      resourceKey: 'file:asset_dup',
      sourceStart: 120,
      sourceEnd: 180,
      alt: '独立原始图片说明',
    })
    const duplicateEmptyAltThread = imageCommentThread({
      id: 'thread-img-dup',
      imageId: 'img-empty-1',
      resourceKey: 'file:asset_dup',
      sourceStart: 0,
      sourceEnd: 50,
      alt: '',
    })

    const matched = findDriveEditorCommentImage(root, uniqueAltThread, projection, new Map())
    expect(matched?.getAttribute('alt')).toBe('独立原始图片说明')
    expect(findDriveEditorCommentImage(root, duplicateEmptyAltThread, projection, new Map())).toBeNull()
  })

  it('triggers geometry update on capture-phase scroll inside contentRoot and ignores ProseMirror-separator images', async () => {
    const frames = new Map<number, FrameRequestCallback>()
    let nextFrameId = 1
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = nextFrameId++
      frames.set(id, callback)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))

    const observedElements: Element[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(target: Element) {
          observedElements.push(target)
        }
        unobserve() {}
        disconnect() {}
      },
    )

    let tableScrollLeft = 0
    const originalGetClientRectsDescriptor = Object.getOwnPropertyDescriptor(
      Range.prototype,
      'getClientRects',
    )
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () =>
        [
          {
            x: 120 - tableScrollLeft,
            y: 80,
            top: 80,
            left: 120 - tableScrollLeft,
            width: 40,
            height: 18,
            right: 160 - tableScrollLeft,
            bottom: 98,
            toJSON: () => ({}),
          },
        ] as unknown as DOMRectList,
    })

    try {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.hasAttribute('data-test-scroll') || this.hasAttribute('data-test-host')) {
          return {
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            width: 600,
            height: 400,
            right: 600,
            bottom: 400,
            toJSON: () => ({}),
          }
        }
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          width: 0,
          height: 0,
          right: 0,
          bottom: 0,
          toJSON: () => ({}),
        }
      })

      const thread = commentThread({ exact: '单元格', cached: { start: 0, end: 3 } })

      function TableScrollHarness() {
        const scrollRef = useRef<HTMLDivElement | null>(null)
        const contentHostRef = useRef<HTMLDivElement | null>(null)
        const { geometry } = useDriveEditorCommentGeometry({
          enabled: true,
          layoutKey: 'wide:open',
          resetKey: 'table-scroll',
          threads: [thread],
          projection: null,
          imagePreviewUrls: new Map(),
          scrollRef,
          contentHostRef,
          contentRootSelector: '.drive-tiptap-content',
        })
        return createElement(
          'div',
          { ref: scrollRef, 'data-test-scroll': 'true' },
          createElement(
            'div',
            { ref: contentHostRef, 'data-test-host': 'true' },
            createElement(
              'div',
              { className: 'drive-tiptap-content' },
              createElement(
                'div',
                { className: 'tableWrapper', 'data-test-table-wrapper': 'true' },
                createElement('p', null, '单元格'),
              ),
              createElement('img', { className: 'ProseMirror-separator', alt: '' }),
              createElement('img', { src: '/real.png', alt: 'real' }),
            ),
          ),
          createElement('output', {
            'data-test-rects': JSON.stringify(geometry.overlayRects),
          }),
        )
      }

      hookHost = document.createElement('div')
      document.body.append(hookHost)
      hookRoot = createRoot(hookHost)

      act(() => {
        hookRoot?.render(createElement(TableScrollHarness))
      })
      while (frames.size > 0) {
        const pending = [...frames]
        frames.clear()
        await act(async () => {
          pending.forEach(([, callback]) => callback(0))
        })
      }

      expect(observedElements.some((el) => el.classList.contains('ProseMirror-separator'))).toBe(false)
      expect(observedElements.some((el) => el.getAttribute('src') === '/real.png')).toBe(true)

      const initialRects = JSON.parse(
        hookHost.querySelector('output')?.getAttribute('data-test-rects') ?? '[]',
      ) as readonly { readonly left: number }[]
      expect(initialRects[0]?.left).toBe(120)

      tableScrollLeft = 45
      const tableWrapper = hookHost.querySelector<HTMLElement>('[data-test-table-wrapper="true"]')!
      act(() => {
        tableWrapper.dispatchEvent(new Event('scroll', { bubbles: false }))
      })
      while (frames.size > 0) {
        const pending = [...frames]
        frames.clear()
        await act(async () => {
          pending.forEach(([, callback]) => callback(0))
        })
      }

      const scrolledRects = JSON.parse(
        hookHost.querySelector('output')?.getAttribute('data-test-rects') ?? '[]',
      ) as readonly { readonly left: number }[]
      expect(scrolledRects[0]?.left).toBe(75)
    } finally {
      if (originalGetClientRectsDescriptor) {
        Object.defineProperty(Range.prototype, 'getClientRects', originalGetClientRectsDescriptor)
      } else {
        Reflect.deleteProperty(Range.prototype, 'getClientRects')
      }
    }
  })

  it('scans only the custom contentRootSelector without depending on .drive-mdxeditor-content', async () => {
    const frames = new Map<number, FrameRequestCallback>()
    let nextFrameId = 1
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = nextFrameId++
      frames.set(id, callback)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    const measuredContainers: Array<Element | null> = []
    const originalGetClientRectsDescriptor = Object.getOwnPropertyDescriptor(
      Range.prototype,
      'getClientRects',
    )
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: function (this: Range) {
        const container = this.startContainer instanceof Element
          ? this.startContainer
          : this.startContainer.parentElement
        measuredContainers.push(container?.closest('[data-test-container]') ?? null)
        return [{
          x: 20,
          y: 140,
          top: 140,
          left: 20,
          width: 48,
          height: 18,
          right: 68,
          bottom: 158,
          toJSON: () => ({}),
        }] as unknown as DOMRectList
      },
    })
    try {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-test-scroll')) {
        return {
          x: 0, y: 10, top: 10, left: 0, width: 600, height: 400, right: 600, bottom: 410, toJSON: () => ({}),
        }
      }
      if (this.hasAttribute('data-test-host')) {
        return {
          x: 0, y: 10, top: 10, left: 0, width: 600, height: 300, right: 600, bottom: 310, toJSON: () => ({}),
        }
      }
      return {
        x: 0, y: 0, top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0, toJSON: () => ({}),
      }
    })

    const thread = commentThread({ exact: '目标', cached: { start: 2, end: 4 } })

    function CustomRootHarness({ includeDecoy }: { readonly includeDecoy: boolean }) {
      const scrollRef = useRef<HTMLDivElement | null>(null)
      const contentHostRef = useRef<HTMLDivElement | null>(null)
      const { geometry } = useDriveEditorCommentGeometry({
        enabled: true,
        layoutKey: 'wide:open',
        resetKey: includeDecoy ? 'with-decoy' : 'tiptap-only',
        threads: [thread],
        projection: null,
        imagePreviewUrls: new Map(),
        scrollRef,
        contentHostRef,
        contentRootSelector: '.drive-tiptap-content',
      })
      return createElement(
        'div',
        { ref: scrollRef, 'data-test-scroll': 'true' },
        createElement(
          'div',
          { ref: contentHostRef, 'data-test-host': 'true' },
          includeDecoy
            ? createElement(
              'div',
              { className: 'drive-mdxeditor-content', 'data-test-container': 'mdx' },
              createElement('p', null, '干扰目标'),
            )
            : null,
          createElement(
            'div',
            { className: 'drive-tiptap-content', 'data-test-container': 'tiptap' },
            createElement('p', null, '前缀目标'),
          ),
        ),
        createElement('output', {
          'data-test-anchors': JSON.stringify(geometry.anchorTopByThreadId),
        }),
      )
    }

    hookHost = document.createElement('div')
    document.body.append(hookHost)
    hookRoot = createRoot(hookHost)

    act(() => {
      hookRoot?.render(createElement(CustomRootHarness, { includeDecoy: false }))
    })
    while (frames.size > 0) {
      const pending = [...frames]
      frames.clear()
      await act(async () => {
        pending.forEach(([, callback]) => callback(0))
      })
    }

    const anchorsWithoutMdx = JSON.parse(
      hookHost.querySelector('output')?.getAttribute('data-test-anchors') ?? '{}',
    ) as Record<string, number | null>
    expect(anchorsWithoutMdx['thread-drift']).toBe(130)
    expect(measuredContainers.map((el) => el?.getAttribute('data-test-container'))).toEqual(['tiptap'])

    measuredContainers.length = 0
    act(() => {
      hookRoot?.render(createElement(CustomRootHarness, { includeDecoy: true }))
    })
    while (frames.size > 0) {
      const pending = [...frames]
      frames.clear()
      await act(async () => {
        pending.forEach(([, callback]) => callback(0))
      })
    }

    const anchorsWithDecoy = JSON.parse(
      hookHost.querySelector('output')?.getAttribute('data-test-anchors') ?? '{}',
    ) as Record<string, number | null>
    expect(anchorsWithDecoy['thread-drift']).toBe(130)
    expect(measuredContainers.map((el) => el?.getAttribute('data-test-container'))).toEqual(['tiptap'])
    } finally {
      if (originalGetClientRectsDescriptor) {
        Object.defineProperty(Range.prototype, 'getClientRects', originalGetClientRectsDescriptor)
      } else {
        Reflect.deleteProperty(Range.prototype, 'getClientRects')
      }
    }
  })
})

function imageCommentThread(input: {
  readonly id: string
  readonly imageId: string
  readonly resourceKey: string
  readonly sourceStart: number
  readonly sourceEnd: number
  readonly alt: string
}): DriveAnnotationThreadDto {
  return {
    id: input.id,
    itemId: 'file',
    baseVersionId: 'version-1',
    targetKind: 'image',
    target: {
      schemaVersion: 1,
      kind: 'image',
      surface: 'markdownRenderedImage',
      imageId: input.imageId,
      resourceKey: input.resourceKey,
      snapshot: { alt: input.alt, src: '/files/asset_dup', title: null },
      source: { startOffset: input.sourceStart, endOffset: input.sourceEnd },
    },
    anchorStatus: 'attached',
    anchor: {
      schemaVersion: 2,
      baseVersionId: 'version-1',
      selectors: {
        schemaVersion: 2,
        kind: 'image',
        identity: { imageId: input.imageId, resourceKey: input.resourceKey },
        position: { start: input.sourceStart, end: input.sourceEnd },
      },
      positionStatus: 'attached',
      quoteStatus: 'exact',
      resolvedSourceRange: { start: input.sourceStart, end: input.sourceEnd },
      resolvedRenderedRange: null,
      confidence: 1,
      lastResolvedVersionId: 'version-1',
    },
    author: { id: 'user-1', email: null, handle: 'author' },
    comments: [],
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    status: 'open',
    permissions: { canDelete: true, canChangeStatus: true },
  } as DriveAnnotationThreadDto
}

function commentThread(input: {
  readonly exact: string
  readonly prefix?: string
  readonly suffix?: string
  readonly cached: { readonly start: number; readonly end: number }
  readonly anchorStatus?: 'attached' | 'orphaned'
  readonly quoteStatus?: 'exact' | 'modified'
}): DriveAnnotationThreadDto {
  return {
    id: 'thread-drift',
    itemId: 'file',
    baseVersionId: 'version-1',
    targetKind: 'textRange',
    target: {
      schemaVersion: 1,
      kind: 'textRange',
      surface: 'markdownRenderedText',
      range: input.cached,
      quote: {
        exact: input.exact,
        prefix: input.prefix ?? '',
        suffix: input.suffix ?? '',
      },
    },
    anchorStatus: input.anchorStatus ?? 'attached',
    anchor: {
      schemaVersion: 2,
      baseVersionId: 'version-1',
      selectors: {
        schemaVersion: 2,
        kind: 'textRange',
        position: input.cached,
        quote: {
          exact: input.exact,
          prefix: input.prefix ?? '',
          suffix: input.suffix ?? '',
        },
      },
      positionStatus: 'attached',
      quoteStatus: input.quoteStatus ?? 'exact',
      resolvedSourceRange: input.cached,
      resolvedRenderedRange: input.cached,
      confidence: 1,
      lastResolvedVersionId: 'version-1',
    },
    author: { id: 'user-1', email: null, handle: 'author' },
    comments: [],
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    status: 'open',
    permissions: { canDelete: true, canChangeStatus: true },
  } as DriveAnnotationThreadDto
}
