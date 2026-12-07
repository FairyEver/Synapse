# 云盘文档评论短标识设计

日期：2026-12-07。状态：用户已确认并实施。迁移文件已生成，但未在任何数据库执行；首次启动服务端时由 `prisma migrate deploy` 应用。

## 1. 背景与目的

共享 Markdown 文档的批注流程是：评论者在文档上逐条留言，文档作者整篇改完后统一回复，不逐条回“已改”。现有评论只有 `DriveAnnotationComment` 的 cuid，界面上不显示任何可引用标识，作者无法对 AI 说“改第几条”，也无法在事后向评论者复述哪几条已处理。

目标是给**每条评论**（包括一级评论和任意层级的回复）一个创建时确定、永不改变、永不复用的 4 位短码：

- 评论栏每条评论显示自己的短码，例如 `#A3F9`；
- AI 的 `app_drive_link_annotation_thread_list` 输出每条评论的同一个短码；
- 作者用短码指代评论，AI 匹配后修改文档，并在对应评论下回复“已改 #A3F9”；
- 评论者最终从作者的汇总里看到哪些短码已处理。

AI 已经能读取 thread、comment、锚点和状态，缺的只是一个人和 AI 都能对齐的短码；因此本设计不新增 MCP 工具，只增加随 DTO 下发的字段。

## 2. 目标与非目标

### 目标

- 每个 `DriveAnnotationComment` 在创建时获得 4 位短码，写库保存，之后不变。
- 同一文档内短码唯一；不同文档允许重复（引用语境总是带着文档）。
- 删除评论不回收短码；软删除行保留原码。
- 一级评论、回复、回复的回复各自有独立短码，互不派生。
- owner 列表、share 列表、MCP 列表、通知跳转后的界面读到同一个值。
- 存量评论在迁移中一次性补码。
- 评论栏每条评论显示短码；AI 指南要求展示并优先用短码指代评论。

### 非目标

- 不做递增序号、不做实时排序编号。
- 不做层级式短码（如 `#A3F9-2`）；回复不借用所属讨论的码。
- 不在 `DriveAnnotationThread` 上再放一个码；讨论的自然句柄是它第一条评论的码。
- 不改“只有讨论创建者可以标记已解决”的权限规则。
- 不改通知文案，也不在通知里携带短码。
- 不改正文高亮、图片标记等内联视觉；本次只在评论栏每张卡片内部显示。
- 不给文档下方的“留言”（`DriveMessage` / `DriveMessageComment`）发码。
- 不新增 MCP 工具，不新增按短码查询的独立接口。
- 不把短码用作文件名、分享链接或任何对外 URL 的一部分。

### 反目标

- 前端按当前列表位置临时编号：人和 AI 看到的序号会漂移。
- 从评论 id 哈希派生短码：无法保证同文档唯一，换算法会断掉历史引用。
- 只在 thread 上放码：无法指代具体某条回复。

## 3. 约束与现状

- 一级评论和回复同在 `DriveAnnotationComment` 表，用 `parentCommentId` 自关联区分；数据上支持无限层级。界面按创建时间平铺，回复行标注“回复 某某”，不做缩进树。
- 评论创建有四处：`createOwnerAnnotation`、`createShareAnnotation` 的首条评论（嵌套 `comments: { create }`），以及 `replyOwnerAnnotation`、share 回复路径的 `tx.driveAnnotationComment.create`。
- 这些创建都在 `DriveDiscussionNotificationService.mutate` → `withItemLock` 的事务内。锁是 `SELECT ... FROM "DriveItem" ... FOR UPDATE`，同一文档的写入串行化，所以事务内“生成 → 查重 → 插入”没有并发竞争。
- 数据库为 PostgreSQL；Prisma 迁移目录为 `server/prisma/migrations/`。
- Comment DTO 由 `toCommentDto` 构造，类型在 `shared/src/drive.ts`；dashboard 与 MCP 共用这个 DTO。
- 评论卡片内的作者/时间行在 `dashboard/src/features/drive-browser/drive-comments-rail.tsx` 的 `CommentView`。

## 4. 方案

考虑过两条路：

- **落库生成（选定）**：每条评论新增字段，创建时随机生成并查重，存量补码。保证一码一条、永不变；代价是一次迁移和四处创建路径改动。
- **从评论 id 派生**：读取时哈希取位。零迁移，但同文档撞码无法杜绝，且算法变化会让历史引用全部失效。

选前者：这个功能的全部价值是“码永远只指向这一条”，唯一性应当是存储事实，不是概率。

### 4.1 数据模型

`DriveAnnotationComment` 新增：

```prisma
itemId    String
shortCode String @db.VarChar(8)

@@unique([itemId, shortCode])
```

- `itemId` 是从所属 thread 冗余下来的文档 id。评论不会换文档，值创建后不变；冗余它是为了让唯一索引能按文档生效（Postgres 无法跨表建唯一索引）。
- 字母表：`23456789ABCDEFGHJKMNPQRSTUVWXYZ`（31 个字符，去掉 0/1/I/L/O 等易混字符）。
- 长度固定 4，大写，展示时加 `#` 前缀。
- 空间 31^4 ≈ 92 万；单文档评论量级在百位以内，空间充足。
- 唯一索引带 `itemId`，只约束文档内唯一；索引同时覆盖软删除行，码不会被复用。

### 4.2 生成逻辑

在 `drive-annotation.service.ts` 内增加一个私有 helper（例如 `allocateCommentShortCode(tx, itemId)`）：

1. 随机生成 4 位候选码；
2. 查询 `DriveAnnotationComment` 中同 `itemId`、同 `shortCode` 的行（包含软删除）；
3. 已占用则重新生成，最多尝试固定次数，仍未取到则抛错；
4. 返回候选码，由评论创建语句写入，同时写入 `itemId`。

四处创建路径都调用同一 helper。Idempotency 命中已有 thread 时直接返回旧数据，不生成新码。

### 4.3 迁移与回填

单个迁移文件内按顺序执行：

1. `ADD COLUMN "itemId" TEXT`、`ADD COLUMN "shortCode" VARCHAR(8)`（均可空）。
2. 从所属 thread 回填 `itemId`：
   `UPDATE "DriveAnnotationComment" c SET "itemId" = t."itemId" FROM "DriveAnnotationThread" t WHERE c."threadId" = t.id`。
3. `DO` 块逐行回填短码：按 `"itemId", "threadId", "createdAt", "id"` 排序，随机生成候选码，在同一 `itemId` 下查重，冲突重试，然后 `UPDATE` 该行。软删除行同样回填。
4. `ALTER COLUMN` 将两列设为 `NOT NULL`。
5. 创建唯一索引 `("itemId", "shortCode")`。

回填 SQL 使用 `random()` 和字母表 `substr`，不依赖扩展。上线前在已有数据的本地库演练一次，记录耗时；若表行数导致锁表风险明显，再改为分批回填（按 `itemId` 分片），迁移语义不变。

### 4.4 DTO 与调用方

- `shared/src/drive.ts` 的 `DriveAnnotationCommentDto` 增加 `readonly shortCode: string`。
- `toCommentDto` 输出 `shortCode`；`AnnotationCommentRecord` 类型补字段。
- Thread DTO 不变（讨论本身没有码）。
- 字段为新增必填项：新服务端对所有读取路径都返回；旧客户端忽略未知字段，不受影响。
- 通知深链、分享阅读页、MCP 列表都复用该 DTO，不需要单独改接口。

### 4.5 评论栏展示

在 `drive-comments-rail.tsx` 的 `CommentView` 中显示并复制短码：

- 形如 `#A3F9`，与相对时间同一行，使用 `font-mono text-xs text-muted` 和 Ghost `Button`；不新增颜色、字号 token 或自定义控件。
- 点击短码把 `#XXXX` 写入剪贴板，用按钮旁独立的 `role="status"` 气泡反馈“已复制/复制失败”，1.8 秒后清空；复制期间不禁用按钮、不移动焦点。
- 一级评论和每条回复都显示自己的码；线程顶部的引用摘要行不放码。
- “未定位评论”和“编辑中暂未定位”卡片使用同一个 `CommentView`，自动带码。
- 不改变点击、聚焦、编辑、删除和回复行为；短码加入该评论的可访问描述（`aria-label` 包含 `#A3F9`）。

同一次改动收紧卡片视觉，保持信息不变：

- 引用摘要从两行 `line-clamp-2` 改为单行截断，整行仍是定位到原文的按钮。
- 状态操作从填充的 Secondary 按钮改为 Ghost 文本按钮，文案改为“标为已解决”；已解决状态保留可重新打开的 Dropdown，并在前面显示对勾。
- 姓名、回复对象、时间、短码合并到一行；头像从 32px 降到 24px；评论正文与回复链接使用更小的行间距。
- 卡片内边距从 16px 收到 12px，引用区与评论之间用 1px `separator` 分隔；未改信息顺序和权限判断。

### 4.6 AI 指南与 MCP 描述

服务端 DTO 提供字段只是让数据存在；模型还需要在工具描述和 Skill 指南里被明确告知这个字段的含义，否则会继续按自己 list 的顺序数“第几条”。

**MCP 工具描述**（`desktop/synapse-capabilities/shared/drive-domain.ts`）：

- 不新增工具，不改输入 schema。
- `drive_link_annotation_thread_list` 的描述增加：每条评论返回 `shortCode`；用户用 `#XXXX` 指代评论时按 `shortCode` 匹配，不要按列表顺序猜；写入仍使用真实的 `threadId` / `commentId`。

**Synapse Skill 文档**（`desktop/app-capabilities/synapse-skill/skill-package/drive/`）：

- `api-reference.md`：`app_drive_link_annotation_thread_list` 的返回说明加入“每条评论带 `shortCode`，一级评论和回复各自有码”；`app_drive_link_annotation_comment_create` 段落补一句：处理完用户指代的评论后，在该评论下回复“已改”，正文不重复父评论的码。
- `index.md`：增加引用约定——用户用 `#A3F9` 指代评论时，先 list 并按 `shortCode` 匹配到具体评论及其 `threadId`；修改文档时使用该 thread 的锚点和上下文；改完在被指代的评论下回复“已改”；最终给用户的汇总列出处理过的码。短码只用于人机指代，不能当 `threadId` / `commentId` 传给写接口。

### 4.7 测试

- 服务端单测：四条创建路径都为评论写入 4 位合法短码和正确 `itemId`；同文档候选冲突时重试并写入未占用值；不同文档允许同码；idempotency 命中不生成新码；`toCommentDto` 透传短码。
- Dashboard 组件测试：一级评论和回复各显示自己的码；未定位卡片同样显示；编辑、删除、回复、状态操作不受影响。
- MCP 描述与 Skill 文档：`drive-domain.test.ts` 断言 `drive_link_annotation_thread_list` 描述包含 `shortCode` 以及“按 shortCode 匹配、不要按列表顺序猜”的规则；Skill 包的文档断言补一条对应说明。
- 迁移：在含存量评论的本地库执行一次，确认 `itemId` 全部回填、每条评论有唯一码、唯一索引创建成功、应用读写正常。

### 4.8 发布说明

功能面向用户可见（每条评论出现短码，AI 可按短码处理），需在 `RELEASE_NOTES_PENDING.md` 记录：评论带短标识，可以直接对 AI 说“改 #A3F9”，一级评论和回复各有自己的码。

## 5. 留给实施者

- 迁移文件时间戳与命名，按现有目录习惯。
- 回填 `DO` 块的具体 SQL 写法与本地演练结果；是否分批由实际行数决定。
- 短码生成 helper 的名称与重试次数；四处调用点的插入位置。
- `itemId` 是否需要补 `@@index`（唯一索引已覆盖 `itemId` 前缀查询，通常不需要）。
- 短码在作者/时间行的具体排列与分隔符，以现有间距和窄屏表现为准。
- 是否需要为短码增加 dashboard 的展示测试夹具。

## 6. 风险

- **迁移锁表**：回填两列 + 建唯一索引在大表上可能长时间持锁。先在本地演练；必要时分批，并接受短暂不可写窗口。
- **冗余 `itemId` 漂移**：评论不换文档，写入点统一从 `item` 取值并在迁移里回填；若未来出现移动评论的功能，必须同步维护该列。
- **漏改创建路径**：四处创建点必须全部走同一个 helper；单测逐一覆盖，避免某条路径产出无码评论。
- **展示噪音**：每条评论都出现 4 位码会增加视觉密度，需在窄屏和卡片高度回归中确认不影响正文、时间和回复标签。
- **模型忽略短码**：如果 MCP 描述或 Skill 指南任一处没写清，模型可能继续按自己 list 的顺序猜“第几条”。两处都要写明，并用描述断言兜底。
- **权限误解**：短码不改变“只有创建者能标已解决”；AI 只能回复“已改”，不能替评论者解决，指南中必须写清。