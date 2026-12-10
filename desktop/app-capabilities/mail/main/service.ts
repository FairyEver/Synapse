import type { ShareImageSource } from "../../agent/shared/share"
import { randomUUID } from "node:crypto"
import { Readable } from "node:stream"
import type { DataRepository } from "../../../electron/runtime/data-repo"
import type { ManagedAssetStore } from "../../../electron/runtime/data-repo/assets"
import type { PermissionGuard, AuditSink } from "../../../electron/runtime/security"
import type { IpcInvocationSender } from "../../../electron/runtime/ipc/types"
import { MAIL_INPUT_SCHEMAS, MAIL_RESULT_SCHEMAS } from "../shared/schema"
import { MAIL_DEFINITIONS } from "../shared/capability"
import { parseMailReference } from "../shared/manifest"
import { MAIL_MAX_IMAGE_BYTES, MAIL_POLL_INTERVAL_MS, MAIL_MAX_BODY_BYTES, MAIL_SCHEDULED_RESUME_DELAY_MS } from "../shared/limits"
import { configureAccountSchema, type ConfigureAccount, type MailChanged, type MailOpenRequest, type MailScope } from "../shared/private-schema"
import { MailError, type MailAction, type MailContext, type MailInputs, type MailResults } from "../shared/types"
import { MailContextProvider, createMailAccess } from "./context"
import { MailRepository, yieldToEventLoop } from "./repository"
import { MailAssets } from "./assets"
import { MailAccounts, type StoredAccount } from "./accounts"
import { MailSync, resolveMessage } from "./sync"
import { MailAutomationReceipts } from "./automation-receipts"
import { hasMailReceivedFilters, matchesMailReceivedMetadata } from "../../../automation-trigger-packages/builtin/mail-received/filter"
import { mailReceivedConfigSchema } from "../../../automation-trigger-packages/builtin/mail-received/schema"
import type { MailTriggerContext, MailSourceBoundary } from "../../../electron/services/automation-mail-triggers/types"
import type { MailReceiptRef } from "../../../electron/services/automation-mail-triggers/types"
import { buildExternalMailPayload } from "../../../electron/services/automation-mail-triggers/payload"
import { MailContent } from "./mime"
import { MailSearch } from "./search"
import { MailMutations } from "./mutations"
import { MailDrafts, type StoredDraft } from "./drafts"
import { MailDraftSync } from "./draft-sync"
import { MailSend } from "./send"
import { MailSendOperations } from "./send-reconcile"
import { MailScheduler } from "./scheduled"
import { MailBodyResources, rasterMime } from "./body-resources"
import { MailNotifications } from "./notifications"
import type { MailNotificationAdapter } from "./notification-adapter"
import { createMailProtocols } from "./protocol"
import type { MailProtocols } from "./protocol/types"

export interface MailServiceDeps {
  resolveShareImage?: (ref: string, ctx: MailContext) => Promise<ShareImageSource>
  storage: DataRepository; files: ManagedAssetStore; permissionGuard: PermissionGuard; auditSink: AuditSink
  resolveOwner(): string | null
  events(change: MailChanged, rendererIds: number[]): void
  open(request: MailOpenRequest): Promise<void>
  notifications: MailNotificationAdapter; notificationsSupported?: () => boolean
  diagnostic(code: string, accountId: string): void
  protocols?: MailProtocols
  pickFiles?: (sender?: IpcInvocationSender) => Promise<string[]>
  saveFile?: (name: string, sender?: IpcInvocationSender) => Promise<string | null>
}
export class MailService {
  private identityChanging = false
  private enabled = false
  private initialization: Promise<void> = Promise.resolve()
  private initializedGeneration = -1
  private suspended = false
  private maintenanceTimer: ReturnType<typeof setInterval> | undefined
  private maintenanceTask: Promise<void> | null = null
  private maintenanceCursors: { assets?: string; previews?: string } = {}
  private notificationError: string | null = null
  private accountScopes = new Map<string, AbortController>()
  private composeLeases = new Map<number, { key: string; detach(): void; controller: AbortController }>()
  private subscribers = new Map<number, { ownerId: string; generation: number; detach(): void }>()
  private readonly contexts: MailContextProvider
  private readonly repo: MailRepository
  private readonly assets: MailAssets
  private readonly accounts: MailAccounts
  private readonly content: MailContent
  private readonly sync: MailSync
  private readonly automationReceipts: MailAutomationReceipts
  private readonly search: MailSearch
  private readonly mutations: MailMutations
  private readonly drafts: MailDrafts
  private readonly draftSync: MailDraftSync
  private readonly send: MailSend
  private readonly operations: MailSendOperations
  private readonly scheduler: MailScheduler
  private readonly resources: MailBodyResources
  private readonly notifications: MailNotifications
  constructor(private readonly deps: MailServiceDeps) {
    this.contexts = new MailContextProvider(() => this.identityChanging ? null : deps.resolveOwner())
    const access = createMailAccess(this.contexts, deps.permissionGuard, deps.auditSink)
    this.repo = new MailRepository(deps.storage, ctx => this.contexts.assertCurrent(ctx))
    this.assets = new MailAssets(this.repo, deps.files, access, deps.diagnostic)
    this.accounts = new MailAccounts(this.repo, this.contexts, deps.protocols ?? createMailProtocols(access), access, {
      start: (ctx, id) => this.sync.startAccount(this.scoped({ ...ctx, actor: "sync" }, id), id),
      stop: async (ctx, id) => { this.accountScopes.get(id)?.abort(); this.accountScopes.delete(id); await this.sync.stopAccount(id); await this.draftSync.stopAccount(ctx, id) },
      remove: (ctx, id) => this.assets.removeAccount(ctx, id),
      open: (ctx, accountId) => this.open(ctx, { accountId, configure: true }),
    })
    this.content = new MailContent(this.repo, this.accounts, this.assets, access, event => this.changed(event), deps.resolveShareImage)
    this.resources = new MailBodyResources(this.repo, this.assets, access)
    this.search = new MailSearch(this.repo, (ctx, id, budget) => this.content.readSearchText(ctx, id, budget), (ctx, accountId, id) => this.changed({ ownerId: ctx.ownerId, generation: ctx.generation, accountId, ids: [id], revision: 1 }))
    this.mutations = new MailMutations(this.repo, this.accounts, event => this.changed(event))
    this.drafts = new MailDrafts(this.repo, this.accounts, this.assets, this.content, {
      schedule: (ctx, id) => this.draftSync.enqueue({ ...ctx, actor: "sync" }, id),
      changed: (ctx, id) => { void this.repo.get(ctx, "drafts", id).then(row => this.changed({ ownerId: ctx.ownerId, generation: ctx.generation, accountId: row.accountId, ids: [id], revision: row.revision })).catch(() => deps.diagnostic("DRAFT_EVENT_EXPIRED", id)) },
      removeRemote: (ctx, draft) => this.draftSync.removeRemote(ctx, draft),
    })
    this.draftSync = new MailDraftSync(this.repo, this.accounts, this.assets, this.drafts, deps.diagnostic)
    this.operations = new MailSendOperations(this.repo, this.accounts, this.assets, this.drafts)
    this.send = new MailSend(this.repo, this.accounts, this.assets, this.drafts, this.operations)
    this.notifications = new MailNotifications(this.repo, this.accounts, deps.notifications, (ctx, target) => this.open(ctx, { accountId: target.accountId, messageId: target.messageId ?? undefined, scheduledId: target.scheduledId ?? undefined, view: target.view }), (code, id) => { this.notificationError = code; deps.diagnostic(code, id) }, access)
    this.scheduler = new MailScheduler(this.repo, this.accounts, this.assets, this.drafts, this.send, {
      changed: e => this.changed(e),
      draftRestored: (ctx, draftId) => this.draftSync.enqueue({ ...ctx, actor: "sync" }, draftId),
      notify: (ctx, input) => this.notifications.notifyScheduled(ctx, input),
      diagnostic: deps.diagnostic,
      context: actor => this.context(actor),
      scoped: (ctx, accountId) => this.scoped(ctx, accountId),
    })
    this.sync = new MailSync(this.repo, this.accounts, { changed: e => this.changed(e), inbox: (ctx, delta) => this.notifications.accept(ctx, delta), error: deps.diagnostic, draft: async (ctx, id) => { await this.drafts.indexRemote(ctx, id) }, drafts: async (ctx, accountId, ids) => { await this.drafts.indexRemoteBatch(ctx, accountId, ids) } })
    this.automationReceipts = new MailAutomationReceipts(this.repo, this.accounts, this.sync)
  }
  private automationContext(context: MailTriggerContext): MailContext {
    context.signal.throwIfAborted()
    const ctx = this.context("sync")
    if (ctx.ownerId !== context.identity.ownerId) throw new MailError("UNAVAILABLE", "邮箱身份已变化")
    return { ...ctx, signal: AbortSignal.any([ctx.signal, context.signal]) }
  }
  prepareAutomationReceipts(context: MailTriggerContext, accountId?: string) {
    return this.automationReceipts.prepare(this.automationContext(context), accountId)
  }
  async automationAccountIds(context: MailTriggerContext): Promise<string[]> {
    const ctx = this.automationContext(context), ids: string[] = []; let cursor: string | undefined
    do {
      const page = await this.execute(ctx, "account.list", { limit: 100, cursor }); ids.push(...page.items.map(account => account.id)); cursor = page.nextCursor ?? undefined
    } while (cursor)
    return ids
  }
  scanAutomationReceipts(context: MailTriggerContext, boundary: MailSourceBoundary, cursor: string, limit: number) {
    return this.automationReceipts.scan(this.automationContext(context), boundary, cursor, limit)
  }
  async matchesAutomationReceiptFilter(context: MailTriggerContext, receipt: MailReceiptRef, triggerConfig: Record<string, unknown>): Promise<boolean> {
    const parsed = mailReceivedConfigSchema.safeParse(triggerConfig)
    if (!parsed.success || !hasMailReceivedFilters(parsed.data)) return true
    const ctx = this.automationContext(context)
    if (!receipt.messageId || !receipt.locator) throw new MailError("UNAVAILABLE", "邮件引用不可用")
    const row = await resolveMessage(this.repo, ctx, receipt.messageId)
    if ((await this.accounts.get(ctx, row.accountId)).paused) throw new MailError("ACCOUNT_PAUSED", "邮箱已暂停，请恢复后处理新信")
    if (row.data.originReceiptKey !== receipt.receiptKey || row.accountId !== receipt.locator.accountId) throw new MailError("STALE_TARGET", "邮件身份已变化")
    if (row.data.summary.metadataTruncated) return false
    return matchesMailReceivedMetadata(parsed.data, {
      fromAddresses: row.data.summary.from.map(address => address.address),
      subject: row.data.summary.subject,
      hasReferences: row.data.headers.references.length > 0,
    })
  }
  async readAutomationReceipt(context: MailTriggerContext, receipt: MailReceiptRef) {
    const ctx = this.automationContext(context)
    if (!receipt.messageId || !receipt.locator) throw new MailError("UNAVAILABLE", "邮件引用不可用")
    let row = await resolveMessage(this.repo, ctx, receipt.messageId)
    if ((await this.accounts.get(ctx, row.accountId)).paused) throw new MailError("ACCOUNT_PAUSED", "邮箱已暂停，请恢复后处理新信")
    if (row.data.originReceiptKey !== receipt.receiptKey || row.accountId !== receipt.locator.accountId) throw new MailError("STALE_TARGET", "邮件身份已变化")
    if (!row.data.summary.receivedAt) {
      const locator = row.data.summary.locator
      await this.sync.runOnce(ctx, row.accountId, locator.folderId, false, false, { min: locator.uid, max: locator.uid })
      row = await resolveMessage(this.repo, ctx, receipt.messageId)
      if (!row.data.summary.receivedAt) throw new MailError("RECEIPT_TIME_UNAVAILABLE", "邮件收件时间尚不可确认")
    }
    const detail = await this.execute(ctx, "message.get", { messageId: row.id })
    let cursor: string | undefined, bodyRef: string | undefined, body = "", complete = false
    do {
      const chunk = await this.execute(ctx, "body.read_chunk", { messageId: row.id, cursor, bodyRef })
      if (chunk.truncated) throw new MailError("LIMIT_EXCEEDED", "邮件正文不完整")
      body += chunk.text
      if (Buffer.byteLength(body) > MAIL_MAX_BODY_BYTES) throw new MailError("LIMIT_EXCEEDED", "邮件正文超过大小上限")
      complete = chunk.complete
      if (!complete && (!chunk.nextCursor || chunk.nextCursor === cursor)) throw new MailError("BODY_UNAVAILABLE", "邮件正文读取未完成")
      cursor = chunk.nextCursor ?? undefined; bodyRef = chunk.bodyRef
    } while (!complete)
    const account = await this.execute(ctx, "account.get", { accountId: row.accountId })
    this.contexts.assertCurrent(ctx)
    return buildExternalMailPayload(detail, body, account)
  }
  context(actor: MailContext["actor"]): MailContext { return this.contexts.current(actor) }
  scope(sender?: IpcInvocationSender): MailScope {
    const current = this.contexts.status()
    if (sender && !sender.isDestroyed() && current.ownerId) {
      this.subscribers.get(sender.id)?.detach()
      const detach = sender.onDestroyed(() => this.subscribers.delete(sender.id))
      this.subscribers.set(sender.id, { ownerId: current.ownerId, generation: current.generation, detach })
    }
    return { ...current, notificationsSupported: this.deps.notificationsSupported?.() ?? false, notificationError: this.notificationError }
  }
  private changed(event: MailChanged): void {
    const current = this.contexts.status()
    if (event.ownerId !== current.ownerId || event.generation !== current.generation) return
    const ids = [...this.subscribers].filter(([, scope]) => scope.ownerId === event.ownerId && scope.generation === event.generation).map(([id]) => id)
    this.deps.events(event, ids)
  }
  private scoped(ctx: MailContext, accountId: string): MailContext {
    let controller = this.accountScopes.get(accountId)
    if (!controller || controller.signal.aborted) { controller = new AbortController(); this.accountScopes.set(accountId, controller) }
    return { ...ctx, signal: AbortSignal.any([ctx.signal, controller.signal]) }
  }
  private async actionContext(ctx: MailContext, input: Record<string, unknown>): Promise<MailContext> {
    let accountId = typeof input.accountId === "string" ? input.accountId : undefined
    for (const [key, entity] of [["draftId", "drafts"], ["messageId", "messages"], ["assetId", "assets"], ["operationId", "operations"], ["previewId", "previews"], ["scheduledId", "scheduled"], ["jobId", "sync-state"]] as const) {
      if (!accountId && typeof input[key] === "string") {
        let row = await this.repo.find(ctx, entity, input[key])
        if (!row && key === "jobId") row = await this.repo.find(ctx, "search-tasks", input[key])
        accountId = row?.accountId
      }
    }
    if (!accountId && typeof input.reference === "string") accountId = (await resolveMessage(this.repo, ctx, parseMailReference(input.reference)!)).accountId
    return accountId ? this.scoped(ctx, accountId) : ctx
  }
  private async open(ctx: MailContext, target: { accountId?: string; messageId?: string; scheduledId?: string; view?: "scheduled"; configure?: boolean }): Promise<void> {
    if (target.accountId) await this.accounts.get(ctx, target.accountId)
    if (target.messageId) await resolveMessage(this.repo, ctx, target.messageId)
    this.contexts.assertCurrent(ctx)
    await this.deps.open({ requestId: randomUUID(), ownerId: ctx.ownerId, generation: ctx.generation, ...target })
    this.contexts.assertCurrent(ctx)
  }
  async openMessage(messageId: string): Promise<void> { const ctx = this.context("ui"), row = await resolveMessage(this.repo, ctx, messageId); await this.open(ctx, { accountId: row.accountId, messageId }) }
  async configure(input: ConfigureAccount) { const ctx = this.context("ui"); const result = await this.accounts.configure(ctx, configureAccountSchema.parse(input)); this.changed({ ownerId: ctx.ownerId, generation: ctx.generation, accountId: result.id, ids: [result.id], revision: result.revision }); return result }
  async beforeIdentityChange(): Promise<void> {
    for (const lease of this.composeLeases.values()) { lease.controller.abort(); lease.detach(); this.assets.release(lease.key) }
    this.composeLeases.clear()
    this.identityChanging = true; this.contexts.refreshIdentity(); this.resources.clear(); this.notifications.dispose()
    for (const c of this.accountScopes.values()) c.abort()
    this.accountScopes.clear()
    for (const s of this.subscribers.values()) s.detach()
    this.subscribers.clear()
    this.stopMaintenance()
    await Promise.all([this.sync.dispose(), this.search.dispose(), this.draftSync.dispose(), this.scheduler.dispose(), this.maintenanceTask])
    this.maintenanceCursors = {}
  }
  identityChanged(): void { this.identityChanging = false; this.contexts.refreshIdentity(); if (this.enabled) this.initializeBackground() }
  private initializeBackground(): void {
    const state = this.contexts.status()
    if (!state.ownerId || state.generation === this.initializedGeneration) return
    this.initializedGeneration = state.generation
    const ctx = this.context("sync")
    this.initialization = this.initialization.catch(() => undefined).then(async () => {
      await yieldToEventLoop()
      this.contexts.assertCurrent(ctx)
      await this.accounts.recover(ctx); await this.mutations.recover(ctx); await this.operations.recover(ctx); await this.drafts.recover(ctx); await this.scheduler.recover(ctx)
      await this.accounts.recoverCredentials(ctx); await this.assets.recover(ctx); await this.send.expire(ctx)
      if (!this.suspended) { await this.sync.resume(ctx); await this.resumeDraftSync(ctx); await this.scheduler.start(ctx); this.startMaintenance(ctx) }
    }).catch(() => { if (!ctx.signal.aborted) this.deps.diagnostic("MAIL_RECOVERY_FAILED", "mail") })
  }
  private async resumeDraftSync(ctx: MailContext): Promise<void> {
    let cursor: string | undefined
    do {
      if (this.suspended) return
      const page = await this.repo.page<StoredDraft>(ctx, "drafts", { cursor, limit: 100 })
      for (const row of page.items) if (row.data.state === "editing" && row.data.syncState !== "synced") this.draftSync.enqueue(ctx, row.id)
      cursor = page.nextCursor ?? undefined
    } while (cursor)
  }
  private stopMaintenance(): void { clearInterval(this.maintenanceTimer); this.maintenanceTimer = undefined }
  private startMaintenance(ctx: MailContext): void {
    this.stopMaintenance()
    this.maintenanceTimer = setInterval(() => {
      if (this.maintenanceTask || ctx.signal.aborted || this.suspended) return
      this.maintenanceTask = (async () => {
        const previews = await this.send.expire(ctx, this.maintenanceCursors.previews)
        this.maintenanceCursors.previews = previews.nextCursor ?? undefined
        const assets = await this.assets.recover(ctx, this.maintenanceCursors.assets)
        this.maintenanceCursors.assets = assets.nextCursor ?? undefined
        await this.scheduler.tick(ctx)
      })().catch(() => { if (!ctx.signal.aborted) this.deps.diagnostic("MAIL_MAINTENANCE_FAILED", "mail") }).finally(() => { this.maintenanceTask = null })
    }, MAIL_POLL_INTERVAL_MS)
    this.maintenanceTimer.unref?.()
  }
  startBackground(): void { this.enabled = true; this.initializeBackground() }
  async suspend(): Promise<void> { this.suspended = true; this.stopMaintenance(); await Promise.all([this.sync.suspend(), this.draftSync.dispose(), this.scheduler.suspend(), this.maintenanceTask]) }
  async resume(): Promise<void> { this.suspended = false; if (this.contexts.status().ownerId) { const ctx = this.context("sync"); await this.sync.resume(ctx); await this.resumeDraftSync(ctx); this.scheduler.resume(ctx, MAIL_SCHEDULED_RESUME_DELAY_MS); this.startMaintenance(ctx) } }
  async dispose(): Promise<void> { this.enabled = false; await this.beforeIdentityChange(); await this.initialization; this.notifications.dispose(); this.contexts.dispose() }
  async imageGrant(messageId: string, assetId: string) { const ctx = await this.actionContext(this.context("ui"), { messageId }), message = await resolveMessage(this.repo, ctx, messageId), asset = await this.assets.info(ctx, assetId); if (asset.messageId !== messageId || asset.accountId !== message.accountId) throw new MailError("UNAVAILABLE", "图片不属于当前邮件"); await this.content.ensureAsset(ctx, assetId, MAIL_MAX_IMAGE_BYTES); return { token: await this.resources.issue(ctx, messageId, assetId) } }
  async imageRead(messageId: string, token: string) { const ctx = await this.actionContext(this.context("ui"), { messageId }); return this.resources.read(ctx, messageId, token) }
  async imageRemote(messageId: string, url: string, allowed: boolean) { const ctx = await this.actionContext(this.context("ui"), { messageId }); return this.resources.remote(ctx, messageId, url, allowed) }
  async importImage(accountId: string, base64: string) {
    const ctx = this.scoped(this.context("ui"), accountId), bytes = Buffer.from(base64, "base64"), mime = rasterMime(bytes)
    if (!mime || bytes.length > MAIL_MAX_IMAGE_BYTES) throw new MailError("IMAGE_BLOCKED", "图片格式或大小不受支持")
    return this.assets.put(ctx, Readable.from([bytes]), { accountId, name: `image.${mime.split("/")[1]}`, mime }, MAIL_MAX_IMAGE_BYTES)
  }
  private composeContext(accountId: string, sender?: IpcInvocationSender) {
    if (!sender || sender.isDestroyed()) throw new MailError("UNAVAILABLE", "写信窗口已关闭")
    const ctx = this.scoped(this.context("ui"), accountId)
    let lease = this.composeLeases.get(sender.id)
    if (!lease) {
      const key = `${ctx.ownerId}:${ctx.generation}:${sender.id}`, controller = new AbortController()
      const detach = sender.onDestroyed(() => { controller.abort(); this.assets.release(key); this.composeLeases.delete(sender.id) })
      lease = { key, detach, controller }; this.composeLeases.set(sender.id, lease)
    }
    return { ctx: { ...ctx, signal: AbortSignal.any([ctx.signal, lease.controller.signal]) }, key: lease.key }
  }
  async retainComposeAssets(accountId: string, assetIds: string[], sender?: IpcInvocationSender) {
    const { ctx, key } = this.composeContext(accountId, sender)
    await this.accounts.get(ctx, accountId)
    await this.assets.hold(ctx, key, accountId, assetIds)
    return { success: true as const }
  }
  async prepareDraft(input: MailInputs["draft.create"], sender?: IpcInvocationSender) {
    const { ctx, key } = this.composeContext(input.accountId, sender)
    const draft = await this.drafts.prepare(ctx, input)
    await this.assets.hold(ctx, key, input.accountId, [...draft.assetIds, ...draft.inlineImages.map(image => image.assetId)])
    return draft
  }
  async commitDraft(input: import("../shared/private-schema").DraftCommit) {
    const ctx = await this.actionContext(this.context("ui"), { accountId: input.content.accountId })
    return this.drafts.commit(ctx, input)
  }
  async composeImageAsset(accountId: string, assetId: string) {
    const ctx = this.scoped(this.context("ui"), accountId)
    await this.accounts.get(ctx, accountId)
    const asset = await this.assets.info(ctx, assetId)
    if (asset.accountId !== accountId) throw new MailError("UNAVAILABLE", "图片不属于此邮箱")
    const bytes = await this.assets.read(ctx, assetId, MAIL_MAX_IMAGE_BYTES), mime = rasterMime(bytes)
    if (!mime) throw new MailError("IMAGE_BLOCKED", "图片格式不可显示")
    return { mime, base64: bytes.toString("base64") }
  }
  async draftImageAsset(draftId: string, assetId: string) {
    const ctx = await this.actionContext(this.context("ui"), { draftId }), draft = await this.drafts.get(ctx, draftId)
    if (!draft.inlineImages.some(image => image.assetId === assetId)) throw new MailError("UNAVAILABLE", "图片不属于当前草稿")
    const bytes = await this.assets.read(ctx, assetId, MAIL_MAX_IMAGE_BYTES), mime = rasterMime(bytes)
    if (!mime) throw new MailError("IMAGE_BLOCKED", "图片格式不可显示")
    return { mime, base64: bytes.toString("base64") }
  }
  async pickAttachments(accountId: string, sender?: IpcInvocationSender) {
    const ctx = this.scoped(this.context("ui"), accountId); await this.accounts.get(ctx, accountId)
    const paths = await this.deps.pickFiles?.(sender) ?? [], results = []
    for (const filePath of paths) results.push(await this.execute(ctx, "attachment.import_local", { accountId, filePath }))
    return results
  }
  async saveAttachment(assetId: string, sender?: IpcInvocationSender) {
    const ctx = await this.actionContext(this.context("ui"), { assetId }), asset = await this.assets.info(ctx, assetId)
    const outputPath = await this.deps.saveFile?.(asset.name, sender)
    return outputPath ? this.execute(ctx, "attachment.download_file", { assetId, outputPath }) : null
  }
  async scheduledBody(scheduledId: string) {
    const ctx = await this.actionContext(this.context("ui"), { scheduledId })
    return this.scheduler.readBody(ctx, scheduledId)
  }
  async execute<K extends MailAction>(context: MailContext, action: K, input: MailInputs[K]): Promise<MailResults[K]> {
    this.contexts.assertCurrent(context)
    const parsed = MAIL_INPUT_SCHEMAS[action].parse(input)
    const ctx = action.startsWith("account.") ? context : await this.actionContext(context, parsed)
    let result: unknown
    switch (action) {
      case "account.list": result = await this.accounts.execute(ctx, "account.list", parsed as MailInputs["account.list"]); break
      case "account.get": result = await this.accounts.execute(ctx, "account.get", parsed as MailInputs["account.get"]); break
      case "account.open": result = await this.accounts.execute(ctx, "account.open", parsed as MailInputs["account.open"]); break
      case "account.update": result = await this.accounts.execute(ctx, "account.update", parsed as MailInputs["account.update"]); break
      case "account.inspect": result = await this.accounts.execute(ctx, "account.inspect", parsed as MailInputs["account.inspect"]); break
      case "account.pause": result = await this.accounts.execute(ctx, "account.pause", parsed as MailInputs["account.pause"]); break
      case "account.resume": result = await this.accounts.execute(ctx, "account.resume", parsed as MailInputs["account.resume"]); break
      case "account.delete": result = await this.accounts.execute(ctx, "account.delete", parsed as MailInputs["account.delete"]); break
      case "folder.list": result = await this.mutations.listFolders(ctx, parsed as MailInputs["folder.list"]); break
      case "folder.create": result = await this.mutations.execute(ctx, "folder.create", parsed as MailInputs["folder.create"]); break
      case "folder.rename": result = await this.mutations.execute(ctx, "folder.rename", parsed as MailInputs["folder.rename"]); break
      case "folder.delete": result = await this.mutations.execute(ctx, "folder.delete", parsed as MailInputs["folder.delete"]); break
      case "folder.update": result = await this.mutations.execute(ctx, "folder.update", parsed as MailInputs["folder.update"]); break
      case "sync.start": result = await this.sync.start(ctx, parsed as MailInputs["sync.start"]); break
      case "sync.get": result = await this.sync.get(ctx, parsed as MailInputs["sync.get"]); break
      case "sync.cancel": result = await this.sync.cancel(ctx, parsed as MailInputs["sync.cancel"]); break
      case "message.list": result = await this.search.listMessages(ctx, parsed as MailInputs["message.list"]); break
      case "message.get": result = await this.content.detail(ctx, "messageId" in parsed ? parsed.messageId! : parseMailReference((parsed as MailInputs["message.get"] & { reference: string }).reference)!); break
      case "message.count": result = await this.search.countMessages(ctx, parsed as MailInputs["message.count"]); break
      case "message.update": result = await this.mutations.execute(ctx, "message.update", parsed as MailInputs["message.update"]); break
      case "message.move": result = await this.mutations.execute(ctx, "message.move", parsed as MailInputs["message.move"]); break
      case "message.delete": result = await this.mutations.execute(ctx, "message.delete", parsed as MailInputs["message.delete"]); break
      case "message.restore": result = await this.mutations.execute(ctx, "message.restore", parsed as MailInputs["message.restore"]); break
      case "search.start": result = await this.search.execute(ctx, "search.start", parsed as MailInputs["search.start"]); break
      case "search.get": result = await this.search.execute(ctx, "search.get", parsed as MailInputs["search.get"]); break
      case "search.resume": result = await this.search.execute(ctx, "search.resume", parsed as MailInputs["search.resume"]); break
      case "search.cancel": result = await this.search.execute(ctx, "search.cancel", parsed as MailInputs["search.cancel"]); break
      case "draft.list": result = await this.drafts.execute(ctx, "draft.list", parsed as MailInputs["draft.list"]); break
      case "draft.get": result = await this.drafts.execute(ctx, "draft.get", parsed as MailInputs["draft.get"]); break
      case "draft.create": result = await this.drafts.execute(ctx, "draft.create", parsed as MailInputs["draft.create"]); break
      case "draft.update": result = await this.drafts.execute(ctx, "draft.update", parsed as MailInputs["draft.update"]); break
      case "draft.delete": result = await this.drafts.execute(ctx, "draft.delete", parsed as MailInputs["draft.delete"]); break
      case "attachment.import_local": result = await this.content.executeAttachment(ctx, "attachment.import_local", parsed as MailInputs["attachment.import_local"]); break
      case "attachment.list": result = await this.content.executeAttachment(ctx, "attachment.list", parsed as MailInputs["attachment.list"]); break
      case "attachment.get": result = await this.content.executeAttachment(ctx, "attachment.get", parsed as MailInputs["attachment.get"]); break
      case "attachment.download_file": result = await this.content.executeAttachment(ctx, "attachment.download_file", parsed as MailInputs["attachment.download_file"]); break
      case "attachment.delete": result = await this.content.executeAttachment(ctx, "attachment.delete", parsed as MailInputs["attachment.delete"]); break
      case "message.extract_to_file": result = await this.content.executeAttachment(ctx, "message.extract_to_file", parsed as MailInputs["message.extract_to_file"]); break
      case "body.read_chunk": result = await this.content.readChunk(ctx, parsed as MailInputs["body.read_chunk"]); break
      case "send.preview": result = await this.send.preview(ctx, parsed as MailInputs["send.preview"]); break
      case "message.send": result = await this.send.submit(ctx, parsed as MailInputs["message.send"]); break
      case "scheduled.create": result = await this.scheduler.execute(ctx, "scheduled.create", parsed as MailInputs["scheduled.create"]); break
      case "scheduled.list": result = await this.scheduler.execute(ctx, "scheduled.list", parsed as MailInputs["scheduled.list"]); break
      case "scheduled.get": result = await this.scheduler.execute(ctx, "scheduled.get", parsed as MailInputs["scheduled.get"]); break
      case "scheduled.update": result = await this.scheduler.execute(ctx, "scheduled.update", parsed as MailInputs["scheduled.update"]); break
      case "scheduled.cancel": result = await this.scheduler.execute(ctx, "scheduled.cancel", parsed as MailInputs["scheduled.cancel"]); break
      case "scheduled.send": result = await this.scheduler.execute(ctx, "scheduled.send", parsed as MailInputs["scheduled.send"]); break
      case "operation.list": result = await this.operations.list(ctx, parsed as MailInputs["operation.list"]); break
      case "operation.get": result = await this.operations.get(ctx, parsed as MailInputs["operation.get"]); break
      case "cache.clear": result = await this.assets.clearCache(ctx, (parsed as MailInputs["cache.clear"]).accountId); break
    }
    this.contexts.assertCurrent(ctx)
    const output = MAIL_RESULT_SCHEMAS[action].parse(result) as MailResults[K]
    if (MAIL_DEFINITIONS[action].mutates && "accountId" in parsed && typeof parsed.accountId === "string") this.changed({ ownerId: ctx.ownerId, generation: ctx.generation, accountId: parsed.accountId, ids: [], revision: 1 })
    return output
  }
}
