import '../reader.css'
import '@/styles/globals.css'
import '@mdxeditor/editor/style.css'
import type { ComponentProps } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type {
  DriveAnnotationThreadDto,
  DriveBrowserEditDto,
  DriveBrowserItemDto,
  DriveBrowserPreviewDto,
  DriveBrowserSnapshotDto,
  DriveMarkdownProjectionDto,
} from '@synapse/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import { driveAnnotationApi, driveMessageApi } from '@/lib/api'
import { DriveRendererShell } from './drive-renderer-shell'
import { createMarkdownRenderedTextModel } from './markdown-rendered-text'
import { DriveMDXeditorRenderer } from './mdxeditor-renderer'
import { DriveTipTapRenderer } from './tiptap/tiptap-renderer'
import { DriveRendererToolbarProvider } from './drive-renderer-toolbar-context'
import { DriveMessagesSection } from '../drive-messages-section'

afterEach(() => {
  vi.restoreAllMocks()
})

const editorCases = [
  {
    name: 'MDXEditor',
    contentSelector: '.drive-mdxeditor-content',
    overlaySelector: '[data-drive-mdxeditor-comment-thread-id="thread-target"]',
    scrollSelector: '[data-drive-mdxeditor-scroll="true"]',
    render: (props: EditorProps) => <DriveMDXeditorRenderer {...props} />,
  },
  {
    name: 'TipTap',
    contentSelector: '.drive-tiptap-content',
    overlaySelector: '[data-drive-tiptap-comment-thread-id="thread-target"]',
    scrollSelector: '[data-drive-tiptap-scroll="true"]',
    render: (props: EditorProps) => <DriveTipTapRenderer {...props} />,
  },
] as const

describe.each(editorCases)(
  '$name comment geometry in Chromium',
  (editorCase) => {
    it('uses native Range geometry and scrolls a distant comment anchor into view', async () => {
      const fixture = commentDocument()
      vi.spyOn(driveAnnotationApi, 'listOwner').mockResolvedValue([
        commentThread(fixture.targetRange),
      ])
      const screen = await render(
        <div className='h-96 min-h-0 overflow-hidden'>
          <QueryClientProvider
            client={
              new QueryClient({
                defaultOptions: {
                  queries: { retry: false },
                  mutations: { retry: false },
                },
              })
            }
          >
            <DriveRendererToolbarProvider>
              {editorCase.render({
                current: current(),
                preview: preview(fixture.markdown),
                edit: editable(),
                editContext: editContext(),
                annotationContext: { context: 'owner', itemId: 'file' },
              })}
            </DriveRendererToolbarProvider>
          </QueryClientProvider>
        </div>
      )

      try {
        const content = await waitForElement(editorCase.contentSelector)
        const scroller = await waitForElement(editorCase.scrollSelector)
        const overlay = await waitForElement(editorCase.overlaySelector)
        const targetRange = rangeForText(content, 'Target')
        await expectElementAlignedToRange(overlay, targetRange)
        const initialTargetRect = firstVisibleRect(targetRange)
        const initialScrollerRect = scroller.getBoundingClientRect()

        expect(initialTargetRect.width).toBeGreaterThan(0)
        expect(initialTargetRect.height).toBeGreaterThan(0)
        expect(initialTargetRect.top).toBeGreaterThan(
          initialScrollerRect.bottom
        )

        const commentButton = await waitForElement(
          'button[aria-label="查看评论：Target"]'
        )
        await userEvent.click(commentButton)
        await expect.poll(() => scroller.scrollTop).toBeGreaterThan(0)
        await nextAnimationFrame()
        await expectElementAlignedToRange(overlay, targetRange)

        const scrolledTargetRect = firstVisibleRect(targetRange)
        const scrolledScrollerRect = scroller.getBoundingClientRect()
        expect(scrolledTargetRect.top).toBeGreaterThanOrEqual(
          scrolledScrollerRect.top
        )
        expect(scrolledTargetRect.bottom).toBeLessThanOrEqual(
          scrolledScrollerRect.bottom
        )
        expect(commentButton.getAttribute('aria-current')).toBe('true')
      } finally {
        await screen.unmount()
      }
    })

    it('keeps comments aligned after a tall CodeMirror code block, raw img tags, and an empty heading', async () => {
      const codeLines = Array.from(
        { length: 90 },
        (_, index) => `    N${index + 1} --> N${index + 2}[Step ${index + 1}]`
      )
      const codeBody = ['graph TB', ...codeLines].join('\n')
      const svgImage = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" fill="gray"/></svg>')}`
      const markdown = [
        '# Overview',
        '',
        '```mermaid',
        codeBody,
        '```',
        '',
        `<img height="40" width="120" src="${svgImage}" />`,
        '',
        'Repeated entry paragraph one: Target duplicate phrase.',
        '',
        '#####',
        '',
        'Repeated entry paragraph two: Target duplicate phrase.',
      ].join('\n')

      // Canonical server rendered text (allowStandaloneRawImages=true, empty heading emits 0 chars).
      const canonicalPrefix = [
        'Overview',
        codeBody,
        'Repeated entry paragraph one: Target duplicate phrase.',
        'Repeated entry paragraph two: ',
      ].join('')
      const start = Array.from(canonicalPrefix).length
      const end = start + Array.from('Target duplicate phrase').length
      const duplicateThread: DriveAnnotationThreadDto = {
        ...commentThread({ start, end }),
        id: 'thread-target',
        target: {
          schemaVersion: 1,
          kind: 'textRange',
          surface: 'markdownRenderedText',
          range: { start, end },
          quote: {
            exact: 'Target duplicate phrase',
            prefix: 'stale prefix that no longer matches',
            suffix: 'stale suffix that no longer matches',
          },
        },
        anchor: {
          schemaVersion: 2,
          baseVersionId: 'version-1',
          selectors: {
            schemaVersion: 2,
            kind: 'textRange',
            position: { start, end },
            quote: {
              exact: 'Target duplicate phrase',
              prefix: 'stale prefix that no longer matches',
              suffix: 'stale suffix that no longer matches',
            },
            semantic: {
              blockId: 'target-block',
              start: 30,
              end: 53,
              headingPath: ['Overview'],
            },
          },
          positionStatus: 'attached',
          quoteStatus: 'exact',
          resolvedSourceRange: { start, end },
          resolvedRenderedRange: { start, end },
          confidence: 1,
          lastResolvedVersionId: 'version-1',
        },
      }
      vi.spyOn(driveAnnotationApi, 'listOwner').mockResolvedValue([
        duplicateThread,
      ])

      const screen = await render(
        <div className='h-96 min-h-0 overflow-hidden'>
          <QueryClientProvider
            client={
              new QueryClient({
                defaultOptions: {
                  queries: { retry: false },
                  mutations: { retry: false },
                },
              })
            }
          >
            <DriveRendererToolbarProvider>
              {editorCase.render({
                current: current(),
                preview: preview(markdown),
                edit: editable(),
                editContext: editContext(),
                annotationContext: { context: 'owner', itemId: 'file' },
              })}
            </DriveRendererToolbarProvider>
          </QueryClientProvider>
        </div>
      )

      try {
        const content = await waitForElement(editorCase.contentSelector)
        const scroller = await waitForElement(editorCase.scrollSelector)
        const overlay = await waitForElement(editorCase.overlaySelector)
        // Must locate the SECOND occurrence (exact 1:1 offset), NOT the first or unlocated.
        const secondOccurrenceRange = rangeForOccurrence(
          content,
          'Target duplicate phrase',
          1
        )
        await expectElementAlignedToRange(overlay, secondOccurrenceRange)

        const commentButton = await waitForElement(
          'button[aria-label="查看评论：Target duplicate phrase"]'
        )
        await userEvent.click(commentButton)
        await expect.poll(() => scroller.scrollTop).toBeGreaterThan(0)
        await nextAnimationFrame()
        await expectElementAlignedToRange(
          await waitForElement(editorCase.overlaySelector),
          secondOccurrenceRange
        )
      } finally {
        await screen.unmount()
      }
    })
  }
)

type EditorProps = {
  readonly current: DriveBrowserItemDto
  readonly preview: DriveBrowserPreviewDto
  readonly edit: DriveBrowserEditDto
  readonly editContext: NonNullable<
    ComponentProps<typeof DriveMDXeditorRenderer>['editContext']
  >
  readonly annotationContext: NonNullable<
    ComponentProps<typeof DriveMDXeditorRenderer>['annotationContext']
  >
}

function commentDocument(): {
  readonly markdown: string
  readonly targetRange: { readonly start: number; readonly end: number }
} {
  const blocks = [
    'Heading',
    ...Array.from(
      { length: 40 },
      (_, index) => `Filler paragraph ${index + 1}.`
    ),
    'Target anchor paragraph.',
  ]
  const markdown = [`# ${blocks[0]}`, ...blocks.slice(1)].join('\n\n')
  const start = Array.from(blocks.slice(0, -1).join('')).length
  return {
    markdown,
    targetRange: { start, end: start + Array.from('Target').length },
  }
}

function current(): DriveBrowserItemDto {
  return {
    id: 'file',
    name: 'notes.md',
    type: 'file',
    size: '1024',
    mimeType: 'text/markdown',
    updatedAt: '2026-09-08T00:00:00.000Z',
    previewKind: 'markdown',
    browserUrl: '/console/drive/items/file',
    downloadUrl: '/api/drive/items/file/content',
  }
}

function preview(text: string): DriveBrowserPreviewDto {
  return {
    kind: 'markdown',
    text,
    html: '<h1>Heading</h1>',
    outline: [],
    truncated: false,
    imageUrl: null,
    visitUrl: null,
    relativeImages: [],
  }
}

function editable(): DriveBrowserEditDto {
  return {
    canEdit: true,
    editorKind: 'text',
    currentVersionId: 'version-1',
    reason: null,
  }
}

function editContext(): NonNullable<
  ComponentProps<typeof DriveMDXeditorRenderer>['editContext']
> {
  return {
    reload: vi.fn(async () => ({}) as never),
    reloading: false,
    saveText: vi.fn(async () => ({}) as never),
    savingText: false,
  }
}

function commentThread(range: {
  readonly start: number
  readonly end: number
}): DriveAnnotationThreadDto {
  return {
    id: 'thread-target',
    itemId: 'file',
    baseVersionId: 'version-1',
    targetKind: 'textRange',
    target: {
      schemaVersion: 1,
      kind: 'textRange',
      surface: 'markdownRenderedText',
      range,
      quote: { exact: 'Target', prefix: '', suffix: '' },
    },
    anchorStatus: 'attached',
    anchor: {
      schemaVersion: 2,
      baseVersionId: 'version-1',
      selectors: {
        schemaVersion: 2,
        kind: 'textRange',
        position: range,
        quote: { exact: 'Target', prefix: '', suffix: '' },
        semantic: {
          blockId: 'target-block',
          start: 0,
          end: 6,
          headingPath: [],
        },
      },
      positionStatus: 'attached',
      quoteStatus: 'exact',
      resolvedSourceRange: range,
      resolvedRenderedRange: range,
      confidence: 1,
      lastResolvedVersionId: 'version-1',
    },
    author: { id: 'user-1', email: null, handle: 'author' },
    comments: [
      {
        id: 'comment-target',
        threadId: 'thread-target',
        parentCommentId: null,
        body: 'Target comment',
        author: { id: 'user-1', email: null, handle: 'author' },
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T00:00:00.000Z',
        editedAt: null,
        deletedAt: null,
        deleted: false,
        permissions: { canEdit: true, canDelete: true },
      },
    ],
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    status: 'open',
    permissions: { canDelete: true, canChangeStatus: true },
  }
}

async function waitForElement(selector: string): Promise<HTMLElement> {
  await expect
    .poll(() => document.querySelector<HTMLElement>(selector))
    .not.toBeNull()
  return document.querySelector<HTMLElement>(selector)!
}

function rangeForText(root: HTMLElement, value: string): Range {
  return rangeForOccurrence(root, value, 0)
}

function rangeForOccurrence(
  root: HTMLElement,
  value: string,
  occurrenceIndex: number
): Range {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let seen = 0
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    let searchFrom = 0
    while (searchFrom <= node.data.length) {
      const start = node.data.indexOf(value, searchFrom)
      if (start < 0) break
      if (seen === occurrenceIndex) {
        const range = document.createRange()
        range.setStart(node, start)
        range.setEnd(node, start + value.length)
        return range
      }
      seen += 1
      searchFrom = start + Math.max(1, value.length)
    }
  }
  throw new Error(`Missing text occurrence #${occurrenceIndex}: ${value}`)
}

function firstVisibleRect(range: Range): DOMRect {
  const rect = Array.from(range.getClientRects()).find(
    (candidate) => candidate.width > 0 && candidate.height > 0
  )
  if (!rect)
    throw new Error('The browser did not produce a visible Range rectangle')
  return rect
}

async function expectElementAlignedToRange(
  element: HTMLElement,
  range: Range
): Promise<void> {
  await expect
    .poll(() => {
      const actual = element.getBoundingClientRect()
      const expected = firstVisibleRect(range)
      return Math.max(
        Math.abs(actual.top - expected.top),
        Math.abs(actual.left - expected.left),
        Math.abs(actual.width - expected.width),
        Math.abs(actual.height - expected.height)
      )
    })
    .toBeLessThan(1.5)
}

async function nextAnimationFrame(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
}

describe('TipTap long-document comment geometry in Chromium', () => {
  it('aligns code block, generic prose, imageReference, and post-Mermaid annotations across Mermaid source/preview toggles', async () => {
    const tsCode = [
      'export function inspectOrder() {',
      '  const targetOrderToken = 42',
      '  return targetOrderToken',
      '}',
    ].join('\n')
    const mermaidCode = [
      'flowchart TB',
      '    A[请求进入] --> B[解析 AST]',
      '    B --> C[渲染图表]',
      '    C --> D[校准批注]',
      '    D --> E[完成展示]',
    ].join('\n')
    const fillerParagraphs = Array.from(
      { length: 16 },
      (_, index) => `长文档过渡段落 ${index + 1}，用于拉长阅读高度。`
    )
    const markdown = [
      '# TipTap 长文档批注回归',
      '',
      '```ts',
      tsCode,
      '```',
      '',
      '接口返回 List<OrderDTO> 分页结果；对照文本 List<OrderDTO> 结束。',
      '',
      '![图][pic]',
      '',
      '前置对照文本 PostMermaidAnchor。',
      '',
      ...fillerParagraphs.flatMap((paragraph) => [paragraph, '']),
      '```mermaid',
      mermaidCode,
      '```',
      '',
      'Mermaid 流程图之后的 PostMermaidAnchor 验证段落。',
      '',
      '[pic]: ./diagram.svg',
    ].join('\n')

    const diagramSvg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="140"><rect width="320" height="140" fill="#e2e8f0"/></svg>')}`
    const imageSourceStart = Array.from(
      markdown.slice(0, markdown.indexOf('![图][pic]'))
    ).length
    const imageSourceEnd = imageSourceStart + Array.from('![图][pic]').length

    const codePrefix =
      'TipTap 长文档批注回归' + 'export function inspectOrder() {\n  const '
    const codeThreadStart = Array.from(codePrefix).length
    const codeThreadEnd =
      codeThreadStart + Array.from('targetOrderToken').length

    const genericPrefix =
      'TipTap 长文档批注回归' + tsCode + '接口返回 List<OrderDTO> 分页结果；对照文本 '
    const genericThreadStart = Array.from(genericPrefix).length
    const genericThreadEnd =
      genericThreadStart + Array.from('List<OrderDTO>').length

    const postMermaidPrefix =
      'TipTap 长文档批注回归' +
      tsCode +
      '接口返回 List<OrderDTO> 分页结果；对照文本 List<OrderDTO> 结束。' +
      '图' +
      '前置对照文本 PostMermaidAnchor。' +
      fillerParagraphs.join('') +
      mermaidCode +
      'Mermaid 流程图之后的 '
    const postMermaidStart = Array.from(postMermaidPrefix).length
    const postMermaidEnd =
      postMermaidStart + Array.from('PostMermaidAnchor').length

    const threads: DriveAnnotationThreadDto[] = [
      textAnnotationThread({
        id: 'thread-code',
        start: codeThreadStart,
        end: codeThreadEnd,
        exact: 'targetOrderToken',
        commentBody: '代码块批注',
      }),
      textAnnotationThread({
        id: 'thread-generic',
        start: genericThreadStart,
        end: genericThreadEnd,
        exact: 'List<OrderDTO>',
        commentBody: '泛型正文批注',
      }),
      imageAnnotationThread({
        id: 'thread-image-ref',
        imageId: 'img-ref-1',
        resourceKey: 'relative:diagram.svg',
        sourceStart: imageSourceStart,
        sourceEnd: imageSourceEnd,
        alt: '图',
        commentBody: '引用图片批注',
      }),
      textAnnotationThread({
        id: 'thread-post-mermaid',
        start: postMermaidStart,
        end: postMermaidEnd,
        exact: 'PostMermaidAnchor',
        commentBody: 'Mermaid 后续批注',
      }),
    ]

    const projection: DriveMarkdownProjectionDto = {
      schemaVersion: 1,
      parserVersion: 'test',
      sourceSha256: 'hash',
      blocks: [],
      segments: [],
      imageAnchorsVersion: 1,
      images: [
        {
          imageId: 'img-ref-1',
          segmentId: 'seg-img-ref-1',
          blockId: 'block-img-ref-1',
          imageIndex: 0,
          documentIndex: 0,
          sourceStart: imageSourceStart,
          sourceEnd: imageSourceEnd,
          renderedStart: 0,
          renderedEnd: 1,
          source: './diagram.svg',
          resourceKey: 'relative:diagram.svg',
          alt: '图',
          title: null,
        },
      ],
    }

    vi.spyOn(driveAnnotationApi, 'listOwner').mockResolvedValue(threads)
    vi.spyOn(driveMessageApi, 'list').mockResolvedValue({
      itemId: 'file',
      canPost: false,
      messages: [],
    })

    const screen = await render(
      <div className='h-[560px] w-[1280px] min-h-0 overflow-hidden'>
        <QueryClientProvider
          client={
            new QueryClient({
              defaultOptions: {
                queries: { retry: false },
                mutations: { retry: false },
              },
            })
          }
        >
          <DriveRendererToolbarProvider>
            <DriveTipTapRenderer
              current={current()}
              preview={{
                ...preview(markdown),
                relativeImages: [
                  { src: './diagram.svg', resolvedUrl: diagramSvg },
                ],
                markdownProjection: projection,
              }}
              edit={editable()}
              editContext={editContext()}
              annotationContext={{ context: 'owner', itemId: 'file' }}
            />
          </DriveRendererToolbarProvider>
        </QueryClientProvider>
      </div>
    )

    try {
      const content = await waitForElement('.drive-tiptap-content')
      const scroller = await waitForElement('[data-drive-tiptap-scroll="true"]')

      const tsBlock = await waitForElement(
        '[data-drive-code-block="true"][data-language="ts"]'
      )
      const tsPre = tsBlock.querySelector('pre')!
      const tsCodeElement = tsPre.querySelector('code')!
      expect(tsBlock.querySelector('.cm-editor')).toBeNull()
      expect(tsPre.hidden).toBe(false)

      const mermaidBlock = await waitForElement(
        '[data-drive-code-block="true"][data-language="mermaid"]'
      )
      await waitForElement(
        '[data-drive-code-block="true"][data-language="mermaid"][data-mermaid-mode="preview"] [data-drive-mermaid-rendered="true"] svg'
      )

      const refImage = await waitForElement('.drive-tiptap-content img[alt="图"]') as HTMLImageElement
      await expect
        .poll(() => refImage.complete && refImage.naturalWidth > 0)
        .toBe(true)

      const codeOverlay = await waitForElement(
        '[data-drive-tiptap-comment-thread-id="thread-code"]'
      )
      expect(codeOverlay.getBoundingClientRect().width).toBeGreaterThan(0)
      expect(codeOverlay.getBoundingClientRect().height).toBeGreaterThan(0)
      await expectElementAlignedToRange(
        codeOverlay,
        rangeForOccurrence(tsCodeElement, 'targetOrderToken', 0)
      )

      const genericOverlay = await waitForElement(
        '[data-drive-tiptap-comment-thread-id="thread-generic"]'
      )
      await expectElementAlignedToRange(
        genericOverlay,
        rangeForOccurrence(content, 'List<OrderDTO>', 1)
      )

      const imageOverlay = await waitForElement(
        '[data-drive-tiptap-comment-thread-id="thread-image-ref"]'
      )
      await expectElementAlignedToRect(imageOverlay, () =>
        refImage.getBoundingClientRect()
      )

      const postMermaidOverlaySelector =
        '[data-drive-tiptap-comment-thread-id="thread-post-mermaid"]'
      const postMermaidOverlay = await waitForElement(
        postMermaidOverlaySelector
      )
      await expectElementAlignedToRange(
        postMermaidOverlay,
        rangeForOccurrence(content, 'PostMermaidAnchor', 1)
      )
      const previewOverlayTop = postMermaidOverlay.getBoundingClientRect().top

      // Review Focus #3: toggle Mermaid SVG preview -> 编辑源码 -> 预览
      const toSourceButton = Array.from(
        mermaidBlock.querySelectorAll('button')
      ).find((button) => button.textContent?.trim() === '编辑源码')!
      await userEvent.click(toSourceButton)

      await waitForElement(
        '[data-drive-code-block="true"][data-language="mermaid"][data-mermaid-mode="source"]'
      )
      expect(
        mermaidBlock.querySelector('[data-drive-mermaid-diagram="true"]')
      ).toBeNull()
      expect(mermaidBlock.querySelector('pre')!.hidden).toBe(false)

      await expect
        .poll(() => {
          const overlay = document.querySelector<HTMLElement>(
            postMermaidOverlaySelector
          )
          return overlay
            ? Math.abs(overlay.getBoundingClientRect().top - previewOverlayTop)
            : 0
        })
        .toBeGreaterThan(20)
      await expectElementAlignedToRange(
        await waitForElement(postMermaidOverlaySelector),
        rangeForOccurrence(content, 'PostMermaidAnchor', 1)
      )
      const sourceOverlayTop = (
        await waitForElement(postMermaidOverlaySelector)
      ).getBoundingClientRect().top

      await expectElementAlignedToRange(
        await waitForElement('[data-drive-tiptap-comment-thread-id="thread-code"]'),
        rangeForOccurrence(tsCodeElement, 'targetOrderToken', 0)
      )
      await expectElementAlignedToRange(
        await waitForElement(
          '[data-drive-tiptap-comment-thread-id="thread-generic"]'
        ),
        rangeForOccurrence(content, 'List<OrderDTO>', 1)
      )
      await expectElementAlignedToRect(
        await waitForElement(
          '[data-drive-tiptap-comment-thread-id="thread-image-ref"]'
        ),
        () => refImage.getBoundingClientRect()
      )

      const toPreviewButton = Array.from(
        mermaidBlock.querySelectorAll('button')
      ).find((button) => button.textContent?.trim() === '预览')!
      await userEvent.click(toPreviewButton)

      await waitForElement(
        '[data-drive-code-block="true"][data-language="mermaid"][data-mermaid-mode="preview"] [data-drive-mermaid-rendered="true"] svg'
      )
      await expect
        .poll(() => {
          const overlay = document.querySelector<HTMLElement>(
            postMermaidOverlaySelector
          )
          return overlay
            ? Math.abs(overlay.getBoundingClientRect().top - sourceOverlayTop)
            : 0
        })
        .toBeGreaterThan(20)
      await expectElementAlignedToRange(
        await waitForElement(postMermaidOverlaySelector),
        rangeForOccurrence(content, 'PostMermaidAnchor', 1)
      )

      const postMermaidButton = await waitForElement(
        'button[aria-label="查看评论：PostMermaidAnchor"]'
      )
      await userEvent.click(postMermaidButton)
      await expect.poll(() => scroller.scrollTop).toBeGreaterThan(0)
      await nextAnimationFrame()
      await expectElementAlignedToRange(
        await waitForElement(postMermaidOverlaySelector),
        rangeForOccurrence(content, 'PostMermaidAnchor', 1)
      )
    } finally {
      await screen.unmount()
    }
  })
})

function textAnnotationThread(input: {
  readonly id: string
  readonly start: number
  readonly end: number
  readonly exact: string
  readonly commentBody: string
}): DriveAnnotationThreadDto {
  const base = commentThread({ start: input.start, end: input.end })
  return {
    ...base,
    id: input.id,
    target: {
      schemaVersion: 1,
      kind: 'textRange',
      surface: 'markdownRenderedText',
      range: { start: input.start, end: input.end },
      quote: {
        exact: input.exact,
        prefix: 'stale prefix that no longer matches',
        suffix: 'stale suffix that no longer matches',
      },
    },
    anchor: {
      schemaVersion: 2,
      baseVersionId: 'version-1',
      selectors: {
        schemaVersion: 2,
        kind: 'textRange',
        position: { start: input.start, end: input.end },
        quote: {
          exact: input.exact,
          prefix: 'stale prefix that no longer matches',
          suffix: 'stale suffix that no longer matches',
        },
        semantic: {
          blockId: `${input.id}-block`,
          start: 0,
          end: Array.from(input.exact).length,
          headingPath: ['TipTap 长文档批注回归'],
        },
      },
      positionStatus: 'attached',
      quoteStatus: 'exact',
      resolvedSourceRange: { start: input.start, end: input.end },
      resolvedRenderedRange: { start: input.start, end: input.end },
      confidence: 1,
      lastResolvedVersionId: 'version-1',
    },
    comments: [
      {
        ...base.comments[0]!,
        id: `comment-${input.id}`,
        threadId: input.id,
        body: input.commentBody,
      },
    ],
  }
}

function imageAnnotationThread(input: {
  readonly id: string
  readonly imageId: string
  readonly resourceKey: string
  readonly sourceStart: number
  readonly sourceEnd: number
  readonly alt: string
  readonly commentBody: string
}): DriveAnnotationThreadDto {
  const base = commentThread({ start: 0, end: 1 })
  return {
    ...base,
    id: input.id,
    targetKind: 'image',
    target: {
      schemaVersion: 1,
      kind: 'image',
      surface: 'markdownRenderedImage',
      imageId: input.imageId,
      resourceKey: input.resourceKey,
      source: { startOffset: input.sourceStart, endOffset: input.sourceEnd },
      snapshot: { src: './diagram.svg', alt: input.alt, title: null },
      blockHint: {
        blockId: 'block-img-ref-1',
        blockIndex: 3,
        imageIndex: 0,
        headingPath: ['TipTap 长文档批注回归'],
      },
    },
    anchor: {
      schemaVersion: 2,
      baseVersionId: 'version-1',
      selectors: {
        schemaVersion: 2,
        kind: 'image',
        position: { start: input.sourceStart, end: input.sourceEnd },
        semantic: {
          blockId: 'block-img-ref-1',
          imageIndex: 0,
          headingPath: ['TipTap 长文档批注回归'],
        },
        identity: {
          imageId: input.imageId,
          resourceKey: input.resourceKey,
        },
      },
      positionStatus: 'attached',
      quoteStatus: 'exact',
      resolvedSourceRange: { start: input.sourceStart, end: input.sourceEnd },
      resolvedRenderedRange: null,
      confidence: 1,
      lastResolvedVersionId: 'version-1',
    },
    comments: [
      {
        ...base.comments[0]!,
        id: `comment-${input.id}`,
        threadId: input.id,
        body: input.commentBody,
      },
    ],
  }
}

async function expectElementAlignedToRect(
  element: HTMLElement,
  getExpectedRect: () => DOMRect
): Promise<void> {
  await expect
    .poll(() => {
      const actual = element.getBoundingClientRect()
      const expected = getExpectedRect()
      if (expected.width <= 0 || expected.height <= 0) return Infinity
      return Math.max(
        Math.abs(actual.top - expected.top),
        Math.abs(actual.left - expected.left),
        Math.abs(actual.width - expected.width),
        Math.abs(actual.height - expected.height)
      )
    })
    .toBeLessThan(1.5)
}

describe('rendered Markdown comment geometry in Chromium', () => {
  it('keeps the message composer full-width and enables publishing after rich-text input on a narrow surface', async () => {
    const create = vi.fn(async () => ({ id: 'new-message' }))
    const messages = {
      messages: [], canPost: true, loading: false, refreshing: false, error: null, create,
    }
    const screen = await render(
      <div className='w-96 bg-surface p-4'>
        <DriveMessagesSection messages={messages as never} fieldVariant='secondary' />
      </div>
    )
    try {
      const composer = await waitForElement('[data-drive-message-editor]')
      const input = composer.querySelector('textarea')!
      const publish = () => [...composer.querySelectorAll('button')].find((button) => button.textContent === '发布留言')!
      expect(publish().disabled).toBe(true)
      expect(Math.abs(input.getBoundingClientRect().width - composer.clientWidth)).toBeLessThan(2)
      await userEvent.click(input)
      const editor = await waitForElement('[data-drive-message-editor] [contenteditable="true"]')
      await userEvent.type(editor, 'Visual acceptance draft')
      await expect.poll(() => publish().disabled).toBe(false)
      await userEvent.click(publish())
      expect(create).toHaveBeenCalledExactlyOnceWith('Visual acceptance draft')
      await waitForElement('[data-drive-message-editor] textarea')
      expect(create.mock.calls).toHaveLength(1)
    } finally {
      await screen.unmount()
    }
  })

  it('keeps the native scroll node and anchor geometry across image loading, split resizing and menus', async () => {
    const imageSource = (height: number) =>
      `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="${height}"><rect width="640" height="${height}" fill="currentColor"/></svg>`)}`
    const html = `<h1 id="heading">Heading</h1><p>Before the image.</p><p><img src="${imageSource(1)}" alt="Delayed image"></p><p>Target anchor paragraph.</p>${Array.from({ length: 30 }, (_, index) => `<p>Filler paragraph ${index}.</p>`).join('')}`
    const fixture = document.createElement('div')
    fixture.innerHTML = html
    const start =
      createMarkdownRenderedTextModel(fixture).text.indexOf('Target')
    vi.spyOn(driveAnnotationApi, 'listOwner').mockResolvedValue([
      commentThread({ start, end: start + 6 }),
    ])
    vi.spyOn(driveMessageApi, 'list').mockResolvedValue({
      itemId: 'file',
      canPost: false,
      messages: [],
    })
    const snapshot: DriveBrowserSnapshotDto = {
      context: 'owner',
      surface: 'standalone',
      current: {
        ...current(),
        browserUrl: '/drive/items/file?surface=standalone',
      },
      breadcrumbs: [],
      children: [],
      canDownload: true,
      canZip: false,
      preview: {
        ...preview('Target anchor paragraph.'),
        html,
        outline: [{ id: 'heading', depth: 1, text: 'Heading', children: [] }],
      },
      edit: editable(),
      annotation: { canComment: true, reason: null },
    }
    const screen = await render(
      <div
        className='h-[600px] w-[1280px] min-h-0 overflow-hidden'
        data-reader-geometry-fixture
      >
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <DriveRendererShell
            snapshot={snapshot}
            annotationContext={{ context: 'owner', itemId: 'file' }}
          />
        </QueryClientProvider>
      </div>
    )
    try {
      const body = await waitForElement('[data-testid="markdown-body"]')
      const scroller = await waitForElement(
        '[data-testid="markdown-document-scroll"]'
      )
      const overlaySelector =
        '[data-drive-annotation-overlay-thread-id="thread-target"]'
      const overlay = await waitForElement(overlaySelector)
      await expectElementAlignedToRange(overlay, rangeForText(body, 'Target'))
      const outlinePanel = await waitForElement('[data-markdown-resizable-panel="outline"]')
      const commentsPanel = await waitForElement('[data-markdown-resizable-panel="comments"]')
      await expect.poll(() => Math.round(outlinePanel.getBoundingClientRect().width)).toBe(224)
      await expect.poll(() => Math.round(commentsPanel.getBoundingClientRect().width)).toBe(384)
      const colorPixel = (element: HTMLElement) => {
        const context = document.createElement('canvas').getContext('2d')!
        context.fillStyle = getComputedStyle(element).backgroundColor
        context.fillRect(0, 0, 1, 1)
        return [...context.getImageData(0, 0, 1, 1).data]
      }
      expect(colorPixel(scroller)).toEqual(colorPixel(body))
      const image = body.querySelector('img')!
      image.src = imageSource(180)
      await expect.poll(() => image.naturalHeight).toBe(180)
      await expectElementAlignedToRange(
        await waitForElement(overlaySelector),
        rangeForText(body, 'Target')
      )
      scroller.scrollTop = 80
      await expect.poll(() => scroller.scrollTop).toBe(80)
      await expectElementAlignedToRange(
        await waitForElement(overlaySelector),
        rangeForText(body, 'Target')
      )
      const separator = await waitForElement(
        '[data-markdown-resizable-divider]'
      )
      separator.focus()
      await userEvent.keyboard('{ArrowRight}')
      await expectElementAlignedToRange(
        await waitForElement(overlaySelector),
        rangeForText(body, 'Target')
      )
      await userEvent.click(
        await waitForElement('button[aria-label="查看评论：Target"]')
      )
      const replyComposer = await waitForElement('[data-markdown-comment-reply-composer]')
      const replyInput = replyComposer.querySelector('textarea')!
      expect(Math.abs(replyInput.getBoundingClientRect().width - replyComposer.clientWidth)).toBeLessThan(2)
      await expectElementAlignedToRange(
        await waitForElement(overlaySelector),
        rangeForText(body, 'Target')
      )
      await userEvent.click(
        await waitForElement('button[aria-label="更多操作"]')
      )
      await waitForElement('[role="menu"]')
      expect(scroller).toBe(
        document.querySelector('[data-testid="markdown-document-scroll"]')
      )
      expect(scroller.style.overflow).not.toBe('hidden')
      await expectElementAlignedToRange(
        await waitForElement(overlaySelector),
        rangeForText(body, 'Target')
      )
      await userEvent.keyboard('{Escape}')
      await userEvent.click(
        await waitForElement('[data-markdown-outline-id="heading"]')
      )
      await expect.poll(() => scroller.scrollTop).toBe(0)
      expect(
        document.querySelector('[data-testid="markdown-document-scroll"]')
      ).toBe(scroller)
    } finally {
      await screen.unmount()
    }
  })
})
