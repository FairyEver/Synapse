// @vitest-environment jsdom

import { Editor } from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import { DOMSerializer, Slice } from '@tiptap/pm/model'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDriveTipTapExtensions,
  DRIVE_TOP_LEVEL_SOURCE_META_TYPES,
  parseDriveImageCrossOrigin,
  parseDriveImageDecoding,
  parseDriveImageFetchPriority,
  parseDriveImageLoading,
  parseDriveImageReferrerPolicy,
  parsePositiveImageDimension,
  replaceEditorDocWithResetHistory,
  sanitizeDriveImageSrc,
  type DriveSourceMeta,
} from './tiptap-schema-extensions'
import { parseMarkdownToTipTapDoc, serializeTipTapDocToMarkdown } from './tiptap-markdown-codec'

const activeEditors: Editor[] = []

function createTestEditor(
  content?: Parameters<typeof Editor['prototype']['commands']['setContent']>[0],
  options?: Parameters<typeof createDriveTipTapExtensions>[0],
): Editor {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const editor = new Editor({
    element: host,
    extensions: createDriveTipTapExtensions(options),
    ...(content !== undefined ? { content } : {}),
  })
  activeEditors.push(editor)
  return editor
}

function renderDocToContainer(editor: Editor): HTMLDivElement {
  const container = document.createElement('div')
  const serializer = DOMSerializer.fromSchema(editor.schema)
  container.appendChild(serializer.serializeFragment(editor.state.doc.content))
  return container
}

afterEach(() => {
  for (const editor of activeEditors.splice(0)) {
    const host = editor.view.dom.parentElement
    editor.destroy()
    host?.remove()
  }
  vi.restoreAllMocks()
})

describe('tiptap-schema-extensions', () => {
  describe('schema nesting, attributes, and keyboard shortcuts', () => {
    it('allows full block nesting inside blockquote and listItem and preserves orderedList start', () => {
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'blockquote',
            content: [
              { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Quoted title' }] },
              {
                type: 'bulletList',
                content: [
                  {
                    type: 'listItem',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Nested bullet' }] }],
                  },
                ],
              },
              {
                type: 'codeBlock',
                attrs: { language: 'ts', meta: 'title="demo.ts"' },
                content: [{ type: 'text', text: 'const x = 1' }],
              },
              {
                type: 'blockquote',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Deep quote' }] }],
              },
            ],
          },
          {
            type: 'orderedList',
            attrs: { start: 3 },
            content: [
              {
                type: 'listItem',
                content: [
                  {
                    type: 'codeBlock',
                    attrs: { language: 'bash', meta: null },
                    content: [{ type: 'text', text: 'echo first-child-code' }],
                  },
                  {
                    type: 'blockquote',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item quote' }] }],
                  },
                  {
                    type: 'table',
                    content: [
                      {
                        type: 'tableRow',
                        content: [
                          {
                            type: 'tableHeader',
                            attrs: { textAlign: 'center' },
                            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Col' }] }],
                          },
                        ],
                      },
                      {
                        type: 'tableRow',
                        content: [
                          {
                            type: 'tableCell',
                            attrs: { textAlign: 'right' },
                            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Val' }] }],
                          },
                        ],
                      },
                    ],
                  },
                  { type: 'horizontalRule' },
                  { type: 'paragraph', content: [{ type: 'text', text: 'First para' }] },
                  { type: 'paragraph', content: [{ type: 'text', text: 'Second para' }] },
                ],
              },
            ],
          },
          {
            type: 'taskList',
            content: [
              {
                type: 'taskItem',
                attrs: { checked: true },
                content: [
                  { type: 'paragraph', content: [{ type: 'text', text: 'Task with nested quote' }] },
                  {
                    type: 'blockquote',
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task quote' }] }],
                  },
                ],
              },
            ],
          },
        ],
      })

      expect(editor.state.doc.child(0).type.name).toBe('blockquote')
      expect(editor.state.doc.child(0).childCount).toBe(4)

      const orderedList = editor.state.doc.child(1)
      expect(orderedList.type.name).toBe('orderedList')
      expect(orderedList.attrs.start).toBe(3)

      const listItem = orderedList.child(0)
      expect(listItem.childCount).toBe(6)
      expect(listItem.child(0).type.name).toBe('codeBlock')
      expect(listItem.child(0).attrs.language).toBe('bash')

      const codeBlockInQuote = editor.state.doc.child(0).child(2)
      expect(codeBlockInQuote.attrs.language).toBe('ts')
      expect(codeBlockInQuote.attrs.meta).toBe('title="demo.ts"')

      const container = renderDocToContainer(editor)
      const ol = container.querySelector('ol')
      expect(ol?.getAttribute('start')).toBe('3')
    })

    it('preserves tableCell and tableHeader textAlign and inserts hardBreak on Shift-Enter inside cells', () => {
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableHeader',
                    attrs: { textAlign: 'left' },
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H1' }] }],
                  },
                  {
                    type: 'tableHeader',
                    attrs: { textAlign: 'center' },
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H2' }] }],
                  },
                ],
              },
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    attrs: { textAlign: 'right' },
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'AlphaBeta' }] }],
                  },
                  {
                    type: 'tableCell',
                    attrs: { textAlign: null },
                    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Plain' }] }],
                  },
                ],
              },
            ],
          },
        ],
      })

      const container = renderDocToContainer(editor)
      const headers = container.querySelectorAll('th')
      const cells = container.querySelectorAll('td')
      expect(headers[0]?.style.textAlign).toBe('left')
      expect(headers[1]?.style.textAlign).toBe('center')
      expect(cells[0]?.style.textAlign).toBe('right')
      expect(cells[1]?.getAttribute('style')).toBeNull()

      let targetPos = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'AlphaBeta') {
          targetPos = pos + 'Alpha'.length
          return false
        }
        return undefined
      })
      expect(targetPos).toBeGreaterThan(0)
      editor.commands.setTextSelection(targetPos)

      const shiftEnterEvent = new KeyboardEvent('keydown', {
        key: 'Enter',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
      const handled = editor.view.someProp('handleKeyDown', (fn) => fn(editor.view, shiftEnterEvent))
      expect(handled).toBe(true)

      const firstBodyCell = editor.state.doc.child(0).child(1).child(0)
      const cellParagraph = firstBodyCell.child(0)
      expect(cellParagraph.childCount).toBe(3)
      expect(cellParagraph.child(0).text).toBe('Alpha')
      expect(cellParagraph.child(1).type.name).toBe('hardBreak')
      expect(cellParagraph.child(2).text).toBe('Beta')
    })

    it('disables aggressive link autolink, openOnClick, and linkOnPaste while preserving message mode table support', () => {
      const editor = createTestEditor(
        {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Visit ' }] }],
        },
        { mode: 'message', placeholder: '写下留言…' },
      )

      const linkExtension = editor.extensionManager.extensions.find((ext) => ext.name === 'link')
      expect(linkExtension?.options.autolink).toBe(false)
      expect(linkExtension?.options.openOnClick).toBe(false)
      expect(linkExtension?.options.linkOnPaste).toBe(false)

      editor.commands.setTextSelection(7)
      editor.commands.insertContent('https://example.com ')
      let hasLinkMark = false
      editor.state.doc.descendants((node) => {
        if (node.marks.some((mark) => mark.type.name === 'link')) hasLinkMark = true
      })
      expect(hasLinkMark).toBe(false)

      expect(editor.schema.nodes.table).toBeDefined()
      expect(editor.schema.nodes.tableCell).toBeDefined()
      expect(editor.schema.nodes.rawMarkdownBlock).toBeDefined()
    })
  })

  describe('driveImage node', () => {
    it('accepts full reference/html metadata and never emits empty title="" when title is null or empty', () => {
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'driveImage',
                attrs: {
                  src: './images/chart.png',
                  alt: '架构图',
                  title: null,
                  width: 320,
                  height: 180,
                  rawHtmlTag: '<img src="./images/chart.png" width="320" height="180" alt="架构图">',
                  referenceId: 'chart-ref',
                  referenceType: 'full',
                  referenceLabel: 'Chart-Ref',
                },
              },
              {
                type: 'driveImage',
                attrs: {
                  src: 'https://example.com/titled.png',
                  alt: 'Titled',
                  title: 'Diagram Title',
                  width: null,
                  height: null,
                  rawHtmlTag: null,
                  referenceId: null,
                  referenceType: null,
                  referenceLabel: null,
                },
              },
              {
                type: 'driveImage',
                attrs: {
                  src: './images/empty-title.png',
                  alt: 'Empty title',
                  title: '',
                },
              },
            ],
          },
        ],
      })

      const paragraph = editor.state.doc.child(0)
      const firstImage = paragraph.child(0)
      expect(firstImage.type.name).toBe('driveImage')
      expect(firstImage.attrs).toMatchObject({
        src: './images/chart.png',
        alt: '架构图',
        title: null,
        width: 320,
        height: 180,
        rawHtmlTag: '<img src="./images/chart.png" width="320" height="180" alt="架构图">',
        referenceId: 'chart-ref',
        referenceType: 'full',
        referenceLabel: 'Chart-Ref',
      })

      const container = renderDocToContainer(editor)
      const imgs = container.querySelectorAll('img')
      expect(imgs).toHaveLength(3)
      expect(imgs[0]?.getAttribute('src')).toBe('./images/chart.png')
      expect(imgs[0]?.getAttribute('alt')).toBe('架构图')
      expect(imgs[0]?.getAttribute('width')).toBe('320')
      expect(imgs[0]?.getAttribute('height')).toBe('180')
      expect(imgs[0]?.hasAttribute('title')).toBe(false)

      expect(imgs[1]?.getAttribute('title')).toBe('Diagram Title')
      expect(imgs[1]?.hasAttribute('width')).toBe(false)

      expect(imgs[2]?.hasAttribute('title')).toBe(false)
      expect(editor.getHTML()).not.toContain('title=""')
    })

    it('blocks unsafe javascript: and vbscript: image src URIs during HTML parsing and rendering', () => {
      const editor = createTestEditor(
        '<p><img src="javascript:alert(1)" alt="bad"><img src="vbscript:msgbox(1)" alt="bad2"><img src="./safe.png" alt="ok"></p>',
      )
      const paragraph = editor.state.doc.child(0)
      expect(paragraph.childCount).toBe(1)
      expect(paragraph.child(0).type.name).toBe('driveImage')
      expect(paragraph.child(0).attrs.src).toBe('./safe.png')

      const unsafeEditor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'driveImage', attrs: { src: 'javascript:alert(1)', alt: 'blocked' } }],
          },
        ],
      })
      const container = renderDocToContainer(unsafeEditor)
      expect(container.querySelector('img')?.hasAttribute('src')).toBe(false)
    })

    it('rejects all data: and blob: image URIs including uppercase/leading-space variants while allowing http/https/relative/upload placeholders', () => {
      const editor = createTestEditor(
        [
          '<p>',
          '<img src="data:image/svg+xml,<svg/>" alt="svg">',
          '<img src="DATA:image/png;base64,abc" alt="upper">',
          '<img src=" data:image/png;base64,abc" alt="spaced">',
          '<img src="blob:https://example.com/123" alt="blob">',
          '<img src=" https://example.com/ok.png " alt="https">',
          '<img src="http://example.com/ok.png" alt="http">',
          '<img src="./data.png" alt="rel">',
          '<img src="urn:drive-image-upload:temp-1" alt="upload">',
          '</p>',
        ].join(''),
      )

      const srcs: string[] = []
      editor.state.doc.child(0).forEach((node) => {
        if (node.type.name === 'driveImage') {
          srcs.push(String(node.attrs.src))
        }
      })
      expect(srcs).toEqual([
        'https://example.com/ok.png',
        'http://example.com/ok.png',
        './data.png',
        'urn:drive-image-upload:temp-1',
      ])

      expect(sanitizeDriveImageSrc('d\u000aata:image/svg+xml,<svg/>')).toBeNull()
      expect(sanitizeDriveImageSrc(' b\tlob:https://example.com/1')).toBeNull()
      expect(sanitizeDriveImageSrc('urn:drive-image-upload:temp-1')).toBe('urn:drive-image-upload:temp-1')
    })

    it('parses strictly positive integer image dimensions consistently and rejects <= 0 or non-numeric values', () => {
      expect(parsePositiveImageDimension(320)).toBe(320)
      expect(parsePositiveImageDimension(' 320 ')).toBe(320)
      expect(parsePositiveImageDimension(0)).toBeNull()
      expect(parsePositiveImageDimension(-5)).toBeNull()
      expect(parsePositiveImageDimension('0')).toBeNull()
      expect(parsePositiveImageDimension('-5')).toBeNull()
      expect(parsePositiveImageDimension('100%')).toBeNull()

      const editor = createTestEditor(
        '<p><img src="./a.png" width="320" height="0"><img src="./b.png" width="-5" height="180"><img src="./c.png" width="100%"></p>',
      )
      const paragraph = editor.state.doc.child(0)
      expect(paragraph.child(0).attrs.width).toBe(320)
      expect(paragraph.child(0).attrs.height).toBeNull()
      expect(paragraph.child(1).attrs.width).toBeNull()
      expect(paragraph.child(1).attrs.height).toBe(180)
      expect(paragraph.child(2).attrs.width).toBeNull()
    })

    it('normalizes valid loading/decoding attributes and rejects deprecated or invalid values', () => {
      expect(parseDriveImageLoading('lazy')).toBe('lazy')
      expect(parseDriveImageLoading(' EAGER ')).toBe('eager')
      expect(parseDriveImageLoading('auto')).toBeNull()
      expect(parseDriveImageLoading('invalid')).toBeNull()

      expect(parseDriveImageDecoding('async')).toBe('async')
      expect(parseDriveImageDecoding('SYNC')).toBe('sync')
      expect(parseDriveImageDecoding('auto')).toBe('auto')
      expect(parseDriveImageDecoding('invalid')).toBeNull()

      const editor = createTestEditor(
        '<p><img src="./a.png" loading="lazy" decoding="async"><img src="./b.png" loading="auto" decoding="bad"></p>',
      )
      const paragraph = editor.state.doc.child(0)
      expect(paragraph.child(0).attrs.loading).toBe('lazy')
      expect(paragraph.child(0).attrs.decoding).toBe('async')
      expect(paragraph.child(1).attrs.loading).toBeNull()
      expect(paragraph.child(1).attrs.decoding).toBeNull()

      const container = renderDocToContainer(editor)
      const imgs = container.querySelectorAll('img')
      expect(imgs[0]?.getAttribute('loading')).toBe('lazy')
      expect(imgs[0]?.getAttribute('decoding')).toBe('async')
      expect(imgs[1]?.hasAttribute('loading')).toBe(false)
      expect(imgs[1]?.hasAttribute('decoding')).toBe(false)
    })

    it('normalizes valid fetchpriority, referrerpolicy, and crossorigin attributes and rejects invalid values', () => {
      expect(parseDriveImageFetchPriority('HIGH')).toBe('high')
      expect(parseDriveImageFetchPriority('low')).toBe('low')
      expect(parseDriveImageFetchPriority('auto')).toBe('auto')
      expect(parseDriveImageFetchPriority('urgent')).toBeNull()

      expect(parseDriveImageReferrerPolicy('NO-REFERRER')).toBe('no-referrer')
      expect(parseDriveImageReferrerPolicy('strict-origin-when-cross-origin')).toBe('strict-origin-when-cross-origin')
      expect(parseDriveImageReferrerPolicy('invalid')).toBeNull()

      expect(parseDriveImageCrossOrigin('')).toBe('anonymous')
      expect(parseDriveImageCrossOrigin('ANONYMOUS')).toBe('anonymous')
      expect(parseDriveImageCrossOrigin('use-credentials')).toBe('use-credentials')
      expect(parseDriveImageCrossOrigin('invalid')).toBeNull()

      const editor = createTestEditor(
        '<p><img src="./a.png" fetchpriority="high" referrerpolicy="no-referrer" crossorigin><img src="./b.png" fetchpriority="urgent" referrerpolicy="bad" crossorigin="bad"></p>',
      )
      const paragraph = editor.state.doc.child(0)
      expect(paragraph.child(0).attrs.fetchPriority).toBe('high')
      expect(paragraph.child(0).attrs.referrerPolicy).toBe('no-referrer')
      expect(paragraph.child(0).attrs.crossOrigin).toBe('anonymous')
      expect(paragraph.child(1).attrs.fetchPriority).toBeNull()
      expect(paragraph.child(1).attrs.referrerPolicy).toBeNull()
      expect(paragraph.child(1).attrs.crossOrigin).toBeNull()

      const container = renderDocToContainer(editor)
      const imgs = container.querySelectorAll('img')
      expect(imgs[0]?.getAttribute('fetchpriority')).toBe('high')
      expect(imgs[0]?.getAttribute('referrerpolicy')).toBe('no-referrer')
      expect(imgs[0]?.getAttribute('crossorigin')).toBe('anonymous')
      expect(imgs[1]?.hasAttribute('fetchpriority')).toBe(false)
      expect(imgs[1]?.hasAttribute('referrerpolicy')).toBe(false)
      expect(imgs[1]?.hasAttribute('crossorigin')).toBe(false)
    })
  })

  describe('atomic passthrough nodes', () => {
    it('marks rawMarkdownBlock, rawMarkdownInline, htmlCommentBlock, and htmlCommentInline as atom:true with comment exclusion and never injects script DOM', () => {
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'rawMarkdownBlock',
            attrs: {
              kind: 'html',
              label: 'HTML 片段',
              raw: '<details><summary>Info</summary><script>alert(1)</script></details>',
            },
          },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Before ' },
              {
                type: 'rawMarkdownInline',
                attrs: {
                  kind: 'html',
                  raw: '<script>window.__xss=1</script>',
                },
              },
              { type: 'text', text: ' mid ' },
              {
                type: 'htmlCommentInline',
                attrs: { raw: '<!-- inline note -->' },
              },
              { type: 'text', text: ' after' },
            ],
          },
          {
            type: 'htmlCommentBlock',
            attrs: { raw: '<!-- block note -->' },
          },
        ],
      })

      for (const nodeName of [
        'rawMarkdownBlock',
        'rawMarkdownInline',
        'htmlCommentBlock',
        'htmlCommentInline',
      ] as const) {
        const nodeType = editor.schema.nodes[nodeName]
        expect(nodeType).toBeDefined()
        expect(nodeType.spec.atom).toBe(true)
        expect(nodeType.spec.selectable).toBe(true)
      }

      const container = renderDocToContainer(editor)
      expect(container.querySelectorAll('script')).toHaveLength(0)

      const excludedElements = container.querySelectorAll('[data-drive-markdown-comment-excluded="true"]')
      expect(excludedElements).toHaveLength(4)

      const commentBlock = container.querySelector('[data-drive-html-comment-block="true"]')
      expect(commentBlock?.getAttribute('data-drive-markdown-comment-excluded')).toBe('true')
      expect(commentBlock?.hasAttribute('hidden')).toBe(true)
      expect(commentBlock?.textContent).toBe('')

      const commentInline = container.querySelector('[data-drive-html-comment-inline="true"]')
      expect(commentInline?.getAttribute('data-drive-markdown-comment-excluded')).toBe('true')
      expect(commentInline?.hasAttribute('hidden')).toBe(true)
      expect(commentInline?.textContent).toBe('')
    })

    it('invokes all optional nodeViews factories when provided', () => {
      const nodeViews = {
        codeBlock: vi.fn(() => ({
          dom: document.createElement('div'),
          contentDOM: document.createElement('code'),
        })),
        driveImage: vi.fn(() => ({ dom: document.createElement('span') })),
        rawMarkdownBlock: vi.fn(() => ({ dom: document.createElement('div') })),
        rawMarkdownInline: vi.fn(() => ({ dom: document.createElement('span') })),
        htmlCommentBlock: vi.fn(() => ({ dom: document.createElement('div') })),
        htmlCommentInline: vi.fn(() => ({ dom: document.createElement('span') })),
      }
      const editor = createTestEditor(
        {
          type: 'doc',
          content: [
            { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: '1' }] },
            {
              type: 'paragraph',
              content: [
                { type: 'driveImage', attrs: { src: './a.png', alt: 'a' } },
                { type: 'rawMarkdownInline', attrs: { kind: 'link-reference', raw: '[a][b]' } },
                { type: 'htmlCommentInline', attrs: { raw: '<!-- x -->' } },
              ],
            },
            { type: 'rawMarkdownBlock', attrs: { kind: 'frontmatter', raw: '---\na: 1\n---' } },
            { type: 'htmlCommentBlock', attrs: { raw: '<!-- y -->' } },
          ],
        },
        { nodeViews },
      )

      expect(nodeViews.codeBlock).toHaveBeenCalledTimes(1)
      expect(nodeViews.driveImage).toHaveBeenCalledTimes(1)
      expect(nodeViews.rawMarkdownBlock).toHaveBeenCalledTimes(1)
      expect(nodeViews.rawMarkdownInline).toHaveBeenCalledTimes(1)
      expect(nodeViews.htmlCommentBlock).toHaveBeenCalledTimes(1)
      expect(nodeViews.htmlCommentInline).toHaveBeenCalledTimes(1)
      expect(editor.state.doc.child(0).type.name).toBe('codeBlock')
    })
  })

  describe('__sourceMeta global attribute and anti-cloning plugin (Review Focus #1)', () => {
    it('registers __sourceMeta on all top-level block types without rendering it to DOM', () => {
      expect(DRIVE_TOP_LEVEL_SOURCE_META_TYPES).toEqual(
        expect.arrayContaining([
          'paragraph',
          'heading',
          'blockquote',
          'bulletList',
          'orderedList',
          'taskList',
          'codeBlock',
          'horizontalRule',
          'table',
          'rawMarkdownBlock',
          'htmlCommentBlock',
        ]),
      )

      const meta: DriveSourceMeta = {
        id: 'top-1',
        sourceSlice: '# Heading',
        leadingSeparator: '',
        initialFingerprint: 'fp-heading',
      }
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'heading',
            attrs: { level: 1, __sourceMeta: meta },
            content: [{ type: 'text', text: 'Heading' }],
          },
        ],
      })

      expect(editor.state.doc.child(0).attrs.__sourceMeta).toEqual(meta)
      const html = editor.getHTML()
      expect(html).not.toContain('__sourceMeta')
      expect(html).not.toContain('fp-heading')
    })

    it('clears __sourceMeta on the newly created block when splitting a paragraph with splitBlock()', () => {
      const meta: DriveSourceMeta = {
        id: 'b1',
        sourceSlice: 'Hello world',
        leadingSeparator: '',
        initialFingerprint: 'fp-b1',
      }
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            attrs: { __sourceMeta: meta },
            content: [{ type: 'text', text: 'Hello world' }],
          },
        ],
      })

      // Place cursor between "Hello " and "world" (pos 1 is start of text)
      editor.commands.setTextSelection(1 + 'Hello '.length)
      const didSplit = editor.commands.splitBlock()
      expect(didSplit).toBe(true)

      expect(editor.state.doc.childCount).toBe(2)
      const firstBlock = editor.state.doc.child(0)
      const secondBlock = editor.state.doc.child(1)
      expect(firstBlock.textContent).toBe('Hello ')
      expect(secondBlock.textContent).toBe('world')

      expect(secondBlock.attrs.__sourceMeta).toBeNull()
      expect(firstBlock.attrs.__sourceMeta?.id).not.toBe(secondBlock.attrs.__sourceMeta?.id)
    })

    it('clears __sourceMeta on the new leading empty paragraph when splitting at offset 0', () => {
      const meta: DriveSourceMeta = {
        id: 'b1',
        sourceSlice: 'Keep me intact',
        leadingSeparator: '\n\n',
        initialFingerprint: 'fp-keep',
      }
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            attrs: { __sourceMeta: meta },
            content: [{ type: 'text', text: 'Keep me intact' }],
          },
        ],
      })

      editor.commands.setTextSelection(1)
      const didSplit = editor.commands.splitBlock()
      expect(didSplit).toBe(true)

      expect(editor.state.doc.childCount).toBe(2)
      expect(editor.state.doc.child(0).textContent).toBe('')
      expect(editor.state.doc.child(0).attrs.__sourceMeta).toBeNull()
      expect(editor.state.doc.child(1).textContent).toBe('Keep me intact')
      expect(editor.state.doc.child(1).attrs.__sourceMeta).toEqual(meta)
    })

    it('clears __sourceMeta on duplicated copies when pasting or inserting a cloned block after or before original', () => {
      const meta: DriveSourceMeta = {
        id: 'b1',
        sourceSlice: 'Original paragraph',
        leadingSeparator: '',
        initialFingerprint: 'fp-orig',
      }
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            attrs: { __sourceMeta: meta },
            content: [{ type: 'text', text: 'Original paragraph' }],
          },
        ],
      })

      // Simulate pasting a cloned copy after the original block
      const originalNode = editor.state.doc.child(0)
      const pasteAfterTr = editor.state.tr.replace(
        editor.state.doc.content.size,
        editor.state.doc.content.size,
        new Slice(originalNode.type.schema.nodes.doc.create(null, [originalNode.copy(originalNode.content)]).content, 0, 0),
      )
      editor.view.dispatch(pasteAfterTr)

      expect(editor.state.doc.childCount).toBe(2)
      expect(editor.state.doc.child(0).attrs.__sourceMeta).toEqual(meta)
      expect(editor.state.doc.child(1).attrs.__sourceMeta).toBeNull()

      // Now simulate pasting another cloned copy BEFORE the original block
      const pasteBeforeTr = editor.state.tr.replace(
        0,
        0,
        new Slice(originalNode.type.schema.nodes.doc.create(null, [originalNode.copy(originalNode.content)]).content, 0, 0),
      )
      editor.view.dispatch(pasteBeforeTr)

      expect(editor.state.doc.childCount).toBe(3)
      expect(editor.state.doc.child(0).attrs.__sourceMeta).toBeNull()
      expect(editor.state.doc.child(1).attrs.__sourceMeta).toEqual(meta)
      expect(editor.state.doc.child(2).attrs.__sourceMeta).toBeNull()
    })

    it('clears __sourceMeta if a top-level block is wrapped inside a container and supports clean undo/redo after splitBlock', () => {
      const meta: DriveSourceMeta = {
        id: 'b1',
        sourceSlice: 'Wrapped text',
        leadingSeparator: '',
        initialFingerprint: 'fp-wrap',
      }
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            attrs: { __sourceMeta: meta },
            content: [{ type: 'text', text: 'Wrapped text' }],
          },
        ],
      })

      editor.commands.setTextSelection(1 + 'Wrapped'.length)
      expect(editor.commands.splitBlock()).toBe(true)
      expect(editor.state.doc.childCount).toBe(2)
      expect(editor.state.doc.child(1).attrs.__sourceMeta).toBeNull()

      expect(editor.commands.undo()).toBe(true)
      expect(editor.state.doc.childCount).toBe(1)
      expect(editor.state.doc.child(0).textContent).toBe('Wrapped text')
      expect(editor.state.doc.child(0).attrs.__sourceMeta).toEqual(meta)

      expect(editor.commands.redo()).toBe(true)
      expect(editor.state.doc.childCount).toBe(2)
      expect(editor.state.doc.child(1).attrs.__sourceMeta).toBeNull()

      // Undo back to single paragraph, then wrap in blockquote
      expect(editor.commands.undo()).toBe(true)
      editor.commands.setTextSelection(1)
      expect(editor.commands.toggleBlockquote()).toBe(true)
      const blockquote = editor.state.doc.child(0)
      expect(blockquote.type.name).toBe('blockquote')
      expect(blockquote.child(0).attrs.__sourceMeta).toBeNull()
    })

    it('clears __sourceMeta on split heading blocks and keeps sibling blocks intact', () => {
      const headingMeta: DriveSourceMeta = {
        id: 'h1',
        sourceSlice: '# First Second',
        leadingSeparator: '',
        initialFingerprint: 'fp-h1',
      }
      const tailMeta: DriveSourceMeta = {
        id: 'p2',
        sourceSlice: 'Tail paragraph',
        leadingSeparator: '\n\n',
        initialFingerprint: 'fp-p2',
      }
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'heading',
            attrs: { level: 1, __sourceMeta: headingMeta },
            content: [{ type: 'text', text: 'First Second' }],
          },
          {
            type: 'paragraph',
            attrs: { __sourceMeta: tailMeta },
            content: [{ type: 'text', text: 'Tail paragraph' }],
          },
        ],
      })

      editor.commands.setTextSelection(1 + 'First '.length)
      expect(editor.commands.splitBlock()).toBe(true)

      expect(editor.state.doc.childCount).toBe(3)
      expect(editor.state.doc.child(0).attrs.__sourceMeta?.id).toBe('h1')
      expect(editor.state.doc.child(1).attrs.__sourceMeta).toBeNull()
      expect(editor.state.doc.child(2).attrs.__sourceMeta).toEqual(tailMeta)
    })

    it('allows code mark to coexist with link, bold, italic, and strike marks', () => {
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'OrderDTO',
                marks: [
                  { type: 'link', attrs: { href: 'https://example.com' } },
                  { type: 'code' },
                ],
              },
              {
                type: 'text',
                text: 'boldCode',
                marks: [{ type: 'bold' }, { type: 'italic' }, { type: 'strike' }, { type: 'code' }],
              },
            ],
          },
        ],
      })

      editor.state.doc.check()
      const paragraph = editor.state.doc.child(0)
      expect(paragraph.child(0).marks.map((mark) => mark.type.name).sort()).toEqual(['code', 'link'])
      expect(paragraph.child(1).marks.map((mark) => mark.type.name).sort()).toEqual([
        'bold',
        'code',
        'italic',
        'strike',
      ])
    })

    it('takes the O(1) fast path on inline textblock edits, propagates addToHistory:false on cleanup, and emits selectionUpdate on reset', () => {
      const meta: DriveSourceMeta = {
        id: 'p1',
        sourceSlice: 'Hello world',
        leadingSeparator: '',
        initialFingerprint: 'fp-p1',
      }
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            attrs: { __sourceMeta: meta },
            content: [{ type: 'text', text: 'Hello world' }],
          },
        ],
      })

      // Inline edit inside single textblock keeps __sourceMeta untouched without scanning doc children
      const forEachSpy = vi.spyOn(editor.state.doc, 'forEach')
      editor.commands.insertContentAt(6, '!')
      expect(forEachSpy).not.toHaveBeenCalled()
      expect(editor.state.doc.child(0).attrs.__sourceMeta).toEqual(meta)
      forEachSpy.mockRestore()

      // Non-history clone transaction propagates addToHistory:false to SourceMetaExtension cleanup
      const clonedNode = editor.state.doc.child(0)
      const nonHistoryCloneTr = editor.state.tr
        .replace(
          editor.state.doc.content.size,
          editor.state.doc.content.size,
          new Slice(clonedNode.type.schema.nodes.doc.create(null, [clonedNode.copy(clonedNode.content)]).content, 0, 0),
        )
        .setMeta('addToHistory', false)
      editor.view.dispatch(nonHistoryCloneTr)
      expect(editor.state.doc.childCount).toBe(2)
      expect(editor.state.doc.child(1).attrs.__sourceMeta).toBeNull()
      // Undo reverts the earlier inline edit ("!"), not the non-history clone + cleanup
      expect(editor.commands.undo()).toBe(true)
      expect(editor.state.doc.childCount).toBe(2)
      expect(editor.state.doc.child(0).textContent).toBe('Hello world')

      // replaceEditorDocWithResetHistory emits selectionUpdate when selection position changes and ignores destroyed editors
      editor.commands.setTextSelection(6)
      const selectionUpdates = vi.fn()
      const transactions = vi.fn()
      editor.on('selectionUpdate', selectionUpdates)
      editor.on('transaction', transactions)

      const replacementDoc = editor.schema.nodes.doc.create(null, [
        editor.schema.nodes.paragraph.create(null, [editor.schema.text('Fresh doc')]),
      ])
      replaceEditorDocWithResetHistory(editor, replacementDoc)
      expect(transactions).toHaveBeenCalledTimes(1)
      expect(selectionUpdates).toHaveBeenCalledTimes(1)
      expect(editor.state.doc.textContent).toBe('Fresh doc')

      // Replacing again when selection stays at position 1 does not spuriously emit selectionUpdate
      replaceEditorDocWithResetHistory(editor, replacementDoc)
      expect(transactions).toHaveBeenCalledTimes(2)
      expect(selectionUpdates).toHaveBeenCalledTimes(1)

      const destroyedHost = document.createElement('div')
      document.body.appendChild(destroyedHost)
      const destroyedEditor = new Editor({
        element: destroyedHost,
        extensions: createDriveTipTapExtensions(),
      })
      destroyedEditor.destroy()
      destroyedHost.remove()
      expect(() => replaceEditorDocWithResetHistory(destroyedEditor, replacementDoc)).not.toThrow()
    })
  })

  describe('list split and separator deletion keymaps', () => {
    function pressKey(editor: Editor, key: string): boolean {
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      })
      return Boolean(editor.view.someProp('handleKeyDown', (fn) => fn(editor.view, event)))
    }

    function findTextPos(editor: Editor, target: string, at: 'start' | 'end' = 'end'): number {
      let result = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === target) {
          result = at === 'end' ? pos + node.text.length : pos
          return false
        }
        return undefined
      })
      expect(result).toBeGreaterThan(0)
      return result
    }

    it('deletes the empty line and merges split bullet lists inside a blockquote on Backspace without bouncing', () => {
      const markdown = [
        '> ### 引用内嵌三级标题',
        '>',
        '> 引用第一段摘要。',
        '>',
        '> - 引用内列表项 A',
        '> - 引用内列表项 B',
        '>',
        '> ```json',
        '> {"mode": "tiptap"}',
        '> ```',
        '',
      ].join('\n')
      const editor = createTestEditor()
      const parsed = parseMarkdownToTipTapDoc(markdown, editor.schema)
      replaceEditorDocWithResetHistory(editor, parsed.doc)

      editor.commands.setTextSelection(findTextPos(editor, '引用内列表项 A', 'end'))
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(pressKey(editor, 'Enter')).toBe(true)

      const splitQuote = editor.state.doc.child(0)
      expect(splitQuote.type.name).toBe('blockquote')
      expect(splitQuote.childCount).toBe(6)
      expect(splitQuote.child(2).type.name).toBe('bulletList')
      expect(splitQuote.child(3).type.name).toBe('paragraph')
      expect(splitQuote.child(3).textContent).toBe('')
      expect(splitQuote.child(4).type.name).toBe('bulletList')

      // Separate history group as in real interactive typing (>500ms between split and Backspace)
      editor.view.dispatch(closeHistory(editor.state.tr))

      expect(pressKey(editor, 'Backspace')).toBe(true)

      expect(editor.state.doc.childCount).toBe(1)
      const mergedQuote = editor.state.doc.child(0)
      expect(mergedQuote.type.name).toBe('blockquote')
      expect(mergedQuote.childCount).toBe(4)
      expect(mergedQuote.child(2).type.name).toBe('bulletList')
      expect(mergedQuote.child(2).childCount).toBe(2)
      expect(mergedQuote.child(2).child(0).textContent).toBe('引用内列表项 A')
      expect(mergedQuote.child(2).child(1).textContent).toBe('引用内列表项 B')
      expect(mergedQuote.child(3).type.name).toBe('codeBlock')
      expect(editor.state.selection.$from.parent.textContent).toBe('引用内列表项 A')
      expect(editor.state.selection.$from.parentOffset).toBe('引用内列表项 A'.length)

      // Undo restores the split state in one step, and redo merges the lists back cleanly
      expect(editor.commands.undo()).toBe(true)
      expect(editor.state.doc.child(0).childCount).toBe(6)
      expect(editor.state.doc.child(0).child(3).type.name).toBe('paragraph')
      expect(editor.commands.redo()).toBe(true)
      expect(editor.state.doc.child(0).childCount).toBe(4)
      expect(editor.state.doc.child(0).child(2).childCount).toBe(2)
    })

    it('merges split ordered lists (top-level with start and inside blockquote) on Backspace and preserves numbering', () => {
      const markdown = [
        '3. 有序列表第三项',
        '4. 有序列表第四项',
        '',
        '   7. 嵌套有序列表第七项',
        '   8. 嵌套有序列表第八项',
        '',
      ].join('\n')
      const editor = createTestEditor()
      const parsed = parseMarkdownToTipTapDoc(markdown, editor.schema)
      replaceEditorDocWithResetHistory(editor, parsed.doc)

      editor.commands.setTextSelection(findTextPos(editor, '有序列表第三项', 'end'))
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(pressKey(editor, 'Enter')).toBe(true)

      expect(editor.state.doc.childCount).toBe(3)
      expect(editor.state.doc.child(0).type.name).toBe('orderedList')
      expect(editor.state.doc.child(1).type.name).toBe('paragraph')
      expect(editor.state.doc.child(2).type.name).toBe('orderedList')

      expect(pressKey(editor, 'Backspace')).toBe(true)

      expect(editor.state.doc.childCount).toBe(1)
      const mergedList = editor.state.doc.child(0)
      expect(mergedList.type.name).toBe('orderedList')
      expect(mergedList.attrs.start).toBe(3)
      expect(mergedList.childCount).toBe(2)
      expect(mergedList.child(0).textContent).toBe('有序列表第三项')
      expect(mergedList.child(1).child(0).textContent).toBe('有序列表第四项')

      const markers = Array.from(editor.view.dom.querySelectorAll('ol > li')).map((li) =>
        li.getAttribute('data-drive-list-marker'),
      )
      expect(markers).toEqual(['3.', '4.', '4.7', '4.8'])
      expect(serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, { docChanged: true })).toBe(markdown)

      // Also verify orderedList inside a blockquote
      const bqOrderedMd = '> 1. 第一步\n> 2. 第二步\n'
      const parsedBq = parseMarkdownToTipTapDoc(bqOrderedMd, editor.schema)
      replaceEditorDocWithResetHistory(editor, parsedBq.doc)
      editor.commands.setTextSelection(findTextPos(editor, '第一步', 'end'))
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(editor.state.doc.child(0).childCount).toBe(3)

      expect(pressKey(editor, 'Backspace')).toBe(true)
      expect(editor.state.doc.childCount).toBe(1)
      expect(editor.state.doc.child(0).type.name).toBe('blockquote')
      expect(editor.state.doc.child(0).childCount).toBe(1)
      expect(editor.state.doc.child(0).child(0).type.name).toBe('orderedList')
      expect(editor.state.doc.child(0).child(0).childCount).toBe(2)
    })

    it('merges split nested ordered lists and split task lists on Backspace', () => {
      const nestedMd = '3. 第三项\n4. 第四项\n\n   7. 嵌套七\n   8. 嵌套八\n'
      const editor = createTestEditor()
      replaceEditorDocWithResetHistory(editor, parseMarkdownToTipTapDoc(nestedMd, editor.schema).doc)

      editor.commands.setTextSelection(findTextPos(editor, '嵌套七', 'end'))
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(editor.state.doc.child(0).child(1).childCount).toBe(4)

      expect(pressKey(editor, 'Backspace')).toBe(true)
      const outerSecondItem = editor.state.doc.child(0).child(1)
      expect(outerSecondItem.childCount).toBe(2)
      expect(outerSecondItem.child(1).type.name).toBe('orderedList')
      expect(outerSecondItem.child(1).attrs.start).toBe(7)
      expect(outerSecondItem.child(1).childCount).toBe(2)
      expect(outerSecondItem.child(1).child(0).textContent).toBe('嵌套七')
      expect(outerSecondItem.child(1).child(1).textContent).toBe('嵌套八')

      // Task list split & merge
      const taskMd = '- [x] 任务 A\n- [ ] 任务 B\n'
      replaceEditorDocWithResetHistory(editor, parseMarkdownToTipTapDoc(taskMd, editor.schema).doc)
      editor.commands.setTextSelection(findTextPos(editor, '任务 A', 'end'))
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(editor.state.doc.childCount).toBe(3)

      expect(pressKey(editor, 'Backspace')).toBe(true)
      expect(editor.state.doc.childCount).toBe(1)
      expect(editor.state.doc.child(0).type.name).toBe('taskList')
      expect(editor.state.doc.child(0).childCount).toBe(2)
      expect(editor.state.doc.child(0).child(0).attrs.checked).toBe(true)
      expect(editor.state.doc.child(0).child(1).attrs.checked).toBe(false)
    })

    it('merges split lists on forward Delete and on Backspace at start of a non-empty separator paragraph', () => {
      const editor = createTestEditor()
      const bqMd = '> - 引用内列表项 A\n> - 引用内列表项 B\n'
      replaceEditorDocWithResetHistory(editor, parseMarkdownToTipTapDoc(bqMd, editor.schema).doc)
      editor.commands.setTextSelection(findTextPos(editor, '引用内列表项 A', 'end'))
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(pressKey(editor, 'Enter')).toBe(true)

      expect(pressKey(editor, 'Delete')).toBe(true)
      expect(editor.state.doc.childCount).toBe(1)
      expect(editor.state.doc.child(0).childCount).toBe(1)
      expect(editor.state.doc.child(0).child(0).type.name).toBe('bulletList')
      expect(editor.state.doc.child(0).child(0).childCount).toBe(2)
      expect(editor.state.selection.$from.parent.textContent).toBe('引用内列表项 B')
      expect(editor.state.selection.$from.parentOffset).toBe(0)

      // Non-empty separator paragraph between two ordered lists
      const nonEmptyMd = '1. 第一项\n\n中间正文\n\n1. 第二项\n'
      replaceEditorDocWithResetHistory(editor, parseMarkdownToTipTapDoc(nonEmptyMd, editor.schema).doc)
      editor.commands.setTextSelection(findTextPos(editor, '中间正文', 'start'))
      expect(pressKey(editor, 'Backspace')).toBe(true)

      expect(editor.state.doc.childCount).toBe(1)
      const merged = editor.state.doc.child(0)
      expect(merged.type.name).toBe('orderedList')
      expect(merged.childCount).toBe(2)
      expect(merged.child(0).textContent).toBe('第一项中间正文')
      expect(merged.child(1).textContent).toBe('第二项')
      expect(editor.state.selection.$from.parentOffset).toBe('第一项'.length)
    })

    it('keeps different list types separate, handles empty paragraph after list inside blockquote without looping, and does not hijack codeBlock Backspace', () => {
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'bulletList',
            content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '无序项' }] }] }],
          },
          { type: 'paragraph' },
          {
            type: 'orderedList',
            attrs: { start: 1 },
            content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '有序项' }] }] }],
          },
        ],
      })

      // Cursor inside empty paragraph between bulletList and orderedList
      const emptyParaPos = editor.state.doc.child(0).nodeSize + 1
      editor.commands.setTextSelection(emptyParaPos)
      expect(pressKey(editor, 'Backspace')).toBe(true)
      expect(editor.state.doc.childCount).toBe(2)
      expect(editor.state.doc.child(0).type.name).toBe('bulletList')
      expect(editor.state.doc.child(1).type.name).toBe('orderedList')

      // Blockquote with bulletList followed by empty paragraph and codeBlock (no second list)
      const bqTailMd = '> - 项 A\n>\n> ```json\n> {"ok": true}\n> ```\n'
      replaceEditorDocWithResetHistory(editor, parseMarkdownToTipTapDoc(bqTailMd, editor.schema).doc)
      editor.commands.setTextSelection(findTextPos(editor, '项 A', 'end'))
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(editor.state.doc.child(0).childCount).toBe(3)

      expect(pressKey(editor, 'Backspace')).toBe(true)
      expect(editor.state.doc.childCount).toBe(1)
      expect(editor.state.doc.child(0).type.name).toBe('blockquote')
      expect(editor.state.doc.child(0).childCount).toBe(2)
      expect(editor.state.doc.child(0).child(0).type.name).toBe('bulletList')
      expect(editor.state.doc.child(0).child(1).type.name).toBe('codeBlock')

      // 3 Enters inside blockquote > bulletList splits the blockquote via liftEmptyBlock, then 2 Backspaces rejoin blockquote and merge the split list
      const bqThreeEnterMd = '> - 列表项一\n> - 列表项二\n'
      replaceEditorDocWithResetHistory(editor, parseMarkdownToTipTapDoc(bqThreeEnterMd, editor.schema).doc)
      editor.commands.setTextSelection(findTextPos(editor, '列表项一', 'end'))
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(pressKey(editor, 'Enter')).toBe(true)
      expect(editor.state.doc.childCount).toBe(2)
      expect(editor.state.doc.child(0).type.name).toBe('blockquote')
      expect(editor.state.doc.child(1).type.name).toBe('blockquote')
      expect(editor.state.doc.child(1).child(0).type.name).toBe('paragraph')

      expect(pressKey(editor, 'Backspace')).toBe(true)
      expect(editor.state.doc.childCount).toBe(1)
      expect(editor.state.doc.child(0).childCount).toBe(3)

      expect(pressKey(editor, 'Backspace')).toBe(true)
      expect(editor.state.doc.childCount).toBe(1)
      expect(editor.state.doc.child(0).childCount).toBe(1)
      expect(editor.state.doc.child(0).child(0).type.name).toBe('bulletList')
      expect(editor.state.doc.child(0).child(0).childCount).toBe(2)

      // Non-empty paragraph right after a list inside a blockquote merges into the previous list item instead of lifting out of blockquote
      const bqNonEmptyAfterList = '> - 项一\n>\n> 后续正文\n'
      replaceEditorDocWithResetHistory(editor, parseMarkdownToTipTapDoc(bqNonEmptyAfterList, editor.schema).doc)
      editor.commands.setTextSelection(findTextPos(editor, '后续正文', 'start'))
      expect(pressKey(editor, 'Backspace')).toBe(true)
      expect(editor.state.doc.childCount).toBe(1)
      expect(editor.state.doc.child(0).type.name).toBe('blockquote')
      expect(editor.state.doc.child(0).childCount).toBe(1)
      expect(editor.state.doc.child(0).child(0).textContent).toBe('项一后续正文')

      // Empty codeBlock between two lists should NOT be deleted/merged by list separator Backspace
      const codeBetweenLists = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'bulletList',
            content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }] }],
          },
          { type: 'codeBlock', attrs: { language: null, meta: null } },
          {
            type: 'bulletList',
            content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B' }] }] }],
          },
        ],
      })
      const codePos = codeBetweenLists.state.doc.child(0).nodeSize + 1
      codeBetweenLists.commands.setTextSelection(codePos)
      pressKey(codeBetweenLists, 'Backspace')
      expect(codeBetweenLists.state.doc.childCount).toBe(3)
      expect(codeBetweenLists.state.doc.child(0).type.name).toBe('bulletList')
      expect(codeBetweenLists.state.doc.child(1).type.name).toBe('paragraph')
      expect(codeBetweenLists.state.doc.child(2).type.name).toBe('bulletList')
    })

    it('preserves hierarchical ordered list markers accurately during inline paragraph typing', () => {
      const editor = createTestEditor({
        type: 'doc',
        content: [
          {
            type: 'orderedList',
            attrs: { start: 1 },
            content: [
              {
                type: 'listItem',
                content: [
                  { type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
                  {
                    type: 'orderedList',
                    attrs: { start: 1 },
                    content: [
                      {
                        type: 'listItem',
                        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Nested' }] }],
                      },
                    ],
                  },
                ],
              },
              {
                type: 'listItem',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Second' }] }],
              },
            ],
          },
        ],
      })

      const firstPos = findTextPos(editor, 'First', 'end')
      editor.commands.insertContentAt(firstPos, ' edited')

      const markers = Array.from(editor.view.dom.querySelectorAll('li[data-drive-list-marker]')).map(
        (item) => item.getAttribute('data-drive-list-marker')
      )
      expect(markers).toEqual(['1.', '1.1', '2.'])
    })
  })
})
