// @vitest-environment jsdom

import { act, StrictMode, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  DriveAnnotationThreadDto,
  DriveBrowserEditDto,
  DriveBrowserItemDto,
  DriveBrowserPreviewDto,
  DriveBrowserSnapshotDto,
  DriveHostedDocumentImageDto,
} from '@synapse/shared'
import { ApiError, driveBrowserApi } from '@/lib/api'
import type { DriveRendererEditContext } from '../drive-renderer-shell'
import { DrivePreviewToolbarItemView } from '../drive-preview-header'
import {
  DriveRendererToolbarProvider,
  useDriveRendererToolbar,
} from '../drive-renderer-toolbar-context'
import { DriveTipTapRenderer } from './tiptap-renderer'

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const layoutModeMock = vi.hoisted(() => ({
  value: 'regular' as 'regular' | 'compact',
}))

const annotationsMock = vi.hoisted(() => ({
  input: undefined as unknown,
  threads: [] as DriveAnnotationThreadDto[],
  loading: false,
  error: null as string | null,
  refresh: vi.fn(async () => undefined),
  createThread: vi.fn(),
  creatingThread: false,
  reply: vi.fn(async () => undefined),
  replying: false,
  updateComment: vi.fn(async () => undefined),
  updatingComment: false,
  deleteComment: vi.fn(async () => undefined),
  deletingComment: false,
  updateThreadStatus: vi.fn(async () => undefined),
}))

const commentsHookSpy = vi.hoisted(() => ({
  renderCount: 0,
  lastArgs: null as Record<string, unknown> | null,
  lastController: null as {
    readonly sourceMode: boolean
    readonly setCodeBlockTextReader: (reader: unknown) => void
  } | null,
  capturedReaders: [] as unknown[],
}))

const codecSpy = vi.hoisted(() => ({
  serializeCount: 0,
}))

vi.mock('../../use-drive-annotations', () => ({
  useDriveAnnotations: (input: unknown) => {
    annotationsMock.input = input
    return annotationsMock
  },
}))

vi.mock('../../use-drive-messages', () => ({
  useDriveMessages: () => ({
    messages: [],
    canPost: false,
    loading: false,
    refreshing: false,
    error: null,
    refresh: vi.fn(async () => undefined),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    reply: vi.fn(),
    updateComment: vi.fn(),
    deleteComment: vi.fn(),
  }),
}))

vi.mock('../../drive-messages-section', async () => {
  const React = await vi.importActual<typeof import('react')>('react')
  return {
    DriveMessagesSection: ({
      sectionRef,
    }: {
      readonly sectionRef: React.Ref<HTMLElement>
    }) =>
      React.createElement('section', {
        ref: sectionRef,
        'data-drive-messages-section': 'true',
      }),
  }
})

vi.mock('@/features/file-browser/preview/file-preview-layout', () => ({
  useFilePreviewLayoutMode: () => layoutModeMock.value,
}))

vi.mock('../markdown-mermaid-renderer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../markdown-mermaid-renderer')>()
  return {
    ...actual,
    renderDriveMermaidSvg: vi.fn(async ({ source }: { readonly source: string }) => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      svg.setAttribute('role', 'img')
      svg.setAttribute('aria-label', '流程图')
      const text = document.createElementNS('http://www.w3.org/2000/svg', 'text')
      text.textContent = source
      svg.appendChild(text)
      return svg
    }),
  }
})

vi.mock('./tiptap-markdown-codec', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./tiptap-markdown-codec')>()
  return {
    ...actual,
    serializeTipTapDocToMarkdown: (
      ...args: Parameters<typeof actual.serializeTipTapDocToMarkdown>
    ) => {
      codecSpy.serializeCount += 1
      return actual.serializeTipTapDocToMarkdown(...args)
    },
  }
})

vi.mock('../drive-document-editor-comments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../drive-document-editor-comments')>()
  return {
    ...actual,
    useDriveDocumentEditorComments: (args: Parameters<typeof actual.useDriveDocumentEditorComments>[0]) => {
      commentsHookSpy.renderCount += 1
      commentsHookSpy.lastArgs = args as unknown as Record<string, unknown>
      const controller = actual.useDriveDocumentEditorComments(args)
      const originalSetter = controller.setCodeBlockTextReader
      const wrappedSetter = (reader: Parameters<typeof originalSetter>[0]) => {
        commentsHookSpy.capturedReaders.push(reader)
        originalSetter(reader)
      }
      const wrappedController = {
        ...controller,
        setCodeBlockTextReader: wrappedSetter,
      }
      commentsHookSpy.lastController = wrappedController
      return wrappedController
    },
  }
})

class TestResizeObserver implements ResizeObserver {
  observe = () => undefined
  unobserve = () => undefined
  disconnect = () => undefined
}

vi.stubGlobal('ResizeObserver', TestResizeObserver)

Object.defineProperty(Range.prototype, 'getClientRects', {
  configurable: true,
  value: () => [],
})

Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
  configurable: true,
  value: () => ({
    x: 0,
    y: 0,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    width: 0,
    height: 0,
    toJSON: () => ({}),
  }),
})

let host: HTMLDivElement | null = null
let root: Root | null = null

beforeEach(() => {
  annotationsMock.threads = []
  annotationsMock.input = undefined
  annotationsMock.loading = false
  annotationsMock.error = null
  layoutModeMock.value = 'regular'
  commentsHookSpy.renderCount = 0
  commentsHookSpy.lastArgs = null
  commentsHookSpy.lastController = null
  commentsHookSpy.capturedReaders = []
  codecSpy.serializeCount = 0
})

afterEach(async () => {
  if (root) {
    act(() => {
      root?.unmount()
    })
  }
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  })
  host?.remove()
  root = null
  host = null
  document.body.innerHTML = ''
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

describe('DriveTipTapRenderer', () => {
  it('renders without false dirty state, isolates from mdxeditor, and handles read-only and login_required', async () => {
    renderRenderer({
      preview: {
        ...basePreview(),
        text: '# 标题\n\n返回 List<OrderDTO>。\n\n* 列表项',
      },
      edit: editable(),
    })

    await flushOutlineFrame()

    expect(document.querySelector('[data-drive-tiptap-renderer="true"]')).not.toBeNull()
    expect(document.querySelector('.drive-tiptap-content')).not.toBeNull()
    expect(document.querySelector('[data-drive-mdxeditor-renderer]')).toBeNull()
    expect(document.querySelector('.drive-mdxeditor-content')).toBeNull()
    expect(toolbarHost()?.dataset.unsaved).toBe('false')
    expect(document.body.textContent).toContain('已同步')
    expect(document.body.textContent).not.toContain('未保存')
    expect(buttonWithText('保存').disabled).toBe(true)

    // Read-only mode
    act(() => {
      root?.unmount()
    })
    host?.remove()
    renderRenderer({ edit: null })
    await flushOutlineFrame()

    expect(document.body.textContent).toContain('只读')
    expect(buttonWithTextOrNull('保存')).toBeNull()
    expect(
      document.querySelector('.drive-tiptap-content')?.getAttribute('contenteditable'),
    ).toBe('false')

    // login_required mode
    act(() => {
      root?.unmount()
    })
    host?.remove()
    renderRenderer({
      edit: {
        canEdit: false,
        editorKind: null,
        currentVersionId: null,
        reason: 'login_required',
      },
    })
    await flushOutlineFrame()

    const loginLink = anchorWithText('登录后编辑')
    expect(loginLink.getAttribute('href')).toBeTruthy()
  })

  it('tracks dirty edits, calls saveText({ text, baseVersionId }), and handles 409 conflict recovery', async () => {
    const saveText = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('文件已有新内容', 409))
      .mockResolvedValueOnce({} as never)
    const reload = vi.fn(async () =>
      baseSnapshot({ preview: { ...basePreview(), text: '# Server Fresh' } }),
    )
    const editContext = createEditContext({ saveText, reload })

    renderRenderer({
      preview: {
        ...basePreview(),
        text: '---\ntitle: Demo\n---\n\n* 原列表\n\n待改段落',
      },
      edit: editable(),
      editContext,
    })

    await flushOutlineFrame()

    // Edit via source mode or editor content; test rich-text edit via editor DOM/transaction
    // First switch to source and edit, or directly edit inside rich-text content
    await click(buttonWithText('源码'))
    await inputSourceValue('# Next\n\n* 原列表\n\n已改段落')
    await click(buttonWithText('富文本'))

    expect(toolbarHost()?.dataset.unsaved).toBe('true')
    expect(document.body.textContent).toContain('未保存')
    expect(buttonWithText('保存').disabled).toBe(false)

    // 409 conflict opens recovery dialog and keeps local draft
    await click(buttonWithText('保存'))
    expect(saveText).toHaveBeenCalledWith({
      text: '# Next\n\n* 原列表\n\n已改段落',
      baseVersionId: 'version-1',
    })
    expect(document.body.textContent).toContain('文件已有新内容')
    expect(toolbarHost()?.dataset.unsaved).toBe('true')

    // Close conflict dialog and retry save -> succeeds
    await click(buttonWithText('取消'))
    await click(buttonWithText('保存'))
    expect(saveText).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('已同步')
    expect(toolbarHost()?.dataset.unsaved).toBe('false')
  })

  it('Review Focus #2: keeps dirty === false across read-only source toggle and preserves dirty === true + draft after source edit', async () => {
    const editContext = createEditContext()
    const initialMarkdown = '# 原标题\n\n* 保持星号列表'

    renderRenderer({
      preview: { ...basePreview(), text: initialMarkdown },
      edit: editable(),
      editContext,
    })

    await flushOutlineFrame()
    expect(toolbarHost()?.dataset.unsaved).toBe('false')
    expect(buttonWithText('保存').disabled).toBe(true)

    // Toggle to source mode without editing
    await click(buttonWithText('源码'))
    expect(commentsHookSpy.lastArgs?.sourceMode).toBe(true)
    expect(buttonWithTextOrNull('目录')).toBeNull()
    expect(sourceTextarea().value).toBe(initialMarkdown)
    expect(toolbarHost()?.dataset.unsaved).toBe('false')

    // Toggle back to rich-text without editing -> MUST stay dirty === false
    await click(buttonWithText('富文本'))
    await flushOutlineFrame()
    expect(commentsHookSpy.lastArgs?.sourceMode).toBe(false)
    expect(toolbarHost()?.dataset.unsaved).toBe('false')
    expect(document.body.textContent).toContain('已同步')
    expect(buttonWithText('保存').disabled).toBe(true)

    // Now switch to source mode, edit, and switch back to rich-text
    await click(buttonWithText('源码'))
    await inputSourceValue('# 源码修改标题\n\n正文新段落')
    expect(toolbarHost()?.dataset.unsaved).toBe('true')

    await click(buttonWithText('富文本'))
    await flushOutlineFrame()
    expect(toolbarHost()?.dataset.unsaved).toBe('true')
    expect(document.body.textContent).toContain('未保存')
    expect(buttonWithText('保存').disabled).toBe(false)
    expect(document.querySelector('.drive-tiptap-content h1')?.textContent).toBe('源码修改标题')
    expect(document.querySelector('.drive-tiptap-content')?.textContent).toContain('正文新段落')

    await click(buttonWithText('保存'))
    expect(editContext.saveText).toHaveBeenCalledWith({
      text: '# 源码修改标题\n\n正文新段落',
      baseVersionId: 'version-1',
    })
  })

  it('inserts toolbar-selected images and disables save while uploading', async () => {
    let resolveUpload!: (dto: DriveHostedDocumentImageDto) => void
    const uploadPromise = new Promise<DriveHostedDocumentImageDto>((resolve) => {
      resolveUpload = resolve
    })
    const uploadSpy = vi
      .spyOn(driveBrowserApi, 'uploadHostedDocumentImage')
      .mockReturnValue(uploadPromise)
    const editContext = createEditContext()

    renderRenderer({ edit: editable(), editContext })
    await flushOutlineFrame()

    await selectImage(new File(['img'], 'chart.png', { type: 'image/png' }))

    expect(uploadSpy).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('上传中')
    expect(buttonWithText('保存').disabled).toBe(true)

    // Cmd+S must not fire save while image upload is in flight
    await pressKey(rendererRoot(), { key: 's', metaKey: true })
    expect(editContext.saveText).not.toHaveBeenCalled()

    await act(async () => {
      resolveUpload(createHostedImage({ url: '/object/img_toolbar_1' }))
      await uploadPromise
      await Promise.resolve()
    })

    expect(toolbarHost()?.dataset.unsaved).toBe('true')
    expect(buttonWithText('保存').disabled).toBe(false)
    const img = document.querySelector('.drive-tiptap-content img[src="/object/img_toolbar_1"]')
    expect(img).not.toBeNull()

    await click(buttonWithText('保存'))
    expect(editContext.saveText).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining('/object/img_toolbar_1'),
        baseVersionId: 'version-1',
      }),
    )
  })

  it('registers tiptap-outline/tiptap-comments/tiptap-messages under group "文档导航" and passes contentRootSelector ".drive-tiptap-content"', async () => {
    annotationsMock.threads = [commentThread()]
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView

    renderRenderer({
      preview: { ...basePreview(), text: '# 一级标题\n\n## 二级标题\n\nNotes' },
      edit: editable(),
      annotationContext: { context: 'owner', itemId: 'file' },
    })

    await flushOutlineFrame()

    expect(commentsHookSpy.lastArgs?.contentRootSelector).toBe('.drive-tiptap-content')
    expect(document.querySelector('[data-drive-tiptap-layout="true"]')).not.toBeNull()
    expect(document.querySelector('[data-drive-tiptap-scroll="true"]')).not.toBeNull()
    expect(document.querySelector('[data-drive-tiptap-content-host="true"]')).not.toBeNull()
    expect(document.querySelector('[data-tiptap-resizable-panel="outline"]')).not.toBeNull()
    expect(document.querySelector('[data-tiptap-resizable-panel="comments"]')).not.toBeNull()

    const toolbarData = toolbarHost()?.dataset.itemsJson
    expect(toolbarData).toBeTruthy()
    const items = JSON.parse(toolbarData!) as readonly {
      readonly id: string
      readonly group?: string
      readonly label: string
    }[]
    const navItems = items.filter((item) => item.group === '文档导航')
    expect(navItems.map((item) => item.id)).toEqual([
      'tiptap-outline',
      'tiptap-comments',
      'tiptap-messages',
    ])
    expect(navItems.map((item) => item.label)).toEqual(['目录', '批注 1', '留言 0'])

    await click(buttonWithText('留言 0'))
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'instant' })
  })

  it('opens contextual table toolbar inside tables and renders inside StrictMode cleanly', async () => {
    renderRenderer({
      preview: {
        ...basePreview(),
        text: '| Col1 | Col2 |\n| --- | --- |\n| A | B |',
      },
      edit: editable(),
      strict: true,
    })

    await flushOutlineFrame()

    // Focus inside the table cell
    const firstCell = document.querySelector<HTMLElement>('.drive-tiptap-content th')
    expect(firstCell).not.toBeNull()
    await act(async () => {
      firstCell!.click()
      const range = document.createRange()
      range.selectNodeContents(firstCell!)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      await Promise.resolve()
    })

    expect(document.querySelector('[data-drive-tiptap-table-toolbar="true"]')).not.toBeNull()
    expect(buttonWithTextOrNull('下方插行')).not.toBeNull()
    expect(buttonWithTextOrNull('删除表格')).not.toBeNull()
  })

  it('opens the HeroUI link edit modal and inserts a link with secondary inputs', async () => {
    const editContext = createEditContext()
    renderRenderer({
      preview: { ...basePreview(), text: 'Hello' },
      edit: editable(),
      editContext,
    })
    await flushOutlineFrame()

    await click(buttonWithText('链接'))
    expect(document.body.textContent).toContain('编辑链接')

    const hrefInput = document.querySelector<HTMLInputElement>('input[placeholder="https://example.com"]')
    const textInput = document.querySelector<HTMLInputElement>('input[placeholder="留空则使用链接地址"]')
    expect(hrefInput).not.toBeNull()
    expect(textInput).not.toBeNull()
    expect(hrefInput?.className).toContain('input--secondary')
    expect(textInput?.className).toContain('input--secondary')

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(hrefInput, 'https://synapse.example.com')
      hrefInput!.dispatchEvent(new Event('input', { bubbles: true }))
      hrefInput!.dispatchEvent(new Event('change', { bubbles: true }))
      setter?.call(textInput, '官网')
      textInput!.dispatchEvent(new Event('input', { bubbles: true }))
      textInput!.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })

    await click(buttonWithText('确定'))
    const insertedAnchor = document.querySelector('.drive-tiptap-content a[href="https://synapse.example.com"]')
    expect(insertedAnchor?.textContent).toBe('官网')
    expect(toolbarHost()?.dataset.unsaved).toBe('true')
  })

  it('registers codeBlockTextReader that omits non-Mermaid code blocks and includes active Mermaid SVG previews', async () => {
    renderRenderer({
      preview: {
        ...basePreview(),
        text: '```ts\nconst a = 1\n```\n\n```mermaid\ngraph TD\n  A-->B\n```',
      },
      edit: editable(),
      annotationContext: { context: 'owner', itemId: 'file' },
    })
    await flushOutlineFrame()
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    })

    const latestReader = commentsHookSpy.capturedReaders.at(-1) as
      | (() => ReadonlyMap<HTMLElement, string>)
      | undefined
    expect(typeof latestReader).toBe('function')
    const previewMap = latestReader!()
    const codeBlocks = document.querySelectorAll('[data-drive-code-block="true"]')
    expect(codeBlocks).toHaveLength(2)
    const tsBlock = codeBlocks[0] as HTMLElement
    const mermaidBlock = codeBlocks[1] as HTMLElement
    expect(previewMap.has(tsBlock)).toBe(false)
    expect(previewMap.has(mermaidBlock)).toBe(true)
    expect(previewMap.get(mermaidBlock)).toContain('graph TD')

    // Toggle Mermaid block to source mode -> must unregister from codeBlockTextReader
    const toggleBtn = Array.from(mermaidBlock.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('编辑源码'),
    )
    expect(toggleBtn).toBeDefined()
    await click(toggleBtn!)
    await flushOutlineFrame()
    expect(latestReader!().has(mermaidBlock)).toBe(false)
  })

  it('asks before reloading dirty changes, resets after confirmation, and syncs on external file switch', async () => {
    const reload = vi.fn(async () =>
      baseSnapshot({ preview: { ...basePreview(), text: '# Reloaded' } }),
    )
    const editContext = createEditContext({ reload })
    const { rerender } = renderRenderer({
      preview: { ...basePreview(), text: '# Initial' },
      edit: editable(),
      editContext,
    })
    await flushOutlineFrame()

    // Direct rich-text edit via toolbar heading toggle
    await click(buttonWithText('加粗'))
    await click(buttonWithText('源码'))
    await inputSourceValue('# Dirty Draft')
    await click(buttonWithText('富文本'))
    expect(toolbarHost()?.dataset.unsaved).toBe('true')

    await click(buttonWithText('重新加载'))
    expect(reload).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('放弃本地修改？')

    await click(buttonWithText('放弃并重新加载'))
    expect(reload).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.drive-tiptap-content h1')?.textContent).toBe('Reloaded')
    expect(toolbarHost()?.dataset.unsaved).toBe('false')

    rerender({
      current: { ...baseCurrent(), id: 'file-2', name: 'other.md' },
      preview: { ...basePreview(), text: '# Switched File' },
      edit: { ...editable(), currentVersionId: 'version-2' },
    })
    await flushOutlineFrame()
    expect(document.querySelector('.drive-tiptap-content h1')?.textContent).toBe('Switched File')
    expect(toolbarHost()?.dataset.unsaved).toBe('false')
  })

  it('preserves untouched blocks byte-for-byte when saving a direct rich-text toolbar formatting edit', async () => {
    const saveText = vi.fn(async () => ({} as never))
    const editContext = createEditContext({ saveText })
    renderRenderer({
      preview: {
        ...basePreview(),
        text: '---\nauthor: team\n---\n\n首段文字\n\n* 保持星号列表',
      },
      edit: editable(),
      editContext,
    })
    await flushOutlineFrame()

    // Select first editable paragraph ("首段文字") and toggle bold via toolbar
    const contentRoot = document.querySelector<HTMLElement>('.drive-tiptap-content')!
    const paragraph = Array.from(contentRoot.querySelectorAll('p')).find((el) =>
      el.textContent?.includes('首段文字'),
    )
    expect(paragraph).toBeDefined()
    await act(async () => {
      contentRoot.focus()
      const range = document.createRange()
      range.selectNodeContents(paragraph!)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      await Promise.resolve()
    })
    await click(buttonWithText('加粗'))

    expect(toolbarHost()?.dataset.unsaved).toBe('true')
    await click(buttonWithText('保存'))
    expect(saveText).toHaveBeenCalledTimes(1)
    const savedPayload = saveText.mock.calls[0]?.[0] as { readonly text: string }
    expect(savedPayload.text).toContain('---\nauthor: team\n---')
    expect(savedPayload.text).toContain('* 保持星号列表')
    expect(savedPayload.text).toContain('**首段文字**')
  })

  it('syncs rich-text view and __sourceMeta when saving directly in source mode before toggling back', async () => {
    const saveText = vi.fn(async () => ({} as never))
    const editContext = createEditContext({ saveText })
    renderRenderer({
      preview: {
        ...basePreview(),
        text: '# 原标题\n\n* 原星号项\n\n原段落',
      },
      edit: editable(),
      editContext,
    })
    await flushOutlineFrame()

    await click(buttonWithText('源码'))
    await inputSourceValue('# 源码保存标题\n\n* 原星号项\n\n源码保存段落')
    await click(buttonWithText('保存'))

    expect(saveText).toHaveBeenCalledWith({
      text: '# 源码保存标题\n\n* 原星号项\n\n源码保存段落',
      baseVersionId: 'version-1',
    })
    expect(toolbarHost()?.dataset.unsaved).toBe('false')
    expect(document.body.textContent).toContain('已同步')

    // Switch back to rich-text: MUST display the saved content, keep dirty === false, and preserve untouched blocks on later edits
    await click(buttonWithText('富文本'))
    await flushOutlineFrame()

    expect(document.querySelector('.drive-tiptap-content h1')?.textContent).toBe('源码保存标题')
    expect(document.querySelector('.drive-tiptap-content')?.textContent).toContain('源码保存段落')
    expect(toolbarHost()?.dataset.unsaved).toBe('false')
    expect(buttonWithText('保存').disabled).toBe(true)

    const contentRoot = document.querySelector<HTMLElement>('.drive-tiptap-content')!
    const paragraph = Array.from(contentRoot.querySelectorAll('p')).find((el) =>
      el.textContent?.includes('源码保存段落'),
    )
    expect(paragraph).toBeDefined()
    await act(async () => {
      contentRoot.focus()
      const range = document.createRange()
      range.selectNodeContents(paragraph!)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      await Promise.resolve()
    })
    await click(buttonWithText('加粗'))
    await click(buttonWithText('保存'))

    expect(saveText).toHaveBeenCalledTimes(2)
    const secondSaved = saveText.mock.calls[1]?.[0] as { readonly text: string }
    expect(secondSaved.text).toContain('# 源码保存标题')
    expect(secondSaved.text).toContain('* 原星号项')
    expect(secondSaved.text).toContain('**源码保存段落**')
  })

  it('does not leak stale paste upload errors or images after switching documents', async () => {
    let resolveUpload!: (dto: DriveHostedDocumentImageDto) => void
    let rejectUpload!: (err: Error) => void
    const firstPromise = new Promise<DriveHostedDocumentImageDto>((resolve) => {
      resolveUpload = resolve
    })
    const secondPromise = new Promise<DriveHostedDocumentImageDto>((_resolve, reject) => {
      rejectUpload = reject
    })
    const uploadSpy = vi
      .spyOn(driveBrowserApi, 'uploadHostedDocumentImage')
      .mockReturnValueOnce(firstPromise)
      .mockReturnValueOnce(secondPromise)

    const { rerender } = renderRenderer({
      current: { ...baseCurrent(), id: 'doc-1', name: 'doc1.md' },
      preview: { ...basePreview(), text: '# Doc 1' },
      edit: { ...editable(), currentVersionId: 'v1' },
    })
    await flushOutlineFrame()

    // Paste image on doc-1 (pure image paste)
    const imageFile = new File(['png'], 'stale.png', { type: 'image/png' })
    await act(async () => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        configurable: true,
        value: {
          getData: () => '',
          items: [{ type: 'image/png', kind: 'file', getAsFile: () => imageFile }],
          files: [imageFile],
        },
      })
      document.querySelector('.drive-tiptap-content')?.dispatchEvent(event)
      await Promise.resolve()
    })
    expect(uploadSpy).toHaveBeenCalledTimes(1)

    // Switch to doc-2 before first upload resolves
    rerender({
      current: { ...baseCurrent(), id: 'doc-2', name: 'doc2.md' },
      preview: { ...basePreview(), text: '# Doc 2' },
      edit: { ...editable(), currentVersionId: 'v2' },
      imageUploadContext: { kind: 'owner', itemId: 'doc-2' },
    })
    await flushOutlineFrame()

    await act(async () => {
      resolveUpload(createHostedImage({ url: '/object/stale_doc1_img' }))
      await firstPromise.catch(() => undefined)
      await Promise.resolve()
      await Promise.resolve()
    })

    // No error banner ('图片上传已失效。') and no stale image on doc-2
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(document.querySelector('.drive-tiptap-content img[src="/object/stale_doc1_img"]')).toBeNull()

    // Also verify stale rejection on doc-2 after switching to doc-3
    const imageFile2 = new File(['png2'], 'stale2.png', { type: 'image/png' })
    await act(async () => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        configurable: true,
        value: {
          getData: () => '',
          items: [{ type: 'image/png', kind: 'file', getAsFile: () => imageFile2 }],
          files: [imageFile2],
        },
      })
      document.querySelector('.drive-tiptap-content')?.dispatchEvent(event)
      await Promise.resolve()
    })
    expect(uploadSpy).toHaveBeenCalledTimes(2)

    rerender({
      current: { ...baseCurrent(), id: 'doc-3', name: 'doc3.md' },
      preview: { ...basePreview(), text: '# Doc 3' },
      edit: { ...editable(), currentVersionId: 'v3' },
      imageUploadContext: { kind: 'owner', itemId: 'doc-3' },
    })
    await flushOutlineFrame()

    await act(async () => {
      rejectUpload(new Error('旧文档网络失败'))
      await secondPromise.catch(() => undefined)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(document.querySelector('[role="alert"]')).toBeNull()
  })

  it('updates or removes in-flight data:image placeholder tokens in source mode even after manual source edits', async () => {
    let resolveUpload!: (dto: DriveHostedDocumentImageDto) => void
    let rejectUpload!: (err: Error) => void
    const firstPromise = new Promise<DriveHostedDocumentImageDto>((resolve) => {
      resolveUpload = resolve
    })
    const secondPromise = new Promise<DriveHostedDocumentImageDto>((_resolve, reject) => {
      rejectUpload = reject
    })
    vi.spyOn(driveBrowserApi, 'uploadHostedDocumentImage')
      .mockReturnValueOnce(firstPromise)
      .mockReturnValueOnce(secondPromise)

    const saveText = vi.fn(async () => ({} as never))
    const editContext = createEditContext({ saveText })
    renderRenderer({
      preview: { ...basePreview(), text: '# 标题' },
      edit: editable(),
      editContext,
    })
    await flushOutlineFrame()

    const base64Png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    await act(async () => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        configurable: true,
        value: {
          getData: (type: string) =>
            type === 'text/html'
              ? `<p>原文</p><p><img src="data:image/png;base64,${base64Png}" alt="内嵌图"></p>`
              : '',
          items: [{ type: 'text/html', kind: 'string', getAsFile: () => null }],
          files: [],
        },
      })
      document.querySelector('.drive-tiptap-content')?.dispatchEvent(event)
      await Promise.resolve()
    })

    // Switch to source mode and edit text BEFORE upload resolves
    await click(buttonWithText('源码'))
    expect(sourceTextarea().value).toContain('urn:drive-image-upload:')
    await inputSourceValue(sourceTextarea().value.replace('原文', '源码手动改写'))

    await act(async () => {
      resolveUpload(createHostedImage({ url: '/object/img_in_source_ok' }))
      await firstPromise
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(sourceTextarea().value).toContain('源码手动改写')
    expect(sourceTextarea().value).toContain('/object/img_in_source_ok')
    expect(sourceTextarea().value).not.toContain('urn:drive-image-upload:')

    // Now test failure while editing in source mode
    await click(buttonWithText('富文本'))
    await act(async () => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        configurable: true,
        value: {
          getData: (type: string) =>
            type === 'text/html'
              ? `<p>待失败</p><p><img src="data:image/png;base64,${base64Png}" alt="失败图"></p>`
              : '',
          items: [{ type: 'text/html', kind: 'string', getAsFile: () => null }],
          files: [],
        },
      })
      document.querySelector('.drive-tiptap-content')?.dispatchEvent(event)
      await Promise.resolve()
    })

    await click(buttonWithText('源码'))
    expect(sourceTextarea().value).toContain('urn:drive-image-upload:')
    await inputSourceValue(sourceTextarea().value.replace('待失败', '失败时保留手动修改'))

    await act(async () => {
      rejectUpload(new Error('上传超时'))
      await secondPromise.catch(() => undefined)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(sourceTextarea().value).toContain('失败时保留手动修改')
    expect(sourceTextarea().value).not.toContain('urn:drive-image-upload:')
    expect(sourceTextarea().value).not.toContain('失败图')
  })

  it('resets ProseMirror undo history on reload, document switch, source-mode save sync, and source-to-rich-text re-parse', async () => {
    const reload = vi.fn(async () =>
      baseSnapshot({ preview: { ...basePreview(), text: '# Reloaded Fresh' } }),
    )
    const saveText = vi.fn(async () => ({} as never))
    const editContext = createEditContext({ reload, saveText })
    const { rerender } = renderRenderer({
      preview: { ...basePreview(), text: '初始段落' },
      edit: editable(),
      editContext,
    })
    await flushOutlineFrame()

    // 1. Make rich-text edit -> canUndo becomes true, then reload -> undo must be cleared
    await selectParagraphText('初始段落')
    await click(buttonWithText('加粗'))
    expect(buttonWithText('撤销').disabled).toBe(false)

    await click(buttonWithText('重新加载'))
    await click(buttonWithText('放弃并重新加载'))
    await flushOutlineFrame()

    expect(buttonWithText('撤销').disabled).toBe(true)
    await pressUndoKeys(document.querySelector('.drive-tiptap-content')!)
    expect(document.querySelector('.drive-tiptap-content h1')?.textContent).toBe('Reloaded Fresh')
    expect(toolbarHost()?.dataset.unsaved).toBe('false')

    // 2. Make rich-text edit, then switch documents -> undo must be cleared
    await selectParagraphText('Reloaded Fresh', 'h1')
    await click(buttonWithText('斜体'))
    expect(buttonWithText('撤销').disabled).toBe(false)

    rerender({
      current: { ...baseCurrent(), id: 'file-next', name: 'next.md' },
      preview: { ...basePreview(), text: '# Next Document' },
      edit: { ...editable(), currentVersionId: 'version-2' },
    })
    await flushOutlineFrame()

    expect(buttonWithText('撤销').disabled).toBe(true)
    await pressUndoKeys(document.querySelector('.drive-tiptap-content')!)
    expect(document.querySelector('.drive-tiptap-content h1')?.textContent).toBe('Next Document')
    expect(toolbarHost()?.dataset.unsaved).toBe('false')

    // 3. Rich-text edit -> source edit -> save in source mode -> back to rich-text -> undo must be cleared
    await selectParagraphText('Next Document', 'h1')
    await click(buttonWithText('加粗'))
    expect(buttonWithText('撤销').disabled).toBe(false)

    await click(buttonWithText('源码'))
    await inputSourceValue('# Saved Source Content')
    await click(buttonWithText('保存'))
    await click(buttonWithText('富文本'))
    await flushOutlineFrame()

    expect(buttonWithText('撤销').disabled).toBe(true)
    await pressUndoKeys(document.querySelector('.drive-tiptap-content')!)
    expect(document.querySelector('.drive-tiptap-content h1')?.textContent).toBe('Saved Source Content')

    // 4. Rich-text edit -> source edit -> toggle back to rich-text (re-parse) -> undo must be cleared
    await selectParagraphText('Saved Source Content', 'h1')
    await click(buttonWithText('斜体'))
    expect(buttonWithText('撤销').disabled).toBe(false)

    await click(buttonWithText('源码'))
    await inputSourceValue('# Reparsed From Source')
    await click(buttonWithText('富文本'))
    await flushOutlineFrame()

    expect(buttonWithText('撤销').disabled).toBe(true)
    await pressUndoKeys(document.querySelector('.drive-tiptap-content')!)
    expect(document.querySelector('.drive-tiptap-content h1')?.textContent).toBe('Reparsed From Source')
  })

  it('exposes accessible block-type dropdown label/icons and HeroUI Link FieldError without aria-pressed on dialog triggers', async () => {
    renderRenderer({
      preview: { ...basePreview(), text: '# Heading\n\n[链接文本](https://example.com)' },
      edit: editable(),
    })
    await flushOutlineFrame()

    const linkBtn = buttonWithText('链接')
    expect(linkBtn.getAttribute('aria-haspopup')).toBe('dialog')
    expect(linkBtn.hasAttribute('aria-pressed')).toBe(false)

    // Move selection onto Heading 1 and check dynamic accessible name
    await selectParagraphText('Heading', 'h1')
    const blockTrigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label^="段落与标题层级："]',
    )
    expect(blockTrigger).not.toBeNull()
    expect(blockTrigger?.getAttribute('aria-label')).toBe('段落与标题层级：标题 1')

    await click(blockTrigger!)
    const menuItems = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'))
    expect(menuItems).toHaveLength(7)
    for (const item of menuItems) {
      const optionIcon = Array.from(
        item.querySelectorAll('svg[aria-hidden="true"]'),
      ).find((svg) => svg.classList.contains('size-4'))
      expect(optionIcon).toBeDefined()
      expect(optionIcon?.classList.contains('shrink-0')).toBe(true)
      expect(optionIcon?.classList.contains('text-muted')).toBe(true)
    }

    // Close dropdown before opening Link modal
    await pressKey(document.activeElement as HTMLElement, { key: 'Escape' })

    // Move selection onto link and verify Link button still has no aria-pressed and Link modal uses FieldError
    await selectParagraphText('链接文本', 'a')
    expect(buttonWithText('链接').hasAttribute('aria-pressed')).toBe(false)

    await click(buttonWithText('链接'))
    const dialog = document.querySelector('[role="dialog"]')!
    const hrefInput = dialog.querySelector<HTMLInputElement>('input[name="href"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(hrefInput, 'javascript:alert(1)')
      hrefInput.dispatchEvent(new Event('input', { bubbles: true }))
      hrefInput.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })
    await click(buttonWithText('确定'))

    const hrefField = hrefInput.parentElement?.closest('[data-invalid="true"]')
    expect(hrefField).not.toBeNull()
    expect(hrefField?.querySelector('.field-error')?.textContent).toBe('不支持该链接协议。')
  })

  it('preserves toolbar, paste, and drop image uploads that resolve after switching to source mode', async () => {
    let resolveToolbarUpload!: (dto: DriveHostedDocumentImageDto) => void
    let resolvePasteUpload!: (dto: DriveHostedDocumentImageDto) => void
    let resolveDropUpload!: (dto: DriveHostedDocumentImageDto) => void
    const toolbarPromise = new Promise<DriveHostedDocumentImageDto>((resolve) => {
      resolveToolbarUpload = resolve
    })
    const pastePromise = new Promise<DriveHostedDocumentImageDto>((resolve) => {
      resolvePasteUpload = resolve
    })
    const dropPromise = new Promise<DriveHostedDocumentImageDto>((resolve) => {
      resolveDropUpload = resolve
    })
    vi.spyOn(driveBrowserApi, 'uploadHostedDocumentImage')
      .mockReturnValueOnce(toolbarPromise)
      .mockReturnValueOnce(pastePromise)
      .mockReturnValueOnce(dropPromise)

    renderRenderer({
      preview: { ...basePreview(), text: '# 标题' },
      edit: editable(),
    })
    await flushOutlineFrame()

    // 1. Toolbar image upload resolving after user switches to source mode
    await selectImage(new File(['img1'], 'toolbar-src.png', { type: 'image/png' }))
    await click(buttonWithText('源码'))
    await inputSourceValue('# 标题\n\n源码补充段落')

    await act(async () => {
      resolveToolbarUpload(createHostedImage({ url: '/object/img_toolbar_src' }))
      await toolbarPromise
      await Promise.resolve()
    })

    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(sourceTextarea().value).toBe(
      '# 标题\n\n源码补充段落\n\n![toolbar-src](/object/img_toolbar_src)',
    )
    expect(toolbarHost()?.dataset.unsaved).toBe('true')

    // Switch back to rich-text -> toolbar image renders cleanly
    await click(buttonWithText('富文本'))
    await flushOutlineFrame()
    expect(
      document.querySelector('.drive-tiptap-content img[src="/object/img_toolbar_src"]'),
    ).not.toBeNull()

    // 2. Pure-image paste resolving after switching to source mode
    const pasteFile = new File(['img2'], 'paste-src.png', { type: 'image/png' })
    await act(async () => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        configurable: true,
        value: {
          getData: () => '',
          items: [{ type: 'image/png', kind: 'file', getAsFile: () => pasteFile }],
          files: [pasteFile],
        },
      })
      document.querySelector('.drive-tiptap-content')?.dispatchEvent(event)
      await Promise.resolve()
    })
    await click(buttonWithText('源码'))

    await act(async () => {
      resolvePasteUpload(createHostedImage({ url: '/object/img_paste_src' }))
      await pastePromise
      await Promise.resolve()
    })

    expect(sourceTextarea().value).toContain('![paste-src](/object/img_paste_src)')
    expect(sourceTextarea().value).toContain('/object/img_toolbar_src')

    // 3. Drop image upload resolving after switching to source mode
    await click(buttonWithText('富文本'))
    await flushOutlineFrame()
    const dropFile = new File(['img3'], 'drop-src.png', { type: 'image/png' })
    const originalElementFromPoint = Object.getOwnPropertyDescriptor(
      document,
      'elementFromPoint',
    )
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => null,
    })
    try {
      await act(async () => {
        const event = new Event('drop', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'clientX', { configurable: true, value: 0 })
        Object.defineProperty(event, 'clientY', { configurable: true, value: 0 })
        Object.defineProperty(event, 'dataTransfer', {
          configurable: true,
          value: {
            getData: () => '',
            files: [dropFile],
          },
        })
        document.querySelector('.drive-tiptap-content')?.dispatchEvent(event)
        await Promise.resolve()
      })
    } finally {
      if (originalElementFromPoint) {
        Object.defineProperty(document, 'elementFromPoint', originalElementFromPoint)
      } else {
        delete (document as { elementFromPoint?: unknown }).elementFromPoint
      }
    }
    await click(buttonWithText('源码'))

    await act(async () => {
      resolveDropUpload(createHostedImage({ url: '/object/img_drop_src' }))
      await dropPromise
      await Promise.resolve()
    })

    expect(sourceTextarea().value).toContain('![drop-src](/object/img_drop_src)')
    expect(toolbarHost()?.dataset.unsaved).toBe('true')
  })

  it('does not serialize or re-render DriveTipTapRenderer on subsequent rich-text edits and flips dirty back to false on undo', async () => {
    const { rerender } = renderRenderer({
      preview: {
        ...basePreview(),
        text: '初始段落',
        relativeImages: [{ src: 'diagram.png', resolvedUrl: 'https://cdn.example/diagram.png' }],
      },
      edit: editable(),
    })
    await flushOutlineFrame()

    // Snapshot refresh with shallowly equal relativeImages preserves the exact Map reference
    const initialMap = commentsHookSpy.lastArgs?.imagePreviewUrls
    rerender({
      preview: {
        ...basePreview(),
        text: '初始段落',
        relativeImages: [{ src: 'diagram.png', resolvedUrl: 'https://cdn.example/diagram.png' }],
      },
      edit: editable(),
    })
    await flushOutlineFrame()
    expect(commentsHookSpy.lastArgs?.imagePreviewUrls).toBe(initialMap)

    codecSpy.serializeCount = 0
    const baselineRenderCount = commentsHookSpy.renderCount

    await selectParagraphText('初始段落')

    // First edit transitions dirty: false -> true (0 full markdown serializations)
    await click(buttonWithText('加粗'))
    expect(toolbarHost()?.dataset.unsaved).toBe('true')
    expect(buttonWithText('保存').disabled).toBe(false)
    expect(codecSpy.serializeCount).toBe(0)
    const dirtyRenderCount = commentsHookSpy.renderCount
    expect(dirtyRenderCount).toBeGreaterThan(baselineRenderCount)

    // Subsequent rich-text edits MUST NOT re-render DriveTipTapRenderer or serialize full markdown
    await click(buttonWithText('斜体'))
    await click(buttonWithText('删除线'))
    await click(buttonWithText('行内代码'))
    expect(codecSpy.serializeCount).toBe(0)
    expect(commentsHookSpy.renderCount).toBe(dirtyRenderCount)
    expect(toolbarHost()?.dataset.unsaved).toBe('true')

    // Partial undo keeps dirty === true with zero extra re-renders
    const contentRoot = document.querySelector('.drive-tiptap-content')!
    await pressUndoKeys(contentRoot)
    await pressUndoKeys(contentRoot)
    await pressUndoKeys(contentRoot)
    expect(toolbarHost()?.dataset.unsaved).toBe('true')
    expect(commentsHookSpy.renderCount).toBe(dirtyRenderCount)
    expect(codecSpy.serializeCount).toBe(0)

    // Final undo back to clean doc flips dirty back to false without serializing
    await pressUndoKeys(contentRoot)
    expect(toolbarHost()?.dataset.unsaved).toBe('false')
    expect(buttonWithText('保存').disabled).toBe(true)
    expect(document.body.textContent).toContain('已同步')
    expect(codecSpy.serializeCount).toBe(0)
  })

  it('Batch D: validates link modal URI schemes accurately and computes deleteRow/deleteColumn availability from selectedRect', async () => {
    renderRenderer({
      preview: {
        ...basePreview(),
        text: '| Col1 | Col2 |\n| --- | --- |\n\nParagraph',
      },
      edit: editable(),
    })
    await flushOutlineFrame()

    // 1. In a 1-row x 2-col table, 删除行 must be disabled while 删除列 is enabled
    const headerCell = document.querySelector<HTMLElement>('.drive-tiptap-content th')!
    await act(async () => {
      headerCell.click()
      const range = document.createRange()
      range.selectNodeContents(headerCell)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      await Promise.resolve()
    })
    expect(buttonWithText('删除行').disabled).toBe(true)
    expect(buttonWithText('删除列').disabled).toBe(false)

    // Add a row -> 2x2 table enables both 删除行 and 删除列
    await click(buttonWithText('下方插行'))
    expect(buttonWithText('删除行').disabled).toBe(false)
    expect(buttonWithText('删除列').disabled).toBe(false)

    // Delete a column -> 2x1 table disables 删除列 while 删除行 stays enabled
    await click(buttonWithText('删除列'))
    expect(buttonWithText('删除列').disabled).toBe(true)
    expect(buttonWithText('删除行').disabled).toBe(false)

    // Delete the second row -> 1x1 table disables both 删除行 and 删除列
    await click(buttonWithText('删除行'))
    expect(buttonWithText('删除行').disabled).toBe(true)
    expect(buttonWithText('删除列').disabled).toBe(true)

    // 2. Link modal rejects unsafe/unknown schemes (data:, blob:, file:, unknown:) and accepts allowed schemes & relative/hash paths
    await selectParagraphText('Paragraph')
    await click(buttonWithText('链接'))
    const dialog = document.querySelector('[role="dialog"]')!
    const hrefInput = dialog.querySelector<HTMLInputElement>('input[name="href"]')!
    const submitLinkValue = async (href: string) => {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
        setter?.call(hrefInput, href)
        hrefInput.dispatchEvent(new Event('input', { bubbles: true }))
        hrefInput.dispatchEvent(new Event('change', { bubbles: true }))
        await Promise.resolve()
      })
      await click(buttonWithText('确定'))
    }

    for (const blocked of [
      'data:text/html,<script>alert(1)</script>',
      'data:image/svg+xml,<svg/>',
      'blob:https://example.com/123',
      'file:///etc/passwd',
      'vbscript:msgbox(1)',
      'customscheme:payload',
    ]) {
      await submitLinkValue(blocked)
      expect(document.querySelector('[role="dialog"]')).not.toBeNull()
      expect(dialog.querySelector('.field-error')?.textContent).toBe('不支持该链接协议。')
    }

    await submitLinkValue('#section-one')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.querySelector('.drive-tiptap-content a[href="#section-one"]')).not.toBeNull()

    await selectParagraphText('Paragraph')
    await click(buttonWithText('链接'))
    const dialog2 = document.querySelector('[role="dialog"]')!
    const hrefInput2 = dialog2.querySelector<HTMLInputElement>('input[name="href"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(hrefInput2, 'mailto:team@example.com')
      hrefInput2.dispatchEvent(new Event('input', { bubbles: true }))
      hrefInput2.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })
    await click(buttonWithText('确定'))
    expect(document.querySelector('.drive-tiptap-content a[href="mailto:team@example.com"]')).not.toBeNull()
  })

  it('Batch D: skips heading getBoundingClientRect reflows on paragraph mutations and clears outline items in sourceMode', async () => {
    renderRenderer({
      preview: {
        ...basePreview(),
        text: '# 章节一\n\n普通段落内容',
      },
      edit: editable(),
    })
    await flushOutlineFrame()

    expect(buttonWithTextOrNull('目录')).not.toBeNull()
    const headingEl = document.querySelector<HTMLElement>('.drive-tiptap-content h1')!
    const headingRectSpy = vi.spyOn(headingEl, 'getBoundingClientRect')
    headingRectSpy.mockClear()

    // Ordinary paragraph text edit without changing headings must NOT reflow headings via getBoundingClientRect
    const paragraphText = Array.from(document.querySelectorAll('.drive-tiptap-content p')).find((el) =>
      el.textContent?.includes('普通段落内容'),
    )?.firstChild as Text
    expect(paragraphText).toBeInstanceOf(Text)
    await act(async () => {
      paragraphText.data = '普通段落已更新'
      await Promise.resolve()
    })
    await flushOutlineFrame()
    expect(headingRectSpy).not.toHaveBeenCalled()

    // Toggling to sourceMode clears outline items cleanly, then returning repopulates headings
    await click(buttonWithText('源码'))
    expect(buttonWithTextOrNull('目录')).toBeNull()

    await click(buttonWithText('富文本'))
    await flushOutlineFrame()
    expect(buttonWithTextOrNull('目录')).not.toBeNull()
  })
})

async function selectParagraphText(needle: string, tagName: 'p' | 'h1' | 'a' = 'p') {
  const contentRoot = document.querySelector<HTMLElement>('.drive-tiptap-content')!
  const target = Array.from(contentRoot.querySelectorAll(tagName)).find((el) =>
    el.textContent?.includes(needle),
  )
  expect(target).toBeDefined()
  await act(async () => {
    contentRoot.focus()
    const range = document.createRange()
    range.selectNodeContents(target!)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    await Promise.resolve()
  })
}

async function pressUndoKeys(target: Element) {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }),
    )
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true }),
    )
    await Promise.resolve()
  })
}

function renderRenderer(
  input: {
    readonly current?: DriveBrowserItemDto
    readonly preview?: DriveBrowserPreviewDto
    readonly edit?: DriveBrowserEditDto | null
    readonly editContext?: DriveRendererEditContext
    readonly annotationContext?: ComponentProps<typeof DriveTipTapRenderer>['annotationContext']
    readonly imageUploadContext?: ComponentProps<typeof DriveTipTapRenderer>['imageUploadContext']
    readonly strict?: boolean
  } = {},
) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)

  const render = (nextInput: typeof input) => {
    const view = (
      <DriveRendererToolbarProvider>
        <ToolbarHost />
        <DriveTipTapRenderer
          current={nextInput.current ?? baseCurrent()}
          preview={nextInput.preview ?? basePreview()}
          edit={nextInput.edit === undefined ? editable() : nextInput.edit}
          editContext={nextInput.editContext ?? createEditContext()}
          annotationContext={nextInput.annotationContext}
          imageUploadContext={
            nextInput.imageUploadContext ?? { kind: 'owner', itemId: 'file' }
          }
        />
      </DriveRendererToolbarProvider>
    )
    root?.render(nextInput.strict ? <StrictMode>{view}</StrictMode> : view)
  }

  act(() => {
    render(input)
  })

  return {
    rerender: (nextInput: typeof input) => {
      act(() => {
        render(nextInput)
      })
    },
  }
}

function ToolbarHost() {
  const toolbar = useDriveRendererToolbar()
  const serialized = JSON.stringify(
    toolbar.items.map((item) => ({
      id: item.id,
      kind: item.kind,
      group: item.group,
      label: item.label,
      compactPlacement: item.compactPlacement,
    })),
  )
  return (
    <div
      data-testid="toolbar"
      data-unsaved={String(toolbar.hasUnsavedChanges)}
      data-items-json={serialized}
    >
      {toolbar.items.map((item) => (
        <DrivePreviewToolbarItemView key={item.id} item={item} />
      ))}
    </div>
  )
}

function toolbarHost(): HTMLDivElement | null {
  const element = document.querySelector('[data-testid="toolbar"]')
  return element instanceof HTMLDivElement ? element : null
}

function rendererRoot(): HTMLElement {
  const element = document.querySelector('[data-drive-tiptap-renderer="true"]')
  if (!(element instanceof HTMLElement)) {
    throw new Error('tiptap renderer root not found')
  }
  return element
}

function sourceTextarea(): HTMLTextAreaElement {
  const element = document.querySelector('textarea[aria-label="Markdown 源码"]')
  if (!(element instanceof HTMLTextAreaElement)) {
    throw new Error('source textarea not found')
  }
  return element
}

async function inputSourceValue(nextValue: string) {
  const textarea = sourceTextarea()
  await act(async () => {
    const valueSetter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value',
    )?.set
    valueSetter?.call(textarea, nextValue)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    textarea.dispatchEvent(new Event('change', { bubbles: true }))
    await Promise.resolve()
  })
}

async function flushOutlineFrame() {
  await act(async () => {
    await new Promise<void>((resolve) =>
      window.requestAnimationFrame(() => resolve()),
    )
    await Promise.resolve()
  })
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click()
    await Promise.resolve()
  })
}

async function pressKey(
  element: HTMLElement,
  init: KeyboardEventInit,
): Promise<boolean> {
  let accepted = true
  await act(async () => {
    accepted = element.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    )
    await Promise.resolve()
  })
  return accepted
}

async function selectImage(file: File) {
  const input = document.querySelector('input[type="file"]')
  if (!(input instanceof HTMLInputElement)) {
    throw new Error('image input not found')
  }
  await act(async () => {
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [file],
    })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await Promise.resolve()
    await Promise.resolve()
  })
}

function buttonWithText(text: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll('button')).find(
    (item) =>
      item.textContent?.includes(text) || item.getAttribute('aria-label') === text,
  )
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`${text} button not found`)
  }
  return button
}

function buttonWithTextOrNull(text: string): HTMLButtonElement | null {
  const button = Array.from(document.querySelectorAll('button')).find(
    (item) =>
      item.textContent?.includes(text) || item.getAttribute('aria-label') === text,
  )
  return button instanceof HTMLButtonElement ? button : null
}

function anchorWithText(text: string): HTMLAnchorElement {
  const anchor = Array.from(document.querySelectorAll('a')).find((item) =>
    item.textContent?.includes(text),
  )
  if (!(anchor instanceof HTMLAnchorElement)) {
    throw new Error(`${text} anchor not found`)
  }
  return anchor
}

function baseCurrent(): DriveBrowserItemDto {
  return {
    id: 'file',
    name: 'notes.md',
    type: 'file',
    size: '11',
    mimeType: 'text/markdown',
    updatedAt: '2026-06-09T00:00:00.000Z',
    previewKind: 'markdown',
    browserUrl: '/drive/items/file',
    downloadUrl: '/drive/items/file/download',
  }
}

function baseSnapshot(
  input: Partial<DriveBrowserSnapshotDto> = {},
): DriveBrowserSnapshotDto {
  return {
    context: 'owner',
    surface: 'standalone',
    current: baseCurrent(),
    breadcrumbs: [
      { id: 'root', name: 'root', browserUrl: '/drive/items/root' },
    ],
    children: [],
    preview: basePreview(),
    edit: editable(),
    annotation: null,
    canDownload: true,
    canZip: false,
    ...input,
  }
}

function basePreview(): DriveBrowserPreviewDto {
  return {
    kind: 'markdown',
    text: '# Notes',
    html: '<h1>Notes</h1>',
    outline: null,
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

function createHostedImage(
  overrides: Partial<DriveHostedDocumentImageDto> = {},
): DriveHostedDocumentImageDto {
  return {
    imageId: 'img_00000000000000000000000000000000',
    name: 'image.png',
    size: '5',
    mimeType: 'image/png',
    url: '/object/img_00000000000000000000000000000000',
    ...overrides,
  }
}

function createEditContext(input: Partial<DriveRendererEditContext> = {}) {
  return {
    reload: vi.fn(async () => baseSnapshot()),
    reloading: false,
    saveText: vi.fn(async () => ({}) as never),
    savingText: false,
    ...input,
  }
}

function commentThread(): DriveAnnotationThreadDto {
  return {
    id: 'thread-1',
    itemId: 'file',
    baseVersionId: 'version-1',
    targetKind: 'textRange',
    target: {
      schemaVersion: 1,
      kind: 'textRange',
      surface: 'markdownRenderedText',
      range: { start: 0, end: 5 },
      quote: { exact: 'Notes', prefix: '', suffix: '' },
    },
    anchorStatus: 'attached',
    anchor: {
      schemaVersion: 2,
      baseVersionId: 'version-1',
      selectors: {
        schemaVersion: 2,
        kind: 'textRange',
        position: { start: 0, end: 7 },
        quote: { exact: 'Notes', prefix: '', suffix: '' },
        semantic: { blockId: 'block-1', start: 0, end: 5, headingPath: [] },
      },
      positionStatus: 'attached',
      quoteStatus: 'exact',
      resolvedSourceRange: { start: 2, end: 7 },
      resolvedRenderedRange: { start: 0, end: 5 },
      confidence: 1,
      lastResolvedVersionId: 'version-1',
    },
    author: { id: 'user-1', email: null, handle: 'author' },
    comments: [
      {
        id: 'comment-1',
        threadId: 'thread-1',
        parentCommentId: null,
        body: 'First comment',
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
