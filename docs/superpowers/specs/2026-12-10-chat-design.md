# Synapse 新一代「对话」（`chat`）架构设计规格

- **日期**：2026-12-10
- **状态**：范围已确认（Ready for Phase 1 Implementation Plan）
- **内部标识 / Namespace**：`chat`（System App ID: `chat`、Service ID: `core.chat`、DataRepository 前缀: `chat.*`、IPC 前缀: `app.chat.*`）
- **界面显示名**：新功能显示为 **「对话」**；既有 `agent` 仅将界面显示名调整为 **「旧版对话」**（ID、数据、逻辑、外部入口全部不动）

---

## 1. 背景、定位与核心目标

### 1.1 背景与动因
既有 `agent` 模块（`desktop/electron/services/agent-runtime/`）同时承载本地对话、Workflow、Automation、Relay 外部通道、OpenUI 生成界面、Persona 工具策略、V1 整历史 JSON 与单向终端交接，历史耦合深、改造风险高。

本次采用 **「不动旧版、独立新建」** 策略：
- **旧版 `agent`（「旧版对话」）**：代码、数据、历史对话、Workflow/Automation/OpenUI/Persona/MCP 入口 **100% 保持原样**，零迁移风险、零旧对话丢失。
- **新版 `chat`（「对话」）**：从零构建对标 **T3 Code** 架构与体验的独立对话模块——**固定驱动 Synapse 内置的 Claude Code 二进制**，默认接入 Synapse 自身 MCP，原生采用事件驱动与多端同源协议，为后续 **Web 网页端 / 微信小程序 / iOS 移动端** 远程访问电脑对话一次铺平底座。

### 1.2 核心目标（Goals）
1. **对齐 T3 Code 的全量 Claude Code 体验与稳定性**：长驻 SDK `query()` + `AsyncQueue`、中途 `priority: "next"` 温和纠偏、在线热切模型/Effort/FastMode/权限模式、后台子任务单点停止、面向弱网解耦的 `ExitPlanMode` 捕获即停、`AskUserQuestion` 与审批持久化不漏弹、Prompt Cache 倒计时与轻量上下文用量。
2. **固定使用 Synapse 内置 Claude Code**：不依赖、不扫描、不复用用户本机安装的 `claude` CLI 或个人 Claude 订阅；统一升级并复用 Synapse 打包的唯一一份 `@anthropic-ai/claude-agent-sdk` 二进制与 `ProviderService` 凭据配置。
3. **默认接入 Synapse 自身 MCP**：开箱即可操作云盘、云表、站内信、待办、邮箱等 Synapse 能力（同时兼容用户项目 `.mcp.json` / `~/.claude.json` 配置）。
4. **原生多端同源协议（Desktop / Web / 微信小程序 / iOS）**：从第一天起所有端消费同一份 `@synapse/shared/chat-contracts` 契约（幂等 Command + 单调 `seq` Event + Snapshot 重放），远程通道复用 Synapse 固定备案域名 `server/` WSS 中继，完全满足微信小程序域名白名单规范。
5. **更可靠的代码安全网**：Git 仓库内采用 **5 秒预算隐藏 Git Ref 快照**（覆盖 `Bash` 与 Subagent 修改），非 Git 目录自动兜底 SDK `rewindFiles`；数据结构预留 `workspaceMode` 为 V1.1 Git Worktree 并行做好无痛扩展位。

### 1.3 非目标与硬约束（Non-Goals & Hard Rules）
- **Hard Rule 1（零旧模块污染）**：`chat` 不得导入 `desktop/electron/services/agent-runtime/` 内部实现，不得读写老 `conversations` / `agent.*` 数据表；老 `agent` 除 `app-definition.ts` 的显示名改为「旧版对话」外不做逻辑改造。
- **Hard Rule 2（不耦合外围编排系统）**：`chat` 不接入 Workflow 节点、Automation 执行器、Relay 外部通道、OpenUI 生成界面、Persona 体系。
- **Hard Rule 3（单一内置二进制）**：绝不打包两份不同版本的 Claude Code 二进制；统一升级 `desktop/package.json` 中的 `@anthropic-ai/claude-agent-sdk` 并以老 `agent` 全套回归测试作为升级门禁。
- **Hard Rule 4（V1 目录范围）**：V1 仅在选定项目的原工作目录（`project-root`）运行，不创建 Git Worktree；Worktree 并行留到 V1.1（Phase 3）。
- **Hard Rule 5（凭据与源码不出电脑）**：模型 API Key、Provider 环境变量、本地文件绝对路径与代码执行永远留在用户电脑端；云端 `server/` 仅做账号鉴权、在线路由与有界瞬时转发，**严禁落盘源码、工具正文、Base64 图片或密钥**。
- **Hard Rule 6（无双向终端交接）**：`chat` 以结构化富 UI 为唯一中心，不引入 Chat ↔ PTY 双向 JSONL 双写（避免并发写损坏与状态漂移）。
- **Hard Rule 7（遵守 Phase 0 架构硬约束）**：全部通过 `ServiceRegistry`、`IpcRegistry`、EventBus、`DataRepository`、`PermissionGuard`、`AuditSink` 组装，必须通过 `pnpm --filter @synapse/desktop run check:hard-constraints`。
- **Hard Rule 8（不扩大 MCP / Deep Link 公开面）**：V1 `chat` 的桌面控制操作为 UI 私有 IPC（`app.chat.*`），不自动注册公开 MCP 工具；不占用老 `agent` 的 `synapse://threads/<id>` Deep Link。

---

## 2. 命名规范、产品表面与新旧共存边界

| 维度 | 新版 `chat` | 旧版 `agent` |
|---|---|---|
| **System App `id`** | `chat` | `agent`（不变） |
| **`namespace`** | `chat` | `agent`（不变） |
| **界面显示名 / 窗口标题** | **「对话」** | **「旧版对话」**（仅改显示文案） |
| **Dock 位置** | 新增系统应用，支持默认固定或紧邻主工作区入口 | 保留原有入口与全部旧历史对话 |
| **ServiceRegistry ID** | `core.chat` | `core.agent-runtime`（不变） |
| **DataRepository 命名空间** | `chat.threads` / `chat.events` / `chat.receipts` / `chat.checkpoints` / `chat.pending_interactions` / `chat.drafts` | `conversations` / `agent.*`（不变） |
| **IPC / Preload** | `app.chat.<resource>.<action>` → `window.synapse.chat.<resource>.<action>()` | 原有 `app.agent.*`（不变） |
| **共享底座复用** | 复用 `resolveBundledClaudeExecutable()`、`ProviderService`、`Project` 目录、`git-client`、`SynapseToolRouter` / `/mcp`、云端 `live-connection` | 同左 |

---

## 3. 整体架构与分层拓扑

```mermaid
flowchart TB
  subgraph Clients["多端瘦客户端（共享 @synapse/shared/chat-contracts）"]
    DesktopUI["Electron 桌面端「对话」<br/>desktop/src/modules/chat/"]
    WebUI["Phase 2: Web 网页端"]
    MiniApp["Phase 2: 微信小程序"]
    MobileApp["Phase 2: SynapseMobile iOS"]
  end

  subgraph Cloud["Phase 2: Synapse Cloud Server（固定备案域名，盲转发/鉴权/推送）"]
    ChatRelay["server/src/chat-relay/<br/>账号鉴权 + 电脑在线路由 + WSS 帧转发 + 推送"]
  end

  subgraph Host["用户电脑：core.chat 控制面（desktop/electron/services/chat/）"]
    Gateway["chat-gateway.ts<br/>桌面 IPC/EventBus + 远程 WSS 适配（同协议帧）"]
    Orch["chat-orchestrator.ts<br/>按线程串行 Command 决策 + 幂等去重 + 事务落盘 + 50ms 合帧广播"]
    Store["chat-store.ts<br/>DataRepository SQLite (threads / events / receipts / checkpoints / pending)"]
    Engine["chat-claude-engine.ts<br/>内置 SDK 0.3.33x 长驻 query() + AsyncQueue + 全量控制面"]
    Checkpoints["chat-checkpoint-service.ts<br/>5s 隐藏 Git Ref 快照 + 非 Git rewindFiles 兜底 + V1.1 Worktree 预留"]
  end

  subgraph SharedInfra["Synapse 复用底座（只读接口注入，不耦合 agent-runtime）"]
    Bin["内置 Claude 二进制<br/>claude-runtime-binary.ts"]
    Prov["ProviderService<br/>(凭据 + settings.env 隔离)"]
    Mcp["Synapse MCP (/mcp) +<br/>SynapseToolRouter (第三方端点)"]
    Sec["PermissionGuard + AuditSink"]
  end

  DesktopUI <-->|"IpcRegistry + EventBus"| Gateway
  WebUI & MiniApp & MobileApp <-->|"HTTPS / WSS (固定域名)"| ChatRelay
  ChatRelay <-->|"电脑出站 WSS 长连接"| Gateway
  Gateway <--> Orch
  Orch <--> Store
  Orch <--> Engine
  Orch <--> Checkpoints
  Engine --> Bin & Prov & Mcp & Sec
  Checkpoints --> Sec
```

### 关键架构原则（对齐 T3 Code）
1. **Command 与副作用严格分离**：`chat-orchestrator.ts` 在串行队列里校验幂等键 `clientRequestId`、更新投影状态并提交事件，随后异步触发 `chat-claude-engine` 或 `chat-checkpoint-service` 执行外部 I/O，结果再作为内部事件写回。
2. **投影（Snapshot）+ 有界增量日志（`seq`）双权威**：
   - 每个线程维护单调递增的 `lastSeq`；
   - 客户端订阅时携带 `lastSeq`：若仍在保留窗口内（如最近 2,000 条持久化事件），直接补发差量；否则下发权威 `ThreadSnapshot`（包含最新状态、未决审批/问答/计划卡片与最近一页消息）。
3. **未来无缝演进为独立本地 Daemon（`synapse-agentd`）**：
   - Phase 1/2 中 `core.chat` 运行在 Electron 主进程内，但与渲染层、云端网关之间**严格只通过 `@synapse/shared/chat-contracts` 异步消息通信，不持有任何 `BrowserWindow` 或 DOM 引用**；
   - Phase 3 如需“桌面 App 更新/崩溃不断任务”，可将 `chat-orchestrator` + `chat-claude-engine` + `chat-store` 整体迁移至独立本地子进程，桌面渲染层改连 loopback WS，协议零变动。

---

## 4. 内置 Claude Code 引擎设计（`chat-claude-engine`）

### 4.1 二进制与 SDK 统一升级策略
- 升级 `desktop/package.json` 中的 `@anthropic-ai/claude-agent-sdk`：`0.3.278` → 最新稳定版 `0.3.33x`（目标能力需覆盖 `applyFlagSettings`、`setModel`、`stopTask`、`backgroundTasks`、`interrupt({ cancelQueued: true })`、`getContextUsage({ detail: "summary" })`、`setMcpServers`、`onElicitation`）。
- 打包边界不变：继续通过 `app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-*/claude[.exe]` 解包唯一一份二进制，经 `resolveBundledClaudeExecutable()` 解析并传给 `pathToClaudeCodeExecutable`；升级前必须跑通 `check:packaged-asar` 与老 `agent-runtime` 全部单测。
- **不读取或依赖用户本机 `claude` CLI 与 OAuth 订阅**：始终由 `ProviderService.buildEnv(providerId)` 提供认证凭据与模型映射。

### 4.2 环境隔离与反暗坑清单（必选不变量）
基于对 T3 Code / Orca / CloudCLI / Vibe Kanban 源码审计总结的暗坑，`chat-claude-engine` 启动 `query()` 时强制遵守以下规则：
1. **双层环境变量钉死**：
   - `options.env`：展开登录 Shell 缓存 `PATH` + 内置 Node bin + 合并 Provider env，**显式剥离父进程污染变量**（`CLAUDECODE`、`CLAUDE_CODE_SESSION_ID`、`CLAUDE_EFFORT`、`CLAUDE_PID`、`CLAUDE_AGENT_SDK_VERSION`、`ELECTRON_RUN_AS_NODE`）；
   - `options.settings.env`：仅写入当前 Provider 的 `ANTHROPIC_*`（及显式配置的 `CLAUDE_CODE_MAX_CONTEXT_TOKENS`），覆盖用户 `~/.claude/settings.json` 中的冲突项，严禁塞入内部 Token 或普通 Shell env。
2. **永远使用长驻 `AsyncIterable<SDKUserMessage>`**：绝不传纯字符串 `prompt`，避免首轮 `result` 触发 stdin EOF 杀死后台 `Agent` / `Bash` / `Monitor` 任务。
3. **覆写 `CLAUDE_CODE_ENTRYPOINT: "synapse-chat"`**：不沿用默认 `sdk-ts`，确保会话标识清晰且不被 CLI 内部过滤逻辑误伤。
4. **默认接入 Synapse MCP（按端点类型自动选路）**：
   - **Anthropic 官方端点**：保持原生工具模式，读取用户/项目配置（`settingSources: ["user", "project", "local"]`、`enableAllProjectMcpServers: true`），并通过 **`query.setMcpServers()` 经 stdin** 注入 Synapse 本地 loopback HTTP `/mcp`（避免任何配置/Header 出现在进程 `argv` 中），同时结合 `ENABLE_TOOL_SEARCH=true` 避免工具列表在 1M 上下文模型下整包展开。
   - **第三方 Anthropic-compatible 端点**（如百炼、DeepSeek、OpenRouter 等）：沿用 Synapse 已验证的 `SynapseToolRouter` 策略（仅暴露 `search` + `invoke` 两个路由工具，将工具名与参数投影回前端事件和权限审批），防止第三方模型因 MCP schema 过多触发报错或上下文爆炸。
5. **Hooks 内严禁同步发控制请求**：任何在 SDK Hook 回调中需要触发后续控制指令（如模型切换同步）的操作，必须通过 `setImmediate` 异步调度，防止阻塞 CLI 单控制通道造成死锁。
6. **不调用 `query.supportedModels()`**：防止在工作目录生成垃圾 `.jsonl` 会话文件；模型列表来自 Synapse 自身的 `ProviderService` + 模型能力目录。
7. **Skill 生态沿用 `CC/Synapse` 并支持热刷新**：
   - 继续使用默认 `~/.claude`（`settingSources: ["user", "project", "local"]` + `skills: "all"`），用户通过安装器选择 **`CC/Synapse`** 安装的全局（`~/.claude/skills/`）与项目（`{project}/.claude/skills/`）Skill 在新「对话」（`chat`）中天然自动生效，同时沿用暂存安装目录过滤（忽略 `.synapse-install-dir-*`）。
   - 安装/卸载 Skill 后，若某个已打开的 `chat` 线程当前处于空闲，静默关闭其旧 `query()` 句柄；下一轮自动以 `resume: sdkSessionId` 拉起新进程加载最新 Skill（不打断运行中回合、不丢上下文）。
8. **单线程 MCP 禁用策略**：线程配置支持 `disabledMcpServers?: string[]`（不修改用户 `~/.claude.json`），通过原生 `settings.deniedMcpServers` 生效；修改后在空闲边界重建 `query()`。

### 4.3 全量控制面与交互机制（对标 T3 Code）

| 能力 | 具体实现 | 多端 / 弱网保障 |
|---|---|---|
| **流式输出与思考** | `includePartialMessages: true` + `thinking: { type: "adaptive", display: "summarized" }`；50ms 节流合并 `text_delta` / `thinking_delta`，与最终 `assistant` 快照按 `messageId` 无缝对账 | 50ms 合帧显著降低微信小程序 WS 帧频与渲染压力 |
| **中途纠偏（Steer）** | 收到 `turn.steer` 时先调用 `query.backgroundTasks()`（5s 超时）将前景子任务后台化，再向 `AsyncQueue` 写入 `priority: "next"` 的 `SDKUserMessage`（配合 `extraArgs: { "replay-user-messages": null }`）；捕获 `command_lifecycle Started` 或 `isReplay: true` 推送状态变更 | 绝不使用 `"now"` 粗暴取消正在运行的工具；UI 清晰展示「已排队 → 模型已读取」 |
| **在线热切换** | 串行调用 `query.setModel()`、`query.applyFlagSettings({ effortLevel, fastMode })`、`query.setPermissionMode()`；无需重启进程或断开上下文 | 若当前正处于一轮运行中，按 AionUi 思路向前端回报三态确认（`applied` / `pending_next_turn`） |
| **停止与单停子任务** | 整轮取消调用 `query.interrupt({ cancelQueued: true })`（10s 优雅等待超时后才允许强杀进程组）；后台子任务支持独立 `query.stopTask(taskId)` | 取消主回合时不误杀用户想保留的后台任务；优雅停止不自动静默强杀 |
| **Plan 模式（`ExitPlanMode`）** | **采用 T3 Code「捕获即停」模式**：`canUseTool` 收到 `ExitPlanMode` 时，提取计划 Markdown + `planFilePath` 写入 `chat.pending_interactions` 生成持久化计划卡片，**立即返回 `{ behavior: "deny", message: "Plan captured for user review. Stop and wait." }`** 让本轮干净结束；用户审阅点击「批准并实施」或「带反馈继续规划」时，以普通新回合指令切出/保持 Plan 模式并发送 | **对 Web / 微信小程序极其友好**：用户切后台断网半小时回来，计划卡片依然有效可点击，不依赖挂起中的 RPC |
| **`AskUserQuestion` 与工具审批** | 在 `canUseTool` 中持久化未决请求至 `chat.pending_interactions`（绑定 `turnId` + `requestId` + `toolUseId`），等待任意端通过 `interaction.respond` 回复；**全题校验防吞题**（所有必填题回答完整才允许提交，取消时明确 deny 并停止敏感后续写入）。在 `auto` / `bypassPermissions` 模式下通过 `PreToolUse` Hook 强制对 `AskUserQuestion`、`ExitPlanMode` 与高危删除返回 `permissionDecision: "ask"`，绝不静默跳过 | 断线重连后通过 Snapshot 自动恢复全部未决卡片；任一端处理后广播 `interaction.resolved`，其他端卡片秒级消失 |
| **Subagent 与后台任务** | 监听 `task_started` / `task_progress` / `task_notification` / `background_tasks_changed` + `parent_tool_use_id`，投影为折叠子任务卡片；主上下文用量严格排除 `parent_tool_use_id != null` 的子 Agent 计费，防止进度条虚高 | 支持在卡片内展开进度并单点停止 |
| **上下文与缓存倒计时** | 轮次结束或 `compact_boundary` 后调用 `query.getContextUsage({ detail: "summary" })`（5s 超时，避免 `'full'` 触发额外 token-count 请求）；记录最后一次 API 响应时间戳推算 Prompt Cache 窗口并在 UI 提示 | 提醒用户缓存状态，减少无意识的缓存失效重算 |
| **进程组防孤儿** | 借鉴 T3 Code，子进程以独立进程组启动并记录 PID + 退出证明（exit verdict）；会话关闭、应用退出或异常崩溃时按进程组清理，确保无僵尸 `claude` 或逃逸子进程残留 | 避免多开会话后内存与 CPU 泄漏 |

---

## 5. 共享协议契约与持久化存储设计

### 5.1 共享契约位置：`shared/src/chat-contracts.ts`
Desktop Renderer、Electron Main、`server/src/chat-relay/`、未来 Web 端与微信小程序全部引用同一份契约定义（遵循严格 JSON 序列化、无 Node/Electron 专属类型）：

#### A. Commands（上行指令，全部强制携带 `clientRequestId: string` 幂等键）
- `chat.thread.create`：`{ projectId, title?, providerId?, modelTier?, permissionMode?, effort?, workspaceMode?: "project-root" }`
- `chat.thread.list`：`{ projectId?, archived?, cursor?, limit? }`（cursor 分页，符合 `.claude/rules/api.md`）
- `chat.thread.archive` / `chat.thread.rename` / `chat.thread.delete`
- `chat.thread.subscribe`：`{ threadId, lastSeq?: number }` → 返回差量事件数组或全量 `ThreadSnapshot`
- `chat.turn.send`：`{ threadId, clientRequestId, text, attachmentIds?, modeOverride? }`
- `chat.turn.steer`：`{ threadId, clientRequestId, turnId, text }`
- `chat.turn.interrupt`：`{ threadId, turnId, cancelQueued?: boolean }`
- `chat.turn.force_stop`：`{ threadId, turnId }`（仅优雅停止超时后可用）
- `chat.task.stop`：`{ threadId, taskId }`
- `chat.config.update`：`{ threadId, providerId?, modelTier?, permissionMode?, effort?, fastMode?, disabledMcpServers? }`
- `chat.draft.get` / `chat.draft.save` / `chat.draft.clear`：`{ threadId, text, attachmentIds }`（切换线程与重启后保留未发送草稿）
- `chat.interaction.respond`：`{ threadId, turnId, requestId, decision }`（统一承接工具审批、`AskUserQuestion` 回答、计划卡片批准/打回）
- `chat.checkpoint.list` / `chat.checkpoint.diff` / `chat.checkpoint.prepare_rewind` / `chat.checkpoint.confirm_rewind`

#### B. Events（下行事件，每条均携带单调 `seq: number` 与 `threadId`）
- 线程级：`thread.updated`、`thread.config_changed`、`thread.context_usage`
- 回合级：`turn.started`、`turn.steer_queued`、`turn.steer_consumed`、`turn.completed`、`turn.failed`、`turn.interrupted`
- 内容投影：`message.user_committed`、`assistant.delta`（50ms 合帧：文本/思考增量，附 `messageId`）、`assistant.committed`、`tool.started`、`tool.updated`（含轻量摘要与 Diff 统计，大 Diff 仅传引用 ID 按需拉取）、`tool.completed`
- 子任务与交互：`subagent.updated`、`interaction.requested`（审批 / 问答 / 计划卡片）、`interaction.resolved`
- 检查点与压缩：`checkpoint.captured`、`checkpoint.rewound`、`compaction.started`、`compaction.completed`

> **设计红线**：流式高频 `assistant.delta` **只在内存中合帧分发给在线订阅者，不逐帧写盘**；仅在工具边界、回合完成、失败或中断时把聚合后的 `assistant.committed` / `tool.completed` 持久化进 `chat.events`，既保证实时丝滑，又避免 SQLite 写放大。

### 5.2 DataRepository 存储结构（`desktop/electron/runtime/data-repo/schemas/chat.ts`）

| Namespace | 主键 | 关键字段 | 说明 |
|---|---|---|---|
| `chat.threads` | `threadId` | `projectId`, `title`, `cwd`, `workspaceMode` (`"project-root"` \| `"worktree"`), `worktreePath?`, `sdkSessionId?`, `providerId`, `modelTier`, `modelId?`, `permissionMode`, `effort`, `fastMode`, `disabledMcpServers?`, `status` (`idle`\|`running`\|`waiting_interaction`\|`interrupted`\|`error`), `lastSeq`, `messageCount`, `contextUsage?`, `archived`, `createdAt`, `updatedAt` | 线程投影与元数据权威源 |
| `chat.events` | `${threadId}:${seq}` | `threadId`, `seq`, `turnId`, `kind`, `payload`（脱敏且有界，大正文/大 Diff 存受控内容引用）, `createdAt` | 不可变顺序事件日志，支撑分页历史与 `lastSeq` 差量补拉 |
| `chat.receipts` | `${threadId}:${clientRequestId}` | `threadId`, `clientRequestId`, `command`, `payloadHash`, `resultSeq`, `expiresAt` | 弱网/小程序幂等去重回执（TTL 24 小时自动清理） |
| `chat.pending_interactions` | `${threadId}:${requestId}` | `threadId`, `turnId`, `requestId`, `kind` (`permission`\|`ask_user_question`\|`plan_review`), `toolUseId?`, `summary`, `schemaOrPlan`, `status` (`pending`\|`resolved`\|`cancelled`), `resolvedBy?` | 断线恢复弹窗与多端互斥同步 |
| `chat.checkpoints` | `${threadId}:${checkpointId}` | `threadId`, `turnId`, `sdkUserMessageUuid?`, `backend` (`git-ref`\|`sdk-rewind`), `gitRef?`, `baseCommit?`, `filesSummary[]`, `status` (`capturing`\|`available`\|`superseded`\|`rewound`\|`partial`), `createdAt` | 每轮文件快照索引 |
| `chat.drafts` | `threadId` | `threadId`, `text`, `attachmentIds[]`, `updatedAt` | 线程输入草稿与暂存附件索引 |

---

## 6. 工作区与代码回滚设计（`chat-checkpoint-service`）

### 6.1 V1 原目录 + V1.1 Worktree 预留
- V1 新建线程默认 `workspaceMode: "project-root"`，直接在所选项目根路径运行；
- 数据结构中提前保留 `workspaceMode: "project-root" | "worktree"`、`worktreePath?`、`worktreeBranch?` 字段，且 `chat-claude-engine` 只消费 `thread.cwd`，V1.1 接入 `git-client` Worktree 创建/清理时，引擎与协议层**零破坏性改动**。

### 6.2 混合代码回滚（隐藏 Git Ref 优先 + SDK `rewindFiles` 兜底）
1. **Git 仓库（主路径，对齐 T3 Code / Orca）**：
   - **回合前/后快照**：使用独立临时 `GIT_INDEX_FILE` 执行 `git add -A` + `git write-tree` + `git commit-tree` + `git update-ref refs/synapse/chat-checkpoints/<threadId>/<turnId>`，**绝不触碰用户当前分支、暂存区或 `git log`**。
   - **5 秒硬超时预算**：超大仓库超过 5 秒自动降级标记为 `unavailable`（不拖慢对话），禁用外部 LFS/clean 过滤器避免卡死。
   - **覆盖范围**：完整覆盖 `Edit`/`Write`/`MultiEdit`、**`Bash` 命令副作用**以及 **Subagent 修改**。
   - **原子回滚（两阶段确认）**：`prepare_rewind` 返回受影响文件与 Diff 预览（生成 5 分钟有效 `operationId`）；`confirm_rewind` 复验线程空闲、当前无其他运行中回合在同一 `cwd` 写入、并通过 `PermissionGuard` + `AuditSink` 后，先记录对话回退锚点 `resumeSessionAt = checkpoint.sdkUserMessageUuid`（关闭旧 `query()` 以便下次从该锚点续聊），再恢复工作区树到对应 Ref，防止“文件退回去了但模型记忆没退”的状态撕裂。
2. **非 Git 目录（自动兜底）**：
   - 无 `.git` 时自动启用 SDK `enableFileCheckpointing: true` + `query.rewindFiles()`，并在 UI 明确标注仅覆盖直接文件编辑工具（不含 `Bash`）。

---

## 7. 远程多端接入架构（Web / 微信小程序 / iOS，Phase 2）

### 7.1 为什么用 Synapse 固定域名 WSS 中继而非 T3 的 `cloudflared` 隧道
- **微信小程序硬限制**：只允许连接在微信公众平台配置白名单、已 ICP 备案的固定 HTTPS/WSS 域名，禁止连接动态隧道域名或局域网 IP；
- **国内网络稳定性**：直接复用 Synapse 现有云端 `server/`（如 `synapse.d2.pub`）与桌面端已有长连接通道，电脑端**主动出站**建连（穿透公司内网/家庭 NAT，无需公网 IP）。

### 7.2 远程链路与安全边界
```text
[电脑端 core.chat] ──(出站 WSS, 设备证书+账号JWT)──▶ [Synapse Server chat-relay] ◀──(HTTPS/WSS, 账号登录态)── [Web / 微信小程序 / iOS]
```
1. **盲转发原则**：`server/src/chat-relay/` 仅校验“发起端与目标电脑属于同一合法账号”、维护电脑在线状态和消息路由，**绝不持久化聊天正文、源码、Diff、图片或任何 Provider 凭据**；电脑离线时，远程端明确展示「电脑离线」（可只读查看本地/客户端缓存，禁止发送写操作）。
2. **微信小程序 / 移动端弱网 4 条铁律**：
   - **断线重连游标同步**：每次 `onShow` / 网络切换先发探针，若 socket 已死立即重连并携带 `chat.thread.subscribe({ threadId, lastSeq })` 补拉差量或快照；
   - **幂等写操作**：发送消息、点审批、点计划确认全部带客户端生成的 `clientRequestId`，弱网重发零重复；
   - **分级负载传输**：列表只推轻量摘要；流式正文 50ms 合帧；单个工具大输出 / 大 Diff 超过 32 KiB 仅下发摘要 + `contentRef`，点击展开时按分块拉取；
   - **多端实时协作**：电脑端与小程序可同时打开同一线程看实时流，任何一端完成权限审批或回答问题，另一端实时收到 `interaction.resolved` 自动收起弹窗；支持对未决审批/回合完成触发推送通知（iOS APNs / 微信订阅消息或模板通知）。

---

## 8. 桌面端 UI 规范与交互设计（`desktop/src/modules/chat/`）

遵循 `docs/agents/ui-and-product.md`、`.claude/rules/design.md` 与 `.claude/rules/ui-rules.md`：
- **组件与视觉**：100% 使用现有 `desktop/src/components/ui/`（shadcn/Radix Nova）与主题 token，禁止自定义字面色、渐变、glow、卡片套卡片；桌面文字按钮保持标准尺寸，仅在列表行/紧凑工具栏用 `sm`/`xs`。
- **三栏清爽工作台（对标 T3 Code）**：
  - **左栏（线程列表）**：按项目分组展示 `chat` 线程，显示实时运行状态点（运行中 / 待审批 / 空闲）、最近活跃时间、搜索与新建入口。
  - **中栏（主对话流 + 底部 Composer）**：
    - 虚拟滚动消息流：Markdown 正文、可折叠思考摘要、按 `toolUseId` 聚合的工具卡片（行内 Diff 预览）、Subagent 子任务进度条、持久化 Plan 审阅卡片、`AskUserQuestion` 多题表单卡片、内联权限审批条；
    - 底部 Composer：模型/供应商选择器、权限模式切换、Effort/FastMode 档位切换、上下文占用与 Prompt Cache 提示、运行中发送自动切换为「纠偏（排队至下一步）」按钮与优雅停止按钮。
  - **右栏（按需折叠的变更/检查点抽屉）**：展示当前线程各回合的隐藏 Git Ref 检查点、文件改动列表、单文件 Diff 预览、两阶段一键撤销，以及快捷 Git 提交入口。

### 8.2 纳入 V1 的 7 项桌面实用外围体验（零污染核心状态机）
以下能力全部作为薄外围适配器/UI 组件挂载在 `chat` 之上，不侵入 `chat-orchestrator` 状态机，也不破坏远程协议纯粹性：
1. **图片 / 文件 / 文件夹拖放与附件暂存**：复用主进程受控暂存目录与有序 `attachmentId` 契约（Renderer/历史/日志绝不保存原始字节、Base64 或受控绝对路径；仅用户显式选择的文件夹授予精确 `additionalDirectories` 并在批次结束后轮换回收）。
2. **斜杠命令（`/`）与快捷输入 / 知识库菜单**：输入框支持 `/` 检索 `CC/Synapse` 已安装的全局/项目 Skills、Commands 与插件命令；集成快捷输入（`quick-input`）与知识库（`knowledge-base`）快捷插入入口。
3. **消息内本地路径引用操作**：助手正文中的本地文件路径引用（含行列号）在桌面端支持点击默认打开或在文件管理器中定位（复用既有路径安全校验；远程 Web/小程序端降级为只读展示，不触发电脑文件管理器打开）。
4. **对话长图分享与脱敏诊断导出**：支持在桌面端将选中回合生成长图复制到剪贴板或保存到指定路径，以及导出结构化脱敏诊断 JSON 包（与老版不同，不注册外部 MCP 分享控制工具）。
5. **单线程独立弹出窗口**：任意线程支持弹出独立桌面窗口，主窗口与独立窗口作为平等订阅者共享同一 `seq` 事件流，实时同步、无状态分叉。
6. **会话内快捷 Git 提交弹窗与操作菜单**：在变更抽屉/顶栏提供复用 `git-client` 的快捷状态查看与提交弹窗（仅桌面端可用，远程端只读查看改动）。
7. **输入草稿持久化与单线程 MCP 开关**：未发送的输入正文与暂存附件引用实时持久化到 `chat.drafts`；Composer/线程设置中支持按线程临时禁用指定 MCP Server（写入 `thread.disabledMcpServers`，不改用户全局配置）。

---

## 9. 安全、脱敏与合规检查

1. **统一脱敏**：复用主进程/Renderer 共享脱敏 helper，工具入参/出参、事件落盘、错误提示、远程转发前全部遮盖敏感 key、JWT、Authorization/Bearer、Cookie 与内部 token；不回传脱敏摘要充当真实工具执行参数。
2. **路径写边界**：交互式 `Write`/`Edit`/`MultiEdit`/`NotebookEdit` 在 `PreToolUse` 阶段强制校验目标 `realpath` 位于当前项目 `cwd`（或用户明确授权的附件/附加目录）内，symlink 不得逃逸，且 `bypassPermissions` 不得绕过该写入边界。
3. **权限与审计**：子进程启动、工作区外操作、Git 回滚、远程指令接纳均经过 `PermissionGuard.check()` 与 `AuditSink`（审计日志只记身份、线程、回合、动作与长度，不记正文、源码或凭据）。

---

## 10. 分阶段实施路线与验收标准

### Phase 1：桌面端 V1 全量 `chat` 落地（核心里程碑）
1. **底座准备与更名**：
   - 统一升级 `@anthropic-ai/claude-agent-sdk` 至 `0.3.33x`，跑通老 `agent` 全套测试与 `check:packaged-asar`；
   - `shared/src/custom-apps.ts` 与 `apps/` 注册 `chat`（「对话」），将 `desktop/src/modules/agent/app-definition.ts` 显示名改为「旧版对话」；
   - 建立 `shared/src/chat-contracts.ts` 与 `desktop/electron/runtime/data-repo/schemas/chat.ts`。
2. **主进程核心实现（`desktop/electron/services/chat/`）**：
   - 实现 `chat-store.ts`、`chat-orchestrator.ts`、`chat-claude-engine.ts`（含默认 Synapse MCP 接入与第三方 `SynapseToolRouter` 选路）、`chat-checkpoint-service.ts`（隐藏 Git Ref + `rewindFiles` 兜底）及 `desktop/electron/modules/chat/ipc.ts`。
3. **桌面端 UI（`desktop/src/modules/chat/`）**：
   - 实现三栏工作台、完整流式/思考/工具/Subagent/Plan/问答/审批卡片、在线控制栏与检查点回滚抽屉；
   - 集成 V1 确认的 7 项桌面实用外围体验：图片/文件/文件夹附件暂存、`/` 斜杠与快捷输入/知识库菜单、本地路径引用点击打开/定位、长图分享与脱敏诊断导出、单线程独立窗口、快捷 Git 提交弹窗、草稿持久化与单线程 MCP 开关。
4. **Phase 1 验收门禁**：
   - `pnpm --filter @synapse/desktop run check:hard-constraints` 通过；
   - `chat` 专项单测全绿（幂等去重、`seq` 重放、`ExitPlanMode` 捕获即停、`PreToolUse` 兜底 `AskUserQuestion`、`priority: "next"` 纠偏、隐藏 Git Ref 回滚与非 Git 兜底、附件暂存与路径脱敏、Skill 安装热刷新、单线程 MCP 禁用、脱敏回归）；
   - 老 `agent` 全部既有测试全绿，确认旧对话可读可续聊、零破坏；
   - 同步更新 `docs/agents/capability-registry.md` 与 `RELEASE_NOTES_PENDING.md`。

### Phase 2：远程通道（`server/` WSS 中继 + Web 端 / 微信小程序接入）
1. 服务端新增 `server/src/chat-relay/`（账号鉴权、电脑在线目录、WSS 双向路由与帧限流，零正文落盘）。
2. 桌面端 `chat-gateway.ts` 接入出站长连接，复用 `@synapse/shared/chat-contracts` 零翻译透传。
3. 交付远程前端客户端（Web 端 + 微信小程序 SDK/页面），完成断线 `lastSeq` 重放、弱网幂等发送、多端同步审批与离线只读验收。

### Phase 3（演进扩展）：V1.1 Git Worktree 并行 + 可选常驻保活 Daemon
1. 开放新建线程选择 `workspaceMode: "worktree"`，基于现有 `git-client` 实现一线程一 Worktree 并行、分支合并与安全清理。
2. 如需桌面 App 更新/重启不断任务，将 `core.chat` 整体抽离为独立本地常驻进程（`synapse-agentd`），保持 `@synapse/shared/chat-contracts` 协议零变更。
