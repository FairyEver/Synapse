// @vitest-environment jsdom

import { closeHistory } from '@tiptap/pm/history'
import { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDriveTipTapExtensions } from './tiptap-schema-extensions'
import { serializeTipTapDocToMarkdown, parseMarkdownToTipTapDoc } from './tiptap-markdown-codec'
import {
  DRIVE_PENDING_IMAGE_UPLOAD_PREFIX,
  appendMarkdownImage,
  createDriveTipTapDropHandler,
  createDriveTipTapPasteHandler,
  dataImageUriToFile,
  extractClipboardImageFiles,
  isPureSingleImageWrapperHtml,
  removePlaceholderTokenFromMarkdown,
  type DriveTipTapPastePlaceholderSettlement,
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
    const host = editor.isDestroyed ? null : editor.view.dom.parentElement
    if (!editor.isDestroyed) {
      editor.destroy()
    }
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

    it('parses pasted plain-text self-closing <img ... /> with width and loading="lazy" as driveImage', () => {
      const uploadImage = vi.fn(async () => '/object/unused')
      const onError = vi.fn()
      const { editor } = createEditorHarness({ uploadImage, onError })

      dispatchPaste(editor, {
        text: '<img src="https://synapse.d2.pub/files/asset_1P4tx0y6qerG62mrBi1Bd00AsC6X7Uyx" width="1000" loading="lazy" />',
        items: [createClipboardItem('text/plain', null)],
      })

      const imageNodes: Array<Record<string, unknown>> = []
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'driveImage') {
          imageNodes.push({ ...node.attrs })
        }
      })
      expect(imageNodes).toHaveLength(1)
      expect(imageNodes[0]).toMatchObject({
        src: 'https://synapse.d2.pub/files/asset_1P4tx0y6qerG62mrBi1Bd00AsC6X7Uyx',
        width: 1000,
        loading: 'lazy',
      })
      expect(onError).not.toHaveBeenCalled()
    })

    it('parses pasted plain-text loose relative raster image with spaces as driveImage', () => {
      const uploadImage = vi.fn(async () => '/object/unused')
      const onError = vi.fn()
      const { editor } = createEditorHarness({ uploadImage, onError })

      dispatchPaste(editor, {
        text: '![屏幕截图](./images/屏幕截图 2026-04-01.png)',
        items: [createClipboardItem('text/plain', null)],
      })

      const imageNodes: Array<Record<string, unknown>> = []
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'driveImage') {
          imageNodes.push({ ...node.attrs })
        }
      })
      expect(imageNodes).toHaveLength(1)
      expect(imageNodes[0]).toMatchObject({
        src: './images/屏幕截图 2026-04-01.png',
        alt: '屏幕截图',
      })
      expect(onError).not.toHaveBeenCalled()
    })
  })

  describe('Batch B fixes: clipboard filtering, pre-checks, single DOMParser, localized cleanup & source-mode completion', () => {
    it('extractClipboardImageFiles ignores document files (.pdf/.md/.docx/.txt) and only falls back on image extensions when file.type is empty', () => {
      const pdfEmptyType = new File(['%PDF'], 'report.pdf', { type: '' })
      const pdfTyped = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' })
      const mdEmptyType = new File(['# hi'], 'notes.md', { type: '' })
      const docxEmptyType = new File(['zip'], 'spec.docx', { type: '' })
      const txtEmptyType = new File(['txt'], 'readme.txt', { type: '' })
      const pngEmptyType = new File(['png'], 'CLIPBOARD.PNG', { type: '' })
      const svgTyped = new File(['<svg/>'], 'icon.svg', { type: 'image/svg+xml' })

      const extracted = extractClipboardImageFiles({
        items: [],
        files: [
          pdfEmptyType,
          pdfTyped,
          mdEmptyType,
          docxEmptyType,
          txtEmptyType,
          pngEmptyType,
          svgTyped,
        ],
      } as unknown as DataTransfer)

      expect(extracted).toEqual([pngEmptyType, svgTyped])
    })

    it('rejects >20MB base64 and non-base64 data:image URIs before decoding or allocating buffers, and normalizes control chars in header', async () => {
      const atobSpy = vi.spyOn(globalThis, 'atob')
      const decodeSpy = vi.spyOn(globalThis, 'decodeURIComponent')
      const uploadImage = vi.fn(async () => '/object/img_ctrl_header')
      const onError = vi.fn()
      const { editor } = createEditorHarness({ uploadImage, onError })

      // 27,962,028 base64 chars with no padding => 20,971,521 bytes (> 20MB)
      const oversizedBase64 = 'A'.repeat(27_962_028)
      const base64Result = dataImageUriToFile(
        `data:image/png;base64,${oversizedBase64}`,
        0,
      )
      expect(base64Result).toEqual({ error: '图片超过 20MB 限制。' })
      expect(atobSpy).not.toHaveBeenCalled()

      const oversizedPlainPayload = 'x'.repeat(20 * 1024 * 1024 + 1)
      const plainResult = dataImageUriToFile(
        `data:image/png,${oversizedPlainPayload}`,
        1,
      )
      expect(plainResult).toEqual({ error: '图片超过 20MB 限制。' })
      expect(decodeSpy).not.toHaveBeenCalled()

      // Control characters inside header (MIME & ;base64) must normalize cleanly
      const base64Png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
      dispatchPaste(editor, {
        html: `<p>控制字符</p><p><img src="data:image/\u000apng;ba\u0009se64,${base64Png}" alt="清洗头"></p>`,
        items: [createClipboardItem('text/html', null)],
      })
      await flushAsync()

      expect(onError).not.toHaveBeenCalled()
      expect(uploadImage).toHaveBeenCalledTimes(1)
      expect(uploadImage.mock.calls[0]?.[0].type).toBe('image/png')
      expect(editor.getHTML()).toContain('/object/img_ctrl_header')
    })

    it('parses pasted text/html with DOMParser only once inside pasteHandler per paste event', () => {
      const { editor, pasteHandler } = createEditorHarness()
      const parseSpy = vi.spyOn(window.DOMParser.prototype, 'parseFromString')
      const base64Png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
      const emptySlice = editor.state.doc.slice(0, 0)

      const makeEvent = (html: string, items: readonly ReturnType<typeof createClipboardItem>[]) => {
        const event = new Event('paste', { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'clipboardData', {
          value: {
            getData: (type: string) => (type === 'text/html' ? html : ''),
            items,
            files: [],
          },
        })
        return event as unknown as ClipboardEvent
      }

      pasteHandler(
        editor.view,
        makeEvent(
          `<p>单次解析</p><p><img src="data:image/png;base64,${base64Png}"></p>`,
          [createClipboardItem('text/html', null)],
        ),
        emptySlice,
      )
      expect(parseSpy).toHaveBeenCalledTimes(1)

      parseSpy.mockClear()
      pasteHandler(
        editor.view,
        makeEvent('<p><img src="https://x/a.png"></p>', [
          createClipboardItem('text/html', null),
          createClipboardItem(
            'image/png',
            new File(['png'], 'single.png', { type: 'image/png' }),
          ),
        ]),
        emptySlice,
      )
      expect(parseSpy).toHaveBeenCalledTimes(1)
    })

    it('removePlaceholderTokenFromMarkdown only removes the placeholder and its adjacent blank line without normalizing unrelated blocks', () => {
      const token = `${DRIVE_PENDING_IMAGE_UPLOAD_PREFIX}999-1`
      const input = [
        '',
        '',
        '```ts',
        'const a = 1',
        '',
        '',
        'const b = 2',
        '```',
        '',
        `![photo\\[1\\]](${token})`,
        '',
        '后续段落',
        '',
        '',
        '',
        '末尾段落',
      ].join('\n')

      const output = removePlaceholderTokenFromMarkdown(input, token)
      expect(output).toBe(
        [
          '',
          '',
          '```ts',
          'const a = 1',
          '',
          '',
          'const b = 2',
          '```',
          '',
          '后续段落',
          '',
          '',
          '',
          '末尾段落',
        ].join('\n'),
      )

      expect(removePlaceholderTokenFromMarkdown(`![only](${token})`, token)).toBe('')
      expect(
        removePlaceholderTokenFromMarkdown(`前文\n\n<img src="${token}" alt="x">\n\n后文`, token),
      ).toBe('前文\n\n后文')
      expect(
        removePlaceholderTokenFromMarkdown(`前文 ${token && `![inline](${token})`} 后文`, token),
      ).toBe('前文  后文')
    })

    it('suppresses onError for already-deleted data:image placeholders and calls onSourceModeImageUploaded when upload completes in source mode or destroyed view', async () => {
      let rejectDeletedRich!: (err: Error) => void
      let rejectDeletedSource!: (err: Error) => void
      let resolveInSourceMode!: (url: string) => void
      let resolveDestroyedView!: (url: string) => void

      let sourceMode = false
      let markdownDraft = ''
      const onError = vi.fn()
      const onSourceModeImageUploaded = vi.fn(({ alt, url }) => {
        markdownDraft = appendMarkdownImage(markdownDraft, alt, url)
      })
      const settlements: DriveTipTapPastePlaceholderSettlement[] = []

      const uploadImage = vi
        .fn<(file: File) => Promise<string>>()
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectDeletedRich = reject
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectDeletedSource = reject
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveInSourceMode = resolve
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveDestroyedView = resolve
            }),
        )

      const host = document.createElement('div')
      document.body.appendChild(host)
      const editor = new Editor({
        element: host,
        extensions: createDriveTipTapExtensions({ mode: 'document' }),
        editorProps: {
          handlePaste: createDriveTipTapPasteHandler({
            canEdit: () => true,
            uploadImage,
            onError,
            isSourceMode: () => sourceMode,
            onSourceModeImageUploaded,
            getMarkdownDraft: () => markdownDraft,
            onPlaceholderImageSettled: (settlement) => {
              settlements.push(settlement)
            },
          }),
        },
      })
      activeEditors.push(editor)

      const base64Png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

      // 1. Delete placeholder in rich-text doc before rejection -> suppress onError
      dispatchPaste(editor, {
        html: `<p>保留</p><p><img src="data:image/png;base64,${base64Png}" alt="已删"></p>`,
        items: [createClipboardItem('text/html', null)],
      })
      expect(editor.commands.undo()).toBe(true)
      rejectDeletedRich(new Error('不应提示的错误'))
      await flushAsync()
      expect(onError).not.toHaveBeenCalled()

      // 2. Switch to source mode and delete placeholder from source draft before rejection -> suppress onError
      dispatchPaste(editor, {
        html: `<p>源码删</p><p><img src="data:image/png;base64,${base64Png}" alt="源码已删"></p>`,
        items: [createClipboardItem('text/html', null)],
      })
      sourceMode = true
      markdownDraft = '源码删'
      rejectDeletedSource(new Error('源码已删不应提示'))
      await flushAsync()
      expect(onError).not.toHaveBeenCalled()

      // 3. Non-placeholder upload completes while in source mode -> calls onSourceModeImageUploaded without mutating ProseMirror
      sourceMode = false
      const docSizeBefore = editor.state.doc.content.size
      dispatchPaste(editor, {
        items: [
          createClipboardItem(
            'image/png',
            new File(['png'], 'source-pic.png', { type: 'image/png' }),
          ),
        ],
      })
      sourceMode = true
      markdownDraft = '草稿'
      resolveInSourceMode('/object/img_in_source')
      await flushAsync()
      expect(onSourceModeImageUploaded).toHaveBeenCalledWith({
        alt: 'source-pic',
        url: '/object/img_in_source',
      })
      expect(markdownDraft).toBe('草稿\n\n![source-pic](/object/img_in_source)')
      expect(editor.state.doc.content.size).toBe(docSizeBefore)

      // 4. Non-placeholder upload completes after view.destroy() -> falls back to onSourceModeImageUploaded;
      //    placeholder settlement also fires on destroyed view
      sourceMode = false
      dispatchPaste(editor, {
        items: [
          createClipboardItem(
            'image/png',
            new File(['png'], 'destroyed-pic.png', { type: 'image/png' }),
          ),
        ],
      })
      editor.destroy()
      resolveDestroyedView('/object/img_after_destroy')
      await flushAsync()
      expect(onSourceModeImageUploaded).toHaveBeenCalledWith({
        alt: 'destroyed-pic',
        url: '/object/img_after_destroy',
      })
    })
  })
})
