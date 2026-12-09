# Drive TipTap Markdown 编辑器实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为云盘纯 Markdown 文档与文末留言新建独立的 TipTap（ProseMirror）富文本编辑器，在并行过渡期内与旧 `MDXeditor` 并存于打开方式菜单，彻底解耦 MDX 代码并根治 Markdown 解析失败与全文改写问题。

**Architecture:** 在 `dashboard/src/features/drive-browser/renderers/tiptap/` 下自建零依赖 `mdxeditor-*` 的完整编辑器模块：使用 TipTap v3 作为 Headless 交互引擎，外接与 `server` 同源的 `unified` / `remark-parse` / `remark-gfm` / `remark-frontmatter` / `remark-stringify` 纯函数转换层，实现全量未知语法无损原子透传与顶层块级指纹原文回填；外围直接复用云盘既有生命周期、托管图片、目录树和参数化后的批注几何共享层。

**Tech Stack:** React 19、TypeScript 6、HeroUI React v3、Tailwind CSS 4、TipTap v3 (`@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/extension-*`)、`unified` / `remark-parse` / `remark-gfm` / `remark-frontmatter` / `remark-stringify`、`mermaid`、Vitest + `@vitest/browser-playwright`。

**Spec:** [2026-12-09-drive-tiptap-editor-design.md](/Users/liyang/Documents/code/github/Synapse/docs/superpowers/specs/2026-12-09-drive-tiptap-editor-design.md)

## Global Constraints

- 严格遵守 [ADR 0213](/Users/liyang/Documents/code/github/Synapse/docs/adr/0213-keep-drive-markdown-source-authoritative-across-collaboration.md)：Markdown 源文本是权威真源；TipTap 走单人显式保存 + `baseVersionId` 409 冲突保护，协同文档切入前先 `reload`；不改动 `server/` 协议、存储、权限或 MCP。
- 彻底隔离 MDX：TipTap 严禁导入或复用任何 `mdxeditor-*` 文件、`reader.css` 或 `@mdxeditor/editor`。
- 并行入口边界：纯 Markdown（`preview.kind === 'markdown'` 且非 `/\.mdx$/iu`）打开方式顺序为 `预览 / TipTap / MDXeditor / 代码`（默认 `预览`）；`.mdx` 保持 `预览 / MDXeditor / 代码`。
- 零崩溃与安全红线：永远不因合法 Markdown 语法抛解析错误退回整篇源码；严禁使用 `innerHTML` / `dangerouslySetInnerHTML` 执行原始 HTML；上传图片失败绝不残留 `blob:` / `data:` URL；相对路径图片仅在展示层代理，不改写持久化 `src`。
- Dashboard UI 门禁（`dashboard/CLAUDE.md` 与 `scripts/check-ui-boundaries.mjs`）：仅使用 `@heroui/react` 组件与语义 Token，禁止 `@radix-ui/*` / `sonner` / `components/ui/*` / 硬编码色值；白色表面（`bg-surface` / `Modal.Dialog` / `Popover.Content`）上的表单控件必须显式 `variant="secondary"`；带标准 `Header` 的弹窗禁止 `p-0`/`px-0`/`py-0`；顶部导航组沿用 `group: '文档导航'`，不加装饰性图标；所有非正文 UI 标注 `data-drive-markdown-comment-excluded="true"`。

## Review Focus

1. **拆块/复制块后的 `__sourceMeta` 错用**：用户在带 `sourceSlice` 的块内按回车拆块或复制粘贴块时，新产生副本必须自动清空 `__sourceMeta`，防止导出时重复输出整段旧原文（钉在 Task 2 & Task 3 测试）。
2. **源码 ↔ 富文本只读切换触发假 `dirty`**：未编辑时切去工具栏「源码」看一眼再切回「富文本」不得把 `dirty` 置为 `true`；在源码态修改后切回富文本则必须保留 `dirty === true` 且草稿不丢（钉在 Task 5 测试）。
3. **Mermaid 预览 ↔ 源码切换与批注偏移同步**：Mermaid 块切到源码态时必须从 `codeBlockTextReader` 注销（恢复原生 `<pre><code>` 可测量高亮），切回 SVG 预览态时重新注册并通知重测（钉在 Task 4 & Task 8 测试）。
4. **“单图包装 HTML”剪贴板误判**：浏览器右键复制图片或截图工具常同时带 `text/html: "<img ...>"` 和 `image/png`，必须识别纯单图包装 HTML 并优先走 `image/*` 托管上传，不能当结构化 HTML 丢弃本地图片字节（钉在 Task 5 测试）。
5. **非标准尖括号泛型与真实 HTML 混排同一行**：如 `返回 List<OrderDTO> 和 <kbd>Ctrl+S</kbd> 及 <script>alert(1)</script>`，同一段内 `<OrderDTO>` 必须保持普通可编辑文本（不加 `\<`、不变药丸），`<kbd>` 与 `<script>` 必须是不可执行的 `rawMarkdownInline` 徽章（钉在 Task 3 测试）。

---

## 文件结构总览

```text
dashboard/package.json                                                    # 新增 TipTap v3 与 remark 依赖
dashboard/src/features/drive-browser/renderers/
  drive-editor-comment-geometry.ts                                        # 参数化 contentRootSelector
  drive-document-editor-comments.tsx                                      # 透传 contentRootSelector
  markdown-mermaid-renderer.ts                                            # 导出单图安全渲染函数 renderDriveMermaidSvg
  drive-renderer-registry.ts                                              # 注册 tiptap 打开方式（纯 .md 四项，.mdx 不变）
  lazy-drive-renderers.tsx                                                # 懒加载 DriveTipTapRenderer
  drive-renderer-shell.tsx                                                # 讨论定位、协同 reload 与派发加入 tiptap
  drive-preview-actions.ts                                                # 标题展示加入 tiptap
  tiptap/
    tiptap-editor.css                                                     # .drive-tiptap-content 独立排版样式
    tiptap-schema-extensions.ts                                           # Schema、自定义节点、防克隆插件与扩展组装
    tiptap-markdown-codec.ts                                              # remark ↔ ProseMirror 转换、透传、块级指纹回填与智能粘贴解析
    tiptap-markdown-codec.test.ts                                         # 黄金样本与无损往返回归库
    tiptap-editor-context.tsx                                             # NodeView 共享上下文（相对图映射、Mermaid 读取器注册、只读态）
    tiptap-code-block-view.tsx                                            # 代码块语言选择 + Mermaid 安全预览/源码切换 NodeView
    tiptap-image-view.tsx                                                 # 相对图片展示代理与无空 title NodeView
    tiptap-raw-markdown-views.tsx                                         # 未知块/行内源码卡片与隐藏 HTML 注释 NodeView
    tiptap-paste-handler.ts                                               # 纯文本 Markdown 智能粘贴 + 混合 HTML/图片仲裁与 data: 图上传
    tiptap-paste-handler.test.ts                                          # 剪贴板粘贴单元测试
    tiptap-toolbar.tsx                                                    # HeroUI 格式工具栏、链接弹窗、表格操作条与源码切换
    tiptap-outline.ts                                                     # 独立目录控制器 useDriveTipTapOutline
    tiptap-renderer.tsx                                                   # DriveTipTapRenderer 云盘正文编辑器
    tiptap-renderer.test.tsx                                              # 正文编辑器单元测试
    tiptap-message-editor.tsx                                             # 精简版 TipTap 留言编辑器
dashboard/src/features/drive-browser/
  drive-message-rich-composer.tsx                                         # 迁至 tiptap-message-editor，移除 MDXEditor 依赖
  drive-message-commonmark-integration.test.tsx                           # 更新并覆盖 TipTap 留言集成测试
```

---

### Task 1: 安装依赖并解除 3 处共享基础耦合

**Files:**
- Modify: `dashboard/package.json`
- Modify: `dashboard/src/features/drive-browser/renderers/drive-editor-comment-geometry.ts:55-105,180-206`
- Modify: `dashboard/src/features/drive-browser/renderers/drive-document-editor-comments.tsx:76-150`
- Modify: `dashboard/src/features/drive-browser/renderers/markdown-mermaid-renderer.ts:41-96,193-220`
- Test: `dashboard/src/features/drive-browser/renderers/mdxeditor-comment-geometry.test.ts`
- Test: `dashboard/src/features/drive-browser/renderers/markdown-mermaid-renderer.test.ts`

**Interfaces:**
- Produces:
  - `DriveEditorCommentGeometryInput.contentRootSelector?: string`（默认 `'.drive-mdxeditor-content'`）
  - `useDriveDocumentEditorComments({ ..., contentRootSelector?: string })`
  - `renderDriveMermaidSvg(input: { readonly source: string; readonly root: HTMLElement; readonly signal?: AbortSignal; readonly loadMermaid?: DriveMermaidLoader }): Promise<SVGSVGElement>`

- [ ] **Step 1: 为 `contentRootSelector` 参数化与 `renderDriveMermaidSvg` 编写失败测试**

在 `mdxeditor-comment-geometry.test.ts` 追加测试用例，验证传入 `contentRootSelector: '.drive-tiptap-content'` 时只扫描该容器而不依赖 `.drive-mdxeditor-content`；在 `markdown-mermaid-renderer.test.ts` 追加测试用例，验证 `renderDriveMermaidSvg({ source: 'graph TD; A-->B', root, loadMermaid })` 返回带 `role="img"`、`aria-label` 且清除 `max-width` 内联样式的 `SVGSVGElement`，且使用 `securityLevel: 'strict'` 与 `htmlLabels: false`。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/renderers/mdxeditor-comment-geometry.test.ts src/features/drive-browser/renderers/markdown-mermaid-renderer.test.ts`
Expected: FAIL（`renderDriveMermaidSvg` 未导出、`contentRootSelector` 未生效）

- [ ] **Step 3: 安装 TipTap v3 与同源 remark 依赖**

Run:
```bash
pnpm --filter @synapse/dashboard add @tiptap/react @tiptap/pm @tiptap/starter-kit @tiptap/extension-table @tiptap/extension-table-row @tiptap/extension-table-header @tiptap/extension-table-cell @tiptap/extension-task-list @tiptap/extension-task-item @tiptap/extension-link @tiptap/extension-image @tiptap/extension-placeholder unified@^11.0.5 remark-parse@^11.0.0 remark-gfm@^4.0.1 remark-frontmatter remark-stringify
```
安装后核对 `dashboard/package.json` 未引入 `@radix-ui/*` 等违禁依赖。

- [ ] **Step 4: 实现 `contentRootSelector` 参数化与 `renderDriveMermaidSvg`**

- 在 `drive-editor-comment-geometry.ts` 中新增常量 `DEFAULT_CONTENT_ROOT_SELECTOR = '.drive-mdxeditor-content'`，在 `DriveEditorCommentGeometryInput` 增加可选 `contentRootSelector?: string`，替换第 98 行与第 187 行硬编码选择器为 `current.contentRootSelector ?? DEFAULT_CONTENT_ROOT_SELECTOR`；
- 在 `drive-document-editor-comments.tsx` 中将 `contentRootSelector?: string` 透传到 `useDriveEditorCommentGeometry`；
- 在 `markdown-mermaid-renderer.ts` 中导出 `renderDriveMermaidSvg`，复用 `createDriveMermaidConfig` 与 `enqueueMermaidRender`，并让 `renderDriveMermaidDiagrams` 内部复用同一套 SVG 解析与属性清洗逻辑，不改变阅读模式既有行为。

- [ ] **Step 5: 运行测试与 UI 边界检查确认通过**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/renderers/mdxeditor-comment-geometry.test.ts src/features/drive-browser/renderers/markdown-mermaid-renderer.test.ts && pnpm --filter @synapse/dashboard check:ui`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add pnpm-lock.yaml dashboard/package.json dashboard/src/features/drive-browser/renderers/drive-editor-comment-geometry.ts dashboard/src/features/drive-browser/renderers/drive-document-editor-comments.tsx dashboard/src/features/drive-browser/renderers/markdown-mermaid-renderer.ts dashboard/src/features/drive-browser/renderers/mdxeditor-comment-geometry.test.ts dashboard/src/features/drive-browser/renderers/markdown-mermaid-renderer.test.ts
git commit -m "chore(drive): 引入 TipTap 与 remark 依赖并参数化批注与 Mermaid 共享接口"
```

---

### Task 2: 定义 TipTap Schema、自定义原子节点与 `__sourceMeta` 防克隆插件

**Files:**
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-schema-extensions.ts`
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-schema-extensions.test.ts`

**Interfaces:**
- Consumes: TipTap v3 扩展包
- Produces:
  - `export type DriveSourceMeta = { readonly id: string; readonly sourceSlice: string; readonly leadingSeparator: string; readonly initialFingerprint: string }`
  - `export type RawMarkdownBlockKind = 'frontmatter' | 'html' | 'footnote-definition' | 'definition' | 'markdown'`
  - `export type RawMarkdownInlineKind = 'html' | 'footnote-reference' | 'link-reference' | 'image-reference' | 'markdown'`
  - `export type DriveTipTapEditorMode = 'document' | 'message'`
  - `export type DriveTipTapNodeViewFactories = { readonly codeBlock?: NodeViewRenderer; readonly driveImage?: NodeViewRenderer; readonly rawMarkdownBlock?: NodeViewRenderer; readonly rawMarkdownInline?: NodeViewRenderer; readonly htmlCommentBlock?: NodeViewRenderer; readonly htmlCommentInline?: NodeViewRenderer }`
  - `export function createDriveTipTapExtensions(options?: { readonly mode?: DriveTipTapEditorMode; readonly placeholder?: string; readonly nodeViews?: DriveTipTapNodeViewFactories }): Extensions`
  - `export const DRIVE_TOP_LEVEL_SOURCE_META_TYPES: readonly string[]`

- [ ] **Step 1: 编写 Schema 嵌套、节点属性与 `__sourceMeta` 防克隆失败测试**

在 `tiptap-schema-extensions.test.ts` 编写以下断言：
1. Schema 允许 `blockquote` 嵌套 `bulletList` / `heading` / `codeBlock` / `blockquote`；允许 `listItem` 嵌套 `codeBlock` / `blockquote` / `table` / `horizontalRule` / 多 `paragraph`；允许 `orderedList` 保留 `start: 3`；允许 `tableCell`/`tableHeader` 保留 `textAlign` 与插入 `hardBreak`；
2. `driveImage` 接受 `{ src, alt, title, width, height, rawHtmlTag, referenceId, referenceType, referenceLabel }` 且 `title: null` 时渲染 DOM 不含 `title=""`；
3. `rawMarkdownBlock`、`rawMarkdownInline`、`htmlCommentBlock`、`htmlCommentInline` 均为原子节点（`atom: true`），DOM 输出含 `data-drive-markdown-comment-excluded="true"`；
4. **Review Focus #1 回归测试**：创建带 `__sourceMeta: { id: 'b1', ... }` 的段落，执行 `editor.commands.splitBlock()`（模拟回车拆块）后，原块与新块不得共享相同 `id`，且拆分产生的新块 `__sourceMeta` 被 `appendTransaction` 插件清空为 `null`；粘贴复制同一带 `__sourceMeta` 块后同样清空副本的 `__sourceMeta`。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/renderers/tiptap/tiptap-schema-extensions.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `tiptap/tiptap-schema-extensions.ts`**

- 基于 `StarterKit.configure({ link: false, codeBlock: false, blockquote: ..., listItem: ... })` 扩展，并确保：
  - `blockquote` 与 `listItem` 的 `content` 均支持完整块级嵌套（`'block+'`）；
  - `Link.configure({ autolink: false, openOnClick: false, linkOnPaste: false })` 禁止激进自动链接改写原文；
  - `Table`、`TableRow`、`TableHeader`、`TableCell` 扩展 `textAlign` 属性与单元格内 `Shift-Enter` 插入 `hardBreak` 快捷键；
  - `DriveCodeBlockExtension` 保留 `language`、`meta` 属性，并支持通过可选 `nodeViews.codeBlock` 注入 React NodeView；
  - `DriveImageExtension` 保留 `src` / `alt` / `title` / `width` / `height` / `rawHtmlTag` / `referenceId` / `referenceType` / `referenceLabel`，`renderHTML` 仅在非空时输出 `title`；
  - `RawMarkdownBlockExtension`、`RawMarkdownInlineExtension`、`HtmlCommentBlockExtension`、`HtmlCommentInlineExtension` 设为 `atom: true`、`selectable: true`，不把 `raw` 写入 `innerHTML`，并标注 `data-drive-markdown-comment-excluded="true"`；
  - `SourceMetaExtension`：通过 `addGlobalAttributes` 为全部顶层块类型注册不渲染到 DOM 的 `__sourceMeta: { default: null }`，并通过 ProseMirror `Plugin.appendTransaction` 在每次 `docChanged` 后检查顶层节点的 `__sourceMeta.id`：凡出现重复 `id`（拆块/复制粘贴产生）或节点实际内容已被拆分/合并导致不再唯一，清空重复项的 `__sourceMeta` 为 `null`；
  - `mode: 'message'` 精简模式下排除 `Table`（如留言需保留基础表格也可保留，按设计保持与正文同一转换层兼容，仅隐藏文档级重型配置）。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/renderers/tiptap/tiptap-schema-extensions.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add dashboard/src/features/drive-browser/renderers/tiptap/tiptap-schema-extensions.ts dashboard/src/features/drive-browser/renderers/tiptap/tiptap-schema-extensions.test.ts
git commit -m "feat(drive): 定义 TipTap Schema、透传原子节点与块元数据防克隆插件"
```

---

### Task 3: 实现 `remark ↔ ProseMirror` 高保真转换层与块级指纹回填

**Files:**
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-markdown-codec.ts`
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-markdown-codec.test.ts`

**Interfaces:**
- Consumes: `createDriveTipTapExtensions`, `DriveSourceMeta`, `RawMarkdownBlockKind`, `RawMarkdownInlineKind` from `tiptap-schema-extensions.ts`
- Produces:
  - `export type TipTapDocumentContext = { readonly originalMarkdown: string; readonly lineEnding: '\n' | '\r\n'; readonly hasTrailingNewline: boolean; readonly leadingWhitespace: string; readonly trailingWhitespace: string; readonly originalTopLevelIds: readonly string[] }`
  - `export type ParsedTipTapDocument = { readonly doc: ProseMirrorNode; readonly context: TipTapDocumentContext }`
  - `export function parseMarkdownToTipTapDoc(markdown: string, schema: Schema): ParsedTipTapDocument`
  - `export function serializeTipTapDocToMarkdown(doc: ProseMirrorNode, context: TipTapDocumentContext, options?: { readonly docChanged?: boolean }): string`
  - `export function computeTipTapBlockFingerprint(node: ProseMirrorNode): string`
  - `export function parsePastedMarkdownFragment(text: string, schema: Schema): Slice | null`

- [ ] **Step 1: 编写黄金样本与无损往返失败测试库**

在 `tiptap-markdown-codec.test.ts` 覆盖设计文档 §7.1 与 Review Focus #1/#5 的全部样本：
1. **无编辑字节级保真**：14 类 CommonMark 样本 + MDXEditor 崩溃样本（引用链接 `[文档][doc]`、引用图片 `![图][pic]`、折叠/快捷引用、GFM 脚注 `[^1]`、YAML/TOML Frontmatter、引用块嵌套列表/标题/代码块/多层嵌套、列表项嵌套代码块/引用/表格/分割线/多段、混合普通与任务列表、列数不一致表格、Mermaid + `<details>` 长文档、Windows `\r\n`）经 `parseMarkdownToTipTapDoc` → `serializeTipTapDocToMarkdown(..., { docChanged: false })` **严格等于原字符串**；即使传 `docChanged: true` 但节点未变，顶层块指纹全命中仍**严格等于原字符串**。
2. **脏块级最小 Diff 回填**：构造 5 个顶层块（含 Frontmatter、星号列表 `* a`、引用链接段落、Mermaid 块、复杂表格），仅修改其中第 3 段的文字后导出，断言：
   - 第 3 段输出修改后的新文字；
   - 其余 4 块（含 Frontmatter、`* a` 列表符、Mermaid、表格对齐与空白分隔）**逐字节原样保留**。
3. **Review Focus #5（同段混排泛型与真实 HTML）**：输入 `返回 List<OrderDTO> 和 <kbd>Ctrl+S</kbd> 及 <script>alert(1)</script>`：
   - 断言解析后 `<OrderDTO>` 在普通 `text` 节点中、`<kbd>` 与 `<script>` 在 `rawMarkdownInline` 节点中；
   - 追加文字导出再重开，断言输出含 `List<OrderDTO>`（无 `\<`）、`<kbd>Ctrl+S</kbd>`、`<script>alert(1)</script>` 且 `<OrderDTO>` 仍不是 `rawMarkdownInline`。
4. **图片与 `imageReference` 解析**：
   - `![图][pic]\n\n[pic]: ./a.png "说明"` 解析后产生 `driveImage`（`src: './a.png'`, `title: '说明'`, `referenceId: 'pic'`）而非 `rawMarkdownInline`；
   - 悬空 `![图][missing]` 退化为 `rawMarkdownInline`；
   - 纯 `<img src="./a.png" width="120" alt="图">` 映射为 `driveImage`；带 `onerror` 或非法属性的 `<img>` 映射为 `rawMarkdownInline`。
5. **不齐列表格与单元格 `<br>`**：列数不齐的表格导入后按最长行补齐单元格，保留所有多余列文字与图片；表格内 `<br>` 导入为 `hardBreak` 并导出为 `<br>`。
6. **拆块后安全导出**：对带 `__sourceMeta` 的段落拆分为两段并仅修改第二段后导出，两段文字正确且不重复出现整段原文。
7. **`parsePastedMarkdownFragment`**：能将 `# 标题\n\n- A\n- B` 和 GFM 表格解析为 ProseMirror `Slice`，对普通无语法句子返回 `null`。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/renderers/tiptap/tiptap-markdown-codec.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `tiptap/tiptap-markdown-codec.ts`**

核心实现要点：
- **解析器管线**：`unified().use(remarkParse).use(remarkGfm).use(remarkFrontmatter, ['yaml', 'toml'])`，纯 CommonMark/GFM，不含任何 MDX/JSX 插件。
- **HTML 节点分类器**：
  - 匹配 `/^<!--[\s\S]*-->$/u` → `htmlCommentBlock` / `htmlCommentInline`；
  - 行内 `html` 节点匹配纯 `<br\s*\/?>` → `hardBreak`；
  - 纯安全 `<img>`（仅允许 `src`/`alt`/`title`/`width`/`height` 且尺寸为正整数）→ `driveImage`（记录 `rawHtmlTag`）；
  - 独立内置标准 HTML 标签集合（HTML5 标签 + 常见 SVG/安全敏感标签如 `script`/`style`/`iframe`/`object`/`embed`/`form`/`input`）或含属性/闭合标签（`</...>` 或 `<tag attr=...>`）→ `rawMarkdownInline`；
  - 其余孤立尖括号表达（如 `<OrderDTO>`、`<RespVO>`、`<Callout>`、`<T>`）→ 普通 `text` 节点。
- **`definition` 预扫描**：导入前收集 `mdast.children` 里的 `definition` 节点映射 `identifier.toLowerCase() → { url, title }`，供 `imageReference` 解析为 `driveImage`（保留 `referenceId`/`referenceType`/`referenceLabel`）；`definition` 节点本身保留为 `rawMarkdownBlock(kind: 'definition')`。
- **混合普通/任务列表**：一个 `list` 含混排的 `checked: boolean` 与 `checked: null/undefined` 时，按连续分组拆为相邻 `bulletList`/`orderedList` 与 `taskList`，并给拆出的块记录成组元信息（未改时合并回填原 `sourceSlice`）。
- **指纹与序列化**：
  - `computeTipTapBlockFingerprint(node)`：将 `node.toJSON()` 递归剔除 `attrs.__sourceMeta` 后规范化 JSON 字符串并计算确定性哈希；
  - `serializeTipTapDocToMarkdown`：若 `docChanged === false` 直接返回 `context.originalMarkdown`；否则遍历顶层块，若 `__sourceMeta` 存在且指纹一致则复用 `sourceSlice`，否则单块转 `mdast` 后交由 `unified().use(remarkGfm).use(remarkFrontmatter, ['yaml', 'toml']).use(remarkStringify, { bullet: '-', emphasis: '*', strong: '*', rule: '-', fences: true, listItemIndent: 'one', handlers: { text: ... } })` 序列化（自定义 `handlers.text` 避免 `<`、`<=`、`Generic<`、`{expr}` 产生多余 `\`）；相邻未改动块沿用原始 `leadingSeparator`，最后还原 `lineEnding` 与尾部换行。

- [ ] **Step 4: 运行测试确认全部黄金样本通过**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/renderers/tiptap/tiptap-markdown-codec.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add dashboard/src/features/drive-browser/renderers/tiptap/tiptap-markdown-codec.ts dashboard/src/features/drive-browser/renderers/tiptap/tiptap-markdown-codec.test.ts
git commit -m "feat(drive): 实现 TipTap 的 remark 高保真转换层与块级指纹无损回填"
```

---

### Task 4: 实现独立排版 CSS 与自定义 NodeView（代码块/Mermaid、图片、未知语法卡片）

**Files:**
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-editor.css`
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-editor-context.tsx`
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-code-block-view.tsx`
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-image-view.tsx`
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-raw-markdown-views.tsx`
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-node-views.test.tsx`

**Interfaces:**
- Consumes: `renderDriveMermaidSvg` from `markdown-mermaid-renderer.ts`; schema node types from `tiptap-schema-extensions.ts`
- Produces:
  - `DriveTipTapEditorContextProvider` & `useDriveTipTapEditorContext()`（提供 `readOnly`, `relativeImagePreviewUrls`, `registerMermaidPreviewElement(el, getSource) => cleanup`, `notifyEditorUpdate`）
  - `createDriveTipTapNodeViews(): DriveTipTapNodeViewFactories`（返回 `codeBlock`, `driveImage`, `rawMarkdownBlock`, `rawMarkdownInline`, `htmlCommentBlock`, `htmlCommentInline` 的 `ReactNodeViewRenderer` 工厂）

- [ ] **Step 1: 编写自定义 NodeView 失败测试**

在 `tiptap-node-views.test.tsx` 编写测试断言：
1. **普通代码块**：渲染语言选择控件（标注 `data-drive-markdown-comment-excluded="true"`）与同步 `<pre><code>` 文本节点，**不会**注册到 `registerMermaidPreviewElement`；将语言切换为 `mermaid` 后立即进入 Mermaid 预览态；
2. **Review Focus #3（Mermaid 预览 ↔ 源码切换与 `codeBlockTextReader` 注册）**：`language === 'mermaid'` 默认调用 `renderDriveMermaidSvg` 渲染 SVG 并注册到 `registerMermaidPreviewElement`；点击「编辑源码」切换后立即注销注册并显示可编辑 `<pre><code>`；切回「预览」重新注册并触发 `notifyEditorUpdate`；Mermaid 渲染抛错时显示简洁错误提示且允许编辑源码；
3. **相对路径图片**：`driveImage` 收到 `src="./images/a.png"` 且 `relativeImagePreviewUrls` 映射到 `/resolved/a.png` 时，`<img>` 显示 `/resolved/a.png`，但节点 `attrs.src` 保持 `./images/a.png`；无 `title` 时 DOM 不含 `title` 属性；
4. **未知语法卡片安全与编辑**：`rawMarkdownBlock` 展示 `<script>alert(1)</script>` 时 DOM 中不存在 `<script>` 元素，点击「编辑源码」可修改 `raw` 并写回节点属性，也可删除节点；`rawMarkdownInline` 点击弹出 Popover 编辑或删除；`htmlCommentBlock`/`htmlCommentInline` 隐藏渲染且带 `data-drive-markdown-comment-excluded="true"`。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/renderers/tiptap/tiptap-node-views.test.tsx`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现独立 CSS 与 NodeView 组件**

- `tiptap-editor.css`：为 `.drive-tiptap-content` 定义 H1–H6、段落、列表、任务列表复选框、引用、行内代码、代码块、表格（横向可滚、表头背景、单元格边框与对齐）、图片最大高度居中样式，全部引用主题 CSS 变量，**零硬编码色值，零引用 `reader.css`**；
- `tiptap-code-block-view.tsx`：所有工具条使用 HeroUI 控件（白色表面/灰底按 `check-ui-boundaries.mjs` 规则配 `variant`）并标 `data-drive-markdown-comment-excluded="true"`；`NodeViewContent as="code"` 始终承接原生同步代码文本（在 Mermaid 预览态隐藏该 `<pre>`，并只把该预览态块注册到 `registerMermaidPreviewElement`）；
- `tiptap-image-view.tsx`：使用 `NodeViewWrapper`，代理相对图片 URL，点击/选中态清晰；
- `tiptap-raw-markdown-views.tsx`：严格纯文本展示 `raw`，块级编辑采用标准 HeroUI 展开区或 `Modal`（遵守 `Header/Body/Footer` 间距与 `variant="secondary"` 规则），行内编辑采用 HeroUI `Popover`。

- [ ] **Step 4: 运行测试与 `check:ui` 确认通过**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/renderers/tiptap/tiptap-node-views.test.tsx && pnpm --filter @synapse/dashboard check:ui`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add dashboard/src/features/drive-browser/renderers/tiptap/tiptap-editor.css dashboard/src/features/drive-browser/renderers/tiptap/tiptap-editor-context.tsx dashboard/src/features/drive-browser/renderers/tiptap/tiptap-code-block-view.tsx dashboard/src/features/drive-browser/renderers/tiptap/tiptap-image-view.tsx dashboard/src/features/drive-browser/renderers/tiptap/tiptap-raw-markdown-views.tsx dashboard/src/features/drive-browser/renderers/tiptap/tiptap-node-views.test.tsx
git commit -m "feat(drive): 实现 TipTap 独立排版样式与代码块/Mermaid/图片/透传 NodeView"
```

---

### Task 5: 实现剪贴板仲裁、HeroUI 工具栏、大纲控制器与正文渲染器 `DriveTipTapRenderer`

**Files:**
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-paste-handler.ts`
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-paste-handler.test.ts`
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-toolbar.tsx`
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-outline.ts`
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-renderer.tsx`
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-renderer.test.tsx`

**Interfaces:**
- Consumes:
  - `createDriveTipTapExtensions`, `parseMarkdownToTipTapDoc`, `serializeTipTapDocToMarkdown`, `parsePastedMarkdownFragment`, `createDriveTipTapNodeViews`, `DriveTipTapEditorContextProvider`
  - Shared Drive layers: `useDriveDocumentEditorLifecycle`, `DriveDocumentEditorRecoveryDialogs`, `useDriveDocumentImageUpload`, `useDriveDocumentEditorComments`, `DriveDocumentEditorCommentsFrame`, `useDriveMessages`, `DriveMessagesSection`, `observeDriveHierarchicalListMarkers`, `useRegisterDriveRendererToolbarItems`, `useRegisterDriveRendererUnsavedState`
- Produces:
  - `export function createDriveTipTapPasteHandler(deps: { readonly canEdit: () => boolean; readonly uploadImage: (file: File) => Promise<string>; readonly onError: (message: string) => void }): EditorProps['handlePaste']`
  - `export function DriveTipTapRenderer(props: DriveTipTapRendererProps): ReactElement`

- [ ] **Step 1: 编写剪贴板仲裁与正文渲染器失败测试**

- 在 `tiptap-paste-handler.test.ts` 覆盖：
  1. 仅 `text/plain` 含 Markdown（`# 标题\n\n| A | B |\n| - | - |\n| 1 | 2 |`）→ 解析为标题与表格节点；光标在 `codeBlock` 内或按住 Shift 纯文本粘贴 → 保持原样纯文本；
  2. 同时含结构化 `text/html`（如 Excel/飞书表格 `<table>...</table>`）和 `image/png` → 优先粘贴结构化 HTML 表格，不调用图片上传把表格贴成截图；
  3. 结构化 `text/html` 内嵌 `<img src="data:image/png;base64,...">` → 提取字节上传并替换为 `/object/<id>`，上传失败移除该图片并调用 `onError`，绝不残留 `data:`；外链 `https://` 图片保留；
  4. **Review Focus #4（纯单图包装 HTML）**：剪贴板含 `text/html: "<html><body><img src='https://x/a.png'></body></html>"` 且含 `image/png` 文件 → 判定为单图复制，优先上传本地 `image/png` 托管图片；
  5. 纯图片粘贴校验失败（超 20 MB 或非法 MIME）→ 阻止插入并调用 `onError`。
- 在 `tiptap-renderer.test.tsx` 覆盖：
  1. 初始渲染不触发假 `dirty`；只读与 `login_required` 行为一致；
  2. 编辑正文后 `dirty` 变 `true`，点击保存调用 `editContext.saveText({ text, baseVersionId })`，409 冲突弹出恢复对话框保留本地草稿；
  3. **Review Focus #2（源码 ↔ 富文本切换）**：未编辑切源码再切回富文本保持 `dirty === false`；源码态修改后切回富文本保留新内容且 `dirty === true`；
  4. 工具栏插入图片与上传中禁用保存；
  5. 顶部工具栏注册 `tiptap-outline` / `tiptap-comments` / `tiptap-messages` 同属 `group: '文档导航'`，批注几何接收 `contentRootSelector: '.drive-tiptap-content'`。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/renderers/tiptap/tiptap-paste-handler.test.ts src/features/drive-browser/renderers/tiptap/tiptap-renderer.test.tsx`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `tiptap-paste-handler.ts`、`tiptap-toolbar.tsx`、`tiptap-outline.ts`、`tiptap-renderer.tsx`**

- `tiptap-paste-handler.ts`：
  - 使用 `DOMParser` 检测 `text/html` 是否仅为纯单图包装（有效子节点仅单个 `<img>` 或 `<a><img></a>`）；若是且存在 `image/*` 文件，则走托管图片上传；
  - 否则存在结构化 `text/html` 时，先抽取内嵌 `data:image/*` 替换为带临时占位令牌的节点（上传成功后按令牌回填 `/object/<id>`，失败则移除该节点并报错，且上传期间经外层计数阻塞保存）；
  - 仅存在 `text/plain` 且非纯文本粘贴、光标不在 `codeBlock` 内时调用 `parsePastedMarkdownFragment`，非空则插入解析后的 `Slice`。
- `tiptap-toolbar.tsx`：使用 HeroUI `Toolbar`、`Button`、`Dropdown`、`Modal`（链接编辑弹窗遵循 `Header/Body/Footer` 间距与 `Input variant="secondary"`），光标在表格内时展示上下文行列增删条，右侧提供「富文本 / 源码」切换按钮。
- `tiptap-outline.ts`：独立实现 `useDriveTipTapOutline`，仅扫描 `.drive-tiptap-content` 中的 `h1–h6`，复用 `flattenDriveDocumentOutline`。
- `tiptap-renderer.tsx`：组合全部模块，管理 `mermaidPreviewMapRef` 提供给 `comments.setCodeBlockTextReader`（仅返回当前处于 SVG 预览态的 Mermaid 块），通过 `docChanged` + `serializeTipTapDocToMarkdown` 同步 `lifecycle.updateValue`。

- [ ] **Step 4: 运行测试与 `check:ui` 确认通过**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/renderers/tiptap/tiptap-paste-handler.test.ts src/features/drive-browser/renderers/tiptap/tiptap-renderer.test.tsx && pnpm --filter @synapse/dashboard check:ui`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add dashboard/src/features/drive-browser/renderers/tiptap/tiptap-paste-handler.ts dashboard/src/features/drive-browser/renderers/tiptap/tiptap-paste-handler.test.ts dashboard/src/features/drive-browser/renderers/tiptap/tiptap-toolbar.tsx dashboard/src/features/drive-browser/renderers/tiptap/tiptap-outline.ts dashboard/src/features/drive-browser/renderers/tiptap/tiptap-renderer.tsx dashboard/src/features/drive-browser/renderers/tiptap/tiptap-renderer.test.tsx
git commit -m "feat(drive): 实现 TipTap 正文编辑器、HeroUI 工具栏与智能剪贴板粘贴"
```

---

### Task 6: 接入右上角打开方式并行注册与壳层派发

**Files:**
- Modify: `dashboard/src/features/drive-browser/renderers/drive-renderer-registry.ts:1-77`
- Modify: `dashboard/src/features/drive-browser/renderers/lazy-drive-renderers.tsx:1-6`
- Modify: `dashboard/src/features/drive-browser/renderers/drive-renderer-shell.tsx:48-55,205-212,436-497,575-587`
- Modify: `dashboard/src/features/drive-browser/renderers/drive-preview-actions.ts:96-102`
- Test: `dashboard/src/features/drive-browser/renderers/drive-renderer-registry.test.ts`
- Test: `dashboard/src/features/drive-browser/renderers/drive-renderer-shell.test.tsx`
- Test: `dashboard/src/features/drive-browser/renderers/drive-preview-actions.test.ts`

**Interfaces:**
- Consumes: `DriveTipTapRenderer` from `tiptap/tiptap-renderer.tsx`
- Produces: `DriveRendererId = 'tiptap' | 'mdxeditor' | 'markdown' | 'code' | 'image' | 'iframe' | 'download'`

- [ ] **Step 1: 更新注册表、壳层与标题动作的失败测试**

- `drive-renderer-registry.test.ts`：断言 `.md` / `.markdown` 返回 `['markdown', 'tiptap', 'mdxeditor', 'code']` 且默认选中 `'markdown'`；`.mdx` 返回 `['markdown', 'mdxeditor', 'code']`（不含 `'tiptap'`）；截断文档时 `'tiptap'` 带 `disabledReason: '超过富文本限制'`；
- `drive-renderer-shell.test.tsx`：断言选中 `'tiptap'` 派发到 `DriveTipTapRenderer`，协同文档切换进 `'tiptap'` 挂载前触发 `editContext.reload()`，且讨论定位在 `'tiptap'` 时不强切回 `'markdown'`；
- `drive-preview-actions.test.ts`：断言 `getDrivePreviewDisplayName(snapshot, 'tiptap')` 优先返回文档 H1 标题。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/renderers/drive-renderer-registry.test.ts src/features/drive-browser/renderers/drive-renderer-shell.test.tsx src/features/drive-browser/renderers/drive-preview-actions.test.ts`
Expected: FAIL

- [ ] **Step 3: 修改注册表、懒加载、壳层与标题解析**

- `drive-renderer-registry.ts`：新增 `tiptap: { id: 'tiptap', label: 'TipTap', container: 'full' }`，对纯 Markdown（`!/\.mdx$/iu.test(snapshot.current.name)`）返回 `[RENDERERS.markdown, driveTipTapRendererOption(snapshot), driveMdxEditorRendererOption(snapshot), RENDERERS.code]`，`.mdx` 保持原 3 项；
- `lazy-drive-renderers.tsx`：新增 `DriveTipTapRenderer` 懒加载导出；
- `drive-renderer-shell.tsx`：在讨论保留判断、`refreshRequired`、`refreshBeforeDriveRendererMount`（`id !== 'mdxeditor' && id !== 'tiptap'`）与 `DriveRendererContent` 派发中加入 `'tiptap'`；
- `drive-preview-actions.ts`：`getDrivePreviewDisplayName` 条件扩展为 `rendererId === 'markdown' || rendererId === 'tiptap' || rendererId === 'mdxeditor'`。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/renderers/drive-renderer-registry.test.ts src/features/drive-browser/renderers/drive-renderer-shell.test.tsx src/features/drive-browser/renderers/drive-preview-actions.test.ts src/features/drive-browser/drive-browser-page.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add dashboard/src/features/drive-browser/renderers/drive-renderer-registry.ts dashboard/src/features/drive-browser/renderers/lazy-drive-renderers.tsx dashboard/src/features/drive-browser/renderers/drive-renderer-shell.tsx dashboard/src/features/drive-browser/renderers/drive-preview-actions.ts dashboard/src/features/drive-browser/renderers/drive-renderer-registry.test.ts dashboard/src/features/drive-browser/renderers/drive-renderer-shell.test.tsx dashboard/src/features/drive-browser/renderers/drive-preview-actions.test.ts
git commit -m "feat(drive): 在打开方式菜单中并行接入 TipTap 编辑器"
```

---

### Task 7: 将文末留言框切换至 TipTap（零 MDX 依赖）

**Files:**
- Create: `dashboard/src/features/drive-browser/renderers/tiptap/tiptap-message-editor.tsx`
- Modify: `dashboard/src/features/drive-browser/drive-message-rich-composer.tsx:1-365`
- Test: `dashboard/src/features/drive-browser/drive-message-commonmark-integration.test.tsx`

**Interfaces:**
- Consumes: `createDriveTipTapExtensions`, `parseMarkdownToTipTapDoc`, `serializeTipTapDocToMarkdown`, `createDriveTipTapNodeViews`, `createDriveTipTapPasteHandler`, `useDriveDocumentImageUpload`
- Produces: `DriveMessageRichComposer` 保持原有对外 Props 签名不变，内部零 `@mdxeditor/editor` 导入

- [ ] **Step 1: 扩展 `drive-message-commonmark-integration.test.tsx` 失败测试**

在现有留言集成测试基础上补充验证：
1. 留言框不导入或渲染任何 `.mdxeditor` DOM，渲染 `.drive-tiptap-content`；
2. 覆盖 `<你好>`、`List<OrderDTO>`、`a < b <= 1000`、引用式链接、`<script>` 非执行断言、列表嵌套代码块在留言中的编辑、源码切换与提交往返；
3. 覆盖 `pendingImages`、粘贴/拖入/选图上传、4000 字符上限告警、`Cmd/Ctrl+S` 阻止冒泡及 `fieldVariant` 透传。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/drive-message-commonmark-integration.test.tsx`
Expected: FAIL

- [ ] **Step 3: 实现 `tiptap-message-editor.tsx` 并切换 `drive-message-rich-composer.tsx`**

- `tiptap-message-editor.tsx`：使用 `createDriveTipTapExtensions({ mode: 'message', placeholder: '写下留言…', nodeViews })`，内置精简 HeroUI 工具栏（撤销/重做、加粗、斜体、无序/有序/任务列表、链接、代码块、富文本/源码切换）；
- `drive-message-rich-composer.tsx`：替换为 `TipTapMessageEditor`，保持所有外部 props、图片粘贴/拖放/选择上传、`pendingImages` 消费、4000 字符限制与 `fieldVariant` 表面规则，彻底删除 `@mdxeditor/editor` 与 `mdxeditor-*` 导入。

- [ ] **Step 4: 运行测试与 `check:ui` 确认通过**

Run: `pnpm --filter @synapse/dashboard test -- src/features/drive-browser/drive-message-commonmark-integration.test.tsx src/features/drive-browser/drive-messages-section.test.tsx && pnpm --filter @synapse/dashboard check:ui`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add dashboard/src/features/drive-browser/renderers/tiptap/tiptap-message-editor.tsx dashboard/src/features/drive-browser/drive-message-rich-composer.tsx dashboard/src/features/drive-browser/drive-message-commonmark-integration.test.tsx
git commit -m "feat(drive): 将云文档文末留言框切换为独立 TipTap 编辑器"
```

---

### Task 8: 浏览器端真实 Chromium 回归、全量门禁与规则/发布说明同步

**Files:**
- Modify: `dashboard/src/features/drive-browser/renderers/drive-editor-comments.browser.tsx:1-50`（及追加 TipTap 长文档批注用例）
- Modify: `dashboard/src/features/drive-browser/renderers/drive-preview-header.browser.tsx`（增加打开方式菜单 4 项展开验收）
- Modify: `dashboard/src/features/drive-browser/renderers/drive-editor-typography.browser.tsx`（将 `.drive-tiptap-content` 纳入排版一致性检查）
- Modify: `docs/agents/module-boundaries.md`
- Modify: `RELEASE_NOTES_PENDING.md`

- [ ] **Step 1: 补充真实 Chromium 浏览器回归测试**

- `drive-editor-comments.browser.tsx`：在 `editorCases` 中新增 `TipTap` 项（`.drive-tiptap-content`），并追加 TipTap 专项长文档批注用例：覆盖**普通代码块内批注高亮**、**Mermaid 预览态之后的正文批注定位**、**Mermaid 切源码再切回预览后的批注重算（Review Focus #3）**、`imageReference` 图片批注定位、`List<OrderDTO>` 泛型正文批注；
- `drive-preview-header.browser.tsx`：在桌面与窄屏下展开「打开方式」下拉菜单，断言纯 `.md` 展示 `预览 / TipTap / MDXeditor / 代码` 单选组、选中指示与几何无裁切；
- `drive-editor-typography.browser.tsx`：验证 `.drive-tiptap-content` 的 H1–H6、正文、表格与代码块计算样式符合主题规范。

- [ ] **Step 2: 同步长期边界文档与待发布说明**

- 更新 `docs/agents/module-boundaries.md`：记录纯 Markdown 并行提供 `TipTap` 与 `MDXeditor`，TipTap 零复用 MDX 代码并采用 `remark` 透传与块级无损回填，文末留言已切至 TipTap，`.mdx` 仍保留在旧 `MDXeditor` 与 `代码`；
- 更新根目录 `RELEASE_NOTES_PENDING.md`：面向用户简要说明新增云盘 Markdown 的 TipTap 编辑器（与旧编辑器并行体验，显著提升复杂文档兼容性与表格/流程图编辑体验）及文末留言编辑器升级。

- [ ] **Step 3: 运行全部验证门禁**

Run:
```bash
pnpm --filter @synapse/dashboard check:ui
pnpm --filter @synapse/dashboard tsc
pnpm --filter @synapse/dashboard test
pnpm --filter @synapse/dashboard test:browser
pnpm --filter @synapse/dashboard build
```
Expected: 全部 0 错误通过；同时确认 `rg "mdxeditor|@mdxeditor/editor" dashboard/src/features/drive-browser/renderers/tiptap dashboard/src/features/drive-browser/drive-message-rich-composer.tsx` 返回空结果（零耦合验证）。

- [ ] **Step 4: Commit**

```bash
git add dashboard/src/features/drive-browser/renderers/drive-editor-comments.browser.tsx dashboard/src/features/drive-browser/renderers/drive-preview-header.browser.tsx dashboard/src/features/drive-browser/renderers/drive-editor-typography.browser.tsx docs/agents/module-boundaries.md RELEASE_NOTES_PENDING.md
git commit -m "test(drive): 补齐 TipTap 浏览器端批注与菜单回归并同步文档"
```
