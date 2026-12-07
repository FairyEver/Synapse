import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Head, Header, Headers, HttpStatus, Inject, Logger, NotFoundException, Optional, Param, Patch, PayloadTooLargeException, Post, Put, Query, Req, Res, UseGuards } from "@nestjs/common"
import { Throttle } from "@nestjs/throttler"
import type { Request, Response } from "express"
import { Buffer } from "node:buffer"
import { randomUUID } from "node:crypto"
import { Readable, Writable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { z } from "zod"
import { parseDriveSearchFilters } from "@synapse/shared/drive-search"
import { AdminAuthGuard, type AdminRequest } from "../admin-auth/admin-auth.guard"
import { AuthenticatedUserRequest, UserAuthGuard } from "../auth/user-auth.guard"
import { UserAuthService } from "../auth/user-auth.service"
import { userSessionCookieName } from "../auth/user-web-session"
import { formatAuditError } from "../common/audit-error"
import { auditActors, AuditLogService } from "../common/audit-log.service"
import { attachmentContentDisposition, inlineContentDisposition } from "../common/content-disposition"
import { parsePagination } from "../common/pagination"
import { resolvePublicAppUrl } from "../common/public-app-url"
import { DOCUMENT_IMAGE_UPLOAD_RATE_LIMIT_PER_MINUTE, DRIVE_ITEM_READ_RATE_LIMIT_PER_MINUTE, DRIVE_UPLOAD_RATE_LIMIT_PER_MINUTE, RATE_LIMIT_TTL_MS } from "../common/rate-limits"
import { badRequestFromZodError } from "../common/zod-validation"
import {
  DRIVE_ANNOTATION_COMMENT_MAX_LENGTH,
  DRIVE_ITEM_BATCH_LIMIT, DRIVE_CHANGE_BATCH_LIMIT,
  DRIVE_ANNOTATION_QUOTE_CONTEXT_MAX_LENGTH,
  DRIVE_ANNOTATION_QUOTE_EXACT_MAX_LENGTH,
  DRIVE_LINK_INTAKE_DEFAULT_MAX_BYTES,
  DRIVE_LINK_INTAKE_DEFAULT_MAX_FILES,
  drivePublicAssetContentKind,
  type DriveAccessSettingsUpdateInput,
  type DriveBrowserPasswordRequiredDto,
  type DriveBrowserSnapshotDto,
} from "@synapse/shared"
import { DriveService } from "./drive.service"
import { DriveBrowsingHistoryService, isDriveHistoryNavigation } from "./drive-browsing-history.service"
import { appendDriveHistoryRestoreScript, buildDriveHistoryRestoreScript } from "./drive-history-restore"
import { DriveAnnotationService } from "./drive-annotation.service"
import { DriveMessageService, parseDriveMessageBody } from "./drive-message.service"
import { DriveChangeLogService } from "./drive-change-log"
import { DriveDocumentHostedImageService } from "./drive-document-hosted-image.service"
import { DriveLinkIntakeService } from "./drive-link-intake.service"
import {
  DRIVE_PDF_MAX_IMAGES,
  DRIVE_PDF_SOURCE_MAX_BYTES,
  DriveMarkdownPdfExportCancelledError,
  type DriveMarkdownPdfExportResult,
  DriveMarkdownPdfExportService,
} from "./drive-markdown-pdf-export.service"
import {
  renderDriveShareReaderPage,
  renderDriveShareReaderPasswordPage,
  renderDriveShareReaderStatusPage,
} from "./drive-share-reader-page"
import {
  parseDriveAnnotationCommentUpdateBody,
  parseDriveAnnotationCreateBody,
  parseDriveAnnotationReplyBody,
  parseDriveAnnotationThreadStatusUpdateBody,
} from "./drive-annotation-target"
import { DrivePublicAssetService } from "./drive-public-asset.service"
import { driveSiteCacheControl, driveSiteContentType, renderDriveSiteNotFoundPage } from "./drive-site-public"
import { DriveSiteService } from "./drive-site.service"
import { isDriveSiteHtmlPath } from "./drive-site-path"
import { DriveUploadTooLargeError, type DriveStoragePort, LocalDriveStorage } from "./drive-storage"
import { PlatformMediaStorage } from "./platform-media-storage"
import { sendDriveZip } from "./drive-download-stream"

const driveAccessCookieNamePrefix = "synapse_drive_access"
const legacyDriveAccessCookieName = driveAccessCookieNamePrefix
const DRIVE_HTML_RENDER_CSP = "default-src 'self' data: blob: https:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https: blob: data:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; media-src 'self' data: blob: https:; connect-src 'self' https: wss:; worker-src 'self' blob: data:; frame-src 'self' https:; object-src 'none'; base-uri 'none'; sandbox allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-pointer-lock;"
const DRIVE_SITE_HTML_RENDER_CSP = DRIVE_HTML_RENDER_CSP
const PUBLIC_ASSET_CACHE_CONTROL = "no-cache, must-revalidate"
const PUBLIC_ASSET_CROSS_ORIGIN_RESOURCE_POLICY = "cross-origin"
const DRIVE_SHARE_READER_CHILDREN_LIMIT = 100
const DRIVE_SHARE_READER_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: https:; form-action 'self'; base-uri 'none'"
type DriveAccessCookieKind = "share" | "site"

const prepareUploadSchema = z.object({
  createOnly: z.boolean().optional(),
  parentId: z.string().nullable().optional(),
  name: z.string().min(1).max(255),
  size: z.string().regex(/^\d+$/u),
  mimeType: z.string().trim().max(255).nullable().optional(),
  expectedItemId: z.string().nullable().optional(),
  expectedVersionId: z.string().nullable().optional(),
}).strict()

const prepareFolderUploadSchema = z.object({
  expectedRootItemId: z.string().min(1).optional(),
  createRootOnly: z.boolean().optional(),
  parentId: z.string().nullable().optional(),
  folderName: z.string().min(1).max(255),
  directories: z.array(z.object({
    relativePath: z.string().min(1).max(1024),
  }).strict()).max(1000).optional(),
  files: z.array(z.object({
    expectedItemId: z.string().min(1).nullable().optional(),
    expectedVersionId: z.string().min(1).nullable().optional(),
    createOnly: z.boolean().optional(),
    relativePath: z.string().min(1).max(1024),
    size: z.string().regex(/^\d+$/u),
    mimeType: z.string().trim().max(255).nullable().optional(),
  }).strict()).max(1000),
}).strict()

const folderSchema = z.object({
  parentId: z.string().nullable().optional(),
  name: z.string().min(1).max(255),
}).strict()

const folderPathEnsureSchema = z.object({
  parentId: z.string().nullable().optional(),
  segments: z.array(z.string().min(1).max(255)).min(1).max(20),
}).strict()

const collaborationCheckpointSchema = z.object({
  epoch: z.string().min(1).max(64),
  idempotencyKey: z.string().min(8).max(128),
}).strict()

const reorganizationPreviewSchema = z.object({
  moves: z.array(z.object({
    itemId: z.string().min(1),
    targetParentId: z.string().nullable(),
  }).strict()).min(1).max(1000),
}).strict()

const reorganizationApplySchema = z.object({
  planId: z.string().min(1),
}).strict()

const renameSchema = z.object({ name: z.string().min(1).max(255) }).strict()
const publicAssetPrepareUploadSchema = z.object({
  name: z.string().min(1).max(255),
  size: z.string().regex(/^\d+$/u),
  mimeType: z.string().trim().max(255).nullable().optional(),
}).strict()
const driveUploadThrottle = { default: { ttl: RATE_LIMIT_TTL_MS, limit: DRIVE_UPLOAD_RATE_LIMIT_PER_MINUTE } } as const
const driveItemReadThrottle = { default: { ttl: RATE_LIMIT_TTL_MS, limit: DRIVE_ITEM_READ_RATE_LIMIT_PER_MINUTE } } as const
const documentImageUploadThrottle = { default: { ttl: RATE_LIMIT_TTL_MS, limit: DOCUMENT_IMAGE_UPLOAD_RATE_LIMIT_PER_MINUTE } } as const
const documentImagePrepareUploadSchema = z.object({
  name: z.string().min(1).max(255),
  size: z.string().regex(/^\d+$/u),
  mimeType: z.string().trim().min(1).max(255),
}).strict()
const moveSchema = z.object({ parentId: z.string().nullable() }).strict()
const driveFileTextUpdateSchema = z.object({
  contentType: z.literal("text"),
  text: z.string(),
  baseVersionId: z.string().min(1),
}).strict()
const driveFileChunkQuerySchema = z.object({
  versionId: z.string().min(1),
  cursor: z.string().min(1).max(512).optional(),
  start: z.enum(["beginning", "tail", "around"]).optional(),
  anchorByte: z.string().regex(/^\d+$/u).transform(Number).optional(),
}).strict()
const drivePatchTargetSchema = z.object({
  exact: z.string().min(1),
  prefix: z.string().optional(),
  suffix: z.string().optional(),
}).strict()
const driveFilePatchSchema = z.object({
  baseVersionId: z.string().min(1),
  idempotencyKey: z.string().min(8).max(128),
  operations: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("append"), text: z.string() }).strict(),
    z.object({ type: z.literal("insert_before"), target: drivePatchTargetSchema, text: z.string() }).strict(),
    z.object({ type: z.literal("insert_after"), target: drivePatchTargetSchema, text: z.string() }).strict(),
    z.object({ type: z.literal("replace_exact"), target: drivePatchTargetSchema, text: z.string() }).strict(),
  ])).min(1).max(10),
}).strict()
const driveLinkResolveSchema = z.object({
  url: z.string().url(),
  password: z.string().min(1).max(256).optional(),
}).strict()
const driveLinkListSchema = driveLinkResolveSchema.extend({
  path: z.string().min(1).max(1024).optional(),
  itemId: z.string().min(1).optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().max(200).optional(),
}).strict()
const driveLinkReadTextSchema = driveLinkResolveSchema.extend({
  path: z.string().min(1).max(1024).optional(),
  itemId: z.string().min(1).optional(),
  versionId: z.string().min(1).max(128).optional(),
  maxBytes: z.number().int().positive().max(DRIVE_LINK_INTAKE_DEFAULT_MAX_BYTES).optional(),
}).strict()
const driveLinkMaterializeSchema = driveLinkResolveSchema.extend({
  scope: z.enum(["entry", "text", "all"]).optional(),
  maxFiles: z.number().int().positive().max(DRIVE_LINK_INTAKE_DEFAULT_MAX_FILES).optional(),
  maxBytes: z.number().int().positive().max(DRIVE_LINK_INTAKE_DEFAULT_MAX_BYTES).optional(),
}).strict()
const driveLinkDownloadFileSchema = driveLinkResolveSchema.extend({
  path: z.string().min(1).max(1024).optional(),
  itemId: z.string().min(1).optional(),
  versionId: z.string().min(1).max(128).optional(),
}).strict()
const driveLinkAnnotationBaseSchema = driveLinkResolveSchema.extend({
  path: z.string().min(1).max(1024).optional(),
  itemId: z.string().min(1).optional(),
}).strict()
const driveLinkAnnotationTextTargetSchema = z.object({
  exact: z.string().min(1).max(DRIVE_ANNOTATION_QUOTE_EXACT_MAX_LENGTH),
  prefix: z.string().max(DRIVE_ANNOTATION_QUOTE_CONTEXT_MAX_LENGTH).optional(),
  suffix: z.string().max(DRIVE_ANNOTATION_QUOTE_CONTEXT_MAX_LENGTH).optional(),
}).strict()
const driveLinkAnnotationTargetSchema = z.union([
  driveLinkAnnotationTextTargetSchema,
  z.object({ kind: z.literal("image"), imageId: z.string().min(1).max(128) }).strict(),
])
const driveLinkAnnotationThreadCreateSchema = driveLinkAnnotationBaseSchema.extend({
  target: driveLinkAnnotationTargetSchema,
  body: z.string().trim().min(1).max(DRIVE_ANNOTATION_COMMENT_MAX_LENGTH),
  idempotencyKey: z.string().min(8).max(128),
}).strict()
const driveOwnerAnnotationThreadCreateByQuoteSchema = z.object({
  target: driveLinkAnnotationTargetSchema,
  body: z.string().trim().min(1).max(DRIVE_ANNOTATION_COMMENT_MAX_LENGTH),
  idempotencyKey: z.string().min(8).max(128),
}).strict()
const driveLinkAnnotationCommentCreateSchema = driveLinkAnnotationBaseSchema.extend({
  threadId: z.string().min(1),
  parentCommentId: z.string().min(1).nullable().optional(),
  body: z.string().trim().min(1).max(DRIVE_ANNOTATION_COMMENT_MAX_LENGTH),
}).strict()
const driveLinkAnnotationCommentUpdateSchema = driveLinkAnnotationBaseSchema.extend({
  commentId: z.string().min(1),
  body: z.string().trim().min(1).max(DRIVE_ANNOTATION_COMMENT_MAX_LENGTH),
}).strict()
const driveLinkAnnotationCommentDeleteSchema = driveLinkAnnotationBaseSchema.extend({
  commentId: z.string().min(1),
}).strict()
const driveLinkAnnotationThreadDeleteSchema = driveLinkAnnotationBaseSchema.extend({
  threadId: z.string().min(1),
}).strict()
const driveLinkAnnotationThreadStatusUpdateSchema = driveLinkAnnotationThreadDeleteSchema.extend({
  status: z.enum(["open", "resolved"]),
}).strict()
const driveBrowsingHistoryQuerySchema = z.object({
  query: z.string().max(500).refine((value) => !value.includes("\0")).optional(),
  kind: z.enum(["web", "document", "folder", "other"]).optional(),
  cursor: z.string().min(1).max(1024).optional(),
  limit: z.union([z.number(), z.string().regex(/^\d+$/u).transform(Number)]).pipe(z.number().int().positive()).optional(),
}).strict()
const driveBrowsingHistoryVisitSchema = z.object({ visitId: z.string().uuid() }).strict()
const driveBrowsingHistorySiteVisitSchema = driveBrowsingHistoryVisitSchema.extend({ relativePath: z.string().max(4096) }).strict()
const driveMessageBodySchema = z.object({ body: z.string() }).strict()
const driveMessageReplySchema = driveMessageBodySchema.extend({ parentCommentId: z.string().min(1).nullable().optional() }).strict()
const driveMessageAgentTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("owned"), itemId: z.string().min(1) }).strict(),
  z.object({
    kind: z.literal("share"), url: z.string().url(), password: z.string().min(1).max(256).optional(),
    itemId: z.string().min(1).optional(), path: z.string().min(1).max(1024).optional(),
  }).strict(),
])
const driveMessageAgentBaseSchema = z.object({ target: driveMessageAgentTargetSchema }).strict()
const driveMessageAgentCreateSchema = driveMessageAgentBaseSchema.extend({ body: z.string() }).strict()
const driveMessageAgentUpdateSchema = driveMessageAgentCreateSchema.extend({ messageId: z.string().min(1) }).strict()
const driveMessageAgentDeleteSchema = driveMessageAgentBaseSchema.extend({ messageId: z.string().min(1) }).strict()
const driveMessageAgentReplySchema = driveMessageAgentUpdateSchema.extend({ parentCommentId: z.string().min(1).nullable().optional() }).strict()
const driveMessageAgentCommentUpdateSchema = driveMessageAgentCreateSchema.extend({ commentId: z.string().min(1) }).strict()
const driveMessageAgentCommentDeleteSchema = driveMessageAgentBaseSchema.extend({ commentId: z.string().min(1) }).strict()
const driveFileVersionSourceSchema = z.enum(["upload", "online_edit", "collaboration", "restore"])
const driveChangeHistoryVersionsSchema = z.object({
  target: driveMessageAgentTargetSchema.optional(),
  itemId: z.string().min(1).optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  source: driveFileVersionSourceSchema.optional(),
  createdAfter: z.string().min(1).max(64).optional(),
  createdBefore: z.string().min(1).max(64).optional(),
}).strict()
const driveChangeHistoryDiffSchema = z.object({
  target: driveMessageAgentTargetSchema.optional(),
  itemId: z.string().min(1).optional(),
  versionId: z.string().min(1).max(128).optional(),
  baseVersionId: z.string().min(1).max(128).optional(),
  targetVersionId: z.string().min(1).max(128).optional(),
  recentCount: z.number().int().min(1).max(10).optional(),
  source: driveFileVersionSourceSchema.optional(),
  createdAfter: z.string().min(1).max(64).optional(),
  createdBefore: z.string().min(1).max(64).optional(),
  contextLines: z.number().int().min(0).max(10).optional(),
  summaryOnly: z.boolean().optional(),
  hunkOffset: z.number().int().min(0).optional(),
  hunkLimit: z.number().int().min(1).max(50).optional(),
  maxBytes: z.number().int().min(512).max(128 * 1024).optional(),
}).strict()
const driveAccessSettingsSchema = z.object({
  passwordEnabled: z.boolean().optional(),
  expiresIn: z.enum(["3d", "7d", "30d", "1y", "forever"]).optional(),
  accessMode: z.enum(["link_read", "link_edit", "specified_users_edit"]).optional(),
  editorEmails: z.array(z.string().trim().min(1).max(320)).max(100).optional(),
}).strict()
const driveSiteCreateSchema = z.object({
  sourceFolderItemId: z.string().min(1),
  name: z.string().min(1).max(255),
  entryPath: z.string().min(1).max(1024).nullable().optional(),
  accessMode: z.enum(["public", "password"]).optional(),
  password: z.string().min(1).max(256).nullable().optional(),
  expiresIn: z.enum(["3d", "7d", "30d", "1y", "forever"]).optional(),
}).strict()
const driveSiteAccessUpdateSchema = z.object({
  accessMode: z.enum(["public", "password"]),
  password: z.string().min(1).max(256).nullable().optional(),
  expiresIn: z.enum(["3d", "7d", "30d", "1y", "forever"]),
}).strict()
const driveSiteRepublishSchema = z.object({
  entryPath: z.string().min(1).max(1024).nullable().optional(),
}).strict()
const adminSortFields = ["createdAt", "updatedAt", "name", "size", "storageStatus"] as const
const adminPublicAssetSortFields = ["createdAt", "updatedAt", "name", "size", "lifecycleStatus", "lastAccessedAt"] as const
const adminPublicAssetAccessLogSortFields = ["accessedAt", "statusCode", "method", "bytes"] as const
const adminPublicAssetRevisionSortFields = ["replacedAt", "createdAt", "name", "size"] as const
const adminDocumentImageSortFields = ["createdAt", "updatedAt", "originalName", "size", "status"] as const
const adminDocumentImageStatuses = new Set(["temporary", "active", "quarantined", "delete_pending"])
type AuditRecordInput = Parameters<AuditLogService["record"]>[0]

@UseGuards(UserAuthGuard)
@Controller("/api/drive")
export class DriveUserController {
  constructor(
    private readonly drive: DriveService,
    @Optional() private readonly publicAssets?: DrivePublicAssetService,
    @Optional() private readonly annotations?: DriveAnnotationService,
    @Optional() private readonly sites?: DriveSiteService,
    @Optional() private readonly changes?: DriveChangeLogService,
    @Optional() private readonly pdfExports?: DriveMarkdownPdfExportService,
    @Optional() private readonly messages?: DriveMessageService,
    @Optional() private readonly browsingHistory?: DriveBrowsingHistoryService,
  ) {}

  @Get("/browsing-history")
  @Header("Cache-Control", "no-store")
  listBrowsingHistory(
    @Query() query: Record<string, unknown>,
    @Req() request: AuthenticatedUserRequest,
    @Headers("x-synapse-drive-history-time-zone") timeZone?: string,
  ) {
    return requireBrowsingHistoryService(this.browsingHistory).list(request.user!.id,
      parseBody(driveBrowsingHistoryQuerySchema, query, "浏览历史查询条件无效。"), timeZone)
  }

  @Delete("/browsing-history")
  @Header("Cache-Control", "no-store")
  clearBrowsingHistory(@Req() request: AuthenticatedUserRequest) {
    return requireBrowsingHistoryService(this.browsingHistory).clear(request.user!.id)
  }

  @Get("/browser/owner/items/:itemId/messages")
  @Header("Cache-Control", "no-store")
  listOwnerMessages(@Param("itemId") itemId: string, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).list({ kind: "owned", itemId }, request.user!.id)
  }

  @Post("/browser/owner/items/:itemId/messages/images/uploads/prepare")
  @Throttle(documentImageUploadThrottle)
  prepareOwnerMessageImageUpload(@Param("itemId") itemId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).prepareImageUpload({ kind: "owned", itemId }, request.user!.id,
      parseBody(documentImagePrepareUploadSchema, body, "图片上传请求无效。"))
  }

  @Post("/browser/owner/items/:itemId/messages/images/uploads/:sessionId/complete")
  @Throttle(documentImageUploadThrottle)
  completeOwnerMessageImageUpload(@Param("itemId") itemId: string, @Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).completeImageUpload({ kind: "owned", itemId }, request.user!.id, sessionId)
  }

  @Post("/browser/owner/items/:itemId/messages/images/uploads/:sessionId/cancel")
  @Throttle(documentImageUploadThrottle)
  cancelOwnerMessageImageUpload(@Param("itemId") itemId: string, @Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).cancelImageUpload({ kind: "owned", itemId }, request.user!.id, sessionId)
  }

  @Post("/browser/owner/items/:itemId/messages")
  createOwnerMessage(@Param("itemId") itemId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).create({ kind: "owned", itemId }, request.user!.id, parseMessageBody(body), request.ip)
  }

  @Patch("/browser/owner/items/:itemId/messages/:messageId")
  updateOwnerMessage(@Param("itemId") itemId: string, @Param("messageId") messageId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).update({ kind: "owned", itemId }, request.user!.id, messageId, parseMessageBody(body), request.ip)
  }

  @Delete("/browser/owner/items/:itemId/messages/:messageId")
  deleteOwnerMessage(@Param("itemId") itemId: string, @Param("messageId") messageId: string, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).delete({ kind: "owned", itemId }, request.user!.id, messageId, request.ip)
  }

  @Post("/browser/owner/items/:itemId/messages/:messageId/comments")
  replyOwnerMessage(@Param("itemId") itemId: string, @Param("messageId") messageId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(driveMessageReplySchema, body, "回复请求无效。")
    return requireDriveMessageService(this.messages).createComment({ kind: "owned", itemId }, request.user!.id, messageId, parsed.parentCommentId ?? null, parseDriveMessageBody(parsed.body), request.ip)
  }

  @Patch("/browser/owner/items/:itemId/messages/comments/:commentId")
  updateOwnerMessageComment(@Param("itemId") itemId: string, @Param("commentId") commentId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).updateComment({ kind: "owned", itemId }, request.user!.id, commentId, parseMessageBody(body), request.ip)
  }

  @Delete("/browser/owner/items/:itemId/messages/comments/:commentId")
  deleteOwnerMessageComment(@Param("itemId") itemId: string, @Param("commentId") commentId: string, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).deleteComment({ kind: "owned", itemId }, request.user!.id, commentId, request.ip)
  }

  @Get("/public-assets")
  listPublicAssets(
    @Query("offset") offset: string | undefined,
    @Query("limit") limit: string | undefined,
    @Query("search") search: string | undefined,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requirePublicAssetService(this.publicAssets).listAssets(request.user!.id, resolveRequestPublicAppUrl(request), {
      offset: parseOptionalNonNegativeInteger(offset, "offset"),
      limit: parseOptionalNonNegativeInteger(limit, "limit"),
      search: parseOptionalSearch(search),
    })
  }

  @Get("/public-assets/:assetId")
  getPublicAsset(@Param("assetId") assetId: string, @Req() request: AuthenticatedUserRequest) {
    return requirePublicAssetService(this.publicAssets).getAsset(request.user!.id, assetId, resolveRequestPublicAppUrl(request))
  }

  @Post("/public-assets/uploads/prepare")
  @Throttle(driveUploadThrottle)
  preparePublicAssetUpload(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(publicAssetPrepareUploadSchema, body, "上传请求无效。")
    return requirePublicAssetService(this.publicAssets).prepareUpload(request.user!.id, {
      name: parsed.name,
      size: parsed.size,
      mimeType: parsed.mimeType ?? null,
      publicAppUrl: resolveRequestPublicAppUrl(request),
    })
  }

  @Post("/public-assets/uploads/:sessionId/complete")
  @Throttle(driveUploadThrottle)
  completePublicAssetUpload(@Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return requirePublicAssetService(this.publicAssets).completeUpload(request.user!.id, sessionId, {
      ...driveAuditContext(request),
      publicAppUrl: resolveRequestPublicAppUrl(request),
    })
  }

  @Post("/public-assets/uploads/:sessionId/cancel")
  @Throttle(driveUploadThrottle)
  cancelPublicAssetUpload(@Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return requirePublicAssetService(this.publicAssets).cancelUpload(request.user!.id, sessionId, driveAuditContext(request))
  }

  @Post("/public-assets/:assetId/replace/prepare")
  @Throttle(driveUploadThrottle)
  preparePublicAssetReplace(@Param("assetId") assetId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(publicAssetPrepareUploadSchema, body, "上传请求无效。")
    return requirePublicAssetService(this.publicAssets).prepareReplace(request.user!.id, assetId, {
      name: parsed.name,
      size: parsed.size,
      mimeType: parsed.mimeType ?? null,
      publicAppUrl: resolveRequestPublicAppUrl(request),
    })
  }

  @Post("/public-assets/:assetId/replace/:sessionId/complete")
  @Throttle(driveUploadThrottle)
  completePublicAssetReplace(@Param("assetId") assetId: string, @Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return requirePublicAssetService(this.publicAssets).completeReplace(request.user!.id, assetId, sessionId, {
      ...driveAuditContext(request),
      publicAppUrl: resolveRequestPublicAppUrl(request),
    })
  }

  @Post("/public-assets/:assetId/replace/:sessionId/cancel")
  @Throttle(driveUploadThrottle)
  cancelPublicAssetReplace(@Param("assetId") assetId: string, @Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return requirePublicAssetService(this.publicAssets).cancelReplace(request.user!.id, assetId, sessionId, driveAuditContext(request))
  }

  @Patch("/public-assets/:assetId")
  renamePublicAsset(@Param("assetId") assetId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(renameSchema, body, "重命名请求无效。")
    return requirePublicAssetService(this.publicAssets).renameAsset(request.user!.id, assetId, parsed.name, {
      ...driveAuditContext(request),
      publicAppUrl: resolveRequestPublicAppUrl(request),
    })
  }

  @Delete("/public-assets/:assetId")
  trashPublicAsset(@Param("assetId") assetId: string, @Req() request: AuthenticatedUserRequest) {
    return requirePublicAssetService(this.publicAssets).trashAsset(request.user!.id, assetId, {
      ...driveAuditContext(request),
      publicAppUrl: resolveRequestPublicAppUrl(request),
    })
  }

  @Post("/public-assets/:assetId/restore")
  restorePublicAsset(@Param("assetId") assetId: string, @Req() request: AuthenticatedUserRequest) {
    return requirePublicAssetService(this.publicAssets).restoreAsset(request.user!.id, assetId, {
      ...driveAuditContext(request),
      publicAppUrl: resolveRequestPublicAppUrl(request),
    })
  }

  @Get("/public-assets/:assetId/download")
  async downloadPublicAsset(@Param("assetId") assetId: string, @Req() request: AuthenticatedUserRequest, @Res() response: Response) {
    const download = await requirePublicAssetService(this.publicAssets).openAssetDownload(request.user!.id, assetId)
    await sendDriveFileDownload(response, download)
  }

  @Get("/sites/preflight")
  preflightSite(@Query("sourceFolderItemId") sourceFolderItemId: string | undefined, @Req() request: AuthenticatedUserRequest) {
    if (!sourceFolderItemId) throw new BadRequestException("sourceFolderItemId 不能为空。")
    return requireDriveSiteService(this.sites).preflightSite(request.user!.id, sourceFolderItemId)
  }

  @Post("/sites")
  createSite(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(driveSiteCreateSchema, body, "站点发布请求无效。")
    return requireDriveSiteService(this.sites).createSite(request.user!.id, resolveRequestPublicAppUrl(request), parsed, driveAuditContext(request))
  }

  @Get("/sites")
  listSites(@Query() query: Record<string, unknown>, @Req() request: AuthenticatedUserRequest) {
    return requireDriveSiteService(this.sites).listSites(
      request.user!.id,
      resolveRequestPublicAppUrl(request),
      parseDriveSiteListQuery(query),
    )
  }

  @Patch("/sites/:siteId/access")
  updateSiteAccess(@Param("siteId") siteId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(driveSiteAccessUpdateSchema, body, "站点访问设置无效。")
    return requireDriveSiteService(this.sites).updateSiteAccess(request.user!.id, siteId, resolveRequestPublicAppUrl(request), parsed, driveAuditContext(request))
  }

  @Post("/sites/:siteId/disable")
  disableSite(@Param("siteId") siteId: string, @Req() request: AuthenticatedUserRequest) {
    return requireDriveSiteService(this.sites).disableSite(request.user!.id, siteId, resolveRequestPublicAppUrl(request), driveAuditContext(request))
  }

  @Post("/sites/:siteId/enable")
  enableSite(@Param("siteId") siteId: string, @Req() request: AuthenticatedUserRequest) {
    return requireDriveSiteService(this.sites).enableSite(request.user!.id, siteId, resolveRequestPublicAppUrl(request), driveAuditContext(request))
  }

  @Post("/sites/:siteId/republish")
  republishSite(@Param("siteId") siteId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(driveSiteRepublishSchema, body, "站点重新发布请求无效。")
    return requireDriveSiteService(this.sites).republishSite(request.user!.id, siteId, resolveRequestPublicAppUrl(request), parsed, driveAuditContext(request))
  }

  @Delete("/sites/:siteId")
  deleteSite(@Param("siteId") siteId: string, @Req() request: AuthenticatedUserRequest) {
    return requireDriveSiteService(this.sites).deleteSite(request.user!.id, siteId, driveAuditContext(request))
  }

  @Get("/changes")
  listChanges(
    @Query("cursor") cursor: string | undefined,
    @Query("limit") limit: string | undefined,
    @Query("rootItemId") rootItemId: string | undefined,
    @Query("rootPathHint") rootPathHint: string | undefined,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveChangeLog(this.changes).list(request.user!.id, {
      cursor: cursor ?? null,
      limit: parseOptionalPositiveInteger(limit, "limit"),
      rootItemId: rootItemId ?? null,
      rootPathHint: rootPathHint ?? null,
    })
  }

  @Post("/items/batch")
  getItemsBatch(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const input = parseBody(z.object({ itemIds: z.array(z.string().min(1).max(128)).min(1).max(DRIVE_ITEM_BATCH_LIMIT) }).strict(), body, "批量条目请求无效。")
    return this.drive.getItemsBatch(request.user!.id, input.itemIds)
  }

  @Post("/changes/batch")
  listChangesBatch(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const input = parseBody(z.object({ requests: z.array(z.object({
      requestId: z.string().min(1).max(128), rootItemId: z.string().min(1).max(128),
      cursor: z.string().max(128).nullable().optional(), rootPathHint: z.string().max(4096).nullable().optional(), limit: z.number().optional(),
    }).strict()).min(1).max(DRIVE_CHANGE_BATCH_LIMIT) }).strict(), body, "批量变更请求无效。")
    return requireDriveChangeLog(this.changes).listBatch(request.user!.id, input.requests)
  }

  @Get("/items")
  listItems(
    @Query("parentId") parentId: string | undefined,
    @Query("offset") offset: string | undefined,
    @Query("limit") limit: string | undefined,
    @Req() request: AuthenticatedUserRequest,
  ) {
    const parsedOffset = parseOptionalNonNegativeInteger(offset, "offset")
    const parsedLimit = parseOptionalNonNegativeInteger(limit, "limit")
    if (parsedOffset !== undefined || parsedLimit !== undefined) {
      return this.drive.listItemsPage(request.user!.id, parentId ?? null, {
        offset: parsedOffset,
        limit: parsedLimit,
      })
    }
    return this.drive.listItems(request.user!.id, parentId ?? null)
  }

  @Get("/items/tree")
  listItemTree(
    @Query() query: Record<string, unknown>,
    @Req() request: AuthenticatedUserRequest,
  ) {
    let filters
    try { filters = parseDriveSearchFilters(query) } catch (cause) { throw new BadRequestException(cause instanceof Error ? cause.message : "搜索条件无效。") }
    if (query.parentId !== undefined && typeof query.parentId !== "string") throw new BadRequestException("目录无效。")
    if (query.offset !== undefined && typeof query.offset !== "string" || query.limit !== undefined && typeof query.limit !== "string") throw new BadRequestException("分页参数无效。")
    return this.drive.listItemTree(request.user!.id, {
      ...filters,
      parentId: (query.parentId as string | undefined) ?? null,
      offset: parseOptionalNonNegativeInteger(query.offset as string | undefined, "offset"),
      limit: parseOptionalNonNegativeInteger(query.limit as string | undefined, "limit"),
    })
  }

  @Get("/items/:id")
  @Throttle(driveItemReadThrottle)
  getItem(@Param("id") id: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.getItem(request.user!.id, id)
  }

  @Post("/browser/owner/items/:itemId/document-images/uploads/prepare")
  @Throttle(documentImageUploadThrottle)
  prepareOwnerDocumentImageUpload(@Param("itemId") itemId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return this.drive.prepareOwnerDocumentImageUpload(
      request.user!.id,
      itemId,
      parseBody(documentImagePrepareUploadSchema, body, "图片上传请求无效。"),
    )
  }

  @Post("/browser/owner/items/:itemId/document-images/uploads/:sessionId/complete")
  @Throttle(documentImageUploadThrottle)
  completeOwnerDocumentImageUpload(@Param("itemId") itemId: string, @Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.completeOwnerDocumentImageUpload(request.user!.id, itemId, sessionId)
  }

  @Post("/browser/owner/items/:itemId/document-images/uploads/:sessionId/cancel")
  @Throttle(documentImageUploadThrottle)
  cancelOwnerDocumentImageUpload(@Param("itemId") itemId: string, @Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.cancelOwnerDocumentImageUpload(request.user!.id, itemId, sessionId)
  }

  @Get("/items/:id/versions")
  @Throttle(driveItemReadThrottle)
  listFileVersions(
    @Param("id") id: string,
    @Query("offset") offset: string | undefined,
    @Query("limit") limit: string | undefined,
    @Query("source") source: string | undefined,
    @Query("createdAfter") createdAfter: string | undefined,
    @Query("createdBefore") createdBefore: string | undefined,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return this.drive.listFileVersions(request.user!.id, id, {
      offset: parseOptionalNonNegativeInteger(offset, "offset"),
      limit: parseOptionalNonNegativeInteger(limit, "limit"),
      ...parseOptionalVersionFilterQuery(source, createdAfter, createdBefore),
    })
  }

  @Get("/items/:id/versions/:versionId/content")
  @Throttle(driveItemReadThrottle)
  @Header("Cache-Control", "private, max-age=3600, immutable")
  getFileVersionContent(
    @Param("id") id: string,
    @Param("versionId") versionId: string,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return this.drive.getFileVersionContent(request.user!.id, id, versionId)
  }

  @Get("/items/:id/versions/:versionId/download")
  @Throttle(driveItemReadThrottle)
  async downloadFileVersion(
    @Param("id") id: string,
    @Param("versionId") versionId: string,
    @Req() request: AuthenticatedUserRequest,
    @Res() response: Response,
  ) {
    const download = await this.drive.openFileVersionDownload(request.user!.id, id, versionId)
    await this.sendFileVersionDownloadWithAudit(response, download, {
      userId: request.user!.id,
      itemId: id,
      versionId,
      ipAddress: request.ip ?? "system",
    })
  }

  @Post("/items/:id/versions/:versionId/restore")
  restoreFileVersion(@Param("id") id: string, @Param("versionId") versionId: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.restoreFileVersion(request.user!.id, id, versionId, driveAuditContext(request))
  }

  @Delete("/items/:id/versions/:versionId")
  deleteFileVersion(@Param("id") id: string, @Param("versionId") versionId: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.deleteFileVersion(request.user!.id, id, versionId, driveAuditContext(request))
  }

  @Post("/uploads/prepare")
  @Throttle(driveUploadThrottle)
  prepareUpload(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(prepareUploadSchema, body, "上传请求无效。")
    return this.drive.prepareUpload(request.user!.id, {
      parentId: parsed.parentId ?? null,
      name: parsed.name,
      size: parsed.size,
      mimeType: parsed.mimeType ?? null,
      expectedItemId: parsed.expectedItemId ?? null,
      expectedVersionId: parsed.expectedVersionId ?? null,
      createOnly: parsed.createOnly,
      publicAppUrl: resolveRequestPublicAppUrl(request),
    })
  }

  @Post("/uploads/folder/prepare")
  @Throttle(driveUploadThrottle)
  prepareFolderUpload(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(prepareFolderUploadSchema, body, "文件夹上传请求无效。")
    return this.drive.prepareFolderUpload(request.user!.id, {
      parentId: parsed.parentId ?? null,
      folderName: parsed.folderName,
      expectedRootItemId: parsed.expectedRootItemId,
      createRootOnly: parsed.createRootOnly,
      directories: parsed.directories ?? [],
      files: parsed.files.map((file) => ({
        expectedItemId: file.expectedItemId,
        expectedVersionId: file.expectedVersionId,
        createOnly: file.createOnly,
        relativePath: file.relativePath,
        size: file.size,
        mimeType: file.mimeType ?? null,
      })),
      publicAppUrl: resolveRequestPublicAppUrl(request),
    }, driveAuditContext(request))
  }

  @Post("/uploads/:sessionId/complete")
  @Throttle(driveUploadThrottle)
  completeUpload(@Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.completeUpload(request.user!.id, sessionId, driveAuditContext(request))
  }

  @Post("/uploads/:sessionId/cancel")
  @Throttle(driveUploadThrottle)
  cancelUpload(@Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.cancelUpload(request.user!.id, sessionId, driveAuditContext(request))
  }

  @Post("/folders")
  createFolder(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(folderSchema, body, "文件夹请求无效。")
    return this.drive.createFolder(request.user!.id, { parentId: parsed.parentId ?? null, name: parsed.name }, driveAuditContext(request))
  }

  @Patch("/items/:id")
  updateItem(@Param("id") id: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    if (isRecord(body) && "name" in body) {
      const parsed = parseBody(renameSchema, body, "重命名请求无效。")
      return this.drive.renameItem(request.user!.id, id, parsed.name, driveAuditContext(request))
    }
    const parsed = parseBody(moveSchema, body, "移动请求无效。")
    return this.drive.moveItem(request.user!.id, id, parsed.parentId, driveAuditContext(request))
  }

  @Delete("/items/:id")
  deleteItem(@Param("id") id: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const guards = parseBody(z.object({ expectedVersionId: z.string().min(1).optional(), expectedUpdatedAt: z.string().datetime().optional(), expectedEmpty: z.boolean().optional() }).strict(), body ?? {}, "删除预览已失效。")
    return Object.keys(guards).length
      ? this.drive.deleteItem(request.user!.id, id, request.user!.id, request.ip, guards)
      : this.drive.deleteItem(request.user!.id, id, request.user!.id, request.ip)
  }

  /**
   * Deletes an item and its stored bytes, with no way back.
   *
   * Distinct from `DELETE /items/:id`, which only moves the item to the trash and
   * leaves the object in the bucket. This is the only route that reclaims storage,
   * and the only one a relayed upload's leftover can be cleaned up with.
   */
  @Delete("/items/:id/permanent")
  permanentlyDeleteItem(@Param("id") id: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.permanentlyDeleteItem(request.user!.id, id, request.user!.id, request.ip)
  }

  @Get("/trash")
  listTrash(
    @Query("offset") offset: string | undefined,
    @Query("limit") limit: string | undefined,
    @Query("search") search: string | undefined,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return this.drive.listTrash(request.user!.id, {
      offset: parseOptionalNonNegativeInteger(offset, "offset"),
      limit: parseOptionalNonNegativeInteger(limit, "limit"),
      search: parseOptionalSearch(search),
    })
  }

  @Post("/items/:id/restore")
  restoreItem(@Param("id") id: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.restoreItem(request.user!.id, id, request.user!.id, request.ip)
  }

  @Delete("/trash/:id")
  hideTrashItem(@Param("id") id: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.hideTrashedItem(request.user!.id, id, request.user!.id, request.ip)
  }

  @Post("/items/:id/share")
  createShare(@Param("id") id: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return this.drive.createShare(request.user!.id, id, resolveRequestPublicAppUrl(request), parseAccessSettings(body), driveAuditContext(request))
  }

  @Delete("/shares/:id")
  disableShare(@Param("id") id: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.disableShare(request.user!.id, id, driveAuditContext(request))
  }

  @Get("/shares/:id")
  getShare(@Param("id") id: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.getShare(request.user!.id, id, resolveRequestPublicAppUrl(request))
  }

  @Get("/shares")
  listShares(
    @Query("offset") offset: string | undefined,
    @Query("limit") limit: string | undefined,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return this.drive.listShares(
      request.user!.id,
      resolveRequestPublicAppUrl(request),
      parseDrivePublicLinksPageQuery(offset, limit),
    )
  }

  @Get("/usage")
  getUsage(@Req() request: AuthenticatedUserRequest) {
    return this.drive.getUsage(request.user!.id)
  }

  @Get("/stats")
  getStats(@Req() request: AuthenticatedUserRequest) {
    return this.drive.getStats(request.user!.id)
  }

  @Post("/folders/ensure-path")
  ensureFolderPath(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(folderPathEnsureSchema, body, "文件夹路径无效。")
    return this.drive.ensureFolderPath(request.user!.id, {
      parentId: parsed.parentId ?? null,
      segments: parsed.segments,
    }, driveAuditContext(request))
  }

  @Post("/reorganizations/preview")
  previewReorganization(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(reorganizationPreviewSchema, body, "整理计划无效。")
    return this.drive.previewReorganization(request.user!.id, parsed)
  }

  @Post("/reorganizations/apply")
  applyReorganization(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(reorganizationApplySchema, body, "整理计划无效。")
    return this.drive.applyReorganization(request.user!.id, parsed, driveAuditContext(request))
  }

  @Get("/browser/owner/root")
  getOwnerConsoleRootSnapshot(
    @Query("childrenOffset") childrenOffset: string | undefined,
    @Query("childrenLimit") childrenLimit: string | undefined,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return this.drive.getOwnerConsoleRootBrowserSnapshot(
      request.user!.id,
      parseDriveBrowserChildrenPageQuery(childrenOffset, childrenLimit),
    )
  }

  @Get("/browser/owner/items/:itemId")
  getOwnerItemSnapshot(
    @Param("itemId") itemId: string,
    @Query("surface") surface: string | undefined,
    @Query("childrenOffset") childrenOffset: string | undefined,
    @Query("childrenLimit") childrenLimit: string | undefined,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return this.drive.getOwnerBrowserSnapshot({
      userId: request.user!.id,
      itemId,
      surface: parseBrowserSurface(surface),
      childrenPage: parseDriveBrowserChildrenPageQuery(childrenOffset, childrenLimit),
    })
  }

  @Post("/browser/owner/items/:itemId/exports/pdf")
  async exportOwnerItemPdf(
    @Param("itemId") itemId: string,
    @Req() request: AuthenticatedUserRequest,
    @Res() response: Response,
  ): Promise<void> {
    const exporter = requireDrivePdfExportService(this.pdfExports)
    await runDrivePdfExport(request, response, (signal) => exporter.export({
      signal,
      rateLimitKey: `user:${request.user!.id}`,
      resolveSource: (deadlineSignal) => this.drive.resolveOwnerMarkdownPdfSource({
        userId: request.user!.id,
        itemId,
        maxBytes: DRIVE_PDF_SOURCE_MAX_BYTES,
        maxImages: DRIVE_PDF_MAX_IMAGES,
        signal: deadlineSignal,
      }),
    }))
  }

  @Get("/browser/owner/items/:itemId/annotations")
  @Header("Cache-Control", "no-store")
  listOwnerAnnotations(@Param("itemId") itemId: string, @Req() request: AuthenticatedUserRequest) {
    return requireDriveAnnotationService(this.annotations).listOwnerAnnotations(request.user!.id, itemId)
  }

  @Post("/browser/owner/items/:itemId/annotations")
  createOwnerAnnotation(
    @Param("itemId") itemId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).createOwnerAnnotation(
      request.user!.id,
      itemId,
      parseDriveAnnotationCreateBody(body),
      driveAuditContext(request),
    )
  }

  @Post("/browser/owner/items/:itemId/annotations/by-quote")
  createOwnerAnnotationByQuote(
    @Param("itemId") itemId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).createOwnerAnnotationByQuote({
      userId: request.user!.id,
      itemId,
      ...parseBody(driveOwnerAnnotationThreadCreateByQuoteSchema, body, "新建评论请求无效。"),
      auditContext: driveAuditContext(request),
    })
  }

  @Post("/browser/owner/items/:itemId/annotations/:threadId/comments")
  replyOwnerAnnotation(
    @Param("itemId") itemId: string,
    @Param("threadId") threadId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).replyOwnerAnnotation(
      request.user!.id,
      itemId,
      threadId,
      parseDriveAnnotationReplyBody(body),
      driveAuditContext(request),
    )
  }

  @Patch("/browser/owner/items/:itemId/annotations/comments/:commentId")
  updateOwnerAnnotationComment(
    @Param("itemId") itemId: string,
    @Param("commentId") commentId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).updateOwnerComment(
      request.user!.id,
      itemId,
      commentId,
      parseDriveAnnotationCommentUpdateBody(body),
      driveAuditContext(request),
    )
  }

  @Delete("/browser/owner/items/:itemId/annotations/comments/:commentId")
  deleteOwnerAnnotationComment(
    @Param("itemId") itemId: string,
    @Param("commentId") commentId: string,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).deleteOwnerComment(request.user!.id, itemId, commentId, driveAuditContext(request))
  }

  @Patch("/browser/owner/items/:itemId/annotations/:threadId/status")
  updateOwnerAnnotationThreadStatus(
    @Param("itemId") itemId: string,
    @Param("threadId") threadId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).updateOwnerThreadStatus(
      request.user!.id, itemId, threadId, parseDriveAnnotationThreadStatusUpdateBody(body).status, driveAuditContext(request),
    )
  }

  @Delete("/browser/owner/items/:itemId/annotations/:threadId")
  deleteOwnerAnnotationThread(
    @Param("itemId") itemId: string,
    @Param("threadId") threadId: string,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).deleteOwnerThread(request.user!.id, itemId, threadId, driveAuditContext(request))
  }

  @Patch("/browser/owner/items/:itemId/content")
  updateOwnerItemContent(
    @Param("itemId") itemId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    const parsed = parseBody(driveFileTextUpdateSchema, body, "保存请求无效。")
    return this.drive.updateOwnerFileText(request.user!.id, itemId, parsed, driveAuditContext(request))
  }

  @Get("/browser/owner/items/:itemId/content/inspect")
  inspectOwnerItemContent(@Param("itemId") itemId: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.inspectOwnerFileContent(request.user!.id, itemId)
  }

  @Get("/browser/owner/items/:itemId/content/chunk")
  readOwnerItemContentChunk(
    @Param("itemId") itemId: string,
    @Query() query: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return this.drive.readOwnerFileContentChunk(request.user!.id, itemId, parseBody(driveFileChunkQuerySchema, query, "分段读取参数无效。"))
  }

  @Post("/browser/owner/items/:itemId/content/patch")
  patchOwnerItemContent(
    @Param("itemId") itemId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return this.drive.patchOwnerFileContent(request.user!.id, itemId, parseBody(driveFilePatchSchema, body, "文件补丁无效。"), driveAuditContext(request))
  }

  @Post("/browser/owner/items/:itemId/collaboration/checkpoint")
  checkpointOwnerCollaboration(
    @Param("itemId") itemId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return this.drive.checkpointOwnerCollaboration(
      request.user!.id,
      itemId,
      parseBody(collaborationCheckpointSchema, body, "保存版本请求无效。"),
    )
  }

  private async sendFileVersionDownloadWithAudit(
    response: Response,
    download: Parameters<typeof sendDriveFileDownload>[1],
    audit: {
      readonly userId: string
      readonly itemId: string
      readonly versionId: string
      readonly ipAddress: string
    },
  ): Promise<void> {
    try {
      await sendDriveFileDownload(response, download)
      await this.drive.recordFileVersionDownloadAudit(audit.userId, audit.itemId, audit.versionId, {
        fileName: download.fileName,
        size: download.size,
        contentType: download.contentType,
        status: "completed",
        auditContext: { ipAddress: audit.ipAddress },
      })
    } catch (error) {
      await this.drive.recordFileVersionDownloadAudit(audit.userId, audit.itemId, audit.versionId, {
        fileName: download.fileName,
        size: download.size,
        contentType: download.contentType,
        status: "failed",
        auditContext: { ipAddress: audit.ipAddress },
        error,
      })
      throw error
    }
  }
}

@UseGuards(AdminAuthGuard)
@Controller("/api/admin/drive")
export class DriveAdminController {
  private readonly logger = new Logger(DriveAdminController.name)

  constructor(
    private readonly drive: DriveService,
    @Optional() private readonly publicAssets?: DrivePublicAssetService,
    @Optional() private readonly auditLog?: AuditLogService,
    @Optional() private readonly hostedDocumentImages?: DriveDocumentHostedImageService,
  ) {}

  @Get("/items")
  async listItems(@Query() query: Record<string, unknown>, @Req() request?: AdminRequest) {
    const pagination = parsePagination(query, { allowedSortFields: adminSortFields })
    const filters = {
      userId: typeof query.userId === "string" ? query.userId : undefined,
      type: typeof query.type === "string" ? query.type : undefined,
      storageStatus: typeof query.storageStatus === "string" ? query.storageStatus : undefined,
      shared: typeof query.shared === "string" ? query.shared : undefined,
      search: typeof query.search === "string" ? query.search : undefined,
    }
    const result = await this.drive.listAdminItems({
      pagination,
      filters,
    })
    await this.recordAuditSafely({
      adminEmail: request?.admin?.email ?? "system",
      action: "admin.drive.items.list",
      targetType: "drive_item",
      targetId: "list",
      detail: {
        page: pagination.page,
        pageSize: pagination.pageSize,
        sortBy: pagination.sortBy,
        sortOrder: pagination.sortOrder,
        filters,
        count: result.data.length,
        total: result.total,
      },
      ipAddress: request?.ip ?? "system",
    })
    return result
  }

  @Delete("/items/:id")
  deleteItem(@Param("id") id: string, @Req() request: AdminRequest) {
    return this.drive.deleteItemAsAdmin(id, request.admin!.email, request.ip ?? "system")
  }

  @Get("/items/:id/download")
  async downloadItem(@Param("id") id: string, @Req() request: AdminRequest, @Res() response: Response) {
    const download = await this.drive.openAdminItemDownload(id)
    await this.sendAdminDownloadWithAudit(response, download, {
      adminEmail: request.admin!.email,
      action: "admin.drive.item.download",
      targetType: "drive_item",
      targetId: id,
      detail: { itemId: id, name: download.fileName },
      ipAddress: request.ip ?? "system",
    })
  }

  @Post("/items/:id/restore")
  restoreItem(@Param("id") id: string, @Req() request: AdminRequest) {
    return this.drive.restoreItemAsAdmin(id, request.admin!.email, request.ip ?? "system")
  }

  @Get("/storage-summary")
  async getStorageSummary(@Req() request: AdminRequest) {
    const result = await this.drive.getAdminStorageSummary()
    await this.recordAuditSafely({
      actor: auditActors.platformAdmin(request.admin!.sessionId),
      action: "admin.drive.storage_summary.get",
      targetType: "drive_storage_summary",
      targetId: "global",
      detail: {
        normalDriveCount: result.normalDrive.active.count
          + result.normalDrive.trashed.count
          + result.normalDrive.hidden.count,
        publicAssetCount: result.publicAssets.active.count
          + result.publicAssets.trashed.count
          + result.publicAssets.hidden.count,
        publicAssetRevisionCount: result.publicAssetRevisions.count,
        documentImageCount: result.documentImages?.count ?? 0,
      },
      ipAddress: request.ip ?? "system",
    })
    return result
  }

  @Get("/public-assets")
  async listPublicAssets(@Query() query: Record<string, unknown>, @Req() request: AdminRequest) {
    const pagination = parsePagination(query, { allowedSortFields: adminPublicAssetSortFields })
    const filters = {
      search: typeof query.search === "string" ? query.search : undefined,
      userId: typeof query.userId === "string" ? query.userId : undefined,
      lifecycleStatus: typeof query.lifecycleStatus === "string" ? query.lifecycleStatus : undefined,
    }
    const result = await requirePublicAssetService(this.publicAssets).listAdminAssets(resolveAdminPublicAppUrl(request), {
      pagination,
      ...filters,
    })
    await this.recordAuditSafely({
      adminEmail: request.admin!.email,
      action: "admin.drive.public_assets.list",
      targetType: "drive_public_asset",
      targetId: "list",
      detail: {
        page: pagination.page,
        pageSize: pagination.pageSize,
        sortBy: pagination.sortBy,
        sortOrder: pagination.sortOrder,
        filters,
        count: result.data.length,
        total: result.total,
      },
      ipAddress: request.ip ?? "system",
    })
    return result
  }

  @Get("/document-images")
  async listDocumentImages(@Query() query: Record<string, unknown>, @Req() request: AdminRequest) {
    const pagination = parsePagination(query, { allowedSortFields: adminDocumentImageSortFields })
    const status = typeof query.status === "string" && adminDocumentImageStatuses.has(query.status) ? query.status : undefined
    const result = await requireHostedDocumentImageService(this.hostedDocumentImages).listAdminImages({
      pagination,
      search: typeof query.search === "string" ? query.search.trim() || undefined : undefined,
      status,
    })
    await this.recordAuditSafely({
      actor: auditActors.platformAdmin(request.admin!.sessionId),
      action: "admin.drive.document_images.list",
      targetType: "drive_document_image",
      targetId: "list",
      detail: { count: result.data.length, total: result.total },
      ipAddress: request.ip ?? "system",
    })
    return result
  }

  @Get("/document-images/:imageId/open")
  async openDocumentImage(@Param("imageId") imageId: string, @Req() request: AdminRequest, @Res() response: Response) {
    const service = requireHostedDocumentImageService(this.hostedDocumentImages)
    const image = await service.resolveAdminImage(imageId)
    response.setHeader("Content-Type", image.mimeType)
    response.setHeader("Content-Disposition", inlineContentDisposition(image.name))
    response.setHeader("Content-Length", image.size.toString())
    response.setHeader("X-Content-Type-Options", "nosniff")
    const object = await service.openImage(image.storageKey)
    await pipeline(object.stream as Readable, response)
    await this.recordAuditSafely({
      adminEmail: request.admin!.email,
      action: "admin.drive.document_image.open",
      targetType: "drive_document_image",
      targetId: imageId,
      detail: { imageId },
      ipAddress: request.ip ?? "system",
    })
  }

  @Post("/document-images/:imageId/quarantine")
  async quarantineDocumentImage(@Param("imageId") imageId: string, @Req() request: AdminRequest) {
    const result = await requireHostedDocumentImageService(this.hostedDocumentImages).quarantineImage(imageId, request.admin!.email)
    await this.recordDocumentImageMutationAudit(request, "quarantine", imageId)
    return result
  }

  @Post("/document-images/:imageId/restore")
  async restoreDocumentImage(@Param("imageId") imageId: string, @Req() request: AdminRequest) {
    const result = await requireHostedDocumentImageService(this.hostedDocumentImages).restoreImage(imageId)
    await this.recordDocumentImageMutationAudit(request, "restore", imageId)
    return result
  }

  @Delete("/document-images/:imageId")
  async deleteDocumentImage(@Param("imageId") imageId: string, @Req() request: AdminRequest) {
    const result = await requireHostedDocumentImageService(this.hostedDocumentImages).deleteImage(imageId, request.admin!.email)
    await this.recordDocumentImageMutationAudit(request, "delete", imageId, { deletePending: result.deletePending ?? false })
    return result
  }

  @Get("/public-assets/:assetId")
  async getPublicAsset(@Param("assetId") assetId: string, @Req() request: AdminRequest) {
    const result = await requirePublicAssetService(this.publicAssets).getAdminAsset(
      assetId,
      resolveAdminPublicAppUrl(request),
    )
    await this.recordAuditSafely({
      adminEmail: request.admin!.email,
      action: "admin.drive.public_asset.get",
      targetType: "drive_public_asset",
      targetId: assetId,
      detail: { assetId },
      ipAddress: request.ip ?? "system",
    })
    return result
  }

  @Get("/public-assets/:assetId/access-logs")
  async listPublicAssetAccessLogs(@Param("assetId") assetId: string, @Query() query: Record<string, unknown>, @Req() request?: AdminRequest) {
    const pagination = parsePagination(
      { ...query, sortBy: typeof query.sortBy === "string" ? query.sortBy : "accessedAt" },
      { allowedSortFields: adminPublicAssetAccessLogSortFields },
    )
    const result = await requirePublicAssetService(this.publicAssets).listAdminAccessLogs(
      assetId,
      pagination,
    )
    await this.recordAuditSafely({
      adminEmail: request?.admin?.email ?? "system",
      action: "admin.drive.public_asset_access_logs.list",
      targetType: "drive_public_asset",
      targetId: assetId,
      detail: {
        assetId,
        page: pagination.page,
        pageSize: pagination.pageSize,
        sortBy: pagination.sortBy,
        sortOrder: pagination.sortOrder,
        count: result.data.length,
        total: result.total,
      },
      ipAddress: request?.ip ?? "system",
    })
    return result
  }

  @Get("/public-assets/:assetId/revisions")
  async listPublicAssetRevisions(@Param("assetId") assetId: string, @Query() query: Record<string, unknown>, @Req() request?: AdminRequest) {
    const pagination = parsePagination(query, { allowedSortFields: adminPublicAssetRevisionSortFields })
    const result = await requirePublicAssetService(this.publicAssets).listAdminRevisions(
      assetId,
      pagination,
    )
    await this.recordAuditSafely({
      adminEmail: request?.admin?.email ?? "system",
      action: "admin.drive.public_asset_revisions.list",
      targetType: "drive_public_asset",
      targetId: assetId,
      detail: {
        assetId,
        page: pagination.page,
        pageSize: pagination.pageSize,
        sortBy: pagination.sortBy,
        sortOrder: pagination.sortOrder,
        count: result.data.length,
        total: result.total,
      },
      ipAddress: request?.ip ?? "system",
    })
    return result
  }

  @Get("/public-assets/:assetId/revisions/:revisionId/download")
  async downloadPublicAssetRevision(
    @Param("assetId") assetId: string,
    @Param("revisionId") revisionId: string,
    @Req() request: AdminRequest,
    @Res() response: Response,
  ) {
    const download = await requirePublicAssetService(this.publicAssets).openAdminRevisionDownload(assetId, revisionId)
    await this.sendAdminDownloadWithAudit(response, download, {
      adminEmail: request.admin!.email,
      action: "admin.drive.public_asset_revision.download",
      targetType: "drive_public_asset_revision",
      targetId: revisionId,
      detail: { assetId, revisionId, name: download.fileName },
      ipAddress: request.ip ?? "system",
    })
  }

  private async sendAdminDownloadWithAudit(
    response: Response,
    download: Parameters<typeof sendDriveFileDownload>[1],
    audit: AuditRecordInput,
  ): Promise<void> {
    const detail = isRecord(audit.detail) ? audit.detail : {}
    try {
      await sendDriveFileDownload(response, download)
      await this.recordAuditSafely({
        ...audit,
        detail: { ...detail, status: "completed" },
      })
    } catch (error) {
      await this.recordAuditSafely({
        ...audit,
        detail: {
          ...detail,
          status: "failed",
          ...downloadTransferErrorMetadata(error),
        },
      })
      throw error
    }
  }

  private async recordAuditSafely(input: AuditRecordInput): Promise<void> {
    try {
      await this.auditLog?.record(input)
    } catch (error) {
      this.logger.warn({
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        errorName: error instanceof Error ? error.name : typeof error,
      }, "Failed to record drive admin audit log")
    }
  }

  private recordDocumentImageMutationAudit(
    request: AdminRequest,
    operation: "quarantine" | "restore" | "delete",
    imageId: string,
    detail: Record<string, unknown> = {},
  ): Promise<void> {
    return this.recordAuditSafely({
      adminEmail: request.admin!.email,
      action: `admin.drive.document_image.${operation}`,
      targetType: "drive_document_image",
      targetId: imageId,
      detail: { imageId, ...detail },
      ipAddress: request.ip ?? "system",
    })
  }
}

function downloadTransferErrorMetadata(error: unknown): { readonly errorName: string; readonly errorLength: number } {
  const message = error instanceof Error ? error.message : String(error)
  return {
    errorName: error instanceof Error ? error.name : typeof error,
    errorLength: message.length,
  }
}

function requireDrivePdfExportService(service?: DriveMarkdownPdfExportService): DriveMarkdownPdfExportService {
  if (!service) throw new Error("Drive Markdown PDF export service is unavailable.")
  return service
}

function sendDrivePdfExport(
  response: Response,
  result: { readonly bytes: Buffer; readonly fileName: string; readonly imageWarnings: number; readonly diagramWarnings: number },
): void {
  response.setHeader("Content-Type", "application/pdf")
  response.setHeader("Content-Disposition", attachmentContentDisposition(result.fileName))
  response.setHeader("Cache-Control", "private, no-store")
  response.setHeader("X-Content-Type-Options", "nosniff")
  response.setHeader("X-Synapse-Pdf-Image-Warnings", String(result.imageWarnings))
  response.setHeader("X-Synapse-Pdf-Diagram-Warnings", String(result.diagramWarnings))
  response.setHeader("Content-Length", String(result.bytes.length))
  response.status(HttpStatus.OK).send(result.bytes)
}

async function runDrivePdfExport(
  request: Request,
  response: Response,
  exportPdf: (signal: AbortSignal) => Promise<DriveMarkdownPdfExportResult>,
): Promise<void> {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const cancelClosedResponse = () => {
    if (!response.writableEnded) cancel()
  }
  request.once("aborted", cancel)
  response.once("close", cancelClosedResponse)
  if (request.aborted || response.destroyed) cancel()
  try {
    const result = await exportPdf(controller.signal)
    if (!response.destroyed) sendDrivePdfExport(response, result)
  } catch (error) {
    if (!(error instanceof DriveMarkdownPdfExportCancelledError)) throw error
  } finally {
    request.removeListener("aborted", cancel)
    response.removeListener("close", cancelClosedResponse)
  }
}

@Controller()
export class DrivePublicController {
  private readonly historyLogger = new Logger(DrivePublicController.name)
  constructor(
    private readonly drive: DriveService,
    @Inject("DriveStoragePort") private readonly storage: DriveStoragePort,
    @Optional() private readonly publicAssets?: DrivePublicAssetService,
    @Optional() private readonly userAuth?: UserAuthService,
    @Optional() private readonly annotations?: DriveAnnotationService,
    @Optional() private readonly sites?: DriveSiteService,
    @Optional() private readonly hostedDocumentImages?: DriveDocumentHostedImageService,
    @Optional() private readonly linkIntake?: DriveLinkIntakeService,
    @Optional() private readonly pdfExports?: DriveMarkdownPdfExportService,
    @Optional() private readonly messages?: DriveMessageService,
    @Optional() private readonly browsingHistory?: DriveBrowsingHistoryService,
  ) {}

  @Post(["/api/drive/browser/shares/:shareId/visits", "/api/drive/browser/shares/:shareId/items/:itemId/visits"])
  @Header("Cache-Control", "no-store")
  async recordShareVisit(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string | undefined,
    @Body() body: unknown,
    @Req() request: Request,
  ): Promise<{ readonly ok: true }> {
    const { visitId } = parseBody(driveBrowsingHistoryVisitSchema, body, "浏览访问事件无效。")
    this.assertHistoryVisitOrigin(request)
    const viewerId = await this.resolveBrowserUserId(request)
    if (viewerId) await requireBrowsingHistoryService(this.browsingHistory).recordShare(viewerId, visitId, {
      shareId, itemId, cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
    })
    return { ok: true }
  }

  @Post("/api/drive/browser/sites/:siteId/visits")
  @Header("Cache-Control", "no-store")
  async recordSiteVisit(@Param("siteId") siteId: string, @Body() body: unknown, @Req() request: Request): Promise<{ readonly ok: true }> {
    const { visitId, relativePath } = parseBody(driveBrowsingHistorySiteVisitSchema, body, "浏览访问事件无效。")
    this.assertHistoryVisitOrigin(request)
    const viewerId = await this.resolveBrowserUserId(request)
    if (!viewerId) return { ok: true }
    const access = await requireDriveSiteService(this.sites).resolvePublicSite(siteId, {
      cookie: readDriveAccessCookie(request, { kind: "site", publicId: siteId }) ?? null, relativePath,
    })
    if (access.status !== "ok") throw new NotFoundException("站点不可访问。")
    await requireBrowsingHistoryService(this.browsingHistory).recordSite(viewerId, visitId, siteId, access.asset.relativePath)
    return { ok: true }
  }

  private assertHistoryVisitOrigin(request: Request): void {
    const origin = readHeaderString(request.headers.origin)
    const expectedOrigin = new URL(resolveRequestPublicAppUrl(request)).origin
    if ((origin && origin !== expectedOrigin) || request.headers["sec-fetch-site"] === "cross-site"
      || (!origin && request.headers["sec-fetch-site"] !== "same-origin")) {
      throw new ForbiddenException("浏览访问事件来源无效。")
    }
  }

  private async resolveBrowserUserId(request: Request): Promise<string | null> {
    const token = readRequestCookie(request, userSessionCookieName)
    if (!token || !this.userAuth) return null
    return (await this.userAuth.verifyWebSession(token))?.userId ?? null
  }

  private async captureHistoryNavigation(request: Request, record: (history: DriveBrowsingHistoryService, viewerId: string, visitId: string) => Promise<void>): Promise<void> {
    if (!this.browsingHistory || !isDriveHistoryNavigation(request)) return
    try {
      const viewerId = await this.resolveBrowserUserId(request)
      if (viewerId) await record(this.browsingHistory, viewerId, randomUUID())
    } catch (error) {
      this.historyLogger.warn({ message: "Drive browsing history capture failed", errorName: error instanceof Error ? error.name : "UnknownError" })
    }
  }

  private captureShareNavigation(request: Request, input: { readonly shareId: string; readonly itemId?: string }): Promise<void> {
    return this.captureHistoryNavigation(request, (history, viewerId, visitId) => history.recordShare(viewerId, visitId, {
      ...input, cookie: readDriveAccessCookie(request, { kind: "share", publicId: input.shareId }),
    }))
  }

  @Get(["/api/drive/browser/shares/:shareId/messages", "/api/drive/browser/shares/:shareId/items/:itemId/messages"])
  @Header("Cache-Control", "no-store")
  async listShareMessages(@Param("shareId") shareId: string, @Param("itemId") itemId: string | undefined, @Req() request: Request) {
    return requireDriveMessageService(this.messages).list(this.messageShareAccess(shareId, itemId, request), await this.resolveOptionalUserId(request))
  }

  @UseGuards(UserAuthGuard)
  @Post(["/api/drive/browser/shares/:shareId/messages/images/uploads/prepare", "/api/drive/browser/shares/:shareId/items/:itemId/messages/images/uploads/prepare"])
  @Throttle(documentImageUploadThrottle)
  prepareShareMessageImageUpload(@Param("shareId") shareId: string, @Param("itemId") itemId: string | undefined, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).prepareImageUpload(this.messageShareAccess(shareId, itemId, request), request.user!.id,
      parseBody(documentImagePrepareUploadSchema, body, "图片上传请求无效。"))
  }

  @UseGuards(UserAuthGuard)
  @Post(["/api/drive/browser/shares/:shareId/messages/images/uploads/:sessionId/complete", "/api/drive/browser/shares/:shareId/items/:itemId/messages/images/uploads/:sessionId/complete"])
  @Throttle(documentImageUploadThrottle)
  completeShareMessageImageUpload(@Param("shareId") shareId: string, @Param("itemId") itemId: string | undefined, @Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).completeImageUpload(this.messageShareAccess(shareId, itemId, request), request.user!.id, sessionId)
  }

  @UseGuards(UserAuthGuard)
  @Post(["/api/drive/browser/shares/:shareId/messages/images/uploads/:sessionId/cancel", "/api/drive/browser/shares/:shareId/items/:itemId/messages/images/uploads/:sessionId/cancel"])
  @Throttle(documentImageUploadThrottle)
  cancelShareMessageImageUpload(@Param("shareId") shareId: string, @Param("itemId") itemId: string | undefined, @Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).cancelImageUpload(this.messageShareAccess(shareId, itemId, request), request.user!.id, sessionId)
  }

  @UseGuards(UserAuthGuard)
  @Post(["/api/drive/browser/shares/:shareId/messages", "/api/drive/browser/shares/:shareId/items/:itemId/messages"])
  createShareMessage(@Param("shareId") shareId: string, @Param("itemId") itemId: string | undefined, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).create(this.messageShareAccess(shareId, itemId, request), request.user!.id, parseMessageBody(body), request.ip)
  }

  @UseGuards(UserAuthGuard)
  @Patch(["/api/drive/browser/shares/:shareId/messages/:messageId", "/api/drive/browser/shares/:shareId/items/:itemId/messages/:messageId"])
  updateShareMessage(@Param("shareId") shareId: string, @Param("itemId") itemId: string | undefined, @Param("messageId") messageId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).update(this.messageShareAccess(shareId, itemId, request), request.user!.id, messageId, parseMessageBody(body), request.ip)
  }

  @UseGuards(UserAuthGuard)
  @Delete(["/api/drive/browser/shares/:shareId/messages/:messageId", "/api/drive/browser/shares/:shareId/items/:itemId/messages/:messageId"])
  deleteShareMessage(@Param("shareId") shareId: string, @Param("itemId") itemId: string | undefined, @Param("messageId") messageId: string, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).delete(this.messageShareAccess(shareId, itemId, request), request.user!.id, messageId, request.ip)
  }

  @UseGuards(UserAuthGuard)
  @Post(["/api/drive/browser/shares/:shareId/messages/:messageId/comments", "/api/drive/browser/shares/:shareId/items/:itemId/messages/:messageId/comments"])
  replyShareMessage(@Param("shareId") shareId: string, @Param("itemId") itemId: string | undefined, @Param("messageId") messageId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(driveMessageReplySchema, body, "回复请求无效。")
    return requireDriveMessageService(this.messages).createComment(this.messageShareAccess(shareId, itemId, request), request.user!.id, messageId, parsed.parentCommentId ?? null, parseDriveMessageBody(parsed.body), request.ip)
  }

  @UseGuards(UserAuthGuard)
  @Patch(["/api/drive/browser/shares/:shareId/messages/comments/:commentId", "/api/drive/browser/shares/:shareId/items/:itemId/messages/comments/:commentId"])
  updateShareMessageComment(@Param("shareId") shareId: string, @Param("itemId") itemId: string | undefined, @Param("commentId") commentId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).updateComment(this.messageShareAccess(shareId, itemId, request), request.user!.id, commentId, parseMessageBody(body), request.ip)
  }

  @UseGuards(UserAuthGuard)
  @Delete(["/api/drive/browser/shares/:shareId/messages/comments/:commentId", "/api/drive/browser/shares/:shareId/items/:itemId/messages/comments/:commentId"])
  deleteShareMessageComment(@Param("shareId") shareId: string, @Param("itemId") itemId: string | undefined, @Param("commentId") commentId: string, @Req() request: AuthenticatedUserRequest) {
    return requireDriveMessageService(this.messages).deleteComment(this.messageShareAccess(shareId, itemId, request), request.user!.id, commentId, request.ip)
  }

  private messageShareAccess(shareId: string, itemId: string | undefined, request: Request) {
    return { kind: "share" as const, shareId, itemId, cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }) }
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/message-intake/list")
  listAgentMessages(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const { target } = parseBody(driveMessageAgentBaseSchema, body, "留言列表请求无效。")
    return requireDriveLinkIntakeService(this.linkIntake).listMessages(target, request.user!.id)
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/message-intake/messages")
  createAgentMessage(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const input = parseBody(driveMessageAgentCreateSchema, body, "新建留言请求无效。")
    return requireDriveLinkIntakeService(this.linkIntake).createMessage(input.target, request.user!.id, parseDriveMessageBody(input.body), request.ip)
  }

  @UseGuards(UserAuthGuard)
  @Patch("/api/drive/message-intake/messages")
  updateAgentMessage(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const input = parseBody(driveMessageAgentUpdateSchema, body, "编辑留言请求无效。")
    return requireDriveLinkIntakeService(this.linkIntake).updateMessage(input.target, request.user!.id, input.messageId, parseDriveMessageBody(input.body), request.ip)
  }

  @UseGuards(UserAuthGuard)
  @Delete("/api/drive/message-intake/messages")
  deleteAgentMessage(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const input = parseBody(driveMessageAgentDeleteSchema, body, "删除留言请求无效。")
    return requireDriveLinkIntakeService(this.linkIntake).deleteMessage(input.target, request.user!.id, input.messageId, request.ip)
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/message-intake/comments")
  createAgentMessageComment(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const input = parseBody(driveMessageAgentReplySchema, body, "回复留言请求无效。")
    return requireDriveLinkIntakeService(this.linkIntake).createMessageComment(input.target, request.user!.id, input.messageId, input.parentCommentId ?? null, parseDriveMessageBody(input.body), request.ip)
  }

  @UseGuards(UserAuthGuard)
  @Patch("/api/drive/message-intake/comments")
  updateAgentMessageComment(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const input = parseBody(driveMessageAgentCommentUpdateSchema, body, "编辑回复请求无效。")
    return requireDriveLinkIntakeService(this.linkIntake).updateMessageComment(input.target, request.user!.id, input.commentId, parseDriveMessageBody(input.body), request.ip)
  }

  @UseGuards(UserAuthGuard)
  @Delete("/api/drive/message-intake/comments")
  deleteAgentMessageComment(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const input = parseBody(driveMessageAgentCommentDeleteSchema, body, "删除回复请求无效。")
    return requireDriveLinkIntakeService(this.linkIntake).deleteMessageComment(input.target, request.user!.id, input.commentId, request.ip)
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/change-history-intake/versions")
  @Throttle(driveItemReadThrottle)
  listAgentDocumentVersions(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const input = parseBody(driveChangeHistoryVersionsSchema, body, "文档历史版本查询请求无效。")
    return requireDriveLinkIntakeService(this.linkIntake).listDocumentVersions(input, request.user!.id)
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/change-history-intake/diff")
  @Throttle(driveItemReadThrottle)
  getAgentDocumentChangeDiff(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const input = parseBody(driveChangeHistoryDiffSchema, body, "文档变更对比请求无效。")
    return requireDriveLinkIntakeService(this.linkIntake).getDocumentChangeDiff(input, request.user!.id)
  }

  @Post("/api/drive/link-intake/resolve")
  resolveDriveLink(@Body() body: unknown) {
    return requireDriveLinkIntakeService(this.linkIntake).resolve(parseBody(driveLinkResolveSchema, body, "云盘链接无效。"))
  }

  @Post("/api/drive/link-intake/list")
  listDriveLink(@Body() body: unknown) {
    return requireDriveLinkIntakeService(this.linkIntake).list(parseBody(driveLinkListSchema, body, "云盘链接目录请求无效。"))
  }

  @Post("/api/drive/link-intake/read-text")
  readDriveLinkText(@Body() body: unknown) {
    return requireDriveLinkIntakeService(this.linkIntake).readText(parseBody(driveLinkReadTextSchema, body, "云盘链接正文请求无效。"))
  }

  @Post("/api/drive/link-intake/materialize-plan")
  planDriveLinkMaterialize(@Body() body: unknown) {
    return requireDriveLinkIntakeService(this.linkIntake).list(parseBody(driveLinkMaterializeSchema, body, "云盘链接落盘请求无效。"))
  }

  @Post("/api/drive/link-intake/download-file-plan")
  planDriveLinkDownloadFile(@Body() body: unknown) {
    return requireDriveLinkIntakeService(this.linkIntake).resolve(parseBody(driveLinkDownloadFileSchema, body, "云盘链接下载请求无效。"))
  }

  @Post("/api/drive/link-intake/download-file")
  async downloadDriveLinkFile(@Body() body: unknown, @Res() response: Response): Promise<void> {
    const download = await requireDriveLinkIntakeService(this.linkIntake)
      .openDownload(parseBody(driveLinkDownloadFileSchema, body, "云盘链接下载请求无效。"))
    await sendDriveFileDownload(response, download)
  }

  @Post("/api/drive/link-intake/annotations/threads/list")
  async listDriveLinkAnnotationThreads(@Body() body: unknown, @Req() request: Request) {
    const input = parseBody(driveLinkAnnotationBaseSchema, body, "评论列表请求无效。")
    return requireDriveLinkIntakeService(this.linkIntake).listAnnotationThreads(input, await this.resolveOptionalUserId(request))
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/link-intake/annotations/threads")
  createDriveLinkAnnotationThread(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveLinkIntakeService(this.linkIntake).createAnnotationThread(
      parseBody(driveLinkAnnotationThreadCreateSchema, body, "新建评论请求无效。"),
      { actorUserId: request.user!.id, auditContext: driveAuditContext(request) },
    )
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/link-intake/annotations/comments")
  createDriveLinkAnnotationComment(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveLinkIntakeService(this.linkIntake).createAnnotationComment(
      parseBody(driveLinkAnnotationCommentCreateSchema, body, "回复评论请求无效。"),
      { actorUserId: request.user!.id, auditContext: driveAuditContext(request) },
    )
  }

  @UseGuards(UserAuthGuard)
  @Patch("/api/drive/link-intake/annotations/comments")
  updateDriveLinkAnnotationComment(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveLinkIntakeService(this.linkIntake).updateAnnotationComment(
      parseBody(driveLinkAnnotationCommentUpdateSchema, body, "评论更新请求无效。"),
      { actorUserId: request.user!.id, auditContext: driveAuditContext(request) },
    )
  }

  @UseGuards(UserAuthGuard)
  @Delete("/api/drive/link-intake/annotations/comments")
  deleteDriveLinkAnnotationComment(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveLinkIntakeService(this.linkIntake).deleteAnnotationComment(
      parseBody(driveLinkAnnotationCommentDeleteSchema, body, "评论删除请求无效。"),
      { actorUserId: request.user!.id, auditContext: driveAuditContext(request) },
    )
  }

  @UseGuards(UserAuthGuard)
  @Delete("/api/drive/link-intake/annotations/threads")
  deleteDriveLinkAnnotationThread(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveLinkIntakeService(this.linkIntake).deleteAnnotationThread(
      parseBody(driveLinkAnnotationThreadDeleteSchema, body, "评论线程删除请求无效。"),
      { actorUserId: request.user!.id, auditContext: driveAuditContext(request) },
    )
  }

  @UseGuards(UserAuthGuard)
  @Patch("/api/drive/link-intake/annotations/threads/status")
  updateDriveLinkAnnotationThreadStatus(@Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveLinkIntakeService(this.linkIntake).updateAnnotationThreadStatus(
      parseBody(driveLinkAnnotationThreadStatusUpdateSchema, body, "评论状态更新请求无效。"),
      { actorUserId: request.user!.id, auditContext: driveAuditContext(request) },
    )
  }

  @Get("/files/:assetId")
  @Head("/files/:assetId")
  async sendPublicAsset(@Param("assetId") assetId: string, @Req() request: Request, @Res() response: Response): Promise<void> {
    response.setHeader("Cross-Origin-Resource-Policy", PUBLIC_ASSET_CROSS_ORIGIN_RESOURCE_POLICY)
    response.setHeader("Vary", "Sec-Fetch-Dest, Sec-Fetch-Mode")
    const publicAssets = requirePublicAssetService(this.publicAssets)
    const method = request.method.toUpperCase()
    const accessBase = {
      assetId,
      ip: request.ip ?? null,
      referer: readHeaderString(request.headers.referer),
      userAgent: readHeaderString(request.headers["user-agent"]),
      method,
    }
    const resolved = await publicAssets.resolvePublicAsset(assetId, request.headers)
    if (resolved.status === "not_found") {
      response.setHeader("Cache-Control", "no-store")
      response.status(404).send("Not Found")
      void publicAssets.recordAccessSafely({ ...accessBase, statusCode: 404, bytes: 0n })
      return
    }
    if (resolved.status === "not_modified") {
      response.setHeader("Cache-Control", isDriveHistoryNavigation(request) ? "private, no-store" : PUBLIC_ASSET_CACHE_CONTROL)
      response.setHeader("ETag", resolved.etag)
      response.status(304).end()
      await this.captureHistoryNavigation(request, (history, viewerId, visitId) => history.recordPublicAsset(viewerId, visitId, assetId))
      void publicAssets.recordAccessSafely({
        ...accessBase,
        publicAssetId: resolved.publicAssetId,
        userId: resolved.userId,
        statusCode: 304,
        bytes: 0n,
      })
      return
    }

    response.setHeader("Cache-Control", isDriveHistoryNavigation(request) ? "private, no-store" : PUBLIC_ASSET_CACHE_CONTROL)
    response.setHeader("Content-Type", resolved.mimeType)
    const contentKind = drivePublicAssetContentKind(resolved.mimeType)
    response.setHeader(
      "Content-Disposition",
      contentKind === "image" ? inlineContentDisposition(resolved.name) : attachmentContentDisposition(resolved.name),
    )
    response.setHeader("Content-Length", resolved.size.toString())
    response.setHeader("X-Content-Type-Options", "nosniff")
    if (contentKind !== "image") {
      response.setHeader("Content-Security-Policy", "default-src 'none'; sandbox")
      response.setHeader("Referrer-Policy", "no-referrer")
    }
    if (resolved.etag) response.setHeader("ETag", resolved.etag)
    if (method === "HEAD") {
      response.status(200).end()
      void publicAssets.recordAccessSafely({
        ...accessBase,
        publicAssetId: resolved.publicAssetId,
        userId: resolved.userId,
        statusCode: 200,
        bytes: 0n,
      })
      return
    }

    try {
      const object = await this.storage.getObjectStream({ key: resolved.storageKey })
      await pipeline(object.stream as Readable, response)
      await this.captureHistoryNavigation(request, (history, viewerId, visitId) => history.recordPublicAsset(viewerId, visitId, assetId))
      void publicAssets.recordAccessSafely({
        ...accessBase,
        publicAssetId: resolved.publicAssetId,
        userId: resolved.userId,
        statusCode: 200,
        bytes: object.size ?? resolved.size,
      })
    } catch (error) {
      if (response.headersSent) {
        void publicAssets.recordAccessSafely({
          ...accessBase,
          publicAssetId: resolved.publicAssetId,
          userId: resolved.userId,
          statusCode: 500,
          bytes: 0n,
        })
        if (!response.destroyed) response.destroy(error instanceof Error ? error : undefined)
        return
      }
      response.removeHeader("Cache-Control")
      response.removeHeader("Content-Type")
      response.removeHeader("Content-Disposition")
      response.removeHeader("Content-Length")
      response.removeHeader("ETag")
      response.removeHeader("Content-Security-Policy")
      response.removeHeader("Referrer-Policy")
      response.setHeader("Cache-Control", "no-store")
      response.status(404).send("Not Found")
      void publicAssets.recordAccessSafely({ ...accessBase, statusCode: 404, bytes: 0n })
    }
  }

  @Get("/object/:objectId")
  @Head("/object/:objectId")
  async sendHostedDocumentImage(@Param("objectId") objectId: string, @Req() request: Request, @Res() response: Response): Promise<void> {
    response.setHeader("Cross-Origin-Resource-Policy", "cross-origin")
    const service = requireHostedDocumentImageService(this.hostedDocumentImages)
    const image = await service.resolveImage(objectId)
    if (!image) {
      response.setHeader("Cache-Control", "no-store")
      response.status(404).send("Not Found")
      return
    }
    response.setHeader("Cache-Control", "no-cache, must-revalidate")
    response.setHeader("Content-Type", image.mimeType)
    response.setHeader("Content-Disposition", inlineContentDisposition(image.name))
    response.setHeader("Content-Length", image.size.toString())
    response.setHeader("X-Content-Type-Options", "nosniff")
    if (image.etag) response.setHeader("ETag", image.etag)
    if (image.etag && request.headers["if-none-match"] === image.etag) {
      response.status(304).end()
      return
    }
    if (request.method.toUpperCase() === "HEAD") {
      response.status(200).end()
      return
    }
    try {
      const object = await service.openImage(image.storageKey)
      await pipeline(object.stream as Readable, response)
    } catch (error) {
      if (response.headersSent) {
        if (!response.destroyed) response.destroy(error instanceof Error ? error : undefined)
        return
      }
      response.removeHeader("Content-Type")
      response.removeHeader("Content-Disposition")
      response.removeHeader("Content-Length")
      response.removeHeader("ETag")
      response.setHeader("Cache-Control", "no-store")
      response.status(404).send("Not Found")
    }
  }

  @Get("/sites/:siteId")
  async serveSiteRoot(@Param("siteId") siteId: string, @Req() request: Request, @Res() response: Response) {
    if (!request.path.endsWith("/")) {
      const url = new URL(request.originalUrl || request.url, "http://synapse.local")
      response.redirect(302, `${url.pathname}/${url.search}`)
      return
    }
    await this.serveSiteAsset(siteId, "", request, response)
  }

  @Post("/sites/:siteId")
  async unlockSiteRoot(@Param("siteId") siteId: string, @Req() request: Request, @Res() response: Response) {
    await this.unlockSiteToPath(siteId, request, response)
  }

  @Post("/sites/:siteId/*path")
  async unlockSitePath(@Param("siteId") siteId: string, @Req() request: Request, @Res() response: Response) {
    await this.unlockSiteToPath(siteId, request, response)
  }

  @Get("/sites/:siteId/*path")
  async serveSitePath(
    @Param("siteId") siteId: string,
    @Param("path") pathSegments: string[] | string | undefined,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    const relativePath = Array.isArray(pathSegments) ? pathSegments.join("/") : pathSegments ?? ""
    await this.serveSiteAsset(siteId, relativePath, request, response)
  }

  private async unlockSiteToPath(siteId: string, request: Request, response: Response): Promise<void> {
    const password = readBodyPassword(request)
    const sites = requireDriveSiteService(this.sites)
    const cookie = password ? await sites.createSiteAccessCookie(siteId, password) : null
    if (!cookie) {
      setProtectedSiteDenialHeaders(response)
      response.status(200).type("html").send(renderDrivePasswordPage({ actionPath: request.path, error: true }))
      return
    }
    setDriveAccessCookie(response, cookie, { kind: "site", publicId: siteId })
    response.redirect(302, request.path)
  }

  private async serveSiteAsset(siteId: string, relativePath: string, request: Request, response: Response): Promise<void> {
    const sites = requireDriveSiteService(this.sites)
    const password = readPasswordQuery(request)
    if (password) {
      const cookie = await sites.createSiteAccessCookie(siteId, password)
      if (cookie) {
        setDriveAccessCookie(response, cookie, { kind: "site", publicId: siteId })
        response.redirect(302, cleanPasswordUrl(request))
        return
      }
      if (isDriveSitePasswordPagePath(relativePath)) {
        setProtectedSiteDenialHeaders(response)
        response.status(200).type("html").send(renderDrivePasswordPage({ actionPath: request.path, error: true }))
        return
      }
      setProtectedSiteDenialHeaders(response)
      response.status(404).type("html").send(renderDriveSiteNotFoundPage())
      return
    }
    const access = await sites.resolvePublicSite(siteId, {
      cookie: readDriveAccessCookie(request, { kind: "site", publicId: siteId }) ?? null,
      relativePath,
    })
    if (access.status === "directory_redirect") {
      const url = new URL(request.originalUrl || request.url, "http://synapse.local")
      response.redirect(302, `${url.pathname}/${url.search}`)
      return
    }
    if (access.status === "password_required") {
      if (isDriveSitePasswordPagePath(relativePath)) {
        setProtectedSiteDenialHeaders(response)
        response.status(200).type("html").send(renderDrivePasswordPage({ actionPath: request.path }))
        return
      }
      setProtectedSiteDenialHeaders(response)
      response.status(404).type("html").send(renderDriveSiteNotFoundPage())
      return
    }
    if (access.status !== "ok") {
      response.status(404).type("html").send(renderDriveSiteNotFoundPage())
      return
    }
    const object = await this.storage.getObjectStream({ key: access.asset.storageKey })
    response.setHeader("Content-Type", driveSiteContentType(access.asset.relativePath, object.contentType ?? access.asset.contentType))
    response.setHeader("Cache-Control", isDriveHistoryNavigation(request) ? "private, no-store" : driveSiteCacheControl(access.asset.relativePath, { accessMode: access.site.accessMode }))
    response.setHeader("Vary", access.site.accessMode === "password" ? "Cookie, Sec-Fetch-Dest, Sec-Fetch-Mode" : "Sec-Fetch-Dest, Sec-Fetch-Mode")
    response.setHeader("X-Content-Type-Options", "nosniff")
    if (isDriveSiteHtmlPath(access.asset.relativePath)) {
      response.setHeader("Content-Security-Policy", DRIVE_SITE_HTML_RENDER_CSP)
      response.setHeader("Referrer-Policy", "no-referrer")
    }
    const restoreScript = isDriveHistoryNavigation(request) && isDriveSiteHtmlPath(access.asset.relativePath)
      ? buildDriveHistoryRestoreScript({ kind: "site", siteId, relativePath: access.asset.relativePath }) : null
    if (object.size !== undefined && !restoreScript) response.setHeader("Content-Length", object.size.toString())
    const stream = restoreScript ? appendDriveHistoryRestoreScript(object.stream, restoreScript) : object.stream
    await pipeline(stream as Readable, response)
    await this.captureHistoryNavigation(request, (history, viewerId, visitId) => history.recordSite(viewerId, visitId, siteId, access.asset.relativePath))
  }

  @Get("/api/drive/browser/shares/:shareId")
  async getShareRootSnapshot(
    @Param("shareId") shareId: string,
    @Query("childrenOffset") childrenOffset: string | undefined,
    @Query("childrenLimit") childrenLimit: string | undefined,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.getShareSnapshotResponse({
      shareId,
      childrenPage: parseDriveBrowserChildrenPageQuery(childrenOffset, childrenLimit),
      request,
      response,
    })
  }

  @Post("/api/drive/browser/shares/:shareId/exports/pdf")
  async exportShareRootPdf(
    @Param("shareId") shareId: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    await this.exportSharePdf({ shareId, request, response })
  }

  @Get("/api/drive/browser/shares/:shareId/items/:itemId")
  async getShareItemSnapshot(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Query("childrenOffset") childrenOffset: string | undefined,
    @Query("childrenLimit") childrenLimit: string | undefined,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.getShareSnapshotResponse({
      shareId,
      itemId,
      childrenPage: parseDriveBrowserChildrenPageQuery(childrenOffset, childrenLimit),
      request,
      response,
    })
  }

  @Post("/api/drive/browser/shares/:shareId/items/:itemId/exports/pdf")
  async exportShareItemPdf(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    await this.exportSharePdf({ shareId, itemId, request, response })
  }

  @Get("/api/drive/browser/shares/:shareId/versions")
  @Throttle(driveItemReadThrottle)
  @Header("Cache-Control", "no-store")
  listShareRootFileVersions(
    @Param("shareId") shareId: string,
    @Query("offset") offset: string | undefined,
    @Query("limit") limit: string | undefined,
    @Query("source") source: string | undefined,
    @Query("createdAfter") createdAfter: string | undefined,
    @Query("createdBefore") createdBefore: string | undefined,
    @Req() request: Request,
  ) {
    return this.drive.listShareFileVersions({
      shareId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      offset: parseOptionalNonNegativeInteger(offset, "offset"),
      limit: parseOptionalNonNegativeInteger(limit, "limit"),
      ...parseOptionalVersionFilterQuery(source, createdAfter, createdBefore),
    })
  }

  @Get("/api/drive/browser/shares/:shareId/items/:itemId/versions")
  @Throttle(driveItemReadThrottle)
  @Header("Cache-Control", "no-store")
  listShareItemFileVersions(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Query("offset") offset: string | undefined,
    @Query("limit") limit: string | undefined,
    @Query("source") source: string | undefined,
    @Query("createdAfter") createdAfter: string | undefined,
    @Query("createdBefore") createdBefore: string | undefined,
    @Req() request: Request,
  ) {
    return this.drive.listShareFileVersions({
      shareId,
      itemId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      offset: parseOptionalNonNegativeInteger(offset, "offset"),
      limit: parseOptionalNonNegativeInteger(limit, "limit"),
      ...parseOptionalVersionFilterQuery(source, createdAfter, createdBefore),
    })
  }

  @Get("/api/drive/browser/shares/:shareId/versions/:versionId/content")
  @Throttle(driveItemReadThrottle)
  @Header("Cache-Control", "no-store")
  getShareRootFileVersionContent(
    @Param("shareId") shareId: string,
    @Param("versionId") versionId: string,
    @Req() request: Request,
  ) {
    return this.drive.getShareFileVersionContent({
      shareId,
      versionId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
    })
  }

  @Get("/api/drive/browser/shares/:shareId/items/:itemId/versions/:versionId/content")
  @Throttle(driveItemReadThrottle)
  @Header("Cache-Control", "no-store")
  getShareItemFileVersionContent(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Param("versionId") versionId: string,
    @Req() request: Request,
  ) {
    return this.drive.getShareFileVersionContent({
      shareId,
      itemId,
      versionId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
    })
  }

  @Get("/api/drive/browser/shares/:shareId/versions/:versionId/download")
  @Throttle(driveItemReadThrottle)
  async downloadShareRootFileVersion(
    @Param("shareId") shareId: string,
    @Param("versionId") versionId: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const download = await this.drive.openShareFileVersionDownload({
      shareId,
      versionId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
    })
    if (download.passwordProtected) setProtectedShareContentCacheHeaders(response)
    await sendDriveFileDownload(response, download)
  }

  @Get("/api/drive/browser/shares/:shareId/items/:itemId/versions/:versionId/download")
  @Throttle(driveItemReadThrottle)
  async downloadShareItemFileVersion(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Param("versionId") versionId: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const download = await this.drive.openShareFileVersionDownload({
      shareId,
      itemId,
      versionId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
    })
    if (download.passwordProtected) setProtectedShareContentCacheHeaders(response)
    await sendDriveFileDownload(response, download)
  }

  @Get("/api/drive/browser/shares/:shareId/annotations")
  @Header("Cache-Control", "no-store")
  async listShareRootAnnotations(@Param("shareId") shareId: string, @Req() request: Request) {
    return requireDriveAnnotationService(this.annotations).listShareAnnotations({
      shareId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      actorUserId: await this.resolveOptionalUserId(request),
    })
  }

  @Get("/api/drive/browser/shares/:shareId/items/:itemId/annotations")
  @Header("Cache-Control", "no-store")
  async listShareItemAnnotations(@Param("shareId") shareId: string, @Param("itemId") itemId: string, @Req() request: Request) {
    return requireDriveAnnotationService(this.annotations).listShareAnnotations({
      shareId,
      itemId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      actorUserId: await this.resolveOptionalUserId(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/browser/shares/:shareId/annotations")
  createShareRootAnnotation(@Param("shareId") shareId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    return requireDriveAnnotationService(this.annotations).createShareAnnotation({
      actorUserId: request.user!.id,
      shareId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      body: parseDriveAnnotationCreateBody(body),
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/browser/shares/:shareId/items/:itemId/annotations")
  createShareItemAnnotation(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).createShareAnnotation({
      actorUserId: request.user!.id,
      shareId,
      itemId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      body: parseDriveAnnotationCreateBody(body),
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/browser/shares/:shareId/annotations/:threadId/comments")
  replyShareRootAnnotation(
    @Param("shareId") shareId: string,
    @Param("threadId") threadId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).replyShareAnnotation({
      actorUserId: request.user!.id,
      shareId,
      threadId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      body: parseDriveAnnotationReplyBody(body),
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/browser/shares/:shareId/items/:itemId/annotations/:threadId/comments")
  replyShareItemAnnotation(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Param("threadId") threadId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).replyShareAnnotation({
      actorUserId: request.user!.id,
      shareId,
      itemId,
      threadId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      body: parseDriveAnnotationReplyBody(body),
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Patch("/api/drive/browser/shares/:shareId/annotations/comments/:commentId")
  updateShareRootAnnotationComment(
    @Param("shareId") shareId: string,
    @Param("commentId") commentId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).updateShareComment({
      actorUserId: request.user!.id,
      shareId,
      commentId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      body: parseDriveAnnotationCommentUpdateBody(body),
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Patch("/api/drive/browser/shares/:shareId/items/:itemId/annotations/comments/:commentId")
  updateShareItemAnnotationComment(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Param("commentId") commentId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).updateShareComment({
      actorUserId: request.user!.id,
      shareId,
      itemId,
      commentId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      body: parseDriveAnnotationCommentUpdateBody(body),
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Delete("/api/drive/browser/shares/:shareId/annotations/comments/:commentId")
  deleteShareRootAnnotationComment(
    @Param("shareId") shareId: string,
    @Param("commentId") commentId: string,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).deleteShareComment({
      actorUserId: request.user!.id,
      shareId,
      commentId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Delete("/api/drive/browser/shares/:shareId/items/:itemId/annotations/comments/:commentId")
  deleteShareItemAnnotationComment(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Param("commentId") commentId: string,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).deleteShareComment({
      actorUserId: request.user!.id,
      shareId,
      itemId,
      commentId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Patch("/api/drive/browser/shares/:shareId/annotations/:threadId/status")
  updateShareRootAnnotationThreadStatus(
    @Param("shareId") shareId: string,
    @Param("threadId") threadId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).updateShareThreadStatus({
      shareId, threadId,
      actorUserId: request.user!.id,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      status: parseDriveAnnotationThreadStatusUpdateBody(body).status,
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Patch("/api/drive/browser/shares/:shareId/items/:itemId/annotations/:threadId/status")
  updateShareItemAnnotationThreadStatus(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Param("threadId") threadId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).updateShareThreadStatus({
      shareId, itemId, threadId,
      actorUserId: request.user!.id,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      status: parseDriveAnnotationThreadStatusUpdateBody(body).status,
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Delete("/api/drive/browser/shares/:shareId/annotations/:threadId")
  deleteShareRootAnnotationThread(
    @Param("shareId") shareId: string,
    @Param("threadId") threadId: string,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).deleteShareThread({
      actorUserId: request.user!.id,
      shareId,
      threadId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Delete("/api/drive/browser/shares/:shareId/items/:itemId/annotations/:threadId")
  deleteShareItemAnnotationThread(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Param("threadId") threadId: string,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return requireDriveAnnotationService(this.annotations).deleteShareThread({
      actorUserId: request.user!.id,
      shareId,
      itemId,
      threadId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/browser/shares/:shareId/collaboration/checkpoint")
  checkpointShareRootCollaboration(
    @Param("shareId") shareId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return this.drive.checkpointShareCollaboration({
      actorUserId: request.user!.id,
      shareId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      checkpoint: parseBody(collaborationCheckpointSchema, body, "保存版本请求无效。"),
    })
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/browser/shares/:shareId/items/:itemId/collaboration/checkpoint")
  checkpointShareItemCollaboration(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    return this.drive.checkpointShareCollaboration({
      actorUserId: request.user!.id,
      shareId,
      itemId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      checkpoint: parseBody(collaborationCheckpointSchema, body, "保存版本请求无效。"),
    })
  }

  @Post("/api/drive/browser/shares/:shareId/access")
  async unlockShareBrowser(
    @Param("shareId") shareId: string,
    @Query("childrenOffset") childrenOffset: string | undefined,
    @Query("childrenLimit") childrenLimit: string | undefined,
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.unlockShareBrowserResponse({
      shareId,
      childrenPage: parseDriveBrowserChildrenPageQuery(childrenOffset, childrenLimit),
      body,
      request,
      response,
    })
  }

  @Post("/api/drive/browser/shares/:shareId/items/:itemId/access")
  async unlockShareBrowserItem(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Query("childrenOffset") childrenOffset: string | undefined,
    @Query("childrenLimit") childrenLimit: string | undefined,
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.unlockShareBrowserResponse({
      shareId,
      itemId,
      childrenPage: parseDriveBrowserChildrenPageQuery(childrenOffset, childrenLimit),
      body,
      request,
      response,
    })
  }

  @UseGuards(UserAuthGuard)
  @Patch("/api/drive/browser/shares/:shareId/content")
  updateShareRootContent(
    @Param("shareId") shareId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    const parsed = parseBody(driveFileTextUpdateSchema, body, "保存请求无效。")
    return this.drive.updateShareFileText({
      actorUserId: request.user!.id,
      shareId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      body: parsed,
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Patch("/api/drive/browser/shares/:shareId/items/:itemId/content")
  updateShareItemContent(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedUserRequest,
  ) {
    const parsed = parseBody(driveFileTextUpdateSchema, body, "保存请求无效。")
    return this.drive.updateShareFileText({
      actorUserId: request.user!.id,
      shareId,
      itemId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      body: parsed,
      auditContext: driveAuditContext(request),
    })
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/browser/shares/:shareId/document-images/uploads/prepare")
  @Throttle(documentImageUploadThrottle)
  prepareShareRootDocumentImageUpload(@Param("shareId") shareId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(documentImagePrepareUploadSchema, body, "图片上传请求无效。")
    return this.drive.prepareShareDocumentImageUpload({
      actorUserId: request.user!.id,
      shareId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      ...parsed,
    })
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/browser/shares/:shareId/items/:itemId/document-images/uploads/prepare")
  @Throttle(documentImageUploadThrottle)
  prepareShareItemDocumentImageUpload(@Param("shareId") shareId: string, @Param("itemId") itemId: string, @Body() body: unknown, @Req() request: AuthenticatedUserRequest) {
    const parsed = parseBody(documentImagePrepareUploadSchema, body, "图片上传请求无效。")
    return this.drive.prepareShareDocumentImageUpload({
      actorUserId: request.user!.id,
      shareId,
      itemId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      ...parsed,
    })
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/browser/shares/:shareId/document-images/uploads/:sessionId/complete")
  @Throttle(documentImageUploadThrottle)
  completeShareRootDocumentImageUpload(@Param("shareId") shareId: string, @Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.completeShareDocumentImageUpload({
      actorUserId: request.user!.id,
      shareId,
      sessionId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
    })
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/browser/shares/:shareId/items/:itemId/document-images/uploads/:sessionId/complete")
  @Throttle(documentImageUploadThrottle)
  completeShareItemDocumentImageUpload(@Param("shareId") shareId: string, @Param("itemId") itemId: string, @Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.completeShareDocumentImageUpload({
      actorUserId: request.user!.id,
      shareId,
      itemId,
      sessionId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
    })
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/browser/shares/:shareId/document-images/uploads/:sessionId/cancel")
  @Throttle(documentImageUploadThrottle)
  cancelShareRootDocumentImageUpload(@Param("shareId") shareId: string, @Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.cancelShareDocumentImageUpload({
      actorUserId: request.user!.id,
      shareId,
      sessionId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
    })
  }

  @UseGuards(UserAuthGuard)
  @Post("/api/drive/browser/shares/:shareId/items/:itemId/document-images/uploads/:sessionId/cancel")
  @Throttle(documentImageUploadThrottle)
  cancelShareItemDocumentImageUpload(@Param("shareId") shareId: string, @Param("itemId") itemId: string, @Param("sessionId") sessionId: string, @Req() request: AuthenticatedUserRequest) {
    return this.drive.cancelShareDocumentImageUpload({
      actorUserId: request.user!.id,
      shareId,
      itemId,
      sessionId,
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
    })
  }

  private async unlockShareBrowserResponse(input: {
    readonly shareId: string
    readonly itemId?: string
    readonly childrenPage?: { readonly offset?: number; readonly limit?: number }
    readonly body: unknown
    readonly request: Request
    readonly response: Response
  }): Promise<DriveBrowserSnapshotDto | DriveBrowserPasswordRequiredDto> {
    const password = readPasswordFromBody(input.body)
    const access = await this.drive.resolvePublicShareAccess({
      shareId: input.shareId,
      password,
      cookie: readDriveAccessCookie(input.request, { kind: "share", publicId: input.shareId }),
    })
    if (access.status !== "ok") return driveBrowserPasswordRequired()
    if (access.cookie) setDriveAccessCookie(input.response, access.cookie, { kind: "share", publicId: input.shareId })
    return this.drive.getShareBrowserSnapshot({
      shareId: input.shareId,
      itemId: input.itemId,
      password,
      cookie: access.cookie ?? readDriveAccessCookie(input.request, { kind: "share", publicId: input.shareId }),
      actorUserId: await this.resolveOptionalUserId(input.request),
      childrenPage: input.childrenPage,
    })
  }

  @UseGuards(UserAuthGuard)
  @Get("/drive/items/:itemId/download")
  async downloadOwnerItem(@Param("itemId") itemId: string, @Req() request: AuthenticatedUserRequest, @Res() response: Response) {
    const transfer = await this.drive.openOwnerBrowserItemDownload({
      userId: request.user!.id,
      itemId,
    })
    await sendDriveTransfer(response, transfer, this.storage)
  }

  @UseGuards(UserAuthGuard)
  @Get("/drive/items/:itemId/render")
  async renderOwnerHtmlItem(@Param("itemId") itemId: string, @Req() request: AuthenticatedUserRequest, @Res() response: Response) {
    const asset = await this.drive.resolveOwnerRenderAccess({
      userId: request.user!.id,
      itemId,
    })
    await sendOwnerRenderedAsset(response, asset)
  }

  @Post("/share/:shareId")
  async unlockShare(@Param("shareId") shareId: string, @Req() request: Request, @Res() response: Response) {
    await this.unlockShareToPath(shareId, request, response)
  }

  @Get("/share/:shareId/reader")
  async renderShareReader(
    @Param("shareId") shareId: string,
    @Query("childrenOffset") childrenOffset: string | undefined,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    await this.sendShareReader({ shareId, childrenOffset, request, response })
  }

  @Post("/share/:shareId/reader")
  async unlockShareReader(@Param("shareId") shareId: string, @Req() request: Request, @Res() response: Response): Promise<void> {
    await this.unlockShareReaderToPath(shareId, request, response)
  }

  @Get("/share/:shareId/items/:itemId/reader")
  async renderShareItemReader(
    @Param("shareId") shareId: string,
    @Param("itemId") itemId: string,
    @Query("childrenOffset") childrenOffset: string | undefined,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    await this.sendShareReader({ shareId, itemId, childrenOffset, request, response })
  }

  @Post("/share/:shareId/items/:itemId/reader")
  async unlockShareItemReader(@Param("shareId") shareId: string, @Req() request: Request, @Res() response: Response): Promise<void> {
    await this.unlockShareReaderToPath(shareId, request, response)
  }

  @Post("/share/:shareId/download")
  async unlockShareDownload(@Param("shareId") shareId: string, @Req() request: Request, @Res() response: Response) {
    await this.unlockShareToPath(shareId, request, response)
  }

  @Post("/share/:shareId/items/:itemId/download")
  async unlockShareChildDownload(@Param("shareId") shareId: string, @Req() request: Request, @Res() response: Response) {
    await this.unlockShareToPath(shareId, request, response)
  }

  @Post("/share/:shareId/render")
  async unlockShareRender(@Param("shareId") shareId: string, @Req() request: Request, @Res() response: Response) {
    await this.unlockShareToPath(shareId, request, response)
  }

  @Post("/share/:shareId/items/:itemId/render")
  async unlockShareChildRender(@Param("shareId") shareId: string, @Req() request: Request, @Res() response: Response) {
    await this.unlockShareToPath(shareId, request, response)
  }

  private async unlockShareToPath(shareId: string, request: Request, response: Response): Promise<void> {
    const access = await this.drive.resolvePublicShareAccess({
      shareId,
      password: readBodyPassword(request),
      cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
    })
    if (access.status !== "ok") {
      response.status(200).type("html").send(renderDrivePasswordPage({ actionPath: request.path, error: true }))
      return
    }
    if (access.cookie) setDriveAccessCookie(response, access.cookie, { kind: "share", publicId: shareId })
    response.redirect(302, request.path)
  }

  private async unlockShareReaderToPath(shareId: string, request: Request, response: Response): Promise<void> {
    setShareReaderResponseHeaders(response)
    try {
      const access = await this.drive.resolvePublicShareAccess({
        shareId,
        password: readBodyPassword(request),
        cookie: readDriveAccessCookie(request, { kind: "share", publicId: shareId }),
      })
      if (access.status !== "ok") {
        response.status(200).type("html").send(renderDriveShareReaderPasswordPage({ actionPath: cleanPasswordUrl(request), error: true }))
        return
      }
      if (access.cookie) setDriveAccessCookie(response, access.cookie, { kind: "share", publicId: shareId })
      response.redirect(302, cleanPasswordUrl(request))
    } catch (error) {
      if (isNotFoundException(error)) {
        sendDriveInvalidShareReaderPage(response)
        return
      }
      throw error
    }
  }

  private async sendShareReader(input: {
    readonly shareId: string
    readonly itemId?: string
    readonly childrenOffset?: string
    readonly request: Request
    readonly response: Response
  }): Promise<void> {
    setShareReaderResponseHeaders(input.response)
    try {
      const password = readPasswordQuery(input.request)
      const requestCookie = readDriveAccessCookie(input.request, { kind: "share", publicId: input.shareId })
      const access = await this.drive.resolvePublicShareAccess({
        shareId: input.shareId,
        password,
        cookie: requestCookie,
      })
      if (access.status !== "ok") {
        input.response.status(200).type("html").send(renderDriveShareReaderPasswordPage({
          actionPath: cleanPasswordUrl(input.request),
          error: Boolean(password),
        }))
        return
      }
      if (access.cookie) setDriveAccessCookie(input.response, access.cookie, { kind: "share", publicId: input.shareId })
      if (password) {
        input.response.redirect(302, cleanPasswordUrl(input.request))
        return
      }
      const parsedChildrenPage = parseDriveBrowserChildrenPageQuery(input.childrenOffset, undefined)
      const snapshot = await this.drive.getShareBrowserSnapshot({
        shareId: input.shareId,
        itemId: input.itemId,
        password: undefined,
        cookie: access.cookie ?? requestCookie,
        actorUserId: await this.resolveOptionalUserId(input.request),
        childrenPage: {
          ...parsedChildrenPage,
          limit: DRIVE_SHARE_READER_CHILDREN_LIMIT,
        },
      })
      const restoreScript = isDriveHistoryNavigation(input.request)
        ? buildDriveHistoryRestoreScript({ kind: "share", shareId: input.shareId, itemId: input.itemId }) : null
      if (restoreScript) input.response.setHeader("Content-Security-Policy", `${DRIVE_SHARE_READER_CSP}; script-src '${restoreScript.cspHash}'; connect-src 'self'`)
      input.response.status(200).type("html").send(`${renderDriveShareReaderPage({ shareId: input.shareId, snapshot })}${restoreScript?.html ?? ""}`)
      await this.captureShareNavigation(input.request, { shareId: input.shareId, itemId: input.itemId })
    } catch (error) {
      if (isNotFoundException(error)) {
        sendDriveInvalidShareReaderPage(input.response)
        return
      }
      throw error
    }
  }

  private async exportSharePdf(input: {
    readonly shareId: string
    readonly itemId?: string
    readonly request: Request
    readonly response: Response
  }): Promise<void> {
    const exporter = requireDrivePdfExportService(this.pdfExports)
    const actorUserId = await this.resolveOptionalUserId(input.request)
    await runDrivePdfExport(input.request, input.response, (signal) => exporter.export({
      signal,
      rateLimitKey: actorUserId
        ? `user:${actorUserId}`
        : `share-ip:${input.request.ip || "unknown"}`,
      resolveSource: (deadlineSignal) => this.drive.resolveShareMarkdownPdfSource({
        shareId: input.shareId,
        itemId: input.itemId,
        cookie: readDriveAccessCookie(input.request, { kind: "share", publicId: input.shareId }),
        maxBytes: DRIVE_PDF_SOURCE_MAX_BYTES,
        maxImages: DRIVE_PDF_MAX_IMAGES,
        signal: deadlineSignal,
      }),
    }))
  }

  private async getShareSnapshotResponse(input: {
    readonly shareId: string
    readonly itemId?: string
    readonly childrenPage?: { readonly offset?: number; readonly limit?: number }
    readonly request: Request
    readonly response: Response
  }): Promise<DriveBrowserSnapshotDto | DriveBrowserPasswordRequiredDto> {
    const access = await this.drive.resolvePublicShareAccess({
      shareId: input.shareId,
      password: undefined,
      cookie: readDriveAccessCookie(input.request, { kind: "share", publicId: input.shareId }),
    })
    if (access.status === "password_required") return driveBrowserPasswordRequired()
    if (access.cookie) setDriveAccessCookie(input.response, access.cookie, { kind: "share", publicId: input.shareId })
    return this.drive.getShareBrowserSnapshot({
      shareId: input.shareId,
      itemId: input.itemId,
      password: undefined,
      cookie: access.cookie ?? readDriveAccessCookie(input.request, { kind: "share", publicId: input.shareId }),
      actorUserId: await this.resolveOptionalUserId(input.request),
      childrenPage: input.childrenPage,
    })
  }

  private async resolveOptionalUserId(request: Request): Promise<string | null> {
    if (!this.userAuth) return null
    const [scheme, bearerToken] = request.headers.authorization?.split(/\s+/, 2) ?? []
    if (scheme?.toLowerCase() === "bearer" && bearerToken) {
      return (await this.userAuth.verifyAccessToken(bearerToken)).userId
    }
    const token = readRequestCookie(request, userSessionCookieName)
    const session = token
      ? await this.userAuth.verifyWebSession(token)
      : null
    return session?.userId ?? null
  }

  @Get("/share/:shareId/download")
  async downloadShare(@Param("shareId") shareId: string, @Req() request: Request, @Res() response: Response) {
    await this.sendShareDownload(response, request, { shareId })
  }

  @Get("/share/:shareId/items/:itemId/download")
  async downloadShareChild(@Param("shareId") shareId: string, @Param("itemId") itemId: string, @Req() request: Request, @Res() response: Response) {
    await this.sendShareDownload(response, request, { shareId, itemId })
  }

  @Get("/share/:shareId/render")
  async renderShare(@Param("shareId") shareId: string, @Req() request: Request, @Res() response: Response) {
    await this.sendShareRenderedAsset(response, request, { shareId })
  }

  @Get("/share/:shareId/items/:itemId/render")
  async renderShareChild(@Param("shareId") shareId: string, @Param("itemId") itemId: string, @Req() request: Request, @Res() response: Response) {
    await this.sendShareRenderedAsset(response, request, { shareId, itemId })
  }

  private async sendShareDownload(response: Response, request: Request, input: {
    readonly shareId: string
    readonly itemId?: string
  }): Promise<void> {
    try {
      const password = readPasswordQuery(request)
      const access = await this.drive.resolvePublicShareAccess({
        shareId: input.shareId,
        password,
        cookie: readDriveAccessCookie(request, { kind: "share", publicId: input.shareId }),
      })
      if (access.status !== "ok") {
        if (access.status === "password_required") {
          response.status(200).type("html").send(renderDrivePasswordPage({ actionPath: request.path, error: Boolean(password) }))
          return
        }
        throw new NotFoundException("文件未找到")
      }
      if (access.cookie) {
        setDriveAccessCookie(response, access.cookie, { kind: "share", publicId: input.shareId })
      }
      if (password) {
        response.redirect(302, cleanPasswordUrl(request))
        return
      }
      if (access.value.passwordEnabled) setProtectedShareContentCacheHeaders(response)
      const transfer = await this.drive.openShareBrowserItemDownload({
        shareId: input.shareId,
        itemId: input.itemId,
        cookie: readDriveAccessCookie(request, { kind: "share", publicId: input.shareId }),
      })
      await sendDriveTransfer(response, transfer, this.storage)
      await this.captureShareNavigation(request, input)
    } catch (error) {
      if (isNotFoundException(error)) {
        sendDriveInvalidSharePage(response)
        return
      }
      throw error
    }
  }

  private async sendShareRenderedAsset(response: Response, request: Request, input: {
    readonly shareId: string
    readonly itemId?: string
  }): Promise<void> {
    try {
      const password = readPasswordQuery(request)
      const cookie = readDriveAccessCookie(request, { kind: "share", publicId: input.shareId })
      if (password) {
        const shareAccess = await this.drive.resolvePublicShareAccess({
          shareId: input.shareId,
          password,
          cookie,
        })
        if (shareAccess.status !== "ok") {
          if (shareAccess.status === "password_required") {
            response.status(200).type("html").send(renderDrivePasswordPage({ actionPath: request.path, error: true }))
            return
          }
          throw new NotFoundException("文件未找到")
        }
        if (shareAccess.cookie) {
          setDriveAccessCookie(response, shareAccess.cookie, { kind: "share", publicId: input.shareId })
        }
        response.redirect(302, cleanPasswordUrl(request))
        return
      }
      const access = await this.drive.resolveShareRenderAccess({
        shareId: input.shareId,
        itemId: input.itemId,
        cookie,
      })
      if (access.status !== "ok") {
        if (access.status === "password_required") {
          response.status(200).type("html").send(renderDrivePasswordPage({ actionPath: request.path }))
          return
        }
        throw new NotFoundException("文件未找到")
      }
      if (access.cookie) {
        setDriveAccessCookie(response, access.cookie, { kind: "share", publicId: input.shareId })
      }
      if (access.value.passwordProtected) setProtectedShareContentCacheHeaders(response)
      const restoreScript = isDriveHistoryNavigation(request)
        ? buildDriveHistoryRestoreScript({ kind: "share", shareId: input.shareId, itemId: input.itemId }) : null
      await sendDriveHtmlRenderedAsset(response, restoreScript
        ? { ...access.value, stream: appendDriveHistoryRestoreScript(access.value.stream, restoreScript), size: undefined }
        : access.value)
      await this.captureShareNavigation(request, input)
    } catch (error) {
      if (isNotFoundException(error)) {
        sendDriveInvalidSharePage(response)
        return
      }
      throw error
    }
  }
}

@Controller("/api/drive")
export class DriveLocalStorageController {
  private readonly logger = new Logger(DriveLocalStorageController.name)

  constructor(private readonly storage: LocalDriveStorage) {}

  @Put("/local-upload/:token")
  @Throttle(driveUploadThrottle)
  async upload(@Param("token") token: string, @Req() request: Request) {
    try {
      await this.storage.acceptUpload(token, request)
    } catch (error) {
      if (error instanceof DriveUploadTooLargeError) throw new PayloadTooLargeException("上传文件超过声明大小。")
      throw error
    }
    return { ok: true }
  }

  @Get("/local-download/:token")
  async download(@Param("token") token: string, @Res() response: Response): Promise<void> {
    let storageKey: string | undefined
    try {
      const download = this.storage.resolveDownload(token)
      storageKey = download.key
      response.attachment(download.filename)
      await pipeline(download.stream, response)
    } catch (error) {
      storageKey = readLocalDriveStorageKey(error) ?? storageKey
      this.logger.warn({
        message: "drive local download stream failed",
        storageKeyLength: storageKey?.length ?? 0,
        tokenLength: token.length,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: formatAuditError(error),
      })
      if (response.headersSent) {
        if (!response.destroyed) response.destroy(error instanceof Error ? error : undefined)
        return
      }
      if (response.destroyed) return
      response.removeHeader("Content-Disposition")
      const missing = isMissingLocalDriveObjectError(error)
      response.status(missing ? 404 : 500).json({
        error: missing ? "文件不存在或已被删除。" : "文件下载失败。",
      })
    }
  }
}

@Controller("/api/platform-media")
export class PlatformMediaLocalStorageController {
  constructor(private readonly storage: PlatformMediaStorage) {}

  @Put("/local-upload/:token")
  @Throttle(documentImageUploadThrottle)
  async upload(@Param("token") token: string, @Req() request: Request) {
    await this.storage.acceptLocalUpload(token, request)
    return { ok: true }
  }
}

function isMissingLocalDriveObjectError(error: unknown): boolean {
  return error instanceof Error
    && "code" in error
    && (error as { readonly code?: unknown }).code === "ENOENT"
}

function readLocalDriveStorageKey(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("storageKey" in error)) return undefined
  const storageKey = (error as { readonly storageKey?: unknown }).storageKey
  return typeof storageKey === "string" ? storageKey : undefined
}

function parseBody<T extends z.ZodType>(schema: T, body: unknown, message: string): z.infer<T> {
  const result = schema.safeParse(body)
  if (!result.success) throw badRequestFromZodError(result.error, message)
  return result.data
}

function requirePublicAssetService(publicAssets: DrivePublicAssetService | undefined): DrivePublicAssetService {
  if (!publicAssets) throw new Error("DrivePublicAssetService is not available.")
  return publicAssets
}

function requireHostedDocumentImageService(service: DriveDocumentHostedImageService | undefined): DriveDocumentHostedImageService {
  if (!service) throw new Error("DriveDocumentHostedImageService is not available.")
  return service
}

function requireDriveAnnotationService(annotations: DriveAnnotationService | undefined): DriveAnnotationService {
  if (!annotations) throw new Error("DriveAnnotationService is not available.")
  return annotations
}

function requireDriveMessageService(messages: DriveMessageService | undefined): DriveMessageService {
  if (!messages) throw new Error("DriveMessageService is not available.")
  return messages
}

function parseMessageBody(body: unknown): string {
  return parseDriveMessageBody(parseBody(driveMessageBodySchema, body, "留言请求无效。").body)
}

function requireDriveSiteService(sites: DriveSiteService | undefined): DriveSiteService {
  if (!sites) throw new Error("DriveSiteService is not available.")
  return sites
}

function requireDriveChangeLog(changes: DriveChangeLogService | undefined): DriveChangeLogService {
  if (!changes) throw new Error("DriveChangeLogService is not available.")
  return changes
}

function requireDriveLinkIntakeService(linkIntake: DriveLinkIntakeService | undefined): DriveLinkIntakeService {
  if (!linkIntake) throw new Error("DriveLinkIntakeService is not available.")
  return linkIntake
}

function parseAccessSettings(body: unknown): DriveAccessSettingsUpdateInput | undefined {
  if (body === undefined || body === null || (isRecord(body) && Object.keys(body).length === 0)) {
    return undefined
  }
  const parsed = parseBody(driveAccessSettingsSchema, body, "访问设置无效。")
  return {
    ...(parsed.passwordEnabled === undefined ? {} : { passwordEnabled: parsed.passwordEnabled }),
    ...(parsed.expiresIn === undefined ? {} : { expiresIn: parsed.expiresIn }),
    ...(parsed.accessMode === undefined ? {} : { accessMode: parsed.accessMode }),
    ...(parsed.editorEmails === undefined ? {} : { editorEmails: parsed.editorEmails }),
  }
}

function driveAuditContext(request: AuthenticatedUserRequest) {
  return { ipAddress: request.ip ?? "system" }
}

function parseBrowserSurface(value: string | undefined): "standalone" | "console" {
  return value === "console" ? "console" : "standalone"
}

function parseDriveBrowserChildrenPageQuery(
  offset: string | undefined,
  limit: string | undefined,
): { readonly offset?: number; readonly limit?: number } | undefined {
  const parsedOffset = parseOptionalNonNegativeInteger(offset, "childrenOffset")
  const parsedLimit = parseOptionalNonNegativeInteger(limit, "childrenLimit")
  if (parsedOffset === undefined && parsedLimit === undefined) return undefined
  return {
    ...(parsedOffset === undefined ? {} : { offset: parsedOffset }),
    ...(parsedLimit === undefined ? {} : { limit: parsedLimit }),
  }
}

function parseDrivePublicLinksPageQuery(
  offset: string | undefined,
  limit: string | undefined,
): { readonly offset?: number; readonly limit?: number } | undefined {
  const parsedOffset = parseOptionalNonNegativeInteger(offset, "offset")
  const parsedLimit = parseOptionalNonNegativeInteger(limit, "limit")
  if (parsedOffset === undefined && parsedLimit === undefined) return undefined
  return {
    ...(parsedOffset === undefined ? {} : { offset: parsedOffset }),
    ...(parsedLimit === undefined ? {} : { limit: parsedLimit }),
  }
}

function parseDriveSiteListQuery(query: Record<string, unknown>): {
  readonly offset?: number
  readonly limit?: number
  readonly search?: string
  readonly status?: "active" | "disabled" | "expired" | "deleted" | "failed" | "all"
} {
  const offset = typeof query.offset === "string" ? parseOptionalNonNegativeInteger(query.offset, "offset") : undefined
  const limit = typeof query.limit === "string" ? parseOptionalNonNegativeInteger(query.limit, "limit") : undefined
  const search = typeof query.search === "string" ? parseOptionalSearch(query.search) : undefined
  const status = typeof query.status === "string" && ["active", "disabled", "expired", "deleted", "failed", "all"].includes(query.status)
    ? query.status as "active" | "disabled" | "expired" | "deleted" | "failed" | "all"
    : undefined
  return { offset, limit, search, status }
}

function parseOptionalNonNegativeInteger(value: string | undefined, name: string): number | undefined {
  if (value === undefined || value === "") return undefined
  if (!/^\d+$/u.test(value)) throw new BadRequestException(`${name} 必须是非负整数。`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new BadRequestException(`${name} 必须是安全整数。`)
  return parsed
}

function parseOptionalPositiveInteger(value: string | undefined, name: string): number | undefined {
  const parsed = parseOptionalNonNegativeInteger(value, name)
  if (parsed === undefined) return undefined
  if (parsed <= 0) throw new BadRequestException(`${name} 必须是正整数。`)
  return parsed
}

function parseOptionalVersionFilterQuery(
  source: string | undefined,
  createdAfter: string | undefined,
  createdBefore: string | undefined,
): {
  readonly source?: "upload" | "online_edit" | "collaboration" | "restore"
  readonly createdAfter?: string
  readonly createdBefore?: string
} {
  const result: {
    source?: "upload" | "online_edit" | "collaboration" | "restore"
    createdAfter?: string
    createdBefore?: string
  } = {}
  const trimmedSource = source?.trim()
  if (trimmedSource) {
    const parsedSource = driveFileVersionSourceSchema.safeParse(trimmedSource)
    if (!parsedSource.success) throw new BadRequestException("变更来源筛选值无效。")
    result.source = parsedSource.data
  }
  const trimmedAfter = createdAfter?.trim()
  if (trimmedAfter) result.createdAfter = trimmedAfter
  const trimmedBefore = createdBefore?.trim()
  if (trimmedBefore) result.createdBefore = trimmedBefore
  return result
}

function parseOptionalSearch(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function driveBrowserPasswordRequired(): DriveBrowserPasswordRequiredDto {
  return { passwordRequired: true, message: "请输入密码。" }
}

function resolveRequestPublicAppUrl(request: AuthenticatedUserRequest): string {
  return resolvePublicAppUrl({ configuredPublicAppUrl: process.env.APP_PUBLIC_URL, request })
}

function resolveAdminPublicAppUrl(request: Request): string {
  return resolvePublicAppUrl({ configuredPublicAppUrl: process.env.APP_PUBLIC_URL, request })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function readPasswordQuery(request: Request): string | undefined {
  const value = request.query.password
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function readHeaderString(value: string | readonly string[] | undefined): string | null {
  if (typeof value === "string") return value
  return value?.join(", ") ?? null
}

function readBodyPassword(request: Request): string | undefined {
  return readPasswordFromBody(request.body)
}

function readPasswordFromBody(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  const password = value.password
  return typeof password === "string" && password.length > 0 ? password : undefined
}

function driveAccessCookieName(scope: { readonly kind: DriveAccessCookieKind; readonly publicId: string }): string {
  const encodedPublicId = Buffer.from(scope.publicId, "utf8").toString("base64url")
  return `${driveAccessCookieNamePrefix}_${scope.kind}_${encodedPublicId}`
}

function readDriveAccessCookie(
  request: Request,
  scope: { readonly kind: DriveAccessCookieKind; readonly publicId: string },
): string | undefined {
  const cookieName = driveAccessCookieName(scope)
  for (const name of [cookieName, legacyDriveAccessCookieName]) {
    const parsed = readRequestCookie(request, name)
    if (parsed) return parsed
  }
  return undefined
}

function readRequestCookie(request: Request, name: string): string | undefined {
  const cookies = (request as Request & { readonly cookies?: Record<string, unknown> }).cookies
  const parsed = cookies?.[name]
  if (typeof parsed === "string" && parsed.length > 0) return parsed
  const header = request.headers.cookie
  if (!header) return undefined
  for (const part of header.split(";")) {
    const [rawName, ...rawValue] = part.trim().split("=")
    if (rawName === name) return decodeCookieValue(rawValue.join("="))
  }
  return undefined
}

function setDriveAccessCookie(
  response: Response,
  value: string,
  scope: { readonly kind: DriveAccessCookieKind; readonly publicId: string },
): void {
  response.cookie(driveAccessCookieName(scope), value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
  })
}

function cleanPasswordUrl(request: Request): string {
  const url = new URL(request.originalUrl || request.url, "http://synapse.local")
  url.searchParams.delete("password")
  return `${url.pathname}${url.search}`
}

function decodeCookieValue(value: string): string | undefined {
  if (!value) return undefined
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function setProtectedShareContentCacheHeaders(response: Response): void {
  response.setHeader("Cache-Control", "private, no-store")
  response.setHeader("Vary", "Cookie")
}

function setShareReaderResponseHeaders(response: Response): void {
  setProtectedShareContentCacheHeaders(response)
  response.setHeader("Content-Security-Policy", DRIVE_SHARE_READER_CSP)
  response.setHeader("X-Content-Type-Options", "nosniff")
  response.setHeader("Referrer-Policy", "no-referrer")
  response.setHeader("Content-Language", "zh-CN")
}

function setProtectedSiteDenialHeaders(response: Response): void {
  response.setHeader("Cache-Control", "private, no-store")
  response.setHeader("Vary", "Cookie")
  response.setHeader("X-Content-Type-Options", "nosniff")
}

async function sendDriveFileDownload(response: Response, download: {
  readonly stream: NodeJS.ReadableStream
  readonly fileName: string
  readonly size?: bigint
  readonly contentType?: string | null
}): Promise<void> {
  response.attachment(download.fileName)
  response.setHeader("Content-Type", download.contentType || "application/octet-stream")
  response.setHeader("X-Content-Type-Options", "nosniff")
  if (download.size !== undefined) response.setHeader("Content-Length", download.size.toString())
  await pipeline(download.stream, response)
}

async function sendDriveTransfer(
  response: Response,
  transfer:
    | ({ readonly kind: "file" } & Parameters<typeof sendDriveFileDownload>[1])
    | { readonly kind: "zip"; readonly filename: string; readonly entries: AsyncIterable<{ readonly path: string; readonly storageKey: string | null }> },
  storage: DriveStoragePort,
): Promise<void> {
  if (transfer.kind === "zip") {
    await sendDriveZip(response, transfer.filename, transfer.entries, storage)
    return
  }
  await sendDriveFileDownload(response, transfer)
}

async function sendDriveRenderedAsset(response: Response, asset: {
  readonly stream: NodeJS.ReadableStream
  readonly contentType: string
  readonly size?: bigint
  readonly csp?: string
}) {
  response.setHeader("Content-Type", asset.contentType)
  response.setHeader("X-Content-Type-Options", "nosniff")
  response.setHeader("Referrer-Policy", "no-referrer")
  response.setHeader(
    "Content-Security-Policy",
    asset.csp ?? "default-src 'self' data: blob: https:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss:;",
  )
  if (asset.size !== undefined) response.setHeader("Content-Length", asset.size.toString())
  await pipeline(asset.stream, createResponseWritable(response))
}

async function sendDriveHtmlRenderedAsset(response: Response, asset: {
  readonly stream: NodeJS.ReadableStream
  readonly contentType: string
  readonly size?: bigint
  readonly csp?: string
}) {
  await sendDriveRenderedAsset(response, {
    ...asset,
    csp: asset.csp ?? DRIVE_HTML_RENDER_CSP,
  })
}

async function sendOwnerRenderedAsset(response: Response, asset: {
  readonly stream: NodeJS.ReadableStream
  readonly contentType: string
  readonly size?: bigint
  readonly csp?: string
}) {
  await sendDriveHtmlRenderedAsset(response, asset)
}

function createResponseWritable(response: Response): Writable {
  let wroteBody = false
  return new Writable({
    write(chunk, encoding, callback) {
      wroteBody = true
      if (response.write(chunk, encoding)) {
        callback()
        return
      }
      let settled = false
      const cleanup = () => {
        response.off("close", onClose)
        response.off("drain", onDrain)
        response.off("error", onError)
      }
      const settle = (error?: Error | null) => {
        if (settled) return
        settled = true
        cleanup()
        callback(error ?? undefined)
      }
      const onClose = () => settle(new Error("Response closed before drive asset finished streaming."))
      const onDrain = () => settle()
      const onError = (error: Error) => settle(error)
      response.once("close", onClose)
      response.once("drain", onDrain)
      response.once("error", onError)
    },
    final(callback) {
      response.end(callback)
    },
    destroy(error, callback) {
      if (error && wroteBody && !response.destroyed) {
        response.destroy(error instanceof Error ? error : undefined)
      }
      callback(error)
    },
  })
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  }[char] ?? char))
}

function escapeAttribute(value: string): string {
  return escapeHtml(value)
}

function renderDrivePublicStatusPage(input: { readonly title: string; readonly message: string }): string {
  const title = escapeHtml(input.title)
  const message = escapeHtml(input.message)
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
${renderDrivePublicPageCss()}
</style>
</head>
<body>
<main class="drive-public-page">
  <section class="drive-public-shell drive-public-status-shell" aria-labelledby="drive-public-status-title">
    <div class="drive-public-brand" aria-label="Synapse">
      <img class="drive-public-logo" src="/console/synapse-logo.png" alt="" width="32" height="32">
      <span class="drive-public-brand-name">Synapse</span>
    </div>
    <div class="drive-public-panel drive-public-status-panel">
      <p class="drive-public-meta">404</p>
      <h1 class="drive-public-title" id="drive-public-status-title">${title}</h1>
      <p class="drive-public-description">${message}</p>
    </div>
  </section>
</main>
</body>
</html>`
}

function sendDriveInvalidSharePage(response: Response): void {
  response.status(404).type("html").send(renderDrivePublicStatusPage({
    title: "链接已失效",
    message: "请向文件所有者确认最新链接。",
  }))
}

function sendDriveInvalidShareReaderPage(response: Response): void {
  setShareReaderResponseHeaders(response)
  response.status(404).type("html").send(renderDriveShareReaderStatusPage({
    title: "链接已失效",
    message: "请向文件所有者确认最新链接。",
  }))
}

function isNotFoundException(error: unknown): error is NotFoundException {
  return error instanceof NotFoundException
}

function renderDrivePasswordPage(input: { readonly actionPath: string; readonly error?: boolean }): string {
  const actionPath = escapeAttribute(input.actionPath)
  const error = input.error ? `<p class="drive-password-error" id="drive-password-error" role="alert">密码不正确，请重试。</p>` : ""
  const inputErrorAttributes = input.error ? ` aria-invalid="true" aria-describedby="drive-password-error"` : ""
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>此分享受密码保护</title>
<style>
${renderDrivePublicPageCss()}
</style>
</head>
<body>
<main class="drive-public-page">
  <section class="drive-public-shell drive-password-shell" aria-labelledby="drive-password-title">
    <div class="drive-public-brand" aria-label="Synapse">
      <img class="drive-public-logo" src="/console/synapse-logo.png" alt="" width="32" height="32">
      <span class="drive-public-brand-name">Synapse</span>
    </div>
    <form class="drive-public-panel drive-password-form" method="post" action="${actionPath}">
      <div class="drive-public-header">
        <h1 class="drive-public-title" id="drive-password-title">此分享受密码保护</h1>
      </div>
      <div class="drive-password-field">
        <label class="drive-password-label" for="drive-password">访问密码</label>
        <input class="drive-password-input" id="drive-password" name="password" type="password" autocomplete="current-password" required${inputErrorAttributes}>
        ${error}
      </div>
      <button class="drive-password-button" type="submit">打开分享</button>
    </form>
  </section>
</main>
</body>
</html>`
}

function isDriveSitePasswordPagePath(relativePath: string): boolean {
  return relativePath === "" || relativePath.endsWith("/") || isDriveSiteHtmlPath(relativePath)
}

function renderDrivePublicPageCss(): string {
  return `
:root {
  color-scheme: light dark;
  --background: ButtonFace;
  --foreground: CanvasText;
  --card: Canvas;
  --card-foreground: CanvasText;
  --primary: CanvasText;
  --primary-foreground: Canvas;
  --muted: Field;
  --muted-foreground: GrayText;
  --destructive: CanvasText;
  --border: ButtonBorder;
  --input: ButtonBorder;
  --ring: Highlight;
  --radius: 0.625rem;
}
* {
  box-sizing: border-box;
}
html {
  font-family: "Geist Variable", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
body {
  margin: 0;
  background: var(--background);
  color: var(--foreground);
}
.drive-public-page {
  min-height: 100vh;
  min-height: 100svh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2rem 1rem;
}
.drive-public-shell {
  width: min(100%, 24rem);
  display: grid;
  gap: 1.5rem;
}
.drive-public-brand {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
}
.drive-public-logo {
  display: block;
  width: 2rem;
  height: 2rem;
  border-radius: var(--radius);
}
.drive-public-brand-name {
  font-size: 1.125rem;
  line-height: 1.5rem;
  font-weight: 600;
}
.drive-public-panel {
  display: grid;
  gap: 1.25rem;
  padding: 1.5rem;
  border: 1px solid var(--border);
  border-radius: calc(var(--radius) + 0.25rem);
  background: var(--card);
  color: var(--card-foreground);
}
.drive-public-status-panel {
  gap: 0.5rem;
}
.drive-public-header {
  display: grid;
  gap: 0.25rem;
}
.drive-public-meta {
  margin: 0;
  color: var(--muted-foreground);
  font-size: 0.8125rem;
  line-height: 1.25rem;
  font-variant-numeric: tabular-nums;
}
.drive-public-title {
  margin: 0;
  color: var(--foreground);
  font-size: 1.125rem;
  line-height: 1.5rem;
  font-weight: 600;
  letter-spacing: 0;
}
.drive-public-description {
  margin: 0;
  max-width: 30rem;
  color: var(--muted-foreground);
  font-size: 0.875rem;
  line-height: 1.5rem;
}
.drive-password-form {
  gap: 1rem;
}
.drive-password-field {
  display: grid;
  gap: 0.5rem;
}
.drive-password-label {
  color: var(--foreground);
  font-size: 0.875rem;
  line-height: 1.25rem;
  font-weight: 500;
}
.drive-password-input {
  width: 100%;
  min-height: 2.25rem;
  border: 1px solid var(--input);
  border-radius: var(--radius);
  padding: 0.5rem 0.75rem;
  background: transparent;
  color: var(--foreground);
  font: inherit;
  font-size: 0.875rem;
  line-height: 1.25rem;
  outline: none;
}
.drive-password-input:focus-visible {
  border-color: var(--ring);
  outline: 3px solid var(--ring);
  outline-offset: 2px;
}
.drive-password-input[aria-invalid="true"] {
  border-color: var(--destructive);
}
.drive-password-input[aria-invalid="true"]:focus-visible {
  outline-color: var(--destructive);
}
.drive-password-button {
  min-height: 2.25rem;
  border: 1px solid var(--primary);
  border-radius: var(--radius);
  padding: 0.5rem 1rem;
  background: var(--primary);
  color: var(--primary-foreground);
  font: inherit;
  font-size: 0.875rem;
  line-height: 1.25rem;
  font-weight: 500;
}
.drive-password-button:hover {
  opacity: 0.9;
}
.drive-password-button:focus-visible {
  outline: 3px solid var(--ring);
  outline-offset: 2px;
}
.drive-password-button:active {
  opacity: 0.85;
}
.drive-password-button:disabled,
.drive-password-input:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}
.drive-password-error {
  margin: 0;
  color: var(--destructive);
  font-size: 0.8125rem;
  line-height: 1.25rem;
}
@media (max-width: 480px) {
  .drive-public-page {
    align-items: flex-start;
    padding: 1rem;
  }
  .drive-public-panel {
    padding: 1.25rem;
  }
}
`
}

function requireBrowsingHistoryService(history: DriveBrowsingHistoryService | undefined): DriveBrowsingHistoryService {
  if (!history) throw new Error("DriveBrowsingHistoryService is not available.")
  return history
}
