# Synapse「对话」（`chat`）Phase 1 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在完全保留既有 `agent`（「旧版对话」）代码、数据与功能的前提下，交付对标 T3 Code 架构与能力的全新独立桌面系统应用「对话」（`chat`），固定驱动统一升级后的内置 Claude Code（`@anthropic-ai/claude-agent-sdk` `0.3.33x`）、默认接入 Synapse MCP、支持隐藏 Git Ref 5 秒基线快照回滚、完整桌面外围体验，并一次性铺平后续 Web / 微信小程序 / iOS 共享协议契约。

**Architecture:** 共享协议 `@synapse/shared/chat-contracts` 定义幂等 Command + 单调 `seq` Event + `stream.synchronized` 同步控制帧；主进程 `core.chat` 通过 `DataRepository` 原子 SQLite 事务提交事件与 Outbox，经串行 `publishLane` 和 `EventBus`（`backpressure: "block"`）有序分发至主窗口与独立线程窗口；底层 `chat-claude-engine` 通过长驻 `AsyncQueue` 驱动唯一一份内置 `claude` 二进制，由 `chat-checkpoint-service` 复用 `git.command-runner` 提供隔离隐藏 Git Ref 快照回滚（非 Git 目录兜底 SDK `rewindFiles`）。

**Tech Stack:** Electron 44, React 19, TypeScript 6, Zod, pnpm monorepo, `@anthropic-ai/claude-agent-sdk` (`0.3.33x`), `DataRepository` (atomic SQLite), `ServiceRegistry`, `IpcRegistry`, `EventBus`, shadcn/ui (Radix Nova), Vitest.

**Spec:** [`docs/superpowers/specs/2026-12-10-chat-design.md`](../specs/2026-12-10-chat-design.md)

## Global Constraints

- 新模块内部标识统一为 `chat`（System App `id`/`namespace`: `chat`、Service ID: `core.chat`、DataRepository 前缀: `chat.*`、IPC 前缀: `app.chat.*`），界面显示名「对话」；老 `agent` 仅改 `app-definition.ts` 显示名为「旧版对话」，代码、ID、数据、MCP、Workflow/Automation/OpenUI/Persona 零改动。
- `chat` 严禁导入 `desktop/electron/services/agent-runtime/` 内部文件或读写 `conversations`/`agent.*` 命名空间；共享基础模块抽离至 `desktop/electron/services/claude-shared/` 与 `desktop/electron/services/synapse-tool-router/` 并在原路径保留显式命名重导出垫片（确保 `verify-packaged-asar.mjs` 对 `agent-runtime/claude-runtime-binary.js` 的 `"inspectPackagedClaudeRuntime"` 校验继续通过）。
- 仅打包唯一一份内置 Claude Code 二进制；严禁在 `chat` 中选择 `local-claude-code` Provider 或复用用户本机 CLI/订阅。
- 严格遵守 Phase 0 硬约束：无 `export default new XxxService()`、无裸 `ipcMain.handle`/`webContents.send`/`http.createServer`/`fs.writeFile`、无空 `catch {}`、无 `any`；敏感操作必须经过 `PermissionGuard` + `AuditSink`；所有展示与落盘经过 `desktop/src/lib/agent-redaction.ts` 脱敏。
- `DataRepository` SQLite 约束：`maxRecordBytes <= 256 KiB`、`queryRange` `limit <= 101`、`validate({}) === false`；`EventBus` 有序 `chat` 事件强制使用 `{ backpressure: "block", orderingKey: \`chat:${threadId}\`, maxQueueSize: 500 }`。
- UI 严禁自定义字面色、渐变、glow、卡片套卡片；文字按钮默认标准尺寸；必须先读 `.claude/rules/design.md`、`.claude/rules/ui-rules.md`、`desktop/components.json` 与 `desktop/src/styles/globals.css`。

## Review Focus

1. **高并发跨线程提交乱序丢帧**：两个线程同时完成写入时，若无串行 `publishLane` 或误用 `EventBus` 默认 `coalesce`，订阅端收到 `seq = N+1` 后再收到 `N` 会永久丢弃 `N`（由 Task 6 测试锁定）。
2. **`ExitPlanMode` 拒绝后卡死在 Plan 模式**：`canUseTool` 捕获计划并 `deny` 后，活进程仍停在 `permissionMode === "plan"`，下一轮用户点击「批准并实施」时若未先 `setPermissionMode(openedPermissionMode)` 会无法修改代码（由 Task 4 测试锁定）。
3. **回合结束与异步 Checkpoint 捕获竞态**：用户在回合刚结束、隐藏 Git Ref 尚未提交时立刻发下一句或点回滚，若无 `waiting_checkpoint` 屏障会造成新修改污染旧快照或回滚目标缺失（由 Task 5 & Task 6 测试锁定）。
4. **应用重启后的幽灵回合与未决弹窗失效**：崩溃重启时若把 `turn.start` / `steer` / `interaction.respond` 当成幂等 Outbox 重放会造成幽灵执行；未决 `live` 权限弹窗在活进程已死后必须转为 `expired`/`not_resumable`，而持久化 `plan_review` 必须保持可用（由 Task 3 & Task 6 测试锁定）。
5. **共享目录并发回滚误伤 + 非法路径逃逸**：同一项目目录有两个活跃线程时，一个线程执行文件回滚会覆盖另一个正在运行线程的改动；`PreToolUse` 路径校验必须拦截项目内 symlink 指向 `cwd` 外的写操作，且 `bypassPermissions` 不得绕过（由 Task 4 & Task 5 测试锁定）。

---

## File Structure Map

```text
shared/
  src/chat-contracts.ts                           # Task 2: 共享 Command / Event / Snapshot / Interaction / Checkpoint 契约
  src/chat-contracts.test.ts                      # Task 2: 契约编解码与边界单测
  src/custom-apps.ts                              # Task 2: SYSTEM_APP_IDS + DEFAULT_DOCK_APP_IDS 加入 "chat"
  scripts/build-dual-contracts.mjs                # Task 2: 加入 "chat-contracts" 双产物输出
  package.json                                    # Task 2: 导出 "./chat-contracts"

desktop/
  package.json                                    # Task 1: 升级 @anthropic-ai/claude-agent-sdk -> 0.3.33x
  electron/services/claude-shared/
    claude-runtime-binary.ts                      # Task 1: 抽离唯一内置二进制解析（原 agent-runtime 保留重导出垫片）
    provider-model-tier.ts                        # Task 1: 抽离档位解析与官方/第三方端点判定
    staging-skill-overrides.ts                    # Task 1: 抽离暂存 Skill 过滤
  electron/services/synapse-tool-router/          # Task 1: 抽离 SynapseToolRouter 及其词表/域模块（原路径保留垫片）
  electron/runtime/data-repo/schemas/chat.ts      # Task 3: 8 张原子 SQLite 命名空间 schema
  electron/runtime/data-repo/schemas/index.ts     # Task 3: 注册 chatSchemas 到 allSchemas
  electron/runtime/event-bus/types.ts             # Task 8: EventDomain 加入 "chat"
  electron/services/chat/
    chat-store.ts                                 # Task 3: 原子提交、幂等回执、双限重放窗口、重启 Outbox 分流
    chat-claude-engine.ts                         # Task 4: 内置 SDK 0.3.33x 长驻引擎与全量控制面
    chat-checkpoint-service.ts                    # Task 5: 隐藏 Git Ref 5s 基线快照、原子回滚、非 Git rewindFiles 兜底
    chat-orchestrator.ts                          # Task 6: KeyedLock 串行编排、publishLane、Outbox Worker、Waiting Barrier
    chat-attachment-service.ts                    # Task 7: 独立 userData/chat-attachments 暂存与批次目录授权
    chat-skill-catalog.ts                         # Task 7: CC/Synapse Skills & Commands 发现
    chat-window-service.ts                        # Task 7: 单线程独立弹出窗口（core.chat-window）
    chat-export-service.ts                        # Task 7: 桌面长图分享与脱敏诊断 JSON 导出
    index.ts                                      # Task 8: ChatService 聚合门面与生命周期管理
  electron/modules/chat/ipc.ts                    # Task 8: UI 私有 IPC（app.chat.*，显式 : IpcModule）
  electron/modules/installers/ipc.ts              # Task 7: 安装成功发射内部 system:skills.changed
  app-capabilities/skill-uninstaller/main/ipc.ts  # Task 7: 卸载成功发射内部 system:skills.changed
  electron/bootstrap/descriptors.ts               # Task 8: 注册 coreChatDescriptor & coreChatWindowDescriptor
  electron/bootstrap/registry.ts                  # Task 8: 装配 core.chat 与 core.chat-window
  electron/bootstrap/ipc-registry.ts              # Task 8: 注册 chatIpcModule
  electron/preload.ts                             # Task 8: 暴露 window.synapse.chat.*
  scripts/build/generate-ipc.mjs                  # Task 8: 加入 chat IPC 代码生成源
  src/types/bridge.ts                             # Task 8: SynapseBridge.chat 类型定义
  src/main.tsx                                    # Task 10: 挂载 ?window=chat-thread 独立窗口入口
  src/modules/agent/app-definition.ts             # Task 2: 显示名改为 "旧版对话"
  src/modules/apps/{types,definitions,registry,dock}.ts & components/system-app-content.tsx # Task 2 & 10
  src/modules/chat/
    app-definition.ts & app-manifest.ts & assets/icon.png  # Task 2
    hooks/use-chat-stream.ts                      # Task 9: seq/synchronized/attemptId 订阅与断线重放 hook
    components/chat-sidebar.tsx                   # Task 9: 左侧线程列表与状态点
    components/chat-timeline.tsx                  # Task 9: 虚拟滚动消息流 + 工具/思考/Subagent/Plan/问答/审批卡片
    components/chat-composer.tsx                  # Task 9 & 10: 输入栏、在线控制、Steer/Stop、附件、斜杠/快捷输入/知识库、草稿、MCP 开关
    components/chat-checkpoint-drawer.tsx         # Task 10: 右侧变更/检查点 Diff 与两阶段撤销 + 快捷 Git 提交弹窗
    chat-thread-window-app.tsx                    # Task 10: 单线程独立窗口外壳
    index.tsx                                     # Task 9: 三栏工作台主入口 ChatModule
```

---

### Task 1: 抽离零耦合共享底层并统一升级内置 `@anthropic-ai/claude-agent-sdk`

**Files:**
- Create: `desktop/electron/services/claude-shared/claude-runtime-binary.ts`
- Create: `desktop/electron/services/claude-shared/provider-model-tier.ts`
- Create: `desktop/electron/services/claude-shared/staging-skill-overrides.ts`
- Create: `desktop/electron/services/synapse-tool-router/` (`index.ts`, `router.ts`, `lexicon.ts`, `mail.ts`, `cloud-app.ts`, `channel-app.ts`, `state-sync-app.ts`)
- Modify: `desktop/electron/services/agent-runtime/claude-runtime-binary.ts`（显式命名重导出垫片）
- Modify: `desktop/electron/services/agent-runtime/provider-model-tier.ts`（重导出垫片）
- Modify: `desktop/electron/services/agent-runtime/staging-skill-overrides.ts`（重导出垫片）
- Modify: `desktop/electron/services/agent-runtime/synapse-tool-router.ts`（重导出垫片）
- Modify: `desktop/package.json:61`（升级 `@anthropic-ai/claude-agent-sdk` 至最新 `0.3.33x`）
- Test: `desktop/electron/services/claude-shared/__tests__/claude-shared.test.ts`

**Interfaces:**
- Consumes: `desktop/electron/services/fs-utils.ts`, `desktop/electron/services/editor-install-staging-name.ts`, `desktop/synapse-capabilities/shared/registry.ts`
- Produces:
  - `resolveBundledClaudeExecutable()`, `inspectPackagedClaudeRuntime()`, `createMissingPackagedClaudeRuntimeError()`
  - `resolveTierModelFromEnv(env, tier)`, `isThirdPartyAnthropicCompatibleEnv(env)`
  - `discoverStagingSkillOverrides(cwd, configRoot?, logger?)`
  - `createSynapseToolRouterServer(sdk, executor)`, `createSynapseToolRouterSurface(...)`, `parseSynapseToolRouterInvoke(input)`, `originalSynapseSdkToolName(name)`, `isSynapseToolReadOnly(name)`

- [ ] **Step 1: 写共享模块边界与垫片兼容测试**

```ts
// desktop/electron/services/claude-shared/__tests__/claude-shared.test.ts
import { describe, expect, it } from "vitest"
import { inspectPackagedClaudeRuntime as sharedInspect } from "../claude-runtime-binary"
import { inspectPackagedClaudeRuntime as legacyInspect } from "../../agent-runtime/claude-runtime-binary"
import { isThirdPartyAnthropicCompatibleEnv } from "../provider-model-tier"

describe("claude-shared extraction", () => {
  it("keeps legacy agent-runtime shim pointing to the exact same function", () => {
    expect(legacyInspect).toBe(sharedInspect)
  })

  it("classifies Anthropic official host vs third-party compatible base URLs", () => {
    expect(isThirdPartyAnthropicCompatibleEnv({})).toBe(false)
    expect(isThirdPartyAnthropicCompatibleEnv({ ANTHROPIC_BASE_URL: "https://api.anthropic.com" })).toBe(false)
    expect(isThirdPartyAnthropicCompatibleEnv({ ANTHROPIC_BASE_URL: "https://dashscope.aliyuncs.com/apps/anthropic" })).toBe(true)
  })
})
```

- [ ] **Step 2: 运行单测确认当前失败**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/claude-shared/__tests__/claude-shared.test.ts`
Expected: FAIL with module not found for `../claude-runtime-binary` and `../provider-model-tier`.

- [ ] **Step 3: 抽离 `claude-shared` 与 `synapse-tool-router` 并在原路径保留显式重导出垫片**
将 3 个纯工具文件迁至 `desktop/electron/services/claude-shared/`、将 6 个 router 文件迁至 `desktop/electron/services/synapse-tool-router/`；在 `agent-runtime/claude-runtime-binary.ts` 中使用显式命名导出（`export { inspectPackagedClaudeRuntime, resolveBundledClaudeExecutable, ... } from "../claude-shared/claude-runtime-binary"`），确保编译后 JS 仍包含 `"inspectPackagedClaudeRuntime"` 以通过 `verify-packaged-asar.mjs`。在 `provider-model-tier.ts` 新增 `isThirdPartyAnthropicCompatibleEnv(env: Record<string, string>): boolean`。

- [ ] **Step 4: 升级 `desktop/package.json` 中的 `@anthropic-ai/claude-agent-sdk` 至最新稳定 `0.3.33x` 并更新锁文件**
先查询 npm 最新 `0.3.33x` 版本并锁定精确版本号（与现有写法一致，不带 `^`），执行 `pnpm install` 后验证 `node_modules/@anthropic-ai/claude-agent-sdk` 类型中确认 `setModel`、`applyFlagSettings`、`stopTask`、`backgroundTasks`、`setMcpServers`、`onElicitation` 存在。

- [ ] **Step 5: 跑共享测试、老 `agent-runtime` 全套回归测试、Typecheck 与 `check:hard-constraints`**
Run:
`pnpm --filter @synapse/desktop exec vitest run electron/services/claude-shared/__tests__ electron/services/agent-runtime/__tests__ electron/modules/agent/__tests__`
`pnpm --filter @synapse/desktop run typecheck`
`pnpm --filter @synapse/desktop run check:hard-constraints`
Expected: 全部 PASS（如新版 SDK 有类型微调，仅对老 `agent-runtime` 做最小兼容修复，不改语义）。

- [ ] **Step 6: 提交**
```bash
git add desktop/package.json pnpm-lock.yaml desktop/electron/services/claude-shared desktop/electron/services/synapse-tool-router desktop/electron/services/agent-runtime
git commit -m "refactor(chat): 抽离内置 Claude 共享底层并升级内置 Agent SDK"
```

---

### Task 2: 定义 `@synapse/shared/chat-contracts` 与注册 `chat` System App（老 `agent` 更名「旧版对话」）

**Files:**
- Create: `shared/src/chat-contracts.ts`
- Create: `shared/src/chat-contracts.test.ts`
- Modify: `shared/scripts/build-dual-contracts.mjs:4`
- Modify: `shared/package.json`（`exports` 新增 `"./chat-contracts"`）
- Modify: `shared/src/custom-apps.ts:3-41`（`SYSTEM_APP_IDS`、`DEFAULT_DOCK_APP_IDS` 加入 `"chat"`）
- Modify: `shared/src/custom-apps.test.ts:34-45`
- Create: `desktop/src/modules/chat/app-definition.ts`, `desktop/src/modules/chat/app-manifest.ts`, `desktop/src/modules/chat/assets/icon.png`（或 SVG 图标）
- Modify: `desktop/src/modules/agent/app-definition.ts:7-8`（`name` 与 `windowTitle` 改为 `"旧版对话"`）
- Modify: `desktop/src/modules/apps/types.ts:9-30`, `desktop/src/modules/apps/dock.ts:31-48`（追加 `add-chat-v1` 迁移）
- Modify: `desktop/src/modules/apps/__tests__/dock.test.ts`, `desktop/src/modules/apps/__tests__/app-launcher.test.tsx`

**Interfaces:**
- Consumes: `zod`
- Produces: `@synapse/shared/chat-contracts` 导出全部协议类型与 Zod Schema：`ChatThreadSummary`, `ChatThreadSnapshot`, `ChatDomainEvent`, `ChatStreamFrame`（含 `stream.snapshot` / `stream.event` / `stream.delta` / `stream.synchronized` / `stream.unknown`）, `ChatPendingInteraction`（含 `responseCapability: "live" | "message" | "not_resumable"`）, `ChatCheckpointSummary`, `ChatContextUsage`, `ChatConfigApplyResult`（`"applied" | "pending_next_turn" | "requires_restart"`）, `ChatDraftRecord`, `ChatAttachmentSummary`, 以及全部 Command 请求/响应 Schema（所有写命令强制 `clientRequestId: string`）。

- [ ] **Step 1: 写 `@synapse/shared/chat-contracts` 校验与 `SYSTEM_APP_IDS` 测试**

```ts
// shared/src/chat-contracts.test.ts
import { describe, expect, it } from "vitest"
import { chatSendTurnCommandSchema, chatStreamFrameSchema, chatPendingInteractionSchema } from "./chat-contracts"

describe("chat-contracts", () => {
  it("requires non-empty clientRequestId on write commands", () => {
    expect(chatSendTurnCommandSchema.safeParse({ threadId: "t1", clientRequestId: "", text: "hi" }).success).toBe(false)
    expect(chatSendTurnCommandSchema.safeParse({ threadId: "t1", clientRequestId: "req_1", text: "hi" }).success).toBe(true)
  })

  it("supports synchronized marker and forward-compatible unknown stream frame", () => {
    expect(chatStreamFrameSchema.parse({ kind: "stream.synchronized", threadId: "t1", seq: 42 }).kind).toBe("stream.synchronized")
    expect(chatStreamFrameSchema.parse({ kind: "stream.unknown", threadId: "t1", seq: 43, eventType: "future.event" }).seq).toBe(43)
  })

  it("distinguishes live vs message vs not_resumable interaction capability", () => {
    const parsed = chatPendingInteractionSchema.parse({
      id: "t1:req1", threadId: "t1", turnId: "turn1", requestId: "req1",
      kind: "plan_review", responseCapability: "message", summary: "Plan",
      schemaOrPlan: { markdown: "# Plan" }, status: "pending", createdAt: "2026-12-10T00:00:00.000Z",
    })
    expect(parsed.responseCapability).toBe("message")
  })
})
```

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/shared exec vitest run src/chat-contracts.test.ts src/custom-apps.test.ts`
Expected: FAIL with missing `./chat-contracts`.

- [ ] **Step 3: 实现 `shared/src/chat-contracts.ts`、配置双产物构建、注册 `"chat"` 与更名老 `agent`**
编写严格 JSON 序列化的 `shared/src/chat-contracts.ts`；在 `shared/scripts/build-dual-contracts.mjs` 和 `shared/package.json` 导出 `"./chat-contracts"`；在 `shared/src/custom-apps.ts` 注册 `"chat"` 并将其加入 `DEFAULT_DOCK_APP_IDS`（排在 `"agent"` 之前）；创建 `desktop/src/modules/chat/app-definition.ts`（`name: "对话"`, `dock: { pinnedByDefault: true, order: 5 }`）与 `app-manifest.ts`；将 `desktop/src/modules/agent/app-definition.ts` 改为 `name: "旧版对话"`, `windowTitle: "旧版对话"`；在 `desktop/src/modules/apps/dock.ts` 尾部追加 `add-chat-v1` 一次性 Dock 迁移；更新 `custom-apps.test.ts`、`dock.test.ts`、`app-launcher.test.tsx`。

- [ ] **Step 4: 构建 `@synapse/shared` 并跑相关测试**
Run:
`pnpm --filter @synapse/shared run build && pnpm --filter @synapse/shared run test`
`pnpm --filter @synapse/desktop exec vitest run src/modules/apps/__tests__/dock.test.ts src/modules/apps/__tests__/app-launcher.test.tsx`
Expected: PASS（`definitions.ts`/`registry.ts`/`system-app-content.tsx` 的完整 UI 挂载在 Task 10 闭环，或在此时接入空占位 `ChatModule` 保证 `registry.test.ts` 同步 PASS——**推荐在此时即创建极简占位 `desktop/src/modules/chat/index.tsx` 并接入 `definitions.ts`、`registry.ts`、`system-app-content.tsx`、更新 `registry.test.ts`**，确保每一步都处于全绿可编译状态！）。

- [ ] **Step 5: 提交**
```bash
git add shared/ desktop/src/modules/chat desktop/src/modules/agent/app-definition.ts desktop/src/modules/apps
git commit -m "feat(chat): 定义共享对话协议契约并注册独立 chat 系统应用"
```

---

### Task 3: 实现 `DataRepository` 原子 SQLite 存储层（`schemas/chat.ts` & `chat-store.ts`）

**Files:**
- Create: `desktop/electron/runtime/data-repo/schemas/chat.ts`
- Modify: `desktop/electron/runtime/data-repo/schemas/index.ts`
- Modify: `desktop/electron/runtime/data-repo/__tests__/schemas.test.ts`
- Create: `desktop/electron/services/chat/chat-store.ts`
- Test: `desktop/electron/services/chat/__tests__/chat-store.test.ts`

**Interfaces:**
- Consumes: `DataRepository`, `AtomicBatchRequest`, `@synapse/shared/chat-contracts`
- Produces:
  - `chatSchemas`（8 张原子 SQLite 命名空间：`chat.threads`, `chat.events`, `chat.receipts`, `chat.pending_interactions`, `chat.checkpoints`, `chat.drafts`, `chat.attachments`, `chat.outbox`）
  - `ChatStore`: `createThread`, `getThread`, `listThreads(filter)`, `commitCommandBatch(input)`（事务内幂等校验 + 事件追加 + 投影更新 + Outbox 入队）, `readReplayWindow(threadId, afterSeq, limits)`（双限 `maxEvents=128` & `maxBytes=1 MiB` + `prunedThroughSeq` 判定）, `reconcileOutboxAfterRestart()`（`process_bound` → `cancelled` + `live` pending interactions → `expired`, `replay_safe` → `pending`）, `pruneOldEvents(threadId, keepLatestCount)`.

- [ ] **Step 1: 写 `chat-store.test.ts` 覆盖原子幂等、双限重放与重启 Outbox 分流（含 Review Focus #4）**

```ts
// desktop/electron/services/chat/__tests__/chat-store.test.ts
import { describe, expect, it } from "vitest"
// 使用内存/临时 SQLite DataRepository 验证：
// 1. 相同 clientRequestId 在同线程重放返回 { committed: false, duplicate: true, resultSeq } 且不重复追加事件
// 2. 相同 clientRequestId 跨线程冲突抛出 ChatCommandIdConflictError
// 3. readReplayWindow 当差量超过 128 条或总字节超过 1 MiB 或 afterSeq < prunedThroughSeq 时返回 { needsSnapshot: true }
// 4. reconcileOutboxAfterRestart：process_bound (turn.start / steer / interaction.respond) 标为 cancelled；
//    replay_safe (checkpoint.capture / rollback / title.generate) 重置为 pending；
//    live pending interaction 转为 expired，但 plan_review (responseCapability: "message") 保持 pending！
```

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-store.test.ts electron/runtime/data-repo/__tests__/schemas.test.ts`
Expected: FAIL with missing `chat-store` / `chat` schema.

- [ ] **Step 3: 实现 `schemas/chat.ts`、`schemas/index.ts` 与 `chat-store.ts`**
严格遵守 `DataRepository` 约束：所有 8 张表 `backend: "sqlite"`, `sqlite.atomic: true`, `maxRecordBytes: 256 * 1024`, `fields` 包含 `"id"`, `validate({}) === false`；`readReplayWindow` 分页循环调用 `queryRange` 时每页 `limit <= 101`；将 8 个命名空间加入 `allSchemas` 与 `schemas.test.ts`。

- [ ] **Step 4: 运行单测验证全绿**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-store.test.ts electron/runtime/data-repo/__tests__/schemas.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/electron/runtime/data-repo/schemas/chat.ts desktop/electron/runtime/data-repo/schemas/index.ts desktop/electron/runtime/data-repo/__tests__/schemas.test.ts desktop/electron/services/chat/chat-store.ts desktop/electron/services/chat/__tests__/chat-store.test.ts
git commit -m "feat(chat): 新增原子 SQLite 数据模型与幂等事件存储层"
```

---

### Task 4: 实现 `chat-claude-engine.ts`（T3 Code 级内置 Claude Code 引擎）

**Files:**
- Create: `desktop/electron/services/chat/chat-claude-engine.ts`
- Test: `desktop/electron/services/chat/__tests__/chat-claude-engine.test.ts`

**Interfaces:**
- Consumes: `claude-shared/{claude-runtime-binary, provider-model-tier, staging-skill-overrides}`, `synapse-tool-router`, `ProviderService.buildEnv`, `ProcessEnvironmentService`, `desktop/src/lib/agent-redaction.ts`, `getMcpServerUrl()`, `PermissionGuard`, `AuditSink`
- Produces:
  - `ChatClaudeEngine`：
    - `openOrReuseSession(params)`
    - `sendTurn(threadId, turnInput)`
    - `steerTurn(threadId, { turnId, steerUuid, text })` → `{ outcome: "accepted" | "declined_skill" | "fallback_queued" }`
    - `interruptTurn(threadId)` → `{ settled: boolean }`（10s 超时发 `turn.interrupt_unresponsive`）
    - `forceStopProcessGroup(threadId)`
    - `stopTask(threadId, taskId)`
    - `applyConfig(threadId, patch)` → `ChatConfigApplyResult`（`"applied" | "pending_next_turn" | "requires_restart"`）
    - `respondLiveInteraction(threadId, requestId, decision)`
    - `closeIdleSession(threadId)` / `disposeAll()`

- [ ] **Step 1: 写 `chat-claude-engine.test.ts`（覆盖全部关键控制面与 Review Focus #2、#5）**
通过注入 mock `queryFactory` 验证以下 9 项核心不变量：
1. 拒绝 `local-claude-code` Provider；剥离父进程 `CLAUDECODE` / `CLAUDE_CODE_SESSION_ID` / `ELECTRON_RUN_AS_NODE`；`settings.env` 含 `ANTHROPIC_*` + `ENABLE_TOOL_SEARCH: "true"` 且绝不含内部 token；`resume` 时设置 `MCP_CONNECTION_NONBLOCKING: "0"` 与 `CLAUDE_CODE_ENTRYPOINT: "synapse-chat"`。
2. 官方端点在 `initializationResult()` 之后经 `setMcpServers()` 通过 stdin 注入 loopback `/mcp`；第三方端点注入 `createSynapseToolRouterServer` 且保留原生 `Query` 全部控制方法。
3. **Review Focus #2（`ExitPlanMode` 下轮恢复模式）**：`canUseTool` 收到 `ExitPlanMode` 发射持久化 `plan_review` 并立刻返回 `deny`；下一轮用户点击批准复用同一活进程时，断言先调用 `query.setPermissionMode(openedPermissionMode)` 再推送消息。
4. **Review Focus #5（路径越界与危险 `rm`）**：在 `bypassPermissions` 模式下，(a) `PreToolUse` 拒绝指向 `cwd` 外的 symlink `Write`/`Edit`；(b) `canUseTool` 对 ANSI 编码的 `Dangerous rm` `decisionReason` 自动拒绝；(c) `AskUserQuestion` 空答案/漏答被拒绝且 `signal.aborted` 触发弹窗撤销。
5. **Steer 协议**：先按根前台 subagent 逐个调 `backgroundTasks(toolUseId)`（5s 预算），写入 `priority: "next"` + `uuid`，拒绝 `/skill` steer；仅在收到 `command_lifecycle: started` 或回显 `uuid` 才标为已消费；维护 `heldResult`。
6. **零 RPC 上下文用量 & `message_start` Prompt Cache TTL**：从 `usage.iterations.findLast(type === "message")` 计算主上下文（排除 `parent_tool_use_id != null`），TTL 锚定 `message_start` 时间戳 + `ephemeral_1h_input_tokens` / `ephemeral_5m_input_tokens`。
7. **热切换边界**：关闭 `fastMode` 传 `null`；清空 `effort` 或切换 `alwaysThinkingEnabled` 返回 `"requires_restart"`；回合进行中切模型返回 `"pending_next_turn"`。
8. **Hook 回调无死锁**：任何 Hook 内后续控制操作通过 `setImmediate` 调度。
9. **优雅中断与强停**：`interrupt()` 超时 10s 触发 `onInterruptUnresponsive`；`disposeAll()` 按进程组回收无泄漏。

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-claude-engine.test.ts`
Expected: FAIL with missing `chat-claude-engine`.

- [ ] **Step 3: 实现 `desktop/electron/services/chat/chat-claude-engine.ts`**
按上述接口与 T3 Code `ClaudeAdapterV2.ts` 核实后的精确行为实现（直接迭代 `queryRuntime`、无 `supportedModels()` 调用、无 `getContextUsage()` 额外 RPC）。

- [ ] **Step 4: 运行测试验证全绿**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-claude-engine.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/electron/services/chat/chat-claude-engine.ts desktop/electron/services/chat/__tests__/chat-claude-engine.test.ts
git commit -m "feat(chat): 实现对标 T3 Code 的内置 Claude Code 长驻引擎"
```

---

### Task 5: 实现 `chat-checkpoint-service.ts`（隐藏 Git Ref 快照、原子回滚与非 Git 兜底）

**Files:**
- Create: `desktop/electron/services/chat/chat-checkpoint-service.ts`
- Test: `desktop/electron/services/chat/__tests__/chat-checkpoint-service.test.ts`

**Interfaces:**
- Consumes: `GitClientCommandRunner` (`git.command-runner`), `PermissionGuard`, `AuditSink`, `ChatStore`
- Produces:
  - `ChatCheckpointService`:
    - `captureBaseline(threadId, turnId, cwd)`（5s 硬超时 + 连续 2 次超时熔断；clean-HEAD 快速路径）
    - `capturePostTurn(threadId, turnId, ordinal, cwd, sdkUserMessageUuid?)`（异步无 5s 硬切；隔离 `GIT_INDEX_FILE` / `GIT_OBJECT_DIRECTORY` / `GIT_QUARANTINE_PATH` / `lfs.storage`；排除嵌套仓库 `:(exclude,literal)`；写 `refs/synapse/chat-checkpoints/<threadId>/ordinal/<n>`；非 Git 目录记为 `sdk-rewind`）
    - `getCheckpointDiff(threadId, checkpointId, filePath?)`
    - `prepareRewind(threadId, checkpointId, actor)` → `{ operationId, expiresAt, filesChanged, backend }`
    - `confirmRewind(input: { threadId, checkpointId, operationId, actor, hasOtherActiveThreadInCwd, onRollbackConversation })`（共享目录守卫 → 先回退对话与 `~/.claude/projects/*/memory` → `pre-rewind` 备份 → macOS 二次 `git restore` + 最多 4 轮 `git clean -fd` → 失败自动从 `pre-rewind` 还原）

- [ ] **Step 1: 写 `chat-checkpoint-service.test.ts`（使用真实临时 Git 仓库 + 非 Git 目录，覆盖 Review Focus #5）**
测试覆盖：
1. Clean-HEAD 快速路径零暂存；回合修改文件（含模拟 `Bash` 改动的新增/修改/删除文件）后 `capturePostTurn` 生成隐藏 ref，且 `git status` / 用户分支 / `git log` 零污染。
2. 嵌套独立 `.git` 子目录被 `:(exclude,literal)` 排除，不会产生异常 gitlink。
3. 基线捕获模拟超时 2 次后触发熔断（第 3 次直接跳过基线捕获返回 `skipped_circuit_open`）。
4. **Review Focus #5（共享目录隔离守卫）**：`hasOtherActiveThreadInCwd: true` 时 `confirmRewind` 拒绝触碰文件系统。
5. `confirmRewind` 严格先调用 `onRollbackConversation()` 再恢复工作区；验证 `.gitignore` 变更后的多轮 `git clean -fd` 与恢复失败时从 `pre-rewind` 还原；非 Git 目录走 `sdk-rewind` 路径。

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-checkpoint-service.test.ts`
Expected: FAIL with missing `chat-checkpoint-service`.

- [ ] **Step 3: 实现 `desktop/electron/services/chat/chat-checkpoint-service.ts`**
复用 `gitCommandRunner.run({ gitIndexFile, timeoutMs, env })` 实现隔离 plumbing、5s 基线熔断、两阶段确认（5 分钟 TTL）、`pre-rewind` 备份与审计记录。

- [ ] **Step 4: 运行测试验证全绿**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-checkpoint-service.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/electron/services/chat/chat-checkpoint-service.ts desktop/electron/services/chat/__tests__/chat-checkpoint-service.test.ts
git commit -m "feat(chat): 实现隐藏 Git Ref 检查点快照与两阶段原子回滚服务"
```

---

### Task 6: 实现 `chat-orchestrator.ts`（线程串行编排、`publishLane`、Waiting Barrier 与 Outbox Worker）

**Files:**
- Create: `desktop/electron/services/chat/chat-orchestrator.ts`
- Test: `desktop/electron/services/chat/__tests__/chat-orchestrator.test.ts`

**Interfaces:**
- Consumes: `ChatStore`, `ChatClaudeEngine`, `ChatCheckpointService`, `EventBus`
- Produces:
  - `ChatOrchestrator`:
    - `createThread`, `listThreads`, `renameThread`, `archiveThread`, `deleteThread`（全局删除锁先于线程锁）
    - `subscribeThread(threadId, afterSeq?)` → `{ frames: ChatStreamFrame[], unsubscribe }`（先订阅实时流再读 `highWater`，追帧结束发 `stream.synchronized`；回合进行中 Snapshot 合并内存 50ms 流式缓冲）
    - `sendTurn`, `steerTurn`, `interruptTurn`, `forceStopTurn`, `stopTask`, `updateConfig`, `respondInteraction`
    - `prepareRewind`, `confirmRewind`
    - `onSkillsChanged()`（静默关闭所有空闲线程的 `query()` 句柄）
    - `start()`（重启恢复分流 + 启动 Outbox Worker）/ `stop()`

- [ ] **Step 1: 写 `chat-orchestrator.test.ts`（重点锁定 Review Focus #1、#3、#4）**
测试覆盖：
1. **Review Focus #1（`publishLane` + `EventBus` `backpressure: "block"`）**：两个线程并发提交 20 个事件，断言到达订阅端的事件序列号严格单调无乱序、无中间帧被 `EventBus` 丢弃。
2. **Review Focus #3（Waiting Barrier）**：回合结束后 `checkpoint.capture` 尚未完成期间，线程对外状态为 `waiting_checkpoint`；此时到达的下一轮 `sendTurn` 与 `confirmRewind` 必须等待 `checkpoint.capture` 提交完成后才执行。
3. **Outbox 3 条旁路**：`interrupt` 可越过阻塞的 `steer` 立即执行；`title.generate` 走独立限流通道不阻塞对话；纯对话回滚不阻塞于 `checkpoint.capture`。
4. **Mid-stream 重连与 `synchronized`**：在收到 50ms 内存流式增量但尚未落盘 `assistant.committed` 时新建订阅，断言 `stream.snapshot` 包含当前内存未落盘正文，且以 `stream.synchronized` 收尾。
5. **Review Focus #4（重启恢复）**：`start()` 调用 `reconcileOutboxAfterRestart()`，确保 `running` 线程转为 `interrupted`、不重放 `turn.start`，同时 `checkpoint.capture` 继续完成。
6. `onSkillsChanged()` 仅关闭 `idle` 线程的 `query()`，不触碰 `running` 线程。

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-orchestrator.test.ts`
Expected: FAIL with missing `chat-orchestrator`.

- [ ] **Step 3: 实现 `desktop/electron/services/chat/chat-orchestrator.ts`**
实现 per-thread `KeyedLock` + 全局删除锁、`publishLane` 串行发布、50ms 内存流式合帧器、Waiting Barrier、3 旁路 Outbox Worker、`subscribeThread` 零空窗追帧与 `onSkillsChanged` 清理。

- [ ] **Step 4: 运行测试验证全绿**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-orchestrator.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/electron/services/chat/chat-orchestrator.ts desktop/electron/services/chat/__tests__/chat-orchestrator.test.ts
git commit -m "feat(chat): 实现事件驱动编排器、有序发布通道与检查点等待屏障"
```

---

### Task 7: 实现 7 项桌面外围配套主进程能力（附件、Skill 目录、热刷新钩子、独立窗口、导出）

**Files:**
- Create: `desktop/electron/services/chat/chat-attachment-service.ts`
- Create: `desktop/electron/services/chat/chat-skill-catalog.ts`
- Create: `desktop/electron/services/chat/chat-window-service.ts`
- Create: `desktop/electron/services/chat/chat-export-service.ts`
- Modify: `desktop/electron/modules/installers/ipc.ts`（安装完成后发内部 `system:skills.changed`）
- Modify: `desktop/app-capabilities/skill-uninstaller/main/ipc.ts`（卸载完成后发内部 `system:skills.changed`）
- Test: `desktop/electron/services/chat/__tests__/chat-peripheral-services.test.ts`

**Interfaces:**
- Consumes: `DataRepository` (`chat.attachments`), `claude-shared/staging-skill-overrides`, `createDetachedViewWindowService`, `WindowManager`, `RendererHealthService`, `PermissionGuard`, `AuditSink`, `desktop/src/lib/agent-redaction.ts`, `EventBus`
- Produces:
  - `ChatAttachmentService`: `stageFiles(threadId, draftScopeId, paths)`, `listDraftAttachments(threadId)`, `removeStagedAttachment(threadId, attachmentId)`, `commitDraftBatch(threadId, attachmentIds)`（返回主进程精确受控路径与 `additionalDirectories`，绝不暴露绝对路径给 Renderer）, `cleanupExpired()`
  - `ChatSkillCatalog`: `listCommandsAndSkills(cwd)`（扫描 `~/.claude/skills`、`{cwd}/.claude/skills`、`.claude/commands` 与插件，过滤暂存目录）
  - `ChatWindowService`: `openThreadWindow(threadId)`, `closeThreadWindow(threadId)`, `isThreadDetached(threadId)`（挂载 `?window=chat-thread&threadId=<id>` 并接入 `WindowManager`）
  - `ChatExportService`: `exportSharePng(pngBytes, target: "clipboard" | "save-file", actor)`（受控剪贴板/保存，脱敏日志）, `exportDiagnosticsJson(threadId, actor)`（结构化先脱敏再序列化）

- [ ] **Step 1: 写 `chat-peripheral-services.test.ts`**
覆盖：
1. `ChatAttachmentService` 写入独立 `userData/chat-attachments/`，配额超限原子回滚整批，返回对象不含宿主机绝对路径与原始字节；文件夹附件返回精确真实目录，普通文件/图片不授权父目录。
2. `ChatSkillCatalog` 发现 `CC/Synapse` 装入的全局/项目 `SKILL.md` 并忽略 `.synapse-install-dir-*`。
3. `ChatExportService.exportDiagnosticsJson` 对假 canary token / Authorization / Cookie 彻底脱敏且输出合法可解析 JSON，保留普通文件路径。
4. `installers/ipc.ts` 与 `skill-uninstaller/main/ipc.ts` 在成功安装/卸载后触发 `system:skills.changed`。

- [ ] **Step 2: 运行测试确认失败**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-peripheral-services.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现 4 个外围服务并接入 Skill 安装/卸载热刷新事件**
确保所有敏感文件操作与剪贴板写入经过 `PermissionGuard` + `AuditSink`，无裸 `fs.writeFile` 违反 ESLint 规则。

- [ ] **Step 4: 运行测试验证全绿**
Run: `pnpm --filter @synapse/desktop exec vitest run electron/services/chat/__tests__/chat-peripheral-services.test.ts electron/modules/installers/__tests__/ipc.test.ts app-capabilities/skill-uninstaller/main/__tests__/ipc.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/electron/services/chat/chat-attachment-service.ts desktop/electron/services/chat/chat-skill-catalog.ts desktop/electron/services/chat/chat-window-service.ts desktop/electron/services/chat/chat-export-service.ts desktop/electron/services/chat/__tests__/chat-peripheral-services.test.ts desktop/electron/modules/installers/ipc.ts desktop/app-capabilities/skill-uninstaller/main/ipc.ts
git commit -m "feat(chat): 实现附件暂存、Skill 发现与热刷新、独立窗口及脱敏导出服务"
```

---

### Task 8: 注册 `core.chat`、IPC 模块、`EventBus` 域、Preload Bridge 与代码生成

**Files:**
- Create: `desktop/electron/services/chat/index.ts`（`ChatService` 聚合门面）
- Create: `desktop/electron/modules/chat/ipc.ts`（显式 `export const chatIpcModule: IpcModule = { ... }`）
- Modify: `desktop/electron/runtime/event-bus/types.ts:6-21`（`EventDomain` 加入 `"chat"`）
- Modify: `desktop/electron/bootstrap/descriptors.ts`（新增 `coreChatDescriptor` 与 `coreChatWindowDescriptor`，`stop()` 清理活进程组）
- Modify: `desktop/electron/bootstrap/registry.ts`
- Modify: `desktop/electron/bootstrap/ipc-registry.ts`
- Modify: `desktop/scripts/build/generate-ipc.mjs:42-83`
- Modify: `desktop/electron/runtime/ipc/electron-adapter.ts:40-43`（把长图分享导出 channel 加入 `IMAGE_INPUT_CHANNELS` 防日志打印图片载荷）
- Modify: `desktop/electron/preload.ts`（暴露 `window.synapse.chat.*` + `onEvent`）
- Modify: `desktop/src/types/bridge.ts`（`SynapseBridge.chat`）
- Generated: `desktop/electron/generated/ipc-channels.generated.ts`
- Test: `desktop/electron/modules/chat/__tests__/ipc.test.ts`

**Interfaces:**
- Consumes: Tasks 2–7 全部服务
- Produces: 规范 `app.chat.<resource>.<action>` UI 私有 IPC（不注册公开 MCP 工具）与 `window.synapse.chat` 完整类型化 Preload Bridge（`thread`, `turn`, `task`, `config`, `draft`, `interaction`, `checkpoint`, `attachment`, `skill`, `mcp`, `git`, `export`, `window`, `reference`, `onEvent`）。

- [ ] **Step 1: 写 `desktop/electron/modules/chat/__tests__/ipc.test.ts`**
覆盖所有 `chatIpcModule` handler 的 Zod 校验拒绝、正常委托 `core.chat`、`onEvent` 通道映射，以及确认 `chat` 未被误注册到公开 MCP tool catalog。

- [ ] **Step 2: 实现 `services/chat/index.ts`、`modules/chat/ipc.ts` 并完成 Bootstrap / Preload / Bridge 接线**
特别注意：
- `chatIpcModule` 必须带显式 `: IpcModule` 注解以便 `generate-ipc.mjs` 解析；
- `coreChatDescriptor.stop()` 调用 `chatService.stop()`，接入 `before-quit.ts` 15s 优雅关停；
- `coreChatDescriptor.start()` 订阅 `eventBus.onType("system", "skills.changed", () => chatService.onSkillsChanged())` 并执行重启恢复。

- [ ] **Step 3: 生成 IPC 通道并运行全部边界门禁测试**
Run:
`pnpm --filter @synapse/desktop run generate:ipc`
`pnpm --filter @synapse/desktop run check:ipc-codegen`
`pnpm --filter @synapse/desktop run check:hard-constraints`
`pnpm --filter @synapse/desktop exec vitest run electron/modules/chat/__tests__/ipc.test.ts electron/__tests__/preload.test.ts electron/bootstrap/__tests__/registry.test.ts`
Expected: 全部 PASS。

- [ ] **Step 4: 提交**
```bash
git add desktop/electron/services/chat/index.ts desktop/electron/modules/chat desktop/electron/runtime/event-bus/types.ts desktop/electron/runtime/ipc/electron-adapter.ts desktop/electron/bootstrap desktop/electron/preload.ts desktop/electron/generated/ipc-channels.generated.ts desktop/scripts/build/generate-ipc.mjs desktop/src/types/bridge.ts
git commit -m "feat(chat): 完成 core.chat 服务装配、私有 IPC、EventBus 与 Preload 接线"
```

---

### Task 9: 实现桌面端 `desktop/src/modules/chat/` 核心三栏工作台与流式订阅 Hook

**Files:**
- Create: `desktop/src/modules/chat/hooks/use-chat-stream.ts`
- Create: `desktop/src/modules/chat/components/chat-sidebar.tsx`
- Create: `desktop/src/modules/chat/components/chat-timeline.tsx`
- Create: `desktop/src/modules/chat/components/chat-interaction-cards.tsx`（权限审批条、`AskUserQuestion` 全题校验表单、持久化 Plan 审阅卡片）
- Create: `desktop/src/modules/chat/components/chat-composer.tsx`
- Modify: `desktop/src/modules/chat/index.tsx`（替换 Task 2 占位组件为完整三栏工作台）
- Test: `desktop/src/modules/chat/__tests__/use-chat-stream.test.ts`
- Test: `desktop/src/modules/chat/__tests__/chat-workspace.test.tsx`

**Interfaces:**
- Consumes: `window.synapse.chat.*` (`SynapseBridge["chat"]`), `@synapse/shared/chat-contracts`, `desktop/src/components/ui/*`
- Produces: 完整桌面端「对话」主工作台（左栏线程列表 + 中栏虚拟滚动消息流与交互卡片 + 底部在线控制 Composer）。

- [ ] **Step 1: 阅读桌面 UI 规范文档**
读取 `.claude/rules/design.md`、`.claude/rules/ui-rules.md`、`desktop/components.json` 与 `desktop/src/styles/globals.css`，确保组件选型、标准按钮尺寸、菜单行高、零字面色/渐变与文案简洁度 100% 合规。

- [ ] **Step 2: 写 `use-chat-stream.test.ts` 与 `chat-workspace.test.tsx`**
测试覆盖：
1. `useChatStream` 缓存追帧直至收到 `stream.synchronized` 后一次原子渲染；忽略旧 `attemptId` 的迟到帧；严格按 `seq <= seenSeq` 去重；`assistant.delta` 校验 `offset` 失配时自动触发全量 Snapshot 重同步。
2. `AskUserQuestion` 表单在未答完所有必填题前禁用提交按钮；点击取消显式发送 `decline`；Plan 审阅卡片点击「批准并实施」触发新回合指令；运行中发送自动切换为 Steer（显示排队/已读状态）且提供优雅停止与超时后的强停按钮。
3. 上下文占用条与 Prompt Cache 倒计时正确渲染；点击消息内本地文件路径引用触发 `window.synapse.chat.reference.openDefault` / `showInFolder`。

- [ ] **Step 3: 实现 `use-chat-stream.ts` 与核心三栏 UI 组件**
复用现有 shadcn/Radix UI、Markdown/Shiki 渲染与虚拟滚动组件；Bash 长输出采用折叠卡片按需拉取，不阻塞主渲染；所有按钮遵守标准尺寸规则（仅列表行/紧凑工具栏使用 `sm`/`xs`）。

- [ ] **Step 4: 运行 Renderer 单测与 Typecheck**
Run:
`pnpm --filter @synapse/desktop exec vitest run src/modules/chat/__tests__`
`pnpm --filter @synapse/desktop run typecheck`
Expected: PASS。

- [ ] **Step 5: 提交**
```bash
git add desktop/src/modules/chat
git commit -m "feat(chat): 实现对话三栏主工作台、流式重放 Hook 与全量交互卡片"
```

---

### Task 10: 集成 7 项桌面外围 UI（回滚抽屉、Git 提交、附件、斜杠/快捷输入/知识库、分享导出、独立窗口）

**Files:**
- Create: `desktop/src/modules/chat/components/chat-checkpoint-drawer.tsx`（检查点列表 + Diff 预览 + 两阶段撤销确认 + 快捷 Git 提交弹窗）
- Create: `desktop/src/modules/chat/components/chat-slash-and-tools-menus.tsx`（`/` Skill/命令菜单、快捷输入菜单、知识库插入菜单、单线程 MCP 开关弹窗）
- Create: `desktop/src/modules/chat/components/chat-attachment-strip.tsx`（拖放图片/文件/文件夹暂存条）
- Create: `desktop/src/modules/chat/components/chat-share-export-menu.tsx`（长图分享 & 脱敏诊断 JSON 导出）
- Create: `desktop/src/modules/chat/chat-thread-window-app.tsx`
- Modify: `desktop/src/modules/chat/components/chat-composer.tsx` & `desktop/src/modules/chat/index.tsx`（挂载抽屉、草稿防抖保存、附件条与快捷菜单）
- Modify: `desktop/src/main.tsx:108-129`（新增 `windowType === "chat-thread"` 独立窗口渲染分支）
- Test: `desktop/src/modules/chat/__tests__/chat-peripherals-ui.test.tsx`

**Interfaces:**
- Consumes: `window.synapse.chat.{checkpoint, git, attachment, skill, mcp, draft, export, window}`, `window.synapse.quickInput`, `window.synapse.knowledgeBase`
- Produces: 完整的 7 项桌面实用外围体验与可独立弹出的单线程窗口。

- [ ] **Step 1: 写 `chat-peripherals-ui.test.tsx`**
测试覆盖：
1. 变更抽屉展示隐藏 Git Ref 检查点、单文件 Diff，两阶段撤销先调用 `prepareRewind` 展示受影响文件，用户确认后调用 `confirmRewind`；非 Git 目录明确提示仅覆盖直接文件编辑。
2. 快捷 Git 提交弹窗调用 `git` 状态与提交接口并刷新变更列表。
3. 拖放文件/图片触发 `attachment.stageFiles`；输入框输入 `/` 弹出 `CC/Synapse` Skills 与 Commands；切换线程自动保存并恢复 `chat.drafts`；单线程 MCP 开关调用 `config.update({ disabledMcpServers })`。
4. 点击弹出独立窗口调用 `window.openThreadWindow(threadId)`，`ChatThreadWindowApp` 与主窗口共用 `useChatStream` 实时同步。

- [ ] **Step 2: 实现上述外围组件并挂载 `chat-thread` 独立窗口入口**
确保菜单沿用共享组件默认尺寸、不额外放大行高/内边距；长图分享与诊断导出走 `window.synapse.chat.export.*` 受控路径。

- [ ] **Step 3: 运行前端单测、Lint 与 Typecheck**
Run:
`pnpm --filter @synapse/desktop exec vitest run src/modules/chat/__tests__`
`pnpm --filter @synapse/desktop run lint`
`pnpm --filter @synapse/desktop run typecheck`
Expected: PASS。

- [ ] **Step 4: 提交**
```bash
git add desktop/src/modules/chat desktop/src/main.tsx
git commit -m "feat(chat): 集成检查点回滚抽屉、Git 提交、附件、斜杠菜单、导出与独立窗口"
```

---

### Task 11: 全量验收门禁、打包校验与规则/发布说明同步

**Files:**
- Modify: `docs/agents/capability-registry.md`（更新 System App 计数 `21 → 22`、补录 `chat` 系统应用与老 `agent` 更名「旧版对话」，标明不新增公开 MCP/Workflow/Automation/Deep Link）
- Modify: `RELEASE_NOTES_PENDING.md`（面向用户新增「对话」能力与老「旧版对话」无损保留说明）
- Optional Modify: `desktop/scripts/checks/verify-packaged-asar.mjs`（确认新版 SDK 打包产物校验通过，并补充 `chat-claude-engine.js` 关键路径核验）

**Interfaces:**
- Consumes: Tasks 1–10 全部交付物
- Produces: 可发版、零回归的 Phase 1 完整交付基线。

- [ ] **Step 1: 同步更新 `docs/agents/capability-registry.md` 与 `RELEASE_NOTES_PENDING.md`**
`RELEASE_NOTES_PENDING.md` 仅写面向用户的清晰说明（得到了全新「对话」、旧对话完整保留在「旧版对话」中、Skill 继续选 `CC/Synapse` 即生效等），不写代码路径与提交号。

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

- [ ] **Step 3: 验证正式打包 ASAR 边界（因升级了 `@anthropic-ai/claude-agent-sdk`）**
Run:
```bash
pnpm --filter @synapse/desktop run package:mac:compiled
pnpm --filter @synapse/desktop run check:packaged-asar
```
Expected: 解包后的 `@anthropic-ai/claude-agent-sdk-darwin-*/claude` 与 `agent-runtime/claude-runtime-binary.js` 全部通过校验。

- [ ] **Step 4: 提交**
```bash
git add docs/agents/capability-registry.md RELEASE_NOTES_PENDING.md desktop/scripts/checks/verify-packaged-asar.mjs
git commit -m "docs(chat): 更新能力注册清单与待发布说明并完成 Phase 1 全量验证"
```
