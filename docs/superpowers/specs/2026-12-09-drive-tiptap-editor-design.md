# Drive TipTap Markdown 编辑器设计

## 1. 背景与目标

### 业务场景与痛点
云盘 Markdown 文档（`.md` / `.markdown`）的核心使用链路是**双人群协作**：
- **写入端（研发 + AI）**：高频由 AI 生成并上传包含复杂合法 Markdown 结构的文档（YAML Frontmatter、列表内嵌代码块/引用/表格、引用内嵌列表/标题/嵌套引用、Mermaid 流程图、`List<OrderDTO>` 与 `a < b <= c` 等尖括号表达、`<details>`/`<br>`/注释等 HTML、引用式链接、脚注、宽表格与不齐列表格）。
- **编辑端（产品网页直改）**：非技术背景的协作者在浏览器里直接修改文案、可视化编辑表格、粘贴截图并对照批注修订，需要**完全隐藏 Markdown 符号的所见即所得（WYSIWYG）体验**。

现有 `@mdxeditor/editor`（Lexical 封装）存在难以根治的架构硬伤：
1. **Fail-fast 白名单抛错**：遇到未注册 mdast 节点（如引用式链接、脚注）即整篇报“解析失败”退回源码框；
2. **源码级导出缺陷**：即便开启 `suppressHtmlProcessing`，上游仍无条件注入 `mdxJsxToMarkdown()`，持续产生多余反斜杠转义；未启用 Frontmatter 插件时 `---` 会被静默破坏为 Setext 二级标题；
3. **Lexical 嵌套硬伤**：`QuoteNode`/`ListItemNode` 难以承载常见块级嵌套，混合任务列表被迫整篇退回源码；
4. **套娃表格与异步 Portal**：表格每个单元格嵌套独立编辑器且异步挂载，叠加 CodeMirror 代码块虚拟化，持续拖累批注定位与长文档稳定性。

### 目标（Goals）
1. **新建独立的 TipTap（ProseMirror）Markdown 编辑器**，在云盘普通 Markdown 文档（`.md` / `.markdown` / Markdown MIME）上提供稳定、无解析报错的纯 WYSIWYG 编辑体验。
2. **并行过渡期**：保留旧 `MDXeditor` 一段时间，右上角“打开方式”菜单同时呈现两个富文本编辑器（`预览 / TipTap / MDXeditor / 代码`，默认仍为 `预览`）。
3. **彻底解耦 MDX**：TipTap 不复用任何 `mdxeditor-*` 代码、插件、配置或 CSS 类名；后续下线 MDXEditor 时可直接整批移除 `mdxeditor-*` 文件与 `@mdxeditor/editor` 依赖，不留技术债。
4. **同步迁移文末留言框**：将 [drive-message-rich-composer.tsx](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/drive-message-rich-composer.tsx) 切换至同一套精简 TipTap 预设，使正文与留言共用唯一的新 Markdown 转换层。
5. **高保真与最小 Diff**：
   - 与服务端阅读/批注投影使用同源解析器（`remark-parse` + `remark-gfm`），**零解析失败**；
   - 任何富文本 Schema 未建模的语法均以原始切片无损透传，绝不丢内容、绝不执行原始 HTML；
   - 顶层块级指纹回填：产品改几字保存后，未动过的块**字节级原样输出**，避免重写全文污染版本历史与批注偏移。

### 非目标（Non-Goals）
- **不做富文本实时协同**：继续遵守 [ADR 0213](/Users/liyang/Documents/code/github/Synapse/docs/adr/0213-keep-drive-markdown-source-authoritative-across-collaboration.md)，Markdown 源文本是权威真源；实时协同仍归浏览器 Monaco（`代码`）与只读实时预览，TipTap 走单人显式保存 + `baseVersionId` 409 冲突保护，协同文档切入前先 `reload` 最新检查点。
- **不在编辑态支持划词新建批注**：TipTap 编辑态仅精准定位、高亮、查看和回复已有批注；划词新建批注留在 `预览` 模式。
- **不支持 `.mdx` JSX/ESM 可视化编辑**：`.mdx` 文件在并行期继续由旧 `MDXeditor` 与 `代码` 承载，不进入 TipTap。
- **不改服务端协议、存储模型、权限模型或 MCP 工具**。
- **本次不删除旧 MDXEditor**：仅做到物理隔离、可随时一键下线。

### 反目标（Anti-Goals）
- **禁止**遇到合法 Markdown 语法就报“解析失败”或强制整篇降级为 `<TextArea>`；
- **禁止**打开文档未编辑即触发假 `dirty` 状态或自动改写原文；
- **禁止**为了“看起来能渲染”而通过 `innerHTML` 注入或执行文档中的原始 HTML；
- **禁止**引入第二套独立 UI 库（如 shadcn/Radix 通用组件或黑盒编辑器主题配色），所有应用层工具栏、弹窗、菜单必须遵守 [dashboard/CLAUDE.md](/Users/liyang/Documents/code/github/Synapse/dashboard/CLAUDE.md) 的 HeroUI v3 与主题 Token 规范。

---

## 2. 技术路线对比（Approaches）

在确定采用 ProseMirror 体系后，对比了 3 条实现路线，最终选定 **方案 1**：

| 路线 | 做法 | 权衡 | 结论 |
|---|---|---|---|
| **方案 1（选定）**：TipTap v3 + 自控 `remark` 转换层 + 未知语法透传 + 块级指纹回填 | TipTap v3 作为 Headless 编辑器壳与交互引擎；使用与 `server` 同源的 `unified` / `remark-parse` / `remark-gfm` / `remark-frontmatter` / `remark-stringify` 自建 `mdast ↔ ProseMirror` 转换层；未建模节点按 `position` 切片装入原子透传节点；顶层块带 `sourceSlice` 与指纹，未改块原样导出 | 与服务端解析口径 100% 一致；零解析报错、零内容丢失；产品改两字版本 Diff 极净；完全无黑盒。前期需写 ~500 行纯函数转换器与完整回归单测 | **采用** |
| **方案 2**：TipTap v3 + 官方 `@tiptap/markdown`（MarkedJS 驱动） | 使用官方扩展完成 Markdown 解析与序列化，再为不兼容语法补 custom tokenizer | 起手快，但底层 MarkedJS 与服务端 `remark` 解析口径分叉；每次保存全篇重写，污染版本 Diff 与批注偏移；对 Frontmatter/HTML/引用链接仍需不断打补丁 | 放弃 |
| **方案 3**：裸 ProseMirror + 自控 `remark` 转换层 | 不引入 TipTap，直接拼装 ProseMirror 核心与自写 React NodeView 桥接 | 少一层封装，但表格命令、列表缩进、粘贴规则、React 视图与快捷键均需手写，工程与维护性价比低于方案 1 | 放弃 |

---

## 3. 并行入口与彻底解耦边界

### 3.1 打开方式注册与并行规则
在 [drive-renderer-registry.ts](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-renderer-registry.ts) 中新增 `DriveRendererId = 'tiptap'`：
- **纯 Markdown**（`preview.kind === 'markdown'` 且文件名不匹配 `/\.mdx$/iu`）：
  打开方式顺序为：`预览`（`markdown`，默认） → `TipTap`（`tiptap`，`container: 'full'`） → `MDXeditor`（`mdxeditor`，`container: 'full'`） → `代码`（`code`，`container: 'full'`）。
- **MDX 文件**（`preview.kind === 'markdown'` 且文件名匹配 `/\.mdx$/iu`）：
  不展示 `TipTap`，保持：`预览` → `MDXeditor` → `代码`。
- **禁用条件**：与 `mdxeditor` 一致，当 `preview.truncated` 或 `preview.text === null` 时显示为禁用（`超过富文本限制`）。不依赖 `structuredClone` 检测（TipTap 不依赖该 API）。
- **懒加载**：在 [lazy-drive-renderers.tsx](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/lazy-drive-renderers.tsx) 新增 `DriveTipTapRenderer`，保证首屏分享页和阅读模式不加载 TipTap / remark / ProseMirror 体积。
- **壳层集成**：
  - [drive-renderer-shell.tsx](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-renderer-shell.tsx)：
    - 讨论定位（`discussion.location`）把 `tiptap` 视为与 `markdown`/`mdxeditor` 同级的富文本视图，不强制切回 `markdown`；
    - 协同文档切换进 `tiptap` 时，与 `mdxeditor` 一样在挂载前执行 `refreshBeforeDriveRendererMount`（`reload` 最新检查点）；
    - `DriveRendererContent` 派发 `selected.id === 'tiptap'` 到 `<DriveTipTapRenderer />`。
  - [drive-preview-actions.ts](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-preview-actions.ts)：`getDrivePreviewDisplayName` 将 `tiptap` 纳入 H1 标题展示分支。

### 3.2 代码物理隔离：共享基础设施 vs 禁止复用的 MDX 代码
所有 TipTap 新增代码集中放在独立目录：
`dashboard/src/features/drive-browser/renderers/tiptap/`

- **允许复用的云盘通用共享层**（MDX 下线后继续长期保留）：
  - [drive-document-editor-lifecycle.tsx](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-document-editor-lifecycle.tsx)（保存、脏状态、409 冲突、重载、登录跳转、`Cmd/Ctrl+S`）
  - [drive-document-image-upload.ts](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-document-image-upload.ts)（图片类型/20 MB 校验、平台托管上传、并发取消）
  - [drive-document-editor-comments.tsx](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-document-editor-comments.tsx) 与 [drive-editor-comment-geometry.ts](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-editor-comment-geometry.ts)（批注侧栏框架、高亮覆盖层与文本坐标测量）
  - [drive-document-outline.tsx](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-document-outline.tsx)（目录树 UI）
  - [drive-hierarchical-list-markers.ts](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-hierarchical-list-markers.ts)（层级有序列表标记）
  - [markdown-mermaid-renderer.ts](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/markdown-mermaid-renderer.ts)（安全 Mermaid 渲染配置与串行队列）
  - [drive-renderer-toolbar-context.tsx](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-renderer-toolbar-context.tsx)（顶部文件级工具栏注册与未保存拦截）
- **严禁 TipTap 导入或复用的 MDX 专属文件**（待下线阶段直接整批删除）：
  - `mdxeditor-renderer.tsx`、`mdxeditor-commonmark-config.ts`、`mdxeditor-commonmark-compatibility-plugin.ts`、`mdxeditor-ordered-list-start-plugin.ts`、`mdxeditor-table-cell-line-break-plugin.ts`、`mdxeditor-trailing-image-plugin.ts`、`mdxeditor-comment-observer-plugin.ts`、`mdxeditor-zh-cn.ts`、`mdxeditor-outline.ts`、`reader.css`。

### 3.3 本次必须解除的两处既有隐蔽耦合
1. **批注内容根节点选择器参数化**：
   - 现状：[drive-editor-comment-geometry.ts](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-editor-comment-geometry.ts) 第 98、187 行硬编码查询 `.drive-mdxeditor-content`。
   - 改造：在 `useDriveDocumentEditorComments` 和 `DriveEditorCommentGeometryInput` 增加可选参数 `contentRootSelector?: string`（默认仍为 `.drive-mdxeditor-content` 保持 MDX 零改动；TipTap 显式传入 `.drive-tiptap-content`）。
2. **TipTap 独立正文排版样式**：
   - 现状：[reader.css](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/reader.css) 全部使用 `.drive-mdxeditor-content` 选择器。
   - 改造：在 `tiptap/tiptap-editor.css` 中建立 `.drive-tiptap-content` 专属作用域排版样式，**视觉数值与阅读模式及主题 Token 保持一致**（使用 `--foreground`、`--muted`、`--border`、`--surface`、`--surface-secondary`、`--accent`、`--font-inter`、`--font-mono`，严禁硬编码 hex/rgb），不依赖或 import `reader.css`。

---

## 4. 核心引擎设计：`remark ↔ ProseMirror` 高保真转换层

### 4.1 依赖选型（与服务端同源）
在 `dashboard/package.json` 新增：
- **TipTap v3 核心与基础扩展**：`@tiptap/react`、`@tiptap/pm`、`@tiptap/starter-kit`、`@tiptap/extension-table`、`@tiptap/extension-table-row`、`@tiptap/extension-table-header`、`@tiptap/extension-table-cell`、`@tiptap/extension-task-list`、`@tiptap/extension-task-item`、`@tiptap/extension-link`、`@tiptap/extension-image`、`@tiptap/extension-placeholder`（不引入 `@tiptap/markdown`、不引入商业 Pro 扩展）。
- **Markdown 解析/序列化（与 `server/package.json` 版本对齐）**：`unified`、`remark-parse`、`remark-gfm`、`remark-frontmatter`、`remark-stringify`。

### 4.2 ProseMirror Schema 覆盖范围
覆盖全部常用 CommonMark + GFM 富文本编辑节点，**并完整保留块级嵌套能力**：

| 分类 | Markdown / mdast 节点 | TipTap / ProseMirror 节点或标记 | 关键细节与边界 |
|---|---|---|---|
| 块级文本 | `heading` (1–6), `paragraph`, `thematicBreak` | `heading`, `paragraph`, `horizontalRule` | 保持标准标题层级与段落 |
| 嵌套容器 | `blockquote` | `blockquote` | 允许嵌套任意块（段落、列表、标题、代码块、表格、嵌套引用） |
| 列表 | `list` (ordered/bullet/task), `listItem` | `bulletList`, `orderedList`, `taskList`, `listItem`, `taskItem` | 保留 `orderedList.attrs.start`；`listItem` 允许嵌套代码块、引用、表格、多段；**混合普通项与任务项的同一列表**：导入时自动拆分为连续的普通列表与任务列表（可编辑不退源码），若未修改则由脏块指纹机制原样吐回 |
| 代码块 | `code` | 定制 `codeBlock`（轻量 React NodeView，含 `language` 与 `meta`） | 顶部极简工具条（标 `data-drive-markdown-comment-excluded="true"`）支持切换语言；普通代码块与源码态 Mermaid 保留 ProseMirror 原生 `<pre><code>`（`NodeViewContent`）同步文本以支持批注高亮；将任意代码块语言设为 `mermaid` 即实时切换为流程图预览 NodeView |
| 表格 | `table`, `tableRow`, `tableCell` | `table`, `tableRow`, `tableHeader`, `tableCell` | 保留列对齐 `align`（`left`/`center`/`right`/null）；**列数不齐容错**：按最长行补齐空单元格，绝不丢多出列文字或图片；单元格内 `<br>` 与 `Shift+Enter` 映射为 `hardBreak` 并序列化为 `<br>` |
| 行内格式 | `strong`, `emphasis`, `delete`, `inlineCode`, `link`, `break` | `bold`, `italic`, `strike`, `code`, `link`, `hardBreak` | 保留链接 `href`/`title`；不启用激进 autolink 改写原文裸链接 |
| 图片 | `image`、已解析定义的 `imageReference` 与纯标准 `<img src/alt/title/width/height>` | 定制 `driveImage` 节点 | 导入前先扫描顶层 `definition` 建立引用映射：能解析到 URL 的 `imageReference`（`![图][pic]`）按 `driveImage` 渲染真实图片并携带 `referenceId`/`referenceType` 以便无损还原（同时保证 DOM `img` 数量与服务端 `projection.images` 一致，不破坏图片批注），找不到定义的悬空引用才退化为 `rawMarkdownInline`；普通相对路径图片仅在展示层通过 `relativeImageUrls` 解析，**绝不改写持久化 `src`**；带事件/不安全属性的 `<img>` 归入 `rawMarkdownInline` |
| **尖括号泛型 / 非 HTML 尖括号** | `remark-parse` 产出为 `html` 节点但**不属于标准 HTML 标签**的孤立行内表达（如 `<OrderDTO>`、`<RespVO>`、`<Callout>`、`<T>`，无属性且不在标准 HTML 标签清单中） | 普通可编辑文本节点（`text`） | 保持技术文档中 `List<OrderDTO>` 等流畅光标编辑，保存重开绝不突变灰底徽章；与服务端 `escapeRawHtmlPlugin` 渲染为可批注纯文本保持一致，导出时由 `handlers.text` 保护不额外加 `\<` |
| **未知块级语法透传（防爆兜底）** | `yaml`/`toml` Frontmatter、复杂块级 `html`（如 `<details>`、`<table>`、`<script>`）、`footnoteDefinition`、`definition`（引用链接定义）、任意未识别块级节点 | `rawMarkdownBlock`（原子块节点，attrs: `raw`, `kind`, `label`） | 按 `mdast.position` 切片截取原文；导出原样输出 `raw`；界面以低调源码卡片展示，点击可弹窗/展开编辑 `raw` 或整体删除 |
| **未知行内语法透传** | 真实行内 HTML 标签（标准 HTML 标签如 `<kbd>`、`<span>`、`<sup>`、带属性标签、闭合标签或危险标签 `<script>`）、`footnoteReference`、`linkReference`、悬空 `imageReference`、任意未识别行内节点 | `rawMarkdownInline`（原子行内节点，attrs: `raw`, `kind`） | 保持行内文本流连续不报错；温和源码徽章展示，支持点击微调源码或删除；**特殊优化**：若 `linkReference` 位于未编辑顶层块内，由块级指纹直接保留原引用写法 |
| **HTML 注释** | 独立块或行内 `<!-- ... -->` | `htmlCommentBlock` / `htmlCommentInline`（原子隐藏节点，attrs: `raw`） | DOM 设为隐藏且标 `data-drive-markdown-comment-excluded="true"`，不干扰阅读和批注，导出时原样回写 |

**零崩溃保证**：转换器采用**全覆盖分派 + 默认兜底分支**（永远不 `throw UnrecognizedMarkdownConstructError`）。即使遇到未来新增或畸形语法，只要 `remark-parse` 能产出 AST（`remark-parse` 对任意文本永不抛错），就必然落入 `rawMarkdownBlock` / `rawMarkdownInline` 并保真往返。

### 4.3 顶层块级指纹与原文切片回填（Dirty-Block-Only Serialization）
为解决“产品改两字却重排研发 500 行文档”的根本痛点，设计如下确定性回填机制：

1. **导入规范化（仅内存、不写回脏状态）**：
   - 记录原文档的换行风格 `lineEnding`（`\r\n` 或 `\n`）与末尾是否带尾换行 `hasTrailingNewline`；
   - 将源码按 `\n` 归一化后交给 `remark-parse` + `remark-gfm` + `remark-frontmatter` 生成 `mdast`；
   - 对 `mdast.children` 的每个顶层块 $B_i$：
     - 利用 `B_i.position.start.offset` 与 `B_i.position.end.offset` 提取精确原文切片 `sourceSlice`；
     - 提取它与前一个顶层块之间的原始空白分隔 `leadingSeparator`（含原始空行数，首块记录文首空白，末块记录文尾空白）；
     - 转换为 ProseMirror 顶层节点 $P_i$ 后，计算 $P_i$ 的规范结构指纹 `initialFingerprint`（剥离瞬态 UI 属性和本元数据字段后的确定性 JSON 哈希），挂入该顶层节点的隐藏属性 `__sourceMeta = { sourceSlice, leadingSeparator, initialFingerprint }`（该元数据随节点一起进入 ProseMirror 文档与撤销栈，但不渲染到 DOM）。
   - 若整个文档在导入后完全没有任何 ProseMirror 事务修改（`docChanged === false`），`serialize()` 直接返回原始 `sourceText`，**从根源消灭假 dirty**。

2. **保存 / 导出回填算法**：
   - 遍历当前 ProseMirror 文档的每个顶层节点 $P_k$：
     - 计算当前结构指纹 `currentFingerprint`；
     - **未改动判定**：若 `P_k.attrs.__sourceMeta` 存在，且 `currentFingerprint === initialFingerprint`，则**直接采用 `sourceSlice`**（字节级保留原始 Markdown，包括原列表符号 `-`/`*`、原缩进、原表格列宽对齐、原引用链接、原转义）；
     - **已改动 / 新增判定**：若指纹不一致、节点无 `__sourceMeta`（新增或拆分产生的新块），则把该顶层节点转换为单个 `mdast` 节点，交给纯 CommonMark/GFM 的 `remark-stringify` 序列化。
   - **块间分隔拼接**：
     - 若相邻两块都保持原有邻接关系且均未改动，沿用原始 `leadingSeparator`；
     - 否则按标准 Markdown 块分隔 `\n\n` 连接；
   - 最后恢复原文档的 `lineEnding`（`\r\n` 或 `\n`）与尾部换行习惯。
   - **关键防重复克隆规则**：当用户在编辑器里通过回车拆分块、复制粘贴块或拖拽复制块时，通过 ProseMirror `appendTransaction` 插件检测重复出现的 `__sourceMeta` 实例 ID，清空新产生副本的 `__sourceMeta`，防止两块错误复用同一份 `sourceSlice`。

3. **`remark-stringify` 纯 CommonMark 转义策略**：
   - 不接入任何 MDX/JSX 扩展；
   - 统一约定标准、可读的 GFM 输出选项（`bullet: '-'`、`emphasis: '*'`、`strong: '*'`、`rule: '-'`、`fences: true`、`listItemIndent: 'one'`）；
   - 自定义 `handlers.text` 避免对普通文本中的 `<`、`<=`、`List<T>`、`{expr}` 产生多余反斜杠（仅保留 CommonMark 真正会改变语义的必要转义）。

---

## 5. 产品体验与周边能力集成

### 5.1 顶部文件级工具栏与编辑器内工具栏
严格遵守 [dashboard/CLAUDE.md](/Users/liyang/Documents/code/github/Synapse/dashboard/CLAUDE.md) 规则：
- **顶部文件级工具栏**（通过 `useRegisterDriveRendererToolbarItems('tiptap', ...)` 注册）：
  - 编辑状态（`未保存` / `已同步` / `只读`）
  - 文档导航组（`group: '文档导航'`）：`目录`、`批注 N`、`留言 N`（与阅读模式及现有 `ButtonGroup` 规范完全一致，不添加装饰性图标）
  - 权限与文件动作：`登录后编辑` / `重新加载` / `保存`（支持 `Cmd/Ctrl+S`）
- **编辑器内格式工具栏**（使用 HeroUI `Toolbar`、`Button`、`Dropdown`、`Popover` / `Modal`，遵循表面 `variant` 规则）：
  - 撤销 / 重做
  - 段落与标题层级（正文 / H1–H6）
  - 行内样式：加粗、斜体、删除线、行内代码
  - 列表：无序列表、有序列表、任务列表
  - 块级插入：引用、代码块、分割线、链接（弹窗编辑 `href`/`text`）、插入图片（触发文件选择）、插入表格
  - **上下文表格操作条**：光标落在表格内时展示轻量操作栏（上方/下方插行、左侧/右侧插列、删除行/列、删除表格），符合产品可视化改表格的高频诉求
  - **轻量「富文本 / 源码」切换**：工具栏右侧提供视图切换，切换到源码视图时展示 `<TextArea variant="secondary">`（只读时不可编辑）并同步同一份草稿值；切回富文本时重新经 `remark → ProseMirror` 解析，保持草稿不丢、不报错

### 5.2 代码块与 Mermaid 流程图 NodeView
- 所有 `codeBlock` 统一由轻量 React NodeView 渲染：
  - 顶部工具条（标 `data-drive-markdown-comment-excluded="true"`）提供语言选择/输入框（支持常用语言及 `mermaid`），产品或研发可在编辑态直接为代码块指定或切换语言（例如新建代码块并选择 `mermaid`，或输入 ```` ```mermaid ```` 快捷键）；
  - 非 Mermaid 代码块与处于源码态的 Mermaid 块正文直接使用 ProseMirror 原生 `<pre><code>`（`NodeViewContent`），保持同步 DOM 文本与精确批注高亮能力。
- 当 `codeBlock` 的 `language.toLowerCase() === 'mermaid'` 时：
  - **默认展示渲染后的 SVG 流程图**，调用复用 [markdown-mermaid-renderer.ts](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/markdown-mermaid-renderer.ts) 提供的安全配置（`securityLevel: 'strict'`、`htmlLabels: false`、主题 Token 映射）与串行队列（从中抽离或导出单图渲染函数 `renderDriveMermaidSvg(source, hostElement)`，保持只读预览行为不变）；
  - 顶部工具条额外提供 **「预览 / 编辑源码」** 切换；
  - 若 Mermaid 语法存在错误，展示简洁错误提示并允许切到源码修正，**绝不阻塞文档编辑或保存**；
  - 源码编辑态直接编辑该 `codeBlock` 正文并即时标记 dirty。

### 5.3 未知语法卡片（`rawMarkdownBlock` / `rawMarkdownInline`）与安全边界
- **安全红线**：绝不将 `raw` 交给 `dangerouslySetInnerHTML` 或 `innerHTML` 执行；所有原始 HTML 均按纯文本展示。
- **展示与交互**：
  - `rawMarkdownBlock`（如 YAML Frontmatter、`<details>`、`<table>`、脚注定义、引用链接定义）：展示为带类型标签（如 `Frontmatter`、`HTML 片段`、`脚注定义`、`引用定义`、`原始 Markdown`）的低调浅灰卡片，内容默认折叠或限高只读等宽展示；可编辑状态下提供「编辑源码」与「删除」按钮，点击「编辑源码」在块内切换为可编辑 `TextArea`（或弹出标准 HeroUI `Modal`）修改 `raw`；
  - `rawMarkdownInline`：以行内等宽浅色徽章展示原始文本，点击可在 Popover 中修改 `raw` 或删除；
  - `htmlCommentBlock` / `htmlCommentInline`：隐藏保留，不占视觉空间。
- **批注排除**：所有源码卡片的标题栏、按钮及隐藏注释均标注 `data-drive-markdown-comment-excluded="true"`；未知 HTML / Frontmatter 节点同样标 `data-drive-markdown-comment-excluded="true"`，与现有规则“源码节点不参与原文评论定位”保持一致。

### 5.4 目录大纲与批注定位集成
- **独立目录控制器**：在 `tiptap/tiptap-outline.ts` 实现独立的 `useDriveTipTapOutline`，监听编辑器更新与容器滚动提取 `.drive-tiptap-content` 中的 `h1–h6`（复用 [drive-document-outline.tsx](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-document-outline.tsx) 的树结构组件），不引用 `mdxeditor-outline.ts`。
- **批注定位对齐**：
  - 复用 `useDriveDocumentEditorComments` 与 `DriveDocumentEditorCommentsFrame`，传入 `contentRootSelector: '.drive-tiptap-content'` 与 TipTap 专属 `dataAttributes`；
  - **关键细节 1（仅对 SVG 预览态 Mermaid 注册 `codeBlockTextReader`）**：[drive-editor-comment-geometry.ts](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-editor-comment-geometry.ts) 会把 `codeBlockTextReader` 返回的元素标记为 `unmeasurable: true`（失去局部文本高亮）。由于 TipTap 的普通代码块与源码态 Mermaid 是同步渲染的真实 `<pre><code>` 文本节点，**`codeBlockTextReader` 只返回当前处于 SVG 预览态的 Mermaid 块元素及其源码文本**，既保证 Mermaid 之后正文偏移不漂移，又保留普通代码块内批注的正常高亮与定位；
  - **关键细节 2（不改服务端边界下的 Frontmatter / 原始 HTML 偏移说明）**：服务端阅读与投影当前未启用 `remark-frontmatter` 且保留原始 HTML 文本。为恪守“本次不修改服务端”的非目标，同时杜绝 Frontmatter 被编辑破坏，当文档包含 Frontmatter 或被排除的原始 HTML 块时，可能产生的局部偏移差由既有 `drive-editor-comment-geometry.ts` 的原文上下文重定位机制兜底；
  - **关键细节 3（图片 `title` 归一化与 `imageReference` 数量一致）**：TipTap 图片节点无标题时不输出空字符串 `title=""`；已解析定义的 `imageReference` 渲染为 `<img>`，保证与服务端 `projection.images` 数量和资源键一致。

### 5.5 剪贴板粘贴、图片上传与拖放
- **托管图片上传复用**：复用 [drive-document-image-upload.ts](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/renderers/drive-document-image-upload.ts)（支持 PNG/JPG/JPEG/GIF/WebP/AVIF/ICO，单图 20 MB，上传中禁用保存，支持并发上传计数归零与切换文档时作废在途上传）。上传失败不插入 `blob:`/`data:` URL 并提示错误。
- **纯文本 Markdown 智能粘贴（已确认）**：
  - 当剪贴板仅包含 `text/plain`（不含结构化 `text/html`）且光标不在 `codeBlock` 内、内容命中常见 Markdown 结构（标题、列表、表格、围栏代码块、引用、链接/图片、行内加粗/代码等）时，经同一套 `remark → ProseMirror` 管线解析后插入对应富文本节点；
  - 显式使用 `Cmd/Ctrl+Shift+V`（纯文本粘贴）、光标位于 `codeBlock` 内或普通无格式文本时，按原样纯文本插入。
- **混合 `text/html` + `image/*` 剪贴板（Excel / WPS / 飞书等，已确认）**：
  - 当剪贴板**同时**包含结构化 `text/html`（非单纯包裹单张 `<img>` 的网页图片复制）和 `image/*` 时，**优先按结构化 HTML 粘贴**（保留可编辑表格与排版，避免把 Excel/飞书表格贴成截图）；
  - 若粘贴的 HTML 中内嵌 `<img src="data:image/...">`，解析为本地图片字节后异步调用托管图片接口上传并替换为 `/object/<objectId>`（上传期间阻塞保存，失败时移除临时图片并提示错误，绝不落盘 `data:`/`blob:` URL）；HTML 中已有的 `http(s)` 外链图片保留原 URL；
  - 纯图片/截图剪贴板（无有效结构化 HTML）、拖拽图片文件及工具栏「插入图片」按钮，均先上传获取托管 URL `/object/<objectId>` 再插入 `driveImage` 节点。
- **相对路径图片保真**：相对路径图片仅在 `driveImage` NodeView 的 `<img src={resolvedUrl}>` 渲染层解析 `preview.relativeImages`，节点持久化属性 `src` 永远保持原始相对路径。

### 5.6 文末留言框迁移（`DriveMessageRichComposer`）
- [drive-message-rich-composer.tsx](/Users/liyang/Documents/code/github/Synapse/dashboard/src/features/drive-browser/drive-message-rich-composer.tsx) 改为使用 `tiptap/tiptap-message-editor.tsx`（基于同一套 TipTap + `remark` 转换层的精简配置）：
  - 工具栏保留：撤销/重做、加粗、斜体、无序/有序/任务列表、链接、代码块、富文本/源码切换；外层保留「插入图片」与提交/取消按钮；
  - 保留原有契约：展开前渲染 `TextArea`（按 `fieldVariant` 区分背景变体），展开时懒加载 TipTap，支持 `pendingImages` 消费、粘贴/拖入多图上传、4000 字符上限校验、只读与忙碌状态锁定、`Cmd/Ctrl+S` 拦截避免触发外层文档保存；
  - 移除对 `@mdxeditor/editor` 与 `mdxeditor-*` 的全部导入。

---

## 6. 后续下线旧 MDXEditor 的清理路径

当 TipTap 并行验证稳定、决定下线旧 MDXEditor 时，只需做 4 步干净删除（不触碰任何 TipTap 或共享文件）：
1. 删除 `dashboard/src/features/drive-browser/renderers/mdxeditor-*` 与 `dashboard/src/features/drive-browser/reader.css`；
2. 从 `drive-renderer-registry.ts`、`lazy-drive-renderers.tsx`、`drive-renderer-shell.tsx`、`drive-preview-actions.ts` 移除 `mdxeditor` 分支，将 `drive-editor-comment-geometry.ts` 的默认选择器改为必填或指向 `.drive-tiptap-content`；
3. 从 `dashboard/package.json` 卸载 `@mdxeditor/editor`；
4. 更新 `docs/agents/module-boundaries.md` 与 `RELEASE_NOTES_PENDING.md`。

---

## 7. 验证与验收标准

### 7.1 转换层黄金样本回归库（纯单元测试）
必须覆盖真实研发/AI 复杂文档样本的**导入 → 无编辑导出（100% 字节级一致）→ 仅修改局部段落导出（未改块字节级一致）→ 重开往返**：
1. 现有 14 类 CommonMark 用例（中文尖括号 `<你好>`、`<= 1000`、`a < b`、泛型 `List<OrderDTO>` / `CommonResult<PageResult<RespVO>>`、未闭合 `<Callout>`、`{value}`、自动链接、HTML 片段/注释、表格 `<br>`、相对/托管图片、带属性 `<img>`、XSS `<script>`/`onerror`、行内与围栏代码、非 1 起始及嵌套有序列表）；
2. **MDXEditor 已知崩溃样本**：
   - 引用式链接 `[文档][doc]` / 引用式图片 `![图][pic]` / 折叠与快捷引用定义；
   - GFM 脚注 `[^1]` 与多行脚注定义；
   - YAML / TOML Frontmatter；
   - 引用块嵌套列表、标题、代码块、多层嵌套引用；
   - 列表项嵌套代码块、引用块、表格、分割线、多段落；
   - 混合普通列表项与任务列表项；
   - 列数不一致的 Markdown 表格；
   - 含 Mermaid 代码块与 `<details><summary>` 折叠块的混合长文档；
   - Windows `\r\n` 与 Unix `\n` 换行保真。
3. **块复制/拆分安全测试**：回车拆分带 `__sourceMeta` 的段落、复制粘贴块后，确认两块不会共享错误 `sourceSlice`，修改任一块均正确序列化。

### 7.2 集成与浏览器端回归
- **单元测试**：TipTap 正文渲染器（加载、只读、`login_required`、脏状态、保存、409 冲突恢复、重载确认、图片上传阻塞保存、源码模式切换、代码块语言切换与新建 Mermaid、Mermaid 预览与错误回退、`List<OrderDTO>` 保存重开仍为普通可编辑文本、`imageReference` 渲染为真实图片、纯文本 Markdown 智能粘贴与 `Shift` 纯文本粘贴、Excel/飞书混合 `text/html`+`image/*` 优先粘贴表格及内嵌 `data:` 图片托管上传、未知语法卡片编辑与安全非执行断言）、文末留言框（懒加载、图片粘贴/拖入、4000 字符校验、往返兼容）、打开方式注册表（`.md` 显示四项、`.mdx` 不含 TipTap）。
- **浏览器端真实 Chromium 回归（`test:browser`）**：
  - 桌面与窄屏展开「打开方式」下拉菜单，核对 `预览 / TipTap / MDXeditor / 代码` 单选状态、图标对齐与无溢出；
  - 长文档（含普通代码块内批注、Mermaid 预览态之后的正文批注、表格换行、普通与引用式图片、泛型文本、未知语法块）在 TipTap 编辑态下的批注高亮定位、跳转与滚动同步；
  - 编辑器工具栏按钮尺寸、表格操作浮层与弹窗内边距/表面变体检查。
- **工程门禁**：`pnpm --filter @synapse/dashboard check:ui`、`pnpm --filter @synapse/dashboard tsc`、`pnpm --filter @synapse/dashboard test`、`pnpm --filter @synapse/dashboard build`，并更新 [module-boundaries.md](/Users/liyang/Documents/code/github/Synapse/docs/agents/module-boundaries.md) 与 [RELEASE_NOTES_PENDING.md](/Users/liyang/Documents/code/github/Synapse/RELEASE_NOTES_PENDING.md)。

---

## 8. 留给实现阶段自主决定的细节（What's Left to the Builder）

以下实现细节无需再次向用户确认，由实现者在遵守上述约束的前提下择优决定：
- `tiptap/` 目录内部的细粒度文件拆分与内部类型命名；
- 顶层块指纹的具体哈希函数实现（同步轻量确定性序列化或 FNV-1a/SHA 均可，只要无异步开销且无碰撞隐患）；
- 编辑器内格式工具栏图标选取（统一使用项目已有 `lucide-react`）、快捷键绑定细节与气泡/浮动表格菜单的具体定位策略；
- `rawMarkdownBlock` 编辑源码采用块内展开 `TextArea` 还是 HeroUI `Modal`（两者均须满足表面 `variant` 与键盘可访问性规则）；
- 桌面端与移动端窄屏下格式工具栏的折行或横向滚动细节（须满足 HeroUI 触控目标与不裁切规则）。
