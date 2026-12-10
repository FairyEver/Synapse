// @vitest-environment jsdom

import { Editor, getSchema } from '@tiptap/react'
import { afterEach, describe, expect, it } from 'vitest'
import { createDriveTipTapExtensions, type DriveSourceMeta } from './tiptap-schema-extensions'
import {
  computeTipTapBlockFingerprint,
  parseMarkdownToTipTapDoc,
  parsePastedMarkdownFragment,
  serializeTipTapDocToMarkdown,
  splitDanglingImageReferencesInText,
} from './tiptap-markdown-codec'

const activeEditors: Editor[] = []

function createEditor(content?: Parameters<Editor['commands']['setContent']>[0]): Editor {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const editor = new Editor({
    element: host,
    extensions: createDriveTipTapExtensions(),
    ...(content !== undefined ? { content } : {}),
  })
  activeEditors.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of activeEditors.splice(0)) {
    const host = editor.view.dom.parentElement
    editor.destroy()
    host?.remove()
  }
})

describe('tiptap-markdown-codec', () => {
  const schema = getSchema(createDriveTipTapExtensions())

  describe('byte-identical lossless round-trip on golden samples', () => {
    const commonMarkSamples = [
      '<你好>，金额 <= 1000。',
      '返回 List<OrderDTO> 和 CommonResult<PageResult<RespVO>>。',
      '未闭合 <Callout>，表达式 {value}，结尾 <',
      '<https://example.com/a?q=1>\n\n联系 <user@example.com>',
      '<span title="a <= b">HTML</span>\n\n<div>\n原始 HTML\n</div>',
      '正文 <!-- inline -->\n\n<!-- block\n<你好> <=\n-->',
      '| A | B |\n| --- | --- |\n| 第一行<br>第二行 | List<OrderDTO> |',
      '![相对图片](./images/chart.png "说明")\n\n![托管图片](/object/image-id)',
      '<img src="./images/chart.png" alt="图" title="说明">',
      '<img src="./chart.png" width="100%" alt="图">',
      '<img src="./chart.png?a=&quot;hi&quot;" width="20" alt="图">',
      '<img src="x" onerror="alert(1)">\n<script>alert(2)</script>\n尾部内容',
      '行内 `<你好> <= <br>`\n\n```html\n<你好>\n<br>\n<!-- code -->\n```',
      '3. 起始第三项\n4. 第二项\n\n   7. 嵌套从七开始',
    ]

    const mdxCrashSamples = [
      // Reference links (full / collapsed / shortcut) and reference images
      '请查看 [架构文档][doc]、[快捷文档] 与 [doc][]，以及附图 ![架构图][pic]。\n\n[doc]: https://example.com/arch "架构"\n[快捷文档]: https://example.com/quick\n[pic]: ./arch.png "架构图"',
      // GFM footnotes with multi-line definitions
      '正文引用脚注[^1] 和命名脚注[^note]。\n\n[^1]: 第一行脚注\n    续行内容\n\n[^note]: 第二条脚注',
      // YAML & TOML frontmatter
      '---\ntitle: 接口设计\ntags:\n  - drive\n  - tiptap\n---\n\n# 标题',
      '+++\ntitle = "TOML 文档"\ndraft = false\n+++\n\n正文段落',
      // Blockquote nesting headings, lists, code blocks, tables, and nested blockquotes
      '> ## 引用内标题\n>\n> * 列表项 A\n> * 列表项 B\n>\n> ```ts\n> const quoted = true\n> ```\n>\n> > 深层嵌套引用\n> > | K | V |\n> > | - | - |\n> > | a | b |',
      // List items nesting code blocks, blockquotes, tables, thematic breaks, and multiple paragraphs
      '1. 首段说明\n\n   第二段补充\n\n   ```bash\n   echo "nested"\n   ```\n\n   > 列表项内引用\n\n   ---\n\n   | 列1 | 列2 |\n   | :--- | ---: |\n   | 1 | 2 |',
      // Mixed plain and task list items
      '* 普通第一项\n* [ ] 未完成任务\n* [x] 已完成任务\n* 普通末项',
      '3. 编号普通项\n4. [ ] 编号任务项\n5. 编号恢复项',
      // Ragged table
      '| H1 | H2 |\n| :--- | ---: |\n| c1 | c2 | c3 | ![extra](./x.png) |',
      // Long doc with Mermaid + <details> + extra blank lines
      '---\ntitle: 流程说明\n---\n\n\n```mermaid\nflowchart TD\n  A[开始] --> B[结束]\n```\n\n<details>\n<summary>展开技术细节</summary>\n\n详细说明 `List<OrderDTO>`。\n\n</details>\n',
      // Windows CRLF with and without trailing newline
      '---\r\ntitle: Windows\r\n---\r\n\r\n# 标题\r\n\r\n* 第一行\r\n* [ ] 任务\r\n',
      '首段 CRLF\r\n\r\n次段无尾换行',
      // Empty & whitespace-only
      '',
      '\n\n',
    ]

    it.each([...commonMarkSamples, ...mdxCrashSamples])(
      'preserves exact source bytes on unchanged export: %j',
      (markdown) => {
        const parsed = parseMarkdownToTipTapDoc(markdown, schema)
        parsed.doc.check()

        expect(
          serializeTipTapDocToMarkdown(parsed.doc, parsed.context, { docChanged: false }),
        ).toBe(markdown)
        expect(
          serializeTipTapDocToMarkdown(parsed.doc, parsed.context, { docChanged: true }),
        ).toBe(markdown)
      },
    )

    it('splits mixed plain/task lists into editable ProseMirror list nodes while restoring original slice when unmodified', () => {
      const markdown = '* 普通项\n* [ ] 任务项\n* [x] 完成项\n* 尾部普通项'
      const parsed = parseMarkdownToTipTapDoc(markdown, schema)
      parsed.doc.check()

      expect(parsed.doc.childCount).toBe(3)
      expect(parsed.doc.child(0).type.name).toBe('bulletList')
      expect(parsed.doc.child(1).type.name).toBe('taskList')
      expect(parsed.doc.child(2).type.name).toBe('bulletList')

      expect(
        serializeTipTapDocToMarkdown(parsed.doc, parsed.context, { docChanged: true }),
      ).toBe(markdown)
    })
  })

  describe('dirty-block-only minimal diff serialization', () => {
    it('re-serializes only the modified top-level block and preserves untouched blocks and separators byte-for-byte', () => {
      const frontmatter = '---\ntitle: 研发规格\nversion: 2\n---'
      const starList = '* 第一条\n* 第二条'
      const thirdParagraph = '请先阅读 [接口规范][spec] 后再评审。'
      const mermaidBlock = '```mermaid\nflowchart LR\n  Client --> Gateway\n```'
      const complexTable = '| 字段   | 对齐   |   数值 |\n| :----- | :----: | -----: |\n| amount | center |   1000 |'
      const definition = '[spec]: https://example.com/spec "Spec"'

      const original = [
        frontmatter,
        '\n\n\n',
        starList,
        '\n\n',
        thirdParagraph,
        '\n\n',
        mermaidBlock,
        '\n\n\n',
        complexTable,
        '\n\n',
        definition,
        '\n',
      ].join('')

      const parsed = parseMarkdownToTipTapDoc(original, schema)
      const editor = createEditor(parsed.doc.toJSON())

      // Locate block 3 (index 2) and append text inside the paragraph
      let insertPos = -1
      const thirdNode = editor.state.doc.child(2)
      expect(thirdNode.type.name).toBe('paragraph')
      let offset = 0
      for (let i = 0; i < 2; i++) offset += editor.state.doc.child(i).nodeSize
      insertPos = offset + thirdNode.nodeSize - 1

      editor.commands.insertContentAt(insertPos, '补充说明')

      const exported = serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, {
        docChanged: true,
      })

      // Blocks 1 & 2 keep their original \n\n\n separator; blocks 4, 5, 6 keep \n\n\n and \n\n verbatim
      expect(exported).toContain(`${frontmatter}\n\n\n${starList}`)
      expect(exported).toContain(`${mermaidBlock}\n\n\n${complexTable}\n\n${definition}\n`)
      expect(exported).toContain('请先阅读 [接口规范][spec] 后再评审。补充说明')
      expect(exported).not.toContain('- 第一条')
      // Verify untouched blocks match exact byte substrings
      expect(exported.startsWith(`${frontmatter}\n\n\n${starList}\n\n`)).toBe(true)
      expect(exported.endsWith(`\n\n${mermaidBlock}\n\n\n${complexTable}\n\n${definition}\n`)).toBe(true)
    })

    it('preserves untouched parts when editing only one item group in a mixed plain/task list', () => {
      const original = '* 普通项\n* [ ] 待办项\n* 尾部普通项'
      const parsed = parseMarkdownToTipTapDoc(original, schema)
      const editor = createEditor(parsed.doc.toJSON())

      // Modify only the last bulletList block (child index 2) inside its item paragraph
      const lastChild = editor.state.doc.child(2)
      let textEndPos = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === '尾部普通项') {
          textEndPos = pos + node.text.length
          return false
        }
        return undefined
      })
      expect(lastChild.type.name).toBe('bulletList')
      expect(textEndPos).toBeGreaterThan(0)
      editor.commands.insertContentAt(textEndPos, '已更新')

      const exported = serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, {
        docChanged: true,
      })

      expect(exported).toContain('* 普通项\n* [ ] 待办项')
      expect(exported).toContain('尾部普通项已更新')
      expect(exported.match(/待办项/gu)?.length).toBe(1)
    })
  })

  describe('Review Focus #5: inline generics vs real HTML on the same line', () => {
    it('keeps <OrderDTO> as editable text and <kbd>/<script> as atomic rawMarkdownInline across edit & reopen', () => {
      const input = '返回 List<OrderDTO> 和 <kbd>Ctrl+S</kbd> 及 <script>alert(1)</script>'
      const parsed = parseMarkdownToTipTapDoc(input, schema)
      parsed.doc.check()

      const paragraph = parsed.doc.child(0)
      expect(paragraph.type.name).toBe('paragraph')

      const textChunks: string[] = []
      const rawInlines: Array<{ readonly raw: string; readonly kind: string }> = []
      paragraph.forEach((child) => {
        if (child.isText && child.text) textChunks.push(child.text)
        if (child.type.name === 'rawMarkdownInline') {
          rawInlines.push({ raw: String(child.attrs.raw), kind: String(child.attrs.kind) })
        }
      })

      expect(textChunks.join('')).toContain('List<OrderDTO>')
      expect(rawInlines.map((item) => item.raw)).toEqual(['<kbd>', '</kbd>', '<script>', '</script>'])
      expect(rawInlines.every((item) => item.kind === 'html')).toBe(true)

      // Append text inside the same dirty paragraph so remark-stringify runs on it
      const editor = createEditor(parsed.doc.toJSON())
      editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize - 1, '，已校验')

      const exported = serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, {
        docChanged: true,
      })
      expect(exported).toBe(
        '返回 List<OrderDTO> 和 <kbd>Ctrl+S</kbd> 及 <script>alert(1)</script>，已校验',
      )
      expect(exported).not.toContain('\\<')

      // Reopen and verify <OrderDTO> is still plain text, never rawMarkdownInline
      const reopened = parseMarkdownToTipTapDoc(exported, schema)
      reopened.doc.check()
      const reopenedRawInlines: string[] = []
      const reopenedTexts: string[] = []
      reopened.doc.child(0).forEach((child) => {
        if (child.isText && child.text) reopenedTexts.push(child.text)
        if (child.type.name === 'rawMarkdownInline') reopenedRawInlines.push(String(child.attrs.raw))
      })
      expect(reopenedTexts.join('')).toContain('List<OrderDTO>')
      expect(reopenedRawInlines).toEqual(['<kbd>', '</kbd>', '<script>', '</script>'])
    })

    it('never emits spurious backslashes for <你好>, <= 1000, a < b && c > d, <Callout>, <T>, or {value} when paragraph is edited', () => {
      const input = '<你好>，金额 <= 1000，a < b && c > d，类型 CommonResult<PageResult<RespVO>> 与 <T>，未闭合 <Callout>，表达式 {value}'
      const parsed = parseMarkdownToTipTapDoc(input, schema)
      const editor = createEditor(parsed.doc.toJSON())
      editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize - 1, '。')

      const exported = serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, {
        docChanged: true,
      })

      expect(exported).toBe(`${input}。`)
      expect(exported).not.toContain('\\<')
      expect(exported).not.toContain('\\{')
    })
  })

  describe('images, imageReference, and HTML <img> safety', () => {
    it('resolves defined imageReference into driveImage with reference metadata', () => {
      const markdown = '![图][pic]\n\n[pic]: ./a.png "说明"'
      const parsed = parseMarkdownToTipTapDoc(markdown, schema)
      parsed.doc.check()

      const firstPara = parsed.doc.child(0)
      expect(firstPara.type.name).toBe('paragraph')
      const imageNode = firstPara.child(0)
      expect(imageNode.type.name).toBe('driveImage')
      expect(imageNode.attrs.src).toBe('./a.png')
      expect(imageNode.attrs.alt).toBe('图')
      expect(imageNode.attrs.title).toBe('说明')
      expect(imageNode.attrs.referenceId).toBe('pic')
      expect(imageNode.attrs.referenceType).toBe('full')
      expect(imageNode.attrs.referenceLabel).toBe('pic')

      const defBlock = parsed.doc.child(1)
      expect(defBlock.type.name).toBe('rawMarkdownBlock')
      expect(defBlock.attrs.kind).toBe('definition')
    })

    it('degrades dangling or unsafe-scheme imageReference to rawMarkdownInline', () => {
      const markdown = '![图][missing]'
      const parsed = parseMarkdownToTipTapDoc(markdown, schema)
      parsed.doc.check()

      const inline = parsed.doc.child(0).child(0)
      expect(inline.type.name).toBe('rawMarkdownInline')
      expect(inline.attrs.kind).toBe('image-reference')
      expect(inline.attrs.raw).toBe('![图][missing]')

      const unsafeDef = parseMarkdownToTipTapDoc('![bad][js]\n\n[js]: javascript:alert(1)', schema)
      unsafeDef.doc.check()
      const unsafeInline = unsafeDef.doc.child(0).child(0)
      expect(unsafeInline.type.name).toBe('rawMarkdownInline')
      expect(unsafeInline.attrs.kind).toBe('image-reference')
      expect(unsafeInline.attrs.raw).toBe('![bad][js]')
    })

    it('maps pure safe <img> to driveImage and unsafe/disallowed <img> to rawMarkdownInline', () => {
      const safeDoc = parseMarkdownToTipTapDoc('<img src="./a.png" width="120" alt="图">', schema)
      safeDoc.doc.check()
      const safeParagraph = safeDoc.doc.child(0)
      expect(safeParagraph.type.name).toBe('paragraph')
      const safeImage = safeParagraph.child(0)
      expect(safeImage.type.name).toBe('driveImage')
      expect(safeImage.attrs.src).toBe('./a.png')
      expect(safeImage.attrs.width).toBe(120)
      expect(safeImage.attrs.alt).toBe('图')
      expect(safeImage.attrs.rawHtmlTag).toBe('<img src="./a.png" width="120" alt="图">')

      const unsafeStandalone = parseMarkdownToTipTapDoc('<img src="x" onerror="alert(1)">', schema)
      unsafeStandalone.doc.check()
      expect(unsafeStandalone.doc.child(0).child(0).type.name).toBe('rawMarkdownInline')
      expect(unsafeStandalone.doc.child(0).child(0).attrs.kind).toBe('html')

      const unsafeInline = parseMarkdownToTipTapDoc('前置 <img src="./a.png" data-evil="1"> 后置', schema)
      unsafeInline.doc.check()
      expect(unsafeInline.doc.child(0).child(1).type.name).toBe('rawMarkdownInline')
      expect(unsafeInline.doc.child(0).child(1).attrs.kind).toBe('html')

      const percentageWidth = parseMarkdownToTipTapDoc('<img src="./a.png" width="100%" alt="图">', schema)
      percentageWidth.doc.check()
      expect(percentageWidth.doc.child(0).child(0).type.name).toBe('rawMarkdownInline')

      const jsSchemeImg = parseMarkdownToTipTapDoc('<img src="javascript:alert(1)" alt="bad">', schema)
      jsSchemeImg.doc.check()
      expect(jsSchemeImg.doc.child(0).child(0).type.name).toBe('rawMarkdownInline')
    })

    it('preserves sized rawHtmlTag <img> when surrounding paragraph text is edited', () => {
      const markdown = '图示：<img src="./a.png" width="120" alt="图">'
      const parsed = parseMarkdownToTipTapDoc(markdown, schema)
      const editor = createEditor(parsed.doc.toJSON())
      editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize - 1, '（完）')

      const exported = serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, {
        docChanged: true,
      })
      expect(exported).toBe('图示：<img src="./a.png" width="120" alt="图">（完）')
    })

    it('parses self-closing <img ... /> tags with loading/decoding/unquoted attrs into driveImage and round-trips losslessly', () => {
      const selfClosingWithSpace = '<img src="https://synapse.d2.pub/files/asset_1P4tx0y6qerG62mrBi1Bd00AsC6X7Uyx" width="1000" />'
      const parsedStandalone = parseMarkdownToTipTapDoc(selfClosingWithSpace, schema)
      parsedStandalone.doc.check()
      const standaloneImg = parsedStandalone.doc.child(0).child(0)
      expect(standaloneImg.type.name).toBe('driveImage')
      expect(standaloneImg.attrs.src).toBe('https://synapse.d2.pub/files/asset_1P4tx0y6qerG62mrBi1Bd00AsC6X7Uyx')
      expect(standaloneImg.attrs.width).toBe(1000)
      expect(standaloneImg.attrs.rawHtmlTag).toBe(selfClosingWithSpace)

      const selfClosingCompact = '<img src="https://example.com/a/" width="640"/>'
      const parsedCompact = parseMarkdownToTipTapDoc(selfClosingCompact, schema)
      parsedCompact.doc.check()
      const compactImg = parsedCompact.doc.child(0).child(0)
      expect(compactImg.type.name).toBe('driveImage')
      expect(compactImg.attrs.src).toBe('https://example.com/a/')
      expect(compactImg.attrs.width).toBe(640)
      expect(compactImg.attrs.rawHtmlTag).toBe(selfClosingCompact)

      const loadingAndDecoding = '<img src="https://example.com/lazy.png" width=800 loading="LAZY" decoding="async" />'
      const parsedLoading = parseMarkdownToTipTapDoc(`说明：${loadingAndDecoding}`, schema)
      parsedLoading.doc.check()
      const loadingImg = parsedLoading.doc.child(0).child(1)
      expect(loadingImg.type.name).toBe('driveImage')
      expect(loadingImg.attrs.width).toBe(800)
      expect(loadingImg.attrs.loading).toBe('lazy')
      expect(loadingImg.attrs.decoding).toBe('async')
      expect(loadingImg.attrs.rawHtmlTag).toBe(loadingAndDecoding)

      const editor = createEditor(parsedLoading.doc.toJSON())
      editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize - 1, '。')
      expect(
        serializeTipTapDocToMarkdown(editor.state.doc, parsedLoading.context, { docChanged: true }),
      ).toBe(`说明：${loadingAndDecoding}。`)

      const multilineTag = '<img\n  src="https://example.com/multi.png"\n  width="500"\n  loading="eager"\n/>'
      const parsedMultiline = parseMarkdownToTipTapDoc(multilineTag, schema)
      parsedMultiline.doc.check()
      const multilineImg = parsedMultiline.doc.child(0).child(0)
      expect(multilineImg.type.name).toBe('driveImage')
      expect(multilineImg.attrs.src).toBe('https://example.com/multi.png')
      expect(multilineImg.attrs.width).toBe(500)
      expect(multilineImg.attrs.loading).toBe('eager')

      // Serialize loading/decoding when driveImage is newly created without rawHtmlTag
      const emptyCtx = parseMarkdownToTipTapDoc('', schema).context
      const createdEditor = createEditor({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'driveImage',
                attrs: {
                  src: 'https://example.com/created.png',
                  alt: '懒加载图',
                  loading: 'lazy',
                  decoding: 'async',
                },
              },
            ],
          },
        ],
      })
      expect(
        serializeTipTapDocToMarkdown(createdEditor.state.doc, emptyCtx, { docChanged: true }),
      ).toBe('<img src="https://example.com/created.png" alt="懒加载图" loading="lazy" decoding="async">')

      // Invalid/deprecated loading/decoding values or unquoted src degrade to rawMarkdownInline
      for (const degraded of [
        '<img src="https://example.com/a.png" loading="auto" />',
        '<img src="https://example.com/a.png" loading="unknown" />',
        '<img src="https://example.com/a.png" decoding="invalid" />',
        '<img src=a.png width="100" />',
      ]) {
        const parsedDegraded = parseMarkdownToTipTapDoc(degraded, schema)
        parsedDegraded.doc.check()
        expect(parsedDegraded.doc.child(0).child(0).type.name).toBe('rawMarkdownInline')
        expect(parsedDegraded.doc.child(0).child(0).attrs.raw).toBe(degraded)
      }

      // Malformed double-slash or unquoted path src is never promoted to driveImage
      for (const nonImage of [
        '<img src="https://example.com/a.png" //>',
        '<img src=./a.png width="100" />',
      ]) {
        const parsedNonImage = parseMarkdownToTipTapDoc(nonImage, schema)
        parsedNonImage.doc.check()
        expect(parsedNonImage.doc.child(0).child(0).type.name).not.toBe('driveImage')
      }
    })

    it('supports standard HTML5 referrerpolicy, fetchpriority, and crossorigin on <img> while rejecting deprecated/invalid values', () => {
      const fullTag = '<img src="https://example.com/a.png" width="800" loading="lazy" decoding="async" fetchpriority="low" referrerpolicy="no-referrer" crossorigin="anonymous" />'
      const parsed = parseMarkdownToTipTapDoc(fullTag, schema)
      parsed.doc.check()
      const img = parsed.doc.child(0).child(0)
      expect(img.type.name).toBe('driveImage')
      expect(img.attrs.fetchPriority).toBe('low')
      expect(img.attrs.referrerPolicy).toBe('no-referrer')
      expect(img.attrs.crossOrigin).toBe('anonymous')
      expect(img.attrs.rawHtmlTag).toBe(fullTag)

      // Valueless HTML5 `crossorigin` attribute maps to 'anonymous' and round-trips rawHtmlTag
      const booleanCrossOrigin = '<img src="https://example.com/b.png" crossorigin />'
      const parsedBool = parseMarkdownToTipTapDoc(`图：${booleanCrossOrigin}`, schema)
      parsedBool.doc.check()
      const boolImg = parsedBool.doc.child(0).child(1)
      expect(boolImg.type.name).toBe('driveImage')
      expect(boolImg.attrs.crossOrigin).toBe('anonymous')

      const editor = createEditor(parsedBool.doc.toJSON())
      editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize - 1, '。')
      expect(
        serializeTipTapDocToMarkdown(editor.state.doc, parsedBool.context, { docChanged: true }),
      ).toBe(`图：${booleanCrossOrigin}。`)

      // Newly created driveImage with these attributes serializes them cleanly
      const emptyCtx = parseMarkdownToTipTapDoc('', schema).context
      const createdEditor = createEditor({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'driveImage',
                attrs: {
                  src: 'https://example.com/c.png',
                  alt: '外链',
                  fetchPriority: 'high',
                  referrerPolicy: 'no-referrer',
                  crossOrigin: 'use-credentials',
                },
              },
            ],
          },
        ],
      })
      expect(
        serializeTipTapDocToMarkdown(createdEditor.state.doc, emptyCtx, { docChanged: true }),
      ).toBe(
        '<img src="https://example.com/c.png" alt="外链" fetchpriority="high" referrerpolicy="no-referrer" crossorigin="use-credentials">',
      )

      // Deprecated/invalid attributes degrade safely to rawMarkdownInline
      for (const degraded of [
        '<img src="https://example.com/a.png" importance="high" />',
        '<img src="https://example.com/a.png" fetchpriority="urgent" />',
        '<img src="https://example.com/a.png" referrerpolicy="bad-policy" />',
        '<img src="https://example.com/a.png" crossorigin="invalid" />',
        '<img src="https://example.com/a.png" width="800px" />',
        '<img src="https://example.com/a.png" align="center" />',
        '<img src="https://example.com/a.png" alt />',
      ]) {
        const parsedDegraded = parseMarkdownToTipTapDoc(degraded, schema)
        parsedDegraded.doc.check()
        expect(parsedDegraded.doc.child(0).child(0).type.name).toBe('rawMarkdownInline')
        expect(parsedDegraded.doc.child(0).child(0).attrs.raw).toBe(degraded)
      }
    })

    it('parses loose relative raster images with unencoded spaces like preview, keeps unchanged source byte-identical, and exports valid CommonMark when edited', () => {
      const markdown = '截图如下：![屏幕截图](./images/屏幕截图 2026-04-01.png)'
      const parsed = parseMarkdownToTipTapDoc(markdown, schema)
      parsed.doc.check()

      const para = parsed.doc.child(0)
      expect(para.child(0).text).toBe('截图如下：')
      expect(para.child(1).type.name).toBe('driveImage')
      expect(para.child(1).attrs.src).toBe('./images/屏幕截图 2026-04-01.png')
      expect(para.child(1).attrs.alt).toBe('屏幕截图')

      // Unchanged export preserves exact source bytes
      expect(serializeTipTapDocToMarkdown(parsed.doc, parsed.context, { docChanged: true })).toBe(markdown)

      // Editing surrounding text serializes angle-bracketed valid CommonMark URL
      const editor = createEditor(parsed.doc.toJSON())
      editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize - 1, '（完成）')
      expect(
        serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, { docChanged: true }),
      ).toBe('截图如下：![屏幕截图](<./images/屏幕截图 2026-04-01.png>)（完成）')

      // Windows backslash relative raster path with space also resolves
      const winDoc = parseMarkdownToTipTapDoc('![图](.\\images\\shot 1.webp)', schema)
      winDoc.doc.check()
      expect(winDoc.doc.child(0).child(0).type.name).toBe('driveImage')
      expect(winDoc.doc.child(0).child(0).attrs.src).toBe('.\\images\\shot 1.webp')

      // Escaped, non-raster, absolute, or unsafe scheme paths stay plain text
      for (const nonLooseImage of [
        '\\![转义](./images/my shot.png)',
        '![非图片](./docs/my file.pdf)',
        '![外链](https://example.com/my shot.png)',
        '![绝对](/files/my shot.png)',
        '`![代码](./images/my shot.png)`',
      ]) {
        const parsedPlain = parseMarkdownToTipTapDoc(nonLooseImage, schema)
        parsedPlain.doc.check()
        let foundImage = false
        parsedPlain.doc.descendants((node) => {
          if (node.type.name === 'driveImage') foundImage = true
        })
        expect(foundImage).toBe(false)
      }
    })
  })

  describe('ragged tables and <br> in cells', () => {
    it('pads ragged tables to max row width, preserves extra columns/images, and round-trips cell <br>', () => {
      const markdown = [
        '| H1 | H2 |',
        '| :--- | ---: |',
        '| c1 | c2 | c3 | ![extra](./x.png) |',
        '| 第一行<br>第二行 | List<OrderDTO> |',
      ].join('\n')

      const parsed = parseMarkdownToTipTapDoc(markdown, schema)
      parsed.doc.check()

      const table = parsed.doc.child(0)
      expect(table.type.name).toBe('table')
      expect(table.childCount).toBe(3)
      // Every row padded to 4 columns
      expect(table.child(0).childCount).toBe(4)
      expect(table.child(1).childCount).toBe(4)
      expect(table.child(2).childCount).toBe(4)

      expect(table.child(0).child(0).attrs.textAlign).toBe('left')
      expect(table.child(0).child(1).attrs.textAlign).toBe('right')
      expect(table.child(0).child(2).attrs.textAlign).toBeNull()

      // Extra column text and image preserved
      expect(table.child(1).child(2).textContent).toBe('c3')
      expect(table.child(1).child(3).child(0).child(0).type.name).toBe('driveImage')
      expect(table.child(1).child(3).child(0).child(0).attrs.src).toBe('./x.png')

      // Cell <br> becomes hardBreak
      const breakPara = table.child(2).child(0).child(0)
      expect(breakPara.child(0).text).toBe('第一行')
      expect(breakPara.child(1).type.name).toBe('hardBreak')
      expect(breakPara.child(2).text).toBe('第二行')

      // Modify a cell and verify dirty export preserves all 4 columns, alignment, <br>, and List<OrderDTO>
      const editor = createEditor(parsed.doc.toJSON())
      let c3Pos = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'c3') {
          c3Pos = pos + 2
          return false
        }
        return undefined
      })
      expect(c3Pos).toBeGreaterThan(0)
      editor.commands.insertContentAt(c3Pos, '-edited')

      const exported = serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, {
        docChanged: true,
      })
      expect(exported).toContain('c3-edited')
      expect(exported).toContain('![extra](./x.png)')
      expect(exported).toContain('第一行<br>第二行')
      expect(exported).toContain('List<OrderDTO>')
      expect(exported).not.toContain('\\<OrderDTO>')
      expect(exported).toMatch(/\|\s*:---/)
      expect(exported).toMatch(/---:\s*\|/)
    })
  })

  describe('Review Focus #1: block split & clone safety during serialization', () => {
    it('does not duplicate sourceSlice when splitting a paragraph with __sourceMeta and editing the second part', () => {
      const markdown = '第一句，第二句。'
      const parsed = parseMarkdownToTipTapDoc(markdown, schema)
      const editor = createEditor(parsed.doc.toJSON())

      // Position after "第一句，" (offset 1 inside doc + 4 chars = 5)
      editor.commands.setTextSelection(5)
      expect(editor.commands.splitBlock()).toBe(true)

      expect(editor.state.doc.childCount).toBe(2)
      expect(editor.state.doc.child(1).attrs.__sourceMeta).toBeNull()

      const secondEnd = editor.state.doc.content.size - 1
      editor.commands.insertContentAt(secondEnd, '已修改')

      const exported = serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, {
        docChanged: true,
      })
      expect(exported).toBe('第一句，\n\n第二句。已修改')
      expect(exported.match(/第一句/gu)?.length).toBe(1)
      expect(exported.match(/第二句/gu)?.length).toBe(1)
    })

    it('clears cloned __sourceMeta when duplicating a block and avoids duplicate sourceSlice on export', () => {
      const markdown = '* 原始列表项'
      const parsed = parseMarkdownToTipTapDoc(markdown, schema)
      const editor = createEditor(parsed.doc.toJSON())

      const firstBlockJson = editor.state.doc.child(0).toJSON()
      editor.commands.insertContentAt(editor.state.doc.content.size, firstBlockJson)

      expect(editor.state.doc.childCount).toBe(2)
      const meta0 = editor.state.doc.child(0).attrs.__sourceMeta as DriveSourceMeta | null
      const meta1 = editor.state.doc.child(1).attrs.__sourceMeta as DriveSourceMeta | null
      expect(meta0).not.toBeNull()
      expect(meta1).toBeNull()

      // Edit the duplicated second list item inside its paragraph
      const secondListStart = editor.state.doc.child(0).nodeSize
      let secondTextEnd = -1
      editor.state.doc.nodesBetween(secondListStart, editor.state.doc.content.size, (node, pos) => {
        if (node.isText && node.text === '原始列表项') {
          secondTextEnd = pos + node.text.length
          return false
        }
        return undefined
      })
      expect(secondTextEnd).toBeGreaterThan(secondListStart)
      editor.commands.insertContentAt(secondTextEnd, '副本')
      const exported = serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, {
        docChanged: true,
      })
      expect(exported).toContain('* 原始列表项')
      expect(exported).toContain('- 原始列表项副本')
    })
  })

  describe('computeTipTapBlockFingerprint & parsePastedMarkdownFragment & resilience', () => {
    it('computes deterministic fingerprints ignoring __sourceMeta and sensitive to content/attrs changes', () => {
      const docA = parseMarkdownToTipTapDoc('段落 **A**', schema).doc
      const docB = parseMarkdownToTipTapDoc('段落 **A**', schema).doc
      const nodeA = docA.child(0)
      const nodeB = docB.child(0).type.create(
        {
          ...docB.child(0).attrs,
          __sourceMeta: {
            id: 'different-id',
            sourceSlice: 'other',
            leadingSeparator: '\n\n\n',
            initialFingerprint: 'other-fp',
          },
        },
        docB.child(0).content,
        docB.child(0).marks,
      )
      const nodeC = parseMarkdownToTipTapDoc('段落 *A*', schema).doc.child(0)

      expect(computeTipTapBlockFingerprint(nodeA)).toBe(computeTipTapBlockFingerprint(nodeB))
      expect(computeTipTapBlockFingerprint(nodeA)).not.toBe(computeTipTapBlockFingerprint(nodeC))
    })

    it('parses Markdown fragments into ProseMirror Slices and returns null for plain sentences', () => {
      const blocksSlice = parsePastedMarkdownFragment('# 标题\n\n- A\n- B', schema)
      expect(blocksSlice).not.toBeNull()
      expect(blocksSlice?.openStart).toBe(0)
      expect(blocksSlice?.openEnd).toBe(0)
      expect(blocksSlice?.content.childCount).toBe(2)
      expect(blocksSlice?.content.child(0).type.name).toBe('heading')
      expect(blocksSlice?.content.child(0).attrs.level).toBe(1)
      expect(blocksSlice?.content.child(1).type.name).toBe('bulletList')

      const tableSlice = parsePastedMarkdownFragment('| A | B |\n| - | - |\n| 1 | 2 |', schema)
      expect(tableSlice).not.toBeNull()
      expect(tableSlice?.content.child(0).type.name).toBe('table')

      const inlineSlice = parsePastedMarkdownFragment('含 **加粗** 与 `code`', schema)
      expect(inlineSlice).not.toBeNull()
      expect(inlineSlice?.openStart).toBe(1)
      expect(inlineSlice?.openEnd).toBe(1)

      expect(parsePastedMarkdownFragment('这是一段普通的中文说明文字。', schema)).toBeNull()
      expect(parsePastedMarkdownFragment('返回 List<OrderDTO> 且 a < b <= c', schema)).toBeNull()
      expect(parsePastedMarkdownFragment('https://example.com/just-a-url', schema)).toBeNull()
      expect(parsePastedMarkdownFragment('', schema)).toBeNull()
      expect(parsePastedMarkdownFragment('   \n  ', schema)).toBeNull()
    })

    it('never throws on malformed or exotic Markdown input', () => {
      const weirdInputs = [
        '````\nunclosed fence\n```inner',
        '[[[[unclosed](broken(url)',
        '> > > > > > deep\n* - + mixed\n| broken | table\n| ---',
        '![bad](javascript:alert(1)) [xss](vbscript:msgbox(1))',
        '\u0000\u0007control chars and \\\\ trailing slash \\',
      ]

      for (const sample of weirdInputs) {
        expect(() => {
          const parsed = parseMarkdownToTipTapDoc(sample, schema)
          parsed.doc.check()
          serializeTipTapDocToMarkdown(parsed.doc, parsed.context, { docChanged: true })
        }).not.toThrow()
      }
    })
  })

  describe('fix round 1 regressions', () => {
    it('does not escape multi-parameter generics or math/path angle-bracket expressions on dirty export', () => {
      const input = '返回 Map<String, Object> 和 Record<string, unknown> 以及 List<T, E> 与 a<b/c>'
      const parsed = parseMarkdownToTipTapDoc(input, schema)
      parsed.doc.check()

      const editor = createEditor(parsed.doc.toJSON())
      editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize - 1, '。')

      const exported = serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, {
        docChanged: true,
      })
      expect(exported).toBe(`${input}。`)
      expect(exported).not.toContain('\\<')
    })

    it('does not duplicate blockquote or list prefixes for nested multi-line html, comments, or footnotes when container is edited', () => {
      const quoted = [
        '> 原文',
        '>',
        '> <details>',
        '> <summary>标题</summary>',
        '> 内容',
        '> </details>',
        '>',
        '> <!-- comment 1',
        '> comment 2 -->',
        '>',
        '> [^1]: fn 1',
        '>     fn 2',
      ].join('\n')

      const parsedQuote = parseMarkdownToTipTapDoc(quoted, schema)
      parsedQuote.doc.check()
      const quoteEditor = createEditor(parsedQuote.doc.toJSON())

      let quoteTextEnd = -1
      quoteEditor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === '原文') {
          quoteTextEnd = pos + node.text.length
          return false
        }
        return undefined
      })
      expect(quoteTextEnd).toBeGreaterThan(0)
      quoteEditor.commands.insertContentAt(quoteTextEnd, '已修改')

      const exportedQuote = serializeTipTapDocToMarkdown(quoteEditor.state.doc, parsedQuote.context, {
        docChanged: true,
      })
      expect(exportedQuote).toContain('> 原文已修改')
      expect(exportedQuote).toContain('> <details>\n> <summary>标题</summary>\n> 内容\n> </details>')
      expect(exportedQuote).toContain('> <!-- comment 1\n> comment 2 -->')
      expect(exportedQuote).toContain('> [^1]: fn 1\n>     fn 2')
      expect(exportedQuote).not.toContain('> >')

      const listed = [
        '- 列表项',
        '',
        '  <div>',
        '  内部文本',
        '  </div>',
        '',
        '  <!-- list comment 1',
        '  list comment 2 -->',
        '',
        '  [^2]: list fn 1',
        '      list fn 2',
      ].join('\n')

      const parsedList = parseMarkdownToTipTapDoc(listed, schema)
      parsedList.doc.check()
      const listEditor = createEditor(parsedList.doc.toJSON())

      let listTextEnd = -1
      listEditor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === '列表项') {
          listTextEnd = pos + node.text.length
          return false
        }
        return undefined
      })
      expect(listTextEnd).toBeGreaterThan(0)
      listEditor.commands.insertContentAt(listTextEnd, '已修改')

      const exportedList = serializeTipTapDocToMarkdown(listEditor.state.doc, parsedList.context, {
        docChanged: true,
      })
      expect(exportedList).toContain('- 列表项已修改')
      expect(exportedList).toContain('  <div>\n  内部文本\n  </div>')
      expect(exportedList).toContain('  <!-- list comment 1\n  list comment 2 -->')
      expect(exportedList).toContain('  [^2]: list fn 1\n      list fn 2')
      expect(exportedList).not.toContain('    <div>')
    })

    it('preserves outer link, bold, italic, and strike marks around inlineCode across dirty export and reopen', () => {
      const input = 'See [`OrderDTO`](https://example.com) and **`boldCode`** and *`italicCode`* and ~~`strikeCode`~~.'
      const parsed = parseMarkdownToTipTapDoc(input, schema)
      parsed.doc.check()

      const editor = createEditor(parsed.doc.toJSON())
      editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize - 1, '!')

      const exported = serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, {
        docChanged: true,
      })
      expect(exported).toBe(`${input}!`)

      const reopened = parseMarkdownToTipTapDoc(exported, schema)
      reopened.doc.check()
      const inlineMarks: string[][] = []
      reopened.doc.child(0).forEach((child) => {
        if (child.isText && child.marks.some((mark) => mark.type.name === 'code')) {
          inlineMarks.push(child.marks.map((mark) => mark.type.name).sort())
        }
      })
      expect(inlineMarks).toEqual([
        ['code', 'link'],
        ['bold', 'code'],
        ['code', 'italic'],
        ['code', 'strike'],
      ])
    })

    it('keeps standalone <OrderDTO> / <Callout> lines as editable paragraphs, keeps real HTML blocks as raw cards, and pastes trailing-newline inline Markdown without splitting', () => {
      for (const sample of ['<OrderDTO>', '<Callout>']) {
        const parsed = parseMarkdownToTipTapDoc(sample, schema)
        parsed.doc.check()
        expect(parsed.doc.childCount).toBe(1)
        expect(parsed.doc.child(0).type.name).toBe('paragraph')
        expect(parsed.doc.child(0).textContent).toBe(sample)

        const editor = createEditor(parsed.doc.toJSON())
        editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize - 1, ' 说明')
        const exported = serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, {
          docChanged: true,
        })
        expect(exported).toBe(`${sample} 说明`)
        expect(exported).not.toContain('\\<')
        expect(parsePastedMarkdownFragment(sample, schema)).toBeNull()
      }

      // Real multi-line HTML blocks must still map to rawMarkdownBlock
      const htmlBlockDoc = parseMarkdownToTipTapDoc('<div>\n原始 HTML\n</div>', schema)
      expect(htmlBlockDoc.doc.child(0).type.name).toBe('rawMarkdownBlock')

      // Trailing newlines on single-paragraph inline Markdown must keep openStart/openEnd = 1
      for (const inlineMd of ['**加粗**\n', '**加粗**\r\n', '`code`\n\n']) {
        const slice = parsePastedMarkdownFragment(inlineMd, schema)
        expect(slice).not.toBeNull()
        expect(slice?.openStart).toBe(1)
        expect(slice?.openEnd).toBe(1)

        const targetEditor = createEditor(parseMarkdownToTipTapDoc('前缀后缀', schema).doc.toJSON())
        targetEditor.commands.setTextSelection(1 + '前缀'.length)
        targetEditor.view.dispatch(targetEditor.state.tr.replaceSelection(slice!))
        expect(targetEditor.state.doc.childCount).toBe(1)
        expect(targetEditor.state.doc.child(0).type.name).toBe('paragraph')
      }
    })

    it('preserves surrounding marks on htmlCommentInline so dirty export does not split bold or italic spans', () => {
      const input = '**hello <!-- note --> world** 和 *alpha <!-- tip --> beta* 尾'
      const parsed = parseMarkdownToTipTapDoc(input, schema)
      parsed.doc.check()

      const editor = createEditor(parsed.doc.toJSON())
      editor.commands.insertContentAt(editor.state.doc.child(0).nodeSize - 1, '。')

      const exported = serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, {
        docChanged: true,
      })
      expect(exported).toBe(`${input}。`)
    })
  })

  describe('fix batch A: ReDoS, BOM, HTML/autolink escaping, table pipe safety, image sanitization & dimensions', () => {
    it('parses adversarial <img> whitespace and dangling ![a patterns in linear time (<100ms)', () => {
      const adversarialImg = `<img${' '.repeat(1000)}<br>`
      const adversarialRefs = '![a'.repeat(5000)
      const adversarialRefsWithTrailer = `${'![a'.repeat(5000)}]`

      const imgStarted = performance.now()
      const parsedImg = parseMarkdownToTipTapDoc(adversarialImg, schema)
      const imgElapsedMs = performance.now() - imgStarted
      parsedImg.doc.check()
      expect(imgElapsedMs).toBeLessThan(100)

      const refsStarted = performance.now()
      const parsedRefs = parseMarkdownToTipTapDoc(adversarialRefs, schema)
      const refsElapsedMs = performance.now() - refsStarted
      parsedRefs.doc.check()
      expect(refsElapsedMs).toBeLessThan(100)

      const trailerStarted = performance.now()
      const parsedTrailer = parseMarkdownToTipTapDoc(adversarialRefsWithTrailer, schema)
      const trailerElapsedMs = performance.now() - trailerStarted
      parsedTrailer.doc.check()
      expect(trailerElapsedMs).toBeLessThan(100)

      const pasteStarted = performance.now()
      const pastedRefs = parsePastedMarkdownFragment(adversarialRefs, schema)
      const pasteElapsedMs = performance.now() - pasteStarted
      expect(pastedRefs).toBeNull()
      expect(pasteElapsedMs).toBeLessThan(100)

      // Also verify multi-line dangling ref scanner does not backtrack quadratically
      const multiStarted = performance.now()
      const parsedMulti = parseMarkdownToTipTapDoc(`${'![a][\n'.repeat(200)}]`, schema)
      parsedMulti.doc.check()
      expect(performance.now() - multiStarted).toBeLessThan(100)
    })

    it('preserves UTF-8 BOM without off-by-1 sourceSlice truncation on untouched blocks', () => {
      const original = '\uFEFF# Title\n\nParagraph one\n\nParagraph two\n'
      const parsed = parseMarkdownToTipTapDoc(original, schema)
      parsed.doc.check()
      expect(parsed.context.hasBom).toBe(true)

      const editor = createEditor(parsed.doc.toJSON())
      // Edit block 2 ("Paragraph two")
      let targetEnd = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'Paragraph two') {
          targetEnd = pos + node.text.length
          return false
        }
        return undefined
      })
      expect(targetEnd).toBeGreaterThan(0)
      editor.commands.insertContentAt(targetEnd, ' edited')

      const exported = serializeTipTapDocToMarkdown(editor.state.doc, parsed.context, {
        docChanged: true,
      })
      expect(exported).toBe('\uFEFF# Title\n\nParagraph one\n\nParagraph two edited\n')
      expect(
        serializeTipTapDocToMarkdown(parsed.doc, parsed.context, { docChanged: false }),
      ).toBe(original)
    })

    it('escapes unclosed CommonMark HTML block openers without breaking generics/comparisons or swallowing later paragraphs', () => {
      const editor = createEditor({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: '<!-- todo' }],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: '<!-- todo >' }],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: '<script src=x' }],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: '<div class=a' }],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: '<?php echo 1' }],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: '<!DOCTYPE html' }],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: '<![CDATA[unclosed' }],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Safe trailing <OrderDTO>, <Callout>, <= 1000, a < b' }],
          },
        ],
      })

      const emptyCtx = parseMarkdownToTipTapDoc('', schema).context
      const exported = serializeTipTapDocToMarkdown(editor.state.doc, emptyCtx, { docChanged: true })

      expect(exported).toContain('\\<!-- todo')
      expect(exported).toContain('\\<!-- todo >')
      expect(exported).toContain('\\<script src=x')
      expect(exported).toContain('\\<div class=a')
      expect(exported).toContain('\\<?php echo 1')
      expect(exported).toContain('\\<!DOCTYPE html')
      expect(exported).toContain('\\<!\\[CDATA\\[unclosed')
      expect(exported).toContain('Safe trailing <OrderDTO>, <Callout>, <= 1000, a < b')
      expect(exported).not.toContain('\\<OrderDTO>')
      expect(exported).not.toContain('\\<Callout>')

      const reopened = parseMarkdownToTipTapDoc(exported, schema)
      reopened.doc.check()
      expect(reopened.doc.childCount).toBe(8)
      expect(reopened.doc.child(7).type.name).toBe('paragraph')
      expect(reopened.doc.child(7).textContent).toBe('Safe trailing <OrderDTO>, <Callout>, <= 1000, a < b')
    })

    it('escapes literal <url>, <email>, and CDATA in text nodes so they never become active links or HTML on reparse', () => {
      const editor = createEditor({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Literal <https://example.com> and <user@example.com> and <![CDATA[raw]]>' },
            ],
          },
        ],
      })

      const emptyCtx = parseMarkdownToTipTapDoc('', schema).context
      const exported = serializeTipTapDocToMarkdown(editor.state.doc, emptyCtx, { docChanged: true })
      expect(exported).toContain('\\<https')
      expect(exported).toContain('\\<user')
      expect(exported).toContain('\\<!\\[CDATA\\[raw]]>')

      const reopened = parseMarkdownToTipTapDoc(exported, schema)
      reopened.doc.check()
      let hasLinkMark = false
      let hasRawNode = false
      reopened.doc.descendants((node) => {
        if (node.marks.some((mark) => mark.type.name === 'link')) hasLinkMark = true
        if (node.type.name === 'rawMarkdownInline' || node.type.name === 'rawMarkdownBlock') {
          hasRawNode = true
        }
      })
      expect(hasLinkMark).toBe(false)
      expect(hasRawNode).toBe(false)
      expect(reopened.doc.child(0).textContent).toBe(
        'Literal <https://example.com> and <user@example.com> and <![CDATA[raw]]>',
      )
    })

    it('keeps table columns intact when cells contain img alt |, raw html/comments with |, or inlineCode with \\|', () => {
      const editor = createEditor({
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item' }] }] },
                  { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Next' }] }] },
                ],
              },
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [
                      {
                        type: 'paragraph',
                        content: [
                          {
                            type: 'driveImage',
                            attrs: {
                              src: './a.png',
                              alt: 'a | b',
                              width: 120,
                              rawHtmlTag: '<img src="./a.png" alt="a | b" width="120">',
                            },
                          },
                        ],
                      },
                    ],
                  },
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ok-img' }] }] },
                ],
              },
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [
                      {
                        type: 'paragraph',
                        content: [
                          { type: 'rawMarkdownInline', attrs: { kind: 'html', raw: '<span>a | b</span>' } },
                          { type: 'text', text: ' ' },
                          { type: 'htmlCommentInline', attrs: { raw: '<!-- a | b -->' } },
                          { type: 'text', text: ' ' },
                          { type: 'htmlCommentInline', attrs: { raw: '<!-- already \\| escaped -->' } },
                        ],
                      },
                    ],
                  },
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ok-html' }] }] },
                ],
              },
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [
                      {
                        type: 'paragraph',
                        content: [{ type: 'text', text: 'a \\| b', marks: [{ type: 'code' }] }],
                      },
                    ],
                  },
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ok-code' }] }] },
                ],
              },
            ],
          },
        ],
      })

      const emptyCtx = parseMarkdownToTipTapDoc('', schema).context
      const exported = serializeTipTapDocToMarkdown(editor.state.doc, emptyCtx, { docChanged: true })

      expect(exported).toContain('alt="a &#124; b"')
      expect(exported).toContain('<span>a \\| b</span>')
      expect(exported).toContain('<!-- a \\| b -->')
      expect(exported).toContain('<!-- already \\| escaped -->')
      expect(exported).not.toContain('<!-- already \\\\| escaped -->')
      expect(exported).toContain('<code>a &#92;&#124; b</code>')
      expect(exported).not.toContain('`a \\\\| b`')

      const reopened = parseMarkdownToTipTapDoc(exported, schema)
      reopened.doc.check()
      const table = reopened.doc.child(0)
      expect(table.type.name).toBe('table')
      expect(table.childCount).toBe(4)
      for (let r = 0; r < table.childCount; r++) {
        expect(table.child(r).childCount).toBe(2)
      }
      expect(table.child(1).child(0).child(0).child(0).type.name).toBe('driveImage')
      expect(table.child(1).child(0).child(0).child(0).attrs.alt).toBe('a | b')
      expect(table.child(1).child(1).textContent).toBe('ok-img')
      expect(table.child(2).child(1).textContent).toBe('ok-html')
      expect(table.child(3).child(1).textContent).toBe('ok-code')
    })

    it('handles numeric/string driveImage dimensions consistently and rejects <= 0', () => {
      const editor = createEditor({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'driveImage', attrs: { src: './str.png', alt: 's', width: '320', height: '180' } },
              { type: 'text', text: ' ' },
              { type: 'driveImage', attrs: { src: './num.png', alt: 'n', width: 240 } },
              { type: 'text', text: ' ' },
              { type: 'driveImage', attrs: { src: './zero.png', alt: 'z', width: 0, height: -5 } },
              { type: 'text', text: ' ' },
              {
                type: 'driveImage',
                attrs: {
                  src: './neg.png',
                  alt: 'neg',
                  width: '-5',
                  rawHtmlTag: '<img src="./neg.png" width="120" alt="neg">',
                },
              },
            ],
          },
        ],
      })

      const emptyCtx = parseMarkdownToTipTapDoc('', schema).context
      const exported = serializeTipTapDocToMarkdown(editor.state.doc, emptyCtx, { docChanged: true })
      expect(exported).toContain('<img src="./str.png" alt="s" width="320" height="180">')
      expect(exported).toContain('<img src="./num.png" alt="n" width="240">')
      expect(exported).toContain('![z](./zero.png)')
      expect(exported).toContain('![neg](./neg.png)')
      expect(exported).not.toContain('width="0"')
      expect(exported).not.toContain('width="-5"')
    })

    it('does not prepend horizontal spaces to dirty blocks in whitespace-only docs', () => {
      for (const blank of ['    ', '\t', '\n    ']) {
        const parsed = parseMarkdownToTipTapDoc(blank, schema)
        expect(parsed.context.originalTopLevelIds).toEqual([])
        const headingDoc = schema.nodes.doc.create(null, [
          schema.nodes.heading.create({ level: 1 }, [schema.text('Title')]),
        ])
        const exported = serializeTipTapDocToMarkdown(headingDoc, parsed.context, { docChanged: true })
        const expected = blank.includes('\n') ? '\n# Title' : '# Title'
        expect(exported).toBe(expected)

        const reopened = parseMarkdownToTipTapDoc(exported, schema)
        expect(reopened.doc.child(0).type.name).toBe('heading')
        expect(reopened.doc.child(0).textContent).toBe('Title')
      }

      // Leading blank newlines (without trailing horizontal indent) remain preserved
      const leadingNewlines = parseMarkdownToTipTapDoc('\n\n', schema)
      const headingDoc = schema.nodes.doc.create(null, [
        schema.nodes.heading.create({ level: 1 }, [schema.text('Title')]),
      ])
      expect(serializeTipTapDocToMarkdown(headingDoc, leadingNewlines.context, { docChanged: true })).toBe(
        '\n\n# Title\n',
      )
    })

    it('blocks data: and blob: image URLs in markdown parsing and paste fragments while keeping http/https/relative/urn', () => {
      const markdownSamples = [
        '![svg](data:image/svg+xml,<svg/>)',
        '![upper](DATA:image/png;base64,iVBORw0KGgo=)',
        '![blob](blob:https://example.com/uuid)',
        '<img src="data:image/svg+xml,<svg/>" alt="svg">',
        '<img src=" data:image/png;base64,abc" alt="spaced">',
        '<img src="blob:https://example.com/uuid" alt="blob">',
        '![ref][bad]\n\n[bad]: data:image/svg+xml,<svg/>',
      ]

      for (const sample of markdownSamples) {
        const parsed = parseMarkdownToTipTapDoc(sample, schema)
        parsed.doc.check()
        parsed.doc.descendants((node) => {
          expect(node.type.name).not.toBe('driveImage')
        })

        const pasted = parsePastedMarkdownFragment(sample, schema)
        pasted?.content.descendants((node) => {
          expect(node.type.name).not.toBe('driveImage')
        })
      }

      const safeMarkdown = '![rel](./data.png) ![upload](urn:drive-image-upload:temp-1) ![web](https://example.com/a.png)'
      const safeParsed = parseMarkdownToTipTapDoc(safeMarkdown, schema)
      const imageSrcs: string[] = []
      safeParsed.doc.descendants((node) => {
        if (node.type.name === 'driveImage') imageSrcs.push(String(node.attrs.src))
      })
      expect(imageSrcs).toEqual([
        './data.png',
        'urn:drive-image-upload:temp-1',
        'https://example.com/a.png',
      ])
    })
  })

  describe('fix round 2 regressions', () => {
    it('round-trips tableCell inlineCode containing \\|, HTML characters, and URLs/emails without losing code mark or growing backslashes', () => {
      const editor = createEditor({
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Code' }] }] },
                  { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Note' }] }] },
                ],
              },
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [
                      {
                        type: 'paragraph',
                        content: [{ type: 'text', text: 'a \\| b', marks: [{ type: 'code' }] }],
                      },
                    ],
                  },
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ok-1' }] }] },
                ],
              },
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [
                      {
                        type: 'paragraph',
                        content: [
                          {
                            type: 'text',
                            text: 'a \\| <script> & https://example.com',
                            marks: [{ type: 'code' }],
                          },
                        ],
                      },
                    ],
                  },
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ok-2' }] }] },
                ],
              },
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [
                      {
                        type: 'paragraph',
                        content: [
                          {
                            type: 'text',
                            text: 'a \\| user@example.com & www.example.com',
                            marks: [{ type: 'code' }],
                          },
                        ],
                      },
                    ],
                  },
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ok-3' }] }] },
                ],
              },
            ],
          },
        ],
      })

      const emptyCtx = parseMarkdownToTipTapDoc('', schema).context
      const exported = serializeTipTapDocToMarkdown(editor.state.doc, emptyCtx, { docChanged: true })
      expect(exported).toContain('<code>a &#92;&#124; b</code>')
      expect(exported).toContain('<code>a &#92;&#124; &lt;script&gt; &amp; https&#58;//example.com</code>')
      expect(exported).toContain('<code>a &#92;&#124; user&#64;example.com &amp; www.example.com</code>')

      const reopened = parseMarkdownToTipTapDoc(exported, schema)
      reopened.doc.check()
      const reopenedTable = reopened.doc.child(0)
      expect(reopenedTable.type.name).toBe('table')
      expect(reopenedTable.childCount).toBe(4)

      const expectedCodeCells = [
        'a \\| b',
        'a \\| <script> & https://example.com',
        'a \\| user@example.com & www.example.com',
      ]
      expectedCodeCells.forEach((expectedText, idx) => {
        const cell = reopenedTable.child(idx + 1).child(0)
        expect(cell.childCount).toBe(1)
        const paragraph = cell.child(0)
        expect(paragraph.childCount).toBe(1)
        const inline = paragraph.child(0)
        expect(inline.isText).toBe(true)
        expect(inline.text).toBe(expectedText)
        expect(inline.marks.some((mark) => mark.type.name === 'code')).toBe(true)
        expect(inline.marks.some((mark) => mark.type.name === 'link')).toBe(false)
        cell.descendants((node) => {
          expect(node.type.name).not.toBe('rawMarkdownInline')
        })
      })

      const reopenedEditor = createEditor(reopened.doc.toJSON())
      let noteStart = -1
      reopenedEditor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === 'ok-1') {
          noteStart = pos
          return false
        }
        return undefined
      })
      expect(noteStart).toBeGreaterThan(0)
      reopenedEditor.commands.insertContentAt(noteStart + 'ok-1'.length, '-edited')

      const reExported = serializeTipTapDocToMarkdown(reopenedEditor.state.doc, reopened.context, {
        docChanged: true,
      })
      expect(reExported).toContain('<code>a &#92;&#124; b</code>')
      expect(reExported).toContain('<code>a &#92;&#124; &lt;script&gt; &amp; https&#58;//example.com</code>')
      expect(reExported).toContain('<code>a &#92;&#124; user&#64;example.com &amp; www.example.com</code>')
      expect(reExported).toContain('ok-1-edited')
      expect(reExported).not.toContain('&#92;&#92;')
    })

    it('scans repeated dangling ![a] patterns in linear time (<150ms for 20,000 repeats)', () => {
      const repeatedDangling = '![a] '.repeat(20000)
      const started = performance.now()
      const nodes = splitDanglingImageReferencesInText(repeatedDangling, schema, [])
      const elapsedMs = performance.now() - started
      expect(nodes).toHaveLength(1)
      expect(nodes[0]?.text).toBe(repeatedDangling)
      expect(elapsedMs).toBeLessThan(150)

      const repeatedUnclosedSecondBracket = '![a][b '.repeat(20000)
      const secondStarted = performance.now()
      const secondNodes = splitDanglingImageReferencesInText(repeatedUnclosedSecondBracket, schema, [])
      expect(secondNodes.length).toBeGreaterThan(0)
      expect(performance.now() - secondStarted).toBeLessThan(150)

      // Also exercise full parseMarkdownToTipTapDoc -> splitDanglingImageReferencesInText pipeline
      const entityDangling = '![a&#93; '.repeat(8000)
      const fullStarted = performance.now()
      const parsed = parseMarkdownToTipTapDoc(entityDangling, schema)
      const fullElapsedMs = performance.now() - fullStarted
      parsed.doc.check()
      expect(fullElapsedMs).toBeLessThan(150)
    })

    it('avoids false-positive escapes on division/comparisons/nested generics while still escaping unclosed HTML blocks and quoted autolinks', () => {
      const editor = createEditor({
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'a<b/c and x<i/n and a<b && b<c' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'List<Map <String, Object>>' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '<!-- todo' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '<script src=x' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '<div class=a' }] },
          { type: 'paragraph', content: [{ type: 'text', text: "Literal <ssh://host/a'b> and <mailto:o'reilly@example.com>" }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Trailing safe paragraph' }] },
        ],
      })

      const emptyCtx = parseMarkdownToTipTapDoc('', schema).context
      const exported = serializeTipTapDocToMarkdown(editor.state.doc, emptyCtx, { docChanged: true })
      const lines = exported.split('\n\n')

      expect(lines[0]).toBe('a<b/c and x<i/n and a<b && b<c')
      expect(lines[1]).toBe('List<Map <String, Object>>')
      expect(lines[2]).toBe('\\<!-- todo')
      expect(lines[3]).toBe('\\<script src=x')
      expect(lines[4]).toBe('\\<div class=a')
      expect(lines[5]).toContain("\\<ssh://host/a'b>")
      expect(lines[5]).toContain("\\<mailto:o'reilly\\@example.com>")
      expect(lines[6]).toBe('Trailing safe paragraph')

      const reopened = parseMarkdownToTipTapDoc(exported, schema)
      reopened.doc.check()
      expect(reopened.doc.childCount).toBe(7)
      let hasLinkMark = false
      let hasRawNode = false
      reopened.doc.descendants((node) => {
        if (node.marks.some((mark) => mark.type.name === 'link')) hasLinkMark = true
        if (node.type.name === 'rawMarkdownInline' || node.type.name === 'rawMarkdownBlock') {
          hasRawNode = true
        }
      })
      expect(hasLinkMark).toBe(false)
      expect(hasRawNode).toBe(false)
      expect(reopened.doc.child(5).textContent).toBe(
        "Literal <ssh://host/a'b> and <mailto:o'reilly@example.com>",
      )
      expect(reopened.doc.child(6).textContent).toBe('Trailing safe paragraph')
    })
  })
})
