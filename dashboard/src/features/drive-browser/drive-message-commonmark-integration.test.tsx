// @vitest-environment jsdom

import { DRIVE_MESSAGE_BODY_MAX_LENGTH, type DriveHostedDocumentImageDto } from '@synapse/shared'
import { StrictMode, act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { driveBrowserApi } from '@/lib/api'
import { DriveMessageComposer } from './drive-message-composer'
import { DriveMessageRichComposer } from './drive-message-rich-composer'
import { DRIVE_PENDING_IMAGE_UPLOAD_PREFIX } from './renderers/tiptap/tiptap-paste-handler'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  Range.prototype.getBoundingClientRect = vi.fn(() => new DOMRect())
  Range.prototype.getClientRects = vi.fn(() => [] as unknown as DOMRectList)
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  act(() => root.unmount())
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
  host.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function buttonWithLabel(text: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll('button')).find(
    (item) => item.textContent?.includes(text) || item.getAttribute('aria-label') === text,
  )
  if (!(found instanceof HTMLButtonElement)) {
    throw new Error(`Missing button: ${text}`)
  }
  return found
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click()
    await Promise.resolve()
  })
}

async function inputTextarea(textarea: HTMLTextAreaElement, nextValue: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    setter?.call(textarea, nextValue)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    textarea.dispatchEvent(new Event('change', { bubbles: true }))
    await Promise.resolve()
  })
}

async function inputTextField(input: HTMLInputElement, nextValue: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, nextValue)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await Promise.resolve()
  })
}

function createHostedImage(url: string): DriveHostedDocumentImageDto {
  return {
    imageId: url.replace('/object/', ''),
    name: 'image.png',
    size: '4',
    mimeType: 'image/png',
    url,
  }
}

function createImageFile(name = 'screenshot.png', size = 8): File {
  return new File([new Uint8Array(size)], name, { type: 'image/png' })
}

function createClipboardEvent(payload: {
  readonly text?: string
  readonly html?: string
  readonly files?: readonly File[]
}) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  const items = (payload.files ?? []).map((file) => ({
    kind: 'file',
    type: file.type,
    getAsFile: () => file,
  }))
  Object.defineProperty(event, 'clipboardData', {
    value: {
      items,
      files: payload.files ?? [],
      types: [
        ...(payload.text !== undefined ? ['text/plain'] : []),
        ...(payload.html !== undefined ? ['text/html'] : []),
        ...((payload.files?.length ?? 0) > 0 ? ['Files'] : []),
      ],
      getData: (type: string) => {
        if (type === 'text/plain' || type === 'Text') return payload.text ?? ''
        if (type === 'text/html') return payload.html ?? ''
        return ''
      },
    },
  })
  return event
}

describe('Drive message CommonMark editing with TipTap', () => {
  it('renders .drive-tiptap-content with zero MDX DOM and submits angle brackets intact', async () => {
    const onSubmit = vi.fn()
    function Composer() {
      const [value, setValue] = useState('<你好> 和 <未闭合')
      return (
        <DriveMessageRichComposer
          value={value}
          onChange={setValue}
          onSubmit={() => onSubmit(value)}
          busy={false}
          label='留言正文'
          submitLabel='发布留言'
        />
      )
    }

    await act(async () => {
      root.render(<Composer />)
      await Promise.resolve()
    })

    const editable = host.querySelector<HTMLElement>('.drive-tiptap-content[contenteditable="true"]')
    expect(editable).not.toBeNull()
    expect(editable?.textContent).toBe('<你好> 和 <未闭合')
    expect(host.querySelector('.drive-mdxeditor-content')).toBeNull()
    expect(host.querySelector('.mdxeditor')).toBeNull()
    expect(host.querySelector('[class*="mdxeditor"]')).toBeNull()
    expect(host.querySelector('textarea')).toBeNull()
    expect(host.textContent).not.toContain('格式无法编辑')

    await click(buttonWithLabel('发布留言'))
    expect(onSubmit).toHaveBeenCalledWith('<你好> 和 <未闭合')
  })

  it('edits generics, inequalities, reference links, inert scripts, and list-nested code blocks through source toggle and submit round-trip', async () => {
    const onSubmit = vi.fn()
    const initialDraft = [
      '返回 List<OrderDTO> 且 a < b <= 1000，参考 [文档][doc]。',
      '',
      '[doc]: https://example.com/guide',
      '',
      '危险标签 <script>alert(1)</script> 保留。',
      '',
      '- 任务说明',
      '',
      '  ```ts',
      '  const x = 1',
      '  ```',
    ].join('\n')

    function Composer() {
      const [value, setValue] = useState(initialDraft)
      return (
        <DriveMessageRichComposer
          value={value}
          onChange={setValue}
          onSubmit={() => onSubmit(value)}
          busy={false}
          label='留言正文'
          submitLabel='发布留言'
        />
      )
    }

    await act(async () => {
      root.render(<Composer />)
      await Promise.resolve()
    })

    const editable = host.querySelector<HTMLElement>('.drive-tiptap-content[contenteditable="true"]')!
    expect(editable).not.toBeNull()
    expect(host.querySelector('textarea')).toBeNull()
    expect(host.querySelector('script')).toBeNull()
    expect(document.querySelector('script')).toBeNull()
    expect(editable.textContent).toContain('List<OrderDTO>')
    expect(editable.textContent).toContain('a < b <= 1000')
    expect(editable.textContent).toContain('const x = 1')

    // List<OrderDTO> must stay editable plain text (not rawMarkdownInline pill), while <script> stays an inert raw pill
    const rawInlines = Array.from(editable.querySelectorAll('[data-drive-raw-markdown-inline="true"]'))
    expect(rawInlines.some((node) => node.textContent?.includes('<OrderDTO>'))).toBe(false)
    expect(rawInlines.some((node) => node.textContent?.includes('<script>'))).toBe(true)

    // Toggle to source mode, inspect exact preservation, edit a paragraph, toggle back to rich text
    await click(buttonWithLabel('源码模式'))
    const sourceArea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="留言正文"]')!
    expect(sourceArea).not.toBeNull()
    expect(sourceArea.value).toBe(initialDraft)

    const updatedDraft = `${initialDraft}\n\n补充结果`
    await inputTextarea(sourceArea, updatedDraft)
    await click(buttonWithLabel('富文本'))

    const refreshedEditable = host.querySelector<HTMLElement>('.drive-tiptap-content[contenteditable="true"]')!
    expect(refreshedEditable.textContent).toContain('补充结果')
    expect(host.querySelector('script')).toBeNull()

    // Select "补充结果" and apply bold formatting via compact HeroUI toolbar
    const targetParagraph = Array.from(refreshedEditable.querySelectorAll('p')).find((p) =>
      p.textContent?.includes('补充结果'),
    )!
    await act(async () => {
      refreshedEditable.focus()
      const range = document.createRange()
      range.selectNodeContents(targetParagraph)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      await Promise.resolve()
    })
    await click(buttonWithLabel('加粗'))

    await click(buttonWithLabel('发布留言'))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    const submitted = onSubmit.mock.calls[0]?.[0] as string
    expect(submitted).toContain('List<OrderDTO>')
    expect(submitted).not.toContain('List\\<OrderDTO>')
    expect(submitted).toContain('a < b <= 1000')
    expect(submitted).toContain('[文档][doc]')
    expect(submitted).toContain('[doc]: https://example.com/guide')
    expect(submitted).toContain('<script>alert(1)</script>')
    expect(submitted).toContain('const x = 1')
    expect(submitted).toContain('**补充结果**')
  })

  it('provides compact HeroUI formatting toolbar controls including undo/redo, lists, code block, and link modal', async () => {
    const onSubmit = vi.fn()
    function Composer() {
      const [value, setValue] = useState('hello')
      return (
        <DriveMessageRichComposer
          value={value}
          onChange={setValue}
          onSubmit={() => onSubmit(value)}
          busy={false}
          label='留言正文'
          submitLabel='发布留言'
        />
      )
    }

    await act(async () => {
      root.render(<Composer />)
      await Promise.resolve()
    })

    const toolbar = host.querySelector('[role="toolbar"][aria-label="留言格式工具栏"]')
    expect(toolbar).not.toBeNull()
    for (const label of ['撤销', '重做', '加粗', '斜体', '无序列表', '有序列表', '任务列表', '链接', '代码块']) {
      expect(buttonWithLabel(label)).toBeTruthy()
    }
    expect(buttonWithLabel('源码模式')).toBeTruthy()
    expect(buttonWithLabel('富文本')).toBeTruthy()

    // Open Link modal and verify HeroUI secondary input + submission
    await click(buttonWithLabel('链接'))
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const hrefInput = dialog!.querySelector<HTMLInputElement>('input[name="href"]')!
    const textInput = dialog!.querySelector<HTMLInputElement>('input[name="text"]')!
    expect(hrefInput.classList.contains('input--secondary')).toBe(true)
    expect(textInput.classList.contains('input--secondary')).toBe(true)

    await inputTextField(hrefInput, 'https://synapse.example.com')
    await inputTextField(textInput, '官网')
    await click(buttonWithLabel('确定'))

    await click(buttonWithLabel('发布留言'))
    expect(onSubmit.mock.calls[0]?.[0]).toContain('[官网](https://synapse.example.com)')
  })

  it('consumes pendingImages and supports paste, drop, file picker uploads, and unresolved placeholder submit guard', async () => {
    let resolvePending!: (dto: DriveHostedDocumentImageDto) => void
    let resolveDataUri!: (dto: DriveHostedDocumentImageDto) => void
    const uploadSpy = vi
      .spyOn(driveBrowserApi, 'uploadHostedDocumentImage')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePending = resolve
          }),
      )
      .mockResolvedValueOnce(createHostedImage('/object/img_drop'))
      .mockResolvedValueOnce(createHostedImage('/object/img_picker'))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveDataUri = resolve
          }),
      )

    const onConsumed = vi.fn()
    const onSubmit = vi.fn()
    const pendingFile = createImageFile('pending.png')

    function Composer() {
      const [value, setValue] = useState('')
      const [pending, setPending] = useState<readonly File[]>([pendingFile])
      return (
        <DriveMessageRichComposer
          value={value}
          onChange={setValue}
          onSubmit={() => onSubmit(value)}
          busy={false}
          label='留言正文'
          submitLabel='发布留言'
          imageUploadContext={{ kind: 'owner', itemId: 'doc-1', purpose: 'message' }}
          pendingImages={pending}
          onPendingImagesConsumed={() => {
            onConsumed()
            setPending([])
          }}
        />
      )
    }

    await act(async () => {
      root.render(<Composer />)
      await Promise.resolve()
    })

    expect(onConsumed).toHaveBeenCalledTimes(1)
    expect(uploadSpy).toHaveBeenCalledTimes(1)
    expect(buttonWithLabel('发布留言').disabled).toBe(true)
    expect(host.textContent).toContain('上传中')

    await act(async () => {
      resolvePending(createHostedImage('/object/img_pending'))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(host.querySelector('.drive-tiptap-content img[src="/object/img_pending"]')).not.toBeNull()
    expect(buttonWithLabel('发布留言').disabled).toBe(false)

    // Drop image onto wrapper
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', {
      value: { files: [createImageFile('drop.png')] },
    })
    await act(async () => {
      host.firstElementChild!.dispatchEvent(drop)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.querySelector('.drive-tiptap-content img[src="/object/img_drop"]')).not.toBeNull()

    // File picker selection ("插入图片")
    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(fileInput, 'files', {
      value: [createImageFile('picker.png')],
      configurable: true,
    })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.querySelector('.drive-tiptap-content img[src="/object/img_picker"]')).not.toBeNull()

    // Paste HTML containing data:image/png;base64,... inside .drive-tiptap-content -> blocks submit while unresolved
    const editable = host.querySelector<HTMLElement>('.drive-tiptap-content[contenteditable="true"]')!
    const dataPaste = createClipboardEvent({
      html: '<p>嵌入图<img src="data:image/png;base64,iVBORw0KGgo=" alt="嵌入"></p>',
    })
    await act(async () => {
      editable.dispatchEvent(dataPaste)
      await Promise.resolve()
    })

    expect(buttonWithLabel('发布留言').disabled).toBe(true)
    expect(host.innerHTML).not.toContain('data:image/png')

    await act(async () => {
      resolveDataUri(createHostedImage('/object/img_embedded'))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(buttonWithLabel('发布留言').disabled).toBe(false)
    expect(host.querySelector('.drive-tiptap-content img[src="/object/img_embedded"]')).not.toBeNull()

    await click(buttonWithLabel('发布留言'))
    const submitted = onSubmit.mock.calls[0]?.[0] as string
    expect(submitted).not.toContain(DRIVE_PENDING_IMAGE_UPLOAD_PREFIX)
    expect(submitted).toContain('/object/img_pending')
    expect(submitted).toContain('/object/img_drop')
    expect(submitted).toContain('/object/img_picker')
    expect(submitted).toContain('/object/img_embedded')
  })

  it('enforces 4000-char limit alert, stops Cmd/Ctrl+S bubbling, and propagates fieldVariant', async () => {
    const outerKeydown = vi.fn()
    document.addEventListener('keydown', outerKeydown)
    try {
      const overLimit = '字'.repeat(DRIVE_MESSAGE_BODY_MAX_LENGTH + 1)

      // 1. Collapsed + secondary variant
      await act(async () => {
        root.render(
          <DriveMessageRichComposer
            value={overLimit}
            onChange={() => undefined}
            onSubmit={() => undefined}
            busy={false}
            label='留言正文'
            submitLabel='发布留言'
            expanded={false}
            fieldVariant='secondary'
          />,
        )
        await Promise.resolve()
      })

      const collapsedTextarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="留言正文"]')!
      expect(collapsedTextarea).not.toBeNull()
      expect(collapsedTextarea.classList.contains('textarea--secondary')).toBe(true)
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('4000')
      expect(buttonWithLabel('发布留言').disabled).toBe(true)

      // 2. Expanded + secondary variant + source textarea variant + Cmd/Ctrl+S guard
      await act(async () => {
        root.render(
          <DriveMessageRichComposer
            value={overLimit}
            onChange={() => undefined}
            onSubmit={() => undefined}
            busy={false}
            label='留言正文'
            submitLabel='发布留言'
            expanded
            fieldVariant='secondary'
          />,
        )
        await Promise.resolve()
      })

      expect(host.querySelector('[role="alert"]')?.textContent).toContain('4000')
      expect(buttonWithLabel('发布留言').disabled).toBe(true)

      const composerRoot = host.firstElementChild as HTMLElement
      for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) {
        const saveShortcut = new KeyboardEvent('keydown', {
          key: 's',
          ...modifier,
          bubbles: true,
          cancelable: true,
        })
        await act(async () => {
          composerRoot.dispatchEvent(saveShortcut)
        })
        expect(saveShortcut.defaultPrevented).toBe(true)
      }
      expect(outerKeydown).not.toHaveBeenCalled()

      await click(buttonWithLabel('源码模式'))
      const sourceTextarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="留言正文"]')!
      expect(sourceTextarea.classList.contains('textarea--secondary')).toBe(true)

      // 3. Expanded + primary variant
      await act(async () => {
        root.render(
          <DriveMessageRichComposer
            value='正常长度'
            onChange={() => undefined}
            onSubmit={() => undefined}
            busy={false}
            label='留言正文'
            submitLabel='发布留言'
            expanded
            fieldVariant='primary'
          />,
        )
        await Promise.resolve()
      })

      const primarySource = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="留言正文"]')!
      expect(primarySource.classList.contains('textarea--primary')).toBe(true)
      expect(primarySource.classList.contains('textarea--secondary')).toBe(false)
    } finally {
      document.removeEventListener('keydown', outerKeydown)
    }
  })

  it('resets source mode tracking when expanded toggles true (source) -> false -> true without remounting', async () => {
    const uploadSpy = vi
      .spyOn(driveBrowserApi, 'uploadHostedDocumentImage')
      .mockResolvedValue(createHostedImage('/object/img_after_reexpand'))

    function Composer() {
      const [value, setValue] = useState('')
      const [expanded, setExpanded] = useState(true)
      return (
        <div>
          <button type='button' onClick={() => setExpanded((prev) => !prev)}>
            切换展开
          </button>
          <DriveMessageRichComposer
            value={value}
            onChange={setValue}
            onSubmit={() => undefined}
            busy={false}
            label='留言正文'
            submitLabel='发布留言'
            expanded={expanded}
            onExpand={() => setExpanded(true)}
            imageUploadContext={{ kind: 'owner', itemId: 'doc-1', purpose: 'message' }}
          />
        </div>
      )
    }

    await act(async () => {
      root.render(<Composer />)
      await Promise.resolve()
    })

    // Enter source mode, then collapse (expanded=false), then re-expand (expanded=true) on the same mounted instance
    await click(buttonWithLabel('源码模式'))
    expect(host.querySelector('textarea[aria-label="留言正文"]')).not.toBeNull()

    await click(buttonWithLabel('切换展开'))
    expect(host.querySelector('[data-drive-tiptap-message-editor="true"]')).toBeNull()

    await click(buttonWithLabel('切换展开'))
    const editable = host.querySelector<HTMLElement>('.drive-tiptap-content[contenteditable="true"]')!
    expect(editable).not.toBeNull()

    // Structured HTML + image clipboard on .drive-tiptap-content must be routed to TipTap's smart paste handler
    // (preferring table HTML and NOT intercepting image/* as a screenshot upload via stale sourceModeRef)
    const htmlWithImage = createClipboardEvent({
      html: '<table><thead><tr><th>列</th></tr></thead><tbody><tr><td>单元格</td></tr></tbody></table>',
      files: [createImageFile('excel-preview.png')],
    })
    await act(async () => {
      editable.dispatchEvent(htmlWithImage)
      await Promise.resolve()
    })
    expect(uploadSpy).not.toHaveBeenCalled()
    expect(editable.querySelector('table')).not.toBeNull()
    expect(editable.textContent).toContain('单元格')

    // Pure image paste inside .drive-tiptap-content uploads once via TipTap without duplicate interception
    const pureImagePaste = createClipboardEvent({
      files: [createImageFile('clip.png')],
    })
    await act(async () => {
      editable.dispatchEvent(pureImagePaste)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(uploadSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelectorAll('.drive-tiptap-content img[src="/object/img_after_reexpand"]')).toHaveLength(1)
  })

  it('resets undo history after source-to-rich-text re-parse and external reset, removes aria-pressed on Link button, and falls back to filename MIME on empty clipboard file.type', async () => {
    const uploadSpy = vi
      .spyOn(driveBrowserApi, 'uploadHostedDocumentImage')
      .mockResolvedValue(createHostedImage('/object/img_mime_fallback'))

    function Composer() {
      const [value, setValue] = useState('初始留言')
      return (
        <div>
          <button type='button' onClick={() => setValue('')}>
            重置留言
          </button>
          <DriveMessageRichComposer
            value={value}
            onChange={setValue}
            onSubmit={() => undefined}
            busy={false}
            label='留言正文'
            submitLabel='发布留言'
            imageUploadContext={{ kind: 'owner', itemId: 'doc-1', purpose: 'message' }}
          />
        </div>
      )
    }

    await act(async () => {
      root.render(<Composer />)
      await Promise.resolve()
    })

    const linkBtn = buttonWithLabel('链接')
    expect(linkBtn.getAttribute('aria-haspopup')).toBe('dialog')
    expect(linkBtn.hasAttribute('aria-pressed')).toBe(false)

    // Apply formatting in rich-text so canUndo is true
    const editable = host.querySelector<HTMLElement>('.drive-tiptap-content[contenteditable="true"]')!
    const paragraph = editable.querySelector('p')!
    await act(async () => {
      editable.focus()
      const range = document.createRange()
      range.selectNodeContents(paragraph)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      await Promise.resolve()
    })
    await click(buttonWithLabel('加粗'))
    expect(buttonWithLabel('撤销').disabled).toBe(false)

    // Source edit -> back to rich-text -> undo must be disabled
    await click(buttonWithLabel('源码模式'))
    const sourceArea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="留言正文"]')!
    await inputTextarea(sourceArea, '源码改写留言')
    await click(buttonWithLabel('富文本'))
    expect(buttonWithLabel('撤销').disabled).toBe(true)

    // Rich-text edit -> external reset to empty -> undo must be disabled
    const nextPara = host.querySelector('.drive-tiptap-content p')!
    await act(async () => {
      const editableAfter = host.querySelector<HTMLElement>('.drive-tiptap-content')!
      editableAfter.focus()
      const range = document.createRange()
      range.selectNodeContents(nextPara)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      await Promise.resolve()
    })
    await click(buttonWithLabel('斜体'))
    expect(buttonWithLabel('撤销').disabled).toBe(false)

    await click(buttonWithLabel('重置留言'))
    expect(buttonWithLabel('撤销').disabled).toBe(true)

    // Paste image file with empty file.type on outer composer (no items, only files with .png name)
    const emptyTypeFile = new File([new Uint8Array(8)], 'clipboard-fallback.png', { type: '' })
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        items: [],
        files: [emptyTypeFile],
        types: ['Files'],
        getData: () => '',
      },
    })
    await act(async () => {
      host.firstElementChild!.lastElementChild!.dispatchEvent(pasteEvent)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(uploadSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector('.drive-tiptap-content img[src="/object/img_mime_fallback"]')).not.toBeNull()
  })

  it('Batch B #1: expanded DriveMessageComposer lets TipTap smart paste insert Excel/Feishu table without uploading fallback screenshot', async () => {
    const uploadSpy = vi
      .spyOn(driveBrowserApi, 'uploadHostedDocumentImage')
      .mockResolvedValue(createHostedImage('/object/should_not_upload'))

    function Composer() {
      const [value, setValue] = useState('')
      return (
        <DriveMessageComposer
          value={value}
          onChange={setValue}
          onSubmit={() => undefined}
          busy={false}
          label='留言正文'
          submitLabel='发布留言'
          expanded
          imageUploadContext={{ kind: 'owner', itemId: 'doc-1', purpose: 'message' }}
        />
      )
    }

    await act(async () => {
      root.render(<Composer />)
      await vi.dynamicImportSettled()
      await Promise.resolve()
    })

    const editable = host.querySelector<HTMLElement>('.drive-tiptap-content[contenteditable="true"]')!
    expect(editable).not.toBeNull()

    const mixedTablePaste = createClipboardEvent({
      html: '<table><thead><tr><th>列A</th><th>列B</th></tr></thead><tbody><tr><td>值1</td><td>值2</td></tr></tbody></table>',
      text: '列A\t列B\n值1\t值2',
      files: [createImageFile('excel-fallback.png')],
    })
    await act(async () => {
      editable.dispatchEvent(mixedTablePaste)
      await Promise.resolve()
    })

    expect(uploadSpy).not.toHaveBeenCalled()
    expect(editable.querySelector('table')).not.toBeNull()
    expect(editable.textContent).toContain('值1')
    expect(editable.textContent).toContain('值2')
  })

  it('Batch B #2: completes non-placeholder TipTap image upload cleanly when switched to source mode', async () => {
    let resolveUpload!: (dto: DriveHostedDocumentImageDto) => void
    vi.spyOn(driveBrowserApi, 'uploadHostedDocumentImage').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpload = resolve
        }),
    )

    const onSubmit = vi.fn()
    function Composer() {
      const [value, setValue] = useState('初始草稿')
      return (
        <DriveMessageRichComposer
          value={value}
          onChange={setValue}
          onSubmit={() => onSubmit(value)}
          busy={false}
          label='留言正文'
          submitLabel='发布留言'
          imageUploadContext={{ kind: 'owner', itemId: 'doc-1', purpose: 'message' }}
        />
      )
    }

    await act(async () => {
      root.render(<Composer />)
      await Promise.resolve()
    })

    const editable = host.querySelector<HTMLElement>('.drive-tiptap-content[contenteditable="true"]')!
    await act(async () => {
      editable.dispatchEvent(
        createClipboardEvent({ files: [createImageFile('switch-mode.png')] }),
      )
      await Promise.resolve()
    })

    await click(buttonWithLabel('源码模式'))
    const sourceArea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="留言正文"]')!
    expect(sourceArea.value).toBe('初始草稿')

    await act(async () => {
      resolveUpload(createHostedImage('/object/img_source_completed'))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(sourceArea.value).toContain('初始草稿')
    expect(sourceArea.value).toContain('![switch-mode](/object/img_source_completed)')

    await click(buttonWithLabel('富文本'))
    expect(
      host.querySelector('.drive-tiptap-content img[src="/object/img_source_completed"]'),
    ).not.toBeNull()

    await click(buttonWithLabel('发布留言'))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.stringContaining('![switch-mode](/object/img_source_completed)'),
    )
  })

  it('Batch B #3: reconciles urn:drive-image-upload: when collapsed mid-flight, avoids double-escaped alt, and surfaces error without imageUploadContext', async () => {
    let resolveCollapseUpload!: (dto: DriveHostedDocumentImageDto) => void
    let rejectCollapseUpload!: (err: Error) => void
    const uploadSpy = vi
      .spyOn(driveBrowserApi, 'uploadHostedDocumentImage')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCollapseUpload = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectCollapseUpload = reject
          }),
      )
      .mockResolvedValueOnce(createHostedImage('/object/img_bracket_rich'))
      .mockResolvedValueOnce(createHostedImage('/object/img_bracket_source'))

    const onSubmit = vi.fn()
    function Composer() {
      const [value, setValue] = useState('')
      const [expanded, setExpanded] = useState(true)
      return (
        <div>
          <button type='button' onClick={() => setExpanded((prev) => !prev)}>
            折叠切换
          </button>
          <DriveMessageRichComposer
            value={value}
            onChange={setValue}
            onSubmit={() => onSubmit(value)}
            busy={false}
            label='留言正文'
            submitLabel='发布留言'
            expanded={expanded}
            onExpand={() => setExpanded(true)}
            imageUploadContext={{ kind: 'owner', itemId: 'doc-1', purpose: 'message' }}
          />
        </div>
      )
    }

    await act(async () => {
      root.render(<Composer />)
      await Promise.resolve()
    })

    // 1. Paste data:image then collapse before resolution -> resolves cleanly and re-enables Submit
    const editable1 = host.querySelector<HTMLElement>('.drive-tiptap-content[contenteditable="true"]')!
    await act(async () => {
      editable1.dispatchEvent(
        createClipboardEvent({
          html: '<p>正文</p><p><img src="data:image/png;base64,iVBORw0KGgo=" alt="折叠图"></p>',
        }),
      )
      await Promise.resolve()
    })
    expect(buttonWithLabel('发布留言').disabled).toBe(true)

    await click(buttonWithLabel('折叠切换'))
    const collapsedArea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="留言正文"]')!
    expect(collapsedArea.value).toContain(DRIVE_PENDING_IMAGE_UPLOAD_PREFIX)
    expect(buttonWithLabel('发布留言').disabled).toBe(true)

    await act(async () => {
      resolveCollapseUpload(createHostedImage('/object/img_collapsed_resolved'))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(collapsedArea.value).not.toContain(DRIVE_PENDING_IMAGE_UPLOAD_PREFIX)
    expect(collapsedArea.value).toContain('/object/img_collapsed_resolved')
    expect(buttonWithLabel('发布留言').disabled).toBe(false)

    // 2. Re-expand, paste another data:image, collapse, and reject -> removes urn: token
    await click(buttonWithLabel('折叠切换'))
    const editable2 = host.querySelector<HTMLElement>('.drive-tiptap-content[contenteditable="true"]')!
    await act(async () => {
      editable2.dispatchEvent(
        createClipboardEvent({
          html: '<p><img src="data:image/png;base64,iVBORw0KGgo=" alt="失败折叠图"></p>',
        }),
      )
      await Promise.resolve()
    })
    await click(buttonWithLabel('折叠切换'))
    await act(async () => {
      rejectCollapseUpload(new Error('上传失败'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(collapsedArea.value).not.toContain(DRIVE_PENDING_IMAGE_UPLOAD_PREFIX)
    expect(buttonWithLabel('发布留言').disabled).toBe(false)

    // 3. Re-expand, upload photo[1].png in rich mode and source mode -> single escape only
    await click(buttonWithLabel('折叠切换'))
    const dropRich = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(dropRich, 'dataTransfer', {
      value: { files: [createImageFile('photo[1].png')] },
    })
    await act(async () => {
      host.querySelector('[data-drive-tiptap-message-editor]')!.parentElement!.dispatchEvent(dropRich)
      await Promise.resolve()
      await Promise.resolve()
    })
    const richImg = host.querySelector<HTMLImageElement>(
      '.drive-tiptap-content img[src="/object/img_bracket_rich"]',
    )!
    expect(richImg.getAttribute('alt')).toBe('photo[1]')

    await click(buttonWithLabel('源码模式'))
    const sourceArea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="留言正文"]')!
    expect(sourceArea.value).toContain('![photo\\[1\\]](/object/img_bracket_rich)')
    expect(sourceArea.value).not.toContain('\\\\[1\\\\]')

    const dropSource = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(dropSource, 'dataTransfer', {
      value: { files: [createImageFile('photo[2].png')] },
    })
    await act(async () => {
      sourceArea.dispatchEvent(dropSource)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(sourceArea.value).toContain('![photo\\[2\\]](/object/img_bracket_source)')
    expect(uploadSpy).toHaveBeenCalledTimes(4)

    // 4. Missing imageUploadContext on prevented paste surfaces explicit error
    await act(async () => {
      root.render(
        <DriveMessageRichComposer
          value=''
          onChange={() => undefined}
          onSubmit={() => undefined}
          busy={false}
          label='无上传上下文'
          submitLabel='发布'
          expanded={false}
        />,
      )
      await Promise.resolve()
    })
    const noCtxPaste = createClipboardEvent({ files: [createImageFile('blocked.png')] })
    await act(async () => {
      host.querySelector('textarea[aria-label="无上传上下文"]')!.dispatchEvent(noCtxPaste)
      await Promise.resolve()
    })
    expect(noCtxPaste.defaultPrevented).toBe(true)
    expect(host.textContent).toContain('当前暂不支持上传图片。')
  })

  it('Batch B #3 (StrictMode & FIFO queue): preserves pendingImages across StrictMode remount and queues concurrent uploads', async () => {
    let resolveFirst!: (dto: DriveHostedDocumentImageDto) => void
    let resolveSecond!: (dto: DriveHostedDocumentImageDto) => void
    let resolveThird!: (dto: DriveHostedDocumentImageDto) => void
    const uploadSpy = vi
      .spyOn(driveBrowserApi, 'uploadHostedDocumentImage')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveThird = resolve
          }),
      )

    const onConsumed = vi.fn()
    const onSubmit = vi.fn()
    const pendingFile = createImageFile('strict-pending.png')

    function StrictComposer() {
      const [value, setValue] = useState('')
      const [pending, setPending] = useState<readonly File[]>([pendingFile])
      return (
        <StrictMode>
          <DriveMessageRichComposer
            value={value}
            onChange={setValue}
            onSubmit={() => onSubmit(value)}
            busy={false}
            label='留言正文'
            submitLabel='发布留言'
            imageUploadContext={{ kind: 'owner', itemId: 'doc-1', purpose: 'message' }}
            pendingImages={pending}
            onPendingImagesConsumed={() => {
              onConsumed()
              setPending([])
            }}
          />
        </StrictMode>
      )
    }

    await act(async () => {
      root.render(<StrictComposer />)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(onConsumed).toHaveBeenCalledTimes(1)
    expect(uploadSpy).toHaveBeenCalledTimes(1)
    expect(buttonWithLabel('发布留言').disabled).toBe(true)

    // Queue a second drop and a third file-picker selection concurrently while first is still uploading
    const dropSecond = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(dropSecond, 'dataTransfer', {
      value: { files: [createImageFile('queued-2.png')] },
    })
    await act(async () => {
      host.querySelector('[data-drive-tiptap-message-editor]')!.parentElement!.dispatchEvent(dropSecond)
      await Promise.resolve()
    })

    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(fileInput, 'files', {
      value: [createImageFile('queued-3.png')],
      configurable: true,
    })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })

    // Strict FIFO: second upload must not start until first completes
    expect(uploadSpy).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveFirst(createHostedImage('/object/img_strict_1'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(uploadSpy).toHaveBeenCalledTimes(2)
    expect(host.querySelector('.drive-tiptap-content img[src="/object/img_strict_1"]')).not.toBeNull()

    await act(async () => {
      resolveSecond(createHostedImage('/object/img_queued_2'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(uploadSpy).toHaveBeenCalledTimes(3)
    expect(host.querySelector('.drive-tiptap-content img[src="/object/img_queued_2"]')).not.toBeNull()

    await act(async () => {
      resolveThird(createHostedImage('/object/img_queued_3'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(host.querySelector('.drive-tiptap-content img[src="/object/img_queued_3"]')).not.toBeNull()
    expect(buttonWithLabel('发布留言').disabled).toBe(false)

    await click(buttonWithLabel('发布留言'))
    const submitted = onSubmit.mock.calls[0]?.[0] as string
    expect(submitted.indexOf('/object/img_strict_1')).toBeLessThan(submitted.indexOf('/object/img_queued_2'))
    expect(submitted.indexOf('/object/img_queued_2')).toBeLessThan(submitted.indexOf('/object/img_queued_3'))
  })

  it('resumes queued FIFO uploads automatically when busy toggles true mid-drain and flips back to false', async () => {
    let resolveFirst!: (dto: DriveHostedDocumentImageDto) => void
    let resolveSecond!: (dto: DriveHostedDocumentImageDto) => void
    const uploadSpy = vi
      .spyOn(driveBrowserApi, 'uploadHostedDocumentImage')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          }),
      )

    let setBusyExternal!: (nextBusy: boolean) => void
    const onSubmit = vi.fn()

    function ComposerWithBusyToggle() {
      const [value, setValue] = useState('')
      const [busy, setBusy] = useState(false)
      setBusyExternal = setBusy
      return (
        <DriveMessageRichComposer
          value={value}
          onChange={setValue}
          onSubmit={() => onSubmit(value)}
          busy={busy}
          label='留言正文'
          submitLabel='发布留言'
          imageUploadContext={{ kind: 'owner', itemId: 'doc-1', purpose: 'message' }}
        />
      )
    }

    await act(async () => {
      root.render(<ComposerWithBusyToggle />)
      await Promise.resolve()
    })

    const dropEvent = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(dropEvent, 'dataTransfer', {
      value: {
        files: [createImageFile('busy-1.png'), createImageFile('busy-2.png')],
      },
    })
    await act(async () => {
      host.querySelector('[data-drive-tiptap-message-editor]')!.parentElement!.dispatchEvent(dropEvent)
      await Promise.resolve()
    })

    expect(uploadSpy).toHaveBeenCalledTimes(1)
    expect(buttonWithLabel('发布留言').disabled).toBe(true)

    await act(async () => {
      setBusyExternal(true)
      await Promise.resolve()
    })

    await act(async () => {
      resolveFirst(createHostedImage('/object/img_busy_1'))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(host.querySelector('.drive-tiptap-content img[src="/object/img_busy_1"]')).not.toBeNull()
    expect(uploadSpy).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[role="status"]')?.textContent).toContain('上传中')
    expect(buttonWithLabel('提交中').disabled).toBe(true)

    await act(async () => {
      setBusyExternal(false)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(uploadSpy).toHaveBeenCalledTimes(2)
    expect(buttonWithLabel('发布留言').disabled).toBe(true)

    await act(async () => {
      resolveSecond(createHostedImage('/object/img_busy_2'))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(host.querySelector('.drive-tiptap-content img[src="/object/img_busy_2"]')).not.toBeNull()
    expect(host.querySelector('[role="status"]')).toBeNull()
    expect(buttonWithLabel('发布留言').disabled).toBe(false)

    await click(buttonWithLabel('发布留言'))
    const submitted = onSubmit.mock.calls[0]?.[0] as string
    expect(submitted).toContain('/object/img_busy_1')
    expect(submitted).toContain('/object/img_busy_2')
    expect(submitted.indexOf('/object/img_busy_1')).toBeLessThan(submitted.indexOf('/object/img_busy_2'))
  })

  it('Batch B #5: validates link URL schemes strictly against TipTap Link allowlist, preserves modal on rejection, and auto-focuses href input', async () => {
    const onSubmit = vi.fn()
    function Composer() {
      const [value, setValue] = useState('初始文本')
      return (
        <DriveMessageRichComposer
          value={value}
          onChange={setValue}
          onSubmit={() => onSubmit(value)}
          busy={false}
          label='留言正文'
          submitLabel='发布留言'
        />
      )
    }

    await act(async () => {
      root.render(<Composer />)
      await Promise.resolve()
    })

    await click(buttonWithLabel('链接'))
    const dialog = document.querySelector('[role="dialog"]')!
    const hrefInput = dialog.querySelector<HTMLInputElement>('input[name="href"]')!
    const textInput = dialog.querySelector<HTMLInputElement>('input[name="text"]')!
    expect(document.activeElement).toBe(hrefInput)

    for (const unsafeHref of [
      'javascript:alert(1)',
      'vbscript:msgbox(1)',
      'data:image/png;base64,AAAA',
      'blob:https://example.com/123',
      'file:///etc/passwd',
      'custom:foo',
    ]) {
      await inputTextField(hrefInput, unsafeHref)
      await inputTextField(textInput, '测试')
      await click(buttonWithLabel('确定'))
      expect(document.querySelector('[role="dialog"]')).not.toBeNull()
      expect(dialog.textContent).toContain('不支持该链接协议。')
    }

    for (const safeHref of [
      'mailto:team@example.com',
      'tel:+8613800138000',
      'ftp://files.example.com/a',
      'ftps://files.example.com/b',
      '/docs/guide',
      './local',
      '../parent',
      '#anchor-1',
    ]) {
      const activeDialog = document.querySelector('[role="dialog"]')!
      const currentHrefInput = activeDialog.querySelector<HTMLInputElement>('input[name="href"]')!
      const currentTextInput = activeDialog.querySelector<HTMLInputElement>('input[name="text"]')!
      await inputTextField(currentHrefInput, safeHref)
      await inputTextField(currentTextInput, `标签:${safeHref}`)
      await click(buttonWithLabel('确定'))
      expect(document.querySelector('[role="dialog"]')).toBeNull()
      await click(buttonWithLabel('链接'))
    }

    await click(buttonWithLabel('取消'))
    await click(buttonWithLabel('发布留言'))
    const submitted = onSubmit.mock.calls[0]?.[0] as string
    expect(submitted).toContain('mailto:team@example.com')
    expect(submitted).toContain('#anchor-1')
  })
})
