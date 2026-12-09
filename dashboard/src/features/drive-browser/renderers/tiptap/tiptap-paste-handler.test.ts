// @vitest-environment jsdom

import { closeHistory } from '@tiptap/pm/history'
import { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDriveTipTapExtensions } from './tiptap-schema-extensions'
import { serializeTipTapDocToMarkdown, parseMarkdownToTipTapDoc } from './tiptap-markdown-codec'
import {
  createDriveTipTapDropHandler,
  createDriveTipTapPasteHandler,
  isPureSingleImageWrapperHtml,
} from './tiptap-paste-handler'

const activeEditors: Editor[] = []

function installJsdomProseMirrorPolyfills() {
  if (typeof document.elementFromPoint !== 'function') {
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => activeEditors[activeEditors.length - 1]?.view.dom ?? document.body,
    })
  }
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
}

installJsdomProseMirrorPolyfills()

function createEditorHarness(options?: {
  readonly markdown?: string
  readonly canEdit?: () => boolean
  readonly uploadImage?: (file: File) => Promise<string>
  readonly onError?: (message: string) => void
}) {
  const host = document.createElement('div')
  document.body.appendChild(host)

  const canEdit = options?.canEdit ?? (() => true)
  const uploadImage = options?.uploadImage ?? vi.fn(async () => '/object/uploaded_default')
  const onError = options?.onError ?? vi.fn()

  const pasteHandler = createDriveTipTapPasteHandler({
    canEdit,
    uploadImage,
    onError,
  })
  const dropHandler = createDriveTipTapDropHandler({
    canEdit,
    uploadImage,
    onError,
  })

  const extensions = createDriveTipTapExtensions({ mode: 'document' })
  const editor = new Editor({
    element: host,
    editable: canEdit(),
    extensions,
    editorProps: {
      handlePaste: pasteHandler,
      handleDrop: dropHandler,
    },
  })

  if (options?.markdown !== undefined) {
    const parsed = parseMarkdownToTipTapDoc(options.markdown, editor.schema)
    editor.commands.setContent(parsed.doc.toJSON(), { emitUpdate: false })
  }

  activeEditors.push(editor)
  return { editor, host, uploadImage, onError, pasteHandler, dropHandler }
}

function createClipboardItem(type: string, file: File | null) {
  return {
    type,
    kind: file || type.startsWith('image/') ? 'file' : 'string',
    getAsFile: () => file,
  }
}

function dispatchPaste(
  editor: Editor,
  payload: {
    readonly text?: string
    readonly html?: string
    readonly items?: readonly ReturnType<typeof createClipboardItem>[]
    readonly files?: readonly File[]
    readonly shiftKey?: boolean
  },
): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  if (payload.shiftKey) {
    Object.defineProperty(event, 'shiftKey', { configurable: true, value: true })
  }
  const clipboardData = {
    getData: (type: string) => {
      if (type === 'text/plain' || type === 'Text') return payload.text ?? ''
      if (type === 'text/html') return payload.html ?? ''
      return ''
    },
    items: payload.items ?? [],
    files: payload.files ?? [],
  }
  Object.defineProperty(event, 'clipboardData', {
    configurable: true,
    value: clipboardData,
  })
  editor.view.dom.dispatchEvent(event)
  return event
}

function dispatchDrop(editor: Editor, files: readonly File[]): Event {
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clientX', { configurable: true, value: 0 })
  Object.defineProperty(event, 'clientY', { configurable: true, value: 0 })
  Object.defineProperty(event, 'dataTransfer', {
    configurable: true,
    value: {
      files,
      items: files.map((file) => createClipboardItem(file.type, file)),
      types: ['Files'],
      getData: () => '',
    },
  })
  editor.view.dom.dispatchEvent(event)
  return event
}

async function flushAsync() {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

afterEach(() => {
  for (const editor of activeEditors.splice(0)) {
    const host = editor.view.dom.parentElement
    editor.destroy()
    host?.remove()
  }
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('tiptap-paste-handler', () => {
  describe('text/plain Markdown smart paste & plain-text fallbacks', () => {
    it('parses Markdown headings and tables when clipboard only contains text/plain', () => {
      const { editor, uploadImage } = createEditorHarness()
      const markdown = '# 标题\n\n| A | B |\n| - | - |\n| 1 | 2 |'

      dispatchPaste(editor, { text: markdown })

      expect(uploadImage).not.toHaveBeenCalled()
      expect(editor.state.doc.childCount).toBe(2)
      expect(editor.state.doc.child(0).type.name).toBe('heading')
      expect(editor.state.doc.child(0).attrs.level).toBe(1)
      expect(editor.state.doc.child(0).textContent).toBe('标题')
      expect(editor.state.doc.child(1).type.name).toBe('table')
      expect(editor.state.doc.child(1).childCount).toBe(2)
      expect(editor.state.doc.child(1).textContent).toContain('A')
      expect(editor.state.doc.child(1).textContent).toContain('2')
    })

    it('keeps literal plain text when cursor is inside a codeBlock', () => {
      const { editor } = createEditorHarness({
        markdown: '```ts\nconst init = 1\n```',
      })
      // Place cursor inside the codeBlock
      editor.commands.setTextSelection(2)
      const markdown = '# 标题\n\n| A | B |\n| - | - |\n| 1 | 2 |'

      dispatchPaste(editor, { text: markdown })

      expect(editor.state.doc.childCount).toBe(1)
      expect(editor.state.doc.child(0).type.name).toBe('codeBlock')
      expect(editor.state.doc.child(0).textContent).toContain('# 标题')
      expect(editor.state.doc.child(0).textContent).toContain('| A | B |')
    })

    it('keeps literal plain text when Shift+Paste is used', () => {
      const { editor } = createEditorHarness()
      const markdown = '# 标题\n\n| A | B |\n| - | - |\n| 1 | 2 |'

      // Simulate Shift pressed on keydown followed by paste event
      editor.view.dom.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true, bubbles: true }),
      )
      dispatchPaste(editor, { text: markdown, shiftKey: true })

      let hasHeadingOrTable = false
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'heading' || node.type.name === 'table') {
          hasHeadingOrTable = true
        }
      })
      expect(hasHeadingOrTable).toBe(false)
      expect(editor.state.doc.textContent).toContain('# 标题')
      expect(editor.state.doc.textContent).toContain('| A | B |')
    })
  })

  describe('structured HTML vs image/* arbitration', () => {
    it('prefers structured HTML table over image/png screenshot when both are present (Excel/Feishu)', () => {
      const uploadImage = vi.fn(async () => '/object/should_not_upload')
      const { editor, onError } = createEditorHarness({ uploadImage })
      const screenshot = new File(['png-bytes'], 'table-screenshot.png', { type: 'image/png' })
      const html = [
        '<html><body>',
        '<table>',
        '<thead><tr><th>名称</th><th>状态</th></tr></thead>',
        '<tbody><tr><td>接口</td><td>通过</td></tr></tbody>',
        '</table>',
        '</body></html>',
      ].join('')

      dispatchPaste(editor, {
        html,
        text: '名称\t状态\n接口\t通过',
        items: [
          createClipboardItem('text/html', null),
          createClipboardItem('text/plain', null),
          createClipboardItem('image/png', screenshot),
        ],
      })

      expect(uploadImage).not.toHaveBeenCalled()
      expect(onError).not.toHaveBeenCalled()
      let tableCount = 0
      let imageCount = 0
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'table') tableCount += 1
        if (node.type.name === 'driveImage') imageCount += 1
      })
      expect(tableCount).toBe(1)
      expect(imageCount).toBe(0)
      expect(editor.state.doc.textContent).toContain('名称')
      expect(editor.state.doc.textContent).toContain('通过')
    })

    it('extracts embedded data:image/* from structured HTML, uploads to /object/<id>, and preserves https:// images', async () => {
      let resolveUpload!: (url: string) => void
      const uploadPromise = new Promise<string>((resolve) => {
        resolveUpload = resolve
      })
      const uploadImage = vi.fn(() => uploadPromise)
      const { editor, onError } = createEditorHarness({ uploadImage })
      const base64Png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
      const html = [
        '<div>',
        '<p>文档说明</p>',
        `<p><img src="data:image/png;base64,${base64Png}" alt="内嵌截图"></p>`,
        '<p><img src="https://cdn.example.com/diagram.png" alt="外链图"></p>',
        '</div>',
      ].join('')

      dispatchPaste(editor, {
        html,
        items: [createClipboardItem('text/html', null)],
      })

      expect(uploadImage).toHaveBeenCalledTimes(1)
      const uploadedFile = uploadImage.mock.calls[0]?.[0]
      expect(uploadedFile).toBeInstanceOf(File)
      expect(uploadedFile.type).toBe('image/png')
      expect(uploadedFile.size).toBeGreaterThan(0)

      // Before resolution: never store data: or blob: in ProseMirror doc
      const interimSrcs: string[] = []
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'driveImage') {
          interimSrcs.push(String(node.attrs.src ?? ''))
        }
      })
      expect(interimSrcs).toHaveLength(2)
      expect(interimSrcs.some((src) => src.startsWith('data:') || src.startsWith('blob:'))).toBe(false)
      expect(interimSrcs).toContain('https://cdn.example.com/diagram.png')

      resolveUpload('/object/img_data_123')
      await flushAsync()

      expect(onError).not.toHaveBeenCalled()
      const finalImages: { readonly src: string; readonly alt: string | null }[] = []
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'driveImage') {
          finalImages.push({
            src: String(node.attrs.src ?? ''),
            alt: typeof node.attrs.alt === 'string' ? node.attrs.alt : null,
          })
        }
      })
      expect(finalImages).toEqual([
        { src: '/object/img_data_123', alt: '内嵌截图' },
        { src: 'https://cdn.example.com/diagram.png', alt: '外链图' },
      ])
    })

    it('removes embedded data:image placeholder and calls onError when upload fails, preserving external https:// images', async () => {
      const uploadImage = vi.fn(async () => {
        throw new Error('图床服务异常')
      })
      const onError = vi.fn()
      const { editor } = createEditorHarness({ uploadImage, onError })
      const base64Png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
      const html = [
        '<p>标题文本</p>',
        `<p><img src="data:image/png;base64,${base64Png}" alt="失败图"></p>`,
        '<p><img src="https://cdn.example.com/keep.png" alt="保留图"></p>',
      ].join('')

      dispatchPaste(editor, {
        html,
        items: [createClipboardItem('text/html', null)],
      })

      await flushAsync()

      expect(onError).toHaveBeenCalledWith('图床服务异常')
      const remainingImages: string[] = []
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'driveImage') {
          remainingImages.push(String(node.attrs.src ?? ''))
        }
      })
      expect(remainingImages).toEqual(['https://cdn.example.com/keep.png'])
      const serialized = serializeTipTapDocToMarkdown(
        editor.state.doc,
        parseMarkdownToTipTapDoc('', editor.schema).context,
        { docChanged: true },
      )
      expect(serialized).not.toContain('data:')
      expect(serialized).not.toContain('blob:')
      expect(serialized).toContain('https://cdn.example.com/keep.png')
    })

    it('Review Focus #4: detects pure single-image wrapper HTML and uploads local image/* instead of pasting external img HTML', async () => {
      const uploadImage = vi.fn(async () => '/object/img_hosted_single')
      const { editor, onError } = createEditorHarness({ uploadImage })
      const imageFile = new File(['local-png'], 'copied.png', { type: 'image/png' })
      const html = "<html><body><img src='https://x/a.png'></body></html>"

      expect(isPureSingleImageWrapperHtml(html)).toBe(true)
      expect(
        isPureSingleImageWrapperHtml('<!--StartFragment--><a href="https://x"><img src="https://x/a.png"></a><!--EndFragment-->'),
      ).toBe(true)
      expect(
        isPureSingleImageWrapperHtml('<table><tr><td><img src="https://x/a.png"></td></tr></table>'),
      ).toBe(false)

      dispatchPaste(editor, {
        html,
        items: [
          createClipboardItem('text/html', null),
          createClipboardItem('image/png', imageFile),
        ],
      })

      await flushAsync()

      expect(uploadImage).toHaveBeenCalledTimes(1)
      expect(uploadImage).toHaveBeenCalledWith(imageFile)
      expect(onError).not.toHaveBeenCalled()
      const srcs: string[] = []
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'driveImage') {
          srcs.push(String(node.attrs.src ?? ''))
        }
      })
      expect(srcs).toEqual(['/object/img_hosted_single'])
    })
  })

  describe('pure image validation & drag-and-drop', () => {
    it('blocks oversized (>20 MB) or invalid MIME pasted images and invokes onError without uploading', async () => {
      const uploadImage = vi.fn(async () => '/object/never')
      const onError = vi.fn()
      const { editor } = createEditorHarness({ uploadImage, onError })

      const oversized = new File(['x'], 'huge.png', { type: 'image/png' })
      Object.defineProperty(oversized, 'size', { value: 21 * 1024 * 1024 })
      dispatchPaste(editor, {
        items: [createClipboardItem('image/png', oversized)],
      })
      await flushAsync()

      expect(uploadImage).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith('图片超过 20MB 限制。')

      onError.mockClear()
      const unsupported = new File(['<svg></svg>'], 'vector.svg', { type: 'image/svg+xml' })
      dispatchPaste(editor, {
        items: [createClipboardItem('image/svg+xml', unsupported)],
      })
      await flushAsync()

      expect(uploadImage).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledWith('格式不支持。')

      let imageCount = 0
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'driveImage') imageCount += 1
      })
      expect(imageCount).toBe(0)
    })

    it('uploads valid dropped image files and rejects invalid dropped files', async () => {
      const uploadImage = vi.fn(async () => '/object/dropped_img_1')
      const onError = vi.fn()
      const { editor } = createEditorHarness({ uploadImage, onError })
      const validFile = new File(['png-bytes'], 'diagram.png', { type: 'image/png' })

      dispatchDrop(editor, [validFile])
      await flushAsync()

      expect(uploadImage).toHaveBeenCalledWith(validFile)
      expect(onError).not.toHaveBeenCalled()
      const srcs: string[] = []
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'driveImage') srcs.push(String(node.attrs.src ?? ''))
      })
      expect(srcs).toEqual(['/object/dropped_img_1'])
    })

    it('strips unrecoverable blob: images from pasted HTML and reports an error without keeping blob: URLs', async () => {
      const uploadImage = vi.fn(async () => '/object/unused')
      const onError = vi.fn()
      const { editor } = createEditorHarness({ uploadImage, onError })
      const html = [
        '<p>保留段落</p>',
        '<p><img src="blob:https://example.com/1234-5678" alt="失效blob图"></p>',
        '<p><img src="https://cdn.example.com/safe.png" alt="合法外链"></p>',
      ].join('')

      dispatchPaste(editor, {
        html,
        items: [createClipboardItem('text/html', null)],
      })
      await flushAsync()

      expect(uploadImage).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalled()
      const srcs: string[] = []
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'driveImage') srcs.push(String(node.attrs.src ?? ''))
      })
      expect(srcs).toEqual(['https://cdn.example.com/safe.png'])
      expect(editor.state.doc.textContent).toContain('保留段落')
      const serialized = serializeTipTapDocToMarkdown(
        editor.state.doc,
        parseMarkdownToTipTapDoc('', editor.schema).context,
        { docChanged: true },
      )
      expect(serialized).not.toContain('blob:')
    })

    it('ignores stale upload rejections and completions once upload session changes', async () => {
      let rejectPending!: (err: Error) => void
      const uploadPromise = new Promise<string>((_resolve, reject) => {
        rejectPending = reject
      })
      let session = 1
      const onError = vi.fn()
      const host = document.createElement('div')
      document.body.appendChild(host)
      const editor = new Editor({
        element: host,
        extensions: createDriveTipTapExtensions({ mode: 'document' }),
        editorProps: {
          handlePaste: createDriveTipTapPasteHandler({
            canEdit: () => true,
            uploadImage: () => uploadPromise,
            onError,
            getUploadSession: () => session,
          }),
        },
      })
      activeEditors.push(editor)

      const base64Png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
      dispatchPaste(editor, {
        html: `<p>正文</p><p><img src="data:image/png;base64,${base64Png}" alt="待失效图"></p>`,
        items: [createClipboardItem('text/html', null)],
      })

      // Session advances (e.g. document switched / reloaded)
      session = 2
      rejectPending(new Error('图片上传已失效。'))
      await flushAsync()

      expect(onError).not.toHaveBeenCalled()
    })

    it('never resurrects urn:drive-image-upload: when executing undo after data:image upload resolves or fails', async () => {
      let resolveUpload!: (url: string) => void
      let resolveDirect!: (url: string) => void
      let rejectSecondUpload!: (err: Error) => void
      const uploadImage = vi
        .fn<((file: File) => Promise<string>)>()
        .mockImplementationOnce(
          () =>
            new Promise<string>((resolve) => {
              resolveUpload = resolve
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<string>((resolve) => {
              resolveDirect = resolve
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<string>((_resolve, reject) => {
              rejectSecondUpload = reject
            }),
        )
      const { editor } = createEditorHarness({ uploadImage })
      const base64Png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

      dispatchPaste(editor, {
        html: `<p>前文</p><p><img src="data:image/png;base64,${base64Png}" alt="上传图"></p>`,
        items: [createClipboardItem('text/html', null)],
      })

      resolveUpload('/object/img_undo_safe')
      await flushAsync()

      // Separate history group before subsequent typing so first undo reverts only typing
      // (preserving /object/img_undo_safe) and second undo removes the paste cleanly without urn:drive-image-upload:
      editor.view.dispatch(closeHistory(editor.state.tr))
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, '追加')
      expect(editor.commands.undo()).toBe(true)
      const afterFirstUndo = serializeTipTapDocToMarkdown(
        editor.state.doc,
        parseMarkdownToTipTapDoc('', editor.schema).context,
        { docChanged: true },
      )
      expect(afterFirstUndo).toContain('/object/img_undo_safe')
      expect(afterFirstUndo).not.toContain('urn:drive-image-upload:')

      expect(editor.commands.undo()).toBe(true)
      const afterSecondUndo = serializeTipTapDocToMarkdown(
        editor.state.doc,
        parseMarkdownToTipTapDoc('', editor.schema).context,
        { docChanged: true },
      )
      expect(afterSecondUndo).not.toContain('urn:drive-image-upload:')
      expect(afterSecondUndo).not.toContain('/object/img_undo_safe')

      // Direct undo immediately after resolved upload (no extra typing) must also never restore urn:
      dispatchPaste(editor, {
        html: `<p>直撤</p><p><img src="data:image/png;base64,${base64Png}" alt="直撤图"></p>`,
        items: [createClipboardItem('text/html', null)],
      })
      resolveDirect('/object/img_direct_undo')
      await flushAsync()
      expect(editor.commands.undo()).toBe(true)
      const afterDirectUndo = serializeTipTapDocToMarkdown(
        editor.state.doc,
        parseMarkdownToTipTapDoc('', editor.schema).context,
        { docChanged: true },
      )
      expect(afterDirectUndo).not.toContain('urn:drive-image-upload:')
      expect(afterDirectUndo).not.toContain('/object/img_direct_undo')

      // Failed upload removal must also stay out of history so undo cannot resurrect placeholder URIs
      dispatchPaste(editor, {
        html: `<p>失败前文</p><p><img src="data:image/png;base64,${base64Png}" alt="失败占位"></p>`,
        items: [createClipboardItem('text/html', null)],
      })
      rejectSecondUpload(new Error('上传失败'))
      await flushAsync()

      editor.commands.undo()
      const afterFailedUndo = serializeTipTapDocToMarkdown(
        editor.state.doc,
        parseMarkdownToTipTapDoc('', editor.schema).context,
        { docChanged: true },
      )
      expect(afterFailedUndo).not.toContain('urn:drive-image-upload:')
    })

    it('preserves firstError when mixed HTML paste contains blob:/control-char images alongside valid data:image uploads', async () => {
      const errors: (string | null)[] = []
      let resolveValid!: (url: string) => void
      const onError = vi.fn((message: string | null) => {
        errors.push(message)
      })
      const uploadImage = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            // Mirrors useDriveDocumentImageUpload calling onError(null) synchronously at upload start
            onError(null)
            resolveValid = resolve
          }),
      )
      const { editor } = createEditorHarness({
        uploadImage,
        onError: onError as (message: string) => void,
      })
      const base64Png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

      dispatchPaste(editor, {
        html: [
          '<p>混合粘贴</p>',
          '<p><img src="b\u000alob:https://example.com/obfuscated" alt="混淆blob"></p>',
          `<p><img src="da\u0009ta:image/png;base64,${base64Png}" alt="混淆valid"></p>`,
        ].join(''),
        items: [createClipboardItem('text/html', null)],
      })

      // Final synchronous error call must still carry the blob error (not wiped by onError(null))
      expect(errors.at(-1)).toBe('不支持直接粘贴本地 blob 图片，请重新复制图片或通过上传插入。')

      resolveValid('/object/img_mixed_valid')
      await flushAsync()

      const srcs: string[] = []
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'driveImage') srcs.push(String(node.attrs.src ?? ''))
      })
      expect(srcs).toEqual(['/object/img_mixed_valid'])
      expect(editor.getHTML()).not.toContain('blob:')
      expect(editor.getHTML()).not.toContain('data:')
    })
  })
})
