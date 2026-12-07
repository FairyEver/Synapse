import { createMailInternalCapabilityDispatcher } from "../../capabilities/mail-internal-dispatcher"
import { mkdir, mkdtemp, readFile, readdir, rm, truncate, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const accountLogger = vi.hoisted(() => {
  const logger = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
  }
  logger.child.mockReturnValue(logger)
  return logger
})

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => path.join(os.tmpdir(), `synapse-account-${name}`),
    getAppPath: () => path.join(os.tmpdir(), "synapse-account-app"),
    getName: () => "synapse-test",
    getVersion: () => "0.0.0-test",
    isPackaged: false,
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, "utf8"),
    decryptString: (cipher: Buffer) => cipher.toString("utf8"),
  },
  shell: {
    openExternal: vi.fn().mockResolvedValue(undefined),
  },
}))

vi.mock("../log-store", () => ({
  createMainLogger: () => accountLogger,
}))

import {
  EncryptedJsonNamespace,
  type SafeStorage,
} from "../../runtime/data-repo/backends/encrypted-json"
import type { SynapseAccountProfile, SynapseAccountState } from "../../../src/types/account"
import { DRIVE_MAX_FILE_BYTES, DRIVE_PUBLIC_ASSET_IMAGE_UNSUPPORTED_FORMAT_MESSAGE, DRIVE_PUBLIC_ASSET_UNSUPPORTED_FORMAT_MESSAGE, type DashboardWebhookDto, type DriveItemDto, type DrivePublicAssetDto, type DriveSiteDto, type DriveUploadPrepareResult } from "@synapse/shared"
import { SYNAPSE_DESKTOP_DEPLOYMENT_CONFIG } from "../../generated/deployment-config.generated"
import { AccountService } from "../account-service"
import { TodoCloudService } from "../../../app-capabilities/todos/main/service"
import { todoFixture } from "../../../app-capabilities/todos/main/__tests__/fixtures"

type PersistedAccountForTest = Record<string, unknown> & {
  refreshToken?: string
  accessTokenExpiresAt?: string
  lastProfile?: SynapseAccountProfile
  activeAttempt?: {
    state: string
    codeVerifier: string
    apiBaseUrl: string
    createdAt: string
    expiresAt: string
  }
}

function makeFakeSafeStorage(available = true): SafeStorage {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plaintext) => Buffer.from(plaintext, "utf8"),
    decryptString: (cipher) => cipher.toString("utf8"),
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function textResponse(body: string, status = 500): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain" },
  })
}

function httpError(message: string, status = 400): Error & { readonly status: number } {
  return Object.assign(new Error(message), { status })
}

function failingDownloadResponse(): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("partial"))
      controller.error(new Error("download interrupted"))
    },
  })
  return new Response(body)
}

const storedProfile: SynapseAccountProfile = {
  user: { id: "u1", email: "u@example.com", handle: "u1", status: "active" },
  syncedAt: "2026-05-28T00:00:00.000Z",
}

const expectedPublicAppUrl = SYNAPSE_DESKTOP_DEPLOYMENT_CONFIG.publicAppUrl
const expectedApiBaseUrl = SYNAPSE_DESKTOP_DEPLOYMENT_CONFIG.apiBaseUrl
const expectedApiMode = new URL(expectedApiBaseUrl).hostname === "localhost" ? "development" : "production"

function expectedApiUrl(path: string): string {
  return `${expectedApiBaseUrl}${path}`
}

function webhookFixture(id: string): DashboardWebhookDto {
  return {
    id,
    publicId: `wh_${id}`,
    name: `Webhook ${id}`,
    enabled: true,
    url: null,
    maskedUrl: `https://synapse.test/webhooks/wh_${id}/***`,
    createdAt: "2026-06-06T10:00:00.000Z",
    updatedAt: "2026-06-06T10:00:00.000Z",
  }
}

async function createTestAccountService(input: {
  fetch?: typeof fetch
  isPackaged?: boolean
  safeStorage?: SafeStorage
} = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-account-test-"))
  const namespace = new EncryptedJsonNamespace<PersistedAccountForTest>({
    name: "core.account",
    schemaVersion: 1,
    backend: "encrypted-json",
    filePath: path.join(dir, "core.account.bin"),
    safeStorage: input.safeStorage ?? makeFakeSafeStorage(),
  })
  const openExternal = vi.fn().mockResolvedValue(undefined)
  const service = new AccountService({
    namespace,
    fetch: input.fetch ?? vi.fn(),
    openExternal,
    isPackaged: input.isPackaged ?? false,
  })
  return { namespace, openExternal, service }
}

describe("AccountService", () => {
  it.each([
    { name: "empty", size: 0, message: "附件不能为空。" },
    { name: "oversized", size: 20 * 1024 * 1024 + 1, message: "20 MB" },
  ])("explains why a local $name mail attachment is rejected without uploading it", async ({ name, size, message }) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-mail-attachment-test-"))
    const filePath = path.join(dir, `${name}.bin`)
    try {
      await writeFile(filePath, Buffer.alloc(0))
      if (size) await truncate(filePath, size)
      const fetch = vi.fn()
      const { service } = await createTestAccountService({ fetch })
      await expect(service.executeMailOperation({ kind: "attachmentLocal", filePath })).rejects.toThrow(message)
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it.each(["list", "clear"] as const)("does not retry history %s with a different account or a new login session", async (operation) => {
    for (const nextId of ["u2", "u1"]) {
      let finish!: (response: Response) => void
      const fetch = vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve })).mockResolvedValue(jsonResponse({ ok: true, items: [], nextCursor: null }))
      const { service } = await createTestAccountService({ fetch })
      const internal = service as unknown as { accessToken: string | null; state: SynapseAccountState; authRevision: number }
      internal.accessToken = "old-token"; internal.state = { status: "authenticated", connectivity: "online", profile: storedProfile }
      const pending = operation === "list" ? service.listDriveBrowsingHistory() : service.clearDriveBrowsingHistory()
      const rejected = expect(pending).rejects.toThrow()
      internal.authRevision += 1; internal.accessToken = "new-token"
      internal.state = { status: "authenticated", connectivity: "online", profile: { ...storedProfile, user: { ...storedProfile.user, id: nextId } } }
      const refresh = vi.spyOn(service, "refreshFromStorage").mockResolvedValue(internal.state)
      finish(jsonResponse({ message: "expired" }, 401)); await rejected
      expect(fetch).toHaveBeenCalledTimes(1); expect(refresh).not.toHaveBeenCalled()
    }
  })

  it("retries a history clear after refreshing the same account and login session", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(jsonResponse({ message: "expired" }, 401)).mockResolvedValueOnce(jsonResponse({ ok: true }))
    const { service } = await createTestAccountService({ fetch })
    const internal = service as unknown as { accessToken: string | null; state: SynapseAccountState }
    internal.accessToken = "old-token"; internal.state = { status: "authenticated", connectivity: "online", profile: storedProfile }
    vi.spyOn(service, "refreshFromStorage").mockImplementation(async () => { internal.accessToken = "fresh-token"; return internal.state })
    await expect(service.clearDriveBrowsingHistory()).resolves.toEqual({ ok: true })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe("Bearer fresh-token")
  })

  it("does not send a queued history clear after refresh changes the account", async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse({ ok: true }))
    const { service } = await createTestAccountService({ fetch })
    const internal = service as unknown as { accessToken: string | null; state: SynapseAccountState }
    internal.state = { status: "authenticated", connectivity: "online", profile: storedProfile }
    vi.spyOn(service, "refreshFromStorage").mockImplementation(async () => {
      internal.accessToken = "other-token"
      internal.state = { status: "authenticated", connectivity: "online", profile: { ...storedProfile, user: { ...storedProfile.user, id: "other" } } }
      return internal.state
    })
    await expect(service.clearDriveBrowsingHistory()).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })

  it("lists and clears only authenticated browsing history, preserving query and errors", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(jsonResponse({ items: [], nextCursor: "next" }))
      .mockResolvedValueOnce(jsonResponse({ ok: true })).mockResolvedValueOnce(jsonResponse({ message: "history unavailable" }, 503))
    const { service } = await createTestAccountService({ fetch })
    ;(service as unknown as { accessToken: string }).accessToken = "access-1"
    expect(await service.listDriveBrowsingHistory({ query: "文档 & author", kind: "document", cursor: "cursor/1", limit: 25 })).toEqual({ items: [], nextCursor: "next" })
    const url = new URL(fetch.mock.calls[0][0])
    expect(url.pathname).toBe("/api/drive/browsing-history")
    expect(Object.fromEntries(url.searchParams)).toEqual({ query: "文档 & author", kind: "document", cursor: "cursor/1", limit: "25" })
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer access-1")
    expect(fetch.mock.calls[0][1].headers["x-synapse-drive-history-time-zone"]).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
    await service.clearDriveBrowsingHistory()
    expect(fetch.mock.calls[1][1].method).toBe("DELETE")
    await expect(service.listDriveBrowsingHistory()).rejects.toThrow("history unavailable")
  })

  it("chunks batch item reads, preserves per-item failures and sends no single-item requests", async () => {
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const { itemIds } = JSON.parse(String(init?.body)) as { itemIds: string[] }
      return jsonResponse({ results: itemIds.map((itemId) => itemId === "missing"
        ? { itemId, data: null, error: { status: 404, code: "NOT_FOUND", message: "missing" } }
        : { itemId, error: null, data: { item: driveItem({ id: itemId }), ancestors: [], currentVersionId: "current", etag: "etag" } }) })
    })
    const { service } = await createTestAccountService({ fetch: fetch as typeof globalThis.fetch })
    ;(service as unknown as { accessToken: string }).accessToken = "access-1"
    const ids = [...Array.from({ length: 100 }, (_, index) => `item-${index}`), "missing"]
    const result = await service.getDriveItemsBatch(ids)
    expect(result.results).toHaveLength(101)
    expect(result.results[0]).toMatchObject({ data: { currentVersionId: "current" } })
    expect(result.results[100]).toMatchObject({ data: null, error: { status: 404 } })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls.every(([url, init]) => String(url).endsWith("/drive/items/batch") && init?.method === "POST")).toBe(true)
  })

  it("rejects incomplete batch responses without treating missing results as deleted items", async () => {
    const fetch = vi.fn(async () => jsonResponse({ results: [] }))
    const { service } = await createTestAccountService({ fetch: fetch as typeof globalThis.fetch })
    ;(service as unknown as { accessToken: string }).accessToken = "access-1"
    const result = await service.getDriveItemsBatch(["unreturned"])
    expect(result.results).toEqual([expect.objectContaining({ itemId: "unreturned", data: null, error: expect.objectContaining({ status: 502 }) })])
  })

  it("classifies invalid batch JSON as a protocol error", async () => {
    const fetch = vi.fn(async () => new Response("{invalid", { status: 200 }))
    const { service } = await createTestAccountService({ fetch: fetch as typeof globalThis.fetch })
    ;(service as unknown as { accessToken: string }).accessToken = "access-1"
    const result = await service.getDriveItemsBatch(["a"])
    expect(result.results[0]).toMatchObject({ data: null, error: { status: 502 } })
  })

  it("does not treat an unavailable batch endpoint as missing Drive items", async () => {
    const fetch = vi.fn(async () => new Response("Cannot POST /api/drive/items/batch", { status: 404 }))
    const { service } = await createTestAccountService({ fetch: fetch as typeof globalThis.fetch })
    ;(service as unknown as { accessToken: string }).accessToken = "access-1"
    const result = await service.getDriveItemsBatch(["a"])
    expect(result.results[0]).toMatchObject({ data: null, error: { status: 502 } })
  })

  it("batches root change queries with their independent cursors", async () => {
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const { requests } = JSON.parse(String(init?.body)) as { requests: { requestId: string; cursor: string }[] }
      return jsonResponse({ results: requests.map(({ requestId, cursor }) => ({ requestId, error: null, data: { items: [], nextCursor: cursor, hasMore: false, resyncRequired: false } })) })
    })
    const { service } = await createTestAccountService({ fetch: fetch as typeof globalThis.fetch })
    ;(service as unknown as { accessToken: string }).accessToken = "access-1"
    const result = await service.listDriveChangesBatch([{ requestId: "a", rootItemId: "a", cursor: "10" }, { requestId: "b", rootItemId: "b", cursor: "20" }])
    expect(result.results.map((entry) => entry.data?.nextCursor)).toEqual(["10", "20"])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0]?.[0]).toBe(expectedApiUrl("/drive/changes/batch"))
  })

  it("honors a batch 429 across chunks and single-item reads", async () => {
    const fetch = vi.fn(async () => new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "120" } }))
    const { service } = await createTestAccountService({ fetch: fetch as typeof globalThis.fetch })
    ;(service as unknown as { accessToken: string }).accessToken = "access-1"
    const result = await service.getDriveItemsBatch(Array.from({ length: 201 }, (_, i) => `item-${i}`))
    expect(result.results.every((r) => r.error?.status === 429 && r.error.retryAfterMs! > 119000)).toBe(true)
    await expect(service.getDriveItem("parent")).rejects.toMatchObject({ status: 429 })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it("retains successful chunks when another batch fails", async () => {
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const { itemIds } = JSON.parse(String(init?.body)) as { itemIds: string[] }
      if (itemIds.includes("bad")) return new Response("unavailable", { status: 503 })
      return jsonResponse({ results: itemIds.map((itemId) => ({ itemId, error: null, data: { item: driveItem({ id: itemId }), ancestors: [], currentVersionId: "v1", etag: null } })) })
    })
    const { service } = await createTestAccountService({ fetch: fetch as typeof globalThis.fetch })
    ;(service as unknown as { accessToken: string }).accessToken = "access-1"
    const result = await service.getDriveItemsBatch([...Array.from({ length: 100 }, (_, i) => `item-${i}`), "bad"])
    expect(result.results.filter((r) => r.data)).toHaveLength(100)
    expect(result.results.at(-1)).toMatchObject({ itemId: "bad", error: { status: 503 } })
  })

  it.each(["invalid", "9223372036854775808", "11"])("blocks malformed or unearned change cursors %s", async (nextCursor) => {
    const fetch = vi.fn(async () => jsonResponse({ results: [{ requestId: "a", error: null, data: { items: [], nextCursor, hasMore: false, resyncRequired: false } }] }))
    const { service } = await createTestAccountService({ fetch: fetch as typeof globalThis.fetch })
    ;(service as unknown as { accessToken: string }).accessToken = "access-1"
    const result = await service.listDriveChangesBatch([{ requestId: "a", rootItemId: "a", cursor: "10" }])
    expect(result.results[0]).toMatchObject({ data: null, error: { status: 502 } })
  })

  it("refreshes a Todo 401 with the original UUID and preserves its identity generation", async () => {
    const sentRequestIds: string[] = []
    const fetchImpl = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith("/auth/refresh")) return jsonResponse({ accessToken: "access", refreshToken: "refresh" })
      if (String(url).endsWith("/auth/me")) return jsonResponse({ user: storedProfile.user })
      if (String(url).endsWith("/todos")) {
        sentRequestIds.push(JSON.parse(String(init?.body)).clientRequestId)
        return sentRequestIds.length === 1 ? jsonResponse({}, 401) : jsonResponse(todoFixture)
      }
      throw new Error("Unexpected test endpoint")
    })
    const { namespace, service: account } = await createTestAccountService({ fetch: fetchImpl as typeof fetch })
    await namespace.setSingleton({ refreshToken: "refresh", lastProfile: storedProfile })
    await account.refreshFromStorage()
    const todos = new TodoCloudService({ account })
    const requestId = "32a7370b-3b19-4bd3-b3a5-99016bb2fc37"
    await expect(todos.create({ title: "事项", clientRequestId: requestId })).resolves.toEqual(todoFixture)
    expect(sentRequestIds).toEqual([requestId, requestId])
    todos.dispose()
  })
  beforeEach(() => {
    vi.clearAllMocks()
    accountLogger.child.mockReturnValue(accountLogger)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("resolves a relative profile avatar URL for the renderer", async () => {
    const fetch = vi.fn(async (url: unknown) => {
      if (String(url).endsWith("/auth/refresh")) return jsonResponse({ accessToken: "access", refreshToken: "refresh-next" })
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse({
          user: {
            ...storedProfile.user,
            avatarUrl: "/api/avatars/system/avatar-1",
          },
        })
      }
      throw new Error("Unexpected test endpoint")
    })
    const { namespace, service: account } = await createTestAccountService({ fetch: fetch as typeof globalThis.fetch })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    await expect(account.refreshFromStorage()).resolves.toMatchObject({
      status: "authenticated",
      profile: {
        user: {
          avatarUrl: `${expectedPublicAppUrl.replace(/\/+$/u, "")}/api/avatars/system/avatar-1`,
        },
      },
    })
  })

  it.each([
    { retryAfter: "120", delayMs: 120_000 },
    { retryAfter: null, delayMs: 60_000 },
  ])("shares drive item rate-limit cooldown across item IDs ($retryAfter)", async ({ retryAfter, delayMs }) => {
    const fetch = vi.fn(async () => jsonResponse(driveItem({ id: "recovered" })))
      .mockImplementationOnce(async () => new Response("Too Many Requests", {
        status: 429,
        headers: retryAfter ? { "Retry-After": retryAfter } : {},
      }))
    const { service } = await createTestAccountService({ fetch: fetch as typeof globalThis.fetch })
    ;(service as unknown as { accessToken: string }).accessToken = "access-1"
    vi.useFakeTimers({ toFake: ["Date"] })
    const startedAt = Date.now()

    await expect(service.getDriveItem("first")).rejects.toMatchObject({ status: 429 })
    vi.setSystemTime(startedAt + 2000)
    for (const id of ["another", "parent", "first"]) {
      await expect(service.getDriveItem(id)).rejects.toMatchObject({ status: 429, retryAfterMs: delayMs - 2000 })
    }
    expect(fetch).toHaveBeenCalledTimes(1)
    vi.setSystemTime(startedAt + delayMs)
    await expect(service.getDriveItem("recovered")).resolves.toMatchObject({ id: "recovered" })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("reads fresh drive metadata after successful reads and non-rate-limit failures", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse(driveItem({ id: "item", name: "before.md" })))
      .mockResolvedValueOnce(jsonResponse({ message: "temporarily unavailable" }, 503))
      .mockResolvedValueOnce(jsonResponse(driveItem({ id: "item", name: "after.md" })))
    const { service } = await createTestAccountService({ fetch: fetch as typeof globalThis.fetch })
    ;(service as unknown as { accessToken: string }).accessToken = "access-1"
    await expect(service.getDriveItem("item")).resolves.toMatchObject({ name: "before.md" })
    await expect(service.getDriveItem("item")).rejects.toMatchObject({ status: 503 })
    await expect(service.getDriveItem("item")).resolves.toMatchObject({ name: "after.md" })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it("preserves new contact email through the existing recipient bridge and accepts older servers", async () => {
    const { service } = await createTestAccountService()
    const person = { userId: "reader", nickname: "Reader", handle: "reader", matchKind: "exact", similarity: 1, sharedTeamIds: ["team"] }
    vi.spyOn(service as unknown as { requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown> }, "requestAuthenticatedJson")
      .mockResolvedValueOnce({ items: [{ ...person, contactEmail: "contact@example.com" }], nextCursor: null })
      .mockResolvedValueOnce({ items: [person], nextCursor: null })
    const dispatcher = createMailInternalCapabilityDispatcher({ accountService: service })
    const updated = await dispatcher.dispatch("app.mail_internal.recipient.list", { query: "Reader" }, {})
    expect(updated).toMatchObject({ ok: true, data: { items: [{ contactEmail: "contact@example.com" }] } })
    const legacy = await service.executeMailOperation({ kind: "recipientSearch", query: "Reader" })
    expect(legacy.items[0]).not.toHaveProperty("contactEmail")
  })

  it("dispatches exact nicknames as one authenticated read and distinguishes a missing server endpoint", async () => {
    const result = { items: [{ nickname: "王明", status: "matched", userId: "reader", contactEmail: null }] }
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse(result))
      .mockResolvedValueOnce(jsonResponse({ message: "Cannot POST /api/mail-internal/recipients/resolve" }, 404))
      .mockResolvedValueOnce(jsonResponse({ items: [] }))
    const { service } = await createTestAccountService({ fetch: fetch as typeof globalThis.fetch })
    ;(service as unknown as { accessToken: string }).accessToken = "access-1"
    const dispatcher = createMailInternalCapabilityDispatcher({ accountService: service })
    const action = "app.mail_internal.recipient.resolve"
    await expect(dispatcher.dispatch(action, { nicknames: [" 王明 "] }, {})).resolves.toEqual({ ok: true, data: result })
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/api\/mail-internal\/recipients\/resolve$/), expect.objectContaining({
      method: "POST", body: JSON.stringify({ nicknames: ["王明"] }),
    }))
    await expect(dispatcher.dispatch(action, { nicknames: ["王明"] }, {})).rejects.toThrow("recipient_resolve_unavailable")
    await expect(dispatcher.dispatch(action, { nicknames: ["王明"] }, {})).rejects.toThrow("recipient_resolve_invalid_response")
    await expect(dispatcher.dispatch(action, { nicknames: [" "] }, {})).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it("reads a legacy mail page and detail from a server that has not upgraded", async () => {
    const { service } = await createTestAccountService()
    const person = { userId: "reader", nickname: "读者", handle: null }
    const summary = { messageId: "old-mail", sender: person, recipients: [person], subject: "原信", snippet: "正文", sentAt: "2026-09-27T00:00:00.000Z", readAt: null, attachmentCount: 0 }
    const request = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson").mockResolvedValueOnce({ items: [summary], nextCursor: null }).mockResolvedValueOnce({ ...summary, viewerId: "reader", body: "正文", team: { id: "team-1", name: "团队" }, replyToId: null, attachments: [] })

    await expect(service.executeMailOperation({ kind: "messageList", box: "inbox" }))
      .resolves.toMatchObject({ items: [{ toRecipients: [person], ccRecipients: [], relationKind: null }] })
    await expect(service.executeMailOperation({ kind: "messageGet", messageId: "old-mail" }))
      .resolves.toMatchObject({ legacyFormat: true, relation: null, quote: null })
    expect(request).toHaveBeenCalledTimes(2)
  })

  it("rejects a mail page when an older server silently ignores its contact filter", async () => {
    const { service } = await createTestAccountService()
    const request = vi.spyOn(service as unknown as { requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown> }, "requestAuthenticatedJson")
      .mockResolvedValueOnce({ items: [], nextCursor: null })
      .mockResolvedValueOnce({ items: [], nextCursor: null, contactKey: "user:writer" })
    await expect(service.executeMailOperation({ kind: "messageList", box: "inbox", contactKey: "user:writer" })).rejects.toThrow("人员筛选")
    await expect(service.executeMailOperation({ kind: "messageList", box: "inbox", contactKey: "user:writer" })).resolves.toMatchObject({ contactKey: "user:writer" })
    expect(String(request.mock.calls[0]?.[1])).toContain("contactKey=user%3Awriter")
  })

  it("reports why a desktop notification was not written", async () => {
    const signedOut = await createTestAccountService()
    await expect(signedOut.service.createInternalNotification({
      source: "system-notifier", title: "标题", body: "正文",
    })).resolves.toBe("not_signed_in")

    const offline = await createTestAccountService({
      fetch: vi.fn(async () => { throw new Error("connect ECONNREFUSED") }) as typeof fetch,
    })
    await offline.namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })
    await expect(offline.service.refreshFromStorage())
      .resolves.toMatchObject({ status: "authenticated", connectivity: "offline" })
    await expect(offline.service.createInternalNotification({
      source: "system-notifier", title: "标题", body: "正文",
    })).resolves.toBe("offline")
  })

  it("requests notification source and status together and omits source for all categories", async () => {
    const { service } = await createTestAccountService()
    const request = vi.spyOn(service as unknown as {
      getAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "getAuthenticatedJson").mockResolvedValue({ items: [], nextCursor: null })

    await service.listNotifications({ source: "mail-internal", filter: "unread", cursor: "n1" })
    const url = new URL(request.mock.calls[0]?.[0] as string)
    expect(Object.fromEntries(url.searchParams)).toEqual({ source: "mail-internal", filter: "unread", cursor: "n1" })
    await service.listNotifications({ filter: "all" })
    expect(new URL(request.mock.calls[1]?.[0] as string).searchParams.has("source")).toBe(false)
  })

  it("reports sent after the account accepts a desktop notification", async () => {
    const fetch = vi.fn(async (url: unknown) => {
      if (String(url).endsWith("/auth/refresh")) {
        return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
      }
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      if (String(url).includes("/notifications/")) return jsonResponse({ id: "message-1" })
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as unknown as typeof fetch })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })
    await service.refreshFromStorage()

    await expect(service.createInternalNotification({
      source: "system-notifier", title: "标题", body: "正文",
    })).resolves.toBe("sent")
    expect(fetch.mock.calls.map(([url]) => String(url)).some((url) => url.endsWith("/notifications/desktop")))
      .toBe(true)
  })

  it("carries a link and a group into the desktop write body", async () => {
    // `init` 必须显式声明：下面要读 `write?.[1]`，而只写 `(url)` 的 mock 推断出的是单元组。
    const fetch = vi.fn(async (url: unknown, _init?: RequestInit) => {
      if (String(url).endsWith("/auth/refresh")) {
        return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
      }
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      if (String(url).includes("/notifications/")) return jsonResponse({ id: "message-1" })
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as unknown as typeof fetch })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })
    await service.refreshFromStorage()

    await expect(service.createInternalNotification({
      source: "system-notifier",
      title: "周报已生成",
      body: "点开查看完整报告",
      group: "云盘分享",
      url: "https://synapse.d2.pub/share/shr_9Kx2M4Qr7Tv1Bw8Zc3Nd6Fh5Jp0Ls",
    })).resolves.toBe("sent")

    const write = fetch.mock.calls.find(([url]) => String(url).endsWith("/notifications/desktop"))
    expect(write).toBeDefined()
    expect(JSON.parse(String((write?.[1] as RequestInit).body))).toMatchObject({
      source: "system-notifier",
      group: "云盘分享",
      url: "https://synapse.d2.pub/share/shr_9Kx2M4Qr7Tv1Bw8Zc3Nd6Fh5Jp0Ls",
    })
  })

  it("leaves the optional fields out of the body when the caller did not ask for them", async () => {
    // 守的是「默认值」而不是 `undefined`：请求体经 JSON.stringify，值为 undefined 的键本来就
    // 会被丢掉，所以接线处写成 `url: input.url` 也算不出差别。真正会漏到服务端的是
    // `group: input.group ?? ""` 这类兜底 —— 它序列化后还在，而服务端 schema 是 .strict()。
    const fetch = vi.fn(async (url: unknown, _init?: RequestInit) => {
      if (String(url).endsWith("/auth/refresh")) {
        return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
      }
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      if (String(url).includes("/notifications/")) return jsonResponse({ id: "message-1" })
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as unknown as typeof fetch })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })
    await service.refreshFromStorage()

    await service.createInternalNotification({ source: "system-notifier", title: "标题", body: "正文" })

    const write = fetch.mock.calls.find(([url]) => String(url).endsWith("/notifications/desktop"))
    const body = JSON.parse(String((write?.[1] as RequestInit).body))
    expect(body).not.toHaveProperty("url")
    expect(body).not.toHaveProperty("group")
  })

  it("starts login by persisting an attempt and opening the browser", async () => {
    const { namespace, openExternal, service } = await createTestAccountService()
    const result = await service.startLogin()

    expect(result.state.status).toBe("authenticating")
    expect(result.loginUrl).toBeDefined()
    const loginUrl = new URL(result.loginUrl!)
    expect(loginUrl.pathname).toBe("/console/auth/desktop")
    expect(loginUrl.searchParams.get("client_id")).toBe("synapse-desktop")
    expect(loginUrl.searchParams.get("redirect_uri")).toBe("synapse://auth/desktop/callback")
    expect(loginUrl.searchParams.get("response_type")).toBe("code")
    expect(loginUrl.searchParams.get("state")).toBeTruthy()
    expect(loginUrl.searchParams.get("code_challenge")).toBeTruthy()
    expect(loginUrl.searchParams.get("code_challenge_method")).toBe("S256")
    expect(openExternal).toHaveBeenCalledWith(result.loginUrl)
    expect(await namespace.getSingleton()).toMatchObject({
      activeAttempt: {
        state: expect.any(String),
        codeVerifier: expect.any(String),
        apiBaseUrl: expectedApiBaseUrl,
      },
    })
  })

  it("uploads prepared drive files through the injected fetch implementation", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 200 }))
    const { service } = await createTestAccountService({ fetch: fetch as typeof globalThis.fetch })
    const body = new TextEncoder().encode("hello").buffer

    await expect(service.uploadDrivePreparedFile({
      body,
      headers: { "Content-Type": "text/plain" },
      method: "PUT",
      url: "http://localhost:3000/api/drive/local-upload/token",
    })).resolves.toEqual({ ok: true })

    expect(fetch).toHaveBeenCalledWith("http://localhost:3000/api/drive/local-upload/token", expect.objectContaining({
      body: Buffer.from(body),
      headers: { "Content-Type": "text/plain" },
      method: "PUT",
    }))
  })

  it("uploads local drive files from the main process without ArrayBuffer IPC bodies", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-local-file-"))
    const filePath = path.join(dir, "report.txt")
    await writeFile(filePath, "hello")

    const fetch = vi.fn(async (_url, init) => {
      expect(init?.method).toBe("PUT")
      expect(init?.headers).toMatchObject({ "Content-Type": "text/plain", "Content-Length": "5" })
      expect(init?.body).not.toBeInstanceOf(ArrayBuffer)
      expect((init as RequestInit & { duplex?: string })?.duplex).toBe("half")
      return new Response(null, { status: 200 })
    }) as unknown as typeof globalThis.fetch

    const { service } = await createTestAccountService({ fetch })
    vi.spyOn(service, "prepareDriveUpload").mockResolvedValue({
      item: driveItem({ id: "file-1", name: "report.txt", size: "5" }),
      sessionId: "session-file-1",
      upload: {
        expiresAt: "2026-06-09T00:10:00.000Z",
        headers: { "Content-Type": "text/plain" },
        method: "PUT",
        url: "https://upload.example.test/file-1",
      },
    })
    vi.spyOn(service, "completeDriveUpload").mockResolvedValue(
      driveItem({ id: "file-1", name: "report.txt", size: "5" }),
    )
    vi.spyOn(service, "cancelDriveUpload").mockResolvedValue({ ok: true })

    await expect(service.uploadDriveLocalItems({
      parentId: "folder-1",
      items: [{ kind: "file", path: filePath, name: "report.txt", mimeType: "text/plain" }],
    })).resolves.toEqual({ completed: 1, failed: 0, skipped: 0 })

    expect(service.prepareDriveUpload).toHaveBeenCalledWith({
      parentId: "folder-1",
      name: "report.txt",
      size: "5",
      mimeType: "text/plain",
      expectedItemId: null,
      createOnly: true,
    })
    expect(service.completeDriveUpload).toHaveBeenCalledWith("session-file-1")
    expect(service.cancelDriveUpload).not.toHaveBeenCalled()
  })

  it("uses reviewed replacement tokens for native uploads without a second plain overwrite", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-reviewed-upload-"))
    const filePath = path.join(dir, "finished.md")
    await writeFile(filePath, "new content")
    const { service } = await createTestAccountService()
    const prepare = vi.spyOn(service, "prepareDriveUpload")
    const replaceFile = vi.fn(async () => undefined)
    const onProgress = vi.fn()
    await expect(service.uploadDriveLocalItems({ taskId: "task-review", items: [{ kind: "file", path: filePath, name: "cloud.md", expectedItemId: "existing", replacementToken: "review-token" }] }, { replaceFile, onProgress })).resolves.toMatchObject({ completed: 1, failed: 0 })
    expect(replaceFile).toHaveBeenCalledWith({ itemId: "existing", filePath, confirmationToken: "review-token" })
    expect(prepare).not.toHaveBeenCalled()
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ type: "item-completed", taskId: "task-review", itemKey: "item:0" }))
    await rm(dir, { recursive: true, force: true })
  })

  it("keeps nested reviewed replacements out of the ordinary folder upload manifest", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-reviewed-folder-"))
    const filePath = path.join(dir, "finished.md")
    await writeFile(filePath, "new content")
    const { service } = await createTestAccountService()
    const prepare = vi.spyOn(service, "prepareDriveFolderUpload").mockResolvedValue({ root: driveItem({ id: "root-1", type: "folder", name: "docs" }), rootCreated: false, entries: [] })
    const replaceFile = vi.fn(async () => undefined)
    await expect(service.uploadDriveLocalItems({ items: [{ kind: "folder", folderName: "docs", expectedRootItemId: "root-1", files: [{ path: filePath, relativePath: "nested/cloud.md", expectedItemId: "existing", replacementToken: "review-token" }] }] }, { replaceFile })).resolves.toMatchObject({ completed: 1, failed: 0 })
    expect(prepare).toHaveBeenCalledWith({ parentId: null, folderName: "docs", expectedRootItemId: "root-1", files: [] })
    expect(replaceFile).toHaveBeenCalledWith({ itemId: "existing", filePath, confirmationToken: "review-token" })
    await rm(dir, { recursive: true, force: true })
  })

  it("waits and retries folder file replacement once when hitting a 429 rate-limit cooldown", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-reviewed-429-"))
    const fileA = path.join(dir, "a.png")
    const fileB = path.join(dir, "b.png")
    await writeFile(fileA, "aaa")
    await writeFile(fileB, "bbb")
    const { service } = await createTestAccountService()
    vi.spyOn(service, "prepareDriveFolderUpload").mockResolvedValue({
      root: driveItem({ id: "root-1", type: "folder", name: "image" }),
      rootCreated: false,
      entries: [],
    })
    let attemptsA = 0
    const replaceFile = vi.fn(async ({ itemId }: { itemId: string }) => {
      if (itemId === "item-a" && attemptsA === 0) {
        attemptsA += 1
        throw Object.assign(new Error("云盘请求过于频繁，等待后自动重试。"), { status: 429, retryAfterMs: 10 })
      }
      return undefined
    })

    const result = await service.uploadDriveLocalItems({
      items: [{
        kind: "folder",
        folderName: "image",
        expectedRootItemId: "root-1",
        files: [
          { path: fileA, relativePath: "a.png", expectedItemId: "item-a", replacementToken: "token-a" },
          { path: fileB, relativePath: "b.png", expectedItemId: "item-b", replacementToken: "token-b" },
        ],
      }],
    }, { replaceFile })

    expect(result).toMatchObject({ completed: 2, failed: 0, skipped: 0 })
    expect(replaceFile).toHaveBeenCalledTimes(3)
    await rm(dir, { recursive: true, force: true })
  })

  it("does not retry file replacement for non-429 errors such as post-commit verification failures", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-reviewed-no-retry-"))
    const filePath = path.join(dir, "a.png")
    await writeFile(filePath, "aaa")
    const { service } = await createTestAccountService()
    const replaceFile = vi.fn(async () => {
      throw new Error("云端更新已提交；请检查云端与本机状态后再操作。")
    })

    const result = await service.uploadDriveLocalItems({
      items: [{ kind: "file", path: filePath, name: "a.png", expectedItemId: "item-a", replacementToken: "token-a" }],
    }, { replaceFile })

    expect(result).toMatchObject({ completed: 0, failed: 1, skipped: 0 })
    expect(replaceFile).toHaveBeenCalledTimes(1)
    await rm(dir, { recursive: true, force: true })
  })

  it("aborts file replacement rate-limit wait immediately when cancelled", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-reviewed-abort-"))
    const filePath = path.join(dir, "a.png")
    await writeFile(filePath, "aaa")
    const { service } = await createTestAccountService()
    const controller = new AbortController()
    const replaceFile = vi.fn(async () => {
      setTimeout(() => controller.abort(new DOMException("Aborted", "AbortError")), 20)
      throw Object.assign(new Error("云盘请求过于频繁，等待后自动重试。"), { status: 429, retryAfterMs: 60_000 })
    })

    await expect(service.uploadDriveLocalItems({
      items: [{ kind: "file", path: filePath, name: "a.png", expectedItemId: "item-a", replacementToken: "token-a" }],
    }, { replaceFile, signal: controller.signal })).rejects.toThrow("Aborted")
    expect(replaceFile).toHaveBeenCalledTimes(1)
    await rm(dir, { recursive: true, force: true })
  })

  it("returns the completed Drive item for sync uploads", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-sync-upload-"))
    const filePath = path.join(dir, "report.txt")
    await writeFile(filePath, "hello")
    const fetch = vi.fn(async () => new Response(null, { status: 200 })) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    vi.spyOn(service, "prepareDriveUpload").mockResolvedValue({
      item: driveItem({ id: "prepared-file", name: "report.txt", size: "5" }),
      sessionId: "session-sync-1",
      upload: {
        expiresAt: "2026-06-09T00:10:00.000Z",
        headers: { "Content-Type": "text/plain" },
        method: "PUT",
        url: "https://upload.example.test/sync-1",
      },
    })
    const completed = driveItem({ id: "real-file-id", name: "report.txt", size: "5" })
    vi.spyOn(service, "completeDriveUpload").mockResolvedValue(completed)
    vi.spyOn(service, "cancelDriveUpload").mockResolvedValue({ ok: true })

    await expect(service.uploadDriveSyncFile({
      parentId: "folder-1",
      path: filePath,
      name: "report.txt",
      expectedItemId: "existing-file",
      expectedVersionId: "reviewed-version",
    })).resolves.toEqual(completed)

    expect(service.prepareDriveUpload).toHaveBeenCalledWith({
      parentId: "folder-1",
      name: "report.txt",
      size: "5",
      mimeType: null,
      expectedItemId: "existing-file",
      expectedVersionId: "reviewed-version",
    })
    expect(service.completeDriveUpload).toHaveBeenCalledWith("session-sync-1")
    expect(service.cancelDriveUpload).not.toHaveBeenCalled()
  })

  it("cancels the server upload session when a sync upload is aborted", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-sync-upload-abort-"))
    const filePath = path.join(dir, "report.txt")
    await writeFile(filePath, "hello")
    const fetch = vi.fn(async (_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError")), { once: true })
    })) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    vi.spyOn(service, "prepareDriveUpload").mockResolvedValue({
      item: driveItem({ id: "prepared-file", name: "report.txt", size: "5" }),
      sessionId: "session-sync-abort",
      upload: {
        expiresAt: "2026-06-09T00:10:00.000Z",
        headers: { "Content-Type": "text/plain" },
        method: "PUT",
        url: "https://upload.example.test/sync-abort",
      },
    })
    vi.spyOn(service, "cancelDriveUpload").mockResolvedValue({ ok: true })
    const controller = new AbortController()

    const upload = service.uploadDriveSyncFile({
      parentId: "folder-1",
      path: filePath,
      name: "report.txt",
      signal: controller.signal,
    })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    controller.abort()

    await expect(upload).rejects.toThrow()
    expect(service.cancelDriveUpload).toHaveBeenCalledWith("session-sync-abort")
  })

  it("reports local file upload progress", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-progress-"))
    const filePath = path.join(dir, "report.txt")
    await writeFile(filePath, "report")

    const fetch = vi.fn(async (_url, init) => {
      const body = init?.body as AsyncIterable<unknown> | undefined
      if (body) {
        for await (const _chunk of body) {
          // Drain the upload body so stream progress can be emitted.
        }
      }
      return new Response(null, { status: 200 })
    }) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    vi.spyOn(service, "prepareDriveUpload").mockResolvedValue({
      item: driveItem({ id: "file-1", name: "report.txt", size: "6" }),
      sessionId: "session-file-1",
      upload: {
        expiresAt: "2026-06-09T00:10:00.000Z",
        headers: { "Content-Type": "text/plain" },
        method: "PUT",
        url: "https://upload.example.test/file-1",
      },
    })
    vi.spyOn(service, "completeDriveUpload").mockResolvedValue(
      driveItem({ id: "file-1", name: "report.txt", size: "6" }),
    )
    vi.spyOn(service, "cancelDriveUpload").mockResolvedValue({ ok: true })
    const events: unknown[] = []

    await service.uploadDriveLocalItems({
      taskId: "upload-task-1",
      parentId: null,
      items: [{ kind: "file", path: filePath, name: "report.txt", mimeType: "text/plain" }],
    }, {
      onProgress: (event) => events.push(event),
    })

    expect(events).toEqual([
      { type: "item-started", taskId: "upload-task-1", itemKey: "item:0" },
      { type: "item-progress", taskId: "upload-task-1", itemKey: "item:0", uploadedBytes: 6, totalBytes: 6 },
      { type: "item-completed", taskId: "upload-task-1", itemKey: "item:0" },
    ])
    expect(JSON.stringify(events)).not.toContain(filePath)
  })

  it("coalesces upload progress emitted within one reporting interval", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-progress-coalesced-"))
    const filePath = path.join(dir, "archive.bin")
    const size = 512 * 1024
    await writeFile(filePath, Buffer.alloc(size))

    const fetch = vi.fn(async (_url, init) => {
      const body = init?.body as AsyncIterable<unknown> | undefined
      if (body) {
        for await (const _chunk of body) {
          // Drain the upload body so stream progress can be emitted.
        }
      }
      return new Response(null, { status: 200 })
    }) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    vi.spyOn(service, "prepareDriveUpload").mockResolvedValue({
      item: driveItem({ id: "file-1", name: "archive.bin", size: String(size) }),
      sessionId: "session-file-1",
      upload: {
        expiresAt: "2026-06-09T00:10:00.000Z",
        headers: { "Content-Type": "application/octet-stream" },
        method: "PUT",
        url: "https://upload.example.test/file-1",
      },
    })
    vi.spyOn(service, "completeDriveUpload").mockResolvedValue(
      driveItem({ id: "file-1", name: "archive.bin", size: String(size) }),
    )
    vi.spyOn(service, "cancelDriveUpload").mockResolvedValue({ ok: true })
    const events: Array<{ readonly type: string; readonly uploadedBytes?: number }> = []
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000)
    try {
      await service.uploadDriveLocalItems({
        taskId: "upload-task-1",
        parentId: null,
        items: [{ kind: "file", path: filePath, name: "archive.bin", mimeType: "application/octet-stream" }],
      }, {
        onProgress: (event) => events.push(event),
      })
    } finally {
      now.mockRestore()
    }

    expect(events.filter((event) => event.type === "item-progress")).toEqual([
      expect.objectContaining({ uploadedBytes: size }),
    ])
  })

  it("retries completed local drive file sessions before cancelling", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-local-complete-retry-"))
    const filePath = path.join(dir, "report.txt")
    await writeFile(filePath, "hello")

    const fetch = vi.fn(async () => new Response(null, { status: 200 })) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    vi.spyOn(service, "prepareDriveUpload").mockResolvedValue({
      item: driveItem({ id: "file-1", name: "report.txt", size: "5" }),
      sessionId: "session-file-1",
      upload: {
        expiresAt: "2026-06-09T00:10:00.000Z",
        headers: { "Content-Type": "text/plain" },
        method: "PUT",
        url: "https://upload.example.test/file-1",
      },
    })
    vi.spyOn(service, "completeDriveUpload")
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce(driveItem({ id: "file-1", name: "report.txt", size: "5" }))
    vi.spyOn(service, "cancelDriveUpload").mockResolvedValue({ ok: true })

    await expect(service.uploadDriveLocalItems({
      parentId: "folder-1",
      items: [{ kind: "file", path: filePath, name: "report.txt", mimeType: "text/plain" }],
    })).resolves.toEqual({ completed: 1, failed: 0, skipped: 0 })

    expect(service.completeDriveUpload).toHaveBeenCalledTimes(2)
    expect(service.completeDriveUpload).toHaveBeenNthCalledWith(1, "session-file-1")
    expect(service.completeDriveUpload).toHaveBeenNthCalledWith(2, "session-file-1")
    expect(service.cancelDriveUpload).not.toHaveBeenCalled()
  })

  it("captures Retry-After from rate-limited drive upload completion responses", async () => {
    const fetch = vi.fn(async () => new Response(
      JSON.stringify({ error: "TOO_MANY_REQUESTS", message: "Too Many Requests" }),
      { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "3" } },
    )) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    ;(service as unknown as { accessToken: string | null }).accessToken = "access-1"

    await expect(service.completeDriveUpload("session-file-1")).rejects.toMatchObject({
      status: 429,
      retryAfterMs: 3000,
    })
  })

  it("uses Retry-After before retrying rate-limited drive upload completion", async () => {
    vi.useFakeTimers()
    const { service } = await createTestAccountService()
    const rateLimitError = Object.assign(new Error("rate limited"), { status: 429, retryAfterMs: 3000 })
    vi.spyOn(service, "completeDriveUpload")
      .mockRejectedValueOnce(rateLimitError)
      .mockResolvedValueOnce(driveItem({ id: "file-1", name: "report.txt", size: "5" }))

    const result = (service as unknown as {
      completeDriveUploadWithRetry: (sessionId: string) => Promise<DriveItemDto>
    }).completeDriveUploadWithRetry("session-file-1")
    await Promise.resolve()

    expect(service.completeDriveUpload).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2999)
    expect(service.completeDriveUpload).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)

    await expect(result).resolves.toMatchObject({ id: "file-1" })
    expect(service.completeDriveUpload).toHaveBeenCalledTimes(2)
  })

  it("uses the default backoff before retrying rate-limited drive upload completion", async () => {
    vi.useFakeTimers()
    const { service } = await createTestAccountService()
    vi.spyOn(service, "completeDriveUpload")
      .mockRejectedValueOnce(httpError("rate limited", 429))
      .mockResolvedValueOnce(driveItem({ id: "file-1", name: "report.txt", size: "5" }))

    const result = (service as unknown as {
      completeDriveUploadWithRetry: (sessionId: string) => Promise<DriveItemDto>
    }).completeDriveUploadWithRetry("session-file-1")
    await Promise.resolve()

    expect(service.completeDriveUpload).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4999)
    expect(service.completeDriveUpload).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)

    await expect(result).resolves.toMatchObject({ id: "file-1" })
    expect(service.completeDriveUpload).toHaveBeenCalledTimes(2)
  })

  it("keeps a download's total at what the response declared, however long the body runs", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-progress-"))
    const outputPath = path.join(dir, "report.txt")
    const { service } = await createTestAccountService()
    // The body is deliberately longer than the length it declares, which is the one
    // case where the honest answer and the convenient one differ: the transform
    // underneath reports `max(total, completed)`, so a bar drawn from it would run
    // past full.
    vi.spyOn(service, "fetchAuthenticated").mockResolvedValue(new Response("hello world, and then some", {
      headers: { "Content-Length": "11" },
    }))
    const seen: [number, number][] = []

    await service.downloadDriveFile({
      itemId: "item-1",
      outputPath,
      onProgress: (completedBytes, totalBytes) => seen.push([completedBytes, totalBytes]),
    })

    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(([, totalBytes]) => totalBytes === 11)).toBe(true)
    expect(seen.at(-1)?.[0]).toBe(26)
  })

  it("says a download's total is unknown rather than reporting a full one", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-progress-"))
    const outputPath = path.join(dir, "report.txt")
    const { service } = await createTestAccountService()
    // A chunked response declares no length. Counting what has arrived as the total
    // would draw a bar that is already full for a file still being written.
    vi.spyOn(service, "fetchAuthenticated").mockResolvedValue(new Response("hello world"))
    const seen: [number, number][] = []

    await service.downloadDriveFile({
      itemId: "item-1",
      outputPath,
      onProgress: (completedBytes, totalBytes) => seen.push([completedBytes, totalBytes]),
    })

    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(([, totalBytes]) => totalBytes === 0)).toBe(true)
    expect(seen.at(-1)?.[0]).toBe(11)
  })

  it("keeps existing Drive download output when the response stream fails", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-download-"))
    const outputPath = path.join(dir, "report.txt")
    await writeFile(outputPath, "previous")
    const { service } = await createTestAccountService()
    vi.spyOn(service, "fetchAuthenticated").mockResolvedValue(failingDownloadResponse())

    await expect(service.downloadDriveFile({ itemId: "item-1", outputPath })).rejects.toThrow()

    await expect(readFile(outputPath, "utf8")).resolves.toBe("previous")
    await expect(readdir(dir)).resolves.toEqual(["report.txt"])
  })

  it("posts Drive link resolve requests without leaking password into URL", async () => {
    const { service } = await createTestAccountService()
    const requestAuthenticatedJson = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson").mockResolvedValueOnce({
      ok: true,
      linkType: "share",
      access: { status: "ok", canRead: true, canList: false, canReadText: true, canDownload: true },
      root: { name: "需求说明.md", type: "file", previewKind: "markdown" },
      ref: { kind: "share", shareId: "shr_123", itemId: null, siteId: null, path: null, assetId: null },
    })

    await service.resolveDriveLink({ url: "https://synapse.test/share/shr_123", password: "secret" })

    expect(requestAuthenticatedJson).toHaveBeenCalledWith(
      "POST",
      expectedApiUrl("/drive/link-intake/resolve"),
      { url: "https://synapse.test/share/shr_123", password: "secret" },
      "云盘链接解析失败。",
    )
    expect(String(requestAuthenticatedJson.mock.calls[0]?.[1])).not.toContain("secret")
  })

  it("routes all Drive link annotation requests through authenticated JSON endpoints", async () => {
    const { service } = await createTestAccountService()
    const requestAuthenticatedJson = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson").mockResolvedValue({ ok: true })
    const base = { url: "https://synapse.test/share/shr_123", password: "secret", itemId: "item-1", path: "ignored.md" }

    await service.listDriveLinkAnnotationThreads(base)
    await service.createDriveLinkAnnotationThread({ ...base, target: { exact: "原文" }, body: "评论", idempotencyKey: "thread-key-1" })
    await service.createDriveLinkAnnotationComment({ ...base, threadId: "thread-1", parentCommentId: "comment-1", body: "回复" })
    await service.updateDriveLinkAnnotationComment({ ...base, commentId: "comment-2", body: "编辑" })
    await service.deleteDriveLinkAnnotationComment({ ...base, commentId: "comment-2" })
    await service.deleteDriveLinkAnnotationThread({ ...base, threadId: "thread-1" })
    await service.updateDriveLinkAnnotationThreadStatus({ ...base, threadId: "thread-1", status: "resolved" })

    expect(requestAuthenticatedJson.mock.calls.map(([method, url]) => [method, url])).toEqual([
      ["POST", expectedApiUrl("/drive/link-intake/annotations/threads/list")],
      ["POST", expectedApiUrl("/drive/link-intake/annotations/threads")],
      ["POST", expectedApiUrl("/drive/link-intake/annotations/comments")],
      ["PATCH", expectedApiUrl("/drive/link-intake/annotations/comments")],
      ["DELETE", expectedApiUrl("/drive/link-intake/annotations/comments")],
      ["DELETE", expectedApiUrl("/drive/link-intake/annotations/threads")],
      ["PATCH", expectedApiUrl("/drive/link-intake/annotations/threads/status")],
    ])
    expect(JSON.stringify(requestAuthenticatedJson.mock.calls.map((call) => call[1]))).not.toContain("secret")
  })

  it("routes all owned annotation requests through authenticated JSON endpoints", async () => {
    const { service } = await createTestAccountService()
    const getAuthenticatedJson = vi.spyOn(service as unknown as {
      getAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "getAuthenticatedJson").mockResolvedValue([])
    const requestAuthenticatedJson = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson").mockResolvedValue({ ok: true })

    await service.listOwnerDriveAnnotationThreads("item-1")
    await service.createOwnerDriveAnnotationThread({ itemId: "item-1", target: { exact: "原文" }, body: "评论", idempotencyKey: "thread-key-1" })
    await service.createOwnerDriveAnnotationComment({ itemId: "item-1", threadId: "thread-1", parentCommentId: "comment-1", body: "回复" })
    await service.updateOwnerDriveAnnotationComment({ itemId: "item-1", commentId: "comment-2", body: "编辑" })
    await service.deleteOwnerDriveAnnotationComment({ itemId: "item-1", commentId: "comment-2" })
    await service.updateOwnerDriveAnnotationThreadStatus({ itemId: "item-1", threadId: "thread-1", status: "resolved" })
    await service.deleteOwnerDriveAnnotationThread({ itemId: "item-1", threadId: "thread-1" })

    expect(getAuthenticatedJson).toHaveBeenCalledWith(
      expectedApiUrl("/drive/browser/owner/items/item-1/annotations"),
      "评论列表加载失败。",
    )
    expect(requestAuthenticatedJson.mock.calls.map(([method, url]) => [method, url])).toEqual([
      ["POST", expectedApiUrl("/drive/browser/owner/items/item-1/annotations/by-quote")],
      ["POST", expectedApiUrl("/drive/browser/owner/items/item-1/annotations/thread-1/comments")],
      ["PATCH", expectedApiUrl("/drive/browser/owner/items/item-1/annotations/comments/comment-2")],
      ["DELETE", expectedApiUrl("/drive/browser/owner/items/item-1/annotations/comments/comment-2")],
      ["PATCH", expectedApiUrl("/drive/browser/owner/items/item-1/annotations/thread-1/status")],
      ["DELETE", expectedApiUrl("/drive/browser/owner/items/item-1/annotations/thread-1")],
    ])
    expect(requestAuthenticatedJson.mock.calls[0]?.[2]).toEqual({
      target: { exact: "原文" }, body: "评论", idempotencyKey: "thread-key-1",
    })
  })

  it("materializes Drive link text into a local cache manifest", async () => {
    const { service } = await createTestAccountService()
    vi.spyOn(service, "listDriveLink").mockResolvedValueOnce({
      items: [{ path: "需求说明.md", name: "需求说明.md", type: "file", mimeType: "text/markdown", previewKind: "markdown", size: "12", itemId: "item-1" }],
      page: { hasMore: false, nextOffset: null },
    })
    vi.spyOn(service, "readDriveLinkText").mockResolvedValueOnce({
      path: "需求说明.md",
      mimeType: "text/markdown",
      previewKind: "markdown",
      text: "# 需求\n正文",
      truncated: false,
      source: { linkType: "share" },
    })

    const result = await service.materializeDriveLink({
      url: "https://synapse.test/share/shr_123?token=secret-token&signature=secret-signature&utm_source=agent",
      password: "secret",
      scope: "text",
    })

    expect(result.localRootPath).toContain(path.join(os.tmpdir(), "synapse-account-userData", "drive-link-intake"))
    expect(result.entryPath).toContain("需求说明.md")
    expect(result.files).toEqual([{ relativePath: "需求说明.md", kind: "markdown", size: "15" }])
    const manifest = JSON.parse(await readFile(result.manifestPath, "utf8")) as { readonly sourceUrl: string }
    expect(manifest.sourceUrl).toBe("https://synapse.test/share/shr_123?utm_source=agent")
    expect(JSON.stringify(manifest)).not.toContain("secret")
  })

  it("rejects Drive link materialize paths that collide by case", async () => {
    const { service } = await createTestAccountService()
    vi.spyOn(service, "listDriveLink").mockResolvedValueOnce({
      items: [
        { path: "assets/Logo.png", name: "Logo.png", type: "file", mimeType: "text/plain", previewKind: "text", size: "5", itemId: "item-logo-upper" },
        { path: "assets/logo.png", name: "logo.png", type: "file", mimeType: "text/plain", previewKind: "text", size: "5", itemId: "item-logo-lower" },
      ],
      page: { hasMore: false, nextOffset: null },
    })
    const readDriveLinkText = vi.spyOn(service, "readDriveLinkText").mockResolvedValue({
      path: "assets/Logo.png",
      mimeType: "text/plain",
      previewKind: "text",
      text: "upper",
      truncated: false,
      source: { linkType: "share" },
    })

    await expect(service.materializeDriveLink({
      url: "https://synapse.test/share/shr_123",
      scope: "text",
    })).rejects.toThrow("大小写冲突路径")

    expect(readDriveLinkText).toHaveBeenCalledTimes(1)
  })

  it("materializes empty Drive link folders into the local cache manifest", async () => {
    const { service } = await createTestAccountService()
    const listDriveLink = vi.spyOn(service, "listDriveLink")
      .mockResolvedValueOnce({
        items: [{ path: "empty", name: "empty", type: "folder", mimeType: null, previewKind: "download-only", size: "0", itemId: "folder-empty" }],
        page: { hasMore: false, nextOffset: null },
      })
      .mockResolvedValueOnce({
        items: [],
        page: { hasMore: false, nextOffset: null },
      })

    const result = await service.materializeDriveLink({ url: "https://synapse.test/share/shr_123", password: "secret", scope: "text" })

    expect(listDriveLink).toHaveBeenNthCalledWith(2, { url: "https://synapse.test/share/shr_123", password: "secret", itemId: "folder-empty", path: undefined, offset: undefined })
    expect(result.files).toEqual([{ relativePath: "empty", kind: "folder", size: "0" }])
    await expect(readdir(path.join(result.localRootPath, "content", "empty"))).resolves.toEqual([])
    await expect(readFile(result.manifestPath, "utf8")).resolves.toContain('"kind": "folder"')
  })

  it("materializes Drive site folder entries without recursive item lookup", async () => {
    const { service } = await createTestAccountService()
    const listDriveLink = vi.spyOn(service, "listDriveLink")
      .mockResolvedValueOnce({
        items: [{ path: "empty", name: "empty", type: "folder", mimeType: null, previewKind: "download-only", size: "0" }],
        page: { hasMore: false, nextOffset: null },
      })

    const result = await service.materializeDriveLink({ url: "https://synapse.test/sites/site_123/", scope: "text" })

    expect(listDriveLink).toHaveBeenCalledTimes(1)
    expect(result.files).toEqual([{ relativePath: "empty", kind: "folder", size: "0" }])
    await expect(readdir(path.join(result.localRootPath, "content", "empty"))).resolves.toEqual([])
  })

  it("materializes a single-file Drive share when the link has no child listing", async () => {
    const { service } = await createTestAccountService()
    vi.spyOn(service, "listDriveLink").mockResolvedValueOnce({
      items: [],
      page: { hasMore: false, nextOffset: null },
    })
    vi.spyOn(service, "resolveDriveLink").mockResolvedValueOnce({
      ok: true,
      linkType: "share",
      access: { status: "ok", canRead: true, canList: false, canReadText: true, canDownload: true },
      root: { name: "需求说明.md", type: "file", previewKind: "markdown" },
      ref: { kind: "share", shareId: "shr_123", itemId: null, siteId: null, path: null, assetId: null },
    })
    const readDriveLinkText = vi.spyOn(service, "readDriveLinkText").mockResolvedValueOnce({
      path: "需求说明.md",
      mimeType: "text/markdown",
      previewKind: "markdown",
      text: "# 单文件\n正文",
      truncated: false,
      source: { linkType: "share" },
    })

    const result = await service.materializeDriveLink({ url: "https://synapse.test/share/shr_123", password: "secret", scope: "text" })

    expect(readDriveLinkText).toHaveBeenCalledWith({ url: "https://synapse.test/share/shr_123", password: "secret" })
    expect(result.entryPath).toContain("需求说明.md")
    expect(result.files).toEqual([{ relativePath: "需求说明.md", kind: "markdown", size: "18" }])
    await expect(readFile(result.entryPath!, "utf8")).resolves.toBe("# 单文件\n正文")
  })

  it("downloads Drive link files through the link-intake download endpoint", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-link-download-"))
    const outputPath = path.join(dir, "sample-data.json")
    const { service } = await createTestAccountService()
    const fetchAuthenticated = vi.spyOn(service, "fetchAuthenticated").mockResolvedValueOnce(new Response("{\"ok\":true}", {
      headers: { "Content-Type": "application/json", "Content-Length": "11" },
    }))

    const result = await service.downloadDriveLinkFile({
      url: "https://synapse.test/share/shr_123",
      password: "secret",
      path: "sample-data.json",
      outputPath,
    })

    expect(fetchAuthenticated).toHaveBeenCalledWith(
      expectedApiUrl("/drive/link-intake/download-file"),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://synapse.test/share/shr_123",
          password: "secret",
          path: "sample-data.json",
        }),
      },
      "云盘链接下载失败。",
    )
    expect(await readFile(outputPath, "utf8")).toBe("{\"ok\":true}")
    expect(result).toEqual({ localPath: outputPath, mimeType: "application/json", size: "11" })
  })

  it("recursively materializes Drive link text without sending materialize-only fields to list", async () => {
    const { service } = await createTestAccountService()
    const listDriveLink = vi.spyOn(service, "listDriveLink").mockImplementation(async (input) => {
      if (input.itemId === "folder-pages") {
        return {
          items: [
            { path: "create-task.html", name: "create-task.html", type: "file", mimeType: "text/html", previewKind: "html-source", size: "21", itemId: "page-create" },
            { path: "review-task.html", name: "review-task.html", type: "file", mimeType: "text/html", previewKind: "html-source", size: "21", itemId: "page-review" },
          ],
          page: { hasMore: false, nextOffset: null },
        }
      }
      if (input.itemId === "folder-assets") {
        return {
          items: [
            { path: "styles.css", name: "styles.css", type: "file", mimeType: "text/css", previewKind: "text", size: "18", itemId: "asset-css" },
            { path: "logo.png", name: "logo.png", type: "file", mimeType: "image/png", previewKind: "image", size: "12", itemId: "asset-logo" },
          ],
          page: { hasMore: false, nextOffset: null },
        }
      }
      return {
        items: [
          { path: "index.html", name: "index.html", type: "file", mimeType: "text/html", previewKind: "html-source", size: "13", itemId: "index" },
          { path: "pages", name: "pages", type: "folder", mimeType: null, previewKind: "download-only", size: "0", itemId: "folder-pages" },
          { path: "assets", name: "assets", type: "folder", mimeType: null, previewKind: "download-only", size: "0", itemId: "folder-assets" },
        ],
        page: { hasMore: false, nextOffset: null },
      }
    })
    vi.spyOn(service, "readDriveLinkText").mockImplementation(async (input) => ({
      path: input.path ?? "",
      mimeType: input.path?.endsWith(".css") ? "text/css" : "text/html",
      previewKind: input.path?.endsWith(".css") ? "text" : "html-source",
      text: `content:${input.path}`,
      truncated: false,
      source: { linkType: "share" },
    }))

    const result = await service.materializeDriveLink({
      url: "https://synapse.test/share/shr_html",
      password: "secret",
      scope: "text",
      maxFiles: 20,
      maxBytes: 1024 * 1024,
    })

    expect(listDriveLink).toHaveBeenNthCalledWith(1, { url: "https://synapse.test/share/shr_html", password: "secret" })
    expect(result.files.map((file) => file.relativePath)).toEqual([
      "index.html",
      "pages",
      "assets",
      "pages/create-task.html",
      "pages/review-task.html",
      "assets/styles.css",
    ])
    expect(result.skipped).toEqual([{ path: "assets/logo.png", reason: "not-text" }])
    await expect(readdir(path.join(result.localRootPath, "content", "pages"))).resolves.toEqual(["create-task.html", "review-task.html"])
    await expect(readFile(path.join(result.localRootPath, "content", "pages", "create-task.html"), "utf8"))
      .resolves.toBe("content:pages/create-task.html")
  })

  it("materializes the resolved site entry for Drive link entry scope", async () => {
    const { service } = await createTestAccountService()
    const listDriveLink = vi.spyOn(service, "listDriveLink").mockResolvedValue({
      items: [
        { path: "assets/app.css", name: "app.css", type: "file", mimeType: "text/css", previewKind: "text", size: "8" },
        { path: "index.html", name: "index.html", type: "file", mimeType: "text/html", previewKind: "html-source", size: "12" },
      ],
      page: { hasMore: false, nextOffset: null },
    })
    vi.spyOn(service, "resolveDriveLink").mockResolvedValueOnce({
      ok: true,
      linkType: "site",
      access: { status: "ok", canRead: true, canList: true, canReadText: true, canDownload: true },
      root: { name: "index.html", type: "site", previewKind: "html-source" },
      ref: { kind: "site", shareId: null, itemId: null, siteId: "site_123", path: null, assetId: null },
    })
    const readDriveLinkText = vi.spyOn(service, "readDriveLinkText").mockResolvedValueOnce({
      path: "index.html",
      mimeType: "text/html",
      previewKind: "html-source",
      text: "<!doctype html>",
      truncated: false,
      source: { linkType: "site" },
    })

    const result = await service.materializeDriveLink({
      url: "https://synapse.test/sites/site_123/",
      scope: "entry",
      maxFiles: 1,
      maxBytes: 1024,
    })

    expect(listDriveLink).not.toHaveBeenCalled()
    expect(readDriveLinkText).toHaveBeenCalledWith({ url: "https://synapse.test/sites/site_123/" })
    expect(result.files).toEqual([{ relativePath: "index.html", kind: "html", size: "15" }])
    expect(result.entryPath).toContain("index.html")
    await expect(readFile(result.entryPath!, "utf8")).resolves.toBe("<!doctype html>")
  })

  it("materializes binary files when Drive link scope is all", async () => {
    const { service } = await createTestAccountService()
    vi.spyOn(service, "listDriveLink").mockResolvedValueOnce({
      items: [{ path: "assets/logo.png", name: "logo.png", type: "file", mimeType: "image/png", previewKind: "image", size: "7", itemId: "asset-logo" }],
      page: { hasMore: false, nextOffset: null },
    })
    vi.spyOn(service, "downloadDriveLinkFile").mockImplementation(async (input) => {
      if (!input.outputPath) throw new Error("outputPath required")
      await writeFile(input.outputPath, "pngdata")
      return { localPath: input.outputPath, mimeType: "image/png", size: "7" }
    })

    const result = await service.materializeDriveLink({
      url: "https://synapse.test/share/shr_html",
      scope: "all",
      maxFiles: 5,
      maxBytes: 1024,
    })

    expect(result.files).toEqual([{ relativePath: "assets/logo.png", kind: "image", size: "7" }])
    await expect(readFile(path.join(result.localRootPath, "content", "assets", "logo.png"), "utf8")).resolves.toBe("pngdata")
  })

  it("materializes public asset links without listing a directory", async () => {
    const { service } = await createTestAccountService()
    const listDriveLink = vi.spyOn(service, "listDriveLink")
    vi.spyOn(service, "resolveDriveLink").mockResolvedValueOnce({
      ok: true,
      linkType: "public_asset",
      access: { status: "ok", canRead: true, canList: false, canReadText: false, canDownload: true },
      root: { name: "logo.png", type: "asset", previewKind: "image" },
      ref: { kind: "public_asset", shareId: null, itemId: null, siteId: null, path: null, assetId: "asset-logo" },
    })
    vi.spyOn(service, "downloadDriveLinkFile").mockImplementation(async (input) => {
      if (!input.outputPath) throw new Error("outputPath required")
      await writeFile(input.outputPath, "pngdata")
      return { localPath: input.outputPath, mimeType: "image/png", size: "7" }
    })

    const result = await service.materializeDriveLink({
      url: "https://synapse.test/files/asset-logo",
      scope: "all",
      maxBytes: 1024,
    })

    expect(listDriveLink).not.toHaveBeenCalled()
    expect(result.files).toEqual([{ relativePath: "logo.png", kind: "image", size: "7" }])
    await expect(readFile(path.join(result.localRootPath, "content", "logo.png"), "utf8")).resolves.toBe("pngdata")
  })

  it("skips oversized public asset materialize downloads before reading declared-large responses", async () => {
    const { service } = await createTestAccountService()
    vi.spyOn(service, "resolveDriveLink").mockResolvedValueOnce({
      ok: true,
      linkType: "public_asset",
      access: { status: "ok", canRead: true, canList: false, canReadText: false, canDownload: true },
      root: { name: "logo.png", type: "asset", previewKind: "image" },
      ref: { kind: "public_asset", shareId: null, itemId: null, siteId: null, path: null, assetId: "asset-logo" },
    })
    const fetchAuthenticated = vi.spyOn(service, "fetchAuthenticated").mockResolvedValueOnce(new Response(new ReadableStream({
      pull() {
        throw new Error("body should not be read")
      },
    }), {
      headers: { "Content-Type": "image/png", "Content-Length": "7" },
    }))

    const result = await service.materializeDriveLink({
      url: "https://synapse.test/files/asset-logo",
      scope: "all",
      maxBytes: 3,
    })

    expect(fetchAuthenticated).toHaveBeenCalled()
    expect(result.files).toEqual([])
    expect(result.skipped).toEqual([{ path: "logo.png", reason: "max-bytes" }])
    await expect(readdir(path.join(result.localRootPath, "content"))).resolves.toEqual([])
  })

  it("stops single-file materialize downloads when streams exceed maxBytes", async () => {
    const { service } = await createTestAccountService()
    vi.spyOn(service, "resolveDriveLink").mockResolvedValueOnce({
      ok: true,
      linkType: "share",
      access: { status: "ok", canRead: true, canList: false, canReadText: false, canDownload: true },
      root: { name: "logo.png", type: "file", previewKind: "image" },
      ref: { kind: "share", shareId: "shr_123", itemId: null, siteId: null, path: null, assetId: null },
    })
    vi.spyOn(service, "fetchAuthenticated").mockResolvedValueOnce(new Response("pngdata", {
      headers: { "Content-Type": "image/png" },
    }))

    const result = await service.materializeDriveLink({
      url: "https://synapse.test/share/shr_123",
      scope: "entry",
      maxBytes: 3,
    })

    expect(result.files).toEqual([])
    expect(result.skipped).toEqual([{ path: "logo.png", reason: "max-bytes" }])
    await expect(readdir(path.join(result.localRootPath, "content"))).resolves.toEqual([])
  })

  it("rejects local files over the shared single file limit before preparing upload", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-local-too-large-"))
    const filePath = path.join(dir, "large.bin")
    await writeFile(filePath, "")
    await truncate(filePath, DRIVE_MAX_FILE_BYTES + 1)

    const { service } = await createTestAccountService()
    vi.spyOn(service, "prepareDriveUpload")

    await expect(service.uploadDriveLocalItems({
      parentId: null,
      items: [{ kind: "file", path: filePath, name: "large.bin", mimeType: "application/octet-stream" }],
    })).resolves.toEqual({
      completed: 0,
      failed: 1,
      skipped: 0,
      message: "文件超过 100MB 限制。",
    })

    expect(service.prepareDriveUpload).not.toHaveBeenCalled()
  })

  it("keeps sanitized server upload prepare errors in local upload results", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-local-prepare-error-"))
    const filePath = path.join(dir, "report.txt")
    await writeFile(filePath, "hello")
    const prepareError = httpError("上传准备失败。 (POST /api/drive/uploads/prepare HTTP 400): 云盘空间不足。")
    const { service } = await createTestAccountService()
    vi.spyOn(service, "prepareDriveUpload").mockRejectedValueOnce(prepareError)

    await expect(service.uploadDriveLocalItems({
      parentId: null,
      items: [{ kind: "file", path: filePath, name: "report.txt", mimeType: "text/plain" }],
    })).resolves.toEqual({
      completed: 0,
      failed: 1,
      skipped: 0,
      message: "上传准备失败。 (POST /api/drive/uploads/prepare HTTP 400): 云盘空间不足。",
    })
  })

  it("keeps sanitized server folder prepare errors in local upload results", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-folder-prepare-error-"))
    const filePath = path.join(dir, "report.txt")
    await writeFile(filePath, "hello")
    const prepareError = httpError("上传准备失败。 (POST /api/drive/uploads/folder/prepare HTTP 400): 云盘空间不足。")
    const { service } = await createTestAccountService()
    vi.spyOn(service, "prepareDriveFolderUpload").mockRejectedValueOnce(prepareError)

    await expect(service.uploadDriveLocalItems({
      parentId: "folder-1",
      items: [{ kind: "folder", folderName: "docs", files: [{ path: filePath, relativePath: "report.txt", mimeType: "text/plain" }] }],
    })).resolves.toEqual({
      completed: 0,
      failed: 1,
      skipped: 0,
      message: "上传准备失败。 (POST /api/drive/uploads/folder/prepare HTTP 400): 云盘空间不足。",
    })
  })

  it("keeps sanitized server public asset prepare errors in local upload results", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-public-asset-prepare-error-"))
    const filePath = path.join(dir, "quota.png")
    await writeFile(filePath, "hello")
    const prepareError = httpError("上传准备失败。 (POST /api/drive/public-assets/uploads/prepare HTTP 400): 云盘空间不足。")
    const { service } = await createTestAccountService()
    vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson").mockRejectedValueOnce(prepareError)

    await expect(service.uploadDrivePublicAssets({
      files: [{ path: filePath, name: "quota.png", mimeType: null }],
    })).resolves.toEqual({
      results: [
        {
          status: "rejected",
          fileName: "quota.png",
          message: "上传准备失败。 (POST /api/drive/public-assets/uploads/prepare HTTP 400): 云盘空间不足。",
        },
      ],
    })
  })

  it("preserves existing prepared upload content-length headers", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-local-existing-length-"))
    const filePath = path.join(dir, "report.txt")
    await writeFile(filePath, "hello")

    const fetch = vi.fn(async (_url, init) => {
      expect(init?.headers).toMatchObject({
        "Content-Type": "text/plain",
        "content-length": "already-set",
      })
      expect(init?.headers).not.toMatchObject({ "Content-Length": "5" })
      return new Response(null, { status: 200 })
    }) as unknown as typeof globalThis.fetch

    const { service } = await createTestAccountService({ fetch })
    vi.spyOn(service, "prepareDriveUpload").mockResolvedValue({
      item: driveItem({ id: "file-1", name: "report.txt", size: "5" }),
      sessionId: "session-file-1",
      upload: {
        expiresAt: "2026-06-09T00:10:00.000Z",
        headers: { "Content-Type": "text/plain", "content-length": "already-set" },
        method: "PUT",
        url: "https://upload.example.test/file-1",
      },
    })
    vi.spyOn(service, "completeDriveUpload").mockResolvedValue(
      driveItem({ id: "file-1", name: "report.txt", size: "5" }),
    )
    vi.spyOn(service, "cancelDriveUpload").mockResolvedValue({ ok: true })

    await expect(service.uploadDriveLocalItems({
      parentId: "folder-1",
      items: [{ kind: "file", path: filePath, name: "report.txt", mimeType: "text/plain" }],
    })).resolves.toEqual({ completed: 1, failed: 0, skipped: 0 })
  })

  it("uploads local drive folders with the selected folder name and relative manifest", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-local-folder-"))
    const docsDir = path.join(dir, "项目A", "docs")
    await mkdir(docsDir, { recursive: true })
    const firstPath = path.join(dir, "项目A", "a.md")
    const secondPath = path.join(docsDir, "b.md")
    await writeFile(firstPath, "alpha")
    await writeFile(secondPath, "beta")

    const fetch = vi.fn(async () => new Response(null, { status: 200 })) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    vi.spyOn(service, "prepareDriveFolderUpload").mockResolvedValue({
      root: driveItem({ id: "folder-root", name: "项目A", type: "folder", size: "0" }),
      rootCreated: true,
      entries: [
        preparedFolderEntry("a.md", "session-a", "https://upload.example.test/a"),
        preparedFolderEntry("docs/b.md", "session-b", "https://upload.example.test/b"),
      ],
    })
    vi.spyOn(service, "completeDriveUpload")
      .mockResolvedValueOnce(driveItem({ id: "a", name: "a.md", size: "5" }))
      .mockResolvedValueOnce(driveItem({ id: "b", name: "b.md", size: "4" }))
    vi.spyOn(service, "cancelDriveUpload").mockResolvedValue({ ok: true })

    await expect(service.uploadDriveLocalItems({
      parentId: null,
      items: [{
        kind: "folder",
        folderName: "项目A",
        files: [
          { path: firstPath, relativePath: "a.md", mimeType: "text/markdown" },
          { path: secondPath, relativePath: "docs/b.md", mimeType: null },
        ],
      }],
    })).resolves.toEqual({ completed: 2, completedDirectories: 1, failed: 0, skipped: 0 })

    expect(service.prepareDriveFolderUpload).toHaveBeenCalledWith({
      parentId: null,
      folderName: "项目A",
      files: [
        { relativePath: "a.md", size: "5", mimeType: "text/markdown", createOnly: true },
        { relativePath: "docs/b.md", size: "4", mimeType: null, createOnly: true },
      ],
    })
  })

  it("keeps empty directory entries in local folder uploads", async () => {
    const { service } = await createTestAccountService()
    vi.spyOn(service, "prepareDriveFolderUpload").mockResolvedValue({
      root: driveItem({ id: "folder-root", name: "项目A", type: "folder", size: "0" }),
      rootCreated: true,
      entries: [],
    })
    vi.spyOn(service, "completeDriveUpload").mockResolvedValue(driveItem())

    await expect(service.uploadDriveLocalItems({
      parentId: null,
      items: [{
        kind: "folder",
        folderName: "项目A",
        directories: [
          { relativePath: "empty" },
          { relativePath: "nested/leaf" },
        ],
        files: [],
      }],
    })).resolves.toEqual({ completed: 0, completedDirectories: 3, failed: 0, skipped: 0 })

    expect(service.prepareDriveFolderUpload).toHaveBeenCalledWith({
      parentId: null,
      folderName: "项目A",
      directories: [
        { relativePath: "empty" },
        { relativePath: "nested/leaf" },
      ],
      files: [],
    })
    expect(service.completeDriveUpload).not.toHaveBeenCalled()
  })

  it("reports directory-only folder prepare failures as failures", async () => {
    const { service } = await createTestAccountService()
    vi.spyOn(service, "prepareDriveFolderUpload").mockRejectedValue(new Error("network down"))

    await expect(service.uploadDriveLocalItems({
      parentId: null,
      items: [{
        kind: "folder",
        folderName: "项目A",
        directories: [
          { relativePath: "empty" },
          { relativePath: "nested/leaf" },
        ],
        files: [],
      }],
    })).resolves.toEqual({
      completed: 0,
      failed: 0,
      failedDirectories: 3,
      skipped: 0,
      message: "上传失败。",
    })
  })

  it("cleans up a newly prepared folder root when every local folder upload fails", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-local-folder-failed-"))
    const firstPath = path.join(dir, "a.md")
    const secondPath = path.join(dir, "b.md")
    await writeFile(firstPath, "alpha")
    await writeFile(secondPath, "beta")

    const { service } = await createTestAccountService()
    vi.spyOn(service, "prepareDriveFolderUpload").mockResolvedValue({
      root: driveItem({ id: "folder-root", name: "项目A", type: "folder", size: "0" }),
      rootCreated: true,
      entries: [
        preparedFolderEntry("a.md", "session-a", "https://upload.example.test/a"),
        preparedFolderEntry("b.md", "session-b", "https://upload.example.test/b"),
      ],
    })
    vi.spyOn(service as unknown as {
      putPreparedUploadFromPath: (...args: unknown[]) => Promise<void>
    }, "putPreparedUploadFromPath").mockRejectedValue(new Error("network down"))
    vi.spyOn(service, "completeDriveUpload").mockResolvedValue(driveItem())
    vi.spyOn(service, "cancelDriveUpload").mockResolvedValue({ ok: true })
    vi.spyOn(service, "deleteDriveItem").mockResolvedValue({ ok: true })

    await expect(service.uploadDriveLocalItems({
      parentId: null,
      items: [{
        kind: "folder",
        folderName: "项目A",
        files: [
          { path: firstPath, relativePath: "a.md", mimeType: "text/markdown" },
          { path: secondPath, relativePath: "b.md", mimeType: "text/markdown" },
        ],
      }],
    })).resolves.toEqual({ completed: 0, failed: 2, skipped: 0, message: "上传失败。" })

    expect(service.cancelDriveUpload).toHaveBeenCalledWith("session-a")
    expect(service.cancelDriveUpload).toHaveBeenCalledWith("session-b")
    expect(service.deleteDriveItem).toHaveBeenCalledWith("folder-root")
  })

  it("cancels the active and queued folder upload sessions when aborted", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-local-folder-abort-"))
    try {
      const firstPath = path.join(dir, "a.md")
      const secondPath = path.join(dir, "b.md")
      await writeFile(firstPath, "alpha")
      await writeFile(secondPath, "beta")
      const fetch = vi.fn(async (_url, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError")), { once: true })
      })) as unknown as typeof globalThis.fetch
      const { service } = await createTestAccountService({ fetch })
      vi.spyOn(service, "prepareDriveFolderUpload").mockResolvedValue({
        root: driveItem({ id: "folder-root", name: "项目A", type: "folder", size: "0" }),
        rootCreated: true,
        entries: [
          preparedFolderEntry("a.md", "session-a", "https://upload.example.test/a"),
          preparedFolderEntry("b.md", "session-b", "https://upload.example.test/b"),
        ],
      })
      vi.spyOn(service, "cancelDriveUpload").mockResolvedValue({ ok: true })
      const controller = new AbortController()

      const upload = service.uploadDriveLocalItems({
        parentId: null,
        items: [{
          kind: "folder",
          folderName: "项目A",
          files: [
            { path: firstPath, relativePath: "a.md", mimeType: "text/markdown" },
            { path: secondPath, relativePath: "b.md", mimeType: "text/markdown" },
          ],
        }],
      }, { signal: controller.signal })
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
      controller.abort()

      await expect(upload).rejects.toThrow()
      expect(service.cancelDriveUpload).toHaveBeenCalledWith("session-a")
      expect(service.cancelDriveUpload).toHaveBeenCalledWith("session-b")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("skips non-canonical local drive folder relative paths before prepare", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-local-folder-safe-paths-"))
    await mkdir(path.join(dir, "safe", "docs"), { recursive: true })
    await mkdir(path.join(dir, "secret"), { recursive: true })
    const validPath = path.join(dir, "safe", "docs", "a.md")
    const doubleSlashPath = path.join(dir, "secret", "double-slash.md")
    const dotSegmentPath = path.join(dir, "secret", "dot-segment.md")
    const trailingSlashPath = path.join(dir, "secret", "trailing-slash.md")
    await writeFile(validPath, "alpha")
    await writeFile(doubleSlashPath, "double")
    await writeFile(dotSegmentPath, "dot")
    await writeFile(trailingSlashPath, "trailing")

    const fetch = vi.fn(async () => new Response(null, { status: 200 })) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    vi.spyOn(service, "prepareDriveFolderUpload").mockResolvedValue({
      root: driveItem({ id: "folder-root", name: "项目A", type: "folder", size: "0" }),
      rootCreated: true,
      entries: [preparedFolderEntry("docs/a.md", "session-a", "https://upload.example.test/a")],
    })
    vi.spyOn(service, "completeDriveUpload").mockResolvedValue(
      driveItem({ id: "a", name: "a.md", size: "5" }),
    )
    vi.spyOn(service, "cancelDriveUpload").mockResolvedValue({ ok: true })

    const result = await service.uploadDriveLocalItems({
      parentId: null,
      items: [{
        kind: "folder",
        folderName: "项目A",
        files: [
          { path: validPath, relativePath: "docs/a.md", mimeType: "text/markdown" },
          { path: doubleSlashPath, relativePath: "docs//b.md", mimeType: "text/markdown" },
          { path: dotSegmentPath, relativePath: "docs/./b.md", mimeType: "text/markdown" },
          { path: trailingSlashPath, relativePath: "docs/", mimeType: "text/markdown" },
        ],
      }],
    })

    expect(result).toEqual({ completed: 1, completedDirectories: 1, failed: 0, skipped: 3 })
    expect(service.prepareDriveFolderUpload).toHaveBeenCalledWith({
      parentId: null,
      folderName: "项目A",
      files: [{ relativePath: "docs/a.md", size: "5", mimeType: "text/markdown", createOnly: true }],
    })
    const prepareCalls = JSON.stringify(vi.mocked(service.prepareDriveFolderUpload).mock.calls)
    expect(prepareCalls).not.toContain("docs//b.md")
    expect(prepareCalls).not.toContain("docs/./b.md")
    expect(prepareCalls).not.toContain("\"docs/\"")
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain(doubleSlashPath)
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain(dotSegmentPath)
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain(trailingSlashPath)
  })

  it("skips duplicate local drive folder relative paths before prepare", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-local-folder-duplicates-"))
    await mkdir(path.join(dir, "first"), { recursive: true })
    await mkdir(path.join(dir, "second"), { recursive: true })
    const firstPath = path.join(dir, "first", "a.md")
    const duplicatePath = path.join(dir, "second", "a.md")
    await writeFile(firstPath, "alpha")
    await writeFile(duplicatePath, "duplicate")

    const fetch = vi.fn(async () => new Response(null, { status: 200 })) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    vi.spyOn(service, "prepareDriveFolderUpload").mockResolvedValue({
      root: driveItem({ id: "folder-root", name: "项目A", type: "folder", size: "0" }),
      rootCreated: true,
      entries: [preparedFolderEntry("docs/a.md", "session-a", "https://upload.example.test/a")],
    })
    vi.spyOn(service, "completeDriveUpload").mockResolvedValue(
      driveItem({ id: "a", name: "a.md", size: "5" }),
    )
    vi.spyOn(service, "cancelDriveUpload").mockResolvedValue({ ok: true })

    const result = await service.uploadDriveLocalItems({
      parentId: null,
      items: [{
        kind: "folder",
        folderName: "项目A",
        files: [
          { path: firstPath, relativePath: "docs/a.md", mimeType: "text/markdown" },
          { path: duplicatePath, relativePath: "docs/a.md", mimeType: "text/markdown" },
        ],
      }],
    })

    expect(result).toEqual({ completed: 1, completedDirectories: 1, failed: 0, skipped: 1 })
    expect(service.prepareDriveFolderUpload).toHaveBeenCalledWith({
      parentId: null,
      folderName: "项目A",
      files: [{ relativePath: "docs/a.md", size: "5", mimeType: "text/markdown", createOnly: true }],
    })
    const warnings = JSON.stringify(accountLogger.warn.mock.calls)
    expect(warnings).toContain("duplicate-relative-path")
    expect(warnings).not.toContain(duplicatePath)
    expect(warnings).not.toContain("docs/a.md")
  })

  it("continues local drive uploads after one file fails and cancels the failed session", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-drive-local-partial-"))
    const firstPath = path.join(dir, "first.txt")
    const secondPath = path.join(dir, "second.txt")
    await writeFile(firstPath, "first")
    await writeFile(secondPath, "second")

    const fetch = vi.fn(async (url) => (
      String(url).includes("first")
        ? new Response("nope", { status: 500 })
        : new Response(null, { status: 200 })
    )) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    vi.spyOn(service, "prepareDriveUpload")
      .mockResolvedValueOnce(preparedFile("session-first", "https://upload.example.test/first"))
      .mockResolvedValueOnce(preparedFile("session-second", "https://upload.example.test/second"))
    vi.spyOn(service, "completeDriveUpload").mockResolvedValue(
      driveItem({ id: "second", name: "second.txt", size: "6" }),
    )
    vi.spyOn(service, "cancelDriveUpload").mockResolvedValue({ ok: true })

    await expect(service.uploadDriveLocalItems({
      parentId: null,
      items: [
        { kind: "file", path: firstPath, name: "first.txt", mimeType: null },
        { kind: "file", path: secondPath, name: "second.txt", mimeType: null },
      ],
    })).resolves.toMatchObject({ completed: 1, failed: 1, skipped: 0 })

    expect(service.cancelDriveUpload).toHaveBeenCalledWith("session-first")
    expect(service.completeDriveUpload).toHaveBeenCalledWith("session-second")
  })

  it("infers public asset MIME types before upload and replace prepare requests", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-public-asset-local-"))
    const uploadPath = path.join(dir, "report.pdf")
    const replacePath = path.join(dir, "notes.md")
    await writeFile(uploadPath, "hello")
    await writeFile(replacePath, "banner")
    const asset = drivePublicAsset()
    const { service } = await createTestAccountService()
    const requestAuthenticatedJson = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson")
      .mockResolvedValueOnce(preparedFile("upload-session", "https://upload.example.test/public-asset-upload"))
      .mockResolvedValueOnce(asset)
      .mockResolvedValueOnce(preparedFile("replace-session", "https://upload.example.test/public-asset-replace"))
      .mockResolvedValueOnce(asset)
    vi.spyOn(service as unknown as {
      putPreparedUploadFromPath: (...args: unknown[]) => Promise<void>
    }, "putPreparedUploadFromPath").mockResolvedValue(undefined)

    await expect(service.uploadDrivePublicAssets({
      files: [{ path: uploadPath, name: "report.pdf", mimeType: null }],
    })).resolves.toEqual({ results: [{ status: "fulfilled", fileName: "report.pdf", asset }] })
    await expect(service.replaceDrivePublicAssetFile({
      assetId: asset.assetId,
      path: replacePath,
      name: "notes.md",
      mimeType: null,
    })).resolves.toEqual(asset)

    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(
      1,
      "POST",
      expectedApiUrl("/drive/public-assets/uploads/prepare"),
      { name: "report.pdf", size: "5", mimeType: "application/pdf" },
      "上传准备失败。",
    )
    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(
      3,
      "POST",
      expectedApiUrl(`/drive/public-assets/${encodeURIComponent(asset.assetId)}/replace/prepare`),
      { name: "notes.md", size: "6", mimeType: "text/markdown" },
      "替换准备失败。",
    )
  })

  it("uploads binary public assets through prepare, PUT, and complete", async () => {
    const bytes = new TextEncoder().encode("hello").buffer
    const asset = drivePublicAsset({ name: "logo.png", size: "5", mimeType: "image/png" })
    const fetch = vi.fn(async (_url, init) => {
      expect(init?.method).toBe("PUT")
      expect(init?.headers).toMatchObject({ "Content-Length": "5" })
      expect(init?.body).toEqual(Buffer.from(bytes))
      return new Response(null, { status: 200 })
    }) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    const requestAuthenticatedJson = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson")
      .mockResolvedValueOnce(preparedFile("upload-session", "https://upload.example.test/public-asset-binary"))
      .mockResolvedValueOnce(asset)

    await expect(service.uploadDrivePublicAssetBinary({
      name: "logo.png",
      mimeType: "",
      data: bytes,
    })).resolves.toEqual(asset)

    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(
      1,
      "POST",
      expectedApiUrl("/drive/public-assets/uploads/prepare"),
      { name: "logo.png", size: "5", mimeType: "image/png" },
      "上传准备失败。",
    )
    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(
      2,
      "POST",
      expectedApiUrl("/drive/public-assets/uploads/upload-session/complete"),
      undefined,
      "上传确认失败。",
    )
  })

  it("retries binary public asset completion before reporting failure", async () => {
    const bytes = new TextEncoder().encode("hello").buffer
    const asset = drivePublicAsset({ name: "logo.png", size: "5", mimeType: "image/png" })
    const fetch = vi.fn(async () => new Response(null, { status: 200 })) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    const requestAuthenticatedJson = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson")
      .mockResolvedValueOnce(preparedFile("upload-session", "https://upload.example.test/public-asset-binary"))
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce(asset)

    await expect(service.uploadDrivePublicAssetBinary({
      name: "logo.png",
      mimeType: "image/png",
      data: bytes,
    })).resolves.toEqual(asset)

    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(
      2,
      "POST",
      expectedApiUrl("/drive/public-assets/uploads/upload-session/complete"),
      undefined,
      "上传确认失败。",
    )
    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(
      3,
      "POST",
      expectedApiUrl("/drive/public-assets/uploads/upload-session/complete"),
      undefined,
      "上传确认失败。",
    )
  })

  it("rejects unsupported binary public asset uploads before prepare", async () => {
    const bytes = new TextEncoder().encode("plain text").buffer
    const { service } = await createTestAccountService()
    const requestAuthenticatedJson = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson")

    await expect(service.uploadDrivePublicAssetBinary({
      name: "note.txt",
      mimeType: "text/plain",
      data: bytes,
    })).rejects.toThrow(DRIVE_PUBLIC_ASSET_IMAGE_UNSUPPORTED_FORMAT_MESSAGE)

    expect(requestAuthenticatedJson).not.toHaveBeenCalled()
  })

  it("rejects unsupported local public asset uploads and replacements before prepare", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-public-asset-unsupported-"))
    const uploadPath = path.join(dir, "vector.svg")
    const replacePath = path.join(dir, "page.html")
    await writeFile(uploadPath, "<svg />")
    await writeFile(replacePath, "<html></html>")
    const { service } = await createTestAccountService()
    const requestAuthenticatedJson = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson")

    await expect(service.uploadDrivePublicAssets({
      files: [{ path: uploadPath, name: "vector.svg", mimeType: null }],
    })).resolves.toEqual({
      results: [{
        status: "rejected",
        fileName: "vector.svg",
        message: DRIVE_PUBLIC_ASSET_UNSUPPORTED_FORMAT_MESSAGE,
      }],
    })

    await expect(service.replaceDrivePublicAssetFile({
      assetId: "asset_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ",
      path: replacePath,
      name: "page.html",
      mimeType: "text/html",
    })).rejects.toThrow(DRIVE_PUBLIC_ASSET_UNSUPPORTED_FORMAT_MESSAGE)

    expect(requestAuthenticatedJson).not.toHaveBeenCalled()
  })

  it("cancels binary public asset uploads when PUT fails after prepare", async () => {
    const bytes = new TextEncoder().encode("hello").buffer
    const fetch = vi.fn(async () => textResponse("upload failed", 500)) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    const requestAuthenticatedJson = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson")
      .mockResolvedValueOnce(preparedFile("upload-session", "https://upload.example.test/public-asset-binary"))
      .mockResolvedValueOnce({ ok: true })

    await expect(service.uploadDrivePublicAssetBinary({
      name: "logo.png",
      mimeType: "image/png",
      data: bytes,
    })).rejects.toThrow("上传失败")

    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(
      2,
      "POST",
      expectedApiUrl("/drive/public-assets/uploads/upload-session/cancel"),
      undefined,
      "上传取消失败。",
    )
  })

  it("lists public assets and trash with search query parameters", async () => {
    const { service } = await createTestAccountService()
    const page = { items: [], total: 0, page: { offset: 0, limit: 50, hasMore: false, nextOffset: null } }
    const getAuthenticatedJson = vi.spyOn(service as unknown as {
      getAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "getAuthenticatedJson").mockResolvedValue(page)

    await expect(service.listDrivePublicAssets({ offset: 0, limit: 50, search: "logo" })).resolves.toEqual(page)
    await expect(service.listDriveTrash({ offset: 50, limit: 50, search: "old report" })).resolves.toEqual(page)

    expect(getAuthenticatedJson).toHaveBeenNthCalledWith(
      1,
      expectedApiUrl("/drive/public-assets?offset=0&limit=50&search=logo"),
      "公开素材加载失败。",
    )
    expect(getAuthenticatedJson).toHaveBeenNthCalledWith(
      2,
      expectedApiUrl("/drive/trash?offset=50&limit=50&search=old+report"),
      "回收站加载失败。",
    )
  })

  it("calls Drive site APIs and rewrites URLs to the configured public app URL", async () => {
    const { service } = await createTestAccountService()
    const site = driveSite({ siteId: "site_abc", url: "https://server.example/sites/site_abc/" })
    const protectedSite = driveSite({
      siteId: "site_abc",
      url: "https://server.example/sites/site_abc/",
      urlWithPassword: "https://server.example/sites/site_abc/?password=server-secret",
      passwordEnabled: true,
      password: "SitePw1",
      accessMode: "password",
      expiresAt: "2026-06-26T00:00:00.000Z",
    })
    const page = { items: [site], total: 1, page: { offset: 0, limit: 50, hasMore: false, nextOffset: null } }
    const preflight = {
      sourceFolderItemId: "folder-1",
      sourceFolderName: "产品原型",
      htmlFiles: ["index.html"],
      defaultEntryPath: "index.html",
      fileCount: 3,
      totalBytes: "128",
      includesJavaScript: true,
    }
    const getAuthenticatedJson = vi.spyOn(service as unknown as {
      getAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "getAuthenticatedJson")
      .mockResolvedValueOnce(preflight)
      .mockResolvedValueOnce(page)
    const requestAuthenticatedJson = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson")
      .mockResolvedValueOnce(site)
      .mockResolvedValueOnce(protectedSite)
      .mockResolvedValueOnce(site)
      .mockResolvedValueOnce(site)
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce(site)

    await expect(service.preflightDriveSite({ sourceFolderItemId: "folder-1" })).resolves.toEqual(preflight)
    await expect(service.createDriveSite({
      sourceFolderItemId: "folder-1",
      name: "产品原型",
      entryPath: null,
      accessMode: "public",
      expiresIn: "forever",
    })).resolves.toMatchObject({ siteId: "site_abc", url: `${expectedPublicAppUrl}/sites/site_abc/` })
    await expect(service.listDriveSites({ offset: 0, limit: 50, search: "原型", status: "active" }))
      .resolves.toMatchObject({ items: [{ siteId: "site_abc", url: `${expectedPublicAppUrl}/sites/site_abc/` }] })
    await expect(service.updateDriveSiteAccess({
      siteId: "site_abc",
      accessMode: "password",
      expiresIn: "7d",
    })).resolves.toMatchObject({
      siteId: "site_abc",
      url: `${expectedPublicAppUrl}/sites/site_abc/`,
      urlWithPassword: `${expectedPublicAppUrl}/sites/site_abc/?password=SitePw1`,
      password: "SitePw1",
    })
    await expect(service.disableDriveSite("site_abc")).resolves.toMatchObject({ siteId: "site_abc" })
    await expect(service.enableDriveSite("site_abc")).resolves.toMatchObject({ siteId: "site_abc" })
    await expect(service.deleteDriveSite("site_abc")).resolves.toEqual({ ok: true })
    await expect(service.republishDriveSite({ siteId: "site_abc", entryPath: "index.html" })).resolves.toMatchObject({ siteId: "site_abc" })

    expect(getAuthenticatedJson).toHaveBeenNthCalledWith(
      1,
      expectedApiUrl("/drive/sites/preflight?sourceFolderItemId=folder-1"),
      "网页分享检查失败。",
    )
    expect(getAuthenticatedJson).toHaveBeenNthCalledWith(
      2,
      expectedApiUrl("/drive/sites?offset=0&limit=50&search=%E5%8E%9F%E5%9E%8B&status=active"),
      "网页分享列表加载失败。",
    )
    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(
      1,
      "POST",
      expectedApiUrl("/drive/sites"),
      { sourceFolderItemId: "folder-1", name: "产品原型", entryPath: null, accessMode: "public", expiresIn: "forever" },
      "网页分享创建失败。",
    )
    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(
      2,
      "PATCH",
      expectedApiUrl("/drive/sites/site_abc/access"),
      { accessMode: "password", expiresIn: "7d" },
      "网页分享访问设置保存失败。",
    )
    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(3, "POST", expectedApiUrl("/drive/sites/site_abc/disable"), undefined, "停止网页分享失败。")
    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(4, "POST", expectedApiUrl("/drive/sites/site_abc/enable"), undefined, "恢复网页分享失败。")
    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(5, "DELETE", expectedApiUrl("/drive/sites/site_abc"), undefined, "删除网页分享失败。")
    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(
      6,
      "POST",
      expectedApiUrl("/drive/sites/site_abc/republish"),
      { entryPath: "index.html" },
      "更新网页失败。",
    )
  })

  it("keeps ordered public asset upload results and cancels failed sessions", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-public-asset-batch-"))
    const okPath = path.join(dir, "ok.png")
    const failedPath = path.join(dir, "failed.png")
    await writeFile(okPath, "ok")
    await writeFile(failedPath, "failed")
    const okAsset = drivePublicAsset({ assetId: "asset_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ", name: "ok.png" })
    const { service } = await createTestAccountService()
    const requestAuthenticatedJson = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson").mockImplementation(async (method, url, body) => {
      const urlText = String(url)
      if (urlText.endsWith("/drive/public-assets/uploads/prepare") && (body as { readonly name?: string }).name === "ok.png") {
        return preparedFile("public-upload-ok", "https://upload.example.test/public-ok")
      }
      if (urlText.endsWith("/drive/public-assets/uploads/prepare") && (body as { readonly name?: string }).name === "failed.png") {
        return preparedFile("public-upload-failed", "https://upload.example.test/public-failed")
      }
      if (urlText.endsWith("/drive/public-assets/uploads/public-upload-ok/complete")) return okAsset
      if (urlText.endsWith("/drive/public-assets/uploads/public-upload-failed/cancel")) return { ok: true }
      throw new Error(`unexpected ${String(method)} ${urlText}`)
    })
    vi.spyOn(service as unknown as {
      putPreparedUploadFromPath: (upload: DriveUploadPrepareResult["upload"], filePath: string, size: number) => Promise<void>
    }, "putPreparedUploadFromPath").mockImplementation(async (upload) => {
      if (upload.url.includes("public-failed")) throw new Error("network down")
    })

    await expect(service.uploadDrivePublicAssets({
      files: [
        { path: okPath, name: "ok.png", mimeType: null },
        { path: failedPath, name: "failed.png", mimeType: null },
      ],
    })).resolves.toEqual({
      results: [
        { status: "fulfilled", fileName: "ok.png", asset: okAsset },
        { status: "rejected", fileName: "failed.png", message: "上传失败。" },
      ],
    })

    expect(requestAuthenticatedJson).toHaveBeenCalledWith(
      "POST",
      expectedApiUrl("/drive/public-assets/uploads/public-upload-failed/cancel"),
      undefined,
      "上传取消失败。",
    )
  })

  it("cancels public asset replacement sessions when local upload fails", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-public-asset-replace-"))
    const replacePath = path.join(dir, "replacement.png")
    await writeFile(replacePath, "replacement")
    const asset = drivePublicAsset()
    const { service } = await createTestAccountService()
    const requestAuthenticatedJson = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson").mockImplementation(async (method, url) => {
      const urlText = String(url)
      if (urlText.endsWith(`/drive/public-assets/${encodeURIComponent(asset.assetId)}/replace/prepare`)) {
        return preparedFile("public-replace-failed", "https://upload.example.test/public-replace")
      }
      if (urlText.endsWith(`/drive/public-assets/${encodeURIComponent(asset.assetId)}/replace/public-replace-failed/cancel`)) {
        return { ok: true }
      }
      throw new Error(`unexpected ${String(method)} ${urlText}`)
    })
    vi.spyOn(service as unknown as {
      putPreparedUploadFromPath: (...args: unknown[]) => Promise<void>
    }, "putPreparedUploadFromPath").mockRejectedValue(new Error("upload failed"))

    await expect(service.replaceDrivePublicAssetFile({
      assetId: asset.assetId,
      path: replacePath,
      name: "replacement.png",
      mimeType: null,
    })).rejects.toThrow("upload failed")

    expect(requestAuthenticatedJson).toHaveBeenCalledWith(
      "POST",
      expectedApiUrl(`/drive/public-assets/${encodeURIComponent(asset.assetId)}/replace/public-replace-failed/cancel`),
      undefined,
      "替换取消失败。",
    )
  })

  it("retries public asset replacement completion before reporting failure", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "synapse-public-asset-replace-retry-"))
    const replacePath = path.join(dir, "replacement.png")
    await writeFile(replacePath, "replacement")
    const asset = drivePublicAsset()
    const { service } = await createTestAccountService()
    const requestAuthenticatedJson = vi.spyOn(service as unknown as {
      requestAuthenticatedJson: (...args: unknown[]) => Promise<unknown>
    }, "requestAuthenticatedJson")
      .mockResolvedValueOnce(preparedFile("replace-session", "https://upload.example.test/public-replace"))
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce(asset)
    vi.spyOn(service as unknown as {
      putPreparedUploadFromPath: (...args: unknown[]) => Promise<void>
    }, "putPreparedUploadFromPath").mockResolvedValue(undefined)

    await expect(service.replaceDrivePublicAssetFile({
      assetId: asset.assetId,
      path: replacePath,
      name: "replacement.png",
      mimeType: "image/png",
    })).resolves.toEqual(asset)

    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(
      2,
      "POST",
      expectedApiUrl(`/drive/public-assets/${encodeURIComponent(asset.assetId)}/replace/replace-session/complete`),
      undefined,
      "替换确认失败。",
    )
    expect(requestAuthenticatedJson).toHaveBeenNthCalledWith(
      3,
      "POST",
      expectedApiUrl(`/drive/public-assets/${encodeURIComponent(asset.assetId)}/replace/replace-session/complete`),
      undefined,
      "替换确认失败。",
    )
  })

  it("does not leak local paths in local upload summaries or logs", async () => {
    const missingPath = "/tmp/synapse-secret-folder/secret-token.txt"
    const { service } = await createTestAccountService()

    const result = await service.uploadDriveLocalItems({
      parentId: null,
      items: [{ kind: "file", path: missingPath, name: "secret-token.txt", mimeType: null }],
    })

    expect(result).toMatchObject({ completed: 0, failed: 0, skipped: 1 })
    expect(JSON.stringify(result)).not.toContain(missingPath)
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain(missingPath)
  })

  it("uses the generated API base URL instead of switching by package mode", async () => {
    const { namespace, service } = await createTestAccountService({ isPackaged: true })

    expect(service.getApiBaseUrlForLive()).toBe(expectedApiBaseUrl)

    const result = await service.startLogin()
    expect(result.loginUrl).toBeDefined()
    expect(new URL(result.loginUrl!).origin).toBe(new URL(expectedPublicAppUrl).origin)
    expect(await namespace.getSingleton()).toMatchObject({
      activeAttempt: {
        apiBaseUrl: expectedApiBaseUrl,
      },
    })
  })

  it("reports browser open failures without blaming account storage", async () => {
    const { namespace, openExternal, service } = await createTestAccountService()
    openExternal.mockRejectedValueOnce(new Error("browser unavailable"))

    const result = await service.startLogin()

    expect(result.state).toEqual({
      status: "error",
      message: "无法打开浏览器，请检查默认浏览器设置后重试。",
    })
    expect(await namespace.getSingleton()).toMatchObject({
      activeAttempt: {
        state: expect.any(String),
        codeVerifier: expect.any(String),
        apiBaseUrl: expectedApiBaseUrl,
      },
    })
  })

  it("logs login start success without leaking the login state", async () => {
    const { service } = await createTestAccountService()

    const result = await service.startLogin()
    expect(result.loginUrl).toBeDefined()
    const loginUrl = new URL(result.loginUrl!)

    expect(accountLogger.info).toHaveBeenCalledWith("Desktop account login started.", {
      operation: "startLogin",
      status: "success",
      apiMode: expectedApiMode,
    })
    expect(JSON.stringify(accountLogger.info.mock.calls)).not.toContain(loginUrl.searchParams.get("state"))
    expect(JSON.stringify(accountLogger.info.mock.calls)).not.toContain(loginUrl.searchParams.get("code_challenge"))
  })

  it("exchanges protocol callback, stores refresh token, and loads me", async () => {
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url, init) => {
        if (String(url).endsWith("/auth/desktop/token")) {
          expect(init?.method).toBe("POST")
          expect(JSON.parse(String(init?.body))).toMatchObject({
            code: "code-1",
            state: expect.any(String),
            codeVerifier: expect.any(String),
          })
          return jsonResponse({ accessToken: "access-1", refreshToken: "refresh-1" })
        }
        if (String(url).endsWith("/auth/me")) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-1" })
          return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()

    const state = await service.handleAuthCallback(`synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`)

    if (state.status !== "authenticated") {
      throw new Error("expected authenticated account state")
    }
    expect(state.profile.user.email).toBe("u@example.com")
    expect((await namespace.getSingleton())?.refreshToken).toBe("refresh-1")
    expect((await namespace.getSingleton())?.activeAttempt).toBeUndefined()
  })

  it("ignores stale auth callbacks after the user is already authenticated", async () => {
    const fetchMock = vi.fn(async (url, init) => {
      if (String(url).endsWith("/auth/desktop/token")) {
        expect(init?.method).toBe("POST")
        return jsonResponse({ accessToken: "access-1", refreshToken: "refresh-1" })
      }
      if (String(url).endsWith("/auth/me")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer access-1" })
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      throw new Error(`unexpected url ${String(url)}`)
    }) as typeof fetch
    const { namespace, service } = await createTestAccountService({ fetch: fetchMock })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()
    const authenticatedState = await service.handleAuthCallback(
      `synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`,
    )
    expect(authenticatedState.status).toBe("authenticated")
    expect((await namespace.getSingleton())?.activeAttempt).toBeUndefined()

    const staleState = await service.handleAuthCallback(
      "synapse://auth/desktop/callback?code=old-code&state=old-state",
    )

    expect(staleState).toEqual(authenticatedState)
    expect(service.getState()).toEqual(authenticatedState)
    expect(await namespace.getSingleton()).toMatchObject({
      refreshToken: "refresh-1",
      lastProfile: { user: { email: "u@example.com" } },
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(accountLogger.info).toHaveBeenCalledWith("Ignored stale account auth callback while already authenticated.", {
      operation: "handleAuthCallback",
      status: "already-authenticated",
    })
  })

  it("logs successful callback exchange and authentication without leaking credentials", async () => {
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url, init) => {
        if (String(url).endsWith("/auth/desktop/token")) {
          expect(JSON.parse(String(init?.body))).toMatchObject({
            code: "secret-code",
            state: expect.any(String),
            codeVerifier: expect.any(String),
          })
          return jsonResponse({ accessToken: "secret-access", refreshToken: "secret-refresh" })
        }
        if (String(url).endsWith("/auth/me")) {
          return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()

    const state = await service.handleAuthCallback(
      `synapse://auth/desktop/callback?code=secret-code&state=${attempt!.state}`,
    )

    expect(state.status).toBe("authenticated")
    expect(accountLogger.info).toHaveBeenCalledWith("Desktop account callback accepted.", {
      operation: "handleAuthCallback",
      status: "accepted",
    })
    expect(accountLogger.info).toHaveBeenCalledWith("Desktop account callback exchange succeeded.", {
      operation: "handleAuthCallback",
      status: "exchange-success",
    })
    expect(accountLogger.info).toHaveBeenCalledWith("Desktop account authenticated.", {
      operation: "handleAuthCallback",
      status: "authenticated",
      userId: "u1",
    })
    expect(JSON.stringify(accountLogger.info.mock.calls)).not.toContain("secret-code")
    expect(JSON.stringify(accountLogger.info.mock.calls)).not.toContain("secret-access")
    expect(JSON.stringify(accountLogger.info.mock.calls)).not.toContain("secret-refresh")
    expect(JSON.stringify(accountLogger.info.mock.calls)).not.toContain(attempt!.state)
    expect(JSON.stringify(accountLogger.info.mock.calls)).not.toContain(attempt!.codeVerifier)
  })

  it("logs HTTP details for callback exchange failures without leaking response secrets", async () => {
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url) => {
        if (String(url).endsWith("/auth/desktop/token")) {
          return jsonResponse({
            error: "code expired",
            token: "secret-response-token",
            api_key: "secret-api-key",
            "api-key": "secret-dash-api-key",
            access_token: "secret-access-token",
            refresh_token: "secret-refresh-token",
            nested: { api_key: "secret-nested-api-key" },
          }, 400)
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()

    const state = await service.handleAuthCallback(
      `synapse://auth/desktop/callback?code=secret-code&state=${attempt!.state}`,
    )

    expect(state.status).toBe("error")
    const warning = accountLogger.warn.mock.calls.find(
      ([message]) => message === "Desktop account callback exchange failed.",
    )
    const error = warning?.[1]?.error as Error | undefined
    expect(error?.message).toContain("POST /api/auth/desktop/token")
    expect(error?.message).toContain("HTTP 400")
    expect(error?.message).toContain("code expired")
    expect(error?.message).not.toContain("secret-response-token")
    expect(error?.message).not.toContain("secret-api-key")
    expect(error?.message).not.toContain("secret-dash-api-key")
    expect(error?.message).not.toContain("secret-access-token")
    expect(error?.message).not.toContain("secret-refresh-token")
    expect(error?.message).not.toContain("secret-nested-api-key")
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain("secret-api-key")
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain("secret-dash-api-key")
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain("secret-access-token")
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain("secret-refresh-token")
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain("secret-nested-api-key")
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain("secret-code")
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain(attempt!.state)
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain(attempt!.codeVerifier)
  })

  it("redacts plaintext HTTP failure bodies before logging account errors", async () => {
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url) => {
        if (String(url).endsWith("/auth/desktop/token")) {
          return textResponse(
            "proxy failed Authorization: Bearer secret-response-token token=plain-secret Cookie: session=secret-cookie",
            502,
          )
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()

    const state = await service.handleAuthCallback(
      `synapse://auth/desktop/callback?code=secret-code&state=${attempt!.state}`,
    )

    expect(state.status).toBe("error")
    const warning = accountLogger.warn.mock.calls.find(
      ([message]) => message === "Desktop account callback exchange failed.",
    )
    const error = warning?.[1]?.error as Error | undefined
    expect(error?.message).toContain("POST /api/auth/desktop/token")
    expect(error?.message).toContain("HTTP 502")
    expect(error?.message).toContain("proxy failed")
    expect(error?.message).toContain("[redacted]")
    expect(error?.message).not.toContain("secret-response-token")
    expect(error?.message).not.toContain("plain-secret")
    expect(error?.message).not.toContain("secret-cookie")
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain("secret-code")
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain(attempt!.state)
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain(attempt!.codeVerifier)
  })

  it("recovers from a callback exchange failure with the existing refresh token", async () => {
    const calls: string[] = []
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url, init) => {
        calls.push(String(url))
        if (String(url).endsWith("/auth/desktop/token")) {
          return jsonResponse({ error: "server unavailable", token: "secret-response-token" }, 503)
        }
        if (String(url).endsWith("/auth/refresh")) {
          expect(JSON.parse(String(init?.body))).toEqual({ refreshToken: "refresh-old" })
          return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
        }
        if (String(url).endsWith("/auth/me")) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
          return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()

    const state = await service.handleAuthCallback(
      `synapse://auth/desktop/callback?code=secret-code&state=${attempt!.state}`,
    )

    expect(state.status).toBe("authenticated")
    expect(calls).toEqual([
      expectedApiUrl("/auth/desktop/token"),
      expectedApiUrl("/auth/refresh"),
      expectedApiUrl("/auth/me"),
    ])
    expect(await namespace.getSingleton()).toMatchObject({
      refreshToken: "refresh-new",
      lastProfile: { user: { email: "u@example.com" } },
    })
    expect((await namespace.getSingleton())?.activeAttempt).toBeUndefined()
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain("secret-code")
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain("secret-response-token")
    expect(JSON.stringify(accountLogger.info.mock.calls)).not.toContain("refresh-old")
    expect(JSON.stringify(accountLogger.info.mock.calls)).not.toContain("refresh-new")
  })

  it("preserves active login state on callback state mismatch", async () => {
    const fetch = vi.fn()
    const { service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await service.startLogin()

    const state = await service.handleAuthCallback("synapse://auth/desktop/callback?code=code-1&state=wrong")

    expect(state.status).toBe("authenticating")
    expect(fetch).not.toHaveBeenCalled()
  })

  it("keeps active login state when the browser reports an unsupported account so switch-account can recover", async () => {
    const fetchMock = vi.fn(async (url, init) => {
      if (String(url).endsWith("/auth/desktop/token")) {
        expect(init?.method).toBe("POST")
        return jsonResponse({ accessToken: "access-1", refreshToken: "refresh-1" })
      }
      if (String(url).endsWith("/auth/me")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer access-1" })
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      throw new Error(`unexpected url ${String(url)}`)
    }) as typeof fetch
    const { namespace, service } = await createTestAccountService({ fetch: fetchMock })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()

    const state = await service.handleAuthCallback(
      `synapse://auth/desktop/callback?error=unsupported_account&state=${attempt!.state}`,
    )

    expect(state).toMatchObject({
      status: "error",
      message: "请使用普通用户账号登录。",
    })
    expect((await namespace.getSingleton())?.activeAttempt?.state).toBe(attempt!.state)
    expect(fetchMock).not.toHaveBeenCalled()

    const recoveredState = await service.handleAuthCallback(
      `synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`,
    )

    expect(recoveredState.status).toBe("authenticated")
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect((await namespace.getSingleton())?.refreshToken).toBe("refresh-1")
    expect((await namespace.getSingleton())?.activeAttempt).toBeUndefined()
  })

  it("resumes the login already in flight instead of replacing it", async () => {
    // The reason this matters more than it looks: the callback is matched against the
    // persisted attempt's `state`. A second call that replaced the attempt would make the
    // page the user already has open fail silently when they finish in it — and a caller
    // that repeats itself (an Agent re-invoking a tool) cannot know it already succeeded.
    const fetch = vi.fn(async (url) => {
      if (String(url).endsWith("/auth/desktop/token")) {
        return jsonResponse({ accessToken: "access-1", refreshToken: "refresh-1" })
      }
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, openExternal, service } = await createTestAccountService({
      fetch: fetch as typeof fetch,
    })

    const first = await service.startLogin()
    const firstAttempt = (await namespace.getSingleton())?.activeAttempt
    const second = await service.startLogin()
    const secondAttempt = (await namespace.getSingleton())?.activeAttempt

    expect(first.outcome).toBe("opened")
    expect(second.outcome).toBe("reused_attempt")
    expect(secondAttempt!.state).toBe(firstAttempt!.state)
    expect(second.loginUrl).toBe(first.loginUrl)
    // Reopening the page is the point of a repeat call; minting a second attempt is not.
    expect(openExternal).toHaveBeenCalledTimes(2)

    // The decisive assertion: the page opened by the *first* call still completes.
    const state = await service.handleAuthCallback(
      `synapse://auth/desktop/callback?code=code-1&state=${firstAttempt!.state}`,
    )
    expect(state.status).toBe("authenticated")
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("starts a fresh attempt once the previous one has expired", async () => {
    const { namespace, service } = await createTestAccountService()
    await service.startLogin()
    const expired = (await namespace.getSingleton())?.activeAttempt
    await namespace.setSingleton({
      ...(await namespace.getSingleton() ?? {}),
      activeAttempt: { ...expired!, expiresAt: new Date(Date.now() - 1_000).toISOString() },
    })

    const result = await service.startLogin()

    // Past its lifetime the callback could no longer accept it, so resuming would only
    // hand back a URL that cannot work.
    expect(result.outcome).toBe("opened")
    expect((await namespace.getSingleton())?.activeAttempt?.state).not.toBe(expired!.state)
  })

  it("leaves an online account alone", async () => {
    const fetch = vi.fn(async (url) => {
      if (String(url).endsWith("/auth/refresh")) {
        return jsonResponse({ accessToken: "access-1", refreshToken: "refresh-1" })
      }
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, openExternal, service } = await createTestAccountService({
      fetch: fetch as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-1", lastProfile: storedProfile })
    await service.refreshFromStorage({ reason: "startup" })
    expect(service.getState().status).toBe("authenticated")
    openExternal.mockClear()

    const result = await service.startLogin()

    // Asking to sign in is not a way to change who is signed in.
    expect(result.outcome).toBe("already_authenticated")
    expect(result.loginUrl).toBeUndefined()
    expect(openExternal).not.toHaveBeenCalled()
    expect((await namespace.getSingleton())?.activeAttempt).toBeUndefined()
  })

  it("preserves newer login attempts when an older callback arrives", async () => {
    const fetch = vi.fn(async (url, init) => {
      if (String(url).endsWith("/auth/desktop/token")) {
        expect(init?.method).toBe("POST")
        return jsonResponse({ accessToken: "access-2", refreshToken: "refresh-2" })
      }
      if (String(url).endsWith("/auth/me")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer access-2" })
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await service.startLogin()
    const firstAttempt = (await namespace.getSingleton())?.activeAttempt
    expect(firstAttempt).toBeTruthy()
    /*
     * A superseding attempt is written directly rather than produced by a second
     * `startLogin()`: a repeat call now resumes the attempt in flight instead of
     * replacing it (see the idempotency tests below), so this test is about what the
     * callback does with a newer attempt, not about how that attempt came to exist.
     */
    const secondAttempt = {
      state: "state-replaced",
      codeVerifier: firstAttempt!.codeVerifier,
      apiBaseUrl: firstAttempt!.apiBaseUrl,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }
    await namespace.setSingleton({
      ...(await namespace.getSingleton() ?? {}),
      activeAttempt: secondAttempt,
    })

    const firstState = await service.handleAuthCallback(
      `synapse://auth/desktop/callback?code=code-1&state=${firstAttempt!.state}`,
    )

    expect(firstState.status).toBe("authenticating")
    expect(fetch).not.toHaveBeenCalled()
    expect((await namespace.getSingleton())?.activeAttempt?.state).toBe(secondAttempt!.state)

    const secondState = await service.handleAuthCallback(
      `synapse://auth/desktop/callback?code=code-2&state=${secondAttempt!.state}`,
    )

    expect(secondState.status).toBe("authenticated")
    expect(fetch).toHaveBeenCalledTimes(2)
    expect((await namespace.getSingleton())?.refreshToken).toBe("refresh-2")
    expect((await namespace.getSingleton())?.activeAttempt).toBeUndefined()
  })

  it("reports malformed callback URLs as errors without exchanging", async () => {
    const fetch = vi.fn()
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await namespace.setSingleton({ lastProfile: storedProfile })

    const state = await service.handleAuthCallback("not a url")

    expect(state).toMatchObject({
      status: "error",
      message: "登录已失效，请重试。",
      profile: storedProfile,
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it("keeps active login state when malformed callback arrives during login", async () => {
    const fetch = vi.fn()
    const { service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    const started = await service.startLogin()

    const state = await service.handleAuthCallback("not a url")

    expect(state).toEqual(started.state)
    expect(fetch).not.toHaveBeenCalled()
  })

  it("ignores unknown protocol routes without exchanging", async () => {
    const fetch = vi.fn()
    const { service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await service.startLogin()
    const before = service.getState()

    const state = await service.handleAuthCallback("synapse://other/path?code=code-1&state=state-1")

    expect(state).toEqual(before)
    expect(fetch).not.toHaveBeenCalled()
  })

  it("recovers when me fails after exchange by refreshing the new token", async () => {
    const calls: string[] = []
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url, init) => {
        calls.push(String(url))
        if (String(url).endsWith("/auth/desktop/token")) {
          return jsonResponse({ accessToken: "access-1", refreshToken: "refresh-1" })
        }
        if (String(url).endsWith("/auth/me") && calls.filter((item) => item.endsWith("/auth/me")).length === 1) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-1" })
          return jsonResponse({ error: "stale access" }, 401)
        }
        if (String(url).endsWith("/auth/refresh")) {
          expect(JSON.parse(String(init?.body))).toEqual({ refreshToken: "refresh-1" })
          return jsonResponse({ accessToken: "access-2", refreshToken: "refresh-2" })
        }
        if (String(url).endsWith("/auth/me")) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-2" })
          return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()

    const state = await service.handleAuthCallback(`synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`)

    expect(state.status).toBe("authenticated")
    expect(calls).toEqual([
      expectedApiUrl("/auth/desktop/token"),
      expectedApiUrl("/auth/me"),
      expectedApiUrl("/auth/refresh"),
      expectedApiUrl("/auth/me"),
    ])
    expect(await namespace.getSingleton()).toMatchObject({
      refreshToken: "refresh-2",
      lastProfile: { user: { email: "u@example.com" } },
    })
  })

  it("logs HTTP details when profile loading fails after callback exchange", async () => {
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url) => {
        if (String(url).endsWith("/auth/desktop/token")) {
          return jsonResponse({ accessToken: "access-1", refreshToken: "refresh-1" })
        }
        if (String(url).endsWith("/auth/me")) {
          return jsonResponse({ error: "access denied" }, 401)
        }
        if (String(url).endsWith("/auth/refresh")) {
          return jsonResponse({ error: "refresh denied" }, 401)
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()

    await service.handleAuthCallback(`synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`)

    const warning = accountLogger.warn.mock.calls.find(
      ([message]) => message === "Desktop account profile load failed after exchange; retrying refresh.",
    )
    const error = warning?.[1]?.error as Error | undefined
    expect(error?.message).toContain("GET /api/auth/me")
    expect(error?.message).toContain("HTTP 401")
    expect(error?.message).toContain("access denied")
  })

  it("restores the previous refresh token when offline reauthentication fails", async () => {
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url) => {
        if (String(url).endsWith("/auth/desktop/token")) {
          return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
        }
        if (String(url).endsWith("/auth/me")) {
          return jsonResponse({ error: "access denied" }, 401)
        }
        if (String(url).endsWith("/auth/refresh")) {
          return jsonResponse({ error: "refresh denied" }, 401)
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })
    await expect(service.refreshFromStorage()).resolves.toMatchObject({
      status: "authenticated",
      connectivity: "offline",
    })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()

    const state = await service.handleAuthCallback(
      `synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`,
    )

    expect(state).toMatchObject({
      status: "error",
      message: "登录失败，请重试。",
      profile: storedProfile,
    })
    expect(await namespace.getSingleton()).toMatchObject({
      refreshToken: "refresh-old",
      lastProfile: storedProfile,
    })
    expect(await namespace.getSingleton()).not.toHaveProperty("activeAttempt")
  })

  it("refreshes from stored refresh token and keeps access token in memory only", async () => {
    const calls: string[] = []
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url, init) => {
        calls.push(String(url))
        if (String(url).endsWith("/auth/refresh")) {
          expect(JSON.parse(String(init?.body))).toEqual({ refreshToken: "refresh-old" })
          return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
        }
        if (String(url).endsWith("/auth/me")) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
          return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old" })

    const state = await service.refreshFromStorage()

    expect(state.status).toBe("authenticated")
    expect(calls).toEqual([
      expectedApiUrl("/auth/refresh"),
      expectedApiUrl("/auth/me"),
    ])
    expect(await namespace.getSingleton()).toMatchObject({
      refreshToken: "refresh-new",
      lastProfile: { user: { email: "u@example.com" } },
    })
    expect(await namespace.getSingleton()).not.toHaveProperty("accessToken")
  })

  it("lists account webhooks from the paginated console endpoint with the authenticated desktop token", async () => {
    const calls: string[] = []
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url, init) => {
        calls.push(String(url))
        if (String(url).endsWith("/auth/desktop/token")) {
          return jsonResponse({ accessToken: "access-1", refreshToken: "refresh-1" })
        }
        if (String(url).endsWith("/auth/me")) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-1" })
          return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
        }
        if (String(url).endsWith("/console/webhooks?page=1&pageSize=100")) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-1" })
          return jsonResponse({
            data: [{ ...webhookFixture("123"), name: "GitHub" }],
            total: 1,
            page: 1,
            pageSize: 100,
          })
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()
    await service.handleAuthCallback(`synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`)

    const webhooks = await service.listWebhooks()

    expect(webhooks).toEqual([expect.objectContaining({ publicId: "wh_123", name: "GitHub" })])
    expect(calls).toEqual([
      expectedApiUrl("/auth/desktop/token"),
      expectedApiUrl("/auth/me"),
      expectedApiUrl("/console/webhooks?page=1&pageSize=100"),
    ])
  })

  it("reads a delivery using the account session and refuses a response after logout", async () => {
    let duringRead: (() => Promise<void>) | undefined
    const snapshot = { deliveryId: "delivery-1", bodyText: "{}" }
    const { namespace, service } = await createTestAccountService({ fetch: (async (url, init) => {
      if (String(url).endsWith("/auth/desktop/token")) return jsonResponse({ accessToken: "access-1", refreshToken: "refresh-1" })
      if (String(url).endsWith("/auth/me")) return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      if (String(url).endsWith("/console/webhook-deliveries/delivery-1/body")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer access-1" })
        await duringRead?.()
        return jsonResponse(snapshot)
      }
      if (String(url).endsWith("/auth/logout")) return jsonResponse({ ok: true })
      throw new Error("unexpected request")
    }) as typeof fetch })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())!.activeAttempt!
    await service.handleAuthCallback(`synapse://auth/desktop/callback?code=code-1&state=${attempt.state}`)
    await expect(service.getWebhookDeliveryBody("delivery-1")).resolves.toEqual(snapshot)
    await expect(service.getWebhookDeliveryBody("../escape")).rejects.toThrow("ID")
    duringRead = async () => { await service.logout() }
    await expect(service.getWebhookDeliveryBody("delivery-1")).rejects.toThrow()
  })

  it("loads every account webhook page for the desktop selector", async () => {
    const calls: string[] = []
    const firstPage = Array.from({ length: 100 }, (_, index) => webhookFixture(String(index + 1)))
    const secondPage = [webhookFixture("101")]
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url, init) => {
        calls.push(String(url))
        if (String(url).endsWith("/auth/desktop/token")) {
          return jsonResponse({ accessToken: "access-1", refreshToken: "refresh-1" })
        }
        if (String(url).endsWith("/auth/me")) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-1" })
          return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
        }
        if (String(url).endsWith("/console/webhooks?page=1&pageSize=100")) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-1" })
          return jsonResponse({ data: firstPage, total: 101, page: 1, pageSize: 100 })
        }
        if (String(url).endsWith("/console/webhooks?page=2&pageSize=100")) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-1" })
          return jsonResponse({ data: secondPage, total: 101, page: 2, pageSize: 100 })
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()
    await service.handleAuthCallback(`synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`)

    const webhooks = await service.listWebhooks()

    expect(webhooks).toHaveLength(101)
    expect(webhooks.at(-1)).toMatchObject({ publicId: "wh_101" })
    expect(calls).toEqual([
      expectedApiUrl("/auth/desktop/token"),
      expectedApiUrl("/auth/me"),
      expectedApiUrl("/console/webhooks?page=1&pageSize=100"),
      expectedApiUrl("/console/webhooks?page=2&pageSize=100"),
    ])
  })

  it("calls drive share and preview APIs with the authenticated desktop token", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = []
    const shareResult = {
      id: "share-result-1",
      shareId: "share_direct",
      itemId: "item-1",
      enabled: true,
      url: "https://synapse.d2.pub/share/share_direct",
      urlWithPassword: "https://synapse.d2.pub/share/share_direct?password=server-secret",
      passwordEnabled: true,
      password: "SharePw1",
      expiresAt: "2026-06-16T00:00:00.000Z",
      accessMode: "link_read",
      editorEmails: [],
      createdAt: "2026-06-09T00:00:00.000Z",
    }
    const share = {
      id: "share-row-1",
      shareId: "share_public",
      itemId: "item-1",
      itemName: "report.html",
      itemType: "file",
      sourceDeleted: false,
      url: "https://synapse.d2.pub/share/share_public",
      urlWithPassword: "https://synapse.d2.pub/share/share_public?password=server-secret",
      passwordEnabled: true,
      password: "ListPw1",
      expiresAt: "2026-06-16T00:00:00.000Z",
      accessMode: "link_read",
      editorEmails: [],
      createdAt: "2026-06-09T00:00:00.000Z",
    }
    const expectedShareResult = {
      ...shareResult,
      url: `${expectedPublicAppUrl}/share/share_direct`,
      urlWithPassword: `${expectedPublicAppUrl}/share/share_direct?password=SharePw1`,
    }
    const expectedShare = {
      ...share,
      url: `${expectedPublicAppUrl}/share/share_public`,
      urlWithPassword: `${expectedPublicAppUrl}/share/share_public?password=ListPw1`,
    }
    const versionDownloadPath = path.join(os.tmpdir(), `synapse-version-download-${Date.now()}.html`)
    const shareSettings = { passwordEnabled: true, expiresIn: "30d" } as const
    const driveItemDto = driveItem({ id: "item-1", name: "report.html", mimeType: "text/html" })
    const fileVersion = {
      id: "version-1",
      itemId: "item-1",
      versionNumber: 1,
      size: "12",
      mimeType: "text/html",
      source: "upload",
      isCurrent: true,
      deletePending: false,
      restoredFromVersionId: null,
      createdAt: "2026-06-09T00:00:00.000Z",
      createdBy: "user-1",
    }
    const previewSnapshot = {
      context: "owner",
      surface: "standalone",
      current: {
        id: "item-1",
        name: "report.html",
        type: "file",
        size: "12",
        mimeType: "text/html",
        updatedAt: "2026-06-09T00:00:00.000Z",
        previewKind: "html-source",
        browserUrl: `${expectedPublicAppUrl}/drive/items/item-1`,
        downloadUrl: `${expectedPublicAppUrl}/drive/items/item-1/download`,
      },
      breadcrumbs: [],
      children: [],
      childrenPage: { offset: 0, limit: 100, hasMore: false, nextOffset: null },
      preview: {
        kind: "html-source",
        text: "<h1>报告</h1>",
        html: null,
        outline: null,
        truncated: false,
        imageUrl: null,
        visitUrl: `${expectedPublicAppUrl}/drive/items/item-1/render`,
      },
      edit: { canEdit: true, editorKind: "html-source", currentVersionId: "version-9", reason: null },
      canDownload: true,
      canZip: false,
    }
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url, init) => {
        const method = init?.method ?? "GET"
        calls.push({
          url: String(url),
          method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        if (String(url).endsWith("/auth/desktop/token")) {
          return jsonResponse({ accessToken: "access-1", refreshToken: "refresh-1" })
        }
        if (String(url).endsWith("/auth/me")) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-1" })
          return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
        }
        expect(init?.headers).toMatchObject({ Authorization: "Bearer access-1" })
        if (String(url).endsWith("/drive/items/item-1") && method === "GET") return jsonResponse(driveItemDto)
        if (String(url).endsWith("/drive/browser/owner/items/item-1?surface=standalone")) return jsonResponse(previewSnapshot)
        if (String(url).endsWith("/drive/browser/owner/items/item-1/content/inspect")) return jsonResponse({ itemId: "item-1", name: "report.html", kind: "html-source", sizeBytes: 17, versionId: "version-9", editable: true })
        if (String(url).endsWith("/drive/browser/owner/items/item-1/content/chunk?versionId=version-9")) return jsonResponse({ itemId: "item-1", versionId: "version-9", text: "<h1>报告</h1>", startByte: 0, endByte: 17, totalBytes: 17, nextCursor: null, endOfFile: true })
        if (String(url).endsWith("/drive/browser/owner/items/item-1/content/patch") && method === "POST") return jsonResponse({ itemId: "item-1", previousVersionId: "version-9", versionId: "version-10", sizeBytes: 18, appliedCount: 1, applied: [{ operationIndex: 0, startByte: 17, endByte: 18 }] })
        if (String(url).endsWith("/drive/items/item-1/versions?offset=10&limit=5")) {
          return jsonResponse({
            items: [fileVersion],
            total: 1,
            page: { offset: 10, limit: 5, hasMore: false, nextOffset: null },
          })
        }
        if (String(url).endsWith("/drive/items/item-1/versions/version-1/download")) return new Response("<h1>v1</h1>")
        if (String(url).endsWith("/drive/items/item-1/versions/version-1/restore")) return jsonResponse(driveItemDto)
        if (String(url).endsWith("/drive/items/item-1/versions/version-1") && method === "DELETE") return jsonResponse({ ok: true, deletePending: true })
        if (String(url).endsWith("/drive/items/item-1/share")) return jsonResponse(shareResult)
        if (String(url).endsWith("/drive/shares")) {
          return jsonResponse({
            items: [share],
            page: { offset: 0, limit: 20, hasMore: false, nextOffset: null },
          })
        }
        if (String(url).endsWith("/drive/shares/share-row-1")) return jsonResponse(share)
        if (String(url).endsWith("/drive/items/item-1")) return jsonResponse({ ok: true })
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()
    await service.handleAuthCallback(`synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`)

    await expect(service.getDriveItem("item-1")).resolves.toEqual(driveItemDto)
    await expect(service.getDriveItemPreview({ itemId: "item-1" })).resolves.toEqual(previewSnapshot)
    await expect(service.inspectDriveFileContent("item-1")).resolves.toMatchObject({ versionId: "version-9", sizeBytes: 17 })
    await expect(service.readDriveFileContentChunk({ itemId: "item-1", versionId: "version-9" })).resolves.toMatchObject({ text: "<h1>报告</h1>", endOfFile: true })
    await expect(service.patchDriveFileContent({ itemId: "item-1", baseVersionId: "version-9", idempotencyKey: "patch-key-123456", operations: [{ type: "append", text: "!" }] })).resolves.toMatchObject({ versionId: "version-10", appliedCount: 1 })
    await expect(service.shareDriveItem("item-1", shareSettings)).resolves.toEqual(expectedShareResult)
    await expect(service.listDriveFileVersions("item-1", { offset: 10, limit: 5 })).resolves.toEqual({
      items: [fileVersion],
      total: 1,
      page: { offset: 10, limit: 5, hasMore: false, nextOffset: null },
    })
    await expect(service.downloadDriveFileVersion({
      itemId: "item-1",
      versionId: "version-1",
      outputPath: versionDownloadPath,
    })).resolves.toEqual({ ok: true, path: versionDownloadPath })
    await expect(readFile(versionDownloadPath, "utf8")).resolves.toBe("<h1>v1</h1>")
    await expect(service.restoreDriveFileVersion("item-1", "version-1")).resolves.toEqual(driveItemDto)
    await expect(service.deleteDriveFileVersion("item-1", "version-1")).resolves.toEqual({ ok: true, deletePending: true })
    await expect(service.listDriveShares()).resolves.toEqual({
      items: [expectedShare],
      page: { offset: 0, limit: 20, hasMore: false, nextOffset: null },
    })
    await expect(service.getDriveShare("share-row-1")).resolves.toEqual(expectedShare)
    await expect(service.deleteDriveItem("item-1")).resolves.toEqual({ ok: true })

    expect(calls).toEqual([
      { url: expectedApiUrl("/auth/desktop/token"), method: "POST", body: expect.any(Object) },
      { url: expectedApiUrl("/auth/me"), method: "GET", body: undefined },
      { url: expectedApiUrl("/drive/items/item-1"), method: "GET", body: undefined },
      { url: expectedApiUrl("/drive/browser/owner/items/item-1?surface=standalone"), method: "GET", body: undefined },
      { url: expectedApiUrl("/drive/browser/owner/items/item-1/content/inspect"), method: "GET", body: undefined },
      { url: expectedApiUrl("/drive/browser/owner/items/item-1/content/chunk?versionId=version-9"), method: "GET", body: undefined },
      { url: expectedApiUrl("/drive/browser/owner/items/item-1/content/patch"), method: "POST", body: { baseVersionId: "version-9", idempotencyKey: "patch-key-123456", operations: [{ type: "append", text: "!" }] } },
      { url: expectedApiUrl("/drive/items/item-1/share"), method: "POST", body: shareSettings },
      { url: expectedApiUrl("/drive/items/item-1/versions?offset=10&limit=5"), method: "GET", body: undefined },
      { url: expectedApiUrl("/drive/items/item-1/versions/version-1/download"), method: "GET", body: undefined },
      { url: expectedApiUrl("/drive/items/item-1/versions/version-1/restore"), method: "POST", body: undefined },
      { url: expectedApiUrl("/drive/items/item-1/versions/version-1"), method: "DELETE", body: undefined },
      { url: expectedApiUrl("/drive/shares"), method: "GET", body: undefined },
      { url: expectedApiUrl("/drive/shares/share-row-1"), method: "GET", body: undefined },
      {
        url: expectedApiUrl("/drive/items/item-1"),
        method: "DELETE",
        body: undefined,
      },
    ])
  })

  it("builds owner drive item preview URLs from the desktop public app URL", async () => {
    const { service } = await createTestAccountService()

    expect(await service.getDriveItemPreviewUrl("folder/a b")).toEqual({
      url: `${expectedPublicAppUrl.replace(/\/+$/u, "")}/drive/items/folder%2Fa%20b`,
    })
  })

  it("requests paged Drive item lists with parent and page parameters", async () => {
    const page = {
      items: [driveItem({ id: "drive-1" })],
      page: { offset: 20, limit: 10, hasMore: false, nextOffset: null },
    }
    const fetch = vi.fn(async (url, init) => {
      if (String(url).endsWith("/auth/refresh")) {
        expect(JSON.parse(String(init?.body))).toEqual({ refreshToken: "refresh-old" })
        return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
      }
      if (String(url).endsWith("/auth/me")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      if (String(url).endsWith("/drive/items?parentId=folder-1&offset=20&limit=10")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
        return jsonResponse(page)
      }
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    await expect(service.listDriveItemsPage({ parentId: "folder-1", offset: 20, limit: 10 })).resolves.toEqual(page)
  })

  it("encodes recursive Drive search filters through the authenticated client", async () => {
    const page = { items: [], total: 0, fileCount: 0, folderCount: 0, hasMore: false, nextOffset: null }
    const fetch = vi.fn(async (url, init) => {
      if (String(url).endsWith("/auth/refresh")) return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
      if (String(url).endsWith("/auth/me")) return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      const parsed = new URL(String(url))
      expect(parsed.pathname).toBe("/api/drive/items/tree")
      expect(Object.fromEntries(parsed.searchParams)).toEqual({ parentId: "folder/a b", query: "云盘 &_%", fileType: "document", shareStatus: "shared", updatedAfter: "2026-10-01T00:00:00.000Z", sort: "name", offset: "100", limit: "100" })
      expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
      return jsonResponse(page)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })
    await expect(service.listDriveItemTree({ parentId: "folder/a b", query: "云盘 &_%", fileType: "document", shareStatus: "shared", updatedAfter: "2026-10-01T00:00:00Z", sort: "name", offset: 100, limit: 100 })).resolves.toEqual(page)
  })

  it("requests Drive changes with scoped binding parameters", async () => {
    const page = {
      items: [],
      nextCursor: "42",
      hasMore: false,
      resyncRequired: false,
    }
    const fetch = vi.fn(async (url, init) => {
      if (String(url).endsWith("/auth/refresh")) {
        return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
      }
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      if (String(url).endsWith("/drive/changes?cursor=41&limit=25&rootItemId=drive-root&rootPathHint=%2FDocs")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
        return jsonResponse(page)
      }
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    await expect(service.listDriveChanges({
      cursor: "41",
      limit: 25,
      rootItemId: "drive-root",
      rootPathHint: "/Docs",
    })).resolves.toEqual(page)
  })

  it("refreshes and retries account webhook list when the access token expires", async () => {
    const calls: string[] = []
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url, init) => {
        calls.push(String(url))
        if (String(url).endsWith("/auth/desktop/token")) {
          return jsonResponse({ accessToken: "access-old", refreshToken: "refresh-old" })
        }
        if (String(url).endsWith("/auth/me") && calls.filter((item) => item.endsWith("/auth/me")).length === 1) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-old" })
          return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
        }
        if (String(url).endsWith("/console/webhooks?page=1&pageSize=100") && calls.filter((item) => item.includes("/console/webhooks")).length === 1) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-old" })
          return jsonResponse({ error: "stale access" }, 401)
        }
        if (String(url).endsWith("/auth/refresh")) {
          expect(JSON.parse(String(init?.body))).toEqual({ refreshToken: "refresh-old" })
          return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
        }
        if (String(url).endsWith("/auth/me")) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
          return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
        }
        if (String(url).endsWith("/console/webhooks?page=1&pageSize=100")) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
          return jsonResponse({ data: [], total: 0, page: 1, pageSize: 100 })
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()
    await service.handleAuthCallback(`synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`)

    await expect(service.listWebhooks()).resolves.toEqual([])

    expect(calls).toEqual([
      expectedApiUrl("/auth/desktop/token"),
      expectedApiUrl("/auth/me"),
      expectedApiUrl("/console/webhooks?page=1&pageSize=100"),
      expectedApiUrl("/auth/refresh"),
      expectedApiUrl("/auth/me"),
      expectedApiUrl("/console/webhooks?page=1&pageSize=100"),
    ])
    expect(await namespace.getSingleton()).toMatchObject({ refreshToken: "refresh-new" })
  })

  it("coalesces concurrent stored refreshes into a single token rotation", async () => {
    let resolveRefresh: ((response: Response) => void) | undefined
    const refreshResponse = new Promise<Response>((resolve) => {
      resolveRefresh = resolve
    })
    const fetch = vi.fn(async (url, init) => {
      if (String(url).endsWith("/auth/refresh")) {
        expect(JSON.parse(String(init?.body))).toEqual({ refreshToken: "refresh-old" })
        return refreshResponse
      }
      if (String(url).endsWith("/auth/me")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const firstRefresh = service.refreshFromStorage()
    const secondRefresh = service.refreshFromStorage()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))

    resolveRefresh?.(jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" }))

    await expect(firstRefresh).resolves.toMatchObject({ status: "authenticated", connectivity: "online" })
    await expect(secondRefresh).resolves.toMatchObject({ status: "authenticated", connectivity: "online" })
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith("/auth/refresh"))).toHaveLength(1)
    expect(await namespace.getSingleton()).toMatchObject({ refreshToken: "refresh-new" })
  })

  it("coalesces concurrent account API refreshes before retrying each request", async () => {
    let resolveRefresh: ((response: Response) => void) | undefined
    const refreshResponse = new Promise<Response>((resolve) => {
      resolveRefresh = resolve
    })
    const calls: string[] = []
    const fetch = vi.fn(async (url, init) => {
      calls.push(String(url))
      if (String(url).endsWith("/auth/refresh")) {
        expect(JSON.parse(String(init?.body))).toEqual({ refreshToken: "refresh-old" })
        return refreshResponse
      }
      if (String(url).endsWith("/auth/me")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      if (String(url).endsWith("/drive/items?offset=0")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
        return jsonResponse({
          items: [driveItem({ id: "drive-1" })],
          page: { offset: 0, limit: 100, hasMore: false, nextOffset: null },
        })
      }
      if (String(url).endsWith("/drive/usage")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
        return jsonResponse({ usedBytes: "1", reservedBytes: "0", quotaBytes: "100" })
      }
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const items = service.listDriveItems(null)
    const usage = service.getDriveUsage()
    await vi.waitFor(() => {
      expect(calls.filter((url) => url.endsWith("/auth/refresh"))).toHaveLength(1)
    })

    resolveRefresh?.(jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" }))

    await expect(items).resolves.toEqual([driveItem({ id: "drive-1" })])
    await expect(usage).resolves.toEqual({ usedBytes: "1", reservedBytes: "0", quotaBytes: "100" })
    expect(calls.filter((url) => url.endsWith("/auth/refresh"))).toHaveLength(1)
    expect(await namespace.getSingleton()).toMatchObject({ refreshToken: "refresh-new" })
  })

  it("keeps stored credentials and enters offline when refresh has a network error", async () => {
    const { namespace, service } = await createTestAccountService({
      fetch: vi.fn(async () => {
        throw new Error("connect ECONNREFUSED")
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const state = await service.refreshFromStorage()

    expect(state).toMatchObject({
      status: "authenticated",
      connectivity: "offline",
      offlineReason: "network_error",
      profile: storedProfile,
    })
    expect(await namespace.getSingleton()).toMatchObject({
      refreshToken: "refresh-old",
      lastProfile: storedProfile,
    })
  })

  it("keeps stored credentials and enters offline when refresh returns 503", async () => {
    const { namespace, service } = await createTestAccountService({
      fetch: vi.fn(async (url) => {
        if (String(url).endsWith("/auth/refresh")) return jsonResponse({ error: "deploying" }, 503)
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const state = await service.refreshFromStorage()

    expect(state).toMatchObject({
      status: "authenticated",
      connectivity: "offline",
      offlineReason: "server_unavailable",
      profile: storedProfile,
    })
    expect(await namespace.getSingleton()).toMatchObject({
      refreshToken: "refresh-old",
      lastProfile: storedProfile,
    })
  })

  it("keeps stored credentials and enters offline when refresh is rate limited", async () => {
    const { namespace, service } = await createTestAccountService({
      fetch: vi.fn(async (url) => {
        if (String(url).endsWith("/auth/refresh")) return jsonResponse({ error: "rate limited" }, 429)
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const state = await service.refreshFromStorage()

    expect(state).toMatchObject({
      status: "authenticated",
      connectivity: "offline",
      offlineReason: "server_unavailable",
      profile: storedProfile,
    })
    expect(await namespace.getSingleton()).toMatchObject({
      refreshToken: "refresh-old",
      lastProfile: storedProfile,
    })
  })

  it("keeps stored credentials and enters offline when refresh returns an unknown 401", async () => {
    const { namespace, service } = await createTestAccountService({
      fetch: vi.fn(async (url) => {
        if (String(url).endsWith("/auth/refresh")) return jsonResponse({ message: "expired" }, 401)
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const state = await service.refreshFromStorage()

    expect(state).toMatchObject({
      status: "authenticated",
      connectivity: "offline",
      offlineReason: "server_unavailable",
      profile: storedProfile,
    })
    expect(await namespace.getSingleton()).toMatchObject({
      refreshToken: "refresh-old",
      lastProfile: storedProfile,
    })
  })

  it.each([
    "refresh_invalid",
    "refresh_expired",
    "refresh_revoked",
    "account_disabled",
  ])("clears stored credentials when refresh returns terminal code %s", async (code) => {
    const { namespace, service } = await createTestAccountService({
      fetch: vi.fn(async (url) => {
        if (String(url).endsWith("/auth/refresh")) {
          return jsonResponse({ code, message: "expired" }, 401)
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const state = await service.refreshFromStorage()

    expect(state).toEqual({ status: "unauthenticated" })
    expect(await namespace.getSingleton()).not.toHaveProperty("refreshToken")
    expect(await namespace.getSingleton()).not.toHaveProperty("lastProfile")
  })

  it("does not start another API-triggered refresh while already offline", async () => {
    let refreshCount = 0
    const { namespace, service } = await createTestAccountService({
      fetch: vi.fn(async (url) => {
        if (String(url).endsWith("/auth/refresh")) {
          refreshCount += 1
          return jsonResponse({ error: "deploying" }, 503)
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    await service.refreshFromStorage()
    await expect(service.listDriveItems(null)).rejects.toThrow("账号未登录。")

    expect(refreshCount).toBe(1)
  })

  it("automatically retries offline refresh and returns online when the server recovers", async () => {
    vi.useFakeTimers()
    const calls: string[] = []
    const { namespace, service } = await createTestAccountService({
      fetch: vi.fn(async (url, init) => {
        calls.push(String(url))
        if (String(url).endsWith("/auth/refresh") && calls.length === 1) {
          return jsonResponse({ error: "deploying" }, 503)
        }
        if (String(url).endsWith("/auth/refresh")) {
          expect(JSON.parse(String(init?.body))).toEqual({ refreshToken: "refresh-old" })
          return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
        }
        if (String(url).endsWith("/auth/me")) {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
          return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const offline = await service.refreshFromStorage()
    expect(offline).toMatchObject({ status: "authenticated", connectivity: "offline" })

    await vi.advanceTimersByTimeAsync(10_000)

    await vi.waitFor(() => {
      expect(service.getState()).toMatchObject({ status: "authenticated", connectivity: "online" })
    })
    expect(await namespace.getSingleton()).toMatchObject({ refreshToken: "refresh-new" })
  })

  it("clears credentials when offline retry receives an auth failure", async () => {
    vi.useFakeTimers()
    let refreshCount = 0
    const { namespace, service } = await createTestAccountService({
      fetch: vi.fn(async (url) => {
        if (String(url).endsWith("/auth/refresh")) {
          refreshCount += 1
          return refreshCount === 1
            ? jsonResponse({ error: "deploying" }, 503)
            : jsonResponse({ code: "refresh_expired", message: "expired" }, 401)
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    await service.refreshFromStorage()
    await vi.advanceTimersByTimeAsync(10_000)

    await vi.waitFor(() => {
      expect(service.getState()).toEqual({ status: "unauthenticated" })
    })
    expect(await namespace.getSingleton()).not.toHaveProperty("refreshToken")
    expect(await namespace.getSingleton()).not.toHaveProperty("lastProfile")
  })

  it("backs off consecutive temporary offline retry failures", async () => {
    vi.useFakeTimers()
    const { namespace, service } = await createTestAccountService({
      fetch: vi.fn(async (url) => {
        if (String(url).endsWith("/auth/refresh")) return jsonResponse({ error: "deploying" }, 503)
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const first = await service.refreshFromStorage()
    expect(first).toMatchObject({
      status: "authenticated",
      connectivity: "offline",
      retry: { attempt: 0 },
    })

    await vi.advanceTimersByTimeAsync(10_000)
    expect(service.getState()).toMatchObject({
      status: "authenticated",
      connectivity: "offline",
      retry: { attempt: 1 },
    })

    await vi.advanceTimersByTimeAsync(29_999)
    expect((service.getState() as { retry?: { attempt: number } }).retry?.attempt).toBe(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(service.getState()).toMatchObject({
      status: "authenticated",
      connectivity: "offline",
      retry: { attempt: 2 },
    })
  })

  it("logs refresh and logout success without leaking tokens", async () => {
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url) => {
        if (String(url).endsWith("/auth/refresh")) {
          return jsonResponse({ accessToken: "secret-access", refreshToken: "secret-refresh-new" })
        }
        if (String(url).endsWith("/auth/me")) {
          return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
        }
        if (String(url).endsWith("/auth/logout")) return jsonResponse({})
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "secret-refresh-old" })

    await service.refreshFromStorage({ reason: "startup" })
    await service.logout()

    expect(accountLogger.info).toHaveBeenCalledWith("Desktop account refreshed from storage.", {
      operation: "refreshFromStorage",
      reason: "startup",
      status: "authenticated",
      userId: "u1",
    })
    expect(accountLogger.info).toHaveBeenCalledWith("Desktop account logged out.", {
      operation: "logout",
      status: "success",
      hadRefreshToken: true,
    })
    expect(JSON.stringify(accountLogger.info.mock.calls)).not.toContain("secret-access")
    expect(JSON.stringify(accountLogger.info.mock.calls)).not.toContain("secret-refresh-old")
    expect(JSON.stringify(accountLogger.info.mock.calls)).not.toContain("secret-refresh-new")
  })

  it("logs refresh failure reason and HTTP status without leaking tokens", async () => {
    const { namespace, service } = await createTestAccountService({
      fetch: vi.fn(async (url) => {
        if (String(url).endsWith("/auth/refresh")) return jsonResponse({ error: "deploying" }, 503)
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "secret-refresh-old", lastProfile: storedProfile })

    await service.refreshFromStorage({ reason: "startup" })

    expect(accountLogger.warn).toHaveBeenCalledWith("Account refresh failed.", expect.objectContaining({
      operation: "refreshFromStorage",
      reason: "startup",
      status: "failed",
      httpStatus: 503,
    }))
    expect(JSON.stringify(accountLogger.warn.mock.calls)).not.toContain("secret-refresh-old")
  })

  it("does not report logged out when local credential cleanup fails", async () => {
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url) => {
        if (String(url).endsWith("/auth/logout")) return jsonResponse({})
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })
    vi.spyOn(namespace, "clearSingleton").mockRejectedValueOnce(new Error("disk locked"))

    const state = await service.logout()

    expect(state).toEqual({
      status: "error",
      message: "退出登录失败，请重试。",
      profile: storedProfile,
    })
    expect(await namespace.getSingleton()).toMatchObject({ refreshToken: "refresh-old" })
    expect(accountLogger.warn).toHaveBeenCalledWith("Failed to clear stored account.", {
      error: expect.any(Error),
    })
    expect(accountLogger.info).not.toHaveBeenCalledWith("Desktop account logged out.", expect.anything())
  })

  it("clears an active login attempt when logout cancels browser authentication", async () => {
    const { namespace, service } = await createTestAccountService()

    const started = await service.startLogin()
    expect(started.state.status).toBe("authenticating")
    expect((await namespace.getSingleton())?.activeAttempt).toBeTruthy()

    const state = await service.logout()

    expect(state).toEqual({ status: "unauthenticated" })
    expect(await namespace.getSingleton()).toBeNull()
  })

  it("awaits identity-change listeners before clearing credentials", async () => {
    const { namespace, service } = await createTestAccountService()
    await service.startLogin()
    let releaseListener!: () => void
    const listenerFinished = new Promise<void>((resolve) => {
      releaseListener = resolve
    })
    const listener = vi.fn(async () => listenerFinished)
    service.onBeforeIdentityChange(listener)

    const logout = service.logout()
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1))
    expect((await namespace.getSingleton())?.activeAttempt).toBeTruthy()
    releaseListener()

    await expect(logout).resolves.toEqual({ status: "unauthenticated" })
    expect(await namespace.getSingleton()).toBeNull()
  })

  it("cancels offline reauthentication without clearing stored credentials", async () => {
    const fetch = vi.fn(async (url) => {
      if (String(url).endsWith("/auth/refresh")) {
        return jsonResponse({ error: "deploying" }, 503)
      }
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const offline = await service.refreshFromStorage()
    expect(offline).toMatchObject({
      status: "authenticated",
      connectivity: "offline",
      offlineReason: "server_unavailable",
    })

    const started = await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(started.state.status).toBe("authenticating")
    expect(attempt).toBeTruthy()

    const restored = await service.cancelLogin()

    expect(restored).toMatchObject({
      status: "authenticated",
      connectivity: "offline",
      offlineReason: "server_unavailable",
      profile: storedProfile,
    })
    expect(await namespace.getSingleton()).toMatchObject({
      refreshToken: "refresh-old",
      lastProfile: storedProfile,
    })
    expect(await namespace.getSingleton()).not.toHaveProperty("activeAttempt")

    const staleCallback = await service.handleAuthCallback(
      `synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`,
    )

    expect(staleCallback).toEqual(restored)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it("ignores callbacks for a login attempt cancelled by logout", async () => {
    const fetch = vi.fn()
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()
    await service.logout()

    const state = await service.handleAuthCallback(`synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`)

    expect(state).toEqual({ status: "unauthenticated" })
    expect(service.getState()).toEqual({ status: "unauthenticated" })
    expect(await namespace.getSingleton()).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it("keeps active login state when refresh finds an attempt without a token", async () => {
    const { service } = await createTestAccountService()

    const started = await service.startLogin()
    const state = await service.refreshFromStorage()

    expect(started.state.status).toBe("authenticating")
    expect(state).toEqual(started.state)
  })

  it("keeps newer login attempts when stored refresh fails", async () => {
    let rejectRefresh: ((error: Error) => void) | undefined
    const refreshResponse = new Promise<Response>((_resolve, reject) => {
      rejectRefresh = reject
    })
    const fetch = vi.fn((url) => {
      if (String(url).endsWith("/auth/refresh")) return refreshResponse
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const refresh = service.refreshFromStorage()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()

    rejectRefresh?.(new Error("expired refresh token"))
    const state = await refresh

    expect(state.status).toBe("authenticating")
    const persisted = await namespace.getSingleton()
    expect(persisted).toMatchObject({
      activeAttempt: { state: attempt!.state },
      refreshToken: "refresh-old",
      lastProfile: storedProfile,
    })
  })

  it("shares a single in-flight refresh between concurrent refresh callers", async () => {
    let resolveRefresh: ((response: Response) => void) | undefined
    const refreshResponse = new Promise<Response>((resolve) => {
      resolveRefresh = resolve
    })
    let refreshCalls = 0
    const fetch = vi.fn(async (url, init) => {
      if (String(url).endsWith("/auth/refresh")) {
        refreshCalls += 1
        expect(JSON.parse(String(init?.body))).toEqual({ refreshToken: "refresh-old" })
        return refreshResponse
      }
      if (String(url).endsWith("/auth/me")) {
        expect(init?.headers).toMatchObject({ Authorization: "Bearer access-new" })
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const olderRefresh = service.refreshFromStorage()
    await vi.waitFor(() => expect(refreshCalls).toBe(1))
    const newerRefresh = service.refreshFromStorage()

    resolveRefresh?.(jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" }))
    await expect(newerRefresh).resolves.toMatchObject({ status: "authenticated", connectivity: "online" })
    await expect(olderRefresh).resolves.toMatchObject({ status: "authenticated", connectivity: "online" })

    expect(refreshCalls).toBe(1)
    expect(service.getState()).toMatchObject({ status: "authenticated", connectivity: "online" })
    expect(service.getAccessTokenForLive()).toBe("access-new")
    expect(await namespace.getSingleton()).toMatchObject({
      refreshToken: "refresh-new",
      lastProfile: { user: { email: "u@example.com" } },
    })
  })

  it("keeps newer login state after an expired callback and queued new login overlap", async () => {
    const fetch = vi.fn()
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    const originalSetSingleton = namespace.setSingleton.bind(namespace)
    let resolveClearStarted: (() => void) | undefined
    let resolveClear: (() => void) | undefined
    const clearStarted = new Promise<void>((resolve) => {
      resolveClearStarted = resolve
    })
    const clearGate = new Promise<void>((resolve) => {
      resolveClear = resolve
    })
    await namespace.setSingleton({
      activeAttempt: {
        state: "expired-state",
        codeVerifier: "expired-code-verifier",
        apiBaseUrl: expectedApiBaseUrl,
        createdAt: "2026-05-28T00:00:00.000Z",
        expiresAt: "2026-05-28T00:00:01.000Z",
      },
    })
    vi.spyOn(namespace, "setSingleton").mockImplementation(async (value) => {
      if (!value?.activeAttempt) {
        resolveClearStarted?.()
        await clearGate
      }
      return originalSetSingleton(value)
    })

    const expiredCallback = service.handleAuthCallback("synapse://auth/desktop/callback?code=code-1&state=expired-state")
    await clearStarted
    const started = service.startLogin()
    resolveClear?.()
    await expiredCallback
    const loginResult = await started

    expect(service.getState()).toEqual(loginResult.state)
    expect(loginResult.state.status).toBe("authenticating")
    expect(fetch).not.toHaveBeenCalled()
  })

  it("does not restore credentials when logout wins an in-flight refresh", async () => {
    let resolveRefresh: ((response: Response) => void) | undefined
    const refreshResponse = new Promise<Response>((resolve) => {
      resolveRefresh = resolve
    })
    const fetch = vi.fn(async (url) => {
      if (String(url).endsWith("/auth/refresh")) return refreshResponse
      if (String(url).endsWith("/auth/logout")) return jsonResponse({})
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const refresh = service.refreshFromStorage()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith(
      expectedApiUrl("/auth/refresh"),
      expect.any(Object),
    ))
    await service.logout()
    resolveRefresh?.(jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" }))
    const state = await refresh

    expect(state.status).toBe("unauthenticated")
    expect(await namespace.getSingleton()).toBeNull()
    expect(fetch.mock.calls.map(([url]) => String(url))).not.toContain(expectedApiUrl("/auth/me"))
  })

  it("does not restore credentials when logout happens during the refresh commit", async () => {
    const fetch = vi.fn(async (url, init) => {
      if (String(url).endsWith("/auth/refresh")) {
        expect(JSON.parse(String(init?.body))).toEqual({ refreshToken: "refresh-old" })
        return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
      }
      if (String(url).endsWith("/auth/logout")) return jsonResponse({})
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    const originalSetSingleton = namespace.setSingleton.bind(namespace)
    let resolveCommitStarted: (() => void) | undefined
    let resolveCommit: (() => void) | undefined
    const commitStarted = new Promise<void>((resolve) => {
      resolveCommitStarted = resolve
    })
    const commitGate = new Promise<void>((resolve) => {
      resolveCommit = resolve
    })
    vi.spyOn(namespace, "setSingleton").mockImplementation(async (value) => {
      if (value?.refreshToken === "refresh-new") {
        resolveCommitStarted?.()
        await commitGate
      }
      return originalSetSingleton(value)
    })
    await namespace.setSingleton({ refreshToken: "refresh-old", lastProfile: storedProfile })

    const refresh = service.refreshFromStorage()
    await commitStarted
    const logout = service.logout()
    resolveCommit?.()
    await Promise.all([refresh, logout])

    expect(service.getState().status).toBe("unauthenticated")
    expect(await namespace.getSingleton()).toBeNull()
  })

  it("does not restore credentials when logout wins an in-flight callback", async () => {
    let resolveExchange: ((response: Response) => void) | undefined
    const exchangeResponse = new Promise<Response>((resolve) => {
      resolveExchange = resolve
    })
    const fetch = vi.fn(async (url) => {
      if (String(url).endsWith("/auth/desktop/token")) return exchangeResponse
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()

    const callback = service.handleAuthCallback(`synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith(
      expectedApiUrl("/auth/desktop/token"),
      expect.any(Object),
    ))
    await service.logout()
    resolveExchange?.(jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" }))
    const state = await callback

    expect(state.status).toBe("unauthenticated")
    expect(await namespace.getSingleton()).toBeNull()
    expect(fetch.mock.calls.map(([url]) => String(url))).not.toContain(expectedApiUrl("/auth/me"))
  })

  it("does not restore credentials when logout happens during the callback commit", async () => {
    const fetch = vi.fn(async (url) => {
      if (String(url).endsWith("/auth/desktop/token")) {
        return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
      }
      if (String(url).endsWith("/auth/logout")) return jsonResponse({})
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
      }
      throw new Error(`unexpected url ${String(url)}`)
    })
    const { namespace, service } = await createTestAccountService({ fetch: fetch as typeof fetch })
    const originalSetSingleton = namespace.setSingleton.bind(namespace)
    let resolveCommitStarted: (() => void) | undefined
    let resolveCommit: (() => void) | undefined
    const commitStarted = new Promise<void>((resolve) => {
      resolveCommitStarted = resolve
    })
    const commitGate = new Promise<void>((resolve) => {
      resolveCommit = resolve
    })
    vi.spyOn(namespace, "setSingleton").mockImplementation(async (value) => {
      if (value?.refreshToken === "refresh-new") {
        resolveCommitStarted?.()
        await commitGate
      }
      return originalSetSingleton(value)
    })
    await service.startLogin()
    const attempt = (await namespace.getSingleton())?.activeAttempt
    expect(attempt).toBeTruthy()

    const callback = service.handleAuthCallback(`synapse://auth/desktop/callback?code=code-1&state=${attempt!.state}`)
    await commitStarted
    const logout = service.logout()
    resolveCommit?.()
    await Promise.all([callback, logout])

    expect(service.getState().status).toBe("unauthenticated")
    expect(await namespace.getSingleton()).toBeNull()
  })

  it("merges refreshed account data with newer persisted fields", async () => {
    let namespaceUpdatedDuringRefresh = false
    const { namespace, service } = await createTestAccountService({
      fetch: (async (url) => {
        if (String(url).endsWith("/auth/refresh")) {
          return jsonResponse({ accessToken: "access-new", refreshToken: "refresh-new" })
        }
        if (String(url).endsWith("/auth/me")) {
          if (!namespaceUpdatedDuringRefresh) {
            namespaceUpdatedDuringRefresh = true
            await namespace.setSingleton({
              refreshToken: "refresh-old",
              activeAttempt: {
                state: "newer-state",
                codeVerifier: "newer-code-verifier",
                apiBaseUrl: expectedApiBaseUrl,
                createdAt: "2026-05-28T00:00:00.000Z",
                expiresAt: "2026-05-28T00:10:00.000Z",
              },
            })
          }
          return jsonResponse({ user: { id: "u1", email: "u@example.com", status: "active" } })
        }
        throw new Error(`unexpected url ${String(url)}`)
      }) as typeof fetch,
    })
    await namespace.setSingleton({ refreshToken: "refresh-old" })

    const state = await service.refreshFromStorage()

    expect(state.status).toBe("unauthenticated")
    expect(await namespace.getSingleton()).toMatchObject({
      refreshToken: "refresh-new",
      activeAttempt: { state: "newer-state" },
      lastProfile: { user: { email: "u@example.com" } },
    })
  })

  it("returns unauthenticated when encryption is unavailable", async () => {
    const { service } = await createTestAccountService({
      safeStorage: makeFakeSafeStorage(false),
    })

    const state = await service.refreshFromStorage()

    expect(state).toEqual({ status: "unauthenticated" })
  })
})

function driveItem(overrides: Partial<DriveItemDto> = {}): DriveItemDto {
  return {
    id: overrides.id ?? "item-1",
    parentId: overrides.parentId ?? null,
    type: overrides.type ?? "file",
    name: overrides.name ?? "report.txt",
    size: overrides.size ?? "0",
    mimeType: overrides.mimeType ?? null,
    storageStatus: overrides.storageStatus ?? "active",
    shared: overrides.shared ?? false,
    activeShareId: overrides.activeShareId ?? null,
    createdAt: overrides.createdAt ?? "2026-06-09T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-06-09T00:00:00.000Z",
  }
}

function drivePublicAsset(overrides: Partial<DrivePublicAssetDto> = {}): DrivePublicAssetDto {
  return {
    assetId: overrides.assetId ?? "asset_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ",
    itemId: overrides.itemId ?? "item-public-asset-1",
    name: overrides.name ?? "logo.png",
    size: overrides.size ?? "5",
    mimeType: overrides.mimeType ?? "image/png",
    url: overrides.url ?? `${expectedPublicAppUrl}/files/asset_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ`,
    lifecycleStatus: overrides.lifecycleStatus ?? "active",
    accessCount: overrides.accessCount ?? "0",
    responseBytes: overrides.responseBytes ?? "0",
    lastAccessedAt: overrides.lastAccessedAt ?? null,
    createdAt: overrides.createdAt ?? "2026-06-09T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-06-09T00:00:00.000Z",
  }
}

function driveSite(overrides: Partial<DriveSiteDto> = {}): DriveSiteDto {
  return {
    id: overrides.id ?? "site-row-1",
    siteId: overrides.siteId ?? "site_abc",
    name: overrides.name ?? "产品原型",
    status: overrides.status ?? "active",
    accessMode: overrides.accessMode ?? "public",
    url: overrides.url ?? `${expectedPublicAppUrl}/sites/site_abc/`,
    urlWithPassword: overrides.urlWithPassword ?? `${expectedPublicAppUrl}/sites/site_abc/`,
    passwordEnabled: overrides.passwordEnabled ?? false,
    password: overrides.password ?? null,
    expiresIn: overrides.expiresIn ?? "forever",
    expiresAt: overrides.expiresAt ?? null,
    sourceFolderItemId: overrides.sourceFolderItemId ?? "folder-1",
    sourceFolderName: overrides.sourceFolderName ?? "产品原型",
    entryPath: overrides.entryPath ?? "index.html",
    fileCount: overrides.fileCount ?? 3,
    totalBytes: overrides.totalBytes ?? "128",
    createdAt: overrides.createdAt ?? "2026-06-23T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-06-23T00:00:00.000Z",
    lastPublishedAt: overrides.lastPublishedAt ?? "2026-06-23T00:00:00.000Z",
  }
}

function preparedFile(sessionId: string, url: string): DriveUploadPrepareResult {
  return {
    item: driveItem({ id: sessionId, name: `${sessionId}.txt`, size: "1" }),
    sessionId,
    upload: {
      expiresAt: "2026-06-09T00:10:00.000Z",
      headers: {},
      method: "PUT",
      url,
    },
  }
}

function preparedFolderEntry(relativePath: string, sessionId: string, url: string) {
  return {
    relativePath,
    sessionId,
    item: driveItem({ id: sessionId, name: path.basename(relativePath), size: "1" }),
    upload: {
      expiresAt: "2026-06-09T00:10:00.000Z",
      headers: {},
      method: "PUT" as const,
      url,
    },
  }
}


/**
 * What a server error body looks like once it reaches the user.
 *
 * These drive `createHttpError` through a real call rather than through the
 * helpers it uses, because those helpers are module-private and the behaviour
 * that matters is what ends up in the thrown message.
 *
 * The redaction is **by key name only**. That is a real and limited protection,
 * and the last case here pins the limit down rather than implying the whole body
 * is scrubbed: a value under a harmless key — a path, an English message, an
 * internal enum — is passed through. Only its length is bounded.
 */
describe("AccountService server error text", () => {
  async function failingDownload(body: string, status = 400) {
    const fetch = vi.fn(async () => new Response(body, { status })) as unknown as typeof globalThis.fetch
    const { service } = await createTestAccountService({ fetch })
    // Reaching `createHttpError` needs a token; without one the call stops at
    // `AccountAuthenticationRequiredError` and never builds a server message.
    ;(service as unknown as { accessToken: string | null }).accessToken = "access-1"
    return service
  }

  async function downloadError(body: string, status = 400): Promise<string> {
    const service = await failingDownload(body, status)
    try {
      await service.downloadDriveFile({ itemId: "item-1", outputPath: "/tmp/unused" })
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
    throw new Error("expected the download to fail")
  }

  it("redacts values whose key names a credential", async () => {
    const message = await downloadError(JSON.stringify({
      password: "hunter2",
      token: "tok-1",
      api_key: "key-1",
      secret: "sec-1",
      credential: "cred-1",
      cookie: "ck-1",
      authorization: "Bearer abc",
    }))

    for (const value of ["hunter2", "tok-1", "key-1", "sec-1", "cred-1", "ck-1", "Bearer abc"]) {
      expect(message).not.toContain(value)
    }
    expect(message).toContain("[REDACTED]")
  })

  it("keeps the server's own explanation when it is not under a sensitive key", async () => {
    const message = await downloadError(JSON.stringify({ reason: "磁盘空间不足。" }))
    expect(message).toContain("磁盘空间不足。")
  })

  it("keeps the fallback wording, the request line and the status", async () => {
    const message = await downloadError(JSON.stringify({ reason: "x" }))
    // The wording a user reads is the fallback plus the request line the app
    // built — method, endpoint path (the `/api` prefix is stripped) and status.
    expect(message).toContain("文件下载失败。")
    expect(message).toContain("GET /drive/items/item-1/download HTTP 400")
  })

  it("bounds the body at 200 characters", async () => {
    const message = await downloadError(JSON.stringify({ reason: `${"x".repeat(400)}TAIL-MARKER` }))
    const detail = message.slice(message.indexOf("): ") + 3)

    expect(detail.endsWith("...")).toBe(true)
    expect(detail.length).toBe(203)
    expect(detail).not.toContain("TAIL-MARKER")
  })

  /**
   * The limit of the protection, stated as a test so it cannot be mistaken for
   * full scrubbing: a value under a harmless key is passed through untouched.
   * Bounded in length, not in content.
   */
  it("does not redact a sensitive-looking value under a harmless key", async () => {
    const message = await downloadError(JSON.stringify({
      message: "open /Users/someone/private/notes.txt failed",
    }))
    expect(message).toContain("/Users/someone/private/notes.txt")
  })

  it("falls back to text redaction when the body is not JSON", async () => {
    const message = await downloadError("upload rejected token=sekrit-value")
    expect(message).not.toContain("sekrit-value")
    expect(message).toContain("[redacted]")
  })
})
