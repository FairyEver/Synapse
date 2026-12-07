# 云盘批注链接定位设计

日期：2026-12-07。状态：已确认并实施。依赖已上线的评论短编号能力。

## 1. 背景与目的

评论短编号上线后，点击编号只复制 `#A3F9`。实际工作流需要把它变成“文档链接 + 评论编号”：

- 分享页和控制台都能点击编号复制完整链接。
- 人打开链接能进入文档，自动展开批注栏并定位到那条评论。
- 把同一个链接发给 AI，AI 能从 URL 里取出编号，读取评论并修改正文、在评论下回复“已改”。
- 通知跳转也统一改用编号，不再生成内部 `threadId` / `commentId`。

分享页和控制台的 AI 入口不同：分享页已有 `app_drive_link_annotation_*`；控制台缺少自有文档批注能力，本次补齐与分享批注对齐的七个工具。

## 2. 目标与非目标

### 目标

- 分享页点击编号复制分享链接 + `#discussion=annotation&code=ABCD`。
- 控制台点击编号复制控制台链接 + `#discussion=annotation&code=ABCD`。
- 两种链接打开后都能进入文档、展开批注栏、聚焦到具体评论（回复同样适用）。
- 通知目标解析生成编号式 fragment；旧通知打开时也使用新格式。
- 为自有文档补齐七个批注 MCP 工具，与分享批注能力对齐，让 AI 能处理控制台链接。
- 深链解析器同时支持新的 `code` 格式和旧的 `threadId`/`commentId` 格式。
- MCP 工具描述和 Drive Skill 说明两种链接如何路由、如何用 code 匹配。

### 非目标

- 文档下方“留言”的 `messageId` / `commentId` 深链保持不变。
- 服务端内部操作仍使用 `threadId` / `commentId`；只是不再把它们写进新 URL。
- 不删除旧格式解析；后续单独安排移除。
- 不通过“自动创建分享”来解决控制台链接的对外访问；控制台链接只给有权限的人或本人的 AI。

## 3. 链接格式

分享页：

```
https://synapse.d2.pub/share/<shareId>/items/<itemId>#discussion=annotation&code=A3F9
```

控制台：

```
https://synapse.d2.pub/console/drive/items/<itemId>?surface=console#discussion=annotation&code=A3F9
```

旧格式（过渡兼容，仍可解析）：

```
...#discussion=annotation&threadId=<cuid>&commentId=<cuid>
```

留言格式不变：

```
...#discussion=message&messageId=<id>&commentId=<id>
```

- `code` 为 4 位大写短码；解析时校验字符集和长度。
- 复制时基于当前页面 URL：去掉现有 hash、删除 `password` 查询参数，保留 origin、路径和其他查询参数。
- 同一文档内短码唯一，所以 `code` 单独即可定位；文档 URL 提供作用域。
- 找不到对应短码时提示“该评论已删除”，不阻塞文档打开。

## 4. 服务端

`DriveDiscussionNotificationTargetService.resolve` 改为：

1. 根据通知目标行里的 `commentId` 查询评论的 `shortCode`。
2. 命中时构造 `{ kind: "annotation", shortCode }`，生成 `code` fragment。
3. 评论行不存在（硬删除等极端情况）时回退旧的 `{ threadId, commentId }` fragment，保证仍能打开文档并显示删除提示。
4. 只查询 `shortCode`，不额外暴露评论内容。

存量通知在打开时也会生成新格式，无需迁移历史数据。

## 5. 共享解析层

`shared/src/drive-discussion.ts`：

- `DriveDiscussionLocation` 的 annotation 分支增加 `{ kind: "annotation"; shortCode: string }`；旧的 `{ threadId, commentId }` 保留并标注为兼容格式。
- `buildDriveDiscussionFragment` 支持两种 annotation 输入；新代码使用 `shortCode`。
- `parseDriveDiscussionFragment` 同时接受两种：
  - 新格式恰好 2 个参数：`discussion=annotation&code=...`；
  - 旧格式恰好 3 个参数：`discussion=annotation&threadId=...&commentId=...`；
  - 重复参数、非法字符、超长 hash 继续拒绝；旧格式不允许混入 `code`。
- 单元测试覆盖新旧两种格式、非法 code、旧格式兼容。

## 6. Dashboard

- `CommentShortCode` 始终复制完整链接（分享页和控制台都支持）：
  - 点击复制当前文档链接 + code，气泡文案“已复制链接”；失败仍显示“复制失败”。
  - 纯编号复制不再保留为主入口；如果后续需要，可在 `⋯` 菜单补“复制编号”。
- 链接构造：当前 `window.location` 去 hash、删 `password`，再拼 `buildDriveDiscussionFragment({ kind: "annotation", shortCode })`。
- 聚焦逻辑：
  - `CommentView` 匹配 `target.shortCode === comment.shortCode`，旧格式仍按 `threadId` + `commentId` 匹配。
  - `markdown-renderer` 和 `drive-document-editor-comments` 激活包含该短码的 thread；窄屏打开批注面板。
  - `drive-comments-rail` 的 pending 处理按短码查找 thread/comment；找不到时提示“该评论已删除”。
- 分享页首次加载、控制台加载、通知跳转、手动改 hash 都复用 `useDriveDiscussionLocation`。

## 7. MCP / Skill

### 7.1 新增自有文档批注工具

为自有 Markdown 文档补齐与分享批注一致的七个工具：

- `app_drive_annotation_thread_list`
  - 输入：`itemId`。
  - 返回：与分享批注列表相同的 thread/comment 结构，包含 `shortCode`、锚点和权限。
- `app_drive_annotation_thread_create`
  - 输入：`itemId`、`target`（可见文字或 `{ kind: "image", imageId }`）、`body`、`idempotencyKey`。
- `app_drive_annotation_comment_create`
  - 输入：`itemId`、`threadId`、可选 `parentCommentId`、`body`。
- `app_drive_annotation_comment_update`
  - 输入：`itemId`、`commentId`、`body`。
- `app_drive_annotation_comment_delete`
  - 输入：`itemId`、`commentId`。
- `app_drive_annotation_thread_status_update`
  - 输入：`itemId`、`threadId`、`status`。
- `app_drive_annotation_thread_delete`
  - 输入：`itemId`、`threadId`。

权限、锚点解析、通知和审计复用服务端已有的 owner 批注接口；桌面端只增加调用与工具暴露。编辑正文继续使用现有的 `app_drive_file_content_inspect` / `read_chunk` / `content_patch`。

### 7.2 路由约定

- 链接是 `/share/...`：使用现有的 `app_drive_link_annotation_*`，`url` 传去掉 fragment 的分享地址。
- 链接是 `/console/drive/items/<itemId>`：从路径取 `itemId`，使用新增的 `app_drive_annotation_*`。
- 两种链接的 fragment 都可能是 `#discussion=annotation&code=ABCD`；AI 先取 `code`，再在列表结果里匹配 `shortCode`，不要按列表顺序猜。
- 处理完在对应评论下回复“已改”，最终汇总列出处理的编号。

### 7.3 文档更新

- `desktop/synapse-capabilities/shared/drive-domain.ts`：新增七个 capability、MCP 工具描述和 action 映射。
- `desktop/electron/capabilities/drive-dispatcher.ts`、`account-service.ts`：新增七个 owner 接口调用。
- `docs/agents/capability-registry.md`：同步工具数量和说明。
- Drive Skill 的 `api-reference.md` / `index.md`：补充两种链接的解析和工具路由。

## 8. 测试

- shared：新 code fragment 的构建/解析、旧 fragment 兼容、非法 code、重复参数。
- 服务端：通知目标优先输出 code fragment；评论行缺失时回退旧格式；权限/不可访问行为不变。
- Dashboard：分享页和控制台点击编号都复制完整链接并剔除 password；打开带 code 的 URL 聚焦对应评论/回复；未知 code 显示删除提示；旧格式 URL 仍能聚焦。
- MCP：七个新工具的 action 映射、schema、描述断言；dispatcher 路由到 owner 接口；Skill 文档包含链接解析规则。
- 现有分享页批注工具和 `shortCode` 行为不回归。

## 9. 发布说明

在 `RELEASE_NOTES_PENDING.md` 记录：点击评论编号会复制带定位的文档链接；分享页链接可发给他人，控制台链接可发给自己的 AI；打开后自动跳到那条评论。

## 10. 风险

- **工具面增加**：新增七个 MCP 工具，需要同步能力清单、路由、Skill 和工具检索测试；与分享批注保持一一对应的语义。
- **控制台链接的访问范围**：链接只对文档有权限的人有效；对外分享仍需用分享页链接。
- **旧链接长期兼容**：保留旧解析会增加一条路径；后续移除前需确认历史通知、书签和聊天记录不再依赖。
- **密码参数**：复制时必须剔除 `password`；测试覆盖带密码的分享页。
- **已删除评论**：短码查不到时只提示，不阻塞文档打开。
- **硬删除回退**：极端情况下仍会生成旧格式，属于过渡期的有意保留。