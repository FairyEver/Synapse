import { expect, it, vi } from "vitest"
import { Readable } from "node:stream"
import { draftRig } from "./draft-fixtures"
import type { StoredFolder, StoredMessage } from "../sync"
import type { StoredDraft } from "../drafts"
import { MailSend } from "../send"
import { MailSendOperations } from "../send-reconcile"

it("CAS saves content once and keeps editor revisions independent from sync metadata", async () => {
  const r = await draftRig()
  try {
    const draft = await r.drafts.execute(r.ctx, "draft.create", { accountId: r.account.id, to: [], cc: [], bcc: [], subject: "Draft", html: "<p>first</p>", text: "first", assetIds: [], inlineImages: [] })
    const results = await Promise.allSettled(["A", "B"].map(text => r.drafts.execute(r.ctx, "draft.update", { draftId: draft.id, expectedRevision: draft.revision, patch: { text, html: `<p>${text}</p>` } })))
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1)
    const stored = await r.repo.get(r.ctx, "drafts", draft.id)
    await r.repo.save(r.ctx, "drafts", draft.id, r.account.id, { ...stored.data, syncState: "failed" }, stored.revision)
    const current = await r.drafts.execute(r.ctx, "draft.get", { draftId: draft.id })
    const next = await r.drafts.execute(r.ctx, "draft.update", { draftId: draft.id, expectedRevision: current.revision, patch: { subject: "next" } })
    expect(next.localSaved).toBe(true); expect(next.revision).toBe(draft.revision + 2)
    expect(JSON.stringify((await r.repo.get(r.ctx, "drafts", draft.id)).data)).not.toContain("<p>")
  } finally { await r.sync.dispose(); await r.close() }
})
it("prefers Reply-To, removes self/duplicates and never copies Bcc into replies", async () => {
  const r = await draftRig()
  try {
    const reply = await r.drafts.execute(r.ctx, "draft.create", { accountId: r.account.id, sourceMessageId: r.source.id, mode: "reply", forwardMode: "inline" })
    expect(reply.to.map(a => a.address)).toEqual(["reply@example.com"]); expect(reply.cc).toEqual([]); expect(reply.bcc).toEqual([])
    const all = await r.drafts.execute(r.ctx, "draft.create", { accountId: r.account.id, sourceMessageId: r.source.id, mode: "reply_all", forwardMode: "inline" })
    expect(all.to.map(a => a.address)).toEqual(["reply@example.com", "other@example.com"]); expect(all.cc.map(a => a.address)).toEqual(["cc@example.com"])
    expect(all.text).toContain("Original text")
    expect((await r.drafts.stored(r.ctx, all.id)).data.headers.inReplyTo).toBe("<1@example.com>")
  } finally { await r.sync.dispose(); await r.close() }
})
it("carries forward attachments or an EML asset while validating owned inline images", async () => {
  const r = await draftRig()
  try {
    vi.mocked(r.session.fetchBodyStructure).mockResolvedValue({ type: "multipart/mixed", childNodes: [{ type: "text/plain", part: "1" }, { type: "application/octet-stream", part: "2", disposition: "attachment", dispositionParameters: { filename: "data.bin" } }] })
    vi.mocked(r.session.fetchPart).mockImplementation(async (_path, _uid, part) => Readable.from([part === "2" ? Buffer.from([1, 2, 3]) : part === undefined ? Buffer.from("From: author@example.com\r\nSubject: Test\r\n\r\nOriginal") : Buffer.from("Original")]))
    const inline = await r.drafts.execute(r.ctx, "draft.create", { accountId: r.account.id, sourceMessageId: r.source.id, mode: "forward", forwardMode: "inline" })
    expect(inline.assetIds).toHaveLength(1); expect((await r.assets.info(r.ctx, inline.assetIds[0])).sha256).toBeTruthy()
    const eml = await r.drafts.execute(r.ctx, "draft.create", { accountId: r.account.id, sourceMessageId: r.source.id, mode: "forward", forwardMode: "eml" })
    expect(eml.assetIds).toHaveLength(1); expect((await r.assets.info(r.ctx, eml.assetIds[0])).mime).toBe("message/rfc822")
    await r.assets.pin(r.ctx, eml.assetIds[0], 1); await r.drafts.recover(r.ctx)
    expect((await r.repo.get(r.ctx, "assets", eml.assetIds[0])).data.pins).toBe(1)
  } finally { await r.sync.dispose(); await r.close() }
})
it("indexes remote drafts without downloading bodies and hydrates the original editable snapshot on open", async () => {
  const r = await draftRig()
  try {
    const folderId = (r.source.data.summary as { locator: { folderId: string } }).locator.folderId
    const folder = await r.repo.get<StoredFolder>(r.ctx, "folders", folderId)
    await r.repo.save(r.ctx, "folders", folderId, r.account.id, { ...folder.data, folder: { ...folder.data.folder, role: "drafts" } }, folder.revision, folder.sortKey)
    vi.mocked(r.session.fetchPart).mockImplementation(async () => Readable.from(["From: me@example.com\r\nTo: Team: Alice <alice@example.com>, Bob <bob@example.com>;\r\nCc: Reviewers: Carol <carol@example.com>;\r\nBcc: Hidden: hidden@example.com;\r\nSubject: Remote\r\nMessage-ID: <remote@example.com>\r\n\r\nEditable original"]))
    const id = await r.drafts.indexRemote(r.ctx, r.source.id)
    expect(r.session.fetchPart).not.toHaveBeenCalled()
    const draft = await r.drafts.execute(r.ctx, "draft.get", { draftId: id! })
    expect(draft.text).toContain("Editable original"); expect(draft.bcc[0].address).toBe("hidden@example.com")
    expect(draft.localSaved).toBe(true); expect(draft.remoteLocator).toMatchObject({ uid: 1 })
    expect(draft.to.map(address => address.address)).toEqual(["alice@example.com", "bob@example.com"])
    expect(draft.cc).toEqual([{ address: "carol@example.com", name: "Carol" }])
    const saved = await r.drafts.execute(r.ctx, "draft.update", { draftId: draft.id, expectedRevision: draft.revision, patch: { subject: "Saved remote draft" } })
    const send = new MailSend(r.repo, r.accounts, r.assets, r.drafts, new MailSendOperations(r.repo, r.accounts, r.assets, r.drafts))
    const preview = await send.preview(r.ctx, { draftId: saved.id, expectedRevision: saved.revision })
    expect(preview.draft).toMatchObject({ to: draft.to, cc: draft.cc, bcc: draft.bcc })
    expect(r.smtp.submit).not.toHaveBeenCalled()
  } finally { await r.sync.dispose(); await r.close() }
})

it("prepares a reply without creating a persistent draft and commits edited content explicitly", async () => {
  const r = await draftRig()
  try {
    const source = { accountId: r.account.id, sourceMessageId: r.source.id, mode: "reply" as const, forwardMode: "inline" as const }
    const prepared = await r.drafts.prepare(r.ctx, source)
    expect(prepared.localSaved).toBe(false)
    expect((await r.drafts.execute(r.ctx, "draft.list", { accountId: r.account.id, limit: 100 })).items).toHaveLength(0)
    const { to, cc, bcc, subject, html, text, assetIds, inlineImages } = prepared
    const committed = await r.drafts.commit(r.ctx, { content: { accountId: r.account.id, to, cc, bcc, subject, html, text: `Edited ${text}`, assetIds, inlineImages }, source: { messageId: r.source.id, mode: "reply" } })
    expect(committed.text).toContain("Edited")
    expect((await r.drafts.stored(r.ctx, committed.id)).data.headers.inReplyTo).toBe("<1@example.com>")
    expect((await r.drafts.execute(r.ctx, "draft.list", { accountId: r.account.id, limit: 100 })).items).toHaveLength(1)
  } finally { await r.sync.dispose(); await r.close() }
})

it("protects unsaved compose attachments from cache clearing until their window releases them", async () => {
  const r = await draftRig()
  try {
    const asset = await r.assets.put(r.ctx, Readable.from(["attachment"]), { accountId: r.account.id, name: "a.txt", mime: "text/plain", cache: true })
    await r.assets.hold(r.ctx, "window-1", r.account.id, [asset.id])
    expect((await r.assets.clearCache(r.ctx, r.account.id)).removed).toBe(0)
    r.assets.release("window-1")
    expect((await r.assets.clearCache(r.ctx, r.account.id)).removed).toBe(1)
  } finally { await r.sync.dispose(); await r.close() }
})

it("skips live compose leases while recovering other expired imports", async () => {
  const r = await draftRig()
  try {
    const put = () => r.assets.put(r.ctx, Readable.from(["attachment"]), { accountId: r.account.id, name: "a.txt", mime: "text/plain" })
    const held = await put(), expired = await put()
    await r.assets.hold(r.ctx, "window", r.account.id, [held.id])
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 25 * 60 * 60_000)
    expect((await r.assets.recover(r.ctx)).removed).toBe(1)
    expect(await r.assets.info(r.ctx, held.id)).toMatchObject({ state: "ready" })
    await expect(r.assets.info(r.ctx, expired.id)).rejects.toThrow()
  } finally { vi.restoreAllMocks(); await r.sync.dispose(); await r.close() }
})

it("recovers large remote draft mailboxes in linear scans while yielding to the event loop", async () => {
  const r = await draftRig()
  try {
    const sourceData = r.source.data as StoredMessage
    const folderId = sourceData.summary.locator.folderId
    const folder = await r.repo.get<StoredFolder>(r.ctx, "folders", folderId)
    const uidValidity = folder.data.folder.uidValidity ?? "1"
    await r.repo.save(r.ctx, "folders", folderId, r.account.id, { ...folder.data, folder: { ...folder.data.folder, role: "drafts", uidValidity } }, folder.revision, folder.sortKey)

    const total = 120
    const messageIds: string[] = []
    for (let uid = 2; uid <= total + 1; uid++) {
      const id = `em_draft_${uid}`
      messageIds.push(id)
      const data: StoredMessage = {
        summary: {
          ...sourceData.summary,
          id,
          subject: `Draft ${uid}`,
          locator: { accountId: r.account.id, folderId, uidValidity, uid },
          stale: false,
        },
        headers: sourceData.headers,
        structure: null,
        bodyRef: null,
      }
      await r.repo.save(r.ctx, "messages", id, r.account.id, data, 0, String(uid).padStart(6, "0"))
    }
    // Stale-uidValidity draft message must not be indexed during recover.
    await r.repo.save<StoredMessage>(r.ctx, "messages", "em_draft_wrong_gen", r.account.id, {
      summary: { ...sourceData.summary, id: "em_draft_wrong_gen", subject: "Wrong gen", locator: { accountId: r.account.id, folderId, uidValidity: "999", uid: 999 }, stale: false },
      headers: sourceData.headers,
      structure: null,
      bodyRef: null,
    }, 0, "000999")

    // Index the first 110 drafts in batch; leave the last 10 unindexed.
    await r.drafts.indexRemoteBatch(r.ctx, r.account.id, messageIds.slice(0, 110))

    // Mark one draft as submitting with a pendingAppend pointing to message #111 (uid=112) so recover resets it and does not duplicate it.
    const localDraft = await r.drafts.execute(r.ctx, "draft.create", { accountId: r.account.id, to: [], cc: [], bcc: [], subject: "Pending", html: "", text: "", assetIds: [], inlineImages: [] })
    const storedLocal = await r.repo.get<StoredDraft>(r.ctx, "drafts", localDraft.id)
    await r.repo.save<StoredDraft>(r.ctx, "drafts", localDraft.id, r.account.id, {
      ...storedLocal.data,
      syncState: "pending",
      pendingAppend: {
        draftRevision: storedLocal.data.contentRevision,
        messageId: "<pending@example.com>",
        rawAssetId: "asset-1",
        rawHash: "hash-1",
        targetFolderId: folderId,
        targetUidValidity: uidValidity,
        state: "submitting",
        newLocator: { accountId: r.account.id, folderId, uidValidity, uid: 112 },
        oldLocator: null,
        oldHash: null,
      },
    }, storedLocal.revision, storedLocal.sortKey)

    const pageSpy = vi.spyOn(r.repo, "page")
    let immediateFiredDuringRecover = false
    const recoverPromise = r.drafts.recover(r.ctx)
    setImmediate(() => { immediateFiredDuringRecover = true })
    await recoverPromise

    expect(immediateFiredDuringRecover).toBe(true)
    const draftPageCalls = pageSpy.mock.calls.filter(([, entity]) => entity === "drafts").length
    // One paginated scan in rebuildPins + one paginated scan in recover (2 pages each for ~111 drafts).
    // An O(N^2) regression would issue >200 draft table page queries here.
    expect(draftPageCalls).toBeLessThanOrEqual(6)

    const updatedLocal = await r.repo.get<StoredDraft>(r.ctx, "drafts", localDraft.id)
    expect(updatedLocal.data.syncState).toBe("unknown")
    expect(updatedLocal.data.pendingAppend?.state).toBe("unknown")

    // Total drafts: 1 (r.source) + 110 (batch) + 1 (localDraft matching uid 112) + 9 (remaining uid 113..121) = 121.
    let cursor: string | undefined, count = 0
    do {
      const page = await r.repo.page<StoredDraft>(r.ctx, "drafts", { accountId: r.account.id, cursor, limit: 100 })
      count += page.items.length
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    expect(count).toBe(121)

    // Already-indexed remote draft hits primary key directly without scanning the drafts table.
    pageSpy.mockClear()
    const existingId = await r.drafts.indexRemote(r.ctx, messageIds[0]!)
    expect(existingId).toBeTruthy()
    expect(pageSpy.mock.calls.filter(([, entity]) => entity === "drafts")).toHaveLength(0)
  } finally { vi.restoreAllMocks(); await r.sync.dispose(); await r.close() }
})
