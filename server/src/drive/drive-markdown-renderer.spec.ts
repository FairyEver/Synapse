import { describe, expect, it } from "vitest"
import {
  prepareDriveMarkdownDocument,
  renderPreparedDriveMarkdownDocument,
  renderDriveMarkdownFragment,
  renderDriveMarkdownMessageHtml,
} from "./drive-markdown-renderer"

describe("drive markdown renderer", () => {
  it("defers browser images after the first and explicitly loads all PDF images", async () => {
    const source = '![首图](https://example.com/first.png)\n\n<img src="https://example.com/second.png" width="320" height="180">'
    const browser = await renderDriveMarkdownFragment(source, { allowStandaloneRawImages: true, imageLoading: 'browser' })
    const tags = browser.html.match(/<img\b[^>]+>/gu)!
    expect(tags[0]).toContain('loading="eager"')
    expect(tags[1]).toContain('loading="lazy"')
    expect(tags[1]).toContain('decoding="async"')
    expect(tags[1]).toContain('width="320"')
    expect(tags[1]).toContain('height="180"')
    const pdf = await renderDriveMarkdownFragment(source, { allowStandaloneRawImages: true, imageLoading: 'eager' })
    expect(pdf.html).not.toContain('loading="lazy"')
    expect(pdf.html.match(/loading="eager"/gu)).toHaveLength(2)
  })

  it("reuses parsed documents without leaking relative URLs between share requests", async () => {
    const prepared = await prepareDriveMarkdownDocument('# Notes\n\n![图](./image.png)')
    const before = JSON.stringify(prepared)
    const [first, second] = await Promise.all([
      renderPreparedDriveMarkdownDocument(prepared, { relativeImageUrls: new Map([['./image.png', '/share/first/items/image/download']]) }),
      renderPreparedDriveMarkdownDocument(prepared, { relativeImageUrls: new Map([['./image.png', '/share/second/items/image/download']]) }),
    ])
    expect(first.html).toContain('/share/first/items/image/download')
    expect(first.html).not.toContain('/share/second/')
    expect(second.html).toContain('/share/second/items/image/download')
    expect(first.outline).toEqual([{ id: 'notes', text: 'Notes', depth: 1, children: [] }])
    expect(first.projection).toBe(prepared.projection)
    expect(JSON.stringify(prepared)).toBe(before)
  })

  it("does not reuse a projection belonging to different source text", async () => {
    const first = await renderDriveMarkdownFragment('before')
    const result = await renderDriveMarkdownFragment('after', { projection: first.projection })
    expect(result.projection.sourceSha256).not.toBe(first.projection.sourceSha256)
    expect(result.renderedText).toBe('after')
  })

  it("preserves column alignment when expanding a table to fit overflow cells", async () => {
    const result = await renderDriveMarkdownFragment([
      "| 左列 | 右列 |",
      "| :--- | ---: |",
      "| 甲 | 乙 | 丙 | 丁 |",
    ].join("\n"))

    expect(result.html).toContain('<th align="left">左列</th>')
    expect(result.html).toContain('<th align="right">右列</th>')
    expect(result.html).toContain('<td align="left">甲</td>')
    expect(result.html).toContain('<td align="right">乙</td>')
    expect(result.html).toContain('<td>丙</td>\n<td>丁</td>')
    expect(result.renderedText).toBe("左列右列甲乙丙丁")
  })

  it("replaces unresolved PDF images with a safe visible placeholder", async () => {
    const markdown = "before ![示意图](https://example.com/private.png) after"
    const first = await renderDriveMarkdownFragment(markdown)
    const image = first.projection.images?.[0]
    expect(image).toBeDefined()

    const result = await renderDriveMarkdownFragment(markdown, {
      projection: first.projection,
      pdfImageUrlsById: new Map([[image!.imageId, null]]),
    })

    expect(result.html).toContain('data-drive-pdf-image-missing="true"')
    expect(result.html).toContain("图片无法加载：示意图")
    expect(result.html).not.toContain("example.com/private.png")
  })

  it("replaces resolved PDF images with self-contained data URLs", async () => {
    const markdown = "![图](./image.png)"
    const first = await renderDriveMarkdownFragment(markdown)
    const image = first.projection.images?.[0]
    const dataUrl = "data:image/png;base64,iVBORw0KGgo="
    const result = await renderDriveMarkdownFragment(markdown, {
      projection: first.projection,
      pdfImageUrlsById: new Map([[image!.imageId, dataUrl]]),
    })

    expect(result.html).toContain(`src="${dataUrl}"`)
  })

  it("renders a sanitized markdown fragment for browser previews", async () => {
    const result = await renderDriveMarkdownFragment([
      "# Notes",
      "",
      "| Item | Done |",
      "| --- | --- |",
      "| Spec | yes |",
      "",
      "<script>alert(1)</script>",
      "",
      '<img src="x" onerror="alert(1)">',
      "",
      "- [x] reviewed",
      "",
      "```ts",
      "const ok = true",
      "```",
    ].join("\n"))

    const html = result.html
    expect(html).toMatch(/<h1[^>]*id="notes"[^>]*>Notes<\/h1>/u)
    expect(html).toMatch(/<div data-drive-markdown-table-scroll="true"><table[^>]*>/u)
    expect(html).toContain("</table></div>")
    expect(html).toContain('type="checkbox"')
    expect(html).toContain("<code")
    expect(html).not.toContain("<!doctype html>")
    expect(html).not.toContain("<script>")
    expect(html).not.toContain("onerror")
    expect(html).toContain("script>alert(1)")
    expect(result.renderedText).toContain('<img src="x">')
    expect(result.renderedText).not.toContain("onerror")
  })

  it("preserves sanitized Mermaid fences for client-side diagram rendering", async () => {
    const result = await renderDriveMarkdownFragment([
      "```mermaid",
      "flowchart TB",
      "    A[<Start>] --> B[Done]",
      "```",
    ].join("\n"))

    expect(result.html).toContain('<code class="language-mermaid"')
    expect(result.html).toContain("flowchart TB")
    expect(result.html).toContain("A[&#x3C;Start>] --> B[Done]")
    expect(result.html).not.toContain("<Start>")
  })

  it("wraps tables without changing rendered text", async () => {
    const result = await renderDriveMarkdownFragment([
      "| # | 说明 |",
      "| --- | --- |",
      "| 1 | 来自本地计算，不直接对应后台响应数组。 |",
    ].join("\n"))

    const text = result.html.replace(/<[^>]+>/g, "")
    expect(result.html).toContain('data-drive-markdown-table-scroll="true"')
    expect(text).toContain("#")
    expect(text).toContain("说明")
    expect(text).toContain("来自本地计算，不直接对应后台响应数组。")
  })

  it("renders safe HTML break tags inside table cells while escaping other raw HTML", async () => {
    const result = await renderDriveMarkdownFragment([
      "| 摘要 | 会计分录 |",
      "| --- | --- |",
      "| 计提工资 | 借：管理费用<br>贷：应付职工薪酬 |",
      "| 发放工资 | 借：应付职工薪酬<br/>贷：银行存款 |",
      "| 备注 | 第一行<br />第二行 <em>保持转义</em> |",
      "",
      "表外<br>保持转义",
    ].join("\n"))

    expect(result.html).toMatch(/借：管理费用<br[^>]*>\s*贷：应付职工薪酬/u)
    expect(result.html).toMatch(/借：应付职工薪酬<br[^>]*>\s*贷：银行存款/u)
    expect(result.html).toMatch(/第一行<br[^>]*>\s*第二行 &#x3C;em>保持转义&#x3C;\/em>/u)
    expect(result.html).toContain("表外&#x3C;br>保持转义")
    expect(result.renderedText).toContain("借：管理费用\n贷：应付职工薪酬")
    expect(result.renderedText).toContain("表外<br>保持转义")
    expect(result.projection.segments.filter((segment) => segment.mapping === "generated")).toHaveLength(3)
  })

  it("removes relative resource urls from markdown previews", async () => {
    const result = await renderDriveMarkdownFragment([
      "# Notes",
      "",
      "![diagram](./diagram.png)",
      "",
      "[local doc](../guide.md)",
      "",
      "[external](https://example.com/guide)",
    ].join("\n"))

    const html = result.html
    expect(html).not.toMatch(/<img[^>]*\ssrc="\.\/diagram\.png"/u)
    expect(html).toContain('data-drive-markdown-relative-src="./diagram.png"')
    expect(html).not.toContain("../guide.md")
    expect(html).toMatch(/<a[^>]*href="https:\/\/example\.com\/guide"[^>]*>external<\/a>/u)
  })

  it("opens complete web urls in a new browser context", async () => {
    const result = await renderDriveMarkdownFragment([
      "https://example.com/plain",
      "",
      "[secure](https://example.com/secure)",
      "",
      "[insecure](http://example.com/insecure)",
      "",
      "[heading](#notes)",
      "",
      "[local](./notes.md)",
    ].join("\n"))

    expect(result.html).toContain('<a href="https://example.com/plain" target="_blank" rel="noopener noreferrer">https://example.com/plain</a>')
    expect(result.html).toContain('<a href="https://example.com/secure" target="_blank" rel="noopener noreferrer">secure</a>')
    expect(result.html).toContain('<a href="http://example.com/insecure" target="_blank" rel="noopener noreferrer">insecure</a>')
    expect(result.html).toContain('<a href="#notes">heading</a>')
    expect(result.html).toContain('<a>local</a>')
  })

  it("renders resolved Markdown and standalone raw images without changing other relative links", async () => {
    const result = await renderDriveMarkdownFragment([
      "![diagram](./diagram.png)",
      "",
      "![missing](./missing.png)",
      "",
      '[ref]: ../assets/ref.png "Reference"',
      "![reference][ref]",
      "",
      '<img src="images/raw.png" alt="Raw" width="320" height="180" loading="lazy" class="drop" srcset="drop">',
      "",
      "[local doc](../guide.md)",
      "",
      "![public](/files/asset_123)",
      "",
      "![hosted](/object/img_123)",
    ].join("\n"), {
      allowStandaloneRawImages: true,
      relativeImageUrls: new Map([
        ["./diagram.png", "/share/share_1/items/image_1/download"],
        ["./missing.png", null],
        ["../assets/ref.png", "/share/share_1/items/image_2/download"],
        ["images/raw.png", "/share/share_1/items/image_3/download"],
      ]),
    })

    expect(result.html).toMatch(/<img[^>]*src="\/share\/share_1\/items\/image_1\/download"[^>]*alt="diagram"[^>]*>/u)
    expect(result.html).toMatch(/<img[^>]*alt="missing"[^>]*>/u)
    expect(result.html).toMatch(/<img[^>]*src="\/share\/share_1\/items\/image_2\/download"[^>]*alt="reference"[^>]*title="Reference"[^>]*>/u)
    expect(result.html).toContain('src="/share/share_1/items/image_3/download"')
    expect(result.html).toContain('data-drive-markdown-relative-src="images/raw.png"')
    expect(result.html).toContain('alt="Raw"')
    expect(result.html).toContain('width="320"')
    expect(result.html).toContain('height="180"')
    expect(result.html).toContain('loading="lazy"')
    expect(result.html).not.toContain("class=")
    expect(result.html).not.toContain("srcset=")
    expect(result.html).not.toContain("../guide.md")
    expect(result.html).toContain('src="/files/asset_123"')
    expect(result.html).toContain('src="/object/img_123"')
  })

  it("matches resolved image URLs after remark encodes Unicode path segments", async () => {
    const result = await renderDriveMarkdownFragment([
      "![unicode](./中文图片.png)",
      "",
      "![space](<./名称 含空格.png>)",
    ].join("\n"), {
      relativeImageUrls: new Map([
        ["./中文图片.png", "/share/share_1/items/unicode/download"],
        ["./名称 含空格.png", "/share/share_1/items/space/download"],
      ]),
    })

    expect(result.html).toContain('src="/share/share_1/items/unicode/download"')
    expect(result.html).toContain('src="/share/share_1/items/space/download"')
  })

  it("renders resolved explicit Windows image paths after remark encodes their separators", async () => {
    const inlineSource = String.raw`.\image\订单\inline.png?version=1#preview`
    const referenceSource = String.raw`..\assets\reference.jpg`
    const rawSource = String.raw`.\image\raw.webp`
    const missingSource = String.raw`.\image\missing.png`
    const markdown = [
      `![inline](${inlineSource})`,
      "",
      "![reference][diagram]",
      "",
      `[diagram]: ${referenceSource} "Diagram"`,
      "",
      `<img src="${rawSource}" alt="Raw">`,
      "",
      `![missing](${missingSource})`,
    ].join("\n")

    const result = await renderDriveMarkdownFragment(markdown, {
      allowStandaloneRawImages: true,
      relativeImageUrls: new Map([
        [inlineSource, "/drive/items/inline/download?version=1#preview"],
        [referenceSource, "/drive/items/reference/download"],
        [rawSource, "/drive/items/raw/download"],
        [missingSource, null],
      ]),
    })

    expect(result.html).toContain('src="/drive/items/inline/download?version=1#preview"')
    expect(result.html).toContain('src="/drive/items/reference/download"')
    expect(result.html).toContain('src="/drive/items/raw/download"')
    expect(result.html).toContain(`data-drive-markdown-relative-src="${inlineSource}"`)
    expect(result.html).toContain(`data-drive-markdown-relative-src="${referenceSource}"`)
    expect(result.html).toContain(`data-drive-markdown-relative-src="${rawSource}"`)
    expect(result.html).toMatch(/<img(?=[^>]*alt="missing")(?=[^>]*data-drive-markdown-relative-src="\.\\image\\missing\.png")(?![^>]*\ssrc=)[^>]*>/u)
    expect(result.html).not.toContain("%5C")
  })

  it("renders every documented CommonMark relative image form", async () => {
    const result = await renderDriveMarkdownFragment([
      '![plain](./images/plain.png "Plain")',
      "![angle](<./images/angle photo.png>)",
      "![encoded](./images/encoded%20photo.webp)",
      "![reference][diagram]",
      "",
      '[diagram]: <../assets/reference image.jpg> "Reference"',
    ].join("\n"), {
      relativeImageUrls: new Map([
        ["./images/plain.png", "/drive/items/plain/download"],
        ["./images/angle photo.png", "/drive/items/angle/download"],
        ["./images/encoded%20photo.webp", "/drive/items/encoded/download"],
        ["../assets/reference image.jpg", "/drive/items/reference/download"],
      ]),
    })

    expect(result.html).toMatch(/<img[^>]*src="\/drive\/items\/plain\/download"[^>]*alt="plain"[^>]*title="Plain"[^>]*>/u)
    expect(result.html).toMatch(/<img[^>]*src="\/drive\/items\/angle\/download"[^>]*alt="angle"[^>]*>/u)
    expect(result.html).toMatch(/<img[^>]*src="\/drive\/items\/encoded\/download"[^>]*alt="encoded"[^>]*>/u)
    expect(result.html).toMatch(/<img[^>]*src="\/drive\/items\/reference\/download"[^>]*alt="reference"[^>]*title="Reference"[^>]*>/u)
  })

  it("renders a safe inline relative image whose path contains unescaped spaces", async () => {
    const result = await renderDriveMarkdownFragment("before ![space](./images/team photo.png) after", {
      relativeImageUrls: new Map([
        ["./images/team photo.png", "/drive/items/image-space/download"],
      ]),
    })

    expect(result.html).toContain('src="/drive/items/image-space/download"')
    expect(result.html).toContain('data-drive-markdown-relative-src="./images/team%20photo.png"')
    expect(result.html).toContain('alt="space"')
    expect(result.renderedText).toBe("before space after")
  })

  it("extracts a nested heading outline and injects stable heading ids", async () => {
    const result = await renderDriveMarkdownFragment([
      "# Notes!",
      "",
      "## 当前 状态",
      "",
      "### 当前 状态",
      "",
      "## 当前 状态",
      "",
      "#### Deep",
    ].join("\n"))

    expect(result.html).toMatch(/<h1[^>]*id="notes"[^>]*>Notes!<\/h1>/u)
    expect(result.html).toMatch(/<h2[^>]*id="当前-状态"[^>]*>当前 状态<\/h2>/u)
    expect(result.html).toMatch(/<h3[^>]*id="当前-状态-2"[^>]*>当前 状态<\/h3>/u)
    expect(result.html).toMatch(/<h2[^>]*id="当前-状态-3"[^>]*>当前 状态<\/h2>/u)
    expect(result.outline).toEqual([
      {
        id: "notes",
        text: "Notes!",
        depth: 1,
        children: [
          {
            id: "当前-状态",
            text: "当前 状态",
            depth: 2,
            children: [
              {
                id: "当前-状态-2",
                text: "当前 状态",
                depth: 3,
                children: [],
              },
            ],
          },
          {
            id: "当前-状态-3",
            text: "当前 状态",
            depth: 2,
            children: [
              {
                id: "deep",
                text: "Deep",
                depth: 4,
                children: [],
              },
            ],
          },
        ],
      },
    ])
  })

  it("omits empty headings from the outline without changing rendered content or projection", async () => {
    const result = await renderDriveMarkdownFragment([
      "# Notes",
      "",
      "#####",
      "",
      "## Details",
      "",
      "#####",
      "",
      "## Summary",
    ].join("\n"))

    expect(result.html).toMatch(/<h5[^>]*id="heading-2"[^>]*><\/h5>/u)
    expect(result.html).toMatch(/<h5[^>]*id="heading-4"[^>]*><\/h5>/u)
    expect(result.html).toMatch(/<h2[^>]*id="details"[^>]*>Details<\/h2>/u)
    expect(result.html).toMatch(/<h2[^>]*id="summary"[^>]*>Summary<\/h2>/u)
    expect(result.renderedText).toBe("NotesDetailsSummary")
    expect(result.projection.blocks.filter((block) => block.type === "heading")).toHaveLength(5)
    expect(result.projection.blocks.filter((block) => block.type === "heading" && block.renderedStart === block.renderedEnd)).toHaveLength(2)
    expect(result.outline).toEqual([
      {
        id: "notes",
        text: "Notes",
        depth: 1,
        children: [
          {
            id: "details",
            text: "Details",
            depth: 2,
            children: [],
          },
          {
            id: "summary",
            text: "Summary",
            depth: 2,
            children: [],
          },
        ],
      },
    ])
  })

  it("renders punctuation escaped inside autolinks as literal text", async () => {
    const shareUrl = "https://synapse.d2.pub/share/shr_Ardg-oQHwrTJ5dI3zz_LUfPIhH7Peadb"
    const result = await renderDriveMarkdownFragment([
      "网页分享：平台供应商与平台物料原型-单文件版",
      "",
      "https://synapse.d2.pub/share/shr\\_Ardg-oQHwrTJ5dI3zz\\_LUfPIhH7Peadb",
      "",
      "<https://example.com/发布\\_说明>",
    ].join("\n"))

    expect(result.html).toContain(`href="${shareUrl}"`)
    expect(result.html).toContain(`>${shareUrl}</a>`)
    expect(result.html).toContain(">https://example.com/发布_说明</a>")
    expect(result.html).not.toContain("\\")
    expect(result.renderedText).toContain(shareUrl)
    expect(result.renderedText).not.toContain("\\")
  })

  it("keeps explicit links and plain text escapes with the parser", async () => {
    const result = await renderDriveMarkdownFragment([
      "[原型\\_说明](https://example.com/a\\_b)",
      "",
      "图片\\_说明 通过\\=已通过",
    ].join("\n"))

    expect(result.html).toContain('href="https://example.com/a_b"')
    expect(result.html).toContain(">原型_说明</a>")
    expect(result.html).toContain("图片_说明 通过=已通过")
    expect(result.html).not.toContain("\\")
  })

  it("renders sanitized message HTML via the lightweight message renderer and reuses cached results", async () => {
    const markdown = '## 留言\n\n支持 **加粗**、[链接](https://example.com) 与 <script>alert(1)</script>'
    const first = await renderDriveMarkdownMessageHtml(markdown)
    const second = await renderDriveMarkdownMessageHtml(markdown)

    expect(first).toContain("<h2>留言</h2>")
    expect(first).toContain("<strong>加粗</strong>")
    expect(first).toContain('href="https://example.com"')
    expect(first).not.toContain("<script>")
    expect(second).toBe(first)
  })

  it("caches prepared HTML per relative URL mapping without leaking between distinct mappings", async () => {
    const prepared = await prepareDriveMarkdownDocument("# Notes\n\n![图](./image.png)", {
      allowStandaloneRawImages: true,
    })
    expect(prepared.relativeImages).toHaveLength(1)

    const mapA = new Map<string, string | null>([["./image.png", "/share/a/download"]])
    const mapB = new Map<string, string | null>([["./image.png", "/share/b/download"]])
    const a1 = await renderPreparedDriveMarkdownDocument(prepared, { relativeImageUrls: mapA, imageLoading: "browser" })
    const a2 = await renderPreparedDriveMarkdownDocument(prepared, { relativeImageUrls: mapA, imageLoading: "browser" })
    const b = await renderPreparedDriveMarkdownDocument(prepared, { relativeImageUrls: mapB, imageLoading: "browser" })

    expect(a1.html).toContain('src="/share/a/download"')
    expect(a2.html).toBe(a1.html)
    expect(b.html).toContain('src="/share/b/download"')
    expect(b.html).not.toContain("/share/a/download")
  })
})
