# Synapse「对话」（`chat`）面向未来 Phase 1 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在完全保留既有 `agent`（「旧版对话」）代码、数据与功能的前提下，交付对标 T3 Code 架构、本地稳定性防线与全量 Claude Code 能力的独立系统应用「对话」（`chat`），并一次性落好供 **Desktop / Web / 微信小程序 / iOS** 四端共用的协议契约（`@synapse/shared/chat-contracts`）与无头客户端内核（`@synapse/chat-client`）。

**Architecture:** 共享层提供双产物 ESM/CJS 契约（`ShellStream` + `ThreadDetail` 两层订阅、`unknown-event` 向前兼容、`accept*` 能力协商、48 KiB WS 分片）与纯 TS 无头客户端内核（150ms 探针竞速重连、`synchronized` 原子追帧、3-Way 草稿合并、墙钟/偏斜校正）；电脑主进程 `core.chat` 组合 `ProviderCommitBatch`（64 条/1 MiB/3 级优先级/100ms 让路/Savepoint）、`LiveStreamBudget`（1000 条/8 MiB 溢出断连）、`ProjectionMaintenance`（50 行在线裁剪）、`CommandOutputHub`（带外 Bash 输出）、`WireProjection` + `withLiveTextDeltas`、30s 让渡 Outbox Worker、`fd3`/`fd4` 进程组内置 Claude 引擎与隐藏 Git Ref 快照回滚。

**Tech Stack:** Electron 44, React 19, TypeScript 6, Zod, pnpm monorepo, `@anthropic-ai/claude-agent-sdk` (`0.3.33x`), `DataRepository` (atomic SQLite), `ServiceRegistry`, `IpcRegistry`, `EventBus`, shadcn/ui (Radix Nova), Vitest.

**Spec:** [`docs/superpowers/specs/2026-12-10-chat-design.md`](../specs/2026-12-10-chat-design.md)

## Global Constraints

- 新模块内部标识统一为 `chat`（System App `id`/`namespace`: `chat`、Service ID: `core.chat` / `core.chat-window`、DataRepository 前缀: `chat.*`、IPC 前缀: `app.chat.*`），显示名「对话」；老 `agent` 仅改 `app-definition.ts` 显示名为「旧版对话」，代码、ID、数据、MCP、Workflow/Automation/OpenUI/Persona 零改动。
- `chat` 严禁导入 `desktop/electron/services/agent-runtime/` 内部文件或读写 `conversations`/`agent.*` 命名空间；共享基础模块抽离至 `desktop/electron/services/claude-shared/` 与 `desktop/electron/services/synapse-tool-router/`，原路径保留显式命名重导出垫片（确保 `verify-packaged-asar.mjs` 对 `agent-runtime/claude-runtime-binary.js` 的 `"inspectPackagedClaudeRuntime"` 校验通过）。
- 仅打包唯一一份内置 Claude Code 二进制；严禁在 `chat` 中选择 `local-claude-code` Provider 或复用用户本机 CLI/订阅。
- 严格遵守 Phase 0 硬约束：无 `export default new XxxService()`、无裸 `ipcMain.handle`/`webContents.send`/`http.createServer`/`fs.writeFile`、无空 `catch {}`、无 `any`；敏感操作必须过 `PermissionGuard` + `AuditSink`；所有落盘、展示与转发经过 `desktop/src/lib/agent-redaction.ts` 脱敏。
- `DataRepository` SQLite 约束：`maxRecordBytes <= 256 KiB`、`queryRange` 每页 `limit <= 101`、`validate({}) === false`；`EventBus` 有序 `chat` 事件强制使用 `{ backpressure: "block", orderingKey: \`chat:${threadId}\`, maxQueueSize: 500 }`。
- UI 严禁自定义字面色、渐变、glow、卡片套卡片；桌面文字按钮默认标准尺寸；菜单沿用共享组件默认尺寸；编码前须先读 `.claude/rules/design.md`、`.claude/rules/ui-rules.md`、`desktop/components.json`、`desktop/src/styles/globals.css`。

## Review Focus

1. **慢消费者 OOM 与并发提交乱序丢帧**：一个卡死的 Web/小程序订阅端若无 `LiveStreamBudget`（1000 条 / 8 MiB 硬顶 + 立即断连）会撑爆电脑主进程内存；两个线程并发提交若无 `publishLane` 或误用 `EventBus` 默认 `coalesce` 会让客户端永久丢帧（由 Task 7 & Task 8 测试锁定）。
2. **跨端版本漂移 & 移动/小程序静默断连**：老版小程序/iOS 收到新版电脑的未知事件类型时，若不走 `stream.unknown` 并推进 `lastSeq` 会陷入无限重连崩溃；移动/小程序切回前台遇到死 TCP 连接若不跑 150ms 探针竞速替换会干等 15s 超时（由 Task 2 & Task 3 测试锁定）。
3. **`ExitPlanMode` 拒绝后卡死在 Plan 模式 & 缓存倒计时虚高**：deny `ExitPlanMode` 后活进程仍停在 `plan` 模式，下一轮批准实施必须先 `setPermissionMode(openedPermissionMode)`；Prompt Cache TTL 若锚定响应结束而非 `message_start` 请求时间会导致空闲自动压缩错过热缓存窗口（由 Task 5 测试锁定）。
4. **回合结束与异步 Checkpoint 竞态 + 共享目录回滚误伤 + 重启幽灵回合**：回合结束后若无 `waiting_checkpoint` 屏障，下一轮发消息会污染快照；同一 `cwd` 有其他活跃线程时必须拒绝文件回滚；重启时 `process_bound` Outbox 行必须标 `cancelled` 绝不重放，但 `plan_review` 必须保持 `pending`（由 Task 4、Task 6 & Task 8 测试锁定）。
5. **孤儿进程逃逸 & 路径越界写入**：主进程异常退出或 `nohup`/`setsid` 后台任务若无 `fd3`/`fd4` 生死契约 + `SYNAPSE_CHAT_CLI` 标记清道夫会残留僵尸进程；`PreToolUse` 必须在 `bypassPermissions` 下依然拦截指向 `cwd` 外的 symlink 写操作（由 Task 5 测试锁定）。

---

## File Structure Map

```text
shared/
  src/chat-contracts.ts                           # Task 2: 两层协议契约、unknown-event、accept*、48KiB WS 分片工具
  src/chat-contracts.test.ts                      # Task 2: 契约与分片单测
  src/chat-client/                                # Task 3: 四端共用无头客户端内核（Desktop/Web/小程序直用，iOS 1:1 映射）
    index.ts
    supervisor.ts                                 # 150ms 探针竞速重连、2s 黑洞检测、HTTP/WS 生命周期解耦
    shell-store.ts                                # ShellStream 3级恢复、12h 缓存校验、3s 稳态防跳动
    thread-store.ts                               # ThreadDetail 订阅/缓存分离、synchronized 原子应用、offset 自愈降级
    draft-merge.ts                                # 多窗口/多标签 3-Way 草稿合并
    clock.ts                                      # 每电脑时钟偏斜校正 + 墙钟整点对齐 tick
    __tests__/chat-client.test.ts                 # Task 3: 无头客户端全套单测
  src/custom-apps.ts & custom-apps.test.ts        # Task 2: SYSTEM_APP_IDS + DEFAULT_DOCK_APP_IDS 加入 "chat"
  scripts/build-dual-contracts.mjs & package.json # Task 2 & 3: 导出 "./chat-contracts" 与 "./chat-client"

desktop/
  package.json                                    # Task 1: 升级 @anthropic-ai/claude-agent-sdk -> 0.3.33x
  electron/services/claude-shared/                # Task 1: 抽离 claude-runtime-binary / provider-model-tier / staging-skill-overrides
  electron/services/synapse-tool-router/          # Task 1: 抽离 SynapseToolRouter 及域模块（原路径保留显式重导出垫片）
  electron/runtime/data-repo/schemas/chat.ts      # Task 4: 8 张原子 SQLite 命名空间 schema
  electron/runtime/data-repo/schemas/index.ts     # Task 4: 注册 chatSchemas 到 allSchemas
  electron/runtime/event-bus/types.ts             # Task 10: EventDomain 加入 "chat"
  electron/services/chat/
    chat-store.ts                                 # Task 4: 原子提交、幂等回执、重启 Outbox 分流
    provider-commit-batch.ts                      # Task 4: 64条/1MiB/3级优先级/30s防饥饿/100ms让路/Savepoint 批提交器
    projection-maintenance.ts                     # Task 4: 50行小批次在线裁剪与锚点保护
    chat-claude-engine.ts                         # Task 5: 内置 SDK 0.3.33x、fd3/fd4 进程组、孤儿清道夫、IdleCompaction、UsageLimitRecovery
    chat-checkpoint-service.ts                    # Task 6: 5s基线隐藏GitRef、Clean-HEAD、原子回滚+AutoMemory清理、非Git rewindFiles
    wire-projection.ts                            # Task 7: 32KiB Diff/200字思考裁剪、WeakMap缓存、on-demand getTurnItem(256KiB)
    command-output-hub.ts                         # Task 7: 带外 Bash 输出流（100ms节流/16KiB溢出切替换/64活16结束LRU）
    live-stream-budget.ts                         # Task 7: 1000条/8MiB 慢消费者硬顶与立即断连
    shell-stream.ts                               # Task 7: 列表轻流（先索引裁剪后解码、3级恢复、12字段稀疏 patch）
    thread-stream.ts                              # Task 7: 单线程详情流（withLiveTextDeltas + 镜像融合 + synchronized）
    chat-orchestrator.ts                          # Task 8: KeyedLock、publishLane、Waiting Barrier、30s让渡 Outbox Worker、3旁路
    chat-attachment-service.ts                    # Task 9: 独立 userData/chat-attachments 暂存与批次目录授权
    chat-skill-catalog.ts                         # Task 9: CC/Synapse Skills & Commands 发现
    chat-window-service.ts                        # Task 9: 单线程独立窗口（core.chat-window）
    chat-export-service.ts                        # Task 9: 桌面长图分享与结构化脱敏诊断 JSON 导出
    index.ts                                      # Task 10: ChatService 门面与生命周期管理
  electron/modules/chat/ipc.ts                    # Task 10: UI 私有 IPC（app.chat.*，显式 : IpcModule）
  electron/modules/installers/ipc.ts              # Task 9: 安装成功发射内部 system:skills.changed
  app-capabilities/skill-uninstaller/main/ipc.ts  # Task 9: 卸载成功发射内部 system:skills.changed
  electron/bootstrap/{descriptors,registry,ipc-registry}.ts # Task 10
  electron/preload.ts & scripts/build/generate-ipc.mjs & src/types/bridge.ts # Task 10
  src/main.tsx                                    # Task 11: 挂载 ?window=chat-thread 独立窗口入口
  src/modules/agent/app-definition.ts             # Task 2: 显示名改为 "旧版对话"
  src/modules/apps/{types,definitions,registry,dock}.ts & components/system-app-content.tsx # Task 2 & 11
  src/modules/chat/                               # Task 2 & 11: 消费 @synapse/chat-client 的三栏工作台 + 7 项外围 UI
```

---

### Task 1: 抽离零耦合共享底层并统一升级内置 `@anthropic-ai/claude-agent-sdk`

**Files:**
- Create: `desktop/electron/services/claude-shared/{claude-runtime-binary,provider-model-tier,staging-skill-overrides}.ts`
- Create: `desktop/electron/services/synapse-tool-router/{index,router,lexicon,mail,cloud-app,channel-app,state-sync-app}.ts`
- Modify: `desktop/electron/services/agent-runtime/{claude-runtime-binary,provider-model-tier,staging-skill-overrides,synapse-tool-router}.ts`（显式命名重导出垫片）
- Modify: `desktop/package.json:61`（升级 `@anthropic-ai/claude-agent-sdk` 至最新 `0.3.33x`）
- Test: `desktop/electron/services/claude-shared/__tests__/claude-shared.test.ts`

**Interfaces:**
- Consumes: `desktop/electron/services/fs-utils.ts`, `desktop/electron/services/editor-install-staging-name.ts`, `desktop/synapse-capabilities/shared/registry.ts`
- Produces:
  - `resolveBundledClaudeExecutable()`, `inspectPackagedClaudeRuntime()`, `createMissingPackagedClaudeRuntimeError()`
  - `resolveTierModelFromEnv(env, tier)`, `isThirdPartyAnthropicCompatibleEnv(env)`
  - `discoverStagingSkillOverrides(cwd, configRoot?, logger?)`
  - `createSynapseToolRouterServer(sdk, executor)`, `createSynapseToolRouterSurface(...)`, `parseSynapseToolRouterInvoke(input)`, `originalSynapseSdkToolName(name)`, `isSynapseToolReadOnly(name)`

- [ ] **Step 1: 写共享模块垫片兼容与端点判定测试**

```ts
// desktop/electron/services/claude-shared/__tests__/claude-shared.test.ts
import { describe, expect, it } from "vitest"
import { inspectPackagedClaudeRuntime as sharedInspect } from "../claude-runtime-binary"
import { inspectPackagedClaudeRuntime as legacyInspect } from "../../agent-runtime/claude-runtime-binary"
import { isThirdPartyAnthropicCompatibleEnv } from "../provider-model-tier"

describe("claude-shared extraction", () => {
  it("preserves exact identity through legacy agent-runtime re-export shim", () => {
    expect(legacyInspect).toBe(sharedInspect)
  })
  it("classifies official Anthropic host vs third-party Anthropic-compatible endpoints", () => {
    expect(isThirdPartyAnthropicCompatibleEnv({})).toBe(false)
    expect(isThirdPartyAnthropicCompatibleEnv({ ANTHROPIC_BASE_URL: "https://api.anthropic.com" })).toBe(false)
    expect(isThirdPartyAnthropicCompatibleEnv({ ANTHROPIC_BASE_URL: "https://dashscope.aliyuncs.com/apps/anthropic" })).toBe(true)
  })
})
```

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/claude-shared/__tests__/claude-shared.test.ts`
Expected: FAIL with missing module.

- [ ] **Step 3: 抽离共享模块、保留显式重导出垫片并升级内置 SDK 至 `0.3.33x`**
迁移文件并在 `agent-runtime/claude-runtime-binary.ts` 显式命名重导出 `inspectPackagedClaudeRuntime` 等全部符号（满足 `verify-packaged-asar.mjs:1189-1197`）；升级 `desktop/package.json` 精确版本至最新 `0.3.33x` 并 `pnpm install`，验证 `Query` 具备 `setModel`、`applyFlagSettings`、`stopTask`、`backgroundTasks`、`setMcpServers`。

- [ ] **Step 4: 跑共享测试、老 `agent-runtime` 回归测试、Typecheck 与硬约束校验**
Run:
`pnpm --filter @synapse/desktop exec vitest run electron/services/claude-shared/__tests__ electron/services/agent-runtime/__tests__ electron/modules/agent/__tests__`
`pnpm --filter @synapse/desktop run typecheck && pnpm --filter @synapse/desktop run check:hard-constraints`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/package.json pnpm-lock.yaml desktop/electron/services/claude-shared desktop/electron/services/synapse-tool-router desktop/electron/services/agent-runtime
git commit -m "refactor(chat): 抽离内置 Claude 共享底层并升级内置 Agent SDK"
```

---

### Task 2: 定义 `@synapse/shared/chat-contracts`（含向前兼容与 48 KiB 分片）并注册 `chat` System App

**Files:**
- Create: `shared/src/chat-contracts.ts`, `shared/src/chat-contracts.test.ts`
- Modify: `shared/scripts/build-dual-contracts.mjs:4`, `shared/package.json`
- Modify: `shared/src/custom-apps.ts:3-41`, `shared/src/custom-apps.test.ts:34-45`
- Create: `desktop/src/modules/chat/{app-definition.ts,app-manifest.ts,index.tsx}` & `desktop/src/modules/chat/assets/icon.png`
- Modify: `desktop/src/modules/agent/app-definition.ts:7-8`（显示名改为 `"旧版对话"`）
- Modify: `desktop/src/modules/apps/{types,definitions,registry,dock}.ts`, `desktop/src/modules/apps/components/system-app-content.tsx`
- Modify: `desktop/src/modules/apps/__tests__/{registry.test.ts,dock.test.ts,app-launcher.test.tsx}`

**Interfaces:**
- Consumes: `zod`
- Produces: `@synapse/shared/chat-contracts` 导出：
  - `ChatEnvironmentDescriptor`（含 `environmentId`, `alwaysOn?: boolean`, `capabilities: Record<string, boolean>`）
  - `ChatShellSubscribeInput` / `ChatShellStreamFrame`（`shell.snapshot` / `shell.patched` / `shell.event` / `shell.cursor` / `shell.synchronized`）
  - `ChatThreadSubscribeInput`（含 `acceptTextDeltas`, `acceptCompactItemBodies`, `acceptBoundedSnapshot` 等 `accept*` 选项）/ `ChatThreadStreamFrame`（`stream.snapshot` / `stream.event` / `stream.text_delta` / `stream.synchronized` / `stream.unknown`）
  - `decodeChatThreadStreamFrame(raw)`（未知事件类型解码为 `stream.unknown` 并保留 `seq`，已知类型畸形仍严格报错）
  - `splitSocketFrameParts(frame: string, maxBytes?: number)` & `SocketFramePartReassembler`（默认 `48 KiB`，不劈开 UTF-16 代理对）
  - 全部 Command（强制 `clientRequestId`）、`ChatPendingInteraction`、`ChatCheckpointSummary`、`ChatContextUsage`、`ChatConfigApplyResult`、`ChatDraftRecord`、`ChatAttachmentSummary`。

- [ ] **Step 1: 写 `shared/src/chat-contracts.test.ts`（锁定 Review Focus #2 向前兼容与分片安全）**

```ts
// shared/src/chat-contracts.test.ts
import { describe, expect, it } from "vitest"
import {
  chatSendTurnCommandSchema, decodeChatThreadStreamFrame,
  splitSocketFrameParts, SocketFramePartReassembler,
} from "./chat-contracts"

describe("chat-contracts", () => {
  it("rejects empty clientRequestId on write commands", () => {
    expect(chatSendTurnCommandSchema.safeParse({ threadId: "t1", clientRequestId: "", text: "hi" }).success).toBe(false)
  })
  it("decodes unknown future event types into stream.unknown preserving seq while rejecting malformed known events", () => {
    const unknown = decodeChatThreadStreamFrame({ kind: "stream.event", threadId: "t1", seq: 99, event: { type: "future.v9", foo: 1 } })
    expect(unknown).toEqual({ kind: "stream.unknown", threadId: "t1", seq: 99, eventType: "future.v9" })
    expect(() => decodeChatThreadStreamFrame({ kind: "stream.event", threadId: "t1", seq: 100, event: { type: "turn.started" } })).toThrow()
  })
  it("splits >48KiB frames without breaking UTF-16 surrogate pairs and reassembles losslessly", () => {
    const payload = "😀".repeat(20_000)
    const parts = splitSocketFrameParts(payload, 48 * 1024)
    expect(parts.length).toBeGreaterThan(1)
    const reassembler = new SocketFramePartReassembler()
    let rebuilt: string | null = null
    for (const part of parts) rebuilt = reassembler.push(part)
    expect(rebuilt).toBe(payload)
  })
})
```

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/shared exec vitest run src/chat-contracts.test.ts`
Expected: FAIL with missing `./chat-contracts`.

- [ ] **Step 3: 实现 `chat-contracts.ts`、配置双产物输出、注册 `"chat"` System App 并更名老 `agent`**
在 `shared/src/custom-apps.ts` 加入 `"chat"` 至 `SYSTEM_APP_IDS` 与 `DEFAULT_DOCK_APP_IDS`（排 `"agent"` 前）；创建极简占位 `ChatModule` 并完成 `definitions.ts`/`registry.ts`/`system-app-content.tsx`/`dock.ts`（`add-chat-v1`）接线；将 `agent/app-definition.ts` 显示名改为 `"旧版对话"`；同步更新 `custom-apps.test.ts`、`registry.test.ts`、`dock.test.ts`、`app-launcher.test.tsx`。

- [ ] **Step 4: 构建 `@synapse/shared` 并运行测试**
Run:
`pnpm --filter @synapse/shared run build && pnpm --filter @synapse/shared run test`
`pnpm --filter @synapse/desktop exec vitest run src/modules/apps/__tests__`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add shared/ desktop/src/modules/chat desktop/src/modules/agent/app-definition.ts desktop/src/modules/apps
git commit -m "feat(chat): 定义四端共享协议契约并注册独立 chat 系统应用"
```

---

### Task 3: 实现 `@synapse/chat-client` 跨端无头客户端内核（Desktop / Web / 微信小程序共用）

**Files:**
- Create: `shared/src/chat-client/{index,supervisor,shell-store,thread-store,draft-merge,clock}.ts`
- Create: `shared/src/chat-client/__tests__/chat-client.test.ts`
- Modify: `shared/scripts/build-dual-contracts.mjs` & `shared/package.json`（导出 `"./chat-client"`）

**Interfaces:**
- Consumes: `@synapse/shared/chat-contracts`
- Produces: `@synapse/chat-client` 纯 TS（零 Node/Electron/DOM 硬依赖）无头运行时：
  - `createEnvironmentSupervisor(adapters: { transport, auth, lifecycle, clock })`：单一重试所有者（指数退避 `1s→300s`、稳定 `30s` 重置、首断 `250ms` 快重试）；移动/小程序前台唤醒 **150ms 探针竞速替换**（先发 3 次间隔 300ms HTTP 探测冲掉死连接池，探针胜出免重订阅）；1s 未答复黑洞检测；`onHide` 同步无定时器刷出；HTTP Token 刷新失败绝不撕毁健康 WS；支持 `alwaysOn: false` 笔记本休眠静默。
  - `createChatShellStore(deps)`：管理 `ShellStream` 列表投影、12h 缓存校验、`3s` 多环境稳态批显（含未决审批/问答立刻释放）、`30s` 同步看门狗。
  - `createChatThreadStore(deps)`：解耦活跃订阅（unmount 立即退订）与内存 `resumeCache`；缓存追帧至 `stream.synchronized` 后单次原子提交 `(state, lastSeq)`；`attemptId` 过滤陈旧帧；`stream.unknown` 跳过但推进 `lastSeq`；`text-delta` 校验 `offset` 失配 2 次自动降级关闭 `acceptTextDeltas`；仅空闲且未展开旧历史时写持久化缓存。
  - `mergeChatDraftStates(base, local, remote)`（多窗口 3-Way 合并）与 `createWallAlignedClock` + `EnvironmentClockSkew`（整点墙钟对齐 tick + RTT 无偏时钟校正）。

- [ ] **Step 1: 写 `shared/src/chat-client/__tests__/chat-client.test.ts`（锁定 Review Focus #2）**
测试覆盖：
1. 150ms 探针竞速：(a) 原 WS 在 80ms 内答复 `probe` 时取消替代连接且不触发重新订阅；(b) 原 WS 静默无响应时 150ms 后拉起替代连接并无感切换、不闪断开态。
2. HTTP auth 刷新失败不影响健康 WS；`onHide` 同步触发草稿刷出（不等待 `setTimeout`）。
3. `createChatThreadStore` 在收到 `stream.synchronized` 前不触发中间渲染；`stream.unknown` 推进 `lastSeq`；`text-delta` `offset` 失配第 1 次强制 Snapshot 重同步，第 2 次自动置 `acceptTextDeltas = false`。
4. `mergeChatDraftStates` 在窗口 A 修改线程 1、窗口 B 修改线程 2 时保留双方改动不互相覆盖；`EnvironmentClockSkew` 忽略对称 RTT 噪声。

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/shared exec vitest run src/chat-client/__tests__/chat-client.test.ts`
Expected: FAIL with missing `chat-client`.

- [ ] **Step 3: 实现 `shared/src/chat-client/*` 并配置 `"./chat-client"` 双产物导出**
确保零 `window`/`process`/`fs` 顶层引用，以便 Electron Renderer、浏览器、微信小程序均可直接导入运行。

- [ ] **Step 4: 构建 `@synapse/shared` 并运行测试**
Run: `pnpm --filter @synapse/shared run build && pnpm --filter @synapse/shared run typecheck && pnpm --filter @synapse/shared run test`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add shared/
git commit -m "feat(chat): 新增面向四端共用的无头客户端内核 @synapse/chat-client"
```

---

### Task 4: 实现 `DataRepository` 8 张原子 SQLite 表、`chat-store.ts`、`ProviderCommitBatch` 与 50 行在线裁剪

**Files:**
- Create: `desktop/electron/runtime/data-repo/schemas/chat.ts`
- Modify: `desktop/electron/runtime/data-repo/schemas/index.ts`, `desktop/electron/runtime/data-repo/__tests__/schemas.test.ts`
- Create: `desktop/electron/services/chat/{chat-store,provider-commit-batch,projection-maintenance}.ts`
- Test: `desktop/electron/services/chat/__tests__/chat-store.test.ts`

**Interfaces:**
- Consumes: `DataRepository`, `AtomicBatchRequest`, `@synapse/shared/chat-contracts`
- Produces:
  - `chatSchemas`（8 张原子 SQLite 表，全部 `maxRecordBytes <= 256 KiB`、`validate({}) === false`）
  - `ChatStore`: `createThread`, `getThread`, `listThreadsIndex`（轻索引查询，读完即关事务）, `commitCommandBatch`（幂等校验 + 事件追加 + 投影更新 + Outbox 入队）, `readReplayWindow(threadId, afterSeq, { maxEvents: 128, maxBytes: 1_048_576 })`（分页 `queryRange` 每页 `<= 101`）, `reconcileOutboxAfterRestart()`（`process_bound` → `cancelled` + `live` 弹窗 → `expired`、`plan_review` 保留 `pending`、`replay_safe` → `pending`）
  - `ProviderCommitBatch`: 合并高频实体快照（`MAX_EVENTS = 64`, `MAX_BYTES = 1 MiB`, `MAX_QUEUED = 256`）、3 级优先级通道（viewed > main > subagent + `30s` 防饥饿提权）、交互 `barrier(threadIds)` `100ms` 切段让路、每单元故障隔离
  - `ProjectionMaintenance`: 先推 `prunedThroughSeq` 水位再按 `50` 行小批次 + `yield` 裁剪旧事件，保留 `thread.created` / `running` / `MAX(seq)` / 引用锚点。

- [ ] **Step 1: 写 `chat-store.test.ts`（锁定 Review Focus #4 与批提交/裁剪不变量）**
覆盖：(1) 同线程 `clientRequestId` 幂等重放 & 跨线程冲突报错；(2) `readReplayWindow` 触发 128 条 / 1 MiB / `prunedThroughSeq` 切换 Snapshot；(3) `reconcileOutboxAfterRestart` 取消 `process_bound`、重排队 `replay_safe`、保留 `plan_review`；(4) `ProviderCommitBatch` 合并同实体覆盖帧、30s 防饥饿提权、100ms 交互让路、单条失败不回滚同批其他线程；(5) `ProjectionMaintenance` 按 50 行裁剪且绝不删锚点行。

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-store.test.ts electron/runtime/data-repo/__tests__/schemas.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 `schemas/chat.ts`、`chat-store.ts`、`provider-commit-batch.ts`、`projection-maintenance.ts`**
将 8 个命名空间注册至 `schemas/index.ts` 与 `schemas.test.ts`。

- [ ] **Step 4: 运行测试验证全绿**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-store.test.ts electron/runtime/data-repo/__tests__/schemas.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/electron/runtime/data-repo desktop/electron/services/chat/chat-store.ts desktop/electron/services/chat/provider-commit-batch.ts desktop/electron/services/chat/projection-maintenance.ts desktop/electron/services/chat/__tests__/chat-store.test.ts
git commit -m "feat(chat): 实现原子 SQLite 存储、批提交隔离器与 50 行在线历史裁剪"
```

---

### Task 5: 实现 `chat-claude-engine.ts`（内置 SDK `0.3.33x`、`fd3`/`fd4` 进程组、全量控制面与 T3 巧思）

**Files:**
- Create: `desktop/electron/services/chat/chat-claude-engine.ts`
- Create: `desktop/electron/services/chat/claude-process-supervisor.ts`（POSIX `fd3`/`fd4` 进程组包装 + 单一 1Hz `SYNAPSE_CHAT_CLI` 孤儿清道夫 + Windows 进程树清理）
- Create: `desktop/electron/services/chat/idle-compaction-and-limits.ts`（`>= 200K` 缓存过期前 2m 自动 `/compact` + `usage_limit` 零 CPU `DueHint` 恢复调度）
- Test: `desktop/electron/services/chat/__tests__/chat-claude-engine.test.ts`

**Interfaces:**
- Consumes: `claude-shared/*`, `synapse-tool-router`, `ProviderService.buildEnv`, `ProcessEnvironmentService`, `desktop/src/lib/agent-redaction.ts`, `getMcpServerUrl()`, `PermissionGuard`, `AuditSink`
- Produces:
  - `ChatClaudeEngine`: `openOrReuseSession`, `sendTurn`, `steerTurn`, `interruptTurn`, `forceStopProcessGroup`, `stopTask`, `applyConfig`, `respondLiveInteraction`, `closeIdleSession`, `disposeAll`
  - `ClaudeProcessSupervisor`: `spawnWithDeathPact`, `reapDescendants(marker)`
  - `IdleCompactionPlanner` & `UsageLimitRecoveryScheduler`

- [ ] **Step 1: 写 `chat-claude-engine.test.ts`（锁定 Review Focus #3、#5 全部细节）**
通过 mock `queryFactory` 验证：
1. 拒绝 `local-claude-code`；剥离父进程污染变量；`settings.env` 含 `ANTHROPIC_*` + `ENABLE_TOOL_SEARCH: "true"` 且零内部 token；`resume` 设 `MCP_CONNECTION_NONBLOCKING: "0"` 与 `CLAUDE_CODE_ENTRYPOINT: "synapse-chat"`。
2. 官方端点在 `initializationResult()` 后经 stdin `setMcpServers()` 注入 loopback `/mcp`；第三方端点直接用 `createSynapseToolRouterServer` 且保留 `0.3.33x` 全量 `Query` 方法。
3. **Review Focus #3**：(a) `ExitPlanMode` 捕获后立即 `deny`，下一轮批准复用活进程时必先调 `query.setPermissionMode(openedPermissionMode)`；(b) 主上下文从 `usage.iterations.findLast(type === "message")` 零 RPC 计算，Prompt Cache TTL 锚定 `message_start` 请求时间戳；(c) `>= 200K` 空闲线程在 `expiresAt - 2m` 触发幂等 `/compact`（有未决审批/已压缩则跳过）；(d) `429/rate_limit_event` 识别为 `usage_limit_held` + `resetAt`。
4. **Review Focus #5**：(a) `bypassPermissions` 下 `PreToolUse` 拒绝指向 `cwd` 外的 symlink `Write`/`Edit`；(b) `canUseTool` 自动拦截 ANSI 危险 `rm` 并拒绝空答案 `AskUserQuestion`；(c) `fd3`/`fd4` 包装在 `fd4` 写入前门闩阻塞，进程退出后清道夫扫杀带 `SYNAPSE_CHAT_CLI` 标记的逃逸子进程。
5. **Steer & 续聊清理**：按前景根子 Agent 调 `backgroundTasks(toolUseId)`（5s 预算）、拒绝 `/skill` steer、仅以 `command_lifecycle: started` 或回显 `uuid` 确认、`heldResult` 兜底；`resumeSessionAt` 剥离尾部 `[Request interrupted by user]`、`isQueuedCommand` 与 `<synthetic>`；关 `fastMode` 传 `null`；Hook 内后续控制走 `setImmediate`。

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-claude-engine.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 `claude-process-supervisor.ts`、`idle-compaction-and-limits.ts` 与 `chat-claude-engine.ts`**
遵循 `check:hard-constraints`（无空 `catch`、无 `any`、敏感子进程创建经 `PermissionGuard`/`AuditSink`）。

- [ ] **Step 4: 运行测试验证全绿**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-claude-engine.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/electron/services/chat/chat-claude-engine.ts desktop/electron/services/chat/claude-process-supervisor.ts desktop/electron/services/chat/idle-compaction-and-limits.ts desktop/electron/services/chat/__tests__/chat-claude-engine.test.ts
git commit -m "feat(chat): 实现内置 Claude Code 长驻引擎、fd3/fd4 进程监督与空闲压缩"
```

---

### Task 6: 实现 `chat-checkpoint-service.ts`（5s 基线隐藏 Git Ref 快照、原子回滚与 Auto-Memory 清理）

**Files:**
- Create: `desktop/electron/services/chat/chat-checkpoint-service.ts`
- Create: `desktop/electron/services/chat/claude-auto-memory-rollback.ts`
- Test: `desktop/electron/services/chat/__tests__/chat-checkpoint-service.test.ts`

**Interfaces:**
- Consumes: `GitClientCommandRunner` (`git.command-runner`), `PermissionGuard`, `AuditSink`, `ChatStore`
- Produces:
  - `ChatCheckpointService`: `captureBaseline`（5s 预算 + 2 次连续超时熔断 + Clean-HEAD 快速路径）、`capturePostTurn`（异步无 5s 硬切、隔离 `GIT_INDEX_FILE`/`GIT_OBJECT_DIRECTORY`/`GIT_QUARANTINE_PATH`/`lfs.storage`、排除嵌套仓库 `:(exclude,literal)`、过滤 `git pull`/`rebase` 非 Agent 文件）、`getCheckpointDiff`、`prepareRewind`、`confirmRewind`（共享目录守卫 → 先回退对话 + `rollbackClaudeAutoMemory` → `pre-rewind` 备份 → macOS 二次 `git restore` + 最多 4 轮 `git clean -fd` → 失败从 `pre-rewind` 自动还原；非 Git 兜底 `rewindFiles`）。

- [ ] **Step 1: 写 `chat-checkpoint-service.test.ts`（真实临时 Git 仓库 + 非 Git 目录，锁定 Review Focus #4）**
验证：Clean-HEAD 零暂存、含 `Bash` 改动的隐藏 Ref 捕获且用户分支/`git log` 零污染、嵌套 `.git` 排除、连续 2 次基线超时熔断、共享目录存在活跃线程时拒绝回滚、`confirmRewind` 先回调 `onRollbackConversation` + 清理 `~/.claude/projects/*/memory`（跳过被其他会话改过的文件）再恢复工作区、`.gitignore` 变更后多轮 `git clean -fd`、恢复失败自动回退 `pre-rewind`、非 Git 走 `sdk-rewind`。

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-checkpoint-service.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 `claude-auto-memory-rollback.ts` 与 `chat-checkpoint-service.ts`**
全部 Git 命令通过 `gitCommandRunner.run({ gitIndexFile, timeoutMs, env })` 执行并过 `PermissionGuard`/`AuditSink`。

- [ ] **Step 4: 运行测试验证全绿**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-checkpoint-service.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/electron/services/chat/chat-checkpoint-service.ts desktop/electron/services/chat/claude-auto-memory-rollback.ts desktop/electron/services/chat/__tests__/chat-checkpoint-service.test.ts
git commit -m "feat(chat): 实现隐藏 Git Ref 检查点、Auto-Memory 回滚与非 Git 兜底"
```

---

### Task 7: 实现两层流式传输、带外命令输出与慢消费者防护（`WireProjection` / `CommandOutputHub` / `LiveStreamBudget` / `ShellStream` / `ThreadStream`）

**Files:**
- Create: `desktop/electron/services/chat/wire-projection.ts`
- Create: `desktop/electron/services/chat/command-output-hub.ts`
- Create: `desktop/electron/services/chat/live-stream-budget.ts`
- Create: `desktop/electron/services/chat/shell-stream.ts`
- Create: `desktop/electron/services/chat/thread-stream.ts`
- Test: `desktop/electron/services/chat/__tests__/chat-streaming.test.ts`

**Interfaces:**
- Consumes: `ChatStore`, `@synapse/shared/chat-contracts`, `desktop/src/lib/agent-redaction.ts`
- Produces:
  - `projectEventForWire(event, options)`（Diff 上限 `32 KiB`、思考 200 字 Grapheme 预览、检查点文件 200 项上限、`WeakMap` 复用）& `hydrateTurnItemOnDemand(threadId, itemId)`（上限 `256 KiB` 流式 UTF-8）
  - `CommandOutputHub`: `pushChunk(commandId, chunk)`, `markFinished(commandId)`, `subscribe(commandId, onFrame)`（100ms 节流、16 KiB 溢出切替换、64 活 / 16 结束 LRU）
  - `LiveStreamBudget`: `1_000` 条 / `8 MiB` 硬顶（`WeakMap` 共享字节计算）、溢出立刻断连释放内存
  - `ShellStream`: 先读索引裁剪再关事务解码、3 级恢复（0差量 / `<=1000`条且`<=8MiB` / 变更行 / 全量）、`<=12` 字段稀疏 `shell.patched`、5s 节流 `updatedAt` 抖动
  - `ThreadStream`: 先挂实时订阅再读 `highWater`、每订阅者 `withLiveTextDeltas`（32 项 LRU + 镜像融合）、`stream.synchronized` 收尾。

- [ ] **Step 1: 写 `chat-streaming.test.ts`（锁定 Review Focus #1 慢消费者 OOM 免疫与流瘦身）**
覆盖：
1. `LiveStreamBudget` 在积压达 1001 条或 > 8 MiB 时立即中断慢订阅者并释放队列内存，不影响健康订阅者。
2. `ShellStream` 省略超过 25 条的旧归档线程并返回 `olderSettledCount`，只变更 2 个字段时发 `shell.patched`，纯 `updatedAt` 5s 内不重复推。
3. `ThreadStream` `withLiveTextDeltas` 将相邻 `message.updated` 与镜像 item 融合为单帧 `stream.text_delta`（带精确 `offset`），追帧结束后必发 `stream.synchronized`。
4. `CommandOutputHub` 不落库，16 KiB 溢出自动切 `replace` 模式；`hydrateTurnItemOnDemand` 在 256 KiB 边界绝不劈开中文 UTF-8 字节。

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-streaming.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现上述 5 个流式传输模块**
全量走 `agent-redaction.ts` 脱敏，零 `any`。

- [ ] **Step 4: 运行测试验证全绿**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-streaming.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/electron/services/chat/wire-projection.ts desktop/electron/services/chat/command-output-hub.ts desktop/electron/services/chat/live-stream-budget.ts desktop/electron/services/chat/shell-stream.ts desktop/electron/services/chat/thread-stream.ts desktop/electron/services/chat/__tests__/chat-streaming.test.ts
git commit -m "feat(chat): 实现两层订阅流、带外命令输出与慢消费者背压防护"
```

---

### Task 8: 实现 `chat-orchestrator.ts`（`KeyedLock`、`publishLane`、Waiting Barrier 与 30s 让渡 Outbox Worker）

**Files:**
- Create: `desktop/electron/services/chat/chat-orchestrator.ts`
- Test: `desktop/electron/services/chat/__tests__/chat-orchestrator.test.ts`

**Interfaces:**
- Consumes: `ChatStore`, `ProviderCommitBatch`, `ProjectionMaintenance`, `ChatClaudeEngine`, `ChatCheckpointService`, `ShellStream`, `ThreadStream`, `CommandOutputHub`, `EventBus`
- Produces:
  - `ChatOrchestrator`: 线程 CRUD（全局删除锁先于线程锁）、`subscribeShell`、`subscribeThread`（回合中重连合并内存 50ms 缓冲）、`subscribeCommandOutput`、`getTurnItem`、`sendTurn`、`steerTurn`、`interruptTurn`、`forceStopTurn`、`stopTask`、`updateConfig`、`respondInteraction`、`prepareRewind`、`confirmRewind`、`onSkillsChanged`、`start`（重启恢复 + 启动 Outbox Worker 与后台 50 行裁剪）/ `stop`。

- [ ] **Step 1: 写 `chat-orchestrator.test.ts`（锁定 Review Focus #1、#4）**
覆盖：
1. **Review Focus #1**：两线程并发提交 20 个事件，验证 `publishLane` + `EventBus` `{ backpressure: "block", orderingKey: \`chat:${threadId}\`, maxQueueSize: 500 }` 严格按单调 `seq` 交付且零丢帧。
2. **Review Focus #4（Waiting Barrier + Outbox 30s 让渡 + 3 旁路）**：回合结束立即置 `completed` 冻结耗时并进入 `waiting_checkpoint` 屏障，后续发送与文件回滚自动排队直到 `checkpoint.capture` 提交；模拟某线程 Outbox 卡住 30s 时 Worker 让出槽位服务其他线程；`interrupt` 越过阻塞的 `steer`；`title.generate` 不占满全部槽位；重启恢复只重排队 `replay_safe`、取消 `process_bound`。
3. 回合中重连 `subscribeThread` 快照包含内存 50ms 流式缓冲；`onSkillsChanged` 仅关闭空闲线程的 `query()`。

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-orchestrator.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 `desktop/electron/services/chat/chat-orchestrator.ts`**
串接全部底层模块并绑定 `IdleCompactionPlanner` 与 `UsageLimitRecoveryScheduler`。

- [ ] **Step 4: 运行测试验证全绿**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-orchestrator.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/electron/services/chat/chat-orchestrator.ts desktop/electron/services/chat/__tests__/chat-orchestrator.test.ts
git commit -m "feat(chat): 实现事件编排器、publishLane、等待屏障与 30s 让渡 Outbox Worker"
```

---

### Task 9: 实现 7 项桌面外围主进程服务与 Skill 热刷新通知

**Files:**
- Create: `desktop/electron/services/chat/{chat-attachment-service,chat-skill-catalog,chat-window-service,chat-export-service}.ts`
- Modify: `desktop/electron/modules/installers/ipc.ts`（安装成功发射内部 `system:skills.changed`）
- Modify: `desktop/app-capabilities/skill-uninstaller/main/ipc.ts`（卸载成功发射内部 `system:skills.changed`）
- Test: `desktop/electron/services/chat/__tests__/chat-peripheral-services.test.ts`

**Interfaces:**
- Consumes: `DataRepository` (`chat.attachments`), `claude-shared/staging-skill-overrides`, `createDetachedViewWindowService`, `WindowManager`, `RendererHealthService`, `PermissionGuard`, `AuditSink`, `desktop/src/lib/agent-redaction.ts`, `EventBus`
- Produces:
  - `ChatAttachmentService`（独立 `userData/chat-attachments/`，配额原子回滚，仅文件夹授予精确 `additionalDirectories`，绝不暴露绝对路径/原始字节给 Renderer）
  - `ChatSkillCatalog`（扫描 `CC/Synapse` `~/.claude/skills`、`{cwd}/.claude/skills`、`.claude/commands` 与插件，过滤 `.synapse-install-dir-*`）
  - `ChatWindowService`（`core.chat-window`，`?window=chat-thread&threadId=<id>` 接入 `WindowManager` 与 `RendererHealthService`）
  - `ChatExportService`（受控长图分享 PNG 剪贴板/保存 + 先结构化脱敏再序列化诊断 JSON）

- [ ] **Step 1: 写 `chat-peripheral-services.test.ts`**
覆盖附件配额回滚与路径隔离、`CC/Synapse` Skill 发现过滤暂存目录、诊断 JSON canary 脱敏可解析、以及安装/卸载 Skill 发射 `system:skills.changed`。

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-peripheral-services.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 4 个外围服务并在 `installers/ipc.ts`、`skill-uninstaller/main/ipc.ts` 补发内部事件**

- [ ] **Step 4: 运行测试验证全绿**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-peripheral-services.test.ts electron/modules/installers/__tests__/ipc.test.ts app-capabilities/skill-uninstaller/main/__tests__/ipc.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/electron/services/chat desktop/electron/modules/installers/ipc.ts desktop/app-capabilities/skill-uninstaller/main/ipc.ts
git commit -m "feat(chat): 实现附件暂存、Skill 热刷新、独立窗口与脱敏导出服务"
```

---

### Task 10: 完成 `core.chat` 装配、私有 IPC（`app.chat.*`）、`EventBus` 域、Preload 与代码生成

**Files:**
- Create: `desktop/electron/services/chat/index.ts`, `desktop/electron/modules/chat/ipc.ts`（显式 `export const chatIpcModule: IpcModule = { ... }`）
- Modify: `desktop/electron/runtime/event-bus/types.ts:6-21`（`EventDomain` 加入 `"chat"`）
- Modify: `desktop/electron/runtime/ipc/electron-adapter.ts:40-43`（长图导出 channel 加入 `IMAGE_INPUT_CHANNELS`）
- Modify: `desktop/electron/bootstrap/{descriptors,registry,ipc-registry}.ts`
- Modify: `desktop/scripts/build/generate-ipc.mjs:42-83`, `desktop/electron/preload.ts`, `desktop/src/types/bridge.ts`
- Generated: `desktop/electron/generated/ipc-channels.generated.ts`
- Test: `desktop/electron/modules/chat/__tests__/ipc.test.ts`

**Interfaces:**
- Consumes: Tasks 2–9 全部服务 + `core.agent-mcp-settings`, `core.agent-reference-actions`, `git.{status,commit,change-selection}-service`
- Produces: 规范 UI 私有 IPC（`app.chat.*`，零公开 MCP 注册）与 `window.synapse.chat` 完整 Bridge（`shell`, `thread`, `turn`, `task`, `commandOutput`, `config`, `draft`, `interaction`, `checkpoint`, `attachment`, `skill`, `mcp`, `git`, `export`, `window`, `reference`, `onEvent`）。

- [ ] **Step 1: 写 `desktop/electron/modules/chat/__tests__/ipc.test.ts`**
覆盖所有 handler Zod 校验、服务委托、`onEvent` 通道映射、以及验证 `chat` 未进入公开 MCP catalog。

- [ ] **Step 2: 实现门面与 IPC 模块并完成 Bootstrap / Preload / Bridge 接线**
`coreChatDescriptor.start()` 订阅 `system:skills.changed` 并运行重启恢复；`coreChatDescriptor.stop()` 清理全部活进程组（接入 `before-quit.ts` `stopAll(15_000)`）。

- [ ] **Step 3: 生成 IPC 通道并运行门禁测试**
Run:
`pnpm --filter @synapse/desktop run generate:ipc`
`pnpm --filter @synapse/desktop run check:ipc-codegen`
`pnpm --filter @synapse/desktop run check:hard-constraints`
`pnpm --filter @synapse/desktop exec vitest run electron/modules/chat/__tests__/ipc.test.ts electron/__tests__/preload.test.ts electron/bootstrap/__tests__/registry.test.ts`
Expected: PASS。

- [ ] **Step 4: 提交**
```bash
git add desktop/electron/services/chat/index.ts desktop/electron/modules/chat desktop/electron/runtime desktop/electron/bootstrap desktop/electron/preload.ts desktop/electron/generated/ipc-channels.generated.ts desktop/scripts/build/generate-ipc.mjs desktop/src/types/bridge.ts
git commit -m "feat(chat): 完成 core.chat 装配、私有 IPC、EventBus 与 Preload 接线"
```

---

### Task 11: 实现桌面端三栏工作台与全部 7 项外围 UI（直接复用 `@synapse/chat-client`）

**Files:**
- Create: `desktop/src/modules/chat/adapters/desktop-chat-adapter.ts`（实现 `@synapse/chat-client` 的桌面 IPC/EventBus 适配器）
- Create: `desktop/src/modules/chat/components/{chat-sidebar,chat-timeline,chat-interaction-cards,chat-composer,chat-checkpoint-drawer,chat-slash-and-tools-menus,chat-attachment-strip,chat-share-export-menu}.tsx`
- Create: `desktop/src/modules/chat/chat-thread-window-app.tsx`
- Modify: `desktop/src/modules/chat/index.tsx`, `desktop/src/main.tsx:108-129`（挂载 `?window=chat-thread`）
- Test: `desktop/src/modules/chat/__tests__/chat-workspace.test.tsx`, `desktop/src/modules/chat/__tests__/chat-peripherals-ui.test.tsx`

**Interfaces:**
- Consumes: `@synapse/chat-client`, `window.synapse.chat.*`, `window.synapse.quickInput`, `window.synapse.knowledgeBase`, `desktop/src/components/ui/*`
- Produces: 桌面端「对话」完整三栏工作台 + 7 项桌面实用外围体验 + 单线程独立弹出窗口。

- [ ] **Step 1: 阅读 UI 规则并写 `chat-workspace.test.tsx` 与 `chat-peripherals-ui.test.tsx`**
先读 `.claude/rules/design.md`、`.claude/rules/ui-rules.md`、`desktop/components.json`、`desktop/src/styles/globals.css`。测试覆盖：
1. 三栏消费 `@synapse/chat-client`（`ShellStream` 列表 + `ThreadDetail` 追帧至 `synchronized` 一次渲染 + 展开命令才订阅 `CommandOutputHub`）。
2. `AskUserQuestion` 全题校验禁用未填提交、Plan 审阅卡片批准触发新回合、Steer 排队/已读状态、优雅停止与超时强停、墙钟对齐 Prompt Cache / 限流倒计时、本地文件路径点击打开/访达定位。
3. 变更抽屉两阶段撤销与快捷 Git 提交弹窗、拖放附件条、`/` `CC/Synapse` 斜杠与快捷输入/知识库菜单、3-Way 草稿保存、单线程 MCP 开关、长图/诊断导出菜单、以及 `ChatThreadWindowApp` 与主窗口实时同步。

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/desktop exec vitest run src/modules/chat/__tests__`
Expected: FAIL。

- [ ] **Step 3: 实现 `desktop-chat-adapter.ts`、全部 UI 组件与 `main.tsx` 独立窗口入口**
严守 shadcn/Radix 规范与默认按钮/菜单尺寸。

- [ ] **Step 4: 运行前端单测、Lint 与 Typecheck**
Run:
`pnpm --filter @synapse/desktop exec vitest run src/modules/chat/__tests__`
`pnpm --filter @synapse/desktop run lint && pnpm --filter @synapse/desktop run typecheck`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/src/modules/chat desktop/src/main.tsx
git commit -m "feat(chat): 实现基于共享客户端内核的对话三栏工作台与全部桌面外围体验"
```

---

### Task 12: 全量验收门禁、打包校验与规则/发布说明同步

**Files:**
- Modify: `docs/agents/capability-registry.md`（System App `21 → 22`、补录 `chat` 与老 `agent` 更名「旧版对话」，注明零新增公开 MCP/Workflow/Automation/Deep Link）
- Modify: `RELEASE_NOTES_PENDING.md`（面向用户说明全新「对话」、旧对话无损保留在「旧版对话」、Skill 仍选 `CC/Synapse` 即生效）
- Optional Modify: `desktop/scripts/checks/verify-packaged-asar.mjs`（补充 `chat-claude-engine.js` 关键路径核验）

- [ ] **Step 1: 同步更新 `docs/agents/capability-registry.md` 与 `RELEASE_NOTES_PENDING.md`**

- [ ] **Step 2: 运行全套自动化验证矩阵**
Run:
```bash
pnpm --filter @synapse/shared run build
pnpm --filter @synapse/shared run typecheck
pnpm --filter @synapse/shared run test
pnpm --filter @synapse/desktop run check:ipc-codegen
pnpm --filter @synapse/desktop run check:hard-constraints
pnpm --filter @synapse/desktop run lint
pnpm --filter @synapse/desktop run typecheck
pnpm --filter @synapse/desktop run test
pnpm --filter @synapse/desktop run test:ipc
pnpm --filter @synapse/desktop run test:agent:cross-platform
pnpm --filter @synapse/desktop run build
```
Expected: 全部 0 失败。

- [ ] **Step 3: 验证正式包 ASAR 边界（因升级内置 SDK）**
Run:
```bash
pnpm --filter @synapse/desktop run package:mac:compiled
pnpm --filter @synapse/desktop run check:packaged-asar
```
Expected: 全部通过。

- [ ] **Step 4: 提交**
```bash
git add docs/agents/capability-registry.md RELEASE_NOTES_PENDING.md desktop/scripts/checks/verify-packaged-asar.mjs
git commit -m "docs(chat): 更新能力注册清单与待发布说明并完成 Phase 1 全量验证"
```
