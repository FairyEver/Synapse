// @vitest-environment jsdom

import { act, type ComponentProps, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  DriveAnnotationThreadDto,
  DriveMarkdownOutlineItemDto,
  DriveMarkdownProjectionDto,
} from '@synapse/shared'
import { DriveMarkdownRenderer } from './markdown-renderer'
import { useAuthStore } from '@/stores/auth-store'
import { FilePreviewLayout } from '@/features/file-browser/preview/file-preview-layout'
import { DrivePreviewToolbarItemView } from './drive-preview-header'
import {
  DriveRendererToolbarProvider,
  useDriveRendererToolbar,
} from './drive-renderer-toolbar-context'
import type { DriveRendererEditContext } from './drive-renderer-shell'
import {
  DriveDiscussionLocationContext,
  useDriveDiscussionLocation,
} from '../use-drive-discussion-location'

const mermaidRendererMock = vi.hoisted(() => ({
  render: vi.fn(async () => undefined),
  restore: vi.fn(),
}))

vi.mock('./markdown-mermaid-renderer', () => ({
  renderDriveMermaidDiagrams: mermaidRendererMock.render,
  restoreDriveMermaidDiagrams: mermaidRendererMock.restore,
}))

vi.mock('../use-drive-annotations', () => ({
  useDriveAnnotations: () => annotationsMock,
}))

vi.mock('../use-drive-messages', () => ({
  useDriveMessages: () => ({
    messages: [],
    canPost: false,
    refresh: vi.fn(async () => undefined),
  }),
}))

vi.mock('../drive-messages-section', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  return {
    DriveMessagesSection: ({
      sectionRef,
    }: {
      sectionRef: React.Ref<HTMLElement>
    }) =>
      React.createElement('section', {
        ref: sectionRef,
        'data-drive-messages-section': 'true',
      }),
  }
})

let collaborationPreviewHtml: string | null = null

vi.mock('../collaboration/use-drive-collaboration', () => ({
  useDriveCollaboration: () =>
    collaborationPreviewHtml
      ? {
          session: null,
          state: {
            epoch: 'epoch-1',
            checkpointVersionId: 'version-1',
            annotationRevision: 0,
            preview: {
              epoch: 'epoch-1',
              stateVector: 'state-1',
              html: collaborationPreviewHtml,
              outline: [],
              projection: null,
            },
          },
        }
      : { session: null, state: null },
}))

vi.mock('@monaco-editor/react', async () => {
  const React = await vi.importActual<typeof import('react')>('react')

  return {
    default: ({
      value,
      onChange,
      options,
    }: {
      readonly value?: string
      readonly onChange?: (value?: string) => void
      readonly options?: { readonly readOnly?: boolean }
    }) =>
      React.createElement('textarea', {
        'data-monaco-editor': 'true',
        readOnly: options?.readOnly,
        value: value ?? '',
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
          onChange?.(event.currentTarget.value)
        },
      }),
  }
})

vi.mock('y-monaco', () => ({
  MonacoBinding: class {
    destroy(): void {}
  },
}))
;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
;(
  globalThis as typeof globalThis & {
    ResizeObserver: typeof ResizeObserver
  }
).ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let root: Root | null = null
let host: HTMLDivElement | null = null
let annotationsMock: ReturnType<typeof createAnnotationsMock>
let scrollIntoViewMock: ReturnType<typeof vi.fn>
let scrollContainerScrollToMock: ReturnType<typeof vi.fn>
let rangeRects: DOMRect[]
let resizeObservers: TestResizeObserver[]
let animationFrameCallbacks: Array<{
  readonly id: number
  readonly callback: FrameRequestCallback
}>
let nextAnimationFrameId: number

beforeEach(() => {
  mermaidRendererMock.render.mockClear()
  mermaidRendererMock.restore.mockClear()
  annotationsMock = createAnnotationsMock()
  scrollIntoViewMock = vi.fn()
  scrollContainerScrollToMock = vi.fn()
  rangeRects = [domRect({ left: 80, top: 120, width: 48, height: 20 })]
  resizeObservers = []
  animationFrameCallbacks = []
  nextAnimationFrameId = 1
  collaborationPreviewHtml = null
  Element.prototype.scrollIntoView = scrollIntoViewMock
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(
    function () {
      return this.hasAttribute('data-markdown-comments-header') ? 40 : 0
    }
  )
  Range.prototype.getBoundingClientRect = vi.fn(
    () => rangeRects[0] ?? domRect()
  )
  Range.prototype.getClientRects = vi.fn(
    () => rangeRects as unknown as DOMRectList
  )
  vi.stubGlobal(
    'ResizeObserver',
    class ResizeObserverMock {
      readonly callback: ResizeObserverCallback
      readonly observe = vi.fn((target: Element) => {
        this.observedElements.push(target)
      })
      readonly unobserve = vi.fn()
      readonly disconnect = vi.fn()
      readonly observedElements: Element[] = []

      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
        resizeObservers.push(this)
      }
    }
  )
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = nextAnimationFrameId
    nextAnimationFrameId += 1
    animationFrameCallbacks.push({ id, callback })
    return id
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    animationFrameCallbacks = animationFrameCallbacks.filter(
      (item) => item.id !== id
    )
  })
  useAuthStore.getState().auth.reset()
})

afterEach(() => {
  if (root) act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('DriveMarkdownRenderer', () => {
  it('keeps messages after the rendered article and jumps there instantly from the toolbar', () => {
    renderMarkdown({ previewData: preview({ html: '<p>Article end</p>' }) })
    const section = document.querySelector('[data-drive-messages-section]')
    const article = document.querySelector('[data-testid="markdown-body"]')
    expect(
      article?.compareDocumentPosition(section as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    act(() => buttonWithText('留言 0').click())
    expect(scrollIntoViewMock).toHaveBeenCalledWith({
      block: 'start',
      behavior: 'instant',
    })
  })

  it('does not parse plain markdown html through the relative image rewriter', () => {
    const createElement = vi.spyOn(document, 'createElement')

    renderMarkdown({ previewData: preview({ html: '<p>Plain text</p>' }) })

    expect(
      createElement.mock.calls.some(([tagName]) => tagName === 'template')
    ).toBe(false)
  })

  it('restores mapped relative image sources after collaboration replaces the preview html', () => {
    collaborationPreviewHtml =
      '<p><img data-drive-markdown-relative-src="./images/team%20photo.png" alt="diagram"></p>'
    renderMarkdown({
      previewData: preview({
        html: '<p><img src="/drive/items/image-1/download" alt="diagram"></p>',
        relativeImages: [
          {
            src: './images/team photo.png',
            resolvedUrl: '/drive/items/image-1/download',
          },
        ],
      }),
    })

    expect(document.querySelector('img')?.getAttribute('src')).toBe(
      '/drive/items/image-1/download'
    )
  })

  it('keeps markdown images within a centered square capped at the reading width', () => {
    renderMarkdown({
      previewData: preview({
        html: '<p><img src="/phone.png" alt="手机截图"></p>',
      }),
    })

    const body = markdownBody()
    expect(body.className).toContain('@container')
    expect(body.className).toContain('[&_img]:mx-auto')
    expect(body.className).toContain('[&_img]:block')
    expect(body.className).toContain('[&_img]:h-auto')
    expect(body.className).toContain(
      '[&_img]:max-h-[min(100cqi,var(--container-3xl))]'
    )
    expect(body.className).toContain('[&_img]:max-w-full')
    expect(body.className).toContain('[&_img]:object-contain')
  })

  it('does not restore collaboration image sources without a server mapping', () => {
    collaborationPreviewHtml =
      '<p><img data-drive-markdown-relative-src="./images/private.png" src="/drive/items/private/download" alt="private"></p>'
    renderMarkdown({ previewData: preview() })

    expect(document.querySelector('img')?.hasAttribute('src')).toBe(false)
    expect(
      document.querySelector('[data-drive-markdown-image-fallback="true"]')
        ?.textContent
    ).toContain('private')
    expect(
      document.querySelector('[data-drive-markdown-image-fallback="true"]')
        ?.textContent
    ).toContain('图片无法显示')
  })

  it('replaces a failed markdown image with the shared fallback component', async () => {
    renderMarkdown({
      previewData: preview({
        html: '<p><img data-drive-markdown-image-id="mdimg_1" src="/missing.png" alt="客户管理"></p>',
        markdownProjection: imageProjection(),
      }),
    })

    const image = document.querySelector<HTMLImageElement>(
      '[data-testid="markdown-body"] img'
    )
    if (!image) throw new Error('Missing markdown image')

    await act(async () => {
      image.dispatchEvent(new Event('error'))
    })

    const fallback = document.querySelector<HTMLElement>(
      '[data-drive-markdown-image-fallback="true"]'
    )
    const fallbackHost = document.querySelector<HTMLElement>(
      '[data-drive-markdown-image-fallback-host="true"]'
    )
    expect(image.hidden).toBe(true)
    expect(image.hasAttribute('role')).toBe(false)
    expect(fallback?.getAttribute('role')).toBe('img')
    expect(fallback?.getAttribute('aria-label')).toBe('客户管理，图片无法显示')
    expect(fallback?.textContent).toContain('客户管理')
    expect(fallback?.textContent).toContain('图片无法显示')
    expect(fallback?.className).toContain('bg-surface-secondary/40')
    expect(fallbackHost?.dataset.driveMarkdownImageId).toBe('mdimg_1')
    expect(fallbackHost?.tabIndex).toBe(0)
  })

  it('restores the share-scoped image url without converting it to an owner url', () => {
    collaborationPreviewHtml =
      '<p><img data-drive-markdown-relative-src="../assets/diagram.png" alt="diagram"></p>'
    renderMarkdown({
      previewData: preview({
        relativeImages: [
          {
            src: '../assets/diagram.png',
            resolvedUrl: '/share/share-1/items/image-1/download',
          },
        ],
      }),
    })

    expect(document.querySelector('img')?.getAttribute('src')).toBe(
      '/share/share-1/items/image-1/download'
    )
  })

  it('restores an encoded Windows collaboration image only from the server mapping', () => {
    collaborationPreviewHtml =
      '<p><img data-drive-markdown-relative-src="..%5Cassets%5C%E5%9B%BE%E7%89%87.webp?version=1#preview" alt="Windows"></p>'
    renderMarkdown({
      previewData: preview({
        relativeImages: [
          {
            src: String.raw`..\assets\图片.webp?version=1#preview`,
            resolvedUrl:
              '/share/share-1/items/image-1/download?version=1#preview',
          },
        ],
      }),
    })

    expect(document.querySelector('img')?.getAttribute('src')).toBe(
      '/share/share-1/items/image-1/download?version=1#preview'
    )
  })

  it('opens rendered markdown images in an accessible in-page preview', async () => {
    renderMarkdown({
      previewData: preview({
        html: '<p><img src="/share/share-1/items/image-1/download" alt="税费支出申请单"></p>',
      }),
    })

    const image = document.querySelector('[data-testid="markdown-body"] img')
    if (!(image instanceof HTMLImageElement))
      throw new Error('Missing markdown image')

    expect(image.getAttribute('role')).toBe('button')
    expect(image.tabIndex).toBe(0)
    expect(image.getAttribute('aria-label')).toBe('预览图片：税费支出申请单')

    await click(image)

    const previewImage = document.querySelector('[data-image-lightbox] img')
    expect(previewImage?.getAttribute('src')).toBe(
      '/share/share-1/items/image-1/download'
    )
    expect(previewImage?.getAttribute('alt')).toBe('税费支出申请单')

    await click(dialogCloseButton())
    await flushAnimationFrames()
    expect(document.querySelector('[data-image-lightbox]')).toBeNull()
    expect(document.activeElement).toBe(image)
  })

  it('opens a focused markdown image with the keyboard', async () => {
    renderMarkdown({
      previewData: preview({
        html: '<p><img src="/image.png" alt="示意图"></p>',
      }),
    })
    const image = document.querySelector('[data-testid="markdown-body"] img')
    if (!(image instanceof HTMLImageElement))
      throw new Error('Missing markdown image')

    await act(async () => {
      image.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })
      )
    })

    expect(
      document.querySelector('[data-image-lightbox] img')?.getAttribute('src')
    ).toBe('/image.png')
  })

  it('closes the image hover action after leaving even if the preview refreshes', async () => {
    mockImageCommentRects()
    const html =
      '<p><img data-drive-markdown-image-id="mdimg_1" src="/files/asset_1" alt="示意图"></p>'
    const { rerender } = renderMarkdown({
      previewData: preview({ html, markdownProjection: imageProjection() }),
    })
    await setPreviewWidth(1200)
    triggerAllResizeObservers()
    await flushAnimationFrames()
    const image = document.querySelector('[data-drive-markdown-image-id="mdimg_1"]')!
    const toolbar = () => document.querySelector('[data-drive-markdown-image-comment-action="true"]')
    await act(async () => image.dispatchEvent(new Event('pointerover', { bubbles: true })))
    expect(toolbar()).not.toBeNull()
    await act(async () => image.dispatchEvent(new Event('pointerout', { bubbles: true })))
    rerender({ previewData: preview({ html, markdownProjection: imageProjection() }) })
    await act(async () => new Promise(resolve => setTimeout(resolve, 160)))
    expect(toolbar()).toBeNull()
  })

  it('opens an image comment draft from the hover action without opening the lightbox', async () => {
    mockImageCommentRects()
    renderMarkdown({
      previewData: preview({
        html: '<p><img data-drive-markdown-image-id="mdimg_1" src="/files/asset_1" alt="示意图"></p>',
        markdownProjection: imageProjection(),
      }),
      edit: editable(),
      annotationContext: { context: 'owner', itemId: 'item-1' },
    })
    await setPreviewWidth(1200)
    triggerAllResizeObservers()
    await flushAnimationFrames()
    const image = document.querySelector<HTMLImageElement>(
      '[data-drive-markdown-image-id="mdimg_1"]'
    )
    if (!image) throw new Error('Missing projected image')

    await act(async () =>
      image.dispatchEvent(new Event('pointerover', { bubbles: true }))
    )
    const imageToolbar = document.querySelector(
      '[data-drive-markdown-image-comment-action="true"]'
    )
    const imageTarget = document.querySelector<HTMLElement>(
      '[data-drive-markdown-image-comment-target="true"]'
    )
    expect(imageToolbar?.getAttribute('data-inline-toolbar')).toBe('true')
    expect(buttonWithText('添加评论').querySelector('svg')).not.toBeNull()
    expect(imageTarget?.className).toContain('pointer-events-none')
    expect(imageTarget?.className).toContain('absolute')
    expect(imageTarget?.className).toContain('ring-inset')
    expect(imageTarget?.style.top).toBe('120px')
    expect(imageTarget?.style.left).toBe('100px')
    expect(imageTarget?.style.width).toBe('240px')
    expect(imageTarget?.style.height).toBe('180px')
    await click(buttonWithText('添加评论'))

    expect(document.querySelector('[data-image-lightbox]')).toBeNull()
    expect(
      document.querySelector(
        '[data-drive-markdown-image-comment-target="true"]'
      )
    ).not.toBeNull()
    expect(textarea()).toBeTruthy()
    const imageComposer = document.querySelector<HTMLElement>(
      '[data-markdown-comment-composer-popover="true"]'
    )
    expect(imageComposer?.style.left).toBe('348px')
    expect(imageComposer?.style.top).toBe('136px')
    expect(
      imageComposer?.querySelector(
        '[data-markdown-comment-composer-anchor="true"]'
      )?.textContent
    ).toContain('示意图')
    expect(
      document.querySelector('[data-markdown-comment-draft-card="true"]')
    ).toBeNull()

    await inputValue(textarea(), '检查这张图')
    await click(buttonWithText('评论'))
    expect(annotationsMock.createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        targetKind: 'image',
        target: expect.objectContaining({
          kind: 'image',
          imageId: 'mdimg_1',
          resourceKey: 'file:asset_1',
        }),
        body: '检查这张图',
      })
    )
  })

  it('remeasures image comment markers on width changes without a body resize', async () => {
    mockImageCommentRects()
    renderMarkdown({
      previewData: preview({
        html: '<p><img data-drive-markdown-image-id="mdimg_1" src="/files/asset_1" alt="示意图"></p>',
        markdownProjection: imageProjection(),
      }),
    })
    await setPreviewWidth(1200)
    triggerAllResizeObservers()
    await flushAnimationFrames()
    const image = document.querySelector<HTMLImageElement>(
      '[data-drive-markdown-image-id="mdimg_1"]'
    )
    if (!image) throw new Error('Missing projected image')
    Object.defineProperty(image, 'getBoundingClientRect', {
      configurable: true,
      value: () =>
        domRect({
          left:
            markdownBody().parentElement?.dataset.markdownWidthMode === 'wide'
              ? 280
              : 100,
          top: 120,
          width: 240,
          height: 180,
        }),
    })
    await act(async () =>
      image.dispatchEvent(new Event('pointerover', { bubbles: true }))
    )
    const target = () =>
      document.querySelector<HTMLElement>(
        '[data-drive-markdown-image-comment-target="true"]'
      )
    expect(target()?.style.left).toBe('100px')

    // Full-width body dimensions stay the same; switching the prose width alone moves the image.
    await openDropdown(buttonWithText('宽度'))
    await click(radioMenuItemWithText('宽屏'))
    expect(target()?.style.left).toBe('280px')

    await openDropdown(buttonWithText('宽度'))
    await click(radioMenuItemWithText('阅读'))
    expect(target()?.style.left).toBe('100px')
  })

  it('keeps the lower image comment action available while the pointer crosses an adjacent image', async () => {
    mockAdjacentImageCommentRects()
    renderMarkdown({
      previewData: preview({
        html: [
          '<p><img data-drive-markdown-image-id="mdimg_1" src="/files/asset_1" alt="上图"></p>',
          '<p><img data-drive-markdown-image-id="mdimg_2" src="/files/asset_2" alt="下图"></p>',
        ].join(''),
        markdownProjection: adjacentImageProjection(),
      }),
      edit: editable(),
      annotationContext: { context: 'owner', itemId: 'item-1' },
    })
    await setPreviewWidth(1200)
    triggerAllResizeObservers()
    await flushAnimationFrames()
    const upperImage = document.querySelector<HTMLElement>(
      '[data-drive-markdown-image-id="mdimg_1"]'
    )
    const lowerImage = document.querySelector<HTMLElement>(
      '[data-drive-markdown-image-id="mdimg_2"]'
    )
    if (!upperImage || !lowerImage)
      throw new Error('Missing adjacent projected images')

    await act(async () =>
      lowerImage.dispatchEvent(new Event('pointerover', { bubbles: true }))
    )
    expect(
      document.querySelector<HTMLElement>(
        '[data-drive-markdown-image-comment-target="true"]'
      )?.style.top
    ).toBe('300px')

    await act(async () => {
      lowerImage.dispatchEvent(
        new MouseEvent('pointerout', {
          bubbles: true,
          relatedTarget: upperImage,
        })
      )
      upperImage.dispatchEvent(new Event('pointerover', { bubbles: true }))
    })
    const imageToolbar = document.querySelector<HTMLElement>(
      '[data-drive-markdown-image-comment-action="true"]'
    )
    if (!imageToolbar) throw new Error('Missing image comment action')
    await act(async () =>
      imageToolbar.dispatchEvent(new Event('pointerover', { bubbles: true }))
    )

    expect(
      document.querySelector<HTMLElement>(
        '[data-drive-markdown-image-comment-target="true"]'
      )?.style.top
    ).toBe('300px')
    await click(buttonWithText('添加评论'))
    expect(
      document.querySelector('[data-markdown-comment-composer-popover="true"]')
    ).not.toBeNull()
    expect(
      document.querySelector('[data-markdown-comment-draft-card="true"]')
    ).toBeNull()
  })

  it('shows the image comment action when a projected image receives keyboard focus', async () => {
    mockImageCommentRects()
    renderMarkdown({
      previewData: preview({
        html: '<p><img data-drive-markdown-image-id="mdimg_1" src="/files/asset_1" alt="示意图"></p>',
        markdownProjection: imageProjection(),
      }),
      edit: editable(),
      annotationContext: { context: 'owner', itemId: 'item-1' },
    })
    await setPreviewWidth(1200)
    triggerAllResizeObservers()
    await flushAnimationFrames()
    const image = document.querySelector<HTMLImageElement>(
      '[data-drive-markdown-image-id="mdimg_1"]'
    )
    if (!image) throw new Error('Missing projected image')

    await act(async () => image.focus())

    expect(buttonWithText('添加评论')).toBeTruthy()
  })

  it('shows one persistent image marker counting threads and keeps the current same-image thread', async () => {
    mockImageCommentRects()
    annotationsMock.threads = [
      imageThread('thread-image-1', '2026-06-21T00:00:00.000Z'),
      imageThread('thread-image-2', '2026-06-21T01:00:00.000Z'),
    ]
    renderMarkdown({
      previewData: preview({
        html: '<p><img data-drive-markdown-image-id="mdimg_1" src="/files/asset_1" alt="示意图"></p>',
        markdownProjection: imageProjection(),
      }),
      edit: editable(),
      annotationContext: { context: 'owner', itemId: 'item-1' },
    })
    await setPreviewWidth(1200)
    triggerAllResizeObservers()
    await flushAnimationFrames()

    const marker = document.querySelector<HTMLButtonElement>(
      '[data-drive-markdown-image-comment-count="2"]'
    )
    expect(marker?.textContent).toBe('2')
    if (!marker) throw new Error('Missing image comment marker')
    await click(marker)
    expect(
      document.querySelector('[data-drive-markdown-image-active="true"]')
    ).not.toBeNull()
    expect(document.querySelector('[data-image-lightbox]')).toBeNull()
  })

  it('opens markdown images as a document-ordered preview group', async () => {
    renderMarkdown({
      previewData: preview({
        html: '<p><img src="/first.png" alt="第一张"></p><p><img src="/second.png" alt="第二张"></p>',
      }),
    })
    const images = document.querySelectorAll<HTMLImageElement>(
      '[data-testid="markdown-body"] img'
    )
    const secondImage = images[1]
    if (!secondImage) throw new Error('Missing second markdown image')

    await act(async () => {
      secondImage.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, key: ' ' })
      )
    })

    expect(
      document.querySelector('[data-image-lightbox]')?.textContent
    ).toContain('2 / 2')
    expect(
      document
        .querySelector('[data-image-lightbox-active]')
        ?.getAttribute('src')
    ).toBe('/second.png')

    await act(async () => {
      document
        .querySelector('[data-image-lightbox] > div')
        ?.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' })
        )
    })

    expect(
      document.querySelector('[data-image-lightbox]')?.textContent
    ).toContain('1 / 2')
    expect(
      document
        .querySelector('[data-image-lightbox-active]')
        ?.getAttribute('src')
    ).toBe('/first.png')
  })

  it('switches from the empty code fallback to rendered markdown without changing hook order', async () => {
    const { rerender } = renderMarkdown({
      previewData: preview({ html: '', text: '' }),
    })

    await act(async () => { await vi.dynamicImportSettled() })
    expect(document.querySelector('[data-monaco-editor="true"]')).not.toBeNull()
    expect(() => rerender({ previewData: preview() })).not.toThrow()
    expect(
      document.querySelector('[data-testid="markdown-body"]')
    ).not.toBeNull()
    expect(() =>
      rerender({ previewData: preview({ html: '', text: '' }) })
    ).not.toThrow()
    expect(document.querySelector('[data-monaco-editor="true"]')).not.toBeNull()
  })

  it('aligns the outline rail with the markdown content top padding', () => {
    renderMarkdown({ previewData: preview({ outline: [outlineItem()] }) })

    const outlineNav = document.querySelector('nav[aria-label="目录"]')
    expect(outlineNav?.closest('aside')?.className).toContain('py-6')
    expect(outlineNav?.className).toContain('overflow-y-auto')
    expect(outlineNav?.className).toContain('px-4')
    expect(outlineNav?.className).toContain('md:px-6')
  })

  it('shows the outline resize line only while the outline rail is active', () => {
    renderMarkdown({ previewData: preview({ outline: [outlineItem()] }) })

    const outlinePanel = document.querySelector(
      '[data-markdown-resizable-panel="outline"]'
    )
    const outlineHandle = outlinePanel?.nextElementSibling

    expect(outlineHandle?.hasAttribute('data-markdown-resizable-divider')).toBe(
      true
    )
    expect(outlineHandle?.className).toContain('drive-document-divider')
    expect(outlineHandle?.childElementCount).toBe(0)
  })

  it('keeps the rails fixed while only the markdown document scrolls', () => {
    renderMarkdown({ previewData: preview({ outline: [outlineItem()] }) })

    const layout = document.querySelector('[data-testid="markdown-layout"]')
    const outlineRail = document
      .querySelector('nav[aria-label="目录"]')
      ?.closest('[data-markdown-resizable-panel]')
    const outlineRailContent = outlineRail?.firstElementChild
    const outlineAside = document
      .querySelector('nav[aria-label="目录"]')
      ?.closest('aside')
    const documentColumn = document.querySelector(
      '[data-testid="markdown-body"]'
    )?.parentElement
    const documentScroller = document.querySelector(
      '[data-testid="markdown-document-scroll"]'
    )

    expect(layout?.className).toContain('h-full')
    expect(layout?.className).toContain('overflow-hidden')
    expect(layout?.className).not.toContain('overflow-auto')
    expect(layout?.className).toContain('w-full')
    expect(layout?.className).not.toContain('min-h-full')
    expect(layout?.className).not.toContain('px-4')
    expect(layout?.className).not.toContain('py-6')
    expect(layout?.className).not.toContain('md:px-6')
    expect(layout?.className).not.toContain('mx-auto')
    expect(layout?.className).not.toContain('max-w-7xl')
    expect(layout?.className).not.toContain('gap-6')
    const panelGroup = document.querySelector('[data-markdown-resizable-group]')
    expect(panelGroup).not.toBeNull()
    expect(panelGroup?.className).toContain('h-full')
    expect(panelGroup?.className).toContain('min-h-0')
    expect(panelGroup?.className).toContain('overflow-hidden')
    expect(outlineRail?.hasAttribute('data-markdown-resizable-panel')).toBe(
      true
    )
    expect(outlineRailContent?.className).toContain('h-full')
    expect(outlineRailContent?.className).toContain('min-h-0')
    expect(outlineRail?.getAttribute('data-panel-size')).toBe('224px')
    expect(outlineRail?.getAttribute('data-panel-min-size')).toBe('160px')
    expect(outlineRail?.getAttribute('data-panel-max-size')).toBe('50%')
    expect(outlineAside?.className).not.toContain('px-4')
    expect(outlineAside?.className).not.toContain('md:px-6')
    expect(outlineAside?.className).toContain('py-6')
    expect(outlineAside?.className).toContain('overflow-hidden')
    expect(outlineAside?.className).toContain('h-full')
    expect(outlineAside?.className).toContain('min-h-0')
    expect(outlineAside?.className.split(/\s+/u)).not.toContain('hidden')
    expect(outlineAside?.className).not.toContain('xl:block')
    expect(documentScroller?.className).toContain('h-full')
    expect(documentScroller?.className).toContain('min-h-0')
    expect(documentScroller?.className).toContain('overflow-y-auto')
    expect(documentScroller?.className).toContain('overscroll-contain')
    expect(documentScroller?.firstElementChild?.className).toContain('px-4')
    expect(documentScroller?.firstElementChild?.className).toContain('py-6')
    expect(documentColumn?.className).toContain('mx-auto')
    expect(documentColumn?.className).not.toContain('ml-auto')
    expect(documentColumn?.className).toContain('w-full')
    expect(documentColumn?.className).not.toContain('max-w-3xl')
    expect(documentColumn?.getAttribute('data-markdown-width-mode')).toBe(
      'reading'
    )
  })

  it('activates and reveals the current outline item when the user scrolls the markdown document', async () => {
    renderMarkdown({
      previewData: preview({
        html: '<h1 id="heading-1">First</h1><h2 id="heading-2">Second</h2>',
        text: 'FirstSecond',
        outline: [
          { id: 'heading-1', text: 'First', depth: 1, children: [] },
          { id: 'heading-2', text: 'Second', depth: 2, children: [] },
        ],
      }),
    })

    const scroller = markdownDocumentScroller()
    const outlineScroller = document.querySelector<HTMLElement>(
      'nav[aria-label="目录"]'
    )
    const firstHeading = document.getElementById('heading-1')
    const secondHeading = document.getElementById('heading-2')
    const secondLink = document.querySelector<HTMLElement>(
      '[data-markdown-outline-id="heading-2"]'
    )
    if (!outlineScroller || !firstHeading || !secondHeading || !secondLink)
      throw new Error('Missing outline fixtures')
    Object.defineProperty(scroller, 'scrollHeight', {
      configurable: true,
      value: 1000,
    })
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(
      domRect({ top: 0, height: 100 })
    )
    vi.spyOn(firstHeading, 'getBoundingClientRect').mockReturnValue(
      domRect({ top: -20, height: 20 })
    )
    vi.spyOn(secondHeading, 'getBoundingClientRect').mockReturnValue(
      domRect({ top: 10, height: 20 })
    )
    vi.spyOn(outlineScroller, 'getBoundingClientRect').mockReturnValue(
      domRect({ top: 0, height: 100 })
    )
    vi.spyOn(secondLink, 'getBoundingClientRect').mockReturnValue(
      domRect({ top: 120, height: 20 })
    )
    scrollIntoViewMock.mockClear()

    scroller.dispatchEvent(
      new WheelEvent('wheel', { bubbles: true, deltaY: 100 })
    )
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
    await flushAnimationFrames()

    expect(secondLink.getAttribute('aria-current')).toBe('location')
    expect(scrollIntoViewMock).toHaveBeenCalledWith({
      block: 'nearest',
      behavior: 'instant',
    })
  })

  it('keeps the clicked outline item active during its programmatic document jump', async () => {
    renderMarkdown({
      previewData: preview({
        html: '<h1 id="heading-1">First</h1><h2 id="heading-2">Second</h2><h2 id="heading-3">Third</h2>',
        text: 'FirstSecondThird',
        outline: [
          { id: 'heading-1', text: 'First', depth: 1, children: [] },
          { id: 'heading-2', text: 'Second', depth: 2, children: [] },
          { id: 'heading-3', text: 'Third', depth: 2, children: [] },
        ],
      }),
    })

    const scroller = markdownDocumentScroller()
    const firstHeading = document.getElementById('heading-1')
    const secondHeading = document.getElementById('heading-2')
    const thirdHeading = document.getElementById('heading-3')
    const thirdLink = document.querySelector<HTMLElement>(
      '[data-markdown-outline-id="heading-3"]'
    )
    if (!firstHeading || !secondHeading || !thirdHeading || !thirdLink)
      throw new Error('Missing outline fixtures')
    Object.defineProperty(scroller, 'scrollHeight', {
      configurable: true,
      value: 1000,
    })
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(
      domRect({ top: 0, height: 100 })
    )
    vi.spyOn(firstHeading, 'getBoundingClientRect').mockReturnValue(
      domRect({ top: -200, height: 20 })
    )
    vi.spyOn(secondHeading, 'getBoundingClientRect').mockReturnValue(
      domRect({ top: 10, height: 20 })
    )
    vi.spyOn(thirdHeading, 'getBoundingClientRect').mockReturnValue(
      domRect({ top: 500, height: 20 })
    )

    await click(thirdLink)
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
    await flushAnimationFrames()

    expect(thirdLink.getAttribute('aria-current')).toBe('location')

    scroller.dispatchEvent(
      new WheelEvent('wheel', { bubbles: true, deltaY: -100 })
    )
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
    await flushAnimationFrames()

    expect(
      document
        .querySelector('[data-markdown-outline-id="heading-2"]')
        ?.getAttribute('aria-current')
    ).toBe('location')
  })

  it('scrolls the markdown document instead of the page when an outline item is selected', async () => {
    renderMarkdown({
      previewData: preview({
        html: '<h1 id="heading-1">First</h1>',
        text: 'First',
        outline: [outlineItem()],
      }),
    })
    const scroller = markdownDocumentScroller()
    const heading = document.getElementById('heading-1')
    const link = document.querySelector<HTMLElement>(
      '[data-markdown-outline-id="heading-1"]'
    )
    if (!heading || !link) throw new Error('Missing outline fixtures')
    scroller.scrollTop = 50
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(
      domRect({ top: 0, height: 100 })
    )
    vi.spyOn(heading, 'getBoundingClientRect').mockReturnValue(
      domRect({ top: 200, height: 20 })
    )
    scrollContainerScrollToMock.mockClear()

    await click(link)

    expect(scrollContainerScrollToMock).toHaveBeenCalledWith({
      top: 226,
      behavior: 'instant',
    })
    expect(link.getAttribute('aria-current')).toBe('location')
    expect(host?.scrollTop).toBe(0)
  })

  it('switches the markdown document between reading and wide width', async () => {
    renderMarkdown({
      previewData: preview({
        html: [
          '<p>正文之前</p>',
          '<div data-drive-markdown-table-scroll="true"><table><tbody><tr><td>宽表格</td></tr></tbody></table></div>',
          '<pre><code class="language-mermaid">flowchart LR\nA --&gt; B</code></pre>',
          '<p>正文之后</p>',
        ].join(''),
      }),
    })

    const documentColumn = () =>
      document.querySelector('[data-testid="markdown-body"]')?.parentElement
    const originalBody = markdownBody().innerHTML
    expect(documentColumn()?.className).not.toContain('max-w-3xl')
    expect(documentColumn()?.className).toContain('w-full')
    expect(markdownBody().className).toContain('max-w-3xl')
    expect(documentColumn()?.getAttribute('data-markdown-width-mode')).toBe(
      'reading'
    )
    expect(buttonWithText('宽度')).not.toBeNull()

    await openDropdown(buttonWithText('宽度'))
    expect(radioMenuItemWithText('阅读').getAttribute('aria-checked')).toBe(
      'true'
    )
    expect(radioMenuItemWithText('宽屏').getAttribute('aria-checked')).toBe(
      'false'
    )
    await click(radioMenuItemWithText('宽屏'))

    expect(documentColumn()?.className).not.toContain('max-w-3xl')
    expect(documentColumn()?.className).toContain('max-w-none')
    expect(documentColumn()?.className).toContain('w-full')
    expect(markdownBody().className).not.toContain('max-w-3xl')
    expect(markdownBody().innerHTML).toBe(originalBody)
    expect(documentColumn()?.getAttribute('data-markdown-width-mode')).toBe(
      'wide'
    )
    expect(buttonWithText('宽度')).not.toBeNull()

    await openDropdown(buttonWithText('宽度'))
    expect(radioMenuItemWithText('阅读').getAttribute('aria-checked')).toBe(
      'false'
    )
    expect(radioMenuItemWithText('宽屏').getAttribute('aria-checked')).toBe(
      'true'
    )
    await click(radioMenuItemWithText('阅读'))
    expect(markdownBody().className).toContain('max-w-3xl')
    expect(markdownBody().innerHTML).toBe(originalBody)
  })

  it('hides the width menu in compact preview layouts', async () => {
    renderMarkdown()

    expect(buttonWithText('宽度')).not.toBeNull()

    await setPreviewWidth(390)

    expect(queryButtonWithText('宽度')).toBeNull()
    expect(
      document.querySelector('[data-drive-messages-section]')
    ).not.toBeNull()
    expect(buttonWithText('留言 0')).not.toBeNull()

    await setPreviewWidth(1280)

    expect(buttonWithText('宽度')).not.toBeNull()
  })

  it('enables comments for .md files', () => {
    renderMarkdown({
      currentItem: current({ name: 'notes.md', mimeType: null }),
    })

    expect(buttonWithText('批注 0')).not.toBeNull()
  })

  it('enables comments for Markdown MIME without a .md extension', () => {
    renderMarkdown({
      currentItem: current({ name: 'notes', mimeType: 'text/markdown' }),
    })

    expect(buttonWithText('批注 0')).not.toBeNull()
  })

  it('does not enable comments for non-markdown files', () => {
    renderMarkdown({
      currentItem: current({ name: 'notes.txt', mimeType: 'text/plain' }),
    })

    expect(queryButtonWithText('批注 0')).toBeNull()
  })

  it('keeps empty markdown code fallback editable', () => {
    renderMarkdown({
      previewData: preview({ html: '   ', text: '' }),
      editContext: {
        reload: vi.fn(async () => ({}) as never),
        reloading: false,
        saveText: vi.fn(async () => undefined),
        savingText: false,
      },
    })

    const editor = document.querySelector('[data-monaco-editor="true"]')
    expect(editor).toBeInstanceOf(HTMLTextAreaElement)
    expect((editor as HTMLTextAreaElement).readOnly).toBe(false)
    expect(buttonWithText('重新加载')).not.toBeNull()
    expect(buttonWithText('保存')).not.toBeNull()
  })

  it('wraps long inline markdown content inside the reader column', () => {
    const path =
      'erp-module-fm/erp-module-fm-biz/src/main/java/com/wdbc/erp/module/fm/service/sys/impl/PushMessageApiImpl.java'
    renderMarkdown({
      previewData: preview({
        text: path,
        html: `<p>文件路径：<code>${path}</code></p>`,
      }),
    })

    const body = document.querySelector<HTMLElement>(
      '[data-testid="markdown-body"]'
    )
    expect(body?.className.split(/\s+/u)).toContain('markdown-body')
    expect(body?.querySelector('code')?.textContent).toBe(path)
    expect(body?.className).not.toContain('[&_pre]')
  })

  it('keeps lower-level markdown headings at least as large as body text', () => {
    renderMarkdown({
      previewData: preview({
        html: '<h4>四级标题</h4><h5>五级标题</h5><h6>六级标题</h6><p>正文</p>',
      }),
    })

    const body = document.querySelector<HTMLElement>(
      '[data-testid="markdown-body"]'
    )
    expect(body?.className).toContain('[&_h4]:text-base!')
    expect(body?.className).toContain('[&_h5]:text-base!')
    expect(body?.className).toContain('[&_h6]:text-base!')
  })

  it('renders nested ordered lists with hierarchical markers', () => {
    renderMarkdown({
      previewData: preview({
        html: '<ol><li>一级一</li><li>一级二<ol><li>二级一</li><li>二级二<ol><li>三级一</li></ol></li></ol></li><li>一级三</li></ol>',
      }),
    })

    const body = document.querySelector<HTMLElement>(
      '[data-testid="markdown-body"]'
    )
    const bodyClasses = body?.className.split(/\s+/u) ?? []
    expect(bodyClasses).toEqual(
      expect.arrayContaining([
        '[&_ul]:list-disc',
        '[&_ol]:list-decimal!',
        '[&_ul]:pl-6',
        '[&_ol]:pl-6',
      ])
    )
    expect(body?.querySelectorAll('ol ol')).toHaveLength(2)
    expect(
      Array.from(body?.querySelectorAll('ol > li') ?? [], (item) =>
        item.getAttribute('data-drive-list-marker')
      )
    ).toEqual(['1.', '2.', '2.1', '2.2', '2.2.1', '3.'])
  })

  it('keeps wide markdown tables scrollable inside the reader column', () => {
    renderMarkdown({
      previewData: preview({
        text: ['前端文件:行号', 'v-for 数据源', '处理口径'].join(''),
        html: [
          '<div data-drive-markdown-table-scroll="true">',
          '<table>',
          '<thead><tr><th>#</th><th>前端文件:行号</th><th>v-for 数据源</th><th>处理口径</th></tr></thead>',
          '<tbody><tr>',
          '<td>1</td>',
          '<td><code>app/portal/views/dashboard/material/operation/special/transport/list.vue:26</code></td>',
          '<td><code>(item, index) in record.orderList?.length ? record.orderList : [record]</code></td>',
          '<td>来自详情状态对象，但当前文件未能静态拼出完整接口。</td>',
          '</tr></tbody>',
          '</table>',
          '</div>',
        ].join(''),
      }),
    })

    const body = document.querySelector<HTMLElement>(
      '[data-testid="markdown-body"]'
    )
    const wrapper = document.querySelector<HTMLElement>(
      '[data-drive-markdown-table-scroll="true"]'
    )
    const table = document.querySelector<HTMLTableElement>(
      '[data-testid="markdown-body"] table'
    )
    expect(wrapper).not.toBeNull()
    expect(table).not.toBeNull()
    expect(body?.className.split(/\s+/u)).toContain('markdown-body')
    expect(body?.className).toContain(
      '[&_[data-drive-markdown-table-scroll="true"]]:max-w-full'
    )
    expect(body?.className).toContain(
      '[&_[data-drive-markdown-table-scroll="true"]]:overflow-x-auto'
    )
    expect(body?.className).toContain('[&_table]:w-max')
    expect(body?.className).toContain('[&_table]:min-w-0')
    expect(body?.className).toContain('[&_table]:mx-auto')
    expect(body?.className).not.toContain('[&_table]:min-w-full')
    expect(body?.className).toContain('[&_table]:max-w-none')
    expect(body?.className).toContain('[&_td:first-child]:whitespace-nowrap')
    expect(body?.className).toContain('[&_th:first-child]:whitespace-nowrap')
    expect(body?.className).toContain('[&_td:not(:first-child)]:min-w-56')
    expect(body?.className).toContain('[&_th:not(:first-child)]:min-w-56')
    expect(body?.className).not.toContain('[&_td]:border')
    expect(body?.className).not.toContain('[&_td]:p-2')
    expect(body?.parentElement?.className).toContain('w-full')
    expect(body?.parentElement?.className).not.toContain('max-w-3xl')
  })

  it('opens the comment rail by default when comments exist', async () => {
    annotationsMock.threads = [thread()]
    const windowAddEventListener = vi.spyOn(window, 'addEventListener')
    renderMarkdown({ previewData: preview({ outline: [outlineItem()] }) })

    await act(async () => undefined)

    expect(document.body.textContent).toContain('批注')
    expect(document.body.textContent).toContain('1')
    expect(document.body.textContent).toContain('Comment body')
    expect(toolbarButtonTexts()).toEqual(['目录', '批注 1', '留言 0', '宽度'])
    expect(
      commentRailTitle()?.querySelector('button[aria-label="刷新评论"]')
    ).not.toBeNull()
    expect(commentRailShell()?.className).not.toContain('border-l')
    expect(
      commentRailPanelGroup()?.previousElementSibling?.childElementCount
    ).toBe(0)
    expect(
      commentRailPanelGroup()?.hasAttribute('data-markdown-resizable-panel')
    ).toBe(true)
    expect(commentRailPanelGroup()?.getAttribute('data-panel-size')).toBe('384px')
    expect(commentRailPanelGroup()?.getAttribute('data-panel-min-size')).toBe(
      '320px'
    )
    expect(commentRailPanelGroup()?.getAttribute('data-panel-max-size')).toBe(
      '480px'
    )
    expect(commentRailShell()?.className).toContain('overflow-hidden')
    expect(commentRailShell()?.className).not.toContain('gap-6')
    expect(commentRailPanel()?.className).toContain('min-h-0')
    expect(commentRailPanel()?.className).toContain('h-full')
    expect(commentRailPanel()?.className).not.toContain('max-h-screen')
    expect(commentRailTitle()?.className).toContain('shrink-0')
    expect(commentRailScrollRegion()?.className).toContain('overflow-hidden')
    expect(windowAddEventListener).not.toHaveBeenCalledWith(
      'resize',
      expect.any(Function)
    )
    expect(
      document.querySelector('[data-testid="markdown-body"]')?.parentElement
        ?.className
    ).toContain('mx-auto')
    expect(
      document.querySelector('[data-testid="markdown-body"]')?.parentElement
        ?.className
    ).not.toContain('ml-auto')

    windowAddEventListener.mockRestore()
  })

  it('uses mutually exclusive outline and comment sheets in compact preview layouts', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown({ previewData: preview({ outline: [outlineItem()] }) })

    await act(async () => undefined)
    await setPreviewWidth(390)

    expect(document.querySelector('[data-markdown-resizable-group]')).toBeNull()
    expect(document.querySelector('[data-markdown-sheet]')).toBeNull()

    await click(buttonWithText('目录'))
    expect(
      document.querySelector('[data-markdown-sheet="outline"]')
    ).not.toBeNull()
    expect(
      document.querySelector('[data-markdown-sheet="comments"]')
    ).toBeNull()

    await click(buttonWithText('批注 1'))
    expect(document.querySelector('[data-markdown-sheet="outline"]')).toBeNull()
    expect(
      document.querySelector('[data-markdown-sheet="comments"]')
    ).not.toBeNull()
    expect(
      document.querySelector('[data-markdown-comments-mode="list"]')
    ).not.toBeNull()
    expect(commentAnchorLayer()).toBeNull()
  })

  it('switches the shared markdown layout at the preview container width boundary', async () => {
    renderMarkdown({ previewData: preview({ outline: [outlineItem()] }) })

    await setPreviewWidth(1023)
    expect(document.querySelector('[data-markdown-resizable-group]')).toBeNull()

    await setPreviewWidth(1024)
    expect(
      document.querySelector('[data-markdown-resizable-group]')
    ).not.toBeNull()
  })

  it('closes the compact outline after navigation and keeps comments open while activating a thread', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown({ previewData: preview({ outline: [outlineItem()] }) })

    await act(async () => undefined)
    await setPreviewWidth(390)

    await click(buttonWithText('目录'))
    const outlineLink = document.querySelector<HTMLAnchorElement>(
      'a[href="#heading-1"]'
    )
    if (!outlineLink) throw new Error('Missing compact outline link')
    await click(outlineLink)
    expect(document.querySelector('[data-markdown-sheet="outline"]')).toBeNull()

    await click(buttonWithText('批注 1'))
    await click(elementWithText('Comment body'))
    expect(
      document.querySelector('[data-markdown-sheet="comments"]')
    ).not.toBeNull()
    expect(scrollContainerScrollToMock).toHaveBeenCalled()
  })

  it('keeps compact comments open when an unlocated thread is selected', async () => {
    annotationsMock.threads = [
      thread({
        body: 'Lost comment',
        range: { start: 0, end: 2 },
        quote: '缺失',
      }),
    ]
    renderMarkdown()

    await act(async () => undefined)
    await setPreviewWidth(390)
    await click(buttonWithText('批注 1'))
    await click(buttonByLabel('查看 1 条未定位评论'))
    await click(elementWithText('Lost comment'))

    expect(
      document.querySelector('[data-markdown-sheet="comments"]')
    ).not.toBeNull()
    expect(scrollContainerScrollToMock).not.toHaveBeenCalled()
  })

  it('keeps a compact non-empty reply draft open when Escape is pressed', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown()

    await act(async () => undefined)
    await setPreviewWidth(390)
    await click(buttonWithText('批注 1'))
    await click(elementWithText('Comment body'))
    await inputValue(textarea(), 'Saved reply')
    await keyDown(textarea(), { key: 'Escape' })

    expect(
      document.querySelector('[data-markdown-sheet="comments"]')
    ).not.toBeNull()
    expect(textarea().value).toBe('Saved reply')
  })

  it('cancels a compact comment edit without closing the comments sheet', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown()

    await act(async () => undefined)
    await setPreviewWidth(390)
    await click(buttonWithText('批注 1'))
    await openDropdown(buttonByLabel('评论操作：user@example.com'))
    await click(
      Array.from(
        document.querySelectorAll<HTMLElement>('[role=menuitem]')
      ).find((item) => item.textContent === '编辑评论')!
    )
    await inputValue(textarea(), 'Updated comment')
    await keyDown(textarea(), { key: 'Escape' })

    expect(
      document.querySelector('[data-markdown-sheet="comments"]')
    ).not.toBeNull()
    expect(
      document.querySelector('[data-markdown-comment-edit-composer="true"]')
    ).toBeNull()
    expect(document.body.textContent).toContain('Comment body')
  })

  it('preserves regular outline preferences across compact mode changes', async () => {
    renderMarkdown({ previewData: preview({ outline: [outlineItem()] }) })

    await click(buttonWithText('目录'))
    expect(
      document.querySelector('[data-markdown-resizable-panel="outline"]')
    ).toBeNull()

    await setPreviewWidth(834)
    await click(buttonWithText('目录'))
    expect(
      document.querySelector('[data-markdown-sheet="outline"]')
    ).not.toBeNull()

    await setPreviewWidth(1280)
    expect(document.querySelector('[data-markdown-sheet="outline"]')).toBeNull()
    expect(
      document.querySelector('[data-markdown-resizable-panel="outline"]')
    ).toBeNull()
  })

  it('rerenders Mermaid when the preview layout remounts the document in compact mode', async () => {
    renderMarkdown({
      previewData: preview({
        html: '<pre><code class="language-mermaid">flowchart LR\nA --&gt; B</code></pre>',
      }),
    })

    expect(mermaidRendererMock.render).toHaveBeenCalledTimes(1)

    await setPreviewWidth(834)

    expect(mermaidRendererMock.render).toHaveBeenCalledTimes(2)
  })

  it('restores ordered list markers when the preview layout remounts the document in compact mode', async () => {
    renderMarkdown({
      previewData: preview({
        html: '<ol start="3"><li>三级</li><li>四级</li></ol>',
      }),
    })

    expect(
      Array.from(document.querySelectorAll('ol > li'), (item) =>
        item.getAttribute('data-drive-list-marker')
      )
    ).toEqual(['3.', '4.'])

    await setPreviewWidth(834)

    expect(
      Array.from(document.querySelectorAll('ol > li'), (item) =>
        item.getAttribute('data-drive-list-marker')
      )
    ).toEqual(['3.', '4.'])
  })

  it('keeps compact comment interactions separate from regular panel preferences', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown()

    await act(async () => undefined)
    await click(buttonWithText('批注 1'))
    expect(
      document.querySelector('[data-markdown-resizable-panel="comments"]')
    ).toBeNull()

    await setPreviewWidth(390)
    await click(buttonWithText('批注 1'))
    expect(
      document.querySelector('[data-markdown-sheet="comments"]')
    ).not.toBeNull()
    await click(buttonWithText('批注 1'))
    expect(
      document.querySelector('[data-markdown-sheet="comments"]')
    ).toBeNull()

    await setPreviewWidth(1280)
    expect(
      document.querySelector('[data-markdown-resizable-panel="comments"]')
    ).toBeNull()
  })

  it('counts comment threads rather than replies in the toolbar total', async () => {
    const baseThread = thread()
    annotationsMock.threads = [
      {
        ...baseThread,
        comments: [
          ...baseThread.comments,
          {
            ...baseThread.comments[0],
            id: 'comment-reply-1',
            parentCommentId: baseThread.comments[0].id,
            body: 'Reply body',
          },
        ],
      },
    ]

    renderMarkdown()

    await act(async () => undefined)

    expect(toolbarButtonTexts()).toEqual(['批注 1', '留言 0', '宽度'])
    expect(document.body.textContent).toContain('Reply body')
  })

  it('refreshes comments from the comment rail header', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown()

    await act(async () => undefined)

    await click(buttonByLabel('刷新评论'))

    expect(annotationsMock.refresh).toHaveBeenCalledTimes(1)
    expect(toolbarButtonTexts()).not.toContain('刷新评论')
  })

  it('opens a selection action before creating a comment from selected rendered text', async () => {
    renderMarkdown()
    const strongText = document.querySelector('strong')?.firstChild
    if (!strongText) throw new Error('missing strong text')
    const range = document.createRange()
    range.setStart(strongText, 0)
    range.setEnd(strongText, 2)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)

    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })

    expect(document.querySelector('textarea')).toBeNull()
    expect(buttonWithText('添加评论')).not.toBeNull()
    expect(buttonWithText('添加评论').className).toContain('button--sm')
    expect(buttonWithText('添加评论').querySelector('svg')).not.toBeNull()
    expect(selectionAction()?.getAttribute('data-inline-toolbar')).toBe('true')
    expect(pendingOverlay()).not.toBeNull()
    expect(pendingMarker()).toBeNull()

    await click(buttonWithText('添加评论'))
    expect(pendingOverlay()).not.toBeNull()
    expect(
      document.querySelector('[data-markdown-comment-composer-popover="true"]')
    ).not.toBeNull()
    expect(
      document.querySelector('[data-markdown-comment-draft-card="true"]')
    ).toBeNull()
    expect(document.querySelector('[data-slot="modal-dialog"]')).toBeNull()
    expect(toolbarButtonTexts()).toContain('批注 0')
    await inputValue(textarea(), 'New comment')
    await click(buttonWithText('评论'))

    expect(annotationsMock.createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        baseVersionId: 'version-1',
        targetKind: 'textRange',
        body: 'New comment',
        target: expect.objectContaining({
          range: { start: 3, end: 5 },
          quote: expect.objectContaining({ exact: '重点' }),
        }),
      })
    )
    expect(pendingOverlay()).toBeNull()
  })

  it('closes the nearby comment composer with Escape without opening the comment rail', async () => {
    mockCommentComposerRects()
    renderMarkdown()
    selectStrongText()

    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })
    await click(buttonWithText('添加评论'))

    expect(document.activeElement).toBe(textarea())
    await keyDown(textarea(), { key: 'Escape' })
    await flushAnimationFrames()

    expect(
      document.querySelector('[data-markdown-comment-composer-popover="true"]')
    ).toBeNull()
    expect(commentRailPanel()).toBeUndefined()
  })

  it('keeps the document position stable while autofocus opens the nearby composer', async () => {
    mockCommentComposerRects()
    const nativeFocus = HTMLTextAreaElement.prototype.focus
    const visibleWhenFocused: boolean[] = []
    vi.spyOn(HTMLTextAreaElement.prototype, 'focus').mockImplementation(
      function (options?: FocusOptions) {
        const composer = this.closest<HTMLElement>(
          '[data-markdown-comment-composer-popover="true"]'
        )
        visibleWhenFocused.push(
          Boolean(
            composer &&
            composer.getAttribute('aria-hidden') !== 'true' &&
            !composer.classList.contains('invisible')
          )
        )
        nativeFocus.call(this, options)
        const documentScroller = document.querySelector<HTMLElement>(
          '[data-testid="markdown-document-scroll"]'
        )
        if (documentScroller && !options?.preventScroll)
          documentScroller.scrollTop = 480
      }
    )
    renderMarkdown()
    selectStrongText()

    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })
    await click(buttonWithText('添加评论'))

    expect(markdownDocumentScroller().scrollTop).toBe(0)
    expect(document.activeElement).toBe(textarea())
    expect(visibleWhenFocused).toEqual([true])
  })

  it('keeps a new comment composer beside the selection when the comment rail is dense', async () => {
    annotationsMock.threads = Array.from({ length: 8 }, (_, index) =>
      thread({
        id: `thread-${index + 1}`,
        body: `Comment ${index + 1}`,
        createdAt: `2026-06-21T00:${String(index).padStart(2, '0')}:00.000Z`,
      })
    )
    const nativeRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function () {
        if (this.hasAttribute('data-markdown-comment-composer-popover')) {
          return domRect({ width: 288, height: 148 })
        }
        if (this.getAttribute('data-testid') === 'markdown-document-scroll') {
          return domRect({ left: 0, top: 0, width: 800, height: 600 })
        }
        return nativeRect.call(this)
      }
    )
    renderMarkdown()
    selectStrongText()

    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })
    await click(buttonWithText('添加评论'))

    const composer = document.querySelector<HTMLElement>(
      '[data-markdown-comment-composer-popover="true"]'
    )
    expect(composer?.className).toContain('fixed')
    expect(composer?.getAttribute('data-placement')).toBe('bottom')
    expect(composer?.style.left).toBe('80px')
    expect(composer?.style.top).toBe('148px')
    expect(
      composer?.querySelector('[data-markdown-comment-composer-anchor="true"]')
        ?.textContent
    ).toContain('重点')
    expect(
      document.querySelector('[data-markdown-comment-draft-card="true"]')
    ).toBeNull()
    expect(
      document.querySelectorAll('[data-markdown-comment-thread-id]')
    ).toHaveLength(8)
  })

  it('waits for pointer completion before creating a selection anchor', async () => {
    renderMarkdown()
    selectStrongText()

    await act(async () => {
      document.dispatchEvent(new Event('selectionchange'))
    })
    await flushAnimationFrames()

    expect(queryButtonWithText('添加评论')).toBeNull()
    expect(pendingOverlay()).toBeNull()

    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })

    expect(buttonWithText('添加评论')).not.toBeNull()
    expect(pendingOverlay()).not.toBeNull()
  })

  it('preserves the native text selection while syncing the comment action', async () => {
    renderMarkdown()
    selectStrongText()

    await act(async () => {
      document.dispatchEvent(new Event('selectionchange'))
    })
    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })

    expect(window.getSelection()?.toString()).toBe('重点')
    expect(buttonWithText('添加评论')).not.toBeNull()
    expect(pendingOverlay()).not.toBeNull()
    expect(
      document.querySelector('[data-drive-annotation-overlay-layer="true"]')
        ?.className
    ).toContain('opacity-0')

    await click(buttonWithText('添加评论'))

    expect(window.getSelection()?.toString()).toBe('')
    expect(
      document.querySelector('[data-drive-annotation-overlay-layer="true"]')
        ?.className
    ).not.toContain('opacity-0')
    expect(pendingOverlay()?.className).toContain('bg-warning/25')
  })

  it('creates one selection anchor for the pointer release event sequence without cloning DOM ranges', async () => {
    renderMarkdown()
    selectStrongText()
    const cloneContents = vi.spyOn(Range.prototype, 'cloneContents')
    const cloneRange = vi.spyOn(Range.prototype, 'cloneRange')

    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
      document
        .querySelector('[data-testid="markdown-body"]')
        ?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })

    expect(cloneContents).not.toHaveBeenCalled()
    expect(cloneRange).toHaveBeenCalledTimes(1)
    expect(buttonWithText('添加评论')).not.toBeNull()
  })

  it('updates only the selection action position while the document scrolls', async () => {
    mockInlineToolbarRect()
    renderMarkdown()
    selectStrongText()
    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })
    const cloneContents = vi.spyOn(Range.prototype, 'cloneContents')
    rangeRects = [domRect({ left: 160, top: 240, width: 80, height: 20 })]

    markdownDocumentScroller().dispatchEvent(new Event('scroll'))
    await flushAnimationFrames()

    expect(cloneContents).not.toHaveBeenCalled()
    expect(selectionAction()?.style.top).toBe('202px')
    expect(selectionAction()?.style.left).toBe('148px')
  })

  it('shows an error when creating a comment fails', async () => {
    annotationsMock.createThread.mockRejectedValueOnce(
      new Error('文件已有新内容。')
    )
    renderMarkdown()
    selectStrongText()
    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })

    await click(buttonWithText('添加评论'))
    await inputValue(textarea(), 'New comment')
    await click(buttonWithText('评论'))

    expect(document.body.textContent).toContain('文件已有新内容。')
    expect(pendingOverlay()).not.toBeNull()
    expect(textarea()).not.toBeNull()
  })

  it('clears pending comment state when the current markdown file changes', async () => {
    const { rerender } = renderMarkdown()
    selectStrongText()
    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })
    await click(buttonWithText('添加评论'))
    await inputValue(textarea(), 'Old file comment')

    rerender({
      currentItem: current({ id: 'item-2', name: 'other.md' }),
      annotationContext: { context: 'owner', itemId: 'item-2' },
      edit: editable({ currentVersionId: 'version-2' }),
    })
    await act(async () => undefined)

    expect(document.querySelector('textarea')).toBeNull()
    expect(document.body.textContent).not.toContain('添加评论')
    expect(pendingOverlay()).toBeNull()
    expect(annotationsMock.createThread).not.toHaveBeenCalled()
  })

  it('clears the pending marker when the add comment dialog is cancelled', async () => {
    renderMarkdown()
    selectStrongText()

    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })

    expect(pendingOverlay()).not.toBeNull()
    expect(pendingMarker()).toBeNull()

    await click(buttonWithText('添加评论'))
    await click(buttonWithText('取消'))

    expect(pendingOverlay()).toBeNull()
    expect(document.body.textContent).not.toContain('添加评论')
  })

  it('does not open the composer for logged-out share viewers', async () => {
    renderMarkdown({
      annotationContext: { context: 'share', shareId: 'share-1' },
    })
    selectStrongText()

    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })

    expect(document.querySelector('textarea')).toBeNull()
    expect(document.body.textContent).not.toContain('添加评论')
    expect(pendingOverlay()).toBeNull()
  })

  it('opens the composer for logged-in share viewers even when editing is unavailable', async () => {
    useAuthStore.getState().auth.setUser({
      email: 'reader@example.com',
      handle: null,
      sessionId: 'session-1',
    })
    renderMarkdown({
      edit: { ...editable(), canEdit: false, reason: 'permission_denied' },
      annotationContext: {
        context: 'share',
        shareId: 'share-1',
        canComment: true,
      },
    })
    selectStrongText()

    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })

    expect(buttonWithText('添加评论')).not.toBeNull()
    expect(pendingOverlay()).not.toBeNull()
  })

  it('hides reply actions for logged-out share viewers', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown({
      annotationContext: { context: 'share', shareId: 'share-1' },
    })

    await act(async () => undefined)

    expect(document.body.textContent).toContain('Comment body')
    expect(document.body.textContent).not.toContain('回复')
  })

  it('does not show comment controls for non-markdown previews', async () => {
    renderMarkdown({
      currentItem: current({ name: 'notes.txt', mimeType: 'text/plain' }),
    })
    selectStrongText()

    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })

    expect(document.body.textContent).not.toContain('批注')
    expect(document.body.textContent).not.toContain('添加评论')
    expect(document.querySelector('textarea')).toBeNull()
    expect(pendingOverlay()).toBeNull()
  })

  it('does not show comment controls when neither the extension nor MIME is Markdown', async () => {
    renderMarkdown({
      currentItem: current({ name: 'notes.mdx', mimeType: null }),
    })
    selectStrongText()

    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })

    expect(document.body.textContent).not.toContain('批注')
    expect(document.body.textContent).not.toContain('添加评论')
    expect(pendingOverlay()).toBeNull()
  })

  it('scrolls the preview container to the measured overlay rect when a thread is focused from the rail', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown()

    await act(async () => undefined)
    await click(elementWithText('Comment body'))

    expect(scrollIntoViewMock).not.toHaveBeenCalled()
    expect(scrollContainerScrollToMock).toHaveBeenCalledWith({
      top: 96,
      behavior: 'smooth',
    })
    expect(markdownDocumentScroller().scrollTop).toBe(96)
  })

  it('does not scroll when the focused comment is already inside the safe viewport area', async () => {
    rangeRects = [domRect({ top: 32, height: 20 })]
    annotationsMock.threads = [thread()]
    renderMarkdown()
    vi.spyOn(
      markdownDocumentScroller(),
      'getBoundingClientRect'
    ).mockReturnValue(domRect({ left: 0, top: 0, width: 500, height: 100 }))

    await act(async () => undefined)
    await click(elementWithText('Comment body'))

    expect(scrollContainerScrollToMock).not.toHaveBeenCalled()
  })

  it('does not scroll again when the active comment card is clicked repeatedly', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown()
    vi.spyOn(
      markdownDocumentScroller(),
      'getBoundingClientRect'
    ).mockReturnValue(domRect({ left: 0, top: 0, width: 500, height: 100 }))

    await act(async () => undefined)
    await click(elementWithText('Comment body'))
    rangeRects = [domRect({ top: 32, height: 20 })]
    triggerMarkdownResize()
    await flushAnimationFrames()
    await click(elementWithText('Comment body'))

    expect(scrollContainerScrollToMock).toHaveBeenCalledTimes(1)
  })

  it('scrolls an active comment again after its anchor leaves the safe viewport', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown()
    vi.spyOn(
      markdownDocumentScroller(),
      'getBoundingClientRect'
    ).mockReturnValue(domRect({ left: 0, top: 0, width: 500, height: 100 }))

    await act(async () => undefined)
    await click(elementWithText('Comment body'))
    expect(scrollContainerScrollToMock).toHaveBeenCalledTimes(1)

    rangeRects = [domRect({ top: 240, height: 20 })]
    triggerMarkdownResize()
    await flushAnimationFrames()
    await click(elementWithText('Comment body'))

    expect(scrollContainerScrollToMock).toHaveBeenCalledTimes(2)
  })

  it('navigates attached comments in anchor order without wrapping or including orphaned threads', async () => {
    annotationsMock.threads = [
      thread({
        id: 'thread-2',
        body: 'Second comment',
        range: { start: 6, end: 8 },
        quote: '内容',
      }),
      thread({
        id: 'thread-orphaned',
        body: 'Lost comment',
        range: { start: 0, end: 2 },
        quote: '缺失',
      }),
      thread({
        id: 'thread-1',
        body: 'First comment',
        range: { start: 3, end: 5 },
        quote: '重点',
      }),
    ]
    renderMarkdown()

    await act(async () => undefined)
    expect(buttonByLabel('上一条评论').disabled).toBe(true)
    expect(buttonByLabel('下一条评论').disabled).toBe(false)

    await click(buttonByLabel('下一条评论'))
    expect(threadOverlay('thread-1')?.className).toContain('ring-2')
    expect(buttonByLabel('上一条评论').disabled).toBe(true)
    expect(buttonByLabel('下一条评论').disabled).toBe(false)

    await click(buttonByLabel('下一条评论'))
    expect(threadOverlay('thread-2')?.className).toContain('ring-2')
    expect(buttonByLabel('上一条评论').disabled).toBe(false)
    expect(buttonByLabel('下一条评论').disabled).toBe(true)

    await click(buttonByLabel('上一条评论'))
    expect(threadOverlay('thread-1')?.className).toContain('ring-2')
  })

  it('uses instant positioning for comment navigation when reduced motion is requested', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) =>
        mediaQuery(query, query === '(prefers-reduced-motion: reduce)')
      )
    )
    annotationsMock.threads = [thread()]
    renderMarkdown()

    await act(async () => undefined)
    await click(elementWithText('Comment body'))

    expect(scrollContainerScrollToMock).toHaveBeenCalledWith({
      top: 96,
      behavior: 'auto',
    })
  })

  it('renders existing comments as overlay rectangles and focuses them by click position', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown()

    await act(async () => undefined)

    const overlay = threadOverlay('thread-1')
    expect(overlay).not.toBeNull()
    expect(overlay?.className).toContain('mix-blend-multiply')
    expect(overlay?.className).toContain('bg-warning/20')
    expect(
      document.querySelector('[data-drive-annotation-thread-id]')
    ).toBeNull()

    await act(async () => {
      document.querySelector('[data-testid="markdown-body"]')?.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          clientX: 96,
          clientY: 128,
        })
      )
    })

    expect(document.body.textContent).toContain('批注')
    expect(document.body.textContent).toContain('1')
    expect(scrollIntoViewMock).not.toHaveBeenCalled()
    expect(scrollContainerScrollToMock).not.toHaveBeenCalled()
  })

  it('remeasures comment overlays after markdown body resize without using window resize listeners', async () => {
    annotationsMock.threads = [thread()]
    const windowAddEventListener = vi.spyOn(window, 'addEventListener')
    renderMarkdown()

    await act(async () => undefined)

    expect(markdownResizeObserver()).not.toBeNull()
    expect(threadOverlay('thread-1')?.getAttribute('style')).toContain(
      'top: 120px'
    )
    expect(threadOverlay('thread-1')?.getAttribute('style')).toContain(
      'left: 80px'
    )

    rangeRects = [domRect({ left: 160, top: 240, width: 90, height: 22 })]
    triggerMarkdownResize()
    triggerMarkdownResize()
    triggerMarkdownResize()

    expect(animationFrameCallbacks).toHaveLength(1)

    await flushAnimationFrames()

    expect(threadOverlay('thread-1')?.getAttribute('style')).toContain(
      'top: 240px'
    )
    expect(threadOverlay('thread-1')?.getAttribute('style')).toContain(
      'left: 160px'
    )
    expect(threadOverlay('thread-1')?.getAttribute('style')).toContain(
      'width: 90px'
    )

    scrollContainerScrollToMock.mockClear()
    await act(async () => {
      document.querySelector('[data-testid="markdown-body"]')?.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          clientX: 180,
          clientY: 250,
        })
      )
    })

    expect(scrollContainerScrollToMock).not.toHaveBeenCalled()
    expect(windowAddEventListener).not.toHaveBeenCalledWith(
      'resize',
      expect.any(Function)
    )

    windowAddEventListener.mockRestore()
  })

  it('keeps nested-list highlights, comment cards, and navigation aligned after list text reflows', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown({
      previewData: preview({
        html: '<ol><li>这是 <strong>重点</strong> 内容<ul><li>一段会在列表缩进后换行的较长文字</li></ul></li></ol>',
      }),
    })

    await act(async () => undefined)

    expect(markdownBody().className).toContain('[&_ol]:pl-6')
    expect(markdownBody().className).toContain('[&_ul]:pl-6')
    expect(threadOverlay('thread-1')?.getAttribute('style')).toContain(
      'top: 120px'
    )
    expect(threadCommentCard('thread-1')?.getAttribute('style')).toContain(
      'top: 80px'
    )

    rangeRects = [domRect({ left: 136, top: 260, width: 120, height: 42 })]
    triggerMarkdownResize()
    await flushAnimationFrames()

    const overlayStyle = threadOverlay('thread-1')?.getAttribute('style') ?? ''
    expect(overlayStyle).toContain('top: 260px')
    expect(overlayStyle).toContain('left: 136px')
    expect(overlayStyle).toContain('height: 42px')
    expect(threadCommentCard('thread-1')?.getAttribute('style')).toContain(
      'top: 220px'
    )

    await click(elementWithText('Comment body'))

    expect(scrollContainerScrollToMock).toHaveBeenCalledWith({
      top: 236,
      behavior: 'smooth',
    })
  })

  it('moves and clips table comment overlays when a rerendered table scrolls horizontally', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown({
      previewData: preview({
        html: '<div data-drive-markdown-table-scroll="true"><table><tbody><tr><td>这是 <strong>重点</strong> 内容</td></tr></tbody></table></div>',
      }),
    })

    await act(async () => undefined)

    const initialTableScroller = document.querySelector<HTMLElement>(
      '[data-drive-markdown-table-scroll="true"]'
    )
    if (!initialTableScroller)
      throw new Error('Missing markdown table scroller')
    const tableScroller = initialTableScroller.cloneNode(true) as HTMLElement
    initialTableScroller.replaceWith(tableScroller)
    vi.spyOn(markdownBody(), 'getBoundingClientRect').mockReturnValue(
      domRect({ left: 0, top: 0, width: 500, height: 500 })
    )
    vi.spyOn(tableScroller, 'getBoundingClientRect').mockReturnValue(
      domRect({ left: 100, top: 80, width: 200, height: 80 })
    )

    rangeRects = [domRect({ left: 50, top: 100, width: 100, height: 20 })]
    await act(async () => {
      tableScroller.dispatchEvent(new Event('scroll'))
    })
    await flushAnimationFrames()

    expect(threadOverlay('thread-1')?.style.left).toBe('100px')
    expect(threadOverlay('thread-1')?.style.width).toBe('50px')

    rangeRects = [domRect({ left: -100, top: 100, width: 60, height: 20 })]
    await act(async () => {
      tableScroller.dispatchEvent(new Event('scroll'))
    })
    await flushAnimationFrames()

    expect(threadOverlay('thread-1')).toBeNull()
    expect(threadCommentCard('thread-1')?.getAttribute('style')).toContain(
      'top:'
    )
  })

  it('does not walk the rendered text once per comment overlay', async () => {
    annotationsMock.threads = [
      thread({ id: 'thread-1', range: { start: 3, end: 5 }, quote: '重点' }),
      thread({ id: 'thread-2', range: { start: 6, end: 8 }, quote: '内容' }),
      thread({ id: 'thread-3', range: { start: 0, end: 2 }, quote: '这是' }),
    ]
    const threadCount = annotationsMock.threads.length
    const createTreeWalker = vi.spyOn(document, 'createTreeWalker')
    renderMarkdown()

    await act(async () => undefined)
    createTreeWalker.mockClear()
    triggerMarkdownResize()

    await flushAnimationFrames()

    expect(createTreeWalker.mock.calls.length).toBeLessThan(threadCount)
  })

  it('translates anchored comments with the document scroller while keeping the rails fixed', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown()

    await act(async () => undefined)

    const layout = document.querySelector<HTMLElement>(
      '[data-testid="markdown-layout"]'
    )
    const documentContent = markdownDocumentScroller()
    const commentShell = commentRailShell()
    const anchorLayer = commentAnchorLayer()

    expect(layout?.className).toContain('overflow-hidden')
    expect(documentContent.className).toContain('overflow-y-auto')
    expect(commentShell?.className).toContain('overflow-hidden')
    expect(anchorLayer?.parentElement?.className).toContain('overflow-hidden')
    expect(anchorLayer?.className).toContain('will-change-transform')
    expect(threadCommentCard('thread-1')?.getAttribute('style')).toContain(
      'top: 80px'
    )
    expect(anchorLayer?.style.transform).toBe('translate3d(0, 0px, 0)')

    documentContent.scrollTop = 50
    await act(async () => {
      documentContent.dispatchEvent(new Event('scroll'))
    })

    expect(animationFrameCallbacks).toHaveLength(1)
    await flushAnimationFrames()
    expect(threadCommentCard('thread-1')?.getAttribute('style')).toContain(
      'top: 80px'
    )
    expect(anchorLayer?.style.transform).toBe('translate3d(0, -50px, 0)')
  })

  it('forwards anchored comment wheel input to the markdown document scroller', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown()
    await act(async () => undefined)
    const scroller = markdownDocumentScroller()
    const commentRegion = document.querySelector<HTMLElement>(
      '[data-markdown-comments-scroll-region="true"]'
    )
    if (!commentRegion) throw new Error('Missing anchored comment region')
    scroller.scrollTop = 10
    animationFrameCallbacks = []
    const wheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: 30,
    })
    Object.defineProperty(wheel, 'deltaY', { configurable: true, value: 30 })

    await act(async () => {
      commentRegion.dispatchEvent(wheel)
    })

    expect(wheel.defaultPrevented).toBe(true)
    expect(scroller.scrollTop).toBe(40)
    expect(animationFrameCallbacks).toHaveLength(1)
    await flushAnimationFrames()
    expect(commentAnchorLayer()?.style.transform).toBe(
      'translate3d(0, -40px, 0)'
    )
  })

  it('adds document bottom compensation when stacked comments extend beyond the markdown content', async () => {
    annotationsMock.threads = [thread()]
    renderMarkdown()

    await act(async () => undefined)

    const compensation = document.querySelector<HTMLElement>(
      '[data-markdown-comment-bottom-compensation="true"]'
    )
    expect(
      Number.parseFloat(compensation?.style.height ?? '0')
    ).toBeGreaterThan(0)
  })

  it('renders the focused thread overlay with a stronger active highlight', async () => {
    annotationsMock.threads = [
      thread({ id: 'thread-1', body: 'First comment' }),
      thread({
        id: 'thread-2',
        body: 'Second comment',
        range: { start: 6, end: 8 },
        quote: '内容',
      }),
    ]
    renderMarkdown()

    await act(async () => undefined)

    expect(threadOverlay('thread-1')?.className).not.toContain('ring-1')
    expect(threadOverlay('thread-2')?.className).not.toContain('ring-1')

    await click(elementWithText('First comment'))

    expect(threadOverlay('thread-1')?.className).toContain('ring-2')
    expect(threadOverlay('thread-1')?.className).toContain('bg-accent/20')
    expect(threadOverlay('thread-1')?.className).toContain('ring-accent')
    expect(threadOverlay('thread-2')?.className).not.toContain('ring-1')
  })

  it('uses the precise overlay rect for focus scrolling across table and inline code ranges', async () => {
    rangeRects = [
      domRect({ left: 20, top: 40, width: 520, height: 96 }),
      domRect({ left: 48, top: 58, width: 120, height: 24 }),
    ]
    annotationsMock.threads = [
      thread({ range: { start: 0, end: 4 }, quote: '重点代码' }),
    ]
    renderMarkdown({
      previewData: preview({
        text: '重点代码',
        html: '<table><tbody><tr><td><strong>重点</strong><code>代码</code></td></tr></tbody></table>',
      }),
    })

    await act(async () => undefined)
    await click(elementWithText('Comment body'))

    expect(scrollIntoViewMock).not.toHaveBeenCalled()
    expect(scrollContainerScrollToMock).toHaveBeenCalledWith({
      top: 34,
      behavior: 'smooth',
    })
  })

  it('filters narrow empty overlay rectangles from cross-structure selections', async () => {
    rangeRects = [
      domRect({ left: 20, top: 40, width: 1, height: 20 }),
      domRect({ left: 32, top: 40, width: 120, height: 20 }),
    ]
    renderMarkdown()
    selectStrongText()

    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })

    expect(
      document.querySelectorAll(
        '[data-drive-annotation-overlay-kind="pending"]'
      )
    ).toHaveLength(1)
  })

  it('drops broad container overlay rectangles when precise text rectangles overlap them', async () => {
    rangeRects = [
      domRect({ left: 20, top: 40, width: 520, height: 96 }),
      domRect({ left: 48, top: 58, width: 120, height: 24 }),
    ]
    renderMarkdown()
    selectStrongText()

    await act(async () => {
      dispatchPointerUpOnMarkdownBody()
    })

    const overlays = document.querySelectorAll<HTMLElement>(
      '[data-drive-annotation-overlay-kind="pending"]'
    )
    expect(overlays).toHaveLength(1)
    expect(overlays[0]?.style.width).toBe('120px')
  })

  it('sorts attached comments by current rendered position', async () => {
    annotationsMock.threads = [
      thread({
        id: 'thread-2',
        body: 'Later comment',
        range: { start: 6, end: 8 },
        quote: '内容',
        createdAt: '2026-06-21T00:00:00.000Z',
      }),
      thread({
        id: 'thread-1',
        body: 'Earlier comment',
        range: { start: 3, end: 5 },
        quote: '重点',
        createdAt: '2026-06-21T00:01:00.000Z',
      }),
    ]
    renderMarkdown()

    await act(async () => undefined)

    const text = document.body.textContent ?? ''
    expect(text.indexOf('Earlier comment')).toBeLessThan(
      text.indexOf('Later comment')
    )
  })

  it('shows orphaned anchor status in the comment rail after resolving current markdown', async () => {
    annotationsMock.threads = [
      thread({
        body: 'Lost comment',
        range: { start: 0, end: 2 },
        quote: '缺失',
      }),
    ]
    renderMarkdown()

    await act(async () => undefined)
    await click(buttonByLabel('查看 1 条未定位评论'))

    expect(elementWithText('Lost comment').textContent).toContain(
      '原文已修改或删除'
    )
    expect(elementWithText('Lost comment').textContent).toContain('缺失')
  })
})

it('preserves an explicitly selected discussion when a slow notification refresh finishes', async () => {
  const oldUrl =
    window.location.pathname + window.location.search + window.location.hash
  history.replaceState(
    null,
    '',
    '/drive/items/item-1#discussion=annotation&threadId=thread-1&commentId=comment-1'
  )
  try {
    annotationsMock.loading = true
    annotationsMock.threads = [
      thread({ id: 'thread-2', body: 'Selected discussion' }),
    ]
    const view = renderMarkdown({ discussion: true })
    await act(async () => undefined)
    await click(elementWithText('Selected discussion'))
    annotationsMock.loading = false
    annotationsMock.threads = [
      thread(),
      thread({ id: 'thread-2', body: 'Selected discussion' }),
    ]
    view.rerender({})
    await act(async () => {
      await new Promise((done) => setTimeout(done, 40))
    })
    expect(
      document.querySelector(
        '[data-markdown-comment-thread-id="thread-2"] [aria-current=true]'
      )
    ).not.toBeNull()
    expect(
      document.querySelector(
        '[data-markdown-comment-thread-id="thread-1"] [aria-current=true]'
      )
    ).toBeNull()
  } finally {
    history.replaceState(null, '', oldUrl)
  }
})

function DiscussionProvider({ children }: { children: ReactNode }) {
  const pending = useDriveDiscussionLocation('item-1')
  return (
    <DriveDiscussionLocationContext value={pending}>
      {children}
    </DriveDiscussionLocationContext>
  )
}

function renderMarkdown({
  discussion = false,
  currentItem = current(),
  previewData = preview(),
  edit = editable(),
  annotationContext = { context: 'owner' as const, itemId: 'item-1' },
  editContext,
}: {
  readonly discussion?: boolean
  readonly currentItem?: ReturnType<typeof current>
  readonly previewData?: ReturnType<typeof preview>
  readonly edit?: ComponentProps<typeof DriveMarkdownRenderer>['edit']
  readonly annotationContext?: ComponentProps<
    typeof DriveMarkdownRenderer
  >['annotationContext']
  readonly editContext?: DriveRendererEditContext
} = {}) {
  host = document.createElement('div')
  host.style.overflow = 'auto'
  Object.defineProperty(host, 'clientHeight', {
    configurable: true,
    value: 100,
  })
  Object.defineProperty(host, 'scrollTo', {
    configurable: true,
    value: vi.fn(function scrollTo(
      this: HTMLDivElement,
      options?: ScrollToOptions
    ) {
      scrollContainerScrollToMock(options)
      if (typeof options?.top === 'number') this.scrollTop = options.top
    }),
  })
  document.body.append(host)
  root = createRoot(host)
  const initialInput = {
    currentItem,
    previewData,
    edit,
    annotationContext,
    editContext,
  }
  const render = (input: typeof initialInput) => {
    const element = (
      <DriveRendererToolbarProvider>
        <ToolbarHost />
        <FilePreviewLayout>
          <DriveMarkdownRenderer
            current={input.currentItem}
            preview={input.previewData}
            edit={input.edit}
            annotationContext={input.annotationContext}
            editContext={input.editContext}
          />
        </FilePreviewLayout>
      </DriveRendererToolbarProvider>
    )
    root?.render(
      discussion ? <DiscussionProvider>{element}</DiscussionProvider> : element
    )
  }
  act(() => {
    render(initialInput)
  })
  configureMarkdownDocumentScroller()
  return {
    rerender: (overrides: Partial<typeof initialInput>) => {
      act(() => {
        render({ ...initialInput, ...overrides })
      })
      configureMarkdownDocumentScroller()
    },
  }
}

function configureMarkdownDocumentScroller() {
  const scroller = document.querySelector<HTMLElement>(
    '[data-testid="markdown-document-scroll"]'
  )
  if (!scroller) return
  scroller.style.overflow = 'auto'
  Object.defineProperty(scroller, 'clientHeight', {
    configurable: true,
    value: 100,
  })
  Object.defineProperty(scroller, 'scrollTo', {
    configurable: true,
    value: vi.fn(function scrollTo(
      this: HTMLElement,
      options?: ScrollToOptions
    ) {
      scrollContainerScrollToMock(options)
      if (typeof options?.top === 'number') this.scrollTop = options.top
    }),
  })
}

function mockCommentComposerRects() {
  const nativeRect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function () {
      if (this.hasAttribute('data-markdown-comment-composer-popover')) {
        return domRect({ width: 288, height: 148 })
      }
      if (this.getAttribute('data-testid') === 'markdown-document-scroll') {
        return domRect({ left: 0, top: 0, width: 800, height: 600 })
      }
      return nativeRect.call(this)
    }
  )
}

function mockImageCommentRects() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function () {
      if (this.hasAttribute('data-markdown-comment-composer-popover')) {
        return domRect({ width: 288, height: 148 })
      }
      if (this.hasAttribute('data-inline-toolbar')) {
        return domRect({ width: 104, height: 32 })
      }
      if (this.hasAttribute('data-drive-markdown-image-id')) {
        return domRect({ left: 100, top: 120, width: 240, height: 180 })
      }
      return domRect({ left: 0, top: 0, width: 800, height: 600 })
    }
  )
}

function mockAdjacentImageCommentRects() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function () {
      if (this.hasAttribute('data-markdown-comment-composer-popover')) {
        return domRect({ width: 288, height: 148 })
      }
      if (this.hasAttribute('data-inline-toolbar')) {
        return domRect({ width: 104, height: 32 })
      }
      if (this.dataset.driveMarkdownImageId === 'mdimg_1') {
        return domRect({ left: 100, top: 120, width: 240, height: 180 })
      }
      if (this.dataset.driveMarkdownImageId === 'mdimg_2') {
        return domRect({ left: 100, top: 300, width: 240, height: 180 })
      }
      return domRect({ left: 0, top: 0, width: 800, height: 600 })
    }
  )
}

function mockInlineToolbarRect() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function () {
      return this.hasAttribute('data-inline-toolbar')
        ? domRect({ width: 104, height: 32 })
        : domRect({ left: 0, top: 0, width: 0, height: 0 })
    }
  )
}

function dispatchPointerUpOnMarkdownBody() {
  document
    .querySelector('[data-testid="markdown-body"]')
    ?.dispatchEvent(new Event('pointerup', { bubbles: true }))
}

function ToolbarHost() {
  const toolbar = useDriveRendererToolbar()
  return (
    <div data-testid='toolbar'>
      {toolbar.items.map((item) => (
        <DrivePreviewToolbarItemView key={item.id} item={item} />
      ))}
    </div>
  )
}

function editable(overrides: Partial<DriveBrowserEditDto> = {}) {
  return {
    canEdit: true,
    editorKind: 'text' as const,
    currentVersionId: 'version-1',
    reason: null,
    ...overrides,
  }
}

function current({
  name = 'notes.md',
  mimeType = 'text/markdown',
}: { readonly name?: string; readonly mimeType?: string | null } = {}) {
  return {
    id: 'item-1',
    name,
    type: 'file',
    size: '12',
    mimeType,
    updatedAt: '2026-06-21T00:00:00.000Z',
    previewKind: 'markdown',
    browserUrl: '/drive/items/item-1',
    downloadUrl: '/drive/items/item-1/download',
  }
}

function preview({
  outline = [],
  html = '<p>这是 <strong>重点</strong> 内容</p>',
  text = '这是 重点 内容',
  relativeImages = [],
  markdownProjection,
}: {
  readonly outline?: DriveMarkdownOutlineItemDto[]
  readonly html?: string
  readonly text?: string
  readonly relativeImages?: readonly {
    readonly src: string
    readonly resolvedUrl: string | null
  }[]
  readonly markdownProjection?: DriveMarkdownProjectionDto
} = {}) {
  return {
    kind: 'markdown' as const,
    text,
    html,
    outline,
    truncated: false,
    imageUrl: null,
    visitUrl: null,
    relativeImages,
    markdownProjection,
  }
}

function outlineItem() {
  return {
    id: 'heading-1',
    text: '标题',
    depth: 1,
    children: [],
  }
}

function thread({
  id = 'thread-1',
  body = 'Comment body',
  range = { start: 3, end: 5 },
  quote = '重点',
  createdAt = '2026-06-21T00:00:00.000Z',
}: {
  readonly id?: string
  readonly body?: string
  readonly range?: { readonly start: number; readonly end: number }
  readonly quote?: string
  readonly createdAt?: string
} = {}) {
  return {
    id,
    itemId: 'item-1',
    baseVersionId: 'version-1',
    targetKind: 'textRange' as const,
    target: {
      schemaVersion: 1 as const,
      kind: 'textRange' as const,
      surface: 'markdownRenderedText' as const,
      range,
      quote: { exact: quote, prefix: '这是 ', suffix: ' 内容' },
    },
    anchorStatus: 'attached' as const,
    author: { id: 'user-1', email: 'user@example.com', handle: null },
    comments: [
      {
        id: `comment-${id}`,
        threadId: id,
        parentCommentId: null,
        body,
        author: { id: 'user-1', email: 'user@example.com', handle: null },
        createdAt: '2026-06-21T00:00:00.000Z',
        updatedAt: '2026-06-21T00:00:00.000Z',
        editedAt: null,
        deletedAt: null,
        deleted: false,
        permissions: { canEdit: true, canDelete: true },
      },
    ],
    createdAt,
    updatedAt: createdAt,
    status: 'open',
    permissions: { canDelete: true, canChangeStatus: true },
  }
}

function imageProjection(): DriveMarkdownProjectionDto {
  return {
    schemaVersion: 1,
    parserVersion: 'test',
    sourceSha256: 'hash',
    blocks: [
      {
        blockId: 'block-image',
        type: 'paragraph',
        parentBlockId: null,
        headingPath: [],
        sourceStart: 0,
        sourceEnd: 24,
        renderedStart: 0,
        renderedEnd: 3,
        textFingerprint: 'hash',
      },
    ],
    segments: [],
    imageAnchorsVersion: 1,
    images: [
      {
        imageId: 'mdimg_1',
        segmentId: 'segment-image',
        blockId: 'block-image',
        imageIndex: 0,
        documentIndex: 0,
        sourceStart: 0,
        sourceEnd: 24,
        renderedStart: 0,
        renderedEnd: 3,
        source: '/files/asset_1',
        resourceKey: 'file:asset_1',
        alt: '示意图',
        title: null,
      },
    ],
  }
}

function adjacentImageProjection(): DriveMarkdownProjectionDto {
  const projection = imageProjection()
  const firstImage = projection.images[0]
  if (!firstImage) throw new Error('Missing base projected image')
  return {
    ...projection,
    images: [
      { ...firstImage, alt: '上图' },
      {
        ...firstImage,
        imageId: 'mdimg_2',
        segmentId: 'segment-image-2',
        imageIndex: 1,
        documentIndex: 1,
        source: '/files/asset_2',
        resourceKey: 'file:asset_2',
        alt: '下图',
      },
    ],
  }
}

function imageThread(
  id = 'thread-image',
  createdAt = '2026-06-21T00:00:00.000Z'
): DriveAnnotationThreadDto {
  return {
    ...thread({ id, createdAt }),
    targetKind: 'image',
    target: {
      schemaVersion: 1,
      kind: 'image',
      surface: 'markdownRenderedImage',
      imageId: 'mdimg_1',
      resourceKey: 'file:asset_1',
      source: { startOffset: 0, endOffset: 24 },
      snapshot: { src: '/files/asset_1', alt: '示意图', title: null },
      blockHint: {
        blockId: 'block-image',
        blockIndex: 0,
        imageIndex: 0,
        headingPath: [],
      },
    },
    anchor: {
      schemaVersion: 2,
      baseVersionId: 'version-1',
      selectors: {
        schemaVersion: 2,
        kind: 'image',
        position: { start: 0, end: 24 },
        semantic: { blockId: 'block-image', imageIndex: 0, headingPath: [] },
        identity: { imageId: 'mdimg_1', resourceKey: 'file:asset_1' },
      },
      positionStatus: 'attached',
      quoteStatus: 'exact',
      resolvedSourceRange: { start: 0, end: 24 },
      resolvedRenderedRange: null,
      confidence: 1,
      lastResolvedVersionId: 'version-1',
    },
  }
}

function createAnnotationsMock() {
  return {
    threads: [] as DriveAnnotationThreadDto[],
    loading: false,
    error: null as string | null,
    refresh: vi.fn(async () => undefined),
    createThread: vi.fn(async () => thread()),
    creatingThread: false,
    reply: vi.fn(async () => undefined),
    replying: false,
    updateComment: vi.fn(async () => undefined),
    updatingComment: false,
    deleteComment: vi.fn(async () => undefined),
    deletingComment: false,
  }
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click()
  })
}

async function openDropdown(element: HTMLElement) {
  await click(element)
}

function buttonWithText(text: string) {
  const button = Array.from(document.querySelectorAll('button')).find(
    (item) => item.textContent?.trim() === text
  )
  if (!button) throw new Error(`Missing button ${text}`)
  return button as HTMLButtonElement
}

function radioMenuItemWithText(text: string) {
  const item = Array.from(
    document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')
  ).find((element) => element.textContent?.trim() === text)
  if (!item) throw new Error(`Missing radio menu item ${text}`)
  return item
}

function queryButtonWithText(text: string) {
  const button = Array.from(document.querySelectorAll('button')).find(
    (item) => item.textContent?.trim() === text
  )
  return button instanceof HTMLButtonElement ? button : null
}

function buttonByLabel(label: string) {
  const button = document.querySelector(`button[aria-label="${label}"]`)
  if (!(button instanceof HTMLButtonElement))
    throw new Error(`Missing button ${label}`)
  return button
}

function dialogCloseButton() {
  const button = document.querySelector('[data-track="image-lightbox-close"]')
  if (!(button instanceof HTMLButtonElement))
    throw new Error('Missing dialog close button')
  return button
}

function toolbarButtonTexts() {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid="toolbar"] button')
  ).map((button) => button.textContent?.trim() ?? '')
}

function selectionAction() {
  return document.querySelector('[data-drive-annotation-selection-action]')
}

function elementWithText(text: string) {
  const element = ['p', 'article', 'section']
    .flatMap((selector) => Array.from(document.querySelectorAll(selector)))
    .find((item) => item.textContent?.includes(text))
  if (!element) throw new Error(`Missing element ${text}`)
  const commentThread = element
    .closest('[data-markdown-comment-thread-id]')
    ?.querySelector('section')
  return (commentThread ?? element) as HTMLElement
}

function commentRailShell() {
  return Array.from(document.querySelectorAll('aside')).find((item) =>
    item.textContent?.includes('Comment body')
  ) as HTMLElement | undefined
}

function commentRailPanelGroup() {
  return commentRailShell()?.closest(
    '[data-markdown-resizable-panel]'
  ) as HTMLElement | null
}

function commentRailPanel() {
  return (
    document.querySelector<HTMLElement>(
      '[data-markdown-comments-rail="true"]'
    ) ?? undefined
  )
}

function commentRailTitle() {
  return (
    document.querySelector<HTMLElement>(
      '[data-markdown-comments-rail="true"] > div'
    ) ?? undefined
  )
}

function commentRailScrollRegion() {
  return (
    document.querySelector<HTMLElement>(
      '[data-markdown-comments-scroll-region="true"]'
    ) ?? undefined
  )
}

function textarea() {
  const element = document.querySelector('textarea')
  if (!element) throw new Error('Missing textarea')
  return element as HTMLTextAreaElement
}

function pendingMarker() {
  return document.querySelector('[data-drive-annotation-pending="true"]')
}

function pendingOverlay() {
  return document.querySelector(
    '[data-drive-annotation-overlay-kind="pending"]'
  )
}

function threadOverlay(threadId: string) {
  return document.querySelector(
    `[data-drive-annotation-overlay-thread-id="${threadId}"]`
  )
}

function threadCommentCard(threadId: string) {
  return document.querySelector<HTMLElement>(
    `[data-markdown-comment-thread-id="${threadId}"]`
  )
}

function commentAnchorLayer() {
  return document.querySelector<HTMLElement>(
    '[data-markdown-comments-anchored-layer="true"]'
  )
}

function markdownDocumentScroller() {
  const element = document.querySelector<HTMLElement>(
    '[data-testid="markdown-document-scroll"]'
  )
  if (!element) throw new Error('Missing markdown document scroller')
  return element
}

function markdownBody() {
  const element = document.querySelector<HTMLElement>(
    '[data-testid="markdown-body"]'
  )
  if (!element) throw new Error('Missing markdown body')
  return element
}

function triggerMarkdownResize() {
  const observer = markdownResizeObserver()
  if (!observer) throw new Error('Missing ResizeObserver')
  observer.callback([], observer as unknown as ResizeObserver)
}

function triggerAllResizeObservers() {
  for (const observer of resizeObservers)
    observer.callback([], observer as unknown as ResizeObserver)
}

async function setPreviewWidth(width: number) {
  const observer = previewLayoutResizeObserver()
  if (!observer) throw new Error('Missing preview layout ResizeObserver')
  await act(async () => {
    observer.callback(
      [
        {
          contentRect: domRect({ left: 0, top: 0, width, height: 844 }),
        } as ResizeObserverEntry,
      ],
      observer as unknown as ResizeObserver
    )
  })
}

function markdownResizeObserver() {
  const body = document.querySelector('[data-testid="markdown-body"]')
  return (
    resizeObservers.find((observer) =>
      body ? observer.observedElements.includes(body) : false
    ) ?? null
  )
}

function previewLayoutResizeObserver() {
  const layout = document.querySelector('[data-file-preview-layout]')
  return (
    resizeObservers.find((observer) =>
      layout ? observer.observedElements.includes(layout) : false
    ) ?? null
  )
}

async function flushAnimationFrames() {
  await act(async () => {
    while (animationFrameCallbacks.length > 0) {
      const callbacks = animationFrameCallbacks
      animationFrameCallbacks = []
      callbacks.forEach((item) => item.callback(performance.now()))
    }
  })
}

function domRect({
  left = 80,
  top = 120,
  width = 48,
  height = 20,
}: {
  readonly left?: number
  readonly top?: number
  readonly width?: number
  readonly height?: number
} = {}): DOMRect {
  return {
    x: left,
    y: top,
    width,
    height,
    top,
    right: left + width,
    bottom: top + height,
    left,
    toJSON: () => ({}),
  } as DOMRect
}

function mediaQuery(query: string, matches: boolean): MediaQueryList {
  return {
    matches,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }
}

function selectStrongText() {
  const strongText = document.querySelector('strong')?.firstChild
  if (!strongText) throw new Error('missing strong text')
  const range = document.createRange()
  range.setStart(strongText, 0)
  range.setEnd(strongText, 2)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

type TestResizeObserver = {
  readonly callback: ResizeObserverCallback
  readonly observe: ReturnType<typeof vi.fn>
  readonly disconnect: ReturnType<typeof vi.fn>
  readonly observedElements: Element[]
}

async function inputValue(element: HTMLTextAreaElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value'
    )?.set
    setter?.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function keyDown(element: HTMLElement, init: KeyboardEventInit) {
  await act(async () => {
    element.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    )
  })
}
