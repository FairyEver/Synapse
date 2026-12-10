# Synapse 新一代「对话」（`chat`）面向未来架构设计规格

- **日期**：2026-12-10（深度对照 `/Users/liyang/Documents/code/github/t3code` 源码升级定稿）
- **状态**：范围与面向未来架构已定稿（Ready for Phase 1 Implementation）
- **内部标识 / Namespace**：`chat`（System App ID: `chat`、Service ID: `core.chat`、DataRepository 前缀: `chat.*`、IPC 前缀: `app.chat.*`）
- **界面显示名**：新功能显示为 **「对话」**；既有 `agent` 仅将界面显示名调整为 **「旧版对话」**（ID、数据、逻辑、外部入口全部不动）

---

## 1. 背景、定位与面向未来的核心目标

### 1.1 背景与动因
既有 `agent` 模块（`desktop/electron/services/agent-runtime/`）同时承载本地对话、Workflow、Automation、Relay 外部通道、OpenUI 生成界面、Persona 工具策略、V1 整历史 JSON 与单向终端交接，历史耦合深、改造风险高。

本次采用 **「不动旧版、独立新建、一步面向未来」** 策略：
- **旧版 `agent`（「旧版对话」）**：代码、数据、历史对话、Workflow/Automation/OpenUI/Persona/MCP 入口 **100% 保持原样**，零迁移风险、零旧对话丢失。
- **新版 `chat`（「对话」）**：全面吸收 **T3 Code** 在多端共享运行时、本地高稳定性防护与 Claude Code 深度控制面上的工程巧思，**固定驱动 Synapse 内置的 Claude Code 二进制**，默认接入 Synapse 自身 MCP，从第一天起就是 **Desktop / Web / iOS / 微信小程序四端共用同一套协议与无头状态机** 的未来架构。

### 1.2 核心目标（Goals）
1. **四端原生共用的共享协议与无头客户端内核**：
   - `@synapse/shared/chat-contracts` 定义全平台 JSON/WS 协议（两层订阅 `ShellStream` + `ThreadDetail`、能力协商 `capabilities`/`accept*`、`unknown-event` 向前兼容解码、48 KiB WS 分片）；
   - `@synapse/chat-client`（对标 T3 `packages/client-runtime`）封装无头连接监督器、状态投影器、追帧合并器与多端游标提交逻辑，**Electron 桌面端、Web 端、微信小程序（JS/TS）直接复用同一份源码**，iOS Swift 按同一状态机 1:1 映射，平台层只需注入 `transport / storage / auth / lifecycle`。
2. **本地极致稳定性与抗压防线**：
   - 批提交合并 + `SAVEPOINT` 隔离 + 3 级优先级通道 + 100ms 交互让路（`ProviderCommitBatch`）；
   - 慢消费者 `1,000 条 / 8 MiB` 硬顶 OOM 免疫（`LiveStreamBudget`）；
   - `50` 行小批次在线历史裁剪（`ProjectionMaintenance`）与 30s 槽位让渡 Outbox Worker；
   - `fd3`/`fd4` 进程组生死契约 + `SYNAPSE_CHAT_CLI` 环境变量标记孤儿清道夫。
3. **对齐 T3 Code 的全量内置 Claude Code 能力与工程巧思**：
   - 长驻 SDK `0.3.33x` `query()` + `AsyncQueue`、中途 `priority: "next"` 温和纠偏（先后台化前景子任务 + `heldResult`）、在线热切模型/Effort/FastMode/权限模式、后台子任务单停、面向弱网解耦的 `ExitPlanMode` 捕获即停 + 下轮恢复模式、`AskUserQuestion` 持久化全题校验；
   - 零 RPC 上下文用量 + `message_start` 锚定 Prompt Cache TTL + 缓存过期前 2 分钟自动空闲压缩（`>= 200K`）+ 限流自动挂起/零 CPU 恢复 + 回合耗时与 Checkpoint 耗时解耦 + 干净续聊锚点与 Auto-Memory 回滚。
4. **固定使用 Synapse 内置 Claude Code + 默认接入 Synapse MCP**：不依赖/不复用用户本机 `claude` CLI 与个人订阅；统一升级并复用唯一一份内置二进制与 `ProviderService` 凭据；官方端点经 stdin `setMcpServers()` 注入 loopback `/mcp`，第三方端点复用 `createSynapseToolRouterServer`（`search`/`invoke`）。
5. **隐藏 Git Ref 5 秒基线快照回滚（并预留 V1.1 Worktree）**：V1 运行于项目原目录（`workspaceMode: "project-root"`），预留 `"worktree"` 扩展位；Git 仓库采用隐藏 Ref 隔离快照覆盖 `Bash` 与 Subagent 修改，非 Git 目录兜底 SDK `rewindFiles`。

### 1.3 非目标与硬约束（Non-Goals & Hard Rules）
- **Hard Rule 1（零旧模块污染）**：`chat` 不得导入 `desktop/electron/services/agent-runtime/` 内部实现，不得读写老 `conversations` / `agent.*` 数据表；共享基础模块抽离至 `desktop/electron/services/claude-shared/` 与 `desktop/electron/services/synapse-tool-router/`，原 `agent-runtime/` 路径保留显式命名重导出垫片（确保 `verify-packaged-asar.mjs` 对 `agent-runtime/claude-runtime-binary.js` 中 `inspectPackagedClaudeRuntime` 的校验与老 `agent` 零回归）。老 `agent` 除 `app-definition.ts` 的显示名改为「旧版对话」外不做逻辑改造。
- **Hard Rule 2（不耦合外围编排系统）**：`chat` 不接入 Workflow 节点、Automation 执行器、Relay 外部通道、OpenUI 生成界面、Persona 体系。
- **Hard Rule 3（单一内置二进制）**：绝不打包两份不同版本的 Claude Code 二进制；统一升级 `desktop/package.json` 中的 `@anthropic-ai/claude-agent-sdk` 并以老 `agent` 全套回归测试 + `check:packaged-asar` 为升级门禁。
- **Hard Rule 4（V1 目录范围）**：V1 仅在选定项目原工作目录（`project-root`）运行；Git Worktree 并行放到 V1.1（Phase 3），数据结构与协议字段在 V1 提前预留。
- **Hard Rule 5（凭据与源码不出电脑）**：模型 API Key、Provider 环境变量、本地文件绝对路径与代码执行永远留在用户电脑端；云端 `server/src/chat-relay/` 仅做账号鉴权、电脑在线路由、有界盲转发与推送触发，**严禁落盘聊天正文、源码、Diff、Base64 图片或密钥**。
- **Hard Rule 6（无双向终端交接）**：`chat` 以结构化富 UI 为唯一中心，不引入 Chat ↔ PTY 双向 JSONL 双写。
- **Hard Rule 7（遵守 Phase 0 架构硬约束）**：全部通过 `ServiceRegistry`、`IpcRegistry`、EventBus、`DataRepository`、`PermissionGuard`、`AuditSink` 组装，必须通过 `pnpm --filter @synapse/desktop run check:hard-constraints`。
- **Hard Rule 8（不扩大 MCP / Deep Link 公开面）**：V1 `chat` 的桌面控制操作为 UI 私有 IPC（`app.chat.*`），不注册公开 MCP 工具；不占用老 `agent` 的 `synapse://threads/<id>` Deep Link。

---

## 2. 命名规范、产品表面与新旧共存边界

| 维度 | 新版 `chat` | 旧版 `agent` |
|---|---|---|
| **System App `id` / `namespace`** | `chat` / `chat` | `agent` / `agent`（不变） |
| **界面显示名 / 窗口标题** | **「对话」** | **「旧版对话」**（仅改显示文案） |
| **Dock 位置** | 新增默认固定应用（排在 `agent` 之前，通过 `add-chat-v1` 一次性迁移加入） | 保留原有入口与全部旧历史对话 |
| **ServiceRegistry ID** | `core.chat`、`core.chat-window` | `core.agent-runtime`（不变） |
| **DataRepository 命名空间** | `chat.threads` / `chat.events` / `chat.receipts` / `chat.pending_interactions` / `chat.checkpoints` / `chat.drafts` / `chat.attachments` / `chat.outbox` | `conversations` / `agent.*`（不变） |
| **IPC / Preload** | `app.chat.<resource>.<action>` → `window.synapse.chat.<resource>.<action>()` | 原有 `app.agent.*`（不变） |
| **共享无头客户端包** | `shared/src/chat-contracts.ts` + `shared/src/chat-client/`（桌面/Web/小程序直接复用） | 无 |

---

## 3. 整体架构与分层拓扑（面向四端与高稳定）

```mermaid
flowchart TB
  subgraph Clients["四端客户端（共享 @synapse/chat-client 状态机 + 4 个薄平台适配器）"]
    DesktopUI["Electron 桌面端「对话」<br/>desktop/src/modules/chat/"]
    WebUI["Phase 2: Web 网页端"]
    MiniApp["Phase 2: 微信小程序"]
    MobileApp["Phase 2: SynapseMobile iOS (Swift 1:1 映射)"]
  end

  subgraph Cloud["Phase 2: Synapse Cloud Server（固定备案域名，零源码/零密钥落盘）"]
    ChatRelay["server/src/chat-relay/<br/>账号鉴权 + environmentId 路由 + 48KiB 分片 WSS 转发 + APNs/微信推送"]
  end

  subgraph Host["用户电脑：core.chat 控制面（独立于 UI 进程契约，可平滑迁入独立 Daemon）"]
    Gateway["chat-gateway.ts<br/>桌面 IPC/EventBus + 远程 WSS 透传 + LiveStreamBudget (1000条/8MiB)"]
    Streams["ShellStream (列表轻流) + ThreadStream (单线程详情 + text-delta) + CommandOutputHub (带外 Bash 输出)"]
    Orch["chat-orchestrator.ts<br/>KeyedLock + publishLane + ProviderCommitBatch (64条/1MiB/Savepoint) + Outbox Worker (30s让渡)"]
    Store["chat-store.ts + ProjectionMaintenance (50行在线裁剪)<br/>DataRepository SQLite 8 张原子表"]
    Engine["chat-claude-engine.ts<br/>内置 SDK 0.3.33x + fd3/fd4 进程组 + 孤儿清道夫 + IdleCompaction + UsageLimitRecovery"]
    Checkpoints["chat-checkpoint-service.ts<br/>5s 基线隐藏 Git Ref 快照 + Waiting Barrier + 原子回滚 + 非 Git rewindFiles 兜底"]
  end

  subgraph SharedInfra["Synapse 复用底座（零 agent-runtime 内部依赖）"]
    Bin["claude-shared/claude-runtime-binary.ts"]
    Prov["ProviderService (凭据 + settings.env 隔离)"]
    Mcp["loopback /mcp + synapse-tool-router"]
    Git["git.command-runner / status / commit"]
    Sec["PermissionGuard + AuditSink + agent-redaction"]
  end

  DesktopUI <-->|"本地 IPC + EventBus (block)"| Gateway
  WebUI & MiniApp & MobileApp <-->|"固定域名 HTTPS / WSS"| ChatRelay
  ChatRelay <-->|"电脑出站 WSS (带 environmentId)"| Gateway
  Gateway <--> Streams
  Streams <--> Orch
  Orch <--> Store
  Orch <--> Engine
  Orch <--> Checkpoints
  Engine --> Bin & Prov & Mcp & Sec
  Checkpoints --> Git & Sec
```

---

## 4. 本地极致稳定性防线（借鉴 T3 Code 核心机制）

### 4.1 写入批合并、优先级通道与 `publishLane`（`ProviderCommitBatch` + `EventSink`）
1. **按线程串行锁与全局删除锁**：所有命令通过 `KeyedLock<ThreadId>` 串行执行；`thread.delete` 必须先获取全局删除锁再拿线程锁，杜绝删除与打开/发送交错死锁；每线程另设 `messageIntake` 锁保证连发消息到达顺序。
2. **高频流式写放大防护（`ProviderCommitBatch`）**：
   - 将高频状态更新（文本/思考/工具/计划快照）合并进共享 SQLite 事务，上限 **`MAX_EVENTS = 64`**、**`MAX_BYTES = 1 MiB`**，同实体未跨新实体首次出现时折叠旧快照；全局积压信号量 **`MAX_QUEUED = 256`** 反压流式消费者。
   - **3 级优先级通道 + 30s 防饥饿**：当前被任意端查看的线程（Tier 0）> 普通主线程（Tier 1）> 后台子任务（Tier 2）；任何任务等待 >= `30s` 自动提权至 Tier 1。
   - **100ms 交互让路**：当用户交互命令触发 `barrier(threadIds)` 时，若当前批提交已持锁超过 **`MAX_HOLD_MS = 100ms`** 且剩余单元不涉及该线程，立刻切段提交让出写锁，保证点发消息/批权限零卡顿。
   - **每单元 SQLite `SAVEPOINT` 隔离**：同批次中某条线程校验失败仅回滚该 Savepoint，绝不拖垮或丢失同批次其他线程的事件。
3. **严格有序发布（`publishLane` + `EventBus` `backpressure: "block"`）**：
   - 提交事务与向 `EventBus` 发布共用单通道串行 `publishLane`，确保消费者看到的事件严格按 `seq` 单调递增；
   - 向 Synapse `EventBus` 发射 `chat` 事件强制传 `{ backpressure: "block", orderingKey: \`chat:${threadId}\`, maxQueueSize: 500 }`，禁止落入 `EventBus` 默认的 16ms `"coalesce"` 丢帧策略。
4. **隐藏内存防泄漏**：大载荷查询/绑定（> 64 KiB）绕过 SQLite 预处理语句缓存；`DataRepository` 单条记录严格控制在 `<= 256 KiB`，`queryRange` 每页 `<= 101` 条。

### 4.2 慢消费者 OOM 免疫（`LiveStreamBudget`）
- 每个在线订阅者（桌面窗口、Web 标签页、微信小程序、iOS）拥有独立有界缓冲：**`LIVE_STREAM_MAX_ITEMS = 1,000`** 且 **`LIVE_STREAM_MAX_SERIALIZED_BYTES = 8 MiB`**（用 `WeakMap<object, number>` 跨订阅者复用 UTF-8 字节计数，零重复计算）。
- 订阅流程严格遵守 **「先挂实时订阅 → 再读 `highWater` → 再拉数据库差量」**（消除追帧空窗），且数据库重放逐条计费避免合法大追帧误触发溢出。
- 一旦慢客户端积压超限，服务端**立即中断该订阅、释放内存并主动断开**（不等慢端 ACK），促使其重连后走一次干净的 `stream.snapshot` 同步，绝不拖垮电脑主进程。

### 4.3 Outbox 重启恢复分流、30s 槽位让渡与 50 行在线维护
1. **重启恢复双分流（`reconcileOutboxAfterRestart`）**：
   - `process_bound`（`turn.start` / `steer` / `interrupt` / `interaction.respond` / `apply_config`）：进程重启时**一律标为 `cancelled`，绝不自动重放**（防止产生幽灵回合），关联 `live` 权限弹窗转为 `expired`（但持久化 `plan_review` 保持 `pending` 可继续点选）。
   - `replay_safe`（`checkpoint.capture` / `rollback` / `title.generate` / 临时文件清理）：重启时重置为 `pending` 自动补完。
2. **每线程 FIFO + 3 条旁路 + 30s 槽位让渡（`EffectWorker`）**：
   - 默认并发 `4`，单任务执行超 **`EFFECT_WORKER_SLOT_WAIT = 30s`** 时让出全局槽位给其他线程（同时保留本线程 `running` 行继续保护串行）；
   - 3 条通道旁路：(a) `interrupt` 可越过阻塞中的 `steer`；(b) `title.generate` 走独立通道且上限 `concurrency - 1`，永不饿死对话；(c) 纯对话回滚不阻塞于 `checkpoint.capture`。
3. **50 行小批次在线裁剪（`ProjectionMaintenance`）**：
   - 先推进 `prunedThroughSeq` 水位再删除过期事件，严格按 **`50` 行/批**在只读扫描后让出事件循环（绝不跨 `yield` 持锁，避免 500 行批量删锁死 SQLite 400ms）；
   - 永久保留关键锚点（`thread.created`、运行中状态、每线程 `MAX(seq)` 头节点、未结算回滚/分叉引用的锚点）。

### 4.4 进程组 `fd3`/`fd4` 生死契约与孤儿清道夫
- POSIX 下使用进程组包装脚本启动内置 `claude` 二进制（Windows 使用 Job Object / 进程树清理）：
  - **`fd4` 启动门闩**：子进程阻塞等待主进程先将 PID 登记落盘再写入 `"ready\n"` 放行 `exec`，彻底消除 `spawn` 到 PID 登记之间的崩溃孤儿窗口；
  - **`fd3` 崩溃死亡契约**：仅主进程持有 `fd3` 写端（子进程 `exec` 前关闭），主进程即使被 `SIGKILL` 强杀，OS 自动关闭 `fd3` → 哨兵子壳收到 EOF → `SIGTERM` 整组、5s 后 `SIGKILL` 整组；
  - **壳内 `cd -P`** 避免挂载盘卡死 Node 主线程；始终排空 `stderr` 防管道满死锁。
- **全局 1Hz 共享进程表追踪 + 环境变量标记清理**：注入唯一 `SYNAPSE_CHAT_CLI=<uuid>` 标记，活跃回合期间以单一共享 1Hz 轮询（无活跃回合自动停轮询）记录 `(pid, startTime)`，退出时扫杀 `nohup`/`setsid` 逃逸孙进程。
- **桌面退出联动**：`coreChatDescriptor.stop()` 接入 `before-quit.ts` 的 `stopAll(15_000)`，退出应用时确认全部进程组干净收尾。

---

## 5. 内置 Claude Code 引擎与 T3 工程巧思（`chat-claude-engine`）

### 5.1 单一内置二进制与 SDK 升级
- 统一升级 `desktop/package.json` 中的 `@anthropic-ai/claude-agent-sdk`：`0.3.278` → 最新稳定 `0.3.33x`，继续复用唯一一份解包在 `app.asar.unpacked` 的 `claude` 二进制（由 `claude-shared/claude-runtime-binary.ts` 解析），绝不扫描用户本机 CLI/订阅；禁止选择 `local-claude-code` 占位 Provider。
- **双层环境变量钉死**：`options.env` 合并登录 Shell 缓存 `PATH` + 内置 Node bin + Provider env 并剥离父进程污染变量（`CLAUDECODE`、`CLAUDE_CODE_SESSION_ID`、`CLAUDE_EFFORT`、`CLAUDE_PID`、`CLAUDE_AGENT_SDK_VERSION`、`ELECTRON_RUN_AS_NODE`）；`options.settings.env` 仅写入当前 Provider 的 `ANTHROPIC_*`（及显式 `CLAUDE_CODE_MAX_CONTEXT_TOKENS`）+ **`ENABLE_TOOL_SEARCH: "true"`**（flag settings 层，不被用户 `~/.claude/settings.json` 覆盖）。
- 始终使用长驻 `AsyncIterable<SDKUserMessage>`；覆写 `CLAUDE_CODE_ENTRYPOINT: "synapse-chat"`；`resume` 时设置 `MCP_CONNECTION_NONBLOCKING: "0"` 防止首轮抢跑 MCP 连接；直接迭代 `queryRuntime` 避免中断死锁；绝不调用 `query.supportedModels()` 污染 `.jsonl`；Hook 回调内任何控制请求一律 `setImmediate` 异步调度。

### 5.2 默认接入 Synapse MCP 与 `CC/Synapse` Skill 热刷新
- **Anthropic 官方端点**：初始 `options` 不携带敏感 MCP，待 `initializationResult()` 就绪后经 **`query.setMcpServers()` 通过 stdin** 注入 Synapse 本地 loopback HTTP `/mcp`（90s 超时）。
- **第三方 Anthropic-compatible 端点**（百炼、DeepSeek、OpenRouter 等）：直接通过 `createSynapseToolRouterServer(sdk, executeTool)` 注入进程内 `search`/`invoke` 路由服务（不经过旧版受限包装 `SynapseToolRouterQuery`，确保 `0.3.33x` 全量控制方法可用），并将原始工具名与入参投影回事件与审批卡片。
- **Skill 生态（`CC/Synapse`）**：沿用默认 `~/.claude`（`settingSources: ["user", "project", "local"]`、`skills: "all"` + 过滤 `.synapse-install-dir-*` 暂存目录）。`installers/ipc.ts` 与 `skill-uninstaller/main/ipc.ts` 在安装/卸载成功后发布内部 `system:skills.changed` 事件，`core.chat` 收到后静默关闭空闲线程的旧 `query()`，下一轮自动 `resume` 无感加载最新 Skill。
- **单线程 MCP 禁用**：通过 `core.agent-mcp-settings` 只读发现配置，线程级 `disabledMcpServers` 经原生 `settings.deniedMcpServers` 生效（不改用户 `~/.claude.json`）。

### 5.3 全量控制面与 5 项高价值 T3 工程巧思
1. **Steer 精确语义**：拒绝含 `/skill` 触发词的纠偏并退化为排队下一轮；按前景根子 Agent 逐个调 `query.backgroundTasks(toolUseId)`（5s 总预算）；写入 `{ type: "user", message, parent_tool_use_id: null, priority: "next", uuid: steerUuid }`；仅以 `command_lifecycle: "started"` 或回显 `uuid` 判定已消费，并维护 `heldResult` 防止 steer 被取消时丢原回合结果。
2. **`ExitPlanMode` 捕获即停 + 下轮模式恢复**：`canUseTool` 捕获 Plan Markdown 落盘为持久化 `plan_review` 卡片（`responseCapability: "message"`）并立刻返回 `deny`；**下一轮用户点击「批准并实施」复用同一活进程时，先调 `query.setPermissionMode(openedPermissionMode)`（失败退回 `"default"`）再发指令**，彻底解决卡在 Plan 模式的问题。
3. **始终注册 `canUseTool` + `PreToolUse` 双重防护**：即使在 `bypassPermissions` 下仍拦截 `AskUserQuestion`（全题校验防吞题 + `signal.aborted` 联动撤销）、`ExitPlanMode` 与 ANSI 去转义后的危险 `rm`；`PreToolUse` 强制执行工作区 `realpath` 写边界拦截（symlink 不得逃逸，且 `bypassPermissions` 不可绕过）。
4. **零 RPC 上下文用量 + 缓存过期前 2 分钟空闲压缩（`IdleCompaction`）**：
   - 直接从 `stream_event` 与 `assistant.usage.iterations.findLast(type === "message")` 计算主上下文（排除 `<synthetic>` 与子 Agent 避免 advisor 重复计数），`compact_boundary` 读 `post_tokens`，保留 `33,000` 自动压缩缓冲；
   - Prompt Cache TTL 锚定 **`message_start` 请求时间戳**（`ephemeral_1h_input_tokens > 0` 为 60m、`ephemeral_5m_input_tokens > 0` 为 5m）；
   - **巧思落地**：当线程上下文 `>= 200,000` tokens 且开启空闲自动压缩时，在 `promptCacheExpiresAt - 2min` 趁缓存温热自动派发幂等 `/compact`（有未决交互/未落盘检查点/已压缩过则跳过）；老会话过期回来时也可弹出轻量提示「是否先压缩再继续」。
5. **限流自动挂起/零 CPU 恢复 + 干净续聊锚点 + 耗时解耦**：
   - 429/529/`rate_limit_event` 识别为 `usage_limit` + `usageLimitResetAt`，UI 展示统一墙钟对齐倒计时，可选到期通过 `DueHint`（零 CPU 轮询）幂等触发恢复；
   - 计算 `resumeSessionAt` 前剥离尾部 `[Request interrupted by user]`、`isQueuedCommand` 与 `<synthetic>` 失败占位符；
   - 模型回合结束立即将状态置为 `completed`（冻结本轮耗时、停止 UI 转圈），随后再异步跑 `checkpoint.capture` 与标题生成。
   - 热切换边界：`setModel()` / `applyFlagSettings({ effortLevel, fastMode })`（关 `fastMode` 传 `null`）/ `setPermissionMode()`；开关思考或清空 `effort` 诚实返回 `requires_restart`；回合运行中切模型返回 `pending_next_turn`；中断 10s 超时发 `turn.interrupt_unresponsive` 才露强停按钮。

---

## 6. 面向四端共用的共享协议与无头客户端内核（Desktop / Web / iOS / 微信小程序）

### 6.1 两层订阅模型（列表轻流 `ShellStream` vs. 单线程详情 `ThreadDetail`）
1. **第一层：`chat.shell.subscribe`（侧边栏 / 移动端首页列表轻流）**：
   - 服务端在 SQLite 只读事务内先读轻量索引、按规则裁剪（省略旧归档超过 `25` 条的列表项并返回 `olderSettledCount`，省略空闲子任务但保活整个活跃祖先链），**关闭事务后再 JSON 解码**；
   - 支持 **3 级智能恢复**：零差量直接跳过 → 差量 `<= 1,000` 条且原始字节 `<= 8 MiB` 走增量事件 → 仅变动的线程行快照 → 全量裁剪快照；
   - 发送稀疏 `thread.patched`（<= 12 个变更字段）并 5s 节流纯 `updatedAt` 抖动；客户端遵循「列表缺项绝不等于已删除」，且用 `3s` 多电脑聚合稳态防列表跳动（但含未决审批/问答的线程立即置顶释放）。
2. **第二层：`chat.thread.subscribe`（仅当前打开的 1 条线程）**：
   - 桌面/Web/小程序切走线程立刻退订详情 WS（内存保留轻量 `resumeCache` 供秒切回）；
   - 冷打开有界窗口（最近 `10` 轮 / `75` 条 / `1 MiB`），历史翻页支持普通向前翻页与 `detach: true` 远距离跳转；
   - 追帧超 `128` 条或 `1 MiB` 或 `afterSeq < prunedThroughSeq` 自动切全量 `stream.snapshot`（回合进行中合并内存 50ms 流式缓冲），追帧完发 **`stream.synchronized`** 供客户端一次原子渲染，并用 `attemptId` 过滤旧重连迟到帧。

### 6.2 线上传输瘦身与带外输出（`WireProjection` + `CommandOutputHub`）
- **`CommandOutputHub`（带外 Bash 输出）**：原始命令 stdout/stderr **永不进入事件表与 SQLite**，仅在用户展开命令卡片时按需订阅（100ms 节流、16 KiB 溢出切替换模式、LRU 上限 64 活 / 16 结束命令）。
- **`WireProjection`（线上传输裁剪）**：`file_change` 存盘上限 `32 KiB`、列表默认省略大 Diff（仅 `failed` 保留）；已结束思考 > 240 字符裁剪为 200 字符 Grapheme 安全预览；`checkpoint.files` 线上最多 200 项 + `filesTotal`；点击展开再调用 `chat.turn.get_item` 按需水合（上限 `256 KiB`，流式 UTF-8 不劈多字节字符）。
- **每订阅者 `withLiveTextDeltas` + 镜像融合**：流式增量发送带 `offset` 的紧凑 `text-delta`（客户端 `offset` 失配 2 次自动降级为全量事件自愈）。

### 6.3 跨端独立发版兼容与弱网/小程序韧性（`@synapse/chat-client`）
将连接管理、重连监督、状态投影、草稿合并与时钟偏斜抽为纯 TypeScript 无头包 `shared/src/chat-client/`，**桌面 Electron、Web 端、微信小程序直接导入运行**，iOS Swift 照同一契约实现：
1. **向前兼容协议**：
   - 能力协商走 `capabilities` 布尔标志 + 订阅 `accept*` 选项，**不靠版本号猜功能**；
   - 未知事件类型解码为 `stream.unknown` 并**照常推进 `lastSeq`**，防止老版微信小程序/iOS 遇到新版电脑事件陷入死循环。
2. **移动 / 小程序「150ms 探针竞速重连」**：
   - 切回前台（`AppState` / 微信 `onShow`）立即对现有 WS 发 `probe`；`150ms` 内无答复立刻并行拨号新连接（先发 3 次间隔 300ms 的轻量 HTTP 检查冲掉 OS 死连接池）；若原连接先答复则取消替代连接且**免重订阅零闪烁**，若新连接先就绪则无感切换；
   - 每 1s 巡检“有未答复请求且无入站帧”在 2s 内发现黑洞连接；HTTP Token 刷新失败绝不撕毁健康 WS；
   - 切后台（`onHide`）**同步直发**草稿与必要清理，绝不依赖会被冻结的 JS `setTimeout`。
3. **48 KiB WS 分片 + 固定备案域名盲转发（微信小程序合规）**：
   - 超过 `48 KiB` 的下行大快照自动按 UTF-16 安全边界分片传输，收端逐片回发保活，防止弱网/蜂窝下大包触发 15s 超时断连；
   - 远程通道复用 Synapse 固定备案域名 `server/src/chat-relay/`（电脑端主动出站 WSS 建连穿透 NAT），天然满足微信小程序域名白名单；多电脑按 `environmentId` 隔离路由，支持 `alwaysOn: false` 笔记本休眠静默降噪与每电脑时钟偏斜校正。
   - **所有写命令必带 `clientRequestId` 幂等键**；多端可同时观看同一线程，任意一端处理审批后广播 `interaction.resolved` 其他端秒级收起弹窗。

---

## 7. DataRepository 存储与代码回滚设计

### 7.1 DataRepository 8 张原子 SQLite 表（`desktop/electron/runtime/data-repo/schemas/chat.ts`）
均配置 `backend: "sqlite"`、`sqlite.atomic: true`、`maxRecordBytes <= 256 KiB`、`validate({}) === false`，注册至 `schemas/index.ts` 的 `allSchemas`：

| Namespace | 主键 | 关键字段与索引 | 说明 |
|---|---|---|---|
| `chat.threads` | `threadId` | `id`, `projectId`, `title`, `titleManual`, `cwd`, `workspaceMode` (`"project-root"`\|`"worktree"`), `worktreePath?`, `sdkSessionId?`, `providerId`, `modelTier`, `modelId?`, `permissionMode`, `effort`, `fastMode`, `disabledMcpServers?`, `status` (`idle`\|`running`\|`waiting_checkpoint`\|`waiting_interaction`\|`usage_limit_held`\|`interrupted`\|`error`), `usageLimitResetAt?`, `lastSeq`, `prunedThroughSeq`, `messageCount`, `contextUsage?`, `promptCacheExpiresAt?`, `archived`, `settledAt?`, `createdAt`, `updatedAt` | 线程投影与元数据权威源 |
| `chat.events` | `${threadId}:${seq}` | `id`, `threadId`, `seq`, `turnId`, `kind`, `payload`（脱敏且有界）, `createdAt`；唯一索引 `["threadId", "seq"]` | 不可变顺序事件日志，支撑分页与差量追帧 |
| `chat.receipts` | `${threadId}:${clientRequestId}` | `id`, `threadId`, `clientRequestId`, `command`, `payloadHash`, `status` (`accepted`\|`rejected`), `resultSeq`, `expiresAt` | 24h TTL 幂等去重回执（依赖可变状态的临时拒绝不写 rejected 回执） |
| `chat.pending_interactions` | `${threadId}:${requestId}` | `id`, `threadId`, `turnId`, `requestId`, `kind` (`permission`\|`ask_user_question`\|`plan_review`), `responseCapability` (`live`\|`message`\|`not_resumable`), `toolUseId?`, `summary`, `schemaOrPlan`, `status` (`pending`\|`resolved`\|`expired`\|`cancelled`), `resolvedBy?` | 断线恢复弹窗与多端互斥同步 |
| `chat.checkpoints` | `${threadId}:${checkpointId}` | `id`, `threadId`, `turnId`, `ordinal`, `sdkUserMessageUuid?`, `backend` (`git-ref`\|`sdk-rewind`), `gitRef?`, `baseCommit?`, `filesSummary[]`（线上最多 200 项 + `filesTotal`）, `status` (`capturing`\|`available`\|`superseded`\|`rewound`\|`partial`\|`unavailable`), `createdAt` | 回合文件快照索引 |
| `chat.drafts` | `threadId` | `id`, `threadId`, `text`, `attachmentIds[]`, `updatedAt` | 多窗口 3-Way 合并草稿（`local-only`） |
| `chat.attachments` | `attachmentId` | `id`, `threadId`, `draftScopeId`, `kind` (`image`\|`file`\|`directory`), `displayName`, `relativePath`, `bytes`, `state` (`staged`\|`committed`), `createdAt` | 独立 `userData/chat-attachments/` 元数据 |
| `chat.outbox` | `effectId` | `id`, `threadId`, `kind`, `lane` (`main`\|`title`), `recoveryClass` (`process_bound`\|`replay_safe`), `payload`, `status` (`pending`\|`running`\|`done`\|`cancelled`\|`failed`), `attempts`, `nextRetryAt`, `createdAt` | 持久化副作用队列表 |

### 7.2 混合代码回滚（`chat-checkpoint-service.ts`）
1. **Git 仓库主路径（复用 `git.command-runner`）**：
   - 隔离 `GIT_INDEX_FILE` + 隔离 `GIT_OBJECT_DIRECTORY` / `GIT_QUARANTINE_PATH` + 独立 `lfs.storage` + `-c core.fsmonitor=false -c core.fsync=objects,reference`，通过 `:(exclude,literal)` 排除独立嵌套仓库；写 `refs/synapse/chat-checkpoints/<threadId>/ordinal/<n>`，零污染用户分支与暂存区；
   - **Clean-HEAD 快速路径**（零暂存记 HEAD，仅实际改动时从 `${head}^{tree}` 物化基线）；
   - **5 秒基线预算 + 2 次连续超时熔断**（仅限回合前基线；回合后异步走 Outbox 不硬切 5s）；Diff 查询自动过滤回合中用户 `git pull`/`rebase` 引入的非 Agent 文件；
   - **Waiting Barrier**：回合结束至 `checkpoint.capture` 提交期间投影为 `waiting_checkpoint`，自动串行化后续发送、纠偏与回滚；
   - **原子两阶段回滚**：`prepare_rewind`（5 分钟 `operationId` + Diff 预览）→ `confirm_rewind`：校验**共享目录隔离守卫**（同 `cwd` 无其他活跃运行线程）+ `PermissionGuard`/`AuditSink` → **先**回退对话（关活 `query()`、逆转 `~/.claude/projects/*/memory` auto-memory、记 `resumeSessionAt`）→ **再**拍 `.../pre-rewind` 应急备份 → `git restore --source <oid> --worktree --staged`（macOS `core.ignorecase=true` 二次 restore）+ 最多 4 轮 `git clean -fd` + `git reset --quiet`（失败自动从 `pre-rewind` 还原）。
2. **非 Git 目录兜底**：自动切换 SDK `enableFileCheckpointing: true` + `query.rewindFiles()`，UI 明确标注仅覆盖直接文件编辑工具。

---

## 8. 桌面端 UI 规范与 7 项实用外围体验（`desktop/src/modules/chat/`）

遵循 `.claude/rules/design.md`、`.claude/rules/ui-rules.md`、`desktop/components.json` 与 `desktop/src/styles/globals.css`（100% 既有 shadcn/Radix Nova 与主题 token，零字面色/渐变/glow/卡片套卡片，标准按钮尺寸，菜单沿用默认尺寸）：

### 8.1 三栏工作台布局
- **左栏（线程列表）**：消费 `ShellStream`，按项目分组展示线程、实时运行/待审批/限流状态点、新建/重命名/归档/删除/弹出独立窗口。
- **中栏（主对话流 + Composer）**：消费 `ThreadDetail`（含 `stream.synchronized` 一次原子渲染），支持虚拟滚动、Markdown（可选段落边界流式）、折叠思考、工具卡片与行内 Diff、按需展开 `CommandOutputHub` Bash 输出、Subagent 子任务卡片与单停、持久化 Plan 审阅卡片、`AskUserQuestion` 全题校验表单、内联权限审批条；底部 Composer 含供应商/模型/权限/Effort/FastMode 控制、零 RPC 上下文与统一墙钟对齐的 Prompt Cache / 限流倒计时、运行中切换 Steer/优雅停止/强停。
- **右栏（按需折叠变更/检查点抽屉）**：各回合隐藏 Git Ref 检查点、单文件 Diff、两阶段一键撤销与快捷 Git 提交入口。

### 8.2 纳入 V1 的 7 项桌面外围体验（薄挂载、零污染核心状态机）
1. **图片 / 文件 / 文件夹拖放与主进程受控附件暂存**（独立 `userData/chat-attachments/` + `chat.attachments`，配额原子回滚，Renderer/历史/日志绝不存原始字节或绝对路径，文件夹精确授权并在批次后轮换）。
2. **`/` 斜杠命令（`CC/Synapse` Skills & Commands）与快捷输入 / 知识库快捷插入菜单**。
3. **消息内本地路径引用操作**：桌面端点击默认打开或在文件管理器定位（复用 `core.agent-reference-actions`；远程端降级只读展示）。
4. **对话长图分享 & 结构化脱敏诊断 JSON 导出**（桌面手动触发，不注册公开 MCP 工具）。
5. **单线程独立弹出窗口**（`core.chat-window`、`?window=chat-thread&threadId=<id>`，与主窗口平等订阅同一 `seq` 事件流，草稿 3-Way 合并防覆盖）。
6. **快捷 Git 提交弹窗与操作菜单**（复用 `git.status-service` / `git.commit-service`，仅桌面端可写，远程端只读）。
7. **输入草稿持久化（`chat.drafts`）与单线程 MCP 禁用开关**（`thread.disabledMcpServers`）。

---

## 9. 分阶段落地路线与演进路径

- **Phase 1（桌面端全量 `chat` + 共享协议与无头客户端内核）**：
  - 抽离 `claude-shared` / `synapse-tool-router` 并统一升级内置 SDK 至 `0.3.33x`；
  - 落地 `@synapse/shared/chat-contracts` + `@synapse/chat-client`（`ShellStream` / `ThreadDetail` / `unknown-event` / `synchronized` / 150ms 探针竞速 Supervisor）；
  - 落地 `core.chat` 全套本地高稳定底座（`ProviderCommitBatch`、`LiveStreamBudget`、`ProjectionMaintenance`、30s 让渡 Outbox、`fd3`/`fd4` 进程组、隐藏 Git Ref 快照、IdleCompaction、UsageLimitRecovery）与桌面端三栏 UI + 7 项外围体验；
  - 老 `agent` 更名「旧版对话」并通过全套回归与 `check:packaged-asar`。
- **Phase 2（远程四端互通：Web / 微信小程序 / iOS）**：
  - `server/src/chat-relay/` 接入固定域名 WSS 盲转发、账号鉴权、`environmentId` 多电脑目录、48 KiB 分片与推送通知；
  - Web 与微信小程序直接导入 `@synapse/chat-client` 仅写薄平台适配器与 UI；iOS Swift 照同一契约接入。
- **Phase 3（V1.1 扩展：Git Worktree 并行 + 可选独立保活 Daemon）**：
  - 启用预留的 `workspaceMode: "worktree"` 实现同仓库多对话并行；
  - 按需将 `core.chat` 无痛整体移入独立常驻本地子进程（`synapse-agentd`），协议零变动实现桌面更新/崩溃不中断长任务。
