import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common"
import {
  DRIVE_LINK_INTAKE_DEFAULT_MAX_BYTES,
  DRIVE_PUBLIC_ASSET_PATH_PREFIX,
  DRIVE_PUBLIC_PATH_PREFIX,
  DRIVE_SITE_PATH_PREFIX,
  buildOwnerDriveChangesUrl,
  buildShareDriveChangesUrl,
  decodeUtf8Prefix,
  isDriveCommentableMarkdownItem,
  isDrivePublicAssetTextMimeType,
  truncateUtf8StringToBytes,
  type DriveBrowserItemDto,
  type DriveBrowserPreviewKind,
  type DriveBrowserSnapshotDto,
  type DriveDocumentTarget,
  type DriveFileChangeDiffDto,
  type DriveFileChangeDiffInput,
  type DriveFileVersionContentDto,
  type DriveFileVersionListInput,
  type DriveFileVersionListPageDto,
  type DriveFileVersionAgentListInput,
  type DriveFileVersionSource,
  type DriveLinkEntryDto,
  type DriveLinkDownloadFileInput,
  type DriveLinkAnnotationCommentCreateInput,
  type DriveLinkAnnotationCommentDeleteInput,
  type DriveLinkAnnotationCommentUpdateInput,
  type DriveLinkAnnotationThreadCreateInput,
  type DriveLinkAnnotationThreadDeleteInput,
  type DriveLinkAnnotationThreadStatusUpdateInput,
  type DriveLinkAnnotationThreadListDto,
  type DriveLinkAnnotationThreadListInput,
  type DriveMessageTarget,
  type DriveLinkListDto,
  type DriveLinkListInput,
  type DriveLinkPreviewKind,
  type DriveLinkReadTextDto,
  type DriveLinkReadTextInput,
  type DriveLinkRefDto,
  type DriveLinkResolveDto,
  type DriveLinkResolveInput,
  type DriveLinkType,
} from "@synapse/shared"
import { DriveAnnotationService } from "./drive-annotation.service"
import { DriveMessageService, type DriveMessageAccess } from "./drive-message.service"
import {
  DriveOpenApiDownloadPreparationError,
  type DriveOpenApiDownloadArtifact,
  type DriveOpenApiDownloadPreparationResult,
} from "./drive-open-api-download"

type PublicShareAccessResult =
  | {
    readonly status: "ok"
    readonly value: {
      readonly item: {
        readonly id: string
        readonly name: string
        readonly type: "file" | "folder"
        readonly mimeType: string | null
      }
    }
  }
  | { readonly status: "password_required" }
  | { readonly status: "not_found" | "disabled" | "expired" | "deleted" }

export type DriveLinkIntakeDeps = {
  readonly drive: {
    readonly resolvePublicShareAccess: (input: {
      readonly shareId: string
      readonly password?: string
      readonly cookie?: string
    }) => Promise<PublicShareAccessResult>
    readonly getShareBrowserSnapshot: (input: {
      readonly shareId: string
      readonly itemId?: string
      readonly password?: string
      readonly cookie?: string
      readonly actorUserId?: string | null
      readonly childrenPage?: { readonly offset?: number; readonly limit?: number }
    }) => Promise<DriveBrowserSnapshotDto>
    readonly openShareBrowserItemDownload: (input: {
      readonly shareId: string
      readonly itemId?: string | null
      readonly password?: string
      readonly cookie?: string
    }) => Promise<
      | {
        readonly kind: "file"
        readonly stream: NodeJS.ReadableStream
        readonly fileName: string
        readonly size?: bigint
        readonly contentType?: string | null
      }
      | { readonly kind: "zip"; readonly filename: string; readonly entries: AsyncIterable<{ readonly path: string; readonly storageKey: string | null }> }
    >
    readonly prepareOpenApiShareDownload?: (input: {
      readonly shareId: string
      readonly itemId?: string | null
      readonly password?: string
      readonly sourceType: "share" | "share_item"
    }) => Promise<DriveOpenApiDownloadPreparationResult>
    readonly listFileVersions?: (
      userId: string,
      itemId: string,
      input?: DriveFileVersionListInput,
    ) => Promise<DriveFileVersionListPageDto>
    readonly listShareFileVersions?: (input: {
      readonly shareId: string
      readonly itemId?: string | null
      readonly password?: string
      readonly cookie?: string
      readonly offset?: number
      readonly limit?: number
      readonly source?: DriveFileVersionSource
      readonly createdAfter?: string
      readonly createdBefore?: string
    }) => Promise<DriveFileVersionListPageDto>
    readonly getShareFileVersionContent?: (input: {
      readonly shareId: string
      readonly itemId?: string | null
      readonly versionId: string
      readonly password?: string
      readonly cookie?: string
    }) => Promise<DriveFileVersionContentDto>
    readonly getFileChangeDiff?: (
      userId: string,
      itemId: string,
      input?: Omit<DriveFileChangeDiffInput, "target" | "itemId">,
    ) => Promise<DriveFileChangeDiffDto>
    readonly getShareFileChangeDiff?: (input: {
      readonly shareId: string
      readonly itemId?: string | null
      readonly password?: string
      readonly cookie?: string
      readonly diff?: Omit<DriveFileChangeDiffInput, "target" | "itemId">
    }) => Promise<DriveFileChangeDiffDto>
    readonly openShareFileVersionDownload?: (input: {
      readonly shareId: string
      readonly itemId?: string | null
      readonly versionId: string
      readonly password?: string
      readonly cookie?: string
    }) => Promise<{
      readonly stream: NodeJS.ReadableStream
      readonly fileName: string
      readonly size?: bigint
      readonly contentType?: string | null
    }>
  }
  readonly sites: {
    readonly resolvePublicSite: (siteId: string, input: {
      readonly cookie: string | null
      readonly password?: string
      readonly relativePath?: string
    }) => Promise<
      | { readonly status: "ok"; readonly asset: { readonly relativePath: string; readonly storageKey: string; readonly contentType: string | null } }
      | { readonly status: "password_required" | "not_found" | "disabled" | "expired" | "deleted" | "directory_redirect" }
    >
    readonly listPublicSiteAssets: (siteId: string, input: {
      readonly cookie: string | null
      readonly password?: string
      readonly path?: string
      readonly offset?: number
      readonly limit?: number
    }) => Promise<
      | {
        readonly status: "ok"
        readonly entries: ReadonlyArray<
          | { readonly kind: "file"; readonly relativePath: string; readonly storageKey: string; readonly contentType: string | null; readonly size: bigint }
          | { readonly kind: "folder"; readonly relativePath: string; readonly contentType: null; readonly size: 0n }
        >
        readonly page: { readonly hasMore: boolean; readonly nextOffset: number | null }
      }
      | { readonly status: "password_required" | "not_found" | "disabled" | "expired" | "deleted" }
    >
    readonly prepareOpenApiSiteDownload?: (siteId: string, input: {
      readonly password?: string
      readonly relativePath?: string
      readonly sourceType: "site" | "site_path"
    }) => Promise<DriveOpenApiDownloadPreparationResult>
  }
  readonly publicAssets: {
    readonly resolvePublicAsset: (assetId: string, headers: Record<string, never>) => Promise<
      | { readonly status: "ok"; readonly assetId: string; readonly publicAssetId: string; readonly name: string; readonly mimeType: string; readonly size: bigint; readonly storageKey: string; readonly etag: string | null }
      | { readonly status: "not_found" | "not_modified" }
    >
  }
  readonly storage: {
    readonly getObjectStream: (input: { readonly key: string }) => Promise<{
      readonly stream: NodeJS.ReadableStream
      readonly size?: bigint
      readonly contentType?: string | null
    }>
  }
  readonly annotations: DriveAnnotationService
  readonly messages?: DriveMessageService
  readonly publicAppUrl: string
}

type DriveLinkAnnotationContext = {
  readonly actorUserId: string
  readonly auditContext?: { readonly ipAddress?: string }
}

type ParsedDriveLink =
  | { readonly linkType: "share"; readonly shareId: string; readonly itemId: string | null; readonly password: string | null }
  | { readonly linkType: "site"; readonly siteId: string; readonly path: string; readonly password: string | null }
  | { readonly linkType: "public_asset"; readonly assetId: string; readonly password: string | null }

@Injectable()
export class DriveLinkIntakeService {
  constructor(private readonly deps: DriveLinkIntakeDeps) {}

  private async resolveMessageTarget(target: DriveMessageTarget, actorUserId: string | null): Promise<DriveMessageAccess> {
    if (target.kind === "owned") return target
    const resolved = await this.resolveAnnotationShareTarget(target, actorUserId, "留言管理")
    return { kind: "share", ...resolved }
  }

  async resolveSharedMessageTarget(input: { readonly url: string; readonly password?: string }, actorUserId: string): Promise<{ readonly kind: "share"; readonly shareId: string; readonly itemId: string; readonly password?: string }> {
    const resolved = await this.resolveAnnotationShareTarget(input, actorUserId, "留言")
    return { kind: "share", ...resolved }
  }

  private get messageService(): DriveMessageService {
    if (!this.deps.messages) throw new Error("DriveMessageService is not available.")
    return this.deps.messages
  }

  async listMessages(target: DriveMessageTarget, actorUserId: string) {
    return this.messageService.list(await this.resolveMessageTarget(target, actorUserId), actorUserId)
  }

  async createMessage(target: DriveMessageTarget, actorUserId: string, body: string, ipAddress?: string) {
    return this.messageService.create(await this.resolveMessageTarget(target, actorUserId), actorUserId, body, ipAddress)
  }

  async updateMessage(target: DriveMessageTarget, actorUserId: string, messageId: string, body: string, ipAddress?: string) {
    return this.messageService.update(await this.resolveMessageTarget(target, actorUserId), actorUserId, messageId, body, ipAddress)
  }

  async deleteMessage(target: DriveMessageTarget, actorUserId: string, messageId: string, ipAddress?: string) {
    return this.messageService.delete(await this.resolveMessageTarget(target, actorUserId), actorUserId, messageId, ipAddress)
  }

  async createMessageComment(target: DriveMessageTarget, actorUserId: string, messageId: string, parentCommentId: string | null, body: string, ipAddress?: string) {
    return this.messageService.createComment(await this.resolveMessageTarget(target, actorUserId), actorUserId, messageId, parentCommentId, body, ipAddress)
  }

  async updateMessageComment(target: DriveMessageTarget, actorUserId: string, commentId: string, body: string, ipAddress?: string) {
    return this.messageService.updateComment(await this.resolveMessageTarget(target, actorUserId), actorUserId, commentId, body, ipAddress)
  }

  async deleteMessageComment(target: DriveMessageTarget, actorUserId: string, commentId: string, ipAddress?: string) {
    return this.messageService.deleteComment(await this.resolveMessageTarget(target, actorUserId), actorUserId, commentId, ipAddress)
  }

  async resolve(input: DriveLinkResolveInput): Promise<DriveLinkResolveDto> {
    const parsed = parseDriveLinkUrl(input.url, this.deps.publicAppUrl)
    if (parsed.linkType === "share") return this.resolveShare(parsed, input)
    if (parsed.linkType === "site") return this.resolveSite(parsed, input)
    return this.resolvePublicAsset(parsed)
  }

  async list(input: DriveLinkListInput): Promise<DriveLinkListDto> {
    const parsed = parseDriveLinkUrl(input.url, this.deps.publicAppUrl)
    if (parsed.linkType === "public_asset") {
      throw new BadRequestException("公开素材链接没有目录。")
    }
    if (parsed.linkType === "site") {
      const access = await this.deps.sites.listPublicSiteAssets(parsed.siteId, {
        cookie: null,
        password: driveLinkPassword(input.password, parsed.password),
        path: input.path ?? parsed.path,
        offset: input.offset,
        limit: input.limit,
      })
      if (access.status === "password_required") throw new BadRequestException("该链接需要密码。")
      if (access.status !== "ok") throw new NotFoundException("站点链接不存在。")
      return {
        items: access.entries.map(toDriveLinkSiteEntry),
        page: access.page,
      }
    }

    await this.assertShareLinkAccessible(parsed, input.password)
    const itemId = await this.resolveShareItemIdByPath(parsed, input)
    const snapshot = await this.deps.drive.getShareBrowserSnapshot({
      shareId: parsed.shareId,
      itemId,
      password: driveLinkPassword(input.password, parsed.password),
      cookie: undefined,
      childrenPage: { offset: input.offset, limit: input.limit },
    })

    return {
      items: snapshot.children.map(toDriveLinkEntry),
      page: {
        hasMore: Boolean(snapshot.childrenPage?.hasMore),
        nextOffset: snapshot.childrenPage?.nextOffset ?? null,
      },
    }
  }

  async readText(input: DriveLinkReadTextInput): Promise<DriveLinkReadTextDto> {
    const parsed = parseDriveLinkUrl(input.url, this.deps.publicAppUrl)
    if (input.versionId && parsed.linkType !== "share") {
      throw new BadRequestException("仅分享文档链接支持按历史版本读取。")
    }
    if (parsed.linkType === "public_asset") return this.readPublicAssetText(parsed, input)
    if (parsed.linkType === "site") return this.readSiteText(parsed, input)
    return this.readShareText(parsed, input)
  }

  async listDocumentVersions(
    input: DriveFileVersionAgentListInput,
    actorUserId: string,
  ): Promise<DriveFileVersionListPageDto> {
    const target = resolveDocumentTargetInput(input)
    const listInput: DriveFileVersionListInput = {
      ...(input.offset !== undefined ? { offset: input.offset } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.source !== undefined ? { source: input.source } : {}),
      ...(input.createdAfter !== undefined ? { createdAfter: input.createdAfter } : {}),
      ...(input.createdBefore !== undefined ? { createdBefore: input.createdBefore } : {}),
    }
    if (target.kind === "owned") {
      if (!this.deps.drive.listFileVersions) throw new Error("Drive version list service is unavailable.")
      const page = await this.deps.drive.listFileVersions(actorUserId, target.itemId, listInput)
      return {
        ...page,
        changesUrl: joinPublicAppUrl(this.deps.publicAppUrl, buildOwnerDriveChangesUrl(target.itemId)),
      }
    }

    if (!this.deps.drive.listShareFileVersions) throw new Error("Drive share version list service is unavailable.")
    const parsed = parseDriveLinkUrl(target.url, this.deps.publicAppUrl)
    if (parsed.linkType !== "share") {
      throw new BadRequestException("仅 /share/... 分享链接支持查询文档历史版本。")
    }
    const password = driveLinkPassword(target.password, parsed.password)
    await this.assertShareLinkAccessible(parsed, target.password)
    const resolvedItemId = await this.resolveShareItemIdByPath(parsed, {
      itemId: target.itemId,
      path: target.path,
      password: target.password,
    })
    const page = await this.deps.drive.listShareFileVersions({
      shareId: parsed.shareId,
      itemId: resolvedItemId,
      password,
      ...listInput,
    })
    return {
      ...page,
      changesUrl: joinPublicAppUrl(this.deps.publicAppUrl, buildShareDriveChangesUrl(parsed.shareId, resolvedItemId ?? null)),
    }
  }

  async getDocumentChangeDiff(
    input: DriveFileChangeDiffInput,
    actorUserId: string,
  ): Promise<DriveFileChangeDiffDto> {
    const target = resolveDocumentTargetInput(input)
    const { target: _ignoredTarget, itemId: _ignoredItemId, ...diffInput } = input
    if (target.kind === "owned") {
      if (!this.deps.drive.getFileChangeDiff) throw new Error("Drive change diff service is unavailable.")
      const result = await this.deps.drive.getFileChangeDiff(actorUserId, target.itemId, diffInput)
      return {
        ...result,
        changesUrl: joinPublicAppUrl(this.deps.publicAppUrl, result.changesUrl),
      }
    }

    if (!this.deps.drive.getShareFileChangeDiff) throw new Error("Drive share change diff service is unavailable.")
    const parsed = parseDriveLinkUrl(target.url, this.deps.publicAppUrl)
    if (parsed.linkType !== "share") {
      throw new BadRequestException("仅 /share/... 分享链接支持查询文档变更对比。")
    }
    const password = driveLinkPassword(target.password, parsed.password)
    await this.assertShareLinkAccessible(parsed, target.password)
    const resolvedItemId = await this.resolveShareItemIdByPath(parsed, {
      itemId: target.itemId,
      path: target.path,
      password: target.password,
    })
    const result = await this.deps.drive.getShareFileChangeDiff({
      shareId: parsed.shareId,
      itemId: resolvedItemId,
      password,
      diff: diffInput,
    })
    return {
      ...result,
      changesUrl: joinPublicAppUrl(this.deps.publicAppUrl, result.changesUrl),
    }
  }

  async listAnnotationThreads(
    input: DriveLinkAnnotationThreadListInput,
    actorUserId: string | null,
  ): Promise<DriveLinkAnnotationThreadListDto> {
    const target = await this.resolveAnnotationShareTarget(input, actorUserId)
    return this.deps.annotations.getShareAnnotationSnapshot({
      shareId: target.shareId,
      itemId: target.itemId,
      password: target.password,
      actorUserId,
    })
  }

  async createAnnotationThread(input: DriveLinkAnnotationThreadCreateInput, context: DriveLinkAnnotationContext) {
    const target = await this.resolveAnnotationShareTarget(input, context.actorUserId)
    return this.deps.annotations.createShareAnnotationByQuote({
      ...target,
      actorUserId: context.actorUserId,
      target: input.target,
      body: input.body,
      idempotencyKey: input.idempotencyKey,
      auditContext: context.auditContext,
    })
  }

  async createAnnotationComment(input: DriveLinkAnnotationCommentCreateInput, context: DriveLinkAnnotationContext) {
    const target = await this.resolveAnnotationShareTarget(input, context.actorUserId)
    return this.deps.annotations.replyShareAnnotation({
      ...target,
      actorUserId: context.actorUserId,
      threadId: input.threadId,
      body: { parentCommentId: input.parentCommentId ?? null, body: input.body },
      auditContext: context.auditContext,
    })
  }

  async updateAnnotationComment(input: DriveLinkAnnotationCommentUpdateInput, context: DriveLinkAnnotationContext) {
    const target = await this.resolveAnnotationShareTarget(input, context.actorUserId)
    return this.deps.annotations.updateShareComment({
      ...target,
      actorUserId: context.actorUserId,
      commentId: input.commentId,
      body: { body: input.body },
      auditContext: context.auditContext,
    })
  }

  async deleteAnnotationComment(input: DriveLinkAnnotationCommentDeleteInput, context: DriveLinkAnnotationContext) {
    const target = await this.resolveAnnotationShareTarget(input, context.actorUserId)
    return this.deps.annotations.deleteShareComment({
      ...target,
      actorUserId: context.actorUserId,
      commentId: input.commentId,
      auditContext: context.auditContext,
    })
  }

  async updateAnnotationThreadStatus(input: DriveLinkAnnotationThreadStatusUpdateInput, context: DriveLinkAnnotationContext) {
    const target = await this.resolveAnnotationShareTarget(input, context.actorUserId)
    return this.deps.annotations.updateShareThreadStatus({
      ...target,
      actorUserId: context.actorUserId,
      threadId: input.threadId,
      status: input.status,
      auditContext: context.auditContext,
    })
  }

  async deleteAnnotationThread(input: DriveLinkAnnotationThreadDeleteInput, context: DriveLinkAnnotationContext) {
    const target = await this.resolveAnnotationShareTarget(input, context.actorUserId)
    return this.deps.annotations.deleteShareThread({
      ...target,
      actorUserId: context.actorUserId,
      threadId: input.threadId,
      auditContext: context.auditContext,
    })
  }

  async openDownload(input: DriveLinkDownloadFileInput): Promise<{
    readonly stream: NodeJS.ReadableStream
    readonly fileName: string
    readonly size?: bigint
    readonly contentType?: string | null
  }> {
    const parsed = parseDriveLinkUrl(input.url, this.deps.publicAppUrl)
    if (input.versionId && parsed.linkType !== "share") {
      throw new BadRequestException("仅分享文档链接支持下载指定历史版本。")
    }
    if (parsed.linkType === "public_asset") {
      const access = await this.deps.publicAssets.resolvePublicAsset(parsed.assetId, {})
      if (access.status !== "ok") throw new NotFoundException("公开素材不存在。")
      const object = await this.deps.storage.getObjectStream({ key: access.storageKey })
      return {
        stream: object.stream,
        fileName: access.name,
        size: object.size ?? access.size,
        contentType: object.contentType ?? access.mimeType,
      }
    }
    if (parsed.linkType === "site") {
      const access = await this.deps.sites.resolvePublicSite(parsed.siteId, {
        cookie: null,
        password: driveLinkPassword(input.password, parsed.password),
        relativePath: input.path ?? parsed.path,
      })
      if (access.status === "password_required") throw new BadRequestException("该链接需要密码。")
      if (access.status !== "ok") throw new NotFoundException("站点链接不存在。")
      const object = await this.deps.storage.getObjectStream({ key: access.asset.storageKey })
      return {
        stream: object.stream,
        fileName: basenameFromRelativePath(access.asset.relativePath),
        size: object.size,
        contentType: object.contentType ?? access.asset.contentType,
      }
    }

    await this.assertShareLinkAccessible(parsed, input.password)
    const itemId = await this.resolveShareItemIdByPath(parsed, input)
    const password = driveLinkPassword(input.password, parsed.password)
    if (input.versionId) {
      if (!this.deps.drive.openShareFileVersionDownload) {
        throw new Error("Drive share version download service is unavailable.")
      }
      return this.deps.drive.openShareFileVersionDownload({
        shareId: parsed.shareId,
        itemId,
        versionId: input.versionId,
        password,
        cookie: undefined,
      })
    }
    const transfer = await this.deps.drive.openShareBrowserItemDownload({
      shareId: parsed.shareId,
      itemId,
      password,
      cookie: undefined,
    })
    if (transfer.kind === "zip") throw new BadRequestException("请选择具体文件下载。")
    return transfer
  }

  async prepareDownloadArtifact(input: {
    readonly url: string
  }): Promise<DriveOpenApiDownloadArtifact> {
    let parsed: ParsedDriveLink
    try {
      parsed = parseDriveLinkUrl(input.url, this.deps.publicAppUrl)
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw new DriveOpenApiDownloadPreparationError("unsupported_link")
      }
      throw error
    }
    const password = parsed.password ?? undefined
    if (parsed.linkType === "share") {
      if (!this.deps.drive.prepareOpenApiShareDownload) {
        throw new Error("Drive Open API download preparation is unavailable.")
      }
      return unwrapOpenApiPreparation(await this.deps.drive.prepareOpenApiShareDownload({
        shareId: parsed.shareId,
        itemId: parsed.itemId,
        password,
        sourceType: parsed.itemId ? "share_item" : "share",
      }))
    }
    if (parsed.linkType === "site") {
      if (!this.deps.sites.prepareOpenApiSiteDownload) {
        throw new Error("Drive Site Open API download preparation is unavailable.")
      }
      return unwrapOpenApiPreparation(await this.deps.sites.prepareOpenApiSiteDownload(parsed.siteId, {
        password,
        relativePath: parsed.path,
        sourceType: parsed.path ? "site_path" : "site",
      }))
    }

    const access = await this.deps.publicAssets.resolvePublicAsset(parsed.assetId, {})
    if (access.status !== "ok") throw new DriveOpenApiDownloadPreparationError("not_found")
    return {
      sourceType: "public_asset",
      artifactType: "file",
      fileName: access.name,
      mimeType: access.mimeType,
      size: access.size,
      entryPath: null,
      target: {
        kind: "public_asset",
        assetId: access.assetId,
        publicAssetId: access.publicAssetId,
      },
      entries: [{
        entryType: "file",
        relativePath: null,
        storageKey: access.storageKey,
        driveFileVersionId: null,
        immutableId: access.publicAssetId,
        size: access.size,
        mimeType: access.mimeType,
        etag: access.etag,
        sha256: null,
      }],
    }
  }

  private async resolveShare(parsed: Extract<ParsedDriveLink, { readonly linkType: "share" }>, input: DriveLinkResolveInput): Promise<DriveLinkResolveDto> {
    const access = await this.deps.drive.resolvePublicShareAccess({
      shareId: parsed.shareId,
      password: driveLinkPassword(input.password, parsed.password),
      cookie: undefined,
    })
    const ref = toShareRef(parsed)
    if (access.status === "password_required") {
      return passwordRequiredResolve(parsed.itemId ? "share_item" : "share", ref)
    }
    if (access.status !== "ok") throw new NotFoundException("分享链接不存在。")

    if (parsed.itemId) {
      const snapshot = await this.deps.drive.getShareBrowserSnapshot({
        shareId: parsed.shareId,
        itemId: parsed.itemId,
        password: driveLinkPassword(input.password, parsed.password),
        cookie: undefined,
      })
      return {
        ok: true,
        linkType: "share_item",
        access: { status: "ok", canRead: true, canList: snapshot.current.type === "folder", canReadText: canReadDriveLinkText(snapshot.current.previewKind), canDownload: true },
        root: { name: snapshot.current.name, type: snapshot.current.type, previewKind: snapshot.current.previewKind },
        ref,
      }
    }

    const previewKind = previewKindFromMime(access.value.item.mimeType, access.value.item.name)
    return {
      ok: true,
      linkType: parsed.itemId ? "share_item" : "share",
      access: { status: "ok", canRead: true, canList: access.value.item.type === "folder", canReadText: canReadDriveLinkText(previewKind), canDownload: true },
      root: { name: access.value.item.name, type: access.value.item.type, previewKind },
      ref,
    }
  }

  private async resolveSite(parsed: Extract<ParsedDriveLink, { readonly linkType: "site" }>, input: DriveLinkResolveInput): Promise<DriveLinkResolveDto> {
    const ref = toSiteRef(parsed)
    const access = await this.deps.sites.resolvePublicSite(parsed.siteId, {
      cookie: null,
      password: driveLinkPassword(input.password, parsed.password),
      relativePath: parsed.path,
    })
    if (access.status === "password_required") return passwordRequiredResolve(parsed.path ? "site_path" : "site", ref)
    if (access.status !== "ok") throw new NotFoundException("站点链接不存在。")

    const previewKind = previewKindFromMime(access.asset.contentType, access.asset.relativePath)
    return {
      ok: true,
      linkType: parsed.path ? "site_path" : "site",
      access: { status: "ok", canRead: true, canList: true, canReadText: canReadDriveLinkText(previewKind), canDownload: true },
      root: { name: access.asset.relativePath || "index.html", type: "site", previewKind },
      ref,
    }
  }

  private async resolvePublicAsset(parsed: Extract<ParsedDriveLink, { readonly linkType: "public_asset" }>): Promise<DriveLinkResolveDto> {
    const access = await this.deps.publicAssets.resolvePublicAsset(parsed.assetId, {})
    if (access.status !== "ok") throw new NotFoundException("公开素材不存在。")

    return {
      ok: true,
      linkType: "public_asset",
      access: { status: "ok", canRead: true, canList: false, canReadText: isDrivePublicAssetTextMimeType(access.mimeType), canDownload: true },
      root: { name: access.name, type: "asset", previewKind: previewKindFromMime(access.mimeType, access.name) },
      ref: { kind: "public_asset", shareId: null, itemId: null, siteId: null, path: null, assetId: parsed.assetId },
    }
  }

  private async readShareText(parsed: Extract<ParsedDriveLink, { readonly linkType: "share" }>, input: DriveLinkReadTextInput): Promise<DriveLinkReadTextDto> {
    await this.assertShareLinkAccessible(parsed, input.password)
    const itemId = await this.resolveShareItemIdByPath(parsed, input)
    const password = driveLinkPassword(input.password, parsed.password)
    if (input.versionId) {
      if (!this.deps.drive.getShareFileVersionContent) {
        throw new Error("Drive share version content service is unavailable.")
      }
      const [snapshot, versionContent] = await Promise.all([
        this.deps.drive.getShareBrowserSnapshot({
          shareId: parsed.shareId,
          itemId,
          password,
          cookie: undefined,
        }),
        this.deps.drive.getShareFileVersionContent({
          shareId: parsed.shareId,
          itemId,
          versionId: input.versionId,
          password,
          cookie: undefined,
        }),
      ])
      const text = truncateUtf8(versionContent.text, input.maxBytes ?? DRIVE_LINK_INTAKE_DEFAULT_MAX_BYTES)
      return {
        path: snapshot.current.name,
        mimeType: versionContent.mimeType ?? snapshot.current.mimeType,
        previewKind: snapshot.current.previewKind,
        text: text.text,
        truncated: text.truncated,
        source: {
          linkType: parsed.itemId || itemId ? "share_item" : "share",
          versionId: versionContent.versionId,
        },
      }
    }
    const snapshot = await this.deps.drive.getShareBrowserSnapshot({
      shareId: parsed.shareId,
      itemId,
      password,
      cookie: undefined,
    })
    const preview = snapshot.preview
    if (!preview || preview.kind === "download-only" || preview.text === null || preview.text === undefined) {
      throw new BadRequestException("该链接不是可读取的文本内容。")
    }
    const text = truncateUtf8(preview.text, input.maxBytes ?? DRIVE_LINK_INTAKE_DEFAULT_MAX_BYTES)
    const truncated = preview.truncated || text.truncated
    return {
      path: snapshot.current.name,
      mimeType: snapshot.current.mimeType,
      previewKind: preview.kind,
      text: text.text,
      truncated,
      source: {
        linkType: parsed.itemId ? "share_item" : "share",
        versionId: snapshot.edit?.currentVersionId ?? null,
      },
      ...(!truncated && preview.kind === "markdown" && preview.markdownProjection?.images
        ? {
            markdownImages: preview.markdownProjection.images.map((image) => ({
              imageId: image.imageId,
              index: image.documentIndex + 1,
              source: image.source,
              alt: image.alt,
              title: image.title,
            })),
          }
        : {}),
    }
  }

  private async readPublicAssetText(
    parsed: Extract<ParsedDriveLink, { readonly linkType: "public_asset" }>,
    input: DriveLinkReadTextInput,
  ): Promise<DriveLinkReadTextDto> {
    const access = await this.deps.publicAssets.resolvePublicAsset(parsed.assetId, {})
    if (access.status !== "ok") throw new NotFoundException("公开素材不存在。")
    if (!isDrivePublicAssetTextMimeType(access.mimeType)) {
      throw new BadRequestException("该链接不是可读取的文本内容。")
    }
    const object = await this.deps.storage.getObjectStream({ key: access.storageKey })
    const raw = await streamToString(object.stream, input.maxBytes ?? DRIVE_LINK_INTAKE_DEFAULT_MAX_BYTES)
    return {
      path: access.name,
      mimeType: access.mimeType,
      previewKind: previewKindFromMime(access.mimeType, access.name),
      text: raw.text,
      truncated: raw.truncated,
      source: { linkType: "public_asset" },
    }
  }

  private async readSiteText(parsed: Extract<ParsedDriveLink, { readonly linkType: "site" }>, input: DriveLinkReadTextInput): Promise<DriveLinkReadTextDto> {
    const access = await this.deps.sites.resolvePublicSite(parsed.siteId, {
      cookie: null,
      password: driveLinkPassword(input.password, parsed.password),
      relativePath: input.path ?? parsed.path,
    })
    if (access.status === "password_required") throw new BadRequestException("该链接需要密码。")
    if (access.status !== "ok") throw new NotFoundException("站点链接不存在。")

    const previewKind = previewKindFromMime(access.asset.contentType, access.asset.relativePath)
    if (previewKind === "download-only" || previewKind === "image") {
      throw new BadRequestException("该链接不是可读取的文本内容。")
    }
    const object = await this.deps.storage.getObjectStream({ key: access.asset.storageKey })
    const raw = await streamToString(object.stream, input.maxBytes ?? DRIVE_LINK_INTAKE_DEFAULT_MAX_BYTES)
    return {
      path: access.asset.relativePath,
      mimeType: object.contentType ?? access.asset.contentType ?? null,
      previewKind,
      text: raw.text,
      truncated: raw.truncated,
      source: { linkType: parsed.path ? "site_path" : "site" },
    }
  }

  private async assertShareLinkAccessible(parsed: Extract<ParsedDriveLink, { readonly linkType: "share" }>, password: string | undefined): Promise<void> {
    const access = await this.deps.drive.resolvePublicShareAccess({
      shareId: parsed.shareId,
      password: driveLinkPassword(password, parsed.password),
      cookie: undefined,
    })
    if (access.status === "password_required") throw new BadRequestException("该链接需要密码。")
    if (access.status !== "ok") throw new NotFoundException("分享链接不存在。")
  }

  private async resolveShareItemIdByPath(
    parsed: Extract<ParsedDriveLink, { readonly linkType: "share" }>,
    input: { readonly itemId?: string; readonly path?: string; readonly password?: string },
  ): Promise<string | undefined> {
    if (input.itemId) return input.itemId
    if (!input.path) return parsed.itemId ?? undefined
    const segments = parseSafeRelativePathSegments(input.path)
    let currentItemId = parsed.itemId ?? undefined
    for (const segment of segments) {
      let offset = 0
      let matched: DriveBrowserItemDto | undefined
      do {
        const snapshot = await this.deps.drive.getShareBrowserSnapshot({
          shareId: parsed.shareId,
          itemId: currentItemId,
          password: driveLinkPassword(input.password, parsed.password),
          cookie: undefined,
          childrenPage: { offset, limit: 200 },
        })
        matched = snapshot.children.find((item) => item.name === segment)
        if (matched || !snapshot.childrenPage?.hasMore || snapshot.childrenPage.nextOffset === null) break
        offset = snapshot.childrenPage.nextOffset
      } while (!matched)
      if (!matched) throw new NotFoundException("分享文件不存在。")
      currentItemId = matched.id
    }
    return currentItemId
  }

  private async resolveAnnotationShareTarget(
    input: DriveLinkAnnotationThreadListInput,
    actorUserId: string | null,
    subject = "评论管理",
  ): Promise<{ readonly shareId: string; readonly itemId: string; readonly password?: string }> {
    const parsed = parseDriveLinkUrl(input.url, this.deps.publicAppUrl)
    if (parsed.linkType !== "share") throw new BadRequestException(`${subject}仅支持 Synapse 分享链接。`)
    await this.assertShareLinkAccessible(parsed, input.password)
    const itemId = await this.resolveShareItemIdByPath(parsed, input)
    const password = driveLinkPassword(input.password, parsed.password)
    const snapshot = await this.deps.drive.getShareBrowserSnapshot({
      shareId: parsed.shareId,
      itemId,
      password,
      cookie: undefined,
      actorUserId,
    })
    if (!isDriveCommentableMarkdownItem(snapshot.current)) {
      throw new BadRequestException(`${subject}仅支持 .md 或 Markdown MIME 文档。`)
    }
    return { shareId: parsed.shareId, itemId: snapshot.current.id, password }
  }
}

function parseDriveLinkUrl(value: string, publicAppUrl: string): ParsedDriveLink {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new BadRequestException("云盘链接无效。")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new BadRequestException("云盘链接无效。")
  if (!hasSynapsePublicOrigin(url, publicAppUrl)) throw new BadRequestException("仅支持当前 Synapse 公共地址的云盘链接。")
  const password = normalizeDriveLinkPassword(url.searchParams.get("password"))

  const segments = url.pathname.split("/").filter(Boolean).map((segment) => {
    try {
      return decodeURIComponent(segment)
    } catch {
      throw new BadRequestException("云盘链接路径无效。")
    }
  })
  if (segments[0] === DRIVE_PUBLIC_PATH_PREFIX.slice(1) && segments[1]) {
    const targetSegmentCount = segments[2] === "items" ? 4 : 2
    const suffix = segments[targetSegmentCount]
    // URL 会先消除点路径和反斜杠，须检查未归一化且不含 query/fragment 的原始地址。
    const rawLocation = value.split(/[?#]/u, 1)[0]
    if (segments.length < targetSegmentCount || segments.length > targetSegmentCount + 1
      || (suffix !== undefined && !/^(?:reader|render|download)$/u.test(suffix))
      || url.pathname.includes("//") || segments.some((segment) => /[/\\]/u.test(segment))
      || /[\\\u0000-\u0020]/u.test(rawLocation) || /\/(?:\.|%2e){1,2}(?:\/|$)/iu.test(rawLocation)) {
      throw new BadRequestException("云盘分享链接路径无效。")
    }
    return { linkType: "share", shareId: segments[1], itemId: targetSegmentCount === 4 ? segments[3] : null, password }
  }
  if (segments[0] === DRIVE_SITE_PATH_PREFIX.slice(1) && segments[1]) {
    return { linkType: "site", siteId: segments[1], path: segments.slice(2).join("/"), password }
  }
  if (segments[0] === DRIVE_PUBLIC_ASSET_PATH_PREFIX.slice(1) && segments[1] && segments.length === 2) {
    return { linkType: "public_asset", assetId: segments[1], password }
  }
  throw new BadRequestException("仅支持 Synapse 云盘 /share、/sites 和 /files 链接。")
}

function driveLinkPassword(inputPassword: string | undefined, parsedPassword: string | null): string | undefined {
  return inputPassword ?? parsedPassword ?? undefined
}

function unwrapOpenApiPreparation(result: DriveOpenApiDownloadPreparationResult): DriveOpenApiDownloadArtifact {
  if (result.status === "ok") return result.artifact
  if (result.status === "password_required") {
    throw new DriveOpenApiDownloadPreparationError("password_required")
  }
  if (result.status === "archive_too_large") {
    throw new DriveOpenApiDownloadPreparationError("archive_too_large")
  }
  throw new DriveOpenApiDownloadPreparationError("not_found")
}

function normalizeDriveLinkPassword(value: string | null): string | null {
  if (value === null || value.length === 0) return null
  return value
}

function hasSynapsePublicOrigin(url: URL, publicAppUrl: string): boolean {
  try {
    return url.origin === new URL(publicAppUrl).origin
  } catch {
    return false
  }
}

function toDriveLinkEntry(item: DriveBrowserItemDto): DriveLinkEntryDto {
  return {
    path: item.name,
    name: item.name,
    type: item.type,
    mimeType: item.mimeType,
    previewKind: item.previewKind,
    size: item.size,
    itemId: item.id,
  }
}

function toDriveLinkSiteEntry(item:
  | { readonly kind: "file"; readonly relativePath: string; readonly contentType: string | null; readonly size: bigint }
  | { readonly kind: "folder"; readonly relativePath: string; readonly contentType: null; readonly size: 0n }
): DriveLinkEntryDto {
  if (item.kind === "folder") {
    return {
      path: item.relativePath,
      name: basenameFromRelativePath(item.relativePath),
      type: "folder",
      mimeType: null,
      previewKind: "download-only",
      size: "0",
    }
  }
  return {
    path: item.relativePath,
    name: basenameFromRelativePath(item.relativePath),
    type: "file",
    mimeType: item.contentType,
    previewKind: previewKindFromMime(item.contentType, item.relativePath),
    size: item.size.toString(),
  }
}

function toShareRef(parsed: Extract<ParsedDriveLink, { readonly linkType: "share" }>): DriveLinkRefDto {
  return { kind: "share", shareId: parsed.shareId, itemId: parsed.itemId, siteId: null, path: null, assetId: null }
}

function toSiteRef(parsed: Extract<ParsedDriveLink, { readonly linkType: "site" }>): DriveLinkRefDto {
  return { kind: "site", shareId: null, itemId: null, siteId: parsed.siteId, path: parsed.path || null, assetId: null }
}

function resolveDocumentTargetInput(input: {
  readonly target?: DriveDocumentTarget
  readonly itemId?: string
}): DriveDocumentTarget {
  if (input.target && input.itemId) {
    throw new BadRequestException("不能同时提供 target 与 itemId，请只指定其中一种文档定位方式。")
  }
  if (input.target) return input.target
  if (input.itemId) return { kind: "owned", itemId: input.itemId }
  throw new BadRequestException("必须提供 target 或 itemId 以定位文档。")
}

function joinPublicAppUrl(publicAppUrl: string, pathname: string): string {
  const base = publicAppUrl.replace(/\/+$/u, "")
  const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`
  return `${base}${normalizedPath}`
}

function passwordRequiredResolve(linkType: DriveLinkType, ref: DriveLinkRefDto): DriveLinkResolveDto {
  return {
    ok: true,
    linkType,
    access: { status: "password_required", canRead: false, canList: false, canReadText: false, canDownload: false },
    root: { name: protectedRootName(ref), type: "protected", previewKind: "download-only" },
    ref,
  }
}

function protectedRootName(ref: DriveLinkRefDto): string {
  return ref.kind === "site" ? "受密码保护的站点" : "受密码保护的分享"
}

function previewKindFromMime(mimeType: string | null | undefined, name: string): DriveLinkPreviewKind {
  const lowerName = name.toLowerCase()
  const lowerMime = mimeType?.toLowerCase() ?? ""
  if (lowerMime.startsWith("image/")) return "image"
  if (lowerMime === "text/markdown" || lowerName.endsWith(".md") || lowerName.endsWith(".markdown") || lowerName.endsWith(".mdx")) return "markdown"
  if (lowerMime === "text/html" || lowerName.endsWith(".html") || lowerName.endsWith(".htm")) return "html-source"
  if (lowerMime.startsWith("text/") || lowerMime === "application/json" || lowerName.endsWith(".json")) return "text"
  return "download-only"
}

function canReadDriveLinkText(previewKind: DriveLinkPreviewKind): boolean {
  return previewKind !== "download-only" && previewKind !== "image"
}

function basenameFromRelativePath(value: string): string {
  const segments = value.split("/").filter(Boolean)
  return segments.at(-1) ?? value
}

function parseSafeRelativePathSegments(value: string): string[] {
  if (value.includes("\\")) throw new BadRequestException("云盘链接路径无效。")
  const segments = value.split("/").filter(Boolean)
  if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) {
    throw new BadRequestException("云盘链接路径无效。")
  }
  return segments
}

function truncateUtf8(value: string, maxBytes: number): { readonly text: string; readonly truncated: boolean } {
  return truncateUtf8StringToBytes(value, maxBytes)
}

async function streamToString(stream: NodeJS.ReadableStream, maxBytes: number): Promise<{ readonly text: string; readonly truncated: boolean }> {
  const chunks: Buffer[] = []
  let total = 0
  let truncated = false
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    const remaining = maxBytes - total
    if (remaining <= 0) {
      truncated = true
      break
    }
    if (buffer.byteLength > remaining) {
      chunks.push(buffer.subarray(0, remaining))
      total += remaining
      truncated = true
      break
    }
    chunks.push(buffer)
    total += buffer.byteLength
  }
  return { text: decodeUtf8Prefix(Buffer.concat(chunks, total), total), truncated }
}
