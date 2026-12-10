import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, OnApplicationBootstrap, Optional, PayloadTooLargeException, UnauthorizedException } from "@nestjs/common"
import { measureAnnotationStage, recordAnnotationMetrics } from "./drive-annotation-diagnostics"
import { AnnotationComputationCache } from "./drive-annotation-cache"
import { Cron } from "@nestjs/schedule"
import { Prisma } from "@prisma/client"
import { parseDriveSearchFilters, filterDriveSearchItems } from "@synapse/shared"
import { driveSearchQuery } from "./drive-search-query"
import { createHash, randomUUID } from "node:crypto"
import { Readable } from "node:stream"
import {
  type DriveBrowserAnnotationCapabilityDto,
  type DriveBrowserChildrenPageDto,
  type DriveBrowserSnapshotDto,
  buildOwnerDriveDownloadUrl,
  buildOwnerDriveBrowserUrl,
  buildOwnerDriveChangesUrl,
  buildShareDriveBrowserUrl,
  buildShareDriveChangesUrl,
  buildShareDriveDownloadUrl,
  buildDriveUnifiedDiffHunks,
  computeDriveTextLineDiff,
  getDriveTextDiffStats,
  inferDrivePublicAssetMimeType,
  decodeUtf8Prefix,
  buildDriveShareUrl,
  buildDriveUrlWithPassword,
  DRIVE_DEFAULT_ACCESS_SETTINGS,
  DRIVE_SHARE_UNLOCK_REQUIRED_ERROR_CODE,
  DRIVE_MAX_FILE_BYTES,
  DRIVE_FILE_VERSION_DIFF_MAX_BYTES,
  DRIVE_MAX_FILE_SIZE_LABEL,
  type DriveAccessSettingsInput,
  type DriveAccessSettingsUpdateInput,
  type DriveFolderPathEnsureInput,
  type DriveFolderPathEnsureResultDto,
  type DriveFolderUploadPrepareResult,
  type DriveFileChangeDiffDto,
  type DriveFileChangeDiffInput,
  type DriveFileChangeRevisionSummaryDto,
  type DriveFileVersionContentDto,
  type DriveFileVersionDto,
  type DriveFileVersionListInput,
  type DriveFileVersionListPageDto,
  type DriveFileVersionSource,
  type DriveFileContentUpdateResult,
  type DriveFileContentInspectResult,
  type DriveFileContentChunkResult,
  type DriveFileContentPatchResult,
  type DriveFileTextUpdateInput,
  type DriveItemDto,
  type DriveItemListInput,
  type DriveItemListPageDto,
  type DriveItemTreeEntryDto,
  type DriveItemTreeListInput,
  type DriveItemTreeListPageDto,
  type DriveReorganizationApplyInput,
  type DriveReorganizationApplyResultDto,
  type DriveReorganizationAppliedMoveDto,
  type DriveReorganizationPlannedMoveDto,
  type DriveReorganizationPreviewDto,
  type DriveReorganizationPreviewInput,
  type DriveStatsDto,
  type DriveShareDto,
  type DriveShareListPageDto,
  type DriveShareListItemDto,
  type DriveShareAccessMode,
  type DriveTrashListPageDto,
  type DriveUploadOverwriteTargetDto,
  type DriveUploadPrepareResult,
  type DriveUsageDto,
  type DriveMarkdownProjectionDto,
  type DriveCollaborationJoinContext,
  type DriveBrowserCollaborationCapabilityDto,
  type DriveCollaborationCheckpointInput,
  type DriveCollaborationCheckpointResultDto,
  type DriveDocumentImageUploadPrepareResult,
  type DriveHostedDocumentImageDto,
  isDriveTextDiffPreviewKind,
  isPlainDriveMarkdownItem,
} from "@synapse/shared"
import { AuditLogService } from "../common/audit-log.service"
import { formatAuditError } from "../common/audit-error"
import { toPrismaArgs, type PaginatedResponse, type PaginationQuery } from "../common/pagination"
import { PrismaService } from "../prisma/prisma.service"
import {
  buildDriveAccessCookie,
  computeDriveAccessExpiresAt,
  createDrivePasswordMaterial,
  decryptDrivePassword,
  verifyDriveAccessCookie,
  verifyDrivePasswordInput,
  type DrivePasswordMaterial,
} from "./drive-access-protection"
import { prepareDriveMarkdownDocument, renderPreparedDriveMarkdownDocument } from "./drive-markdown-renderer"
import { buildDriveMarkdownPreviewCacheKey, loadDriveMarkdownPreview, type CachedDriveMarkdownPreview } from "./drive-markdown-preview-cache"
import { measureDrivePreview, traceDrivePreview } from "./drive-preview-diagnostics"
import type { DriveMarkdownPdfImageReference } from "./drive-markdown-pdf-render-task"
import { DRIVE_MARKDOWN_PARSER_VERSION, driveMarkdownImageResourceKey, mapDriveMarkdownSourceRanges } from "./drive-markdown-projection"
import { DriveMarkdownProjectionService } from "./drive-markdown-projection.service"
import { DriveDocumentHostedImageService } from "./drive-document-hosted-image.service"
import { readDriveItemsBatch } from "./drive-batch-items"
import {
  extractDriveMarkdownRelativeImages,
  isSafeDriveMarkdownRasterName,
  parseDriveMarkdownRelativeImageSrc,
  type DriveMarkdownRelativeImageReference,
} from "./drive-markdown-relative-images"
import {
  createDriveFileVersion,
  createDriveFileVersionId,
  DRIVE_FILE_VERSION_SOURCE,
  driveVersionStorageKey,
  ensureCurrentDriveFileVersion,
  toDriveFileVersionDto,
} from "./drive-version-history"
import {
  DRIVE_ITEM_LIFECYCLE_STATUS,
  DRIVE_ITEM_TYPE,
  DRIVE_STORAGE_STATUS,
  DRIVE_UPLOAD_PURPOSE,
  DRIVE_UPLOAD_STATUS,
  driveMaxFileBytes,
  driveUploadUrlTtlSeconds,
} from "./drive.constants"
import { DriveLifecycleService } from "./drive-lifecycle.service"
import {
  DRIVE_OPEN_API_ARCHIVE_MAX_BYTES,
  DRIVE_OPEN_API_ARCHIVE_MAX_FILES,
  type DriveOpenApiDownloadEntry,
  type DriveOpenApiDownloadPreparationResult,
} from "./drive-open-api-download"
import { ensureDriveUsage, reserveDriveUsageBytes } from "./drive-usage"
import {
  createDriveShareId,
  driveOverwriteStorageKeyForSession,
  driveStorageKeyForItem,
  isValidDriveItemName,
} from "./drive-token"
import type { DriveStoragePort } from "./drive-storage"
import { alignDriveUtf8Start, createDriveTextChunk, decodeDriveReadCursor } from "./drive-file-chunk"
import { applyDriveFilePatch, DriveFilePatchError, type DriveFilePatchApplied, type DriveFilePatchInput } from "./drive-file-patch"
import {
  buildConsoleDriveRootBreadcrumb,
  buildConsoleDriveRootItemDto,
  buildDriveBrowserBreadcrumb,
  buildDriveBrowserItemDto,
  buildDriveBrowserPreview,
  resolveDriveBrowserPreviewKind,
  shouldCreateDriveBrowserImagePreview,
  shouldReadDriveBrowserTextPreview,
  type DriveBrowserRouteContext,
  type DriveBrowserSourceItem,
} from "./drive-browser"
import { isCommentableMarkdownItem } from "./drive-annotation-target"
import { DriveChangeLogService, type DriveChangeAppendInput } from "./drive-change-log"
import { DriveCollaborationService, type DriveCollaborationAccess } from "./drive-collaboration.service"
import { buildDriveBrowserEdit, isDriveTextEditablePreviewKind } from "./drive-editable-preview"
import {
  canUserEditShare,
  DRIVE_SHARE_ACCESS_MODE,
  normalizeDriveAccessSettings,
  normalizeDriveShareAccessMode,
  normalizeDriveShareEditorEmail,
  type NormalizedDriveAccessSettings,
} from "./drive-share-access"
import {
  toDriveItemDto,
  type DriveAdminFilters,
  type DriveAdminItemDto,
  type DriveAdminStorageSummaryDto,
  type DriveItemRecord,
  type DrivePrepareFolderUploadInput,
  type DrivePrepareUploadInput,
} from "./drive.types"

const DRIVE_VERSION_CONTENT_CACHE_MAX_BYTES = 32 * 1024 * 1024
const DRIVE_VERSION_CONTENT_CACHE_MAX_ENTRIES = 256
const DRIVE_CHANGE_OVERVIEW_MAX_REVISIONS = 10

class DriveVersionContentLruCache {
  private readonly entries = new Map<string, { readonly value: DriveFileVersionContentDto; readonly bytes: number }>()
  private totalBytes = 0

  get(key: string): DriveFileVersionContentDto | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    // Refresh MRU position
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  set(key: string, value: DriveFileVersionContentDto): void {
    const bytes = Buffer.byteLength(value.text, "utf8")
    if (bytes > DRIVE_FILE_VERSION_DIFF_MAX_BYTES) return
    const existing = this.entries.get(key)
    if (existing) {
      this.totalBytes -= existing.bytes
      this.entries.delete(key)
    }
    while (
      this.entries.size >= DRIVE_VERSION_CONTENT_CACHE_MAX_ENTRIES ||
      (this.totalBytes + bytes > DRIVE_VERSION_CONTENT_CACHE_MAX_BYTES && this.entries.size > 0)
    ) {
      const oldestKey = this.entries.keys().next().value as string | undefined
      if (!oldestKey) break
      const oldest = this.entries.get(oldestKey)
      this.entries.delete(oldestKey)
      if (oldest) this.totalBytes -= oldest.bytes
    }
    this.entries.set(key, { value, bytes })
    this.totalBytes += bytes
  }
}

type DrivePrismaClient = PrismaService | Prisma.TransactionClient

const DRIVE_FOLDER_UPLOAD_TRANSACTION_MAX_WAIT_MS = 10_000
const DRIVE_FOLDER_UPLOAD_TRANSACTION_TIMEOUT_MS = 30_000
const DRIVE_AGENT_READ_LEASE_MS = 10 * 60_000
const DRIVE_AGENT_PATCH_RECORD_MS = 24 * 60 * 60_000

type DriveReorganizationPlan = {
  readonly userId: string
  readonly planId: string
  readonly expiresAt: Date
  readonly moves: readonly DriveReorganizationPlannedMoveDto[]
  readonly skipped: readonly { readonly itemId: string; readonly reason: string }[]
}

type DriveReorganizationTargetMove = Pick<DriveReorganizationPlannedMoveDto, "itemId" | "name" | "targetParentId"> & {
  readonly type: string
}

type DrivePublicAccessResult<T> =
  | { readonly status: "ok"; readonly value: T; readonly cookie?: string }
  | { readonly status: "password_required" }

type DrivePublicShareValue = {
  readonly id: string
  readonly shareId: string
  readonly item: DriveItemDto
  readonly ownerId: string
  readonly storageKey: string | null
  readonly type: "file" | "folder"
  readonly passwordEnabled: boolean
  readonly accessMode: DriveShareAccessMode
  readonly editorEmails: readonly string[]
}

export type DriveShareAnnotationAccess = {
  readonly item: {
    readonly id: string
    readonly userId: string
    readonly name: string
    readonly type: string
    readonly mimeType: string | null
    readonly storageKey: string | null
  }
  readonly canComment: boolean
  readonly sourceShareId: string
}

export type DriveDiscussionWriteAccess = { itemId: string; actorUserId: string } & (
  | { kind: "owned" }
  | { kind: "share"; shareId: string; sourceShareId: string | null; password?: string; cookie?: string | null }
)

export type DriveAnnotationDocumentValue = {
  readonly versionId: string
  readonly epoch: string | null
  readonly sourceText: string
  readonly renderedText: string
  readonly projection: DriveMarkdownProjectionDto
}

type DriveRenderedAssetValue = {
  readonly stream: NodeJS.ReadableStream
  readonly contentType: string
  readonly size?: bigint
  readonly csp?: string
  readonly passwordProtected?: boolean
}

type DriveFolderZipEntry = {
  readonly path: string
  readonly storageKey: string | null
}

type DriveFolderZipBrowserResult = {
  readonly filename: string
  readonly entries: AsyncIterable<DriveFolderZipEntry>
}

type DriveBrowserDownloadResult = {
  readonly stream: NodeJS.ReadableStream
  readonly fileName: string
  readonly size?: bigint
  readonly contentType?: string | null
}

type DriveFileVersionDownloadAuditInput = {
  readonly fileName: string
  readonly size?: bigint
  readonly contentType?: string | null
  readonly status: "completed" | "failed"
  readonly auditContext?: DriveAuditContext
  readonly error?: unknown
}

type DriveBrowserTransferResult =
  | ({ readonly kind: "file" } & DriveBrowserDownloadResult)
  | ({ readonly kind: "zip" } & DriveFolderZipBrowserResult)

export type DriveMarkdownPdfSource = {
  readonly itemId: string
  readonly name: string
  readonly sourceText: string
  readonly allowStandaloneRawImages: boolean
  readonly relativeImages: ReadonlyMap<string, {
    readonly storageKey: string
    readonly size: bigint
    readonly mimeType: string | null
  }>
  readonly resolveRelativeImages?: (
    images: readonly DriveMarkdownPdfImageReference[],
    authorizationImages: readonly DriveMarkdownPdfImageReference[],
    signal: AbortSignal,
  ) => Promise<ReadonlyMap<string, {
    readonly storageKey: string
    readonly size: bigint
    readonly mimeType: string | null
  }>>
  readonly relativeImageAuthorizationText?: string
}

type PreparedUploadRecord = {
  readonly item: DriveItemRecord
  readonly overwrite: DriveUploadOverwriteTargetDto | null
  readonly session: {
    readonly id: string
    readonly itemId: string
    readonly storageKey: string
    readonly expectedSize: bigint
    readonly reservedBytes: bigint
  }
}

type DriveBrowserChildrenPageInput = {
  readonly offset?: number
  readonly limit?: number
}

type DrivePublicLinksPageInput = {
  readonly offset?: number
  readonly limit?: number
  readonly search?: string
}

type DriveBrowserChildrenResult = {
  readonly items: readonly DriveItemRecordWithStorage[]
  readonly page: DriveBrowserChildrenPageDto
}

type ResolvedDriveMarkdownRelativeImage = {
  readonly reference: DriveMarkdownRelativeImageReference
  readonly item: DriveItemRecordWithStorage | null
}

type DriveItemRecordWithStorage = DriveItemRecord & {
  readonly userId: string
  readonly storageKey: string | null
}

type DriveAuditContext = {
  readonly ipAddress?: string
}

const driveItemWithShares = {
  shares: {
    where: { enabled: true },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      shareId: true,
      enabled: true,
      passwordEnabled: true,
      expiresAt: true,
      accessMode: true,
      editors: {
        select: { email: true },
        orderBy: { email: "asc" },
      },
    },
  },
} as const

const driveShareWithEditors = {
  editors: {
    select: { email: true },
    orderBy: { email: "asc" },
  },
} as const

const DRIVE_BROWSER_CHILDREN_DEFAULT_LIMIT = 100
const DRIVE_BROWSER_CHILDREN_MAX_LIMIT = 200
const DRIVE_ITEM_LIST_DEFAULT_LIMIT = 100
const DRIVE_ITEM_LIST_MAX_LIMIT = 200
const DRIVE_ITEM_TREE_DEFAULT_LIMIT = 500
const DRIVE_ITEM_TREE_MAX_LIMIT = 2000
const DRIVE_REORGANIZATION_PLAN_TTL_MS = 5 * 60 * 1000
const DRIVE_REORGANIZATION_AUDIT_MOVE_LIMIT = 100
const DRIVE_MARKDOWN_IMAGE_PATH_MAX_SEGMENTS = 64
const DRIVE_MARKDOWN_SHARE_CACHE_MAX_ENTRIES = 128

function resolveShareAccessSettingsBase(
  existing: {
    readonly passwordEnabled: boolean
    readonly accessMode: string
    readonly editors?: readonly { readonly email: string }[]
  } | null,
  settings: DriveAccessSettingsUpdateInput | undefined,
): DriveAccessSettingsUpdateInput {
  const base = existing
    ? {
        passwordEnabled: existing.passwordEnabled,
        accessMode: normalizeDriveShareAccessMode(existing.accessMode),
        editorEmails: existing.editors?.map((editor) => editor.email) ?? [],
      }
    : DRIVE_DEFAULT_ACCESS_SETTINGS
  return {
    ...base,
    ...settings,
  }
}

function isExpiredDriveShare(share: { readonly expiresAt: Date | null } | null, now = new Date()): boolean {
  return Boolean(share?.expiresAt && share.expiresAt <= now)
}

type DriveItemTreeQueryRow = {
  readonly ancestors?: readonly import("@synapse/shared").DriveItemAncestorDto[]
  readonly id: string | null
  readonly parentId: string | null
  readonly type: string | null
  readonly name: string | null
  readonly size: bigint | null
  readonly mimeType: string | null
  readonly storageStatus: string | null
  readonly createdAt: Date | null
  readonly updatedAt: Date | null
  readonly path: string | null
  readonly depth: number | null
  readonly activeShareId: string | null
  readonly total: bigint | number
  readonly fileCount: bigint | number
  readonly folderCount: bigint | number
}

type DriveItemTreeEntryQueryRow = DriveItemTreeQueryRow & {
  readonly id: string
  readonly type: string
  readonly name: string
  readonly size: bigint
  readonly storageStatus: string
  readonly createdAt: Date
  readonly updatedAt: Date
  readonly path: string
  readonly depth: number
}

@Injectable()
export class DriveService implements OnApplicationBootstrap {
  private readonly accessSecret = readUserAccessJwtSecret(process.env)
  private readonly logger = new Logger(DriveService.name)
  private readonly reorganizationPlans = new Map<string, DriveReorganizationPlan>()
  private readonly markdownShareImageIds = new Map<string, ReadonlySet<string>>()
  private readonly markdownPreviews = new AnnotationComputationCache<CachedDriveMarkdownPreview>({
    maxEntries: 16,
    maxBytes: 32 * 1024 * 1024,
    sizeOf: (value) => estimatePreparedMarkdownBytes(value.document),
  })
  private readonly annotationDocuments = new AnnotationComputationCache<Pick<DriveAnnotationDocumentValue, "sourceText" | "renderedText" | "projection">>({
    maxEntries: 16,
    maxBytes: 32 * 1024 * 1024,
    sizeOf: (document) => estimatePreparedMarkdownBytes(document),
  })

  constructor(
    private readonly prisma: PrismaService,
    @Inject("DriveStoragePort") private readonly storage: DriveStoragePort,
    @Optional() private readonly auditLog?: AuditLogService,
    @Optional() private readonly lifecycle?: DriveLifecycleService,
    @Optional() private readonly changes?: DriveChangeLogService,
    @Optional() private readonly projections?: DriveMarkdownProjectionService,
    @Optional() private readonly collaboration?: DriveCollaborationService,
    @Optional() private readonly hostedDocumentImages?: DriveDocumentHostedImageService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.backfillLegacyDriveAccessProtection()
  }

  @Cron("0 * * * *")
  async cleanupAgentFileToolRecords(): Promise<void> {
    const now = new Date()
    await Promise.all([
      this.prisma.driveFileReadLease.deleteMany({ where: { expiresAt: { lte: now } } }),
      this.prisma.driveFilePatchRequest.deleteMany({ where: { expiresAt: { lte: now } } }),
    ])
  }

  async listItems(userId: string, parentId: string | null): Promise<DriveItemDto[]> {
    const page = await this.listItemsPage(userId, parentId, { offset: 0, limit: DRIVE_ITEM_LIST_DEFAULT_LIMIT })
    return [...page.items]
  }

  async listItemsPage(userId: string, parentId: string | null, input: DriveItemListInput = {}): Promise<DriveItemListPageDto> {
    if (parentId) await this.requireOwnedFolder(userId, parentId)
    const page = normalizeDriveItemListPage(input)
    const items = await this.prisma.driveItem.findMany({
      where: ordinaryDriveItemWhere({ userId, parentId }),
      include: driveItemWithShares,
      orderBy: [{ type: "asc" }, { createdAt: "desc" }],
      skip: page.offset,
      take: page.limit + 1,
    })
    return {
      items: items.slice(0, page.limit).map(toDriveItemDto),
      page: buildDriveBrowserChildrenPage(page, items.length),
    }
  }

  async getItem(userId: string, itemId: string): Promise<DriveItemDto> {
    return toDriveItemDto(await this.requireOwnedItem(userId, itemId))
  }

  getItemsBatch(userId: string, itemIds: readonly string[]) {
    return readDriveItemsBatch(this.prisma, userId, itemIds, ordinaryDriveItemWhere({ userId }), driveItemWithShares)
  }

  async listFileVersions(userId: string, itemId: string, input: DriveFileVersionListInput = {}): Promise<DriveFileVersionListPageDto> {
    const item = await this.requireOwnedFile(userId, itemId)
    const page = normalizeDrivePublicLinksPage(input)
    const where = buildDriveFileVersionWhere({ itemId: item.id, userId, deletedAt: null }, input)
    const [versions, total] = await this.prisma.$transaction([
      this.prisma.driveFileVersion.findMany({
        where,
        orderBy: { versionNumber: "desc" },
        skip: page.offset,
        take: page.limit + 1,
      }),
      this.prisma.driveFileVersion.count({ where }),
    ])
    const pageRows = versions.slice(0, page.limit)
    const pageInfo = buildDrivePublicLinksPage(page, versions.length)
    const hasFilter = Boolean(input.source || input.createdAfter || input.createdBefore)
    const oldestInPage = pageRows[pageRows.length - 1]
    const precedingRow = oldestInPage && (hasFilter || pageInfo.hasMore)
      ? await this.findPrecedingComparableVersion(userId, item.id, oldestInPage.versionNumber)
      : null
    return {
      items: pageRows.map((version) => toDriveFileVersionDto(version, item.storageKey)),
      total,
      page: pageInfo,
      ...(precedingRow ? { precedingVersion: toDriveFileVersionDto(precedingRow, item.storageKey) } : {}),
    }
  }

  async restoreFileVersion(userId: string, itemId: string, versionId: string, auditContext: DriveAuditContext = {}): Promise<DriveItemDto> {
    const item = await this.requireOwnedFile(userId, itemId)
    const version = await this.requireOwnedFileVersion(userId, item.id, versionId)
    this.assertFileVersionNotCleanupPending(version)
    if (item.storageKey === version.storageKey) throw new BadRequestException("不能恢复当前版本。")
    await this.collaboration?.prepareExternalChange(item.id)
    const nextVersionId = createDriveFileVersionId()
    const nextStorageKey = driveVersionStorageKey(item.id, nextVersionId)
    let copied = false
    let committed = false
    try {
      await this.storage.copyObject({
        fromKey: version.storageKey,
        toKey: nextStorageKey,
        contentType: version.mimeType,
      })
      copied = true
      const result = await this.prisma.$transaction(async (tx) => {
        await lockDriveItemMutation(tx, item.id)
        const currentItem = await tx.driveItem.findFirst({
          where: { id: item.id, userId, deletedAt: null, lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active },
          select: { id: true, userId: true, storageKey: true, size: true, mimeType: true, updatedAt: true },
        })
        if (!currentItem || currentItem.storageKey !== item.storageKey) throw new ConflictException("文件已有新内容。")
        await ensureCurrentDriveFileVersion(tx, { item: currentItem })
        await reserveDriveUsageBytes(tx, userId, version.size)
        await createDriveFileVersion(tx, {
          id: nextVersionId,
          itemId: item.id,
          userId,
          storageKey: nextStorageKey,
          size: version.size,
          mimeType: version.mimeType,
          source: DRIVE_FILE_VERSION_SOURCE.restore,
          etag: version.etag,
          restoredFromVersionId: version.id,
          createdBy: userId,
        })
        await updateDriveUsageAfterUploadCompletion(tx, userId, {
          reservedBytes: version.size,
          usedBytesDelta: version.size,
        })
        const restored = await tx.driveItem.update({
          where: { id: item.id },
          data: {
            storageKey: nextStorageKey,
            size: version.size,
            mimeType: version.mimeType,
            storageStatus: DRIVE_STORAGE_STATUS.active,
            uploadStatus: DRIVE_UPLOAD_STATUS.completed,
          },
          include: driveItemWithShares,
        })
        await this.recordDriveChange({
          userId,
          itemId: restored.id,
          parentId: restored.parentId,
          type: "content_updated",
          versionId: nextVersionId,
          etag: version.etag,
          name: restored.name,
          actor: userId,
        }, tx)
        const collaborationEpoch = await this.collaboration?.replaceEpochInTransaction(tx, restored.id, nextVersionId)
        return { restored, collaborationEpoch }
      })
      committed = true
      if (result.collaborationEpoch) this.collaboration?.finalizeExternalChange(result.restored.id, result.collaborationEpoch, nextVersionId)
      await this.recordDriveAudit({
        userId,
        action: "drive.file_version.restore",
        targetType: "drive.fileVersion",
        targetId: version.id,
        detail: { userId, itemId: item.id, versionId: version.id, restoredItemId: result.restored.id },
        ipAddress: auditContext.ipAddress,
      })
      return toDriveItemDto(result.restored)
    } catch (error) {
      if (copied && !committed) await this.deleteTemporaryUploadObject(nextStorageKey)
      if (!committed) this.collaboration?.resumeExternalChange(item.id)
      throw error
    }
  }

  async updateOwnerFileText(
    userId: string,
    itemId: string,
    input: DriveFileTextUpdateInput,
    auditContext: DriveAuditContext = {},
  ): Promise<DriveFileContentUpdateResult> {
    const item = await this.requireOwnedFile(userId, itemId) as DriveItemRecordWithStorage
    this.assertActiveBrowserItem(item)
    return this.commitTextFileChange({
      ownerId: userId,
      actorUserId: userId,
      item,
      input,
      auditContext,
      auditAction: "drive.file.edit",
    })
  }

  async inspectOwnerFileContent(userId: string, itemId: string): Promise<DriveFileContentInspectResult> {
    const { item, version } = await this.requireOwnerTextVersion(userId, itemId)
    return {
      itemId: item.id,
      name: item.name,
      kind: resolveDriveBrowserPreviewKind(toDriveBrowserSourceItem(item)) as DriveFileContentInspectResult["kind"],
      sizeBytes: Number(version.size),
      versionId: version.id,
      editable: true,
    }
  }

  async readOwnerFileContentChunk(userId: string, itemId: string, input: {
    readonly versionId: string
    readonly cursor?: string
    readonly start?: "beginning" | "tail" | "around"
    readonly anchorByte?: number
  }): Promise<DriveFileContentChunkResult> {
    const item = await this.requireOwnedFile(userId, itemId) as DriveItemRecordWithStorage
    this.assertActiveBrowserItem(item)
    this.assertAgentEditableTextFile(item)
    let cursor: ReturnType<typeof decodeDriveReadCursor> | null = null
    if (input.cursor) {
      try { cursor = decodeDriveReadCursor(input.cursor) }
      catch { throw new BadRequestException({ code: "DRIVE_FILE_READ_CURSOR_INVALID", message: "读取游标无效，请重新检查文件。" }) }
    }
    if (cursor && (input.start !== undefined || input.anchorByte !== undefined)) throw new BadRequestException("游标续读不能同时指定起点或锚点。")
    const mode = cursor ? "beginning" : input.start ?? "beginning"
    const version = await this.prisma.driveFileVersion.findFirst({
      where: { id: input.versionId, itemId, userId, deletedAt: null, deletePending: false },
      select: { id: true, size: true, storageKey: true },
    })
    if (!version) throw driveReadSnapshotExpired()
    const totalBytes = Number(version.size)
    if (!Number.isSafeInteger(totalBytes) || totalBytes < 0) throw new BadRequestException("文件大小无效。")
    if (mode === "around" && (!Number.isSafeInteger(input.anchorByte) || input.anchorByte! < 0 || input.anchorByte! > totalBytes)) {
      throw new BadRequestException("around 需要补丁返回的有效 anchorByte。")
    }
    if (mode !== "around" && input.anchorByte !== undefined) throw new BadRequestException("只有 around 可以指定 anchorByte。")
    const now = new Date()
    const expiresAt = new Date(now.getTime() + DRIVE_AGENT_READ_LEASE_MS)
    const lease = await this.prisma.$transaction(async (tx) => {
      await lockDriveItemMutation(tx, itemId)
      if (cursor) {
        const updated = await tx.driveFileReadLease.updateMany({
          where: { id: cursor.leaseId, userId, itemId, versionId: version.id, expiresAt: { gt: now }, version: { deletedAt: null, deletePending: false } },
          data: { expiresAt },
        })
        if (updated.count !== 1) throw driveReadSnapshotExpired()
        return { id: cursor.leaseId }
      }
      const active = await tx.driveFileVersion.findFirst({ where: { id: version.id, itemId, userId, deletedAt: null, deletePending: false }, select: { id: true } })
      if (!active) throw driveReadSnapshotExpired()
      return tx.driveFileReadLease.create({ data: { userId, itemId, versionId: version.id, expiresAt }, select: { id: true } })
    })
    const requestedStart = cursor?.offset ?? (mode === "tail" ? Math.max(0, totalBytes - 8192) : mode === "around" ? Math.max(0, input.anchorByte! - 256) : 0)
    if (requestedStart > totalBytes) throw new BadRequestException("游标位置超出文件范围。")
    const endExclusive = mode === "tail" ? totalBytes : Math.min(totalBytes, requestedStart + 8196)
    let source: Buffer<ArrayBufferLike> = Buffer.alloc(0)
    let sourceStartByte = requestedStart
    if (requestedStart < endExclusive) {
      const range = await this.storage.getObjectRange({ key: version.storageKey, start: requestedStart, endExclusive })
      if (range.totalSize !== version.size || range.body.length !== endExclusive - requestedStart) throw driveReadSnapshotExpired()
      const skipped = cursor ? 0 : alignDriveUtf8Start(range.body)
      source = range.body.subarray(skipped)
      sourceStartByte += skipped
    }
    return createDriveTextChunk({
      itemId,
      versionId: version.id,
      leaseId: lease.id,
      source,
      sourceStartByte,
      totalBytes,
      mode,
      ...(mode === "around" ? { anchorByte: input.anchorByte } : {}),
    })
  }

  async patchOwnerFileContent(userId: string, itemId: string, input: DriveFilePatchInput, auditContext: DriveAuditContext = {}): Promise<DriveFileContentPatchResult> {
    const item = await this.requireOwnedFile(userId, itemId) as DriveItemRecordWithStorage
    this.assertActiveBrowserItem(item)
    this.assertAgentEditableTextFile(item)
    const requestHash = createHash("sha256").update(JSON.stringify({
      baseVersionId: input.baseVersionId,
      operations: input.operations.map((operation) => operation.type === "append"
        ? [operation.type, operation.text]
        : [operation.type, operation.target.exact, operation.target.prefix ?? "", operation.target.suffix ?? "", operation.text]),
    })).digest("hex")
    await this.prisma.driveFilePatchRequest.deleteMany({ where: { userId, itemId, idempotencyKey: input.idempotencyKey, expiresAt: { lte: new Date() } } })
    const prior = await this.findDrivePatchResult(userId, itemId, input.idempotencyKey, requestHash)
    if (prior) return prior
    const current = await this.requireOwnerTextVersion(userId, itemId)
    if (current.version.id !== input.baseVersionId) throw driveFileContentStaleConflict(current.version.id)
    const source = await readDriveExactText(this.storage, current.version.storageKey, current.version.size)
    let patch: ReturnType<typeof applyDriveFilePatch>
    try {
      patch = applyDriveFilePatch(source, input.operations)
    } catch (error) {
      if (error instanceof DriveFilePatchError) throw new BadRequestException({ code: error.code, message: error.message, ...error.details })
      throw error
    }
    let result: DriveFileContentUpdateResult
    try {
      result = await this.commitTextFileChange({
        ownerId: userId,
        actorUserId: userId,
        item,
        input: { contentType: "text", text: patch.text, baseVersionId: input.baseVersionId },
        auditContext,
        auditAction: "drive.file.patch",
        patchRecord: { idempotencyKey: input.idempotencyKey, requestHash, applied: patch.applied },
      })
    } catch (error) {
      const committed = await this.findDrivePatchResult(userId, itemId, input.idempotencyKey, requestHash)
      if (committed) return committed
      throw error
    }
    return {
      itemId,
      previousVersionId: input.baseVersionId,
      versionId: result.version.id,
      sizeBytes: patch.sizeBytes,
      appliedCount: patch.applied.length,
      applied: patch.applied,
    }
  }

  private async findDrivePatchResult(userId: string, itemId: string, idempotencyKey: string, requestHash: string): Promise<DriveFileContentPatchResult | null> {
    const record = await this.prisma.driveFilePatchRequest.findUnique({ where: { userId_itemId_idempotencyKey: { userId, itemId, idempotencyKey } } })
    if (!record || record.expiresAt <= new Date()) return null
    if (record.requestHash !== requestHash) throw new ConflictException({ code: "DRIVE_FILE_PATCH_IDEMPOTENCY_CONFLICT", message: "同一幂等键对应不同补丁，请更换 key。" })
    const applied = record.applied as DriveFilePatchApplied[]
    return { itemId, previousVersionId: record.previousVersionId, versionId: record.versionId, sizeBytes: Number(record.sizeBytes), appliedCount: applied.length, applied }
  }

  private async requireOwnerTextVersion(userId: string, itemId: string) {
    const item = await this.requireOwnedFile(userId, itemId) as DriveItemRecordWithStorage
    this.assertActiveBrowserItem(item)
    this.assertAgentEditableTextFile(item)
    const version = await this.prisma.driveFileVersion.findFirst({
      where: { itemId, userId, storageKey: item.storageKey!, deletedAt: null, deletePending: false },
      select: { id: true, storageKey: true, size: true },
    })
    if (!version) throw new BadRequestException({ code: "DRIVE_FILE_CONTENT_NO_VERSION", message: "文件没有可读取的已保存版本。" })
    return { item, version }
  }

  async updateShareFileText(input: {
    readonly actorUserId: string
    readonly shareId: string
    readonly itemId?: string | null
    readonly password?: string
    readonly cookie?: string
    readonly accessCookie?: string
    readonly body: DriveFileTextUpdateInput
    readonly auditContext?: DriveAuditContext
  }): Promise<DriveFileContentUpdateResult> {
    const { share, current } = await this.requireEditableShareFile(input)
    if (input.actorUserId !== share.ownerId && isPlainDriveMarkdownItem(current)) {
      await this.assertShareMarkdownRelativeImageEditAllowed({
        share,
        item: current,
        nextMarkdown: input.body.text,
      })
    }
    return this.commitTextFileChange({
      ownerId: share.ownerId,
      actorUserId: input.actorUserId,
      item: current,
      input: input.body,
      auditContext: input.auditContext ?? {},
      auditAction: "drive.share_file.edit",
      shareRecordId: share.id,
      shareId: share.shareId,
    })
  }

  async prepareOwnerDocumentImageUpload(userId: string, itemId: string, input: {
    readonly name: string
    readonly size: string
    readonly mimeType: string
  }): Promise<DriveDocumentImageUploadPrepareResult> {
    const item = await this.requireOwnedFile(userId, itemId) as DriveItemRecordWithStorage
    this.assertDocumentImageUploadTarget(item)
    return this.requireHostedDocumentImages().prepareUpload({ actorUserId: userId, sourceItemId: item.id, ...input })
  }

  async completeOwnerDocumentImageUpload(userId: string, itemId: string, sessionId: string): Promise<DriveHostedDocumentImageDto> {
    const item = await this.requireOwnedFile(userId, itemId) as DriveItemRecordWithStorage
    this.assertDocumentImageUploadTarget(item)
    return this.requireHostedDocumentImages().completeUpload({ actorUserId: userId, sourceItemId: item.id, sessionId })
  }

  async cancelOwnerDocumentImageUpload(userId: string, itemId: string, sessionId: string): Promise<{ readonly ok: true }> {
    const item = await this.requireOwnedFile(userId, itemId) as DriveItemRecordWithStorage
    this.assertDocumentImageUploadTarget(item)
    return this.requireHostedDocumentImages().cancelUpload({ actorUserId: userId, sourceItemId: item.id, sessionId })
  }

  async prepareShareDocumentImageUpload(input: {
    readonly actorUserId: string
    readonly shareId: string
    readonly itemId?: string | null
    readonly cookie?: string
    readonly name: string
    readonly size: string
    readonly mimeType: string
  }): Promise<DriveDocumentImageUploadPrepareResult> {
    const { current } = await this.requireEditableShareFile(input)
    this.assertDocumentImageUploadTarget(current)
    return this.requireHostedDocumentImages().prepareUpload({ actorUserId: input.actorUserId, sourceItemId: current.id, name: input.name, size: input.size, mimeType: input.mimeType })
  }

  async completeShareDocumentImageUpload(input: {
    readonly actorUserId: string
    readonly shareId: string
    readonly itemId?: string | null
    readonly cookie?: string
    readonly sessionId: string
  }): Promise<DriveHostedDocumentImageDto> {
    const { current } = await this.requireEditableShareFile(input)
    this.assertDocumentImageUploadTarget(current)
    return this.requireHostedDocumentImages().completeUpload({ actorUserId: input.actorUserId, sourceItemId: current.id, sessionId: input.sessionId })
  }

  async cancelShareDocumentImageUpload(input: {
    readonly actorUserId: string
    readonly shareId: string
    readonly itemId?: string | null
    readonly cookie?: string
    readonly sessionId: string
  }): Promise<{ readonly ok: true }> {
    const { current } = await this.requireEditableShareFile(input)
    this.assertDocumentImageUploadTarget(current)
    return this.requireHostedDocumentImages().cancelUpload({ actorUserId: input.actorUserId, sourceItemId: current.id, sessionId: input.sessionId })
  }

  async deleteFileVersion(userId: string, itemId: string, versionId: string, auditContext: DriveAuditContext = {}): Promise<{ readonly ok: true; readonly deletePending?: boolean }> {
    const item = await this.requireOwnedFile(userId, itemId)
    const version = await this.requireOwnedFileVersion(userId, item.id, versionId)
    this.assertFileVersionNotCleanupPending(version)
    if (item.storageKey === version.storageKey) throw new BadRequestException("不能删除当前版本。")
    const leaseCheckTime = new Date()
    const claimed = await this.prisma.$transaction(async (tx) => {
      await lockDriveItemMutation(tx, item.id)
      return tx.driveFileVersion.updateMany({
      where: {
        id: version.id,
        itemId: item.id,
        userId,
        deletedAt: null,
        deletePending: false,
        openApiGrantEntries: { none: { grant: { leaseUntil: { gt: leaseCheckTime } } } },
        agentReadLeases: { none: { expiresAt: { gt: leaseCheckTime } } },
      },
      data: { deletePending: true },
      })
    })
    if (claimed.count === 0) {
      const latest = await this.prisma.driveFileVersion.findUnique({ where: { id: version.id }, select: { deletePending: true, deletedAt: true } })
      if (!latest || latest.deletePending || latest.deletedAt) throw new BadRequestException("历史版本正在清理中。")
      const activeGrantCount = await this.prisma.openApiDownloadGrantEntry.count({
        where: { driveFileVersionId: version.id, grant: { leaseUntil: { gt: leaseCheckTime } } },
      })
      if (activeGrantCount > 0) throw new BadRequestException("版本正在被临时下载使用。")
      const activeReadCount = await this.prisma.driveFileReadLease.count({ where: { versionId: version.id, expiresAt: { gt: leaseCheckTime } } })
      if (activeReadCount > 0) throw new BadRequestException("版本正在被分段读取使用。")
      return { ok: true, deletePending: true }
    }
    let deletePending = false
    try {
      await this.storage.deleteObject(version.storageKey)
      const finalized = await this.finalizeFileVersionDelete({
        userId,
        itemId: item.id,
        versionId: version.id,
        size: version.size,
      })
      if (!finalized) return { ok: true }
    } catch (error) {
      deletePending = true
      this.logger.warn({
        itemId: item.id,
        versionId: version.id,
        storageKeyLength: version.storageKey.length,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: formatAuditError(error),
      }, "Drive file version object delete failed")
    }
    await this.recordDriveAudit({
      userId,
      action: "drive.file_version.delete",
      targetType: "drive.fileVersion",
      targetId: version.id,
      detail: { userId, itemId: item.id, versionId: version.id, size: version.size.toString(), deletePending },
      ipAddress: auditContext.ipAddress,
    })
    return deletePending ? { ok: true, deletePending: true } : { ok: true }
  }

  async getFileVersionContent(userId: string, itemId: string, versionId: string): Promise<DriveFileVersionContentDto> {
    const item = await this.requireOwnedFile(userId, itemId)
    const previewKind = resolveDriveBrowserPreviewKind(toDriveBrowserSourceItem(item))
    if (!isDriveTextDiffPreviewKind(previewKind)) {
      throw new BadRequestException("该文件类型暂不支持查看文本变更历史。")
    }
    const version = await this.requireOwnedFileVersion(userId, item.id, versionId)
    this.assertFileVersionNotCleanupPending(version)
    return this.readTextFileVersionContent(item.id, version)
  }

  async listShareFileVersions(input: {
    readonly shareId: string
    readonly itemId?: string | null
    readonly password?: string
    readonly cookie?: string
    readonly offset?: number
    readonly limit?: number
    readonly source?: DriveFileVersionSource
    readonly createdAfter?: string
    readonly createdBefore?: string
  }): Promise<DriveFileVersionListPageDto> {
    const { share, current } = await this.resolveShareFileForVersions(input)
    const page = normalizeDrivePublicLinksPage({ offset: input.offset, limit: input.limit })
    const where = buildDriveFileVersionWhere({
      itemId: current.id,
      userId: share.ownerId,
      deletedAt: null,
      deletePending: false,
    }, input)
    const [versions, total] = await this.prisma.$transaction([
      this.prisma.driveFileVersion.findMany({
        where,
        orderBy: { versionNumber: "desc" },
        skip: page.offset,
        take: page.limit + 1,
      }),
      this.prisma.driveFileVersion.count({ where }),
    ])
    const pageRows = versions.slice(0, page.limit)
    const pageInfo = buildDrivePublicLinksPage(page, versions.length)
    const hasFilter = Boolean(input.source || input.createdAfter || input.createdBefore)
    const oldestInPage = pageRows[pageRows.length - 1]
    const precedingRow = oldestInPage && (hasFilter || pageInfo.hasMore)
      ? await this.findPrecedingComparableVersion(share.ownerId, current.id, oldestInPage.versionNumber)
      : null
    return {
      items: pageRows.map((version) => ({
        ...toDriveFileVersionDto(version, current.storageKey),
        createdBy: null,
      })),
      total,
      page: pageInfo,
      ...(precedingRow
        ? {
            precedingVersion: {
              ...toDriveFileVersionDto(precedingRow, current.storageKey),
              createdBy: null,
            },
          }
        : {}),
    }
  }

  async getShareFileVersionContent(input: {
    readonly shareId: string
    readonly itemId?: string | null
    readonly versionId: string
    readonly password?: string
    readonly cookie?: string
  }): Promise<DriveFileVersionContentDto> {
    const { share, current } = await this.resolveShareFileForVersions(input)
    const previewKind = resolveDriveBrowserPreviewKind(toDriveBrowserSourceItem(current))
    if (!isDriveTextDiffPreviewKind(previewKind)) {
      throw new BadRequestException("该文件类型暂不支持查看文本变更历史。")
    }
    const version = await this.requireActiveShareFileVersion(share.ownerId, current.id, input.versionId)
    return this.readTextFileVersionContent(current.id, version)
  }

  async getFileChangeDiff(
    userId: string,
    itemId: string,
    input: Omit<DriveFileChangeDiffInput, "target" | "itemId"> = {},
  ): Promise<DriveFileChangeDiffDto> {
    const item = await this.requireOwnedFile(userId, itemId)
    return this.computeDocumentChangeDiff({
      ownerId: userId,
      item,
      redactCreatedBy: false,
      changesUrl: buildOwnerDriveChangesUrl(item.id),
      input,
    })
  }

  async getShareFileChangeDiff(input: {
    readonly shareId: string
    readonly itemId?: string | null
    readonly password?: string
    readonly cookie?: string
    readonly diff?: Omit<DriveFileChangeDiffInput, "target" | "itemId">
  }): Promise<DriveFileChangeDiffDto> {
    const { share, current } = await this.resolveShareFileForVersions(input)
    const shareChildItemId = share.item.type === DRIVE_ITEM_TYPE.folder ? current.id : null
    return this.computeDocumentChangeDiff({
      ownerId: share.ownerId,
      item: current,
      redactCreatedBy: true,
      changesUrl: buildShareDriveChangesUrl(input.shareId, shareChildItemId),
      input: input.diff ?? {},
    })
  }

  async openShareFileVersionDownload(input: {
    readonly shareId: string
    readonly itemId?: string | null
    readonly versionId: string
    readonly password?: string
    readonly cookie?: string
  }): Promise<DriveBrowserDownloadResult & { readonly passwordProtected: boolean }> {
    const { share, current } = await this.resolveShareFileForVersions(input)
    const version = await this.requireActiveShareFileVersion(share.ownerId, current.id, input.versionId)
    const object = await this.storage.getObjectStream({ key: version.storageKey })
    return {
      stream: object.stream,
      fileName: versionFileName(current.name, version.versionNumber),
      size: object.size ?? version.size,
      contentType: object.contentType ?? version.mimeType,
      passwordProtected: share.passwordEnabled,
    }
  }

  private async resolveShareFileForVersions(input: {
    readonly shareId: string
    readonly itemId?: string | null
    readonly password?: string
    readonly cookie?: string
  }): Promise<{ readonly share: DrivePublicShareValue; readonly current: DriveItemRecordWithStorage }> {
    const access = await this.resolvePublicShareAccess({
      shareId: input.shareId,
      password: input.password,
      cookie: input.cookie,
    })
    if (access.status === "password_required") throw createDriveShareUnlockRequiredException()
    const { current } = await this.resolveShareBrowserCurrent(access.value, input.itemId)
    if (current.type !== DRIVE_ITEM_TYPE.file) throw new BadRequestException("目标不是文件。")
    return { share: access.value, current }
  }

  private async findPrecedingComparableVersion(ownerId: string, itemId: string, versionNumber: number) {
    return this.prisma.driveFileVersion.findFirst({
      where: {
        itemId,
        userId: ownerId,
        deletedAt: null,
        deletePending: false,
        versionNumber: { lt: versionNumber },
      },
      orderBy: { versionNumber: "desc" },
    })
  }

  private readonly versionContentCache = new DriveVersionContentLruCache()

  private async computeDocumentChangeDiff(params: {
    readonly ownerId: string
    readonly item: DriveItemRecordWithStorage
    readonly redactCreatedBy: boolean
    readonly changesUrl: string
    readonly input: Omit<DriveFileChangeDiffInput, "target" | "itemId">
  }): Promise<DriveFileChangeDiffDto> {
    const { ownerId, item, redactCreatedBy, changesUrl, input } = params
    const previewKind = resolveDriveBrowserPreviewKind(toDriveBrowserSourceItem(item))
    if (!isDriveTextDiffPreviewKind(previewKind)) {
      throw new BadRequestException("该文件类型暂不支持查看文本变更历史。")
    }

    const hasVersionId = Boolean(input.versionId)
    const hasRangeIds = Boolean(input.baseVersionId || input.targetVersionId)
    const hasRecentCount = input.recentCount !== undefined
    const hasPeriodFilters = Boolean(input.source || input.createdAfter || input.createdBefore)
    if (hasVersionId && hasRangeIds) {
      throw new BadRequestException("不能同时指定 versionId 与 baseVersionId / targetVersionId。")
    }
    if (hasRecentCount && (hasVersionId || hasRangeIds)) {
      throw new BadRequestException("recentCount 概览模式不能与 versionId / baseVersionId / targetVersionId 同时使用。")
    }
    if ((hasVersionId || hasRangeIds) && hasPeriodFilters) {
      throw new BadRequestException("按版本 ID 对比时不能同时传入时间或来源筛选参数。")
    }

    const baseActiveWhere = {
      itemId: item.id,
      userId: ownerId,
      deletedAt: null,
      deletePending: false,
    }

    const mapVersion = (row: Awaited<ReturnType<typeof this.requireActiveShareFileVersion>>): DriveFileVersionDto => {
      const dto = toDriveFileVersionDto(row, item.storageKey)
      return redactCreatedBy ? { ...dto, createdBy: null } : dto
    }

    const includeMarkdownHeadings = previewKind === "markdown"

    if (hasRecentCount) {
      const limit = Math.max(1, Math.min(DRIVE_CHANGE_OVERVIEW_MAX_REVISIONS, Math.floor(input.recentCount!)))
      const where = hasPeriodFilters ? buildDriveFileVersionWhere(baseActiveWhere, input) : baseActiveWhere
      const matchedRows = await this.prisma.driveFileVersion.findMany({
        where,
        orderBy: { versionNumber: "desc" },
        take: limit,
      })
      if (matchedRows.length === 0) {
        throw new NotFoundException("当前筛选条件下没有可对比的变更记录。")
      }
      const oldestMatched = matchedRows[matchedRows.length - 1]!
      const precedingRow = await this.findPrecedingComparableVersion(ownerId, item.id, oldestMatched.versionNumber)
      const uniqueRows = precedingRow ? [...matchedRows, precedingRow] : matchedRows
      const contentEntries = await Promise.all(
        uniqueRows.map(async (row) => [row.id, await this.readTextFileVersionContent(item.id, row)] as const),
      )
      const textById = new Map(contentEntries.map(([id, content]) => [id, content.text]))

      const revisions: DriveFileChangeRevisionSummaryDto[] = []
      let totalAdditions = 0
      let totalDeletions = 0
      let totalHunks = 0
      for (let i = 0; i < matchedRows.length; i += 1) {
        const currentRow = matchedRows[i]!
        const prevRow = matchedRows[i + 1] ?? precedingRow ?? null
        const prevText = prevRow ? (textById.get(prevRow.id) ?? "") : ""
        const curText = textById.get(currentRow.id) ?? ""
        const ops = computeDriveTextLineDiff(prevText, curText, { inline: false })
        const stats = getDriveTextDiffStats(ops)
        const hunksResult = buildDriveUnifiedDiffHunks(ops, {
          contextLines: input.contextLines,
          hunkLimit: 50,
          summaryOnly: true,
          includeMarkdownHeadings,
        })
        const sectionHeadings = [
          ...new Set(
            hunksResult.hunks
              .map((hunk) => hunk.sectionHeading)
              .filter((heading): heading is string => Boolean(heading)),
          ),
        ]
        totalAdditions += stats.additions
        totalDeletions += stats.deletions
        totalHunks += hunksResult.totalHunks
        revisions.push({
          version: mapVersion(currentRow),
          previousVersion: prevRow ? mapVersion(prevRow) : null,
          identical: stats.additions === 0 && stats.deletions === 0,
          stats: {
            additions: stats.additions,
            deletions: stats.deletions,
            totalHunks: hunksResult.totalHunks,
          },
          sectionHeadings,
        })
      }

      return {
        itemId: item.id,
        name: item.name,
        previewKind,
        mode: "overview",
        baseVersion: precedingRow ? mapVersion(precedingRow) : null,
        targetVersion: mapVersion(matchedRows[0]!),
        coveredVersionCount: matchedRows.length,
        isReversed: false,
        identical: totalAdditions === 0 && totalDeletions === 0,
        stats: {
          additions: totalAdditions,
          deletions: totalDeletions,
          totalHunks,
        },
        hunks: [],
        revisions,
        page: {
          hunkOffset: 0,
          hunkLimit: 0,
          hasMoreHunks: false,
          nextHunkOffset: null,
        },
        truncated: false,
        changesUrl,
      }
    }

    let mode: "single" | "range" | "period"
    let baseRow: Awaited<ReturnType<typeof this.requireActiveShareFileVersion>> | null = null
    let targetRow: Awaited<ReturnType<typeof this.requireActiveShareFileVersion>>
    let coveredVersionCount = 1

    if (hasRangeIds) {
      mode = "range"
      if (input.targetVersionId) {
        targetRow = await this.requireActiveShareFileVersion(ownerId, item.id, input.targetVersionId)
      } else {
        const latest = await this.prisma.driveFileVersion.findFirst({
          where: baseActiveWhere,
          orderBy: { versionNumber: "desc" },
        })
        if (!latest) throw new NotFoundException("该文档暂无历史版本。")
        targetRow = latest
      }

      if (input.baseVersionId === "__empty__") {
        baseRow = null
      } else if (input.baseVersionId) {
        baseRow = await this.requireActiveShareFileVersion(ownerId, item.id, input.baseVersionId)
      } else {
        baseRow = await this.findPrecedingComparableVersion(ownerId, item.id, targetRow.versionNumber)
      }

      const low = Math.min(baseRow?.versionNumber ?? 0, targetRow.versionNumber)
      const high = Math.max(baseRow?.versionNumber ?? 0, targetRow.versionNumber)
      coveredVersionCount = low === high
        ? 0
        : await this.prisma.driveFileVersion.count({
            where: {
              ...baseActiveWhere,
              AND: [
                { versionNumber: { gt: low } },
                { versionNumber: { lte: high } },
              ],
            },
          })
    } else if (hasPeriodFilters) {
      mode = "period"
      const periodWhere = buildDriveFileVersionWhere(baseActiveWhere, input)
      const [latest, earliest, count] = await this.prisma.$transaction([
        this.prisma.driveFileVersion.findFirst({
          where: periodWhere,
          orderBy: { versionNumber: "desc" },
        }),
        this.prisma.driveFileVersion.findFirst({
          where: periodWhere,
          orderBy: { versionNumber: "asc" },
        }),
        this.prisma.driveFileVersion.count({ where: periodWhere }),
      ])
      if (!latest || !earliest || count === 0) {
        throw new NotFoundException("当前筛选条件下没有可对比的变更记录。")
      }
      targetRow = latest
      baseRow = await this.findPrecedingComparableVersion(ownerId, item.id, earliest.versionNumber)
      coveredVersionCount = count
    } else {
      mode = "single"
      if (input.versionId) {
        targetRow = await this.requireActiveShareFileVersion(ownerId, item.id, input.versionId)
      } else {
        const latest = await this.prisma.driveFileVersion.findFirst({
          where: baseActiveWhere,
          orderBy: { versionNumber: "desc" },
        })
        if (!latest) throw new NotFoundException("该文档暂无历史版本。")
        targetRow = latest
      }
      baseRow = await this.findPrecedingComparableVersion(ownerId, item.id, targetRow.versionNumber)
      coveredVersionCount = 1
    }

    const [baseContent, targetContent] = await Promise.all([
      baseRow ? this.readTextFileVersionContent(item.id, baseRow) : Promise.resolve(null),
      this.readTextFileVersionContent(item.id, targetRow),
    ])

    const ops = computeDriveTextLineDiff(baseContent?.text ?? "", targetContent.text, { inline: false })
    const stats = getDriveTextDiffStats(ops)
    const hunksResult = buildDriveUnifiedDiffHunks(ops, {
      contextLines: input.contextLines,
      hunkOffset: input.hunkOffset,
      hunkLimit: input.hunkLimit,
      maxBytes: input.maxBytes,
      summaryOnly: input.summaryOnly,
      includeMarkdownHeadings,
    })

    const isReversed = baseRow !== null && baseRow.versionNumber > targetRow.versionNumber
    return {
      itemId: item.id,
      name: item.name,
      previewKind,
      mode,
      baseVersion: baseRow ? mapVersion(baseRow) : null,
      targetVersion: mapVersion(targetRow),
      coveredVersionCount,
      isReversed,
      identical: stats.additions === 0 && stats.deletions === 0,
      stats: {
        additions: stats.additions,
        deletions: stats.deletions,
        totalHunks: hunksResult.totalHunks,
      },
      hunks: hunksResult.hunks,
      page: {
        hunkOffset: Math.max(0, Math.floor(input.hunkOffset ?? 0)),
        hunkLimit: Math.max(1, Math.min(50, Math.floor(input.hunkLimit ?? 20))),
        hasMoreHunks: hunksResult.hasMoreHunks,
        nextHunkOffset: hunksResult.nextHunkOffset,
      },
      truncated: hunksResult.truncated,
      changesUrl,
    }
  }

  private async requireActiveShareFileVersion(ownerId: string, itemId: string, versionId: string) {
    const version = await this.prisma.driveFileVersion.findFirst({
      where: { id: versionId, itemId, userId: ownerId, deletedAt: null, deletePending: false },
    })
    if (!version) throw new NotFoundException("历史版本不存在。")
    return version
  }

  private async readTextFileVersionContent(
    itemId: string,
    version: {
      readonly id: string
      readonly versionNumber: number
      readonly size: bigint
      readonly mimeType: string | null
      readonly storageKey: string
    },
  ): Promise<DriveFileVersionContentDto> {
    if (version.size > BigInt(DRIVE_FILE_VERSION_DIFF_MAX_BYTES)) {
      throw new PayloadTooLargeException("历史版本文件超过 1 MB，暂不支持在线对比。")
    }
    const cacheKey = `${itemId}:${version.id}:${version.storageKey}`
    const cached = this.versionContentCache.get(cacheKey)
    if (cached) return cached

    const object = await this.storage.getObjectStream({ key: version.storageKey })
    const content = await readStreamTextPrefix(object.stream, DRIVE_FILE_VERSION_DIFF_MAX_BYTES)
    if (content.truncated) {
      throw new PayloadTooLargeException("历史版本文件超过 1 MB，暂不支持在线对比。")
    }
    const dto: DriveFileVersionContentDto = {
      itemId,
      versionId: version.id,
      versionNumber: version.versionNumber,
      size: version.size.toString(),
      mimeType: version.mimeType,
      text: content.text,
    }
    this.versionContentCache.set(cacheKey, dto)
    return dto
  }

  async openFileVersionDownload(userId: string, itemId: string, versionId: string): Promise<DriveBrowserDownloadResult> {
    const item = await this.requireOwnedFile(userId, itemId)
    const version = await this.requireOwnedFileVersion(userId, item.id, versionId)
    this.assertFileVersionNotCleanupPending(version)
    const object = await this.storage.getObjectStream({ key: version.storageKey })
    return {
      stream: object.stream,
      fileName: versionFileName(item.name, version.versionNumber),
      size: object.size ?? version.size,
      contentType: object.contentType ?? version.mimeType,
    }
  }

  async recordFileVersionDownloadAudit(
    userId: string,
    itemId: string,
    versionId: string,
    input: DriveFileVersionDownloadAuditInput,
  ): Promise<void> {
    await this.recordDriveAudit({
      userId,
      action: "drive.file_version.download",
      targetType: "drive.fileVersion",
      targetId: versionId,
      detail: {
        userId,
        itemId,
        versionId,
        name: input.fileName,
        size: input.size?.toString(),
        contentType: input.contentType ?? null,
        status: input.status,
        ...(input.status === "failed" ? driveDownloadTransferErrorMetadata(input.error) : {}),
      },
      ipAddress: input.auditContext?.ipAddress,
    })
  }

  async retryPendingFileVersionDeletes(limit = 100): Promise<{ readonly attempted: number; readonly deleted: number; readonly failed: number }> {
    const versions = await this.prisma.driveFileVersion.findMany({
      where: { deletePending: true, deletedAt: null },
      orderBy: { createdAt: "asc" },
      take: Math.max(1, Math.min(Math.floor(limit), 500)),
    })
    let deleted = 0
    let failed = 0
    for (const version of versions) {
      try {
        await this.storage.deleteObject(version.storageKey)
        const finalized = await this.finalizeFileVersionDelete({
          userId: version.userId,
          itemId: version.itemId,
          versionId: version.id,
          size: version.size,
        })
        if (finalized) deleted += 1
      } catch (error) {
        failed += 1
        this.logger.warn({
          versionId: version.id,
          storageKeyLength: version.storageKey.length,
          errorName: error instanceof Error ? error.name : typeof error,
          errorMessage: formatAuditError(error),
        }, "Drive file version pending delete retry failed")
      }
    }
    return { attempted: versions.length, deleted, failed }
  }

  async retryPendingDriveItemStorageDeletes(limit = 100): Promise<{ readonly attempted: number; readonly deleted: number; readonly failed: number }> {
    const items = await this.prisma.driveItem.findMany({
      where: {
        storageDeletePending: true,
        storageStatus: DRIVE_STORAGE_STATUS.deletePending,
        deletedAt: { not: null },
        storageKey: { not: null },
      },
      orderBy: { updatedAt: "asc" },
      take: Math.max(1, Math.min(Math.floor(limit), 500)),
    })
    let deleted = 0
    let failed = 0
    for (const item of items) {
      try {
        await this.storage.deleteObject(item.storageKey!)
        await this.prisma.driveItem.update({
          where: { id: item.id },
          data: {
            storageDeletePending: false,
            storageStatus: DRIVE_STORAGE_STATUS.deleted,
          },
        })
        deleted += 1
      } catch (error) {
        failed += 1
        this.logger.warn({
          itemId: item.id,
          storageKeyLength: item.storageKey?.length ?? 0,
          errorName: error instanceof Error ? error.name : typeof error,
          errorMessage: formatAuditError(error),
        }, "Drive item pending storage delete retry failed")
      }
    }
    return { attempted: items.length, deleted, failed }
  }

  async prepareUpload(userId: string, input: DrivePrepareUploadInput): Promise<DriveUploadPrepareResult> {
    const name = normalizeDriveName(input.name)
    const requestedSize = parseRequestedSize(input.size)
    if (requestedSize > driveMaxFileBytes) throw new BadRequestException(`文件超过 ${DRIVE_MAX_FILE_SIZE_LABEL} 限制。`)
    if (input.parentId) await this.requireOwnedFolder(userId, input.parentId)

    const result = await this.prisma.$transaction((tx) => this.prepareUploadRecord(tx, userId, {
      parentId: input.parentId,
      name,
      requestedSize,
      mimeType: input.mimeType ?? null,
      expectedItemId: input.expectedItemId ?? null,
      expectedVersionId: input.expectedVersionId ?? null,
      createOnly: input.createOnly,
    }))

    let upload: Awaited<ReturnType<DriveStoragePort["createUploadInstruction"]>>
    try {
      upload = await this.storage.createUploadInstruction({
        key: result.session.storageKey,
        contentType: input.mimeType ?? undefined,
        expectedSize: result.session.expectedSize,
      })
    } catch (error) {
      await this.failUploadSession(userId, result.session.id, result.session.itemId, result.session.reservedBytes, DRIVE_UPLOAD_STATUS.failed, new Date(), result.session.storageKey)
      throw error
    }
    return {
      sessionId: result.session.id,
      item: toDriveItemDto(result.item),
      upload: {
        method: upload.method,
        url: upload.url,
        expiresAt: upload.expiresAt.toISOString(),
        headers: upload.headers,
      },
      overwrite: result.overwrite,
    }
  }

  private async prepareUploadRecord(
    tx: Prisma.TransactionClient,
    userId: string,
    input: {
      readonly parentId: string | null
      readonly name: string
      readonly requestedSize: bigint
      readonly mimeType: string | null
      readonly expectedItemId: string | null
      readonly expectedVersionId: string | null
      readonly createOnly?: boolean
    },
  ): Promise<PreparedUploadRecord> {
    await lockActiveDriveParent(tx, userId, input.parentId)
    const existingFile = input.expectedItemId
      ? await tx.driveItem.findFirst({
          where: {
            id: input.expectedItemId,
            userId,
            parentId: input.parentId,
            type: DRIVE_ITEM_TYPE.file,
            name: input.name,
            storageStatus: DRIVE_STORAGE_STATUS.active,
            deletedAt: null,
            lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active,
            publicAsset: null,
          },
          include: driveItemWithShares,
        })
      : await tx.driveItem.findFirst({
          where: {
            userId,
            parentId: input.parentId,
            type: DRIVE_ITEM_TYPE.file,
            name: input.name,
            storageStatus: DRIVE_STORAGE_STATUS.active,
            deletedAt: null,
            lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active,
            publicAsset: null,
          },
          include: driveItemWithShares,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        })
    // A failed new-file upload leaves a placeholder with no content. Reusing it for the next
    // upload of the same name keeps the folder free of unusable duplicate rows.
    const reusableFailedFile = !existingFile && !input.expectedItemId && input.createOnly
      ? await tx.driveItem.findFirst({
          where: {
            userId,
            parentId: input.parentId,
            type: DRIVE_ITEM_TYPE.file,
            name: input.name,
            storageStatus: DRIVE_STORAGE_STATUS.failed,
            deletedAt: null,
            lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active,
            publicAsset: null,
          },
          include: driveItemWithShares,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        })
      : null
    if (input.createOnly && input.expectedItemId) throw new BadRequestException("新建上传不能同时指定覆盖目标。")
    if (input.createOnly && existingFile) throw new ConflictException("目标已出现同名文件，请重新预览。")
    if (input.expectedItemId && !existingFile) throw new BadRequestException("上传目标文件已变更。")
    const reservedBytes = input.requestedSize
    const uploadTarget = existingFile ?? reusableFailedFile
    if (uploadTarget) {
      const currentVersionId = uploadTarget.storageKey
        ? (await tx.driveFileVersion.findFirst({
            where: { itemId: uploadTarget.id, storageKey: uploadTarget.storageKey, deletedAt: null },
            select: { id: true },
          }))?.id ?? null
        : null
      // A caller that declares the version it read must still be looking at it.
      // Files without a version row cannot be checked here; they are covered by
      // the completion-time check once the existing version is materialized.
      if (input.expectedVersionId && currentVersionId && currentVersionId !== input.expectedVersionId) {
        throw driveFileContentStaleConflict()
      }
      const sessionId = randomUUID()
      const storageKey = driveOverwriteStorageKeyForSession(uploadTarget.id, sessionId)
      const session = await tx.driveUploadSession.create({
        data: {
          id: sessionId,
          userId,
          itemId: uploadTarget.id,
          storageKey,
          expectedName: input.name,
          expectedSize: input.requestedSize,
          expectedMime: input.mimeType,
          expectedVersionId: input.expectedVersionId,
          reservedBytes,
          status: DRIVE_UPLOAD_STATUS.pending,
          credentialKind: "presigned_put",
          expiresAt: new Date(Date.now() + driveUploadUrlTtlSeconds * 1000),
        },
      })
      await reserveDriveUsageBytes(tx, userId, reservedBytes)
      const previewKind = resolveDriveBrowserPreviewKind(toDriveBrowserSourceItem(uploadTarget))
      return {
        item: uploadTarget,
        session,
        overwrite: existingFile ? {
          itemId: uploadTarget.id,
          name: uploadTarget.name,
          currentVersionId,
          documentText: previewKind === "markdown" || previewKind === "text",
        } : null,
      }
    }
    const item = await tx.driveItem.create({
      data: {
        userId,
        parentId: input.parentId,
        type: DRIVE_ITEM_TYPE.file,
        name: input.name,
        size: input.requestedSize,
        mimeType: input.mimeType,
        storageStatus: DRIVE_STORAGE_STATUS.pending,
        uploadStatus: DRIVE_UPLOAD_STATUS.pending,
      },
    })
    const storageKey = driveStorageKeyForItem(item.id)
    const updatedItem = await tx.driveItem.update({
      where: { id: item.id },
      data: { storageKey },
      include: driveItemWithShares,
    })
    const session = await tx.driveUploadSession.create({
      data: {
        userId,
        itemId: item.id,
        storageKey,
        expectedName: input.name,
        expectedSize: input.requestedSize,
        expectedMime: input.mimeType,
        reservedBytes: input.requestedSize,
        status: DRIVE_UPLOAD_STATUS.pending,
        credentialKind: "presigned_put",
        expiresAt: new Date(Date.now() + driveUploadUrlTtlSeconds * 1000),
      },
    })
    await reserveDriveUsageBytes(tx, userId, input.requestedSize)
    return { item: updatedItem, session, overwrite: null }
  }

  async prepareFolderUpload(userId: string, input: DrivePrepareFolderUploadInput, auditContext: DriveAuditContext = {}): Promise<DriveFolderUploadPrepareResult> {
    const plannedDirectories = (input.directories ?? []).map((directory) => {
      const parts = normalizeRelativePath(directory.relativePath)
      const relativePath = parts.join("/")
      return { parts, relativePath }
    })
    const plannedFiles = input.files.map((file) => {
      const parts = normalizeRelativePath(file.relativePath)
      const relativePath = parts.join("/")
      return { file, parts, relativePath }
    })
    const seenRelativePaths = new Set<string>()
    for (const planned of plannedDirectories) {
      if (seenRelativePaths.has(planned.relativePath)) throw new BadRequestException("文件夹路径重复。")
      seenRelativePaths.add(planned.relativePath)
    }
    for (const planned of plannedFiles) {
      if (seenRelativePaths.has(planned.relativePath)) throw new BadRequestException("文件路径重复。")
      seenRelativePaths.add(planned.relativePath)
    }
    if (input.expectedRootItemId) {
      if (input.createRootOnly) throw new BadRequestException("新建上传不能同时指定文件夹覆盖目标。")
      const expectedRoot = await this.requireOwnedFolder(userId, input.expectedRootItemId)
      if (expectedRoot.parentId !== input.parentId || expectedRoot.name !== normalizeDriveName(input.folderName)) throw new ConflictException("上传目标文件夹已变更，请重新预览。")
    }
    let root: DriveItemDto | null = null
    let preservedItemIds = new Set<string>()
    const createdFolders: DriveItemDto[] = []
    const preparedSessionIds: string[] = []
    const entries: DriveFolderUploadPrepareResult["entries"] = []

    try {
      const rootResult = await this.ensureFolderForUpload(userId, { parentId: input.parentId, name: input.folderName }, auditContext, true)
      const rootFolder = rootResult.folder
      if (input.expectedRootItemId && rootFolder.id !== input.expectedRootItemId) throw new ConflictException("上传目标文件夹已变更，请重新预览。")
      if (input.createRootOnly && !rootResult.created) throw new ConflictException("目标已出现同名文件夹，请重新预览。")
      root = rootFolder
      if (rootResult.created) createdFolders.push(rootFolder)
      preservedItemIds = rootResult.created
        ? new Set<string>()
        : new Set(await this.listDriveSubtreeItemIds(this.prisma, userId, rootFolder.id))
      const folderIdsByPath = new Map<string, string>([["", rootFolder.id]])

      const ensureRelativeFolderPath = async (folderParts: readonly string[]): Promise<string> => {
        let parentId = rootFolder.id
        let currentPath = ""
        for (const folderName of folderParts) {
          currentPath = currentPath ? `${currentPath}/${folderName}` : folderName
          const existingId = folderIdsByPath.get(currentPath)
          if (existingId) {
            parentId = existingId
            continue
          }
          const folderResult = await this.ensureFolderForUpload(userId, { parentId, name: folderName }, auditContext, true)
          const folder = folderResult.folder
          if (folderResult.created) createdFolders.push(folder)
          folderIdsByPath.set(currentPath, folder.id)
          parentId = folder.id
        }
        return parentId
      }

      for (const planned of plannedDirectories) {
        await ensureRelativeFolderPath(planned.parts)
      }

      const fileTargets: Array<{
        readonly relativePath: string
        readonly parentId: string
        readonly name: string
        readonly requestedSize: bigint
        readonly mimeType: string | null
        readonly expectedItemId: string | null
        readonly expectedVersionId: string | null
        readonly createOnly?: boolean
      }> = []
      for (const planned of plannedFiles) {
        const { file, parts, relativePath } = planned
        const fileName = parts.at(-1)
        if (!fileName) throw new BadRequestException("文件路径无效。")
        const parentId = await ensureRelativeFolderPath(parts.slice(0, -1))
        const requestedSize = parseRequestedSize(file.size)
        if (requestedSize > driveMaxFileBytes) throw new BadRequestException(`文件超过 ${DRIVE_MAX_FILE_SIZE_LABEL} 限制。`)
        fileTargets.push({
          relativePath,
          parentId,
          name: fileName,
          requestedSize,
          mimeType: file.mimeType ?? null,
          expectedItemId: file.expectedItemId ?? null,
          expectedVersionId: file.expectedVersionId ?? null,
          createOnly: file.createOnly,
        })
      }

      const preparedFiles = await this.prisma.$transaction(async (tx) => {
        const result: Array<{
          readonly relativePath: string
          readonly mimeType: string | null
          readonly item: PreparedUploadRecord["item"]
          readonly session: PreparedUploadRecord["session"]
        }> = []
        for (const target of fileTargets) {
          const prepared = await this.prepareUploadRecord(tx, userId, target)
          result.push({
            relativePath: target.relativePath,
            mimeType: target.mimeType,
            item: prepared.item,
            session: prepared.session,
          })
        }
        return result
      }, {
        maxWait: DRIVE_FOLDER_UPLOAD_TRANSACTION_MAX_WAIT_MS,
        timeout: DRIVE_FOLDER_UPLOAD_TRANSACTION_TIMEOUT_MS,
      })

      preparedSessionIds.push(...preparedFiles.map((prepared) => prepared.session.id))
      for (const prepared of preparedFiles) {
        const upload = await this.storage.createUploadInstruction({
          key: prepared.session.storageKey,
          contentType: prepared.mimeType ?? undefined,
          expectedSize: prepared.session.expectedSize,
        })
        entries.push({
          relativePath: prepared.relativePath,
          sessionId: prepared.session.id,
          item: toDriveItemDto(prepared.item),
          upload: {
            method: upload.method,
            url: upload.url,
            expiresAt: upload.expiresAt.toISOString(),
            headers: upload.headers,
          },
        })
      }

      for (const folder of createdFolders) {
        await this.recordFolderCreatedChange(userId, folder)
        await this.recordFolderCreatedAudit(userId, folder, auditContext)
      }
      return { root: rootFolder, rootCreated: rootResult.created, entries }
    } catch (error) {
      if (root) await this.rollbackFolderUploadPrepare(userId, root.id, preservedItemIds, preparedSessionIds)
      throw error
    }
  }

  async completeUpload(userId: string, sessionId: string, auditContext: DriveAuditContext = {}): Promise<DriveItemDto> {
    const session = await this.prisma.driveUploadSession.findFirst({
      where: { id: sessionId, userId },
      include: { item: { include: driveItemWithShares } },
    })
    if (!session || session.item.deletedAt || session.item.lifecycleStatus !== DRIVE_ITEM_LIFECYCLE_STATUS.active) throw new NotFoundException("上传会话不存在。")
    if (session.status === DRIVE_UPLOAD_STATUS.completed) {
      return toDriveItemDto(session.item)
    }
    if (session.status !== DRIVE_UPLOAD_STATUS.pending) throw new NotFoundException("上传会话不存在。")
    if (session.expiresAt.getTime() <= Date.now()) {
      await this.failUploadSession(userId, session.id, session.itemId, session.reservedBytes, DRIVE_UPLOAD_STATUS.expired, new Date(), session.storageKey)
      throw new BadRequestException("上传会话已过期。")
    }
    const object = await this.storage.headObject(session.storageKey)
    if (!object || object.size !== session.expectedSize) {
      await this.failUploadSession(userId, session.id, session.itemId, session.reservedBytes, DRIVE_UPLOAD_STATUS.failed, new Date(), session.storageKey)
      throw new BadRequestException("上传文件校验失败。")
    }
    const overwritesCurrentFile = isOverwriteUploadSession(session)
    if (overwritesCurrentFile) await this.collaboration?.prepareExternalChange(session.itemId)

    const versionId = createDriveFileVersionId()
    const versionStorageKey = driveVersionStorageKey(session.itemId, versionId)
    try {
      await this.storage.copyObject({
        fromKey: session.storageKey,
        toKey: versionStorageKey,
        contentType: session.expectedMime ?? null,
      })
    } catch (error) {
      this.collaboration?.resumeExternalChange(session.itemId)
      await this.failUploadSession(userId, session.id, session.itemId, session.reservedBytes, DRIVE_UPLOAD_STATUS.failed, new Date(), session.storageKey)
      throw error
    }

    let committed = false
    const result = await this.prisma.$transaction(async (tx) => {
      await lockDriveItemMutation(tx, session.itemId)
      const isOverwrite = isOverwriteUploadSession(session)
      if (isOverwrite && session.expectedVersionId) {
        // Re-read the target under the lock: the version the caller declared it
        // based its bytes on must still be the current one. Between prepare and
        // complete an editor can save, and overwriting then would drop that save.
        const lockedItem = await tx.driveItem.findFirst({
          where: {
            id: session.itemId,
            userId,
            type: DRIVE_ITEM_TYPE.file,
            deletedAt: null,
            lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active,
          },
          select: { storageKey: true },
        })
        const currentVersion = lockedItem?.storageKey
          ? await tx.driveFileVersion.findFirst({
              where: { itemId: session.itemId, storageKey: lockedItem.storageKey, deletedAt: null },
              select: { id: true },
            })
          : null
        if (currentVersion && currentVersion.id !== session.expectedVersionId) throw driveFileContentStaleConflict()
      }
      const transitioned = await tx.driveUploadSession.updateMany({
        where: { id: session.id, userId, status: DRIVE_UPLOAD_STATUS.pending },
        data: { status: DRIVE_UPLOAD_STATUS.completed, completedAt: new Date() },
      })
      if (transitioned.count === 0) {
        const current = await tx.driveUploadSession.findFirst({
          where: { id: session.id, userId, status: DRIVE_UPLOAD_STATUS.completed },
          include: { item: { include: driveItemWithShares } },
        })
        if (!current || current.item.deletedAt || current.item.lifecycleStatus !== DRIVE_ITEM_LIFECYCLE_STATUS.active) throw new NotFoundException("上传会话不存在。")
        const item = current.item.storageStatus === DRIVE_STORAGE_STATUS.active && current.item.uploadStatus === DRIVE_UPLOAD_STATUS.completed
          ? current.item
          : await tx.driveItem.update({
            where: { id: current.itemId },
            data: {
              storageStatus: DRIVE_STORAGE_STATUS.active,
              uploadStatus: DRIVE_UPLOAD_STATUS.completed,
            },
            include: driveItemWithShares,
          })
        return { item, completedNow: false, collaborationEpoch: undefined }
      }
      if (isOverwrite) await ensureCurrentDriveFileVersion(tx, { item: session.item })
      await updateDriveUsageAfterUploadCompletion(tx, userId, {
        reservedBytes: session.reservedBytes,
        usedBytesDelta: session.expectedSize,
      })
      await createDriveFileVersion(tx, {
        id: versionId,
        itemId: session.itemId,
        userId,
        storageKey: versionStorageKey,
        size: session.expectedSize,
        mimeType: session.expectedMime ?? null,
        source: DRIVE_FILE_VERSION_SOURCE.upload,
        etag: object.etag ?? null,
        createdBy: userId,
      })
      const item = await tx.driveItem.update({
        where: { id: session.itemId },
        data: {
          storageKey: versionStorageKey,
          size: session.expectedSize,
          mimeType: session.expectedMime ?? null,
          storageStatus: DRIVE_STORAGE_STATUS.active,
          uploadStatus: DRIVE_UPLOAD_STATUS.completed,
        },
        include: driveItemWithShares,
      })
      await this.recordDriveChange({
        userId,
        itemId: item.id,
        parentId: item.parentId,
        type: "content_updated",
        versionId,
        etag: object.etag ?? null,
        name: item.name,
        actor: userId,
      }, tx)
      const collaborationEpoch = isOverwrite
        ? await this.collaboration?.replaceEpochInTransaction(tx, item.id, versionId)
        : undefined
      return { item, completedNow: true, collaborationEpoch }
    }).then((transactionResult) => {
      committed = true
      return transactionResult
    }).catch(async (error) => {
      if (!committed) await this.deleteTemporaryUploadObject(versionStorageKey)
      if (!committed) this.collaboration?.resumeExternalChange(session.itemId)
      throw error
    })
    if (result.completedNow && overwritesCurrentFile) {
      if (result.collaborationEpoch) this.collaboration?.finalizeExternalChange(result.item.id, result.collaborationEpoch, versionId)
    } else if (overwritesCurrentFile) {
      this.collaboration?.resumeExternalChange(session.itemId)
    }
    if (!result.completedNow) {
      await this.deleteTemporaryUploadObject(versionStorageKey)
    }
    if (result.completedNow && session.storageKey !== result.item.storageKey) {
      await this.deleteTemporaryUploadObject(session.storageKey)
    }
    if (result.completedNow) {
      await this.recordDriveAudit({
        userId,
        action: "drive.upload.complete",
        targetType: "drive.item",
        targetId: result.item.id,
        detail: { userId, sessionId: session.id, itemId: result.item.id, name: result.item.name, size: result.item.size.toString() },
        ipAddress: auditContext.ipAddress,
      })
    }
    return toDriveItemDto(result.item)
  }

  async cancelUpload(userId: string, sessionId: string, auditContext: DriveAuditContext = {}): Promise<{ readonly ok: true }> {
    const session = await this.prisma.driveUploadSession.findFirst({
      where: { id: sessionId, userId, status: DRIVE_UPLOAD_STATUS.pending },
    })
    if (!session) throw new NotFoundException("上传会话不存在。")
    const transitioned = await this.failUploadSession(userId, session.id, session.itemId, session.reservedBytes, DRIVE_UPLOAD_STATUS.cancelled, new Date(), session.storageKey)
    if (!transitioned) throw new NotFoundException("上传会话不存在。")
    await this.recordDriveAudit({
      userId,
      action: "drive.upload.cancel",
      targetType: "drive.uploadSession",
      targetId: session.id,
      detail: { userId, sessionId: session.id, itemId: session.itemId, status: DRIVE_UPLOAD_STATUS.cancelled },
      ipAddress: auditContext.ipAddress,
    })
    return { ok: true }
  }

  async createFolder(
    userId: string,
    input: { parentId: string | null; name: string },
    auditContext: DriveAuditContext = {},
  ): Promise<DriveItemDto> {
    return this.createFolderInternal(userId, input, auditContext, false)
  }

  private async createFolderInternal(
    userId: string,
    input: { parentId: string | null; name: string },
    auditContext: DriveAuditContext,
    deferSideEffects: boolean,
  ): Promise<DriveItemDto> {
    const name = normalizeDriveName(input.name)
    if (input.parentId) await this.requireOwnedFolder(userId, input.parentId)
    const existingFolder = await this.prisma.driveItem.findFirst({
      where: { userId, parentId: input.parentId, name, type: DRIVE_ITEM_TYPE.folder, deletedAt: null, lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active },
      select: { id: true },
    })
    if (existingFolder) throw new BadRequestException("同名文件夹已存在。")
    const folder = await this.prisma.$transaction(async (tx) => {
      await lockActiveDriveParent(tx, userId, input.parentId)
      const created = await tx.driveItem.create({
        data: {
          userId,
          parentId: input.parentId,
          type: DRIVE_ITEM_TYPE.folder,
          name,
          size: 0n,
          storageStatus: DRIVE_STORAGE_STATUS.active,
          uploadStatus: DRIVE_UPLOAD_STATUS.completed,
        },
        include: driveItemWithShares,
      })
      if (!deferSideEffects) await this.recordFolderCreatedChange(userId, toDriveItemDto(created), tx)
      return created
    })
    const dto = toDriveItemDto(folder)
    if (!deferSideEffects) await this.recordFolderCreatedAudit(userId, dto, auditContext)
    return dto
  }

  private async ensureFolderForUpload(
    userId: string,
    input: { parentId: string | null; name: string },
    auditContext: DriveAuditContext = {},
    deferSideEffects = false,
  ): Promise<{ readonly folder: DriveItemDto; readonly created: boolean }> {
    const name = normalizeDriveName(input.name)
    if (input.parentId) await this.requireOwnedFolder(userId, input.parentId)
    const existingFolder = await this.prisma.driveItem.findFirst({
      where: { userId, parentId: input.parentId, name, type: DRIVE_ITEM_TYPE.folder, deletedAt: null, lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active },
      include: driveItemWithShares,
    })
    if (existingFolder) return { folder: toDriveItemDto(existingFolder), created: false }
    return { folder: await this.createFolderInternal(userId, { parentId: input.parentId, name }, auditContext, deferSideEffects), created: true }
  }

  async renameItem(userId: string, itemId: string, name: string, auditContext: DriveAuditContext = {}): Promise<DriveItemDto> {
    const item = await this.requireOwnedItem(userId, itemId)
    const nextName = normalizeDriveName(name)
    await this.assertNoSameTypeNameConflict({
      excludeItemId: item.id,
      message: item.type === DRIVE_ITEM_TYPE.folder ? "同名文件夹已存在。" : "同名文件已存在。",
      name: nextName,
      parentId: item.parentId,
      type: item.type,
      userId,
    })
    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.driveItem.update({
        where: { id: itemId },
        data: { name: nextName },
        include: driveItemWithShares,
      })
      await this.recordDriveChange({
        userId,
        itemId: next.id,
        parentId: next.parentId,
        type: "renamed",
        name: next.name,
        actor: userId,
      }, tx)
      return next
    })
    await this.recordDriveAudit({
      userId,
      action: "drive.rename",
      targetType: "drive.item",
      targetId: updated.id,
      detail: { userId, itemId: updated.id, previousName: item.name, nextName },
      ipAddress: auditContext.ipAddress,
    })
    return toDriveItemDto(updated)
  }

  async moveItem(userId: string, itemId: string, parentId: string | null, auditContext: DriveAuditContext = {}): Promise<DriveItemDto> {
    const item = await this.requireOwnedItem(userId, itemId)
    if (parentId === item.id) throw new BadRequestException("不能移动到自身。")
    const targetParent = parentId ? await this.requireOwnedFolder(userId, parentId) : null
    if (item.type === DRIVE_ITEM_TYPE.folder) {
      await this.assertNoFolderCycle(item.id, parentId)
    }
    await this.assertNoSameTypeNameConflict({
      excludeItemId: item.id,
      message: item.type === DRIVE_ITEM_TYPE.folder ? "目标位置已有同名文件夹。" : "目标位置已有同名文件。",
      name: item.name,
      parentId,
      type: item.type,
      userId,
    })
    const previousPathHint = `/${await this.resolveOwnedItemPath(userId, item)}`
    const nextPathHint = targetParent
      ? `/${await this.resolveOwnedItemPath(userId, targetParent)}/${item.name}`
      : `/${item.name}`
    const updated = await this.prisma.$transaction(async (tx) => {
      await lockActiveDriveParent(tx, userId, parentId)
      await lockDriveItemMutation(tx, item.id)
      const current = await tx.driveItem.findFirst({ where: { id: item.id, userId, lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active, deletedAt: null } })
      if (!current || current.parentId !== item.parentId || current.name !== item.name) throw new ConflictException("文件位置已变化，请重新操作。")
      const next = await tx.driveItem.update({
        where: { id: item.id },
        data: { parentId },
        include: driveItemWithShares,
      })
      await this.recordDriveChange({
        userId,
        itemId: next.id,
        parentId: next.parentId,
        previousParentId: item.parentId,
        type: "moved",
        name: next.name,
        pathHint: previousPathHint,
        currentPathHint: nextPathHint,
        actor: userId,
      }, tx)
      return next
    })
    await this.recordDriveAudit({
      userId,
      action: "drive.move",
      targetType: "drive.item",
      targetId: updated.id,
      detail: { userId, itemId: updated.id, previousParentId: item.parentId, nextParentId: parentId },
      ipAddress: auditContext.ipAddress,
    })
    return toDriveItemDto(updated)
  }

  private async assertNoSameTypeNameConflict(input: {
    readonly excludeItemId: string
    readonly message: string
    readonly name: string
    readonly parentId: string | null
    readonly type: string
    readonly userId: string
  }): Promise<void> {
    const duplicate = await this.prisma.driveItem.findFirst({
      where: {
        userId: input.userId,
        parentId: input.parentId,
        name: input.name,
        type: input.type,
        deletedAt: null,
        lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active,
        publicAsset: null,
        id: { not: input.excludeItemId },
      },
      select: { id: true },
    })
    if (duplicate) throw new BadRequestException(input.message)
  }

  async deleteItem(
    userId: string,
    itemId: string,
    _actorEmail = userId,
    ipAddress = "system",
    preconditions: { readonly expectedVersionId?: string; readonly expectedUpdatedAt?: string; readonly expectedEmpty?: boolean } = {},
  ): Promise<{ readonly ok: true }> {
    await this.getLifecycleService().trashItem({ userId, itemId, actorId: userId, ipAddress, ...preconditions })
    return { ok: true }
  }

  /**
   * Removes an owned item and its stored bytes for good.
   *
   * `deleteItem` and `hideTrashedItem` only move an item along its lifecycle —
   * `active → trashed → hidden` — and never touch the bucket. Nothing else does
   * either, so without this an object outlives every route a user can reach.
   *
   * It is deliberately the *owner's view* of `deleteItemInternal`, which until now
   * had no caller at all: a file that a relayed upload leaves behind has to be
   * reclaimed, and the alternative — a permanent-delete route reachable only by an
   * internal identity — would be unreachable from the desktop that is the sole
   * reason the file exists.
   *
   * This is a wider power than the trash routes grant: a trashed item can be
   * restored, and a hidden one by an administrator, but this cannot be undone at
   * all. Callers should reach for it only when they mean it.
   */
  async permanentlyDeleteItem(
    userId: string,
    itemId: string,
    actorEmail = userId,
    ipAddress = "system",
  ): Promise<{ readonly ok: true }> {
    await this.deleteItemInternal({ itemId, userId, actorEmail, ipAddress, admin: false })
    return { ok: true }
  }

  listTrash(userId: string, input: { readonly offset?: number; readonly limit?: number; readonly search?: string } = {}): Promise<DriveTrashListPageDto> {
    return this.getLifecycleService().listTrash(userId, input)
  }

  restoreItem(userId: string, itemId: string, actorId = userId, ipAddress = "system"): Promise<DriveItemDto> {
    return this.getLifecycleService().restoreItem({ userId, itemId, actorId, ipAddress })
  }

  hideTrashedItem(userId: string, itemId: string, actorId = userId, ipAddress = "system"): Promise<{ readonly ok: true }> {
    return this.getLifecycleService().hideTrashedItem({ userId, itemId, actorId, ipAddress, allowPublicAsset: true })
  }

  async createShare(
    userId: string,
    itemId: string,
    publicAppUrl: string,
    settings?: DriveAccessSettingsUpdateInput,
    auditContext: DriveAuditContext = {},
  ): Promise<DriveShareDto> {
    const item = await this.requireOwnedItem(userId, itemId)
    if (item.storageStatus !== DRIVE_STORAGE_STATUS.active || item.lifecycleStatus !== DRIVE_ITEM_LIFECYCLE_STATUS.active) {
      throw new BadRequestException("文件尚不可分享。")
    }
    const existing = await this.prisma.driveShare.findFirst({
      where: { itemId: item.id, userId, enabled: true },
      include: driveShareWithEditors,
    })
    const existingExpired = isExpiredDriveShare(existing)
    const reusedExisting = Boolean(existing && settings === undefined && !existingExpired)
    let share = existing
    let password = existing?.passwordEnabled ? this.decryptStoredPassword(existing.passwordEncrypted) : null
    if (!share || settings !== undefined || existingExpired) {
      const settingsForUpdate = settings ?? (existingExpired ? { expiresIn: DRIVE_DEFAULT_ACCESS_SETTINGS.expiresIn } : undefined)
      const normalizedSettings = normalizeDriveAccessSettings(resolveShareAccessSettingsBase(existing, settingsForUpdate))
      const material = existing
        ? await this.buildExistingSharePasswordMaterial(existing, normalizedSettings, settingsForUpdate ?? {})
        : await createDrivePasswordMaterial(normalizedSettings, this.accessSecret)
      share = existing
        ? await this.updateShareAccessSettings(existing.id, material, normalizedSettings.accessMode, normalizedSettings.editorEmails)
        : await this.createUniqueShare(item.id, userId, item.type, material, normalizedSettings.accessMode, normalizedSettings.editorEmails)
      password = material.password
    }
    const dto = toDriveShareDto(share, publicAppUrl, password)
    await this.recordDriveAudit({
      userId,
      action: "drive.share.create",
      targetType: "drive.share",
      targetId: share.id,
      detail: {
        userId,
        itemId: item.id,
        shareRecordId: share.id,
        shareId: share.shareId,
        itemType: item.type,
        passwordEnabled: dto.passwordEnabled,
        expiresAt: dto.expiresAt,
        accessMode: dto.accessMode,
        editorCount: dto.editorEmails.length,
        reusedExisting,
        settingsUpdated: Boolean(existing && settings !== undefined),
      },
      ipAddress: auditContext.ipAddress,
    })
    return dto
  }

  async disableShare(userId: string, shareId: string, auditContext: DriveAuditContext = {}): Promise<{ readonly ok: true }> {
    const share = await this.prisma.driveShare.findFirst({
      where: { userId, enabled: true, OR: [{ id: shareId }, { shareId }] },
      select: { id: true, shareId: true },
    })
    if (!share) throw new NotFoundException("分享不存在。")
    const result = await this.prisma.driveShare.updateMany({
      where: { id: share.id, userId, enabled: true },
      data: { enabled: false, disabledAt: new Date() },
    })
    if (result.count === 0) throw new NotFoundException("分享不存在。")
    await this.recordDriveAudit({
      userId,
      action: "drive.share.disable",
      targetType: "drive.share",
      targetId: share.id,
      detail: { userId, shareRecordId: share.id, shareId: share.shareId, requestedShareId: shareId, disabledCount: result.count },
      ipAddress: auditContext.ipAddress,
    })
    return { ok: true }
  }

  async listShares(userId: string, publicAppUrl: string, page?: DrivePublicLinksPageInput): Promise<DriveShareListPageDto> {
    const pageInput = normalizeDrivePublicLinksPage(page)
    const now = new Date()
    const where: Prisma.DriveShareWhereInput = {
      userId,
      enabled: true,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      item: { is: { publicAsset: null } },
    }
    if (pageInput.search) {
      where.AND = [{
        OR: [
          { id: { contains: pageInput.search, mode: "insensitive" } },
          { shareId: { contains: pageInput.search, mode: "insensitive" } },
          { item: { is: { name: { contains: pageInput.search, mode: "insensitive" } } } },
        ],
      }]
    }
    const shares = await this.prisma.driveShare.findMany({
      where,
      include: { item: { select: { id: true, name: true, type: true, deletedAt: true, lifecycleStatus: true } }, ...driveShareWithEditors },
      orderBy: { createdAt: "desc" },
      skip: pageInput.offset,
      take: pageInput.limit + 1,
    })
    const items: DriveShareListItemDto[] = shares.slice(0, pageInput.limit).map((share) => this.toDriveShareListItemDto(share, publicAppUrl))
    return {
      items,
      page: buildDrivePublicLinksPage(pageInput, shares.length),
    }
  }

  async getShare(userId: string, shareId: string, publicAppUrl: string): Promise<DriveShareListItemDto> {
    const now = new Date()
    const share = await this.prisma.driveShare.findFirst({
      where: {
        userId,
        enabled: true,
        OR: [{ id: shareId }, { shareId }],
        AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
        item: { is: { publicAsset: null } },
      },
      include: { item: { select: { id: true, name: true, type: true, deletedAt: true, lifecycleStatus: true } }, ...driveShareWithEditors },
    })
    if (!share) throw new NotFoundException("分享不存在。")
    return this.toDriveShareListItemDto(share, publicAppUrl)
  }

  private toDriveShareListItemDto(
    share: {
      id: string
      shareId: string
      itemId: string
      item: { readonly name: string; readonly type: string; readonly deletedAt: Date | null; readonly lifecycleStatus: string }
      passwordEnabled: boolean
      passwordEncrypted: string | null
      expiresAt: Date | null
      accessMode: string
      editors: readonly { readonly email: string }[]
      createdAt: Date
    },
    publicAppUrl: string,
  ): DriveShareListItemDto {
    const url = buildDriveShareUrl({ publicAppUrl, shareId: share.shareId })
    const password = share.passwordEnabled ? this.decryptStoredPassword(share.passwordEncrypted) : null
    return {
      id: share.id,
      shareId: share.shareId,
      itemId: share.itemId,
      itemName: share.item.name,
      itemType: share.item.type === DRIVE_ITEM_TYPE.folder ? "folder" : "file",
      sourceDeleted: share.item.deletedAt !== null || share.item.lifecycleStatus !== DRIVE_ITEM_LIFECYCLE_STATUS.active,
      url,
      urlWithPassword: buildDriveUrlWithPassword(url, password),
      passwordEnabled: share.passwordEnabled,
      password,
      expiresAt: share.expiresAt?.toISOString() ?? null,
      accessMode: normalizeDriveShareAccessMode(share.accessMode),
      editorEmails: share.editors.map((editor) => editor.email),
      createdAt: share.createdAt.toISOString(),
    }
  }

  async getUsage(userId: string): Promise<DriveUsageDto> {
    const usage = await ensureUsage(this.prisma, userId)
    return {
      usedBytes: usage.usedBytes.toString(),
      reservedBytes: usage.reservedBytes.toString(),
      quotaBytes: usage.quotaBytes.toString(),
    }
  }

  async getStats(userId: string): Promise<DriveStatsDto> {
    const usage = await ensureUsage(this.prisma, userId)
    const [itemCount, fileCount, folderCount] = await this.prisma.$transaction([
      this.prisma.driveItem.count({ where: ordinaryDriveItemWhere({ userId }) }),
      this.prisma.driveItem.count({ where: ordinaryDriveItemWhere({ userId, type: DRIVE_ITEM_TYPE.file }) }),
      this.prisma.driveItem.count({ where: ordinaryDriveItemWhere({ userId, type: DRIVE_ITEM_TYPE.folder }) }),
    ])
    return {
      itemCount,
      fileCount,
      folderCount,
      usedBytes: usage.usedBytes.toString(),
      reservedBytes: usage.reservedBytes.toString(),
      quotaBytes: usage.quotaBytes.toString(),
    }
  }

  async listItemTree(userId: string, input: DriveItemTreeListInput = {}): Promise<DriveItemTreeListPageDto> {
    let filters
    try { filters = parseDriveSearchFilters(input) } catch (cause) { throw new BadRequestException(cause instanceof Error ? cause.message : "搜索条件无效。") }
    const parentId = input.parentId ?? null
    const page = normalizeDriveItemTreePage(input)
    if (typeof this.prisma.$queryRaw === "function") {
      return this.listItemTreeWithRecursiveQuery(userId, parentId, page, filters)
    }
    if (parentId) await this.requireOwnedFolder(userId, parentId)
    const items = await this.prisma.driveItem.findMany({
      where: ordinaryDriveItemWhere({ userId }),
      include: driveItemWithShares,
      orderBy: [{ type: "asc" }, { createdAt: "desc" }],
    })
    const entries = filterDriveSearchItems(buildDriveItemTreeEntries(
      items.filter((item) => item.storageStatus === DRIVE_STORAGE_STATUS.active).map(toDriveItemDto),
      parentId,
    ), filters)
    const pageItems = entries.slice(page.offset, page.offset + page.limit)
    return {
      items: pageItems,
      total: entries.length,
      fileCount: entries.filter((item) => item.type === "file").length,
      folderCount: entries.filter((item) => item.type === "folder").length,
      hasMore: page.offset + page.limit < entries.length,
      nextOffset: page.offset + page.limit < entries.length ? page.offset + page.limit : null,
    }
  }

  private async listItemTreeWithRecursiveQuery(
    userId: string,
    parentId: string | null,
    page: { readonly offset: number; readonly limit: number },
    filters: import("@synapse/shared").DriveSearchFilters,
  ): Promise<DriveItemTreeListPageDto> {
    const search = driveSearchQuery(filters)
    const parentPath = parentId ? await this.resolveOwnedItemPath(userId, await this.requireOwnedFolder(userId, parentId)) : ""
    const parentData = parentId ? (await this.getItemsBatch(userId, [parentId])).results[0] : null
    if (parentData?.error) throw new NotFoundException("云盘目录不存在。")
    const rootAncestors = parentData?.data ? [...parentData.data.ancestors, { id: parentData.data.item.id, parentId: parentData.data.item.parentId, name: parentData.data.item.name, type: parentData.data.item.type }] : []
    const rootPredicate = parentId
      ? Prisma.sql`di."parentId" = ${parentId}`
      : Prisma.sql`di."parentId" IS NULL`
    const rootDepth = parentId ? 1 : 0
    const rootPathPrefix = parentPath ? `${parentPath}/` : ""
    const rows = await this.prisma.$queryRaw<DriveItemTreeQueryRow[]>`
      WITH RECURSIVE tree AS (
        SELECT
          di.id,
          di."parentId",
          di.type,
          di.name,
          di.size,
          di."mimeType",
          di."storageStatus",
          di."createdAt",
          di."updatedAt",
          concat(${rootPathPrefix}, di.name)::text AS path,
          ${rootDepth}::int AS depth,
          ${JSON.stringify(rootAncestors)}::jsonb AS ancestors,
          ARRAY[
            concat(
              di.type,
              ':',
              lpad((9223372036854775807::numeric - floor(extract(epoch from di."createdAt") * 1000000))::text, 22, '0'),
              ':',
              di.id
            )
          ]::text[] AS sort_path
        FROM "DriveItem" di
        WHERE di."userId" = ${userId}
          AND ${rootPredicate}
          AND di."deletedAt" IS NULL
          AND di."storageStatus" = ${DRIVE_STORAGE_STATUS.active}
          AND di."lifecycleStatus" = ${DRIVE_ITEM_LIFECYCLE_STATUS.active}
          AND NOT EXISTS (SELECT 1 FROM "PublicAsset" pa WHERE pa."itemId" = di.id)
          AND NOT EXISTS (
            SELECT 1
            FROM "DriveUploadSession" dus
            WHERE dus."itemId" = di.id
              AND dus.purpose = ${DRIVE_UPLOAD_PURPOSE.publicAssetUpload}
              AND dus.status = ${DRIVE_UPLOAD_STATUS.pending}
          )

        UNION ALL

        SELECT
          child.id,
          child."parentId",
          child.type,
          child.name,
          child.size,
          child."mimeType",
          child."storageStatus",
          child."createdAt",
          child."updatedAt",
          concat(tree.path, '/', child.name)::text AS path,
          tree.depth + 1 AS depth,
          tree.ancestors || jsonb_build_array(jsonb_build_object('id', tree.id, 'parentId', tree."parentId", 'name', tree.name, 'type', tree.type)) AS ancestors,
          tree.sort_path || concat(
            child.type,
            ':',
            lpad((9223372036854775807::numeric - floor(extract(epoch from child."createdAt") * 1000000))::text, 22, '0'),
            ':',
            child.id
          )
        FROM "DriveItem" child
        INNER JOIN tree ON child."parentId" = tree.id
        WHERE child."userId" = ${userId}
          AND child."deletedAt" IS NULL
          AND child."storageStatus" = ${DRIVE_STORAGE_STATUS.active}
          AND child."lifecycleStatus" = ${DRIVE_ITEM_LIFECYCLE_STATUS.active}
          AND NOT EXISTS (SELECT 1 FROM "PublicAsset" pa WHERE pa."itemId" = child.id)
          AND NOT EXISTS (
            SELECT 1
            FROM "DriveUploadSession" dus
            WHERE dus."itemId" = child.id
              AND dus.purpose = ${DRIVE_UPLOAD_PURPOSE.publicAssetUpload}
              AND dus.status = ${DRIVE_UPLOAD_STATUS.pending}
          )
      ),
      filtered AS (
        SELECT * FROM tree WHERE ${search.where}
      ),
      stats AS (
        SELECT
          count(*) AS total,
          count(*) FILTER (WHERE tree.type = ${DRIVE_ITEM_TYPE.file}) AS "fileCount",
          count(*) FILTER (WHERE tree.type = ${DRIVE_ITEM_TYPE.folder}) AS "folderCount"
        FROM filtered tree
      ),
      paged AS (
        SELECT *, row_number() OVER (ORDER BY ${search.order}) AS search_order
        FROM filtered tree
        ORDER BY ${search.order}
        OFFSET ${page.offset}
        LIMIT ${page.limit + 1}
      )
      SELECT
        paged.id,
        paged."parentId",
        paged.type,
        paged.name,
        paged.size,
        paged."mimeType",
        paged."storageStatus",
        paged."createdAt",
        paged."updatedAt",
        paged.path,
        paged.depth,
        paged.ancestors,
        stats.total,
        stats."fileCount",
        stats."folderCount",
        share.id AS "activeShareId"
      FROM stats
      LEFT JOIN paged ON true
      LEFT JOIN LATERAL (
        SELECT ds.id
        FROM "DriveShare" ds
        WHERE ds."itemId" = paged.id
          AND ds.enabled = true
          AND (ds."expiresAt" IS NULL OR ds."expiresAt" > NOW())
        ORDER BY ds."createdAt" DESC
        LIMIT 1
      ) share ON true
      ORDER BY paged.search_order
    `
    const entryRows = rows.filter(isDriveItemTreeEntryQueryRow)
    const pageRows = entryRows.slice(0, page.limit)
    const statsRow = rows[0]
    const total = statsRow ? numericCount(statsRow.total) : 0
    const fileCount = statsRow ? numericCount(statsRow.fileCount) : 0
    const folderCount = statsRow ? numericCount(statsRow.folderCount) : 0
    const hasMore = entryRows.length > page.limit
    return {
      items: pageRows.map(toDriveItemTreeEntryDto),
      total,
      fileCount,
      folderCount,
      hasMore,
      nextOffset: hasMore ? page.offset + page.limit : null,
    }
  }

  async ensureFolderPath(userId: string, input: DriveFolderPathEnsureInput, auditContext: DriveAuditContext = {}): Promise<DriveFolderPathEnsureResultDto> {
    const segments = normalizeDriveFolderPathSegments(input.segments)
    let parentId = input.parentId ?? null
    if (parentId) await this.requireOwnedFolder(userId, parentId)
    const created: DriveItemDto[] = []
    const reused: DriveItemDto[] = []

    await this.prisma.$transaction(async (tx) => {
      for (const name of segments) {
        const fileCollision = await tx.driveItem.findFirst({
          where: { userId, parentId, name, type: DRIVE_ITEM_TYPE.file, deletedAt: null, lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active, publicAsset: null },
          select: { id: true },
        })
        if (fileCollision) throw new BadRequestException("路径中存在同名文件。")

        const existingFolder = await tx.driveItem.findFirst({
          where: { userId, parentId, name, type: DRIVE_ITEM_TYPE.folder, deletedAt: null, lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active },
          include: driveItemWithShares,
        })
        if (existingFolder) {
          const dto = toDriveItemDto(existingFolder)
          reused.push(dto)
          parentId = dto.id
          continue
        }

        const folder = await tx.driveItem.create({
          data: {
            userId,
            parentId,
            type: DRIVE_ITEM_TYPE.folder,
            name,
            size: 0n,
            storageStatus: DRIVE_STORAGE_STATUS.active,
            uploadStatus: DRIVE_UPLOAD_STATUS.completed,
          },
          include: driveItemWithShares,
        })
        await this.recordDriveChange({
          userId,
          itemId: folder.id,
          parentId: folder.parentId,
          type: "created",
          name: folder.name,
          actor: userId,
        }, tx)
        const dto = toDriveItemDto(folder)
        created.push(dto)
        parentId = dto.id
      }
    })

    const item = created.at(-1) ?? reused.at(-1)
    if (!item) throw new BadRequestException("文件夹路径不能为空。")
    await this.recordDriveAudit({
      userId,
      action: "drive.folder_path.ensure",
      targetType: "drive.item",
      targetId: item.id,
      detail: { userId, itemId: item.id, createdCount: created.length, reusedCount: reused.length },
      ipAddress: auditContext.ipAddress,
    })
    return { item, created, reused }
  }

  async previewReorganization(userId: string, input: DriveReorganizationPreviewInput): Promise<DriveReorganizationPreviewDto> {
    const moves = await this.resolveReorganizationMoves(userId, input)
    const planId = `drive-reorg-${randomUUID()}`
    const expiresAt = new Date(Date.now() + DRIVE_REORGANIZATION_PLAN_TTL_MS)
    const plan: DriveReorganizationPlan = {
      userId,
      planId,
      expiresAt,
      moves: moves.planned,
      skipped: moves.skipped,
    }
    this.reorganizationPlans.set(planId, plan)
    this.pruneExpiredReorganizationPlans()
    return {
      planId,
      expiresAt: expiresAt.toISOString(),
      summary: {
        moveCount: moves.planned.length,
        skippedCount: moves.skipped.length,
        conflictCount: 0,
      },
      moves: moves.planned,
      skipped: moves.skipped,
      conflicts: [],
    }
  }

  async applyReorganization(
    userId: string,
    input: DriveReorganizationApplyInput,
    auditContext: DriveAuditContext = {},
  ): Promise<DriveReorganizationApplyResultDto> {
    const plan = this.reorganizationPlans.get(input.planId)
    if (!plan || plan.userId !== userId) throw new BadRequestException("整理计划不存在或已过期。")
    if (plan.expiresAt.getTime() <= Date.now()) {
      this.reorganizationPlans.delete(input.planId)
      throw new BadRequestException("整理计划已过期，请重新预检。")
    }

    const validated = await this.validateReorganizationPlan(userId, plan)
    const changes = await Promise.all(validated.map(async (move) => {
      const item = await this.requireOwnedItem(userId, move.itemId)
      const targetParent = move.targetParentId ? await this.requireOwnedFolder(userId, move.targetParentId) : null
      return {
        ...move,
        previousParentId: item.parentId,
        pathHint: `/${await this.resolveOwnedItemPath(userId, item)}`,
        currentPathHint: targetParent ? `/${await this.resolveOwnedItemPath(userId, targetParent)}/${move.name}` : `/${move.name}`,
      }
    }))
    await this.prisma.$transaction(async (tx) => {
      for (const move of changes) {
        await tx.driveItem.update({
          where: { id: move.itemId },
          data: { parentId: move.targetParentId },
        })
        await this.recordDriveChange({
          userId,
          itemId: move.itemId,
          parentId: move.targetParentId,
          previousParentId: move.previousParentId,
          type: "moved",
          name: move.name,
          pathHint: move.pathHint,
          currentPathHint: move.currentPathHint,
          actor: userId,
        }, tx)
      }
    })
    this.reorganizationPlans.delete(input.planId)
    const auditMoves = summarizeReorganizationMoves(validated)
    const moveDetailsTruncated = validated.length > auditMoves.length
    await this.recordDriveAudit({
      userId,
      action: "drive.reorganization.apply",
      targetType: "drive.item",
      targetId: input.planId,
      detail: {
        userId,
        planId: input.planId,
        movedCount: validated.length,
        skippedCount: plan.skipped.length,
        moves: auditMoves,
        ...(moveDetailsTruncated ? { moveDetailsTruncated } : {}),
      },
      ipAddress: auditContext.ipAddress,
    })
    return {
      ok: true,
      movedCount: validated.length,
      skippedCount: plan.skipped.length,
      moves: auditMoves,
      ...(moveDetailsTruncated ? { moveDetailsTruncated } : {}),
    }
  }

  async getOwnerBrowserSnapshot(input: {
    readonly userId: string
    readonly itemId: string
    readonly surface: "standalone" | "console"
    readonly childrenPage?: DriveBrowserChildrenPageInput
  }): Promise<DriveBrowserSnapshotDto> {
    return traceDrivePreview("owner", async () => {
      const { root, current, breadcrumbs: breadcrumbItems } = await measureDrivePreview("access", () => this.resolveOwnedBrowserCurrent(input))
      const route: DriveBrowserRouteContext = { context: "owner", surface: input.surface }
      const currentVersionId = await this.findCurrentDriveFileVersionId(current)
      const [children, preview, collaboration] = await Promise.all([
        current.type === DRIVE_ITEM_TYPE.folder
          ? this.listActiveChildrenPage(root.userId, current.id, input.childrenPage)
          : Promise.resolve(emptyDriveBrowserChildrenPage(input.childrenPage)),
        this.buildBrowserPreview(current, route, currentVersionId),
        this.buildCollaborationCapability(current, currentVersionId, true),
      ])

      return {
        context: "owner",
        surface: input.surface,
        isOwner: true,
        current: buildDriveBrowserItemDto({ item: toDriveBrowserSourceItem(current), route }),
        breadcrumbs: breadcrumbItems.map((item) => buildDriveBrowserBreadcrumb({ item: toDriveBrowserSourceItem(item), route })),
        children: children.items.map((item) => buildDriveBrowserItemDto({ item: toDriveBrowserSourceItem(item), route })),
        childrenPage: children.page,
        preview,
        edit: buildDriveBrowserEdit({
          canWrite: true,
          item: current,
          preview,
          currentVersionId,
        }),
        annotation: buildDriveBrowserAnnotationCapability({ item: current, canComment: true }),
        collaboration,
        canDownload: current.type === DRIVE_ITEM_TYPE.file,
        canZip: current.type === DRIVE_ITEM_TYPE.folder,
      }
    })
  }

  async getOwnerConsoleRootBrowserSnapshot(userId: string, childrenPage?: DriveBrowserChildrenPageInput): Promise<DriveBrowserSnapshotDto> {
    const pageInput = normalizeDriveBrowserChildrenPage(childrenPage)
    const children = await this.prisma.driveItem.findMany({
      where: { userId, parentId: null, deletedAt: null, storageStatus: DRIVE_STORAGE_STATUS.active, lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active, publicAsset: null },
      include: driveItemWithShares,
      orderBy: [{ type: "asc" }, { createdAt: "desc" }],
      skip: pageInput.offset,
      take: pageInput.limit + 1,
    })
    const page = buildDriveBrowserChildrenPage(pageInput, children.length)
    const pageItems = children.slice(0, pageInput.limit)

    return {
      context: "owner",
      surface: "console",
      isOwner: true,
      current: buildConsoleDriveRootItemDto(),
      breadcrumbs: [buildConsoleDriveRootBreadcrumb()],
      children: pageItems.map((item) => buildDriveBrowserItemDto({
        item: toDriveBrowserSourceItem(item),
        route: { context: "owner", surface: "console" },
      })),
      childrenPage: page,
      preview: null,
      edit: null,
      annotation: null,
      collaboration: null,
      canDownload: false,
      canZip: false,
    }
  }

  async openOwnerBrowserItemDownload(input: {
    readonly userId: string
    readonly itemId: string
  }): Promise<DriveBrowserTransferResult> {
    const { current } = await this.resolveOwnedBrowserCurrent(input)
    if (current.type === DRIVE_ITEM_TYPE.folder) {
      return {
        kind: "zip",
        filename: `${current.name}.zip`,
        entries: this.createFolderZipEntries(current.userId, current.id),
      }
    }
    const storageKey = this.requireActiveFileStorage(current)
    const object = await this.storage.getObjectStream({ key: storageKey })
    return {
      kind: "file",
      stream: object.stream,
      fileName: current.name,
      size: object.size ?? current.size,
      contentType: resolveDriveDownloadContentType(current.name, object.contentType, current.mimeType),
    }
  }

  async resolveOwnerMarkdownPdfSource(input: {
    readonly userId: string
    readonly itemId: string
    readonly maxBytes: number
    readonly maxImages: number
    readonly signal?: AbortSignal
  }): Promise<DriveMarkdownPdfSource> {
    const { current } = await this.resolveOwnedBrowserCurrent(input)
    return this.buildMarkdownPdfSource(
      current,
      { context: "owner", surface: "standalone" },
      input.maxBytes,
      input.maxImages,
      input.signal,
    )
  }

  async resolveOwnerRenderAccess(input: {
    readonly userId: string
    readonly itemId: string
  }): Promise<DriveRenderedAssetValue> {
    const { current } = await this.resolveOwnedBrowserCurrent(input)
    const storageKey = this.requireActiveFileStorage(current)
    if (!isHtmlDriveItem(current.name, current.mimeType)) throw new BadRequestException("只能访问 HTML 文件。")
    const object = await this.storage.getObjectStream({ key: storageKey })
    return {
      stream: object.stream,
      size: object.size ?? current.size,
      contentType: "text/html; charset=utf-8",
    }
  }

  async getShareBrowserSnapshot(input: {
    readonly shareId: string
    readonly itemId?: string | null
    readonly password?: string
    readonly cookie?: string
    readonly accessCookie?: string
    readonly actorUserId?: string | null
    readonly childrenPage?: DriveBrowserChildrenPageInput
  }): Promise<DriveBrowserSnapshotDto> {
    return traceDrivePreview("share", async () => {
      const share = await measureDrivePreview("access", () => this.resolvePublicShare({
        shareId: input.shareId,
        password: input.password,
        cookie: input.cookie ?? input.accessCookie,
    }))
    const { root, current, breadcrumbs: breadcrumbItems } = await measureDrivePreview("access", () => this.resolveShareBrowserCurrent(share, input.itemId))
    const route: DriveBrowserRouteContext = {
      context: "share",
      surface: "standalone",
      shareId: input.shareId,
      rootItemId: root.id,
    }
    const [currentVersionId, shareWrite] = await Promise.all([
      this.findCurrentDriveFileVersionId(current),
      this.resolveShareWriteSnapshotState(share, input.actorUserId ?? null),
    ])
    const [children, preview, collaboration] = await Promise.all([
      current.type === DRIVE_ITEM_TYPE.folder
        ? this.listActiveChildrenPage(share.ownerId, current.id, input.childrenPage)
        : Promise.resolve(emptyDriveBrowserChildrenPage(input.childrenPage)),
      this.buildBrowserPreview(current, route, currentVersionId),
      this.buildCollaborationCapability(
        current,
        currentVersionId,
        shareWrite.canWrite,
        shareWrite.loginRequired ? "login_required" : "permission_denied",
      ),
    ])

    return {
      context: "share",
      surface: "standalone",
      isOwner: Boolean(input.actorUserId && input.actorUserId === share.ownerId),
      current: buildDriveBrowserItemDto({ item: toDriveBrowserSourceItem(current), route }),
      breadcrumbs: breadcrumbItems.map((item) => buildDriveBrowserBreadcrumb({ item: toDriveBrowserSourceItem(item), route })),
      children: children.items.map((item) => buildDriveBrowserItemDto({ item: toDriveBrowserSourceItem(item), route })),
      childrenPage: children.page,
      preview,
      edit: buildDriveBrowserEdit({
        canWrite: shareWrite.canWrite,
        item: current,
        preview,
        currentVersionId,
        unauthenticatedEditableShare: shareWrite.loginRequired,
      }),
      annotation: buildDriveBrowserAnnotationCapability({
        item: current,
        canComment: Boolean(input.actorUserId),
        reason: input.actorUserId ? null : "login_required",
      }),
      collaboration,
      canDownload: current.type === DRIVE_ITEM_TYPE.file,
      canZip: current.type === DRIVE_ITEM_TYPE.folder,
    }
    })
  }

  async validateDiscussionWriteAccess(tx: Prisma.TransactionClient, input: DriveDiscussionWriteAccess): Promise<void> {
    const actor = await tx.user.findFirst({ where: { id: input.actorUserId, status: "active" }, select: { id: true } })
    if (!actor) throw new ForbiddenException("没有评论权限。")
    const findItem = (id: string) => tx.driveItem.findFirst({
      where: { id, deletedAt: null, storageStatus: DRIVE_STORAGE_STATUS.active, lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active, publicAsset: null },
    })
    const item = await findItem(input.itemId)
    if (!item || !isCommentableMarkdownItem(item)) throw new NotFoundException("文档不存在。")
    if (input.kind === "owned") {
      if (item.userId !== input.actorUserId) throw new NotFoundException("文档不存在。")
      return
    }
    // Share settings changes take an update lock on this row; keep the checked
    // settings and credential fingerprint stable until the content commits.
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "DriveShare" WHERE "shareId" = ${input.shareId} FOR SHARE`)
    const share = await tx.driveShare.findFirst({ where: { shareId: input.shareId } })
    const now = new Date()
    if (!share || !share.enabled || share.id !== input.sourceShareId || share.userId !== item.userId
      || (share.expiresAt && share.expiresAt <= now)) throw new NotFoundException("文件未找到")
    let current = item
    const visited = new Set<string>()
    while (current.id !== share.itemId) {
      if (!current.parentId || visited.has(current.id)) throw new NotFoundException("文件未找到")
      visited.add(current.id)
      // Lock the current ancestor before reading its parent. Folder moves and
      // trash must finish before this check, or wait for this transaction.
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "DriveItem" WHERE "id" = ${current.parentId} FOR SHARE`)
      const parent = await findItem(current.parentId)
      if (!parent || parent.userId !== item.userId) throw new NotFoundException("文件未找到")
      current = parent
    }
    if (share.passwordEnabled) {
      const cookieOk = verifyDriveAccessCookie(input.cookie ?? undefined, {
        kind: "share", publicId: share.shareId, now, passwordHash: share.passwordHash,
        resourceExpiresAt: share.expiresAt, secret: this.accessSecret,
      })
      if (!cookieOk && !await verifyDrivePasswordInput(input.password, share.passwordHash)) throw new NotFoundException("文件未找到")
    }
    if (share.expiresAt && share.expiresAt <= new Date()) throw new NotFoundException("文件未找到")
  }

  async getDiscussionBrowserUrl(input: { userId: string; itemId: string; sourceShareId: string | null }): Promise<string | null> {
    try {
      await this.requireOwnedItem(input.userId, input.itemId)
      return buildOwnerDriveBrowserUrl(input.itemId)
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error
    }
    if (!input.sourceShareId) return null
    const share = await this.prisma.driveShare.findFirst({
      where: { id: input.sourceShareId, enabled: true, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }], item: { is: { publicAsset: null } } },
      include: { item: { include: { ...driveItemWithShares, publicAsset: true } }, ...driveShareWithEditors },
    })
    if (!share || share.item.deletedAt || share.item.publicAsset
      || share.item.storageStatus !== DRIVE_STORAGE_STATUS.active
      || share.item.lifecycleStatus !== DRIVE_ITEM_LIFECYCLE_STATUS.active) return null
    try {
      const { root, current } = await this.resolveShareBrowserCurrent(toDrivePublicShareValue(share), input.itemId)
      return buildShareDriveBrowserUrl(share.shareId, current.id === root.id ? null : current.id)
    } catch (error) {
      if (error instanceof NotFoundException) return null
      throw error
    }
  }

  async resolveShareAnnotationAccess(input: {
    readonly shareId: string
    readonly itemId?: string | null
    readonly password?: string
    readonly cookie?: string
    readonly accessCookie?: string
    readonly actorUserId?: string | null
  }): Promise<DriveShareAnnotationAccess> {
    const share = await this.resolvePublicShare({
      shareId: input.shareId,
      password: input.password,
      cookie: input.cookie ?? input.accessCookie,
    })
    const { current } = await this.resolveShareBrowserCurrent(share, input.itemId)
    return {
      sourceShareId: share.id,
      item: {
        id: current.id,
        userId: current.userId,
        name: current.name,
        type: current.type,
        mimeType: current.mimeType,
        storageKey: current.storageKey,
      },
      canComment: isCommentableMarkdownItem(current) && Boolean(input.actorUserId),
    }
  }

  async resolveCollaborationAccess(input: {
    readonly context: DriveCollaborationJoinContext
    readonly actorUserId: string | null
    readonly shareCookie?: string
  }): Promise<DriveCollaborationAccess> {
    if (input.context.kind === "owner") {
      if (!input.actorUserId) throw new UnauthorizedException("未登录或登录已过期。")
      const item = await this.requireOwnedItem(input.actorUserId, input.context.itemId)
      return {
        itemId: item.id,
        ownerId: item.userId,
        itemName: item.name,
        mimeType: item.mimeType,
        canWrite: true,
        userId: input.actorUserId,
      }
    }
    const share = await this.resolvePublicShare({ shareId: input.context.shareId, cookie: input.shareCookie })
    const { current } = await this.resolveShareBrowserCurrent(share, input.context.itemId)
    const write = await this.resolveShareWriteSnapshotState(share, input.actorUserId)
    return {
      itemId: current.id,
      ownerId: current.userId,
      itemName: current.name,
      mimeType: current.mimeType,
      canWrite: write.canWrite,
      userId: input.actorUserId,
    }
  }

  async checkpointOwnerCollaboration(
    userId: string,
    itemId: string,
    input: DriveCollaborationCheckpointInput,
  ): Promise<DriveCollaborationCheckpointResultDto> {
    await this.requireOwnedFile(userId, itemId)
    return this.checkpointCollaboration(itemId, input)
  }

  async checkpointShareCollaboration(input: {
    readonly actorUserId: string
    readonly shareId: string
    readonly itemId?: string | null
    readonly cookie?: string
    readonly checkpoint: DriveCollaborationCheckpointInput
  }): Promise<DriveCollaborationCheckpointResultDto> {
    const access = await this.resolveCollaborationAccess({
      context: { kind: "share", shareId: input.shareId, ...(input.itemId ? { itemId: input.itemId } : {}) },
      actorUserId: input.actorUserId,
      shareCookie: input.cookie,
    })
    if (!access.canWrite) throw new ForbiddenException("没有编辑权限。")
    return this.checkpointCollaboration(access.itemId, input.checkpoint)
  }

  private async checkpointCollaboration(
    itemId: string,
    input: DriveCollaborationCheckpointInput,
  ): Promise<DriveCollaborationCheckpointResultDto> {
    if (!this.collaboration?.isEnabled()) throw new BadRequestException("实时协同未启用。")
    const document = await this.prisma.driveCollaborationDocument.findUnique({ where: { itemId } })
    if (!document || document.epoch !== input.epoch) throw new ConflictException("协同代际已变化。")
    const result = await this.collaboration.checkpoint(itemId, `manual:${input.idempotencyKey}`)
    return { created: Boolean(result), item: result?.item ?? null, version: result?.version ?? null }
  }

  async resolveAnnotationDocument(item: {
    readonly id: string
    readonly type: string
    readonly name: string
    readonly mimeType: string | null
    readonly storageKey: string | null
  }): Promise<DriveAnnotationDocumentValue> {
    if (!isCommentableMarkdownItem(item) || item.type !== DRIVE_ITEM_TYPE.file || !item.storageKey) {
      throw new BadRequestException("该文件暂不支持评论。")
    }
    const allowStandaloneRawImages = isPlainDriveMarkdownItem(item)
    const liveDocument = this.collaboration?.getLiveDocument(item.id) ?? null
    const versionId = liveDocument?.checkpointVersionId ?? await measureAnnotationStage("version.read", () => this.findCurrentDriveFileVersionId(item))
    if (!versionId) throw new NotFoundException("文件版本不存在。")
    const [projectionRevision, epochRecord] = liveDocument
      ? [null, null]
      : await Promise.all([
          measureAnnotationStage("document.projectionRevision", async () => this.projections?.getRevision(versionId))
            .then((value) => value ?? null),
          measureAnnotationStage("document.epoch", () => this.prisma.driveCollaborationDocument.findUnique({
            where: { itemId: item.id }, select: { epoch: true },
          })),
        ])
    const liveDigest = liveDocument
      ? liveDocument.liveRevision !== undefined
        ? `live:${liveDocument.liveRevision}`
        : createHash("sha256").update(liveDocument.sourceText).update(liveDocument.projectionSource).update(JSON.stringify(liveDocument.projection)).digest("hex")
      : null
    const cacheKey = (revision: string | null) => buildDriveMarkdownPreviewCacheKey({
      itemId: item.id,
      versionId,
      storageKey: item.storageKey!,
      allowStandaloneRawImages,
      liveEpoch: liveDocument?.epoch ?? null,
      digest: liveDigest ?? revision,
    })
    const lookupKey = cacheKey(projectionRevision)
    const cached = await this.annotationDocuments.get(lookupKey, async () => {
      const previewHit = this.markdownPreviews.peek(lookupKey)
      if (previewHit && !previewHit.truncated) {
        return {
          sourceText: previewHit.document.sourceText,
          renderedText: previewHit.document.renderedText,
          projection: previewHit.document.projection,
        }
      }
      return this.loadAnnotationMarkdown(item, versionId, liveDocument, allowStandaloneRawImages)
    }, (value) => cacheKey(liveDocument ? null : createHash("sha256").update(JSON.stringify(value.projection)).digest("hex")))
    recordAnnotationMetrics({
      documentCacheHit: Number(cached.status === "hit"), documentComputationShared: Number(cached.status === "shared"),
      sourceChars: cached.value.sourceText.length, renderedChars: cached.value.renderedText.length,
      hasLiveDocument: Number(Boolean(liveDocument)),
    })
    const epoch = liveDocument?.epoch ?? epochRecord?.epoch ?? null
    return { versionId, epoch, ...cached.value }
  }

  private async loadAnnotationMarkdown(
    item: Parameters<DriveService["resolveAnnotationDocument"]>[0],
    versionId: string,
    liveDocument: ReturnType<DriveCollaborationService["getLiveDocument"]>,
    allowStandaloneRawImages: boolean,
  ): Promise<Pick<DriveAnnotationDocumentValue, "sourceText" | "renderedText" | "projection">> {
    const sourcePreview = liveDocument ? null : await measureAnnotationStage("document.source", () => this.readTextPreview(item.storageKey!))
    if (sourcePreview?.truncated) throw new PayloadTooLargeException("文件内容过大。")
    const sourceText = liveDocument?.sourceText ?? sourcePreview?.text ?? ""
    const storedProjection = liveDocument ? null : await measureAnnotationStage("document.projection", async () => this.projections?.load(versionId)) ?? null
    const projectionMatchesSource = storedProjection?.sourceSha256 === createHash("sha256").update(sourceText).digest("hex")
    const storedProjectionHasImages = projectionMatchesSource && storedProjection?.imageAnchorsVersion === 1
    recordAnnotationMetrics({ sourceChars: sourceText.length, hasLiveDocument: Number(Boolean(liveDocument)), hasStoredProjection: Number(Boolean(storedProjection)) })
    const rendered = await measureAnnotationStage("document.render", async () => prepareDriveMarkdownDocument(sourceText, liveDocument
      ? {
          allowStandaloneRawImages,
          projection: liveDocument.projectionSource === sourceText && liveDocument.projection.imageAnchorsVersion === 1 && liveDocument.projection.parserVersion === DRIVE_MARKDOWN_PARSER_VERSION
            ? liveDocument.projection
            : null,
          previousProjection: liveDocument.projectionSource === sourceText && liveDocument.projection.imageAnchorsVersion === 1 && liveDocument.projection.parserVersion === DRIVE_MARKDOWN_PARSER_VERSION
            ? null
            : { source: liveDocument.projectionSource, projection: liveDocument.projection },
        }
      : {
          allowStandaloneRawImages,
          projection: storedProjectionHasImages ? storedProjection : null,
          previousProjection: storedProjection && projectionMatchesSource
            ? { source: sourceText, projection: storedProjection }
            : !this.projections
              ? null
            : await measureAnnotationStage("document.previousProjection", () => this.projections!.loadPrevious({ itemId: item.id, versionId })),
        }))
    recordAnnotationMetrics({ renderedChars: rendered.renderedText.length })
    if (!liveDocument && (!storedProjectionHasImages || rendered.projection !== storedProjection)) {
      await measureAnnotationStage("document.projection", async () => this.projections?.persist({ itemId: item.id, versionId, projection: rendered.projection }))
    }
    return { sourceText, renderedText: rendered.renderedText, projection: rendered.projection }
  }

  resolveAnnotationCrdtRange(itemId: string, selector: import("@synapse/shared").DriveAnnotationCrdtRangeSelector) {
    return this.collaboration?.resolveRelativeRange(itemId, selector) ?? null
  }

  async resolveAnnotationDiffRange(
    itemId: string,
    baseVersionId: string | null,
    currentSource: string,
    range: import("@synapse/shared").DriveAnnotationTextPositionSelector,
  ) {
    return (await this.resolveAnnotationDiffRanges(itemId, baseVersionId, currentSource, [range]))[0] ?? null
  }

  async resolveAnnotationDiffRanges(
    itemId: string,
    baseVersionId: string | null,
    currentSource: string,
    ranges: readonly import("@synapse/shared").DriveAnnotationTextPositionSelector[],
  ) {
    if (!baseVersionId || ranges.length === 0) return ranges.map(() => null)
    const version = await this.prisma.driveFileVersion.findFirst({
      where: { id: baseVersionId, itemId, deletedAt: null },
      select: { storageKey: true },
    })
    if (!version) return ranges.map(() => null)
    const previous = await this.readTextPreview(version.storageKey)
    if (previous.truncated) return ranges.map(() => null)
    return mapDriveMarkdownSourceRanges(previous.text, currentSource, ranges)
  }

  async openShareBrowserItemDownload(input: {
    readonly shareId: string
    readonly itemId?: string | null
    readonly password?: string
    readonly cookie?: string
    readonly accessCookie?: string
  }): Promise<DriveBrowserTransferResult> {
    const share = await this.resolvePublicShare({
      shareId: input.shareId,
      password: input.password,
      cookie: input.cookie ?? input.accessCookie,
    })
    if (input.itemId && input.itemId !== share.item.id && share.type === "file") {
      const current = await this.resolveShareMarkdownImageDownload(share, input.itemId)
      const storageKey = this.requireActiveFileStorage(current)
      const object = await this.storage.getObjectStream({ key: storageKey })
      return {
        kind: "file",
        stream: object.stream,
        fileName: current.name,
        size: object.size ?? current.size,
        contentType: inferDrivePublicAssetMimeType(current.name) ?? "application/octet-stream",
      }
    }
    const { current } = await this.resolveShareBrowserCurrent(share, input.itemId)
    if (current.type === DRIVE_ITEM_TYPE.folder) {
      return {
        kind: "zip",
        filename: `${current.name}.zip`,
        entries: this.createFolderZipEntries(share.ownerId, current.id),
      }
    }
    const storageKey = this.requireActiveFileStorage(current)
    const object = await this.storage.getObjectStream({ key: storageKey })
    return {
      kind: "file",
      stream: object.stream,
      fileName: current.name,
      size: object.size ?? current.size,
      contentType: resolveDriveDownloadContentType(current.name, object.contentType, current.mimeType),
    }
  }

  async resolveShareMarkdownPdfSource(input: {
    readonly shareId: string
    readonly itemId?: string | null
    readonly password?: string
    readonly cookie?: string
    readonly maxBytes: number
    readonly maxImages: number
    readonly signal?: AbortSignal
  }): Promise<DriveMarkdownPdfSource> {
    const access = await this.resolvePublicShareAccess({
      shareId: input.shareId,
      password: input.password,
      cookie: input.cookie,
    })
    if (access.status !== "ok") throw createDriveShareUnlockRequiredException()
    const share = access.value
    const { root, current } = await this.resolveShareBrowserCurrent(share, input.itemId)
    return this.buildMarkdownPdfSource(current, {
      context: "share",
      surface: "standalone",
      shareId: input.shareId,
      rootItemId: root.id,
    }, input.maxBytes, input.maxImages, input.signal)
  }

  async prepareOpenApiShareDownload(input: {
    readonly shareId: string
    readonly itemId?: string | null
    readonly password?: string
    readonly sourceType: "share" | "share_item"
  }): Promise<DriveOpenApiDownloadPreparationResult> {
    let access: DrivePublicAccessResult<DrivePublicShareValue>
    try {
      access = await this.resolvePublicShareAccess({
        shareId: input.shareId,
        password: input.password,
      })
    } catch (error) {
      if (error instanceof NotFoundException) return { status: "not_found" }
      throw error
    }
    if (access.status === "password_required") return { status: "password_required" }
    if (access.status !== "ok") return { status: "not_found" }

    let current: DriveItemRecordWithStorage
    try {
      current = (await this.resolveShareBrowserCurrent(access.value, input.itemId)).current
    } catch (error) {
      if (error instanceof NotFoundException) return { status: "not_found" }
      throw error
    }

    const target = {
      kind: "share" as const,
      shareId: input.shareId,
      itemId: current.id,
    }
    if (current.type === DRIVE_ITEM_TYPE.folder) {
      const entries = await this.createOpenApiFolderEntries(current.userId, current.id)
      if (!entries) return { status: "archive_too_large" }
      return {
        status: "ok",
        artifact: {
          sourceType: input.sourceType,
          artifactType: "archive",
          fileName: `${current.name}.zip`,
          mimeType: "application/zip",
          size: null,
          entryPath: null,
          target,
          entries,
        },
      }
    }

    const version = await this.requireCurrentOpenApiFileVersion(current)
    return {
      status: "ok",
      artifact: {
        sourceType: input.sourceType,
        artifactType: "file",
        fileName: current.name,
        mimeType: resolveDriveDownloadContentType(current.name, version.mimeType, current.mimeType) ?? "application/octet-stream",
        size: version.size,
        entryPath: null,
        target,
        entries: [toOpenApiDriveFileEntry(version, null)],
      },
    }
  }

  async revalidateOpenApiShareTarget(input: {
    readonly shareId: string
    readonly itemId: string
  }): Promise<boolean> {
    const share = await this.prisma.driveShare.findUnique({
      where: { shareId: input.shareId },
      include: { item: true },
    })
    if (!share || !share.enabled || share.disabledAt || (share.expiresAt && share.expiresAt.getTime() <= Date.now())) {
      return false
    }
    if (share.item.deletedAt || share.item.lifecycleStatus !== DRIVE_ITEM_LIFECYCLE_STATUS.active) return false
    const item = await this.findActiveDriveItem(share.userId, input.itemId)
    if (!item) return false
    if (item.id === share.itemId) return true
    return share.type === DRIVE_ITEM_TYPE.folder && this.isDescendantOf(item.id, share.itemId)
  }

  async resolveShareRenderAccess(input: {
    readonly shareId: string
    readonly itemId?: string | null
    readonly password?: string
    readonly cookie?: string
    readonly accessCookie?: string
  }): Promise<DrivePublicAccessResult<DriveRenderedAssetValue>> {
    const access = await this.resolvePublicShareAccess({
      shareId: input.shareId,
      password: input.password,
      cookie: input.cookie ?? input.accessCookie,
    })
    if (access.status !== "ok") return access
    const { current } = await this.resolveShareBrowserCurrent(access.value, input.itemId)
    const storageKey = this.requireActiveFileStorage(current)
    if (!isHtmlDriveItem(current.name, current.mimeType)) {
      throw new BadRequestException("只能访问 HTML 文件。")
    }
    const object = await this.storage.getObjectStream({ key: storageKey })
    return {
      status: "ok",
      value: {
        stream: object.stream,
        size: object.size ?? current.size,
        contentType: "text/html; charset=utf-8",
        passwordProtected: access.value.passwordEnabled,
      },
      ...(access.cookie ? { cookie: access.cookie } : {}),
    }
  }

  async resolvePublicShareAccess(input: {
    readonly shareId: string
    readonly password?: string
    readonly cookie?: string
    readonly now?: Date
  }): Promise<DrivePublicAccessResult<DrivePublicShareValue>> {
    const now = input.now ?? new Date()
    const share = await this.prisma.driveShare.findFirst({
      where: { shareId: input.shareId, enabled: true, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }], item: { is: { publicAsset: null } } },
      include: { item: { include: { ...driveItemWithShares, publicAsset: true } }, ...driveShareWithEditors },
    })
    if (
      !share
      || share.item.deletedAt
      || share.item.storageStatus !== DRIVE_STORAGE_STATUS.active
      || share.item.lifecycleStatus !== DRIVE_ITEM_LIFECYCLE_STATUS.active
      || share.item.publicAsset
    ) {
      throw new NotFoundException("文件未找到")
    }

    if (share.passwordEnabled) {
      const cookieOk = verifyDriveAccessCookie(input.cookie, {
        kind: "share",
        publicId: share.shareId,
        now,
        passwordHash: share.passwordHash,
        resourceExpiresAt: share.expiresAt,
        secret: this.accessSecret,
      })
      const passwordOk = await verifyDrivePasswordInput(input.password, share.passwordHash)
      if (!cookieOk && !passwordOk) return { status: "password_required" }
      return {
        status: "ok",
        value: toDrivePublicShareValue(share),
        ...(passwordOk
          ? {
            cookie: buildDriveAccessCookie({
              kind: "share",
              publicId: share.shareId,
              expiresAt: share.expiresAt,
              passwordHash: share.passwordHash,
              secret: this.accessSecret,
            }),
          }
          : {}),
      }
    }

    return { status: "ok", value: toDrivePublicShareValue(share) }
  }

  private async resolvePublicShare(input: {
    readonly shareId: string
    readonly password?: string
    readonly cookie?: string
  }): Promise<DrivePublicShareValue> {
    const result = await this.resolvePublicShareAccess(input)
    if (result.status !== "ok") throw new NotFoundException("文件未找到")
    return result.value
  }

  async listAdminItems(options: { pagination: PaginationQuery; filters: DriveAdminFilters }): Promise<PaginatedResponse<DriveAdminItemDto>> {
    const where = buildAdminWhere(options.filters)
    const [data, total] = await this.prisma.$transaction([
      this.prisma.driveItem.findMany({
        ...toPrismaArgs(options.pagination),
        where,
        include: { ...driveItemWithShares, user: { select: { email: true } } },
      }),
      this.prisma.driveItem.count({ where }),
    ])
    return {
      data: data.map((item) => ({
        ...toDriveItemDto(item),
        userId: item.userId,
        userEmail: item.user.email,
        storageDeletePending: item.storageDeletePending,
        lifecycleStatus: item.lifecycleStatus as DriveAdminItemDto["lifecycleStatus"],
      })),
      total,
      page: options.pagination.page,
      pageSize: options.pagination.pageSize,
    }
  }

  async deleteItemAsAdmin(itemId: string, actorEmail: string, ipAddress: string): Promise<{ readonly ok: true }> {
    const item = await this.prisma.driveItem.findFirst({ where: { id: itemId } })
    if (!item) throw new NotFoundException("文件不存在。")
    if (item.lifecycleStatus === DRIVE_ITEM_LIFECYCLE_STATUS.trashed) {
      await this.getLifecycleService().hideTrashedItem({ userId: item.userId, itemId, actorId: actorEmail, ipAddress, allowPublicAsset: true })
      return { ok: true }
    }
    if (item.lifecycleStatus === DRIVE_ITEM_LIFECYCLE_STATUS.hidden) return { ok: true }
    await this.getLifecycleService().trashItem({ userId: item.userId, itemId, actorId: actorEmail, ipAddress, allowPublicAsset: true })
    return { ok: true }
  }

  async openAdminItemDownload(itemId: string): Promise<DriveBrowserDownloadResult> {
    const item = await this.prisma.driveItem.findFirst({ where: { id: itemId } })
    if (!item) throw new NotFoundException("文件不存在。")
    if (item.type !== DRIVE_ITEM_TYPE.file) throw new BadRequestException("只能下载文件。")
    if (!item.storageKey || item.storageStatus !== DRIVE_STORAGE_STATUS.active) throw new NotFoundException("文件不存在。")
    const object = await this.storage.getObjectStream({ key: item.storageKey })
    return {
      stream: object.stream,
      fileName: item.name,
      size: object.size ?? item.size,
      contentType: object.contentType ?? item.mimeType,
    }
  }

  async restoreItemAsAdmin(itemId: string, actorEmail: string, ipAddress: string): Promise<DriveItemDto> {
    const item = await this.prisma.driveItem.findFirst({ where: { id: itemId } })
    if (!item) throw new NotFoundException("文件不存在。")
    return this.getLifecycleService().restoreItemAsAdmin({ userId: item.userId, itemId: item.id, actorId: actorEmail, ipAddress })
  }

  async getAdminStorageSummary(): Promise<DriveAdminStorageSummaryDto> {
    const visibleLifecycleStatuses = [
      DRIVE_ITEM_LIFECYCLE_STATUS.active,
      DRIVE_ITEM_LIFECYCLE_STATUS.trashed,
      DRIVE_ITEM_LIFECYCLE_STATUS.hidden,
    ]
    const [normalDriveGroups, publicAssetGroups, publicAssetRevisionAggregate] = await this.prisma.$transaction([
      this.prisma.driveItem.groupBy({
        by: ["lifecycleStatus"],
        where: {
          type: DRIVE_ITEM_TYPE.file,
          storageStatus: DRIVE_STORAGE_STATUS.active,
          lifecycleStatus: { in: visibleLifecycleStatuses },
          publicAsset: null,
        },
        _count: { _all: true },
        _sum: { size: true },
      }),
      this.prisma.publicAsset.groupBy({
        by: ["lifecycleStatus"],
        where: {
          deletedAt: null,
          lifecycleStatus: { in: visibleLifecycleStatuses },
        },
        _count: { _all: true },
        _sum: { size: true },
      }),
      this.prisma.publicAssetRevision.aggregate({
        _count: { _all: true },
        _sum: { size: true },
      }),
    ])
    const normalDrive = buildAdminStorageBucket(normalDriveGroups)
    const publicAssetBucket = buildAdminStorageBucket(publicAssetGroups)
    const revisionBytes = publicAssetRevisionAggregate._sum.size ?? 0n
    const quotaBytes = bucketQuotaBytes(normalDrive) + bucketQuotaBytes(publicAssetBucket)
    const documentImages = this.hostedDocumentImages
      ? await this.hostedDocumentImages.getStorageSummary()
      : { count: 0, bytes: "0" }
    const adminVisibleBytes = quotaBytes + BigInt(normalDrive.hidden.bytes) + BigInt(publicAssetBucket.hidden.bytes) + revisionBytes + BigInt(documentImages.bytes)
    return {
      normalDrive,
      publicAssets: publicAssetBucket,
      publicAssetRevisions: {
        count: publicAssetRevisionAggregate._count._all,
        bytes: revisionBytes.toString(),
      },
      documentImages,
      total: {
        quotaBytes: quotaBytes.toString(),
        adminVisibleBytes: adminVisibleBytes.toString(),
      },
    }
  }

  @Cron("*/15 * * * *")
  async scheduledPendingUploadSessionExpiry(): Promise<void> {
    try {
      await this.expirePendingUploadSessions()
    } catch (error) {
      this.logger.warn({
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: formatAuditError(error),
        ...(error instanceof Error && "code" in error && typeof error.code === "string"
          ? { errorCode: error.code }
          : {}),
      }, "Drive pending upload session cleanup failed")
    }
  }

  @Cron("*/30 * * * *")
  async scheduledPendingStorageDeleteRetry(): Promise<void> {
    try {
      await this.retryPendingDriveItemStorageDeletes()
      await this.retryPendingFileVersionDeletes()
    } catch (error) {
      this.logger.warn({
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: formatAuditError(error),
        ...(error instanceof Error && "code" in error && typeof error.code === "string"
          ? { errorCode: error.code }
          : {}),
      }, "Drive pending storage delete retry failed")
    }
  }

  async expirePendingUploadSessions(now = new Date()): Promise<{ readonly expired: number }> {
    const sessions = await this.prisma.driveUploadSession.findMany({
      where: { status: DRIVE_UPLOAD_STATUS.pending, expiresAt: { lte: now } },
      select: { id: true, userId: true, reservedBytes: true, itemId: true, storageKey: true },
    })
    for (const session of sessions) {
      const transitioned = await this.failUploadSession(session.userId, session.id, session.itemId, session.reservedBytes, DRIVE_UPLOAD_STATUS.expired, now, session.storageKey)
      if (transitioned) this.lifecycle?.cleanupUploadSessionState(session.id)
    }
    return { expired: sessions.length }
  }

  async backfillLegacyDriveAccessProtection(now = new Date()): Promise<{ readonly shares: number }> {
    const legacyShares = await this.prisma.driveShare.findMany({
      where: { enabled: true, passwordEnabled: false, passwordHash: null, accessSettingsAppliedAt: null },
      select: { id: true },
    })

    let shares = 0
    for (const share of legacyShares) {
      const material = await createDrivePasswordMaterial({ passwordEnabled: true, expiresIn: "3d" }, this.accessSecret, now)
      const result = await this.prisma.driveShare.updateMany({
        where: { id: share.id, enabled: true, passwordEnabled: false, passwordHash: null, accessSettingsAppliedAt: null },
        data: toDrivePasswordUpdateData(material, now),
      })
      if (result.count === 1) shares += 1
    }

    return { shares }
  }

  private async resolveReorganizationMoves(
    userId: string,
    input: DriveReorganizationPreviewInput,
  ): Promise<{
      readonly planned: DriveReorganizationPlannedMoveDto[]
      readonly skipped: Array<{ readonly itemId: string; readonly reason: string }>
    }> {
    if (!Array.isArray(input.moves) || input.moves.length === 0) throw new BadRequestException("整理计划不能为空。")
    const seen = new Set<string>()
    for (const move of input.moves) {
      if (seen.has(move.itemId)) throw new BadRequestException("整理计划包含重复条目。")
      seen.add(move.itemId)
    }

    const planned: DriveReorganizationPlannedMoveDto[] = []
    const skipped: Array<{ readonly itemId: string; readonly reason: string }> = []
    const movedFolders: string[] = []
    const plannedTargetMoves: DriveReorganizationTargetMove[] = []

    for (const move of input.moves) {
      const item = await this.requireOwnedItem(userId, move.itemId)
      const targetParentId = move.targetParentId ?? null
      if (targetParentId === item.id) throw new BadRequestException("不能移动到自身。")
      if (targetParentId) await this.requireOwnedFolder(userId, targetParentId)
      if (item.parentId === targetParentId) {
        skipped.push({ itemId: item.id, reason: "already-in-target" })
        continue
      }
      await this.assertNoSameTypeNameConflict({
        excludeItemId: item.id,
        message: item.type === DRIVE_ITEM_TYPE.folder ? "目标位置已有同名文件夹。" : "目标位置已有同名文件。",
        name: item.name,
        parentId: targetParentId,
        type: item.type,
        userId,
      })
      if (item.type === DRIVE_ITEM_TYPE.folder) {
        await this.assertNoFolderCycle(item.id, targetParentId)
        movedFolders.push(item.id)
      }
      plannedTargetMoves.push({ itemId: item.id, name: item.name, targetParentId, type: item.type })
      planned.push({
        itemId: item.id,
        name: item.name,
        fromParentId: item.parentId,
        targetParentId,
        updatedAt: item.updatedAt.toISOString(),
      })
    }

    await this.assertNoRelatedFoldersInReorganization(movedFolders)
    this.assertNoDuplicateReorganizationMovesInPlan(plannedTargetMoves)
    return { planned, skipped }
  }

  private async validateReorganizationPlan(
    userId: string,
    plan: DriveReorganizationPlan,
  ): Promise<DriveReorganizationPlannedMoveDto[]> {
    const movedFolders: string[] = []
    const plannedTargetMoves: DriveReorganizationTargetMove[] = []
    for (const move of plan.moves) {
      const item = await this.requireOwnedItem(userId, move.itemId)
      if (item.parentId !== move.fromParentId || item.updatedAt.toISOString() !== move.updatedAt || item.name !== move.name) {
        throw new BadRequestException("云盘内容已变化，请重新预检。")
      }
      if (move.targetParentId === item.id) throw new BadRequestException("不能移动到自身。")
      if (move.targetParentId) await this.requireOwnedFolder(userId, move.targetParentId)
      await this.assertNoSameTypeNameConflict({
        excludeItemId: item.id,
        message: item.type === DRIVE_ITEM_TYPE.folder ? "目标位置已有同名文件夹。" : "目标位置已有同名文件。",
        name: item.name,
        parentId: move.targetParentId,
        type: item.type,
        userId,
      })
      if (item.type === DRIVE_ITEM_TYPE.folder) {
        await this.assertNoFolderCycle(item.id, move.targetParentId)
        movedFolders.push(item.id)
      }
      plannedTargetMoves.push({ itemId: item.id, name: item.name, targetParentId: move.targetParentId, type: item.type })
    }
    await this.assertNoRelatedFoldersInReorganization(movedFolders)
    this.assertNoDuplicateReorganizationMovesInPlan(plannedTargetMoves)
    return [...plan.moves]
  }

  private assertNoDuplicateReorganizationMovesInPlan(moves: readonly DriveReorganizationTargetMove[]): void {
    const seenTargets = new Map<string, string>()
    for (const move of moves) {
      const key = `${move.targetParentId ?? "root"}\u0000${move.type}\u0000${move.name}`
      const existingItemId = seenTargets.get(key)
      if (existingItemId && existingItemId !== move.itemId) {
        throw new BadRequestException(move.type === DRIVE_ITEM_TYPE.folder ? "目标位置已有同名文件夹。" : "目标位置已有同名文件。")
      }
      seenTargets.set(key, move.itemId)
    }
  }

  private async assertNoRelatedFoldersInReorganization(folderIds: readonly string[]): Promise<void> {
    const movedFolderIds = new Set(folderIds)
    if (movedFolderIds.size < 2) return

    const parentIdByItemId = new Map<string, string | null>()
    for (const folderId of movedFolderIds) {
      const visited = new Set<string>()
      let currentId: string | null = folderId
      while (currentId) {
        if (visited.has(currentId)) break
        visited.add(currentId)
        const parentId = await this.findCachedDriveItemParentId(currentId, parentIdByItemId)
        if (!parentId) break
        if (movedFolderIds.has(parentId)) throw new BadRequestException("同一整理计划不能同时移动父子文件夹。")
        currentId = parentId
      }
    }
  }

  private async findCachedDriveItemParentId(itemId: string, cache: Map<string, string | null>): Promise<string | null> {
    if (!cache.has(itemId)) {
      const item = await this.prisma.driveItem.findUnique({
        where: { id: itemId },
        select: { parentId: true },
      })
      cache.set(itemId, item?.parentId ?? null)
    }
    return cache.get(itemId) ?? null
  }

  private pruneExpiredReorganizationPlans(now = Date.now()): void {
    for (const [planId, plan] of this.reorganizationPlans.entries()) {
      if (plan.expiresAt.getTime() <= now) this.reorganizationPlans.delete(planId)
    }
  }

  private async requireOwnedItem(userId: string, itemId: string) {
    const item = await this.prisma.driveItem.findFirst({
      where: ordinaryDriveItemWhere({ userId, id: itemId }),
      include: driveItemWithShares,
    })
    if (!item) throw new NotFoundException("文件不存在。")
    return item
  }

  private async requireOwnedFolder(userId: string, folderId: string) {
    const folder = await this.requireOwnedItem(userId, folderId)
    if (folder.type !== DRIVE_ITEM_TYPE.folder) throw new BadRequestException("目标不是文件夹。")
    return folder
  }

  private async resolveOwnedItemPath(
    userId: string,
    item: { readonly id: string; readonly parentId: string | null; readonly name: string },
  ): Promise<string> {
    const parts = [item.name]
    let parentId = item.parentId
    while (parentId) {
      const parent = await this.prisma.driveItem.findFirst({
        where: ordinaryDriveItemWhere({ userId, id: parentId }),
        select: { id: true, parentId: true, name: true },
      })
      if (!parent) break
      parts.unshift(parent.name)
      parentId = parent.parentId
    }
    return parts.join("/")
  }

  private async requireOwnedFile(userId: string, itemId: string) {
    const item = await this.requireOwnedItem(userId, itemId)
    if (item.type !== DRIVE_ITEM_TYPE.file) throw new BadRequestException("目标不是文件。")
    return item
  }

  private async requireOwnedFileVersion(userId: string, itemId: string, versionId: string) {
    const version = await this.prisma.driveFileVersion.findFirst({
      where: { id: versionId, itemId, userId, deletedAt: null },
    })
    if (!version) throw new NotFoundException("历史版本不存在。")
    return version
  }

  private assertFileVersionNotCleanupPending(version: { readonly deletePending: boolean }): void {
    if (version.deletePending) throw new BadRequestException("历史版本正在清理中。")
  }

  private async commitTextFileChange(input: {
    readonly ownerId: string
    readonly actorUserId: string
    readonly item: DriveItemRecordWithStorage
    readonly input: DriveFileTextUpdateInput
    readonly auditContext: DriveAuditContext
    readonly auditAction: string
    readonly shareRecordId?: string
    readonly shareId?: string
    readonly patchRecord?: { readonly idempotencyKey: string; readonly requestHash: string; readonly applied: readonly DriveFilePatchApplied[] }
  }): Promise<DriveFileContentUpdateResult> {
    if (input.input.contentType !== "text") throw new BadRequestException("编辑内容无效。")
    this.assertEditableTextFile(input.item)
    const body = Buffer.from(input.input.text, "utf8")
    const bodySize = BigInt(body.byteLength)
    if (bodySize > driveMaxFileBytes) throw new PayloadTooLargeException(`文件超过 ${DRIVE_MAX_FILE_SIZE_LABEL} 限制。`)
    try {
      await this.collaboration?.prepareExternalChange(input.item.id)
    } catch (error) {
      this.collaboration?.resumeExternalChange(input.item.id)
      throw error
    }
    let currentVersionId: string | null
    try {
      currentVersionId = await this.findCurrentDriveFileVersionId(input.item)
    } catch (error) {
      this.collaboration?.resumeExternalChange(input.item.id)
      throw error
    }
    if (!currentVersionId || currentVersionId !== input.input.baseVersionId) {
      this.collaboration?.resumeExternalChange(input.item.id)
      throw driveFileContentStaleConflict(currentVersionId)
    }

    const nextVersionId = createDriveFileVersionId()
    const nextStorageKey = driveVersionStorageKey(input.item.id, nextVersionId)
    let committed = false
    try {
      await this.storage.putObject({
        key: nextStorageKey,
        body,
        contentType: input.item.mimeType,
      })
      const result = await this.prisma.$transaction(async (tx) => {
        await lockDriveItemMutation(tx, input.item.id)
        const currentItem = await tx.driveItem.findFirst({
          where: { id: input.item.id, userId: input.ownerId, deletedAt: null, storageStatus: DRIVE_STORAGE_STATUS.active, lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active },
          include: driveItemWithShares,
        }) as DriveItemRecordWithStorage | null
        if (!currentItem || currentItem.type !== DRIVE_ITEM_TYPE.file || !currentItem.storageKey) throw new NotFoundException("文件不存在。")
        const transactionCurrentVersion = await tx.driveFileVersion.findFirst({
          where: { itemId: currentItem.id, storageKey: currentItem.storageKey, deletedAt: null },
          select: { id: true },
        })
        if (!transactionCurrentVersion || transactionCurrentVersion.id !== input.input.baseVersionId) {
          throw driveFileContentStaleConflict(transactionCurrentVersion?.id)
        }
        await reserveDriveUsageBytes(tx, input.ownerId, bodySize)
        await updateDriveUsageAfterUploadCompletion(tx, input.ownerId, {
          reservedBytes: bodySize,
          usedBytesDelta: bodySize,
        })
        await createDriveFileVersion(tx, {
          id: nextVersionId,
          itemId: currentItem.id,
          userId: input.ownerId,
          storageKey: nextStorageKey,
          size: bodySize,
          mimeType: currentItem.mimeType,
          source: DRIVE_FILE_VERSION_SOURCE.onlineEdit,
          createdBy: input.actorUserId,
        })
        const item = await tx.driveItem.update({
          where: { id: currentItem.id },
          data: {
            storageKey: nextStorageKey,
            size: bodySize,
            mimeType: currentItem.mimeType,
            storageStatus: DRIVE_STORAGE_STATUS.active,
            uploadStatus: DRIVE_UPLOAD_STATUS.completed,
          },
          include: driveItemWithShares,
        })
        const version = await tx.driveFileVersion.findUnique({
          where: { id: nextVersionId },
        })
        if (!version) throw new NotFoundException("历史版本不存在。")
        await this.recordDriveChange({
          userId: input.ownerId,
          itemId: item.id,
          parentId: item.parentId,
          type: "content_updated",
          versionId: version.id,
          etag: version.etag,
          name: item.name,
          actor: input.actorUserId,
        }, tx)
        const collaborationEpoch = await this.collaboration?.replaceEpochInTransaction(tx, item.id, version.id)
        if (resolveDriveBrowserPreviewKind(toDriveBrowserSourceItem(item)) === "markdown") {
          await this.hostedDocumentImages?.activateReferencedImages(tx, { sourceItemId: item.id, markdown: input.input.text })
        }
        if (input.patchRecord) {
          await tx.driveFilePatchRequest.create({
            data: {
              userId: input.ownerId,
              itemId: item.id,
              idempotencyKey: input.patchRecord.idempotencyKey,
              requestHash: input.patchRecord.requestHash,
              previousVersionId: input.input.baseVersionId,
              versionId: version.id,
              sizeBytes: bodySize,
              applied: input.patchRecord.applied.map((entry) => ({ ...entry })),
              expiresAt: new Date(Date.now() + DRIVE_AGENT_PATCH_RECORD_MS),
            },
          })
        }
        return { item, version, collaborationEpoch }
      })
      committed = true
      if (result.collaborationEpoch) this.collaboration?.finalizeExternalChange(result.item.id, result.collaborationEpoch, result.version.id)
      await this.recordDriveAudit({
        userId: input.actorUserId,
        action: input.auditAction,
        targetType: "drive.item",
        targetId: result.item.id,
        detail: {
          ownerId: input.ownerId,
          actorUserId: input.actorUserId,
          itemId: result.item.id,
          versionId: result.version.id,
          size: result.version.size.toString(),
          ...(input.shareRecordId ? { shareRecordId: input.shareRecordId } : {}),
          ...(input.shareId ? { shareId: input.shareId } : {}),
        },
        ipAddress: input.auditContext.ipAddress,
      })
      return {
        item: toDriveItemDto(result.item),
        version: toDriveFileVersionDto(result.version, result.item.storageKey),
      }
    } catch (error) {
      if (!committed) await this.deleteTemporaryUploadObject(nextStorageKey)
      if (!committed) this.collaboration?.resumeExternalChange(input.item.id)
      if (isUniqueConstraintError(error)) throw driveFileContentStaleConflict()
      throw error
    }
  }

  private assertEditableTextFile(item: DriveItemRecordWithStorage): void {
    if (item.type !== DRIVE_ITEM_TYPE.file || !item.storageKey) throw new BadRequestException("目标不是文件。")
    const previewKind = resolveDriveBrowserPreviewKind(toDriveBrowserSourceItem(item))
    if (!isDriveTextEditablePreviewKind(previewKind)) throw new BadRequestException("文件类型暂不支持编辑。")
  }

  private assertAgentEditableTextFile(item: DriveItemRecordWithStorage): void {
    try { this.assertEditableTextFile(item) }
    catch { throw new BadRequestException({ code: "DRIVE_FILE_CONTENT_UNSUPPORTED", message: "文件不是可编辑的 Markdown、纯文本或 HTML 源文件。" }) }
  }

  private assertDocumentImageUploadTarget(item: DriveItemRecordWithStorage): void {
    this.assertActiveBrowserItem(item)
    this.assertEditableTextFile(item)
    if (resolveDriveBrowserPreviewKind(toDriveBrowserSourceItem(item)) !== "markdown") {
      throw new BadRequestException("仅 Markdown 文档支持插入图片。")
    }
  }

  private requireHostedDocumentImages(): DriveDocumentHostedImageService {
    if (!this.hostedDocumentImages) throw new Error("DriveDocumentHostedImageService is not available.")
    return this.hostedDocumentImages
  }

  private async requireEditableShareFile(input: {
    readonly actorUserId: string
    readonly shareId: string
    readonly itemId?: string | null
    readonly password?: string
    readonly cookie?: string
    readonly accessCookie?: string
  }): Promise<{ readonly share: DrivePublicShareValue; readonly current: DriveItemRecordWithStorage }> {
    const access = await this.resolvePublicShareAccess({
      shareId: input.shareId,
      password: input.password,
      cookie: input.cookie ?? input.accessCookie,
    })
    if (access.status !== "ok") throw createDriveShareUnlockRequiredException()
    const share = access.value
    const { current } = await this.resolveShareBrowserCurrent(share, input.itemId)
    if (current.type !== DRIVE_ITEM_TYPE.file) throw new BadRequestException("目标不是文件。")
    const actor = await this.prisma.user.findUnique({ where: { id: input.actorUserId }, select: { email: true } })
    if (!actor) throw new UnauthorizedException("未登录或登录已过期。")
    if (!canUserEditShare({
      accessMode: share.accessMode,
      actorUserId: input.actorUserId,
      actorEmail: actor.email,
      ownerId: share.ownerId,
      editorEmails: share.editorEmails,
    })) throw new ForbiddenException("没有编辑权限。")
    return { share, current }
  }

  private async buildCollaborationCapability(
    item: { readonly id: string; readonly name: string; readonly type: string },
    currentVersionId: string | null,
    canWrite: boolean,
    unavailableReason: DriveBrowserCollaborationCapabilityDto["reason"] = "permission_denied",
  ): Promise<DriveBrowserCollaborationCapabilityDto | null> {
    if (item.type !== DRIVE_ITEM_TYPE.file || !item.name.toLowerCase().endsWith(".md")) return null
    const enabled = Boolean(this.collaboration?.isEnabled())
    const document = enabled && currentVersionId
      ? await this.collaboration!.ensureDocument(item.id, currentVersionId)
      : null
    return {
      enabled,
      canRead: enabled,
      canWrite: enabled && canWrite,
      epoch: document?.checkpointVersionId === currentVersionId ? document.epoch : null,
      checkpointVersionId: currentVersionId,
      websocketPath: "/api/drive/collaboration",
      reason: enabled ? canWrite ? null : unavailableReason : "disabled",
    }
  }

  private async resolveOwnedBrowserCurrent(input: {
    readonly userId: string
    readonly itemId: string
  }): Promise<{
    readonly root: DriveItemRecordWithStorage
    readonly current: DriveItemRecordWithStorage
    readonly breadcrumbs: readonly DriveItemRecordWithStorage[]
  }> {
    const current = await this.requireOwnedItem(input.userId, input.itemId) as DriveItemRecordWithStorage
    this.assertActiveBrowserItem(current)
    const breadcrumbs: DriveItemRecordWithStorage[] = [current]
    let cursor = current
    while (cursor.parentId) {
      const parent = await this.findActiveDriveItem(input.userId, cursor.parentId)
      if (!parent) throw new NotFoundException("文件未找到")
      breadcrumbs.push(parent)
      cursor = parent
    }
    breadcrumbs.reverse()
    return { root: cursor, current, breadcrumbs }
  }

  private async resolveShareBrowserCurrent(
    share: DrivePublicShareValue,
    currentItemId?: string | null,
  ): Promise<{
    readonly root: DriveItemRecordWithStorage
    readonly current: DriveItemRecordWithStorage
    readonly breadcrumbs: readonly DriveItemRecordWithStorage[]
  }> {
    const root = await this.findActiveDriveItem(share.ownerId, share.item.id)
    if (!root) throw new NotFoundException("文件未找到")
    if (!currentItemId || currentItemId === root.id) return { root, current: root, breadcrumbs: [root] }
    if (share.type !== "folder") throw new NotFoundException("文件未找到")

    const current = await this.findActiveDriveItem(share.ownerId, currentItemId)
    if (!current) throw new NotFoundException("文件未找到")
    const breadcrumbs: DriveItemRecordWithStorage[] = [current]
    let cursor = current
    while (cursor.id !== root.id) {
      if (!cursor.parentId) throw new NotFoundException("文件未找到")
      const parent = await this.findActiveDriveItem(share.ownerId, cursor.parentId)
      if (!parent) throw new NotFoundException("文件未找到")
      breadcrumbs.push(parent)
      cursor = parent
    }
    breadcrumbs.reverse()
    return { root, current, breadcrumbs }
  }

  private async findActiveDriveItem(userId: string, itemId: string): Promise<DriveItemRecordWithStorage | null> {
    return this.prisma.driveItem.findFirst({
      where: { id: itemId, userId, deletedAt: null, storageStatus: DRIVE_STORAGE_STATUS.active, lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active, publicAsset: null },
      include: driveItemWithShares,
    }) as Promise<DriveItemRecordWithStorage | null>
  }

  private async findCurrentDriveFileVersionId(item: {
    readonly id: string
    readonly type: string
    readonly storageKey: string | null
  }): Promise<string | null> {
    if (item.type !== DRIVE_ITEM_TYPE.file || !item.storageKey) return null
    const version = await this.prisma.driveFileVersion.findFirst({
      where: { itemId: item.id, storageKey: item.storageKey, deletedAt: null },
      select: { id: true },
    })
    return version?.id ?? null
  }

  private async resolveShareWriteSnapshotState(
    share: DrivePublicShareValue,
    actorUserId: string | null,
  ): Promise<{ readonly canWrite: boolean; readonly loginRequired: boolean }> {
    if (!actorUserId) {
      return {
        canWrite: false,
        loginRequired: share.accessMode !== DRIVE_SHARE_ACCESS_MODE.linkRead,
      }
    }
    const actor = await this.prisma.user.findUnique({
      where: { id: actorUserId },
      select: { email: true },
    })
    if (!actor) return { canWrite: false, loginRequired: false }
    return {
      canWrite: canUserEditShare({
        accessMode: share.accessMode,
        actorUserId,
        actorEmail: actor.email,
        ownerId: share.ownerId,
        editorEmails: share.editorEmails,
      }),
      loginRequired: false,
    }
  }

  private async listActiveChildren(userId: string, parentId: string): Promise<DriveItemRecordWithStorage[]> {
    return this.prisma.driveItem.findMany({
      where: { userId, parentId, deletedAt: null, storageStatus: DRIVE_STORAGE_STATUS.active, lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active, publicAsset: null },
      include: driveItemWithShares,
      orderBy: [{ type: "asc" }, { createdAt: "desc" }],
    }) as Promise<DriveItemRecordWithStorage[]>
  }

  private async listActiveChildrenPage(
    userId: string,
    parentId: string | null,
    input?: DriveBrowserChildrenPageInput,
  ): Promise<DriveBrowserChildrenResult> {
    const pageInput = normalizeDriveBrowserChildrenPage(input)
    const children = await this.prisma.driveItem.findMany({
      where: { userId, parentId, deletedAt: null, storageStatus: DRIVE_STORAGE_STATUS.active, lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active, publicAsset: null },
      include: driveItemWithShares,
      orderBy: [{ type: "asc" }, { createdAt: "desc" }],
      skip: pageInput.offset,
      take: pageInput.limit + 1,
    }) as DriveItemRecordWithStorage[]
    return {
      items: children.slice(0, pageInput.limit),
      page: buildDriveBrowserChildrenPage(pageInput, children.length),
    }
  }

  private async buildOwnedBrowserBreadcrumbs(
    userId: string,
    root: DriveItemRecordWithStorage,
    current: DriveItemRecordWithStorage,
    route: DriveBrowserRouteContext,
  ) {
    const items = await this.collectBrowserBreadcrumbItems({ userId, root, current })
    return items.map((item) => buildDriveBrowserBreadcrumb({ item: toDriveBrowserSourceItem(item), route }))
  }

  private async buildShareBrowserBreadcrumbs(
    userId: string,
    root: DriveItemRecordWithStorage,
    current: DriveItemRecordWithStorage,
    route: DriveBrowserRouteContext,
  ) {
    const items = await this.collectBrowserBreadcrumbItems({ userId, root, current })
    return items.map((item) => buildDriveBrowserBreadcrumb({ item: toDriveBrowserSourceItem(item), route }))
  }

  private async collectBrowserBreadcrumbItems(input: {
    readonly userId: string
    readonly root: DriveItemRecordWithStorage
    readonly current: DriveItemRecordWithStorage
  }): Promise<DriveItemRecordWithStorage[]> {
    const items: DriveItemRecordWithStorage[] = [input.current]
    let cursor = input.current
    while (cursor.id !== input.root.id) {
      if (!cursor.parentId) throw new NotFoundException("文件未找到")
      const parent = await this.findActiveDriveItem(input.userId, cursor.parentId)
      if (!parent) throw new NotFoundException("文件未找到")
      items.push(parent)
      cursor = parent
    }
    return items.reverse()
  }

  private async buildMarkdownPdfSource(
    current: DriveItemRecordWithStorage,
    route: DriveBrowserRouteContext,
    maxBytes: number,
    maxImages: number,
    signal?: AbortSignal,
  ): Promise<DriveMarkdownPdfSource> {
    const item = toDriveBrowserSourceItem(current)
    if (current.type !== DRIVE_ITEM_TYPE.file || resolveDriveBrowserPreviewKind(item) !== "markdown") {
      throw new BadRequestException("仅支持导出 Markdown 文件。")
    }
    const storageKey = this.requireActiveFileStorage(current)
    const liveDocument = this.collaboration?.getLiveDocument(current.id) ?? null
    const source = liveDocument
      ? { text: liveDocument.sourceText, truncated: Buffer.byteLength(liveDocument.sourceText, "utf8") > maxBytes }
      : await readStreamTextPrefix((await this.storage.getObjectStream({ key: storageKey })).stream, maxBytes, signal)
    if (source.truncated) throw new PayloadTooLargeException("Markdown 文件超过 10 MiB，无法导出。")
    const storedAuthorizationSource = liveDocument && route.context === "share" && route.rootItemId === current.id
      ? await readStreamTextPrefix((await this.storage.getObjectStream({ key: storageKey })).stream, maxBytes, signal)
      : null
    if (storedAuthorizationSource?.truncated) {
      throw new PayloadTooLargeException("Markdown 文件超过 10 MiB，无法导出。")
    }

    const allowStandaloneRawImages = isPlainDriveMarkdownItem(item)
    return {
      itemId: current.id,
      name: current.name,
      sourceText: source.text,
      allowStandaloneRawImages,
      relativeImages: new Map(),
      ...(storedAuthorizationSource ? { relativeImageAuthorizationText: storedAuthorizationSource.text } : {}),
      resolveRelativeImages: async (images, authorizationImages, resolveSignal) => {
        const references = new Map<string, DriveMarkdownRelativeImageReference>()
        for (const image of images) {
          if (!image.resourceKey.startsWith("relative:")) continue
          const reference = parseDriveMarkdownRelativeImageSrc(image.source)
          if (reference && !references.has(image.resourceKey)) references.set(image.resourceKey, reference)
        }
        if (references.size > maxImages) {
          throw new PayloadTooLargeException(`Markdown 图片超过 ${maxImages} 个，无法导出。`)
        }
        let shareFileImageIds: ReadonlySet<string> | undefined
        if (route.context === "share" && route.rootItemId === current.id) {
          const authorizationReferences = new Map<string, DriveMarkdownRelativeImageReference>()
          for (const image of authorizationImages) {
            if (!image.resourceKey.startsWith("relative:")) continue
            if (!references.has(image.resourceKey)) continue
            const reference = parseDriveMarkdownRelativeImageSrc(image.source)
            if (reference && !authorizationReferences.has(image.resourceKey)) {
              authorizationReferences.set(image.resourceKey, reference)
            }
          }
          const authorized = await this.resolveDriveMarkdownRelativeImageReferences(
            [...authorizationReferences.values()],
            current,
            undefined,
            resolveSignal,
          )
          shareFileImageIds = new Set(authorized.flatMap(({ item: image }) => image ? [image.id] : []))
        }
        const resolvedImages = await this.resolveDriveMarkdownRelativeImageReferences(
          [...references.values()],
          current,
          route,
          resolveSignal,
          shareFileImageIds,
        )
        const relativeImages = new Map<string, { storageKey: string; size: bigint; mimeType: string | null }>()
        for (const { reference, item: image } of resolvedImages) {
          if (!image?.storageKey) continue
          relativeImages.set(driveMarkdownImageResourceKey(reference.src), {
            storageKey: image.storageKey,
            size: image.size,
            mimeType: image.mimeType,
          })
        }
        return relativeImages
      },
    }
  }

  private async buildBrowserPreview(
    current: DriveItemRecordWithStorage,
    route: DriveBrowserRouteContext,
    knownVersionId?: string | null,
  ) {
    if (current.type === DRIVE_ITEM_TYPE.folder) return null
    const item = toDriveBrowserSourceItem(current)
    const kind = resolveDriveBrowserPreviewKind(item)
    const storageKey = this.requireActiveFileStorage(current)
    if (shouldReadDriveBrowserTextPreview(kind)) {
      if (kind === "markdown") {
        const plainMarkdown = isPlainDriveMarkdownItem(item)
        const live = this.collaboration?.getLiveDocument(current.id) ?? null
        const versionId = live?.checkpointVersionId
          ?? (knownVersionId !== undefined ? knownVersionId : await this.findCurrentDriveFileVersionId(current))
        const prepared = await loadDriveMarkdownPreview(this.markdownPreviews, {
          itemId: current.id, versionId, storageKey, allowStandaloneRawImages: plainMarkdown, live,
        }, {
          readSource: () => this.readTextPreview(storageKey),
          getRevision: async () => versionId ? await this.projections?.getRevision(versionId) ?? null : null,
          loadProjection: async () => versionId ? await this.projections?.load(versionId) ?? null : null,
          loadPrevious: async () => versionId ? await this.projections?.loadPrevious({ itemId: current.id, versionId }) ?? null : null,
          persist: async (projection) => { if (versionId) await this.projections?.persist({ itemId: current.id, versionId, projection }) },
        })
        const preview = { text: prepared.document.sourceText, truncated: prepared.truncated }
        const relativeImages = plainMarkdown
          ? await measureDrivePreview("images", () =>
              this.resolveDriveMarkdownRelativeImageReferences(prepared.document.relativeImages, current, route),
            )
          : []
        const relativeImageUrls = new Map(relativeImages.map(({ reference, item: image }) => [
          reference.src,
          image ? appendDriveMarkdownUrlSuffix(
            route.context === "owner"
              ? buildOwnerDriveDownloadUrl(image.id)
              : buildShareDriveDownloadUrl(route.shareId, image.id),
            reference.suffix,
          ) : null,
        ]))
        const rendered = await measureDrivePreview("render", () => renderPreparedDriveMarkdownDocument(prepared.document, {
          relativeImageUrls,
          imageLoading: "browser",
        }))
        return buildDriveBrowserPreview({
          item,
          route,
          text: preview.text,
          html: rendered.html,
          outline: rendered.outline,
          markdownProjection: rendered.projection,
          truncated: preview.truncated,
          relativeImages: relativeImages.map(({ reference, item: image }) => ({
            src: reference.src,
            resolvedUrl: image ? appendDriveMarkdownUrlSuffix(
              route.context === "owner"
                ? buildOwnerDriveDownloadUrl(image.id)
                : buildShareDriveDownloadUrl(route.shareId, image.id),
              reference.suffix,
            ) : null,
          })),
        })
      }

      const preview = await this.readTextPreview(storageKey)
      return buildDriveBrowserPreview({ item, route, text: preview.text, html: null, truncated: preview.truncated })
    }
    if (shouldCreateDriveBrowserImagePreview(kind)) {
      const imageUrl = buildDriveBrowserItemDto({ item, route }).downloadUrl
      return buildDriveBrowserPreview({ item, route, imageUrl })
    }
    return buildDriveBrowserPreview({ item, route })
  }

  private async resolveDriveMarkdownRelativeImages(
    markdown: string,
    markdownItem: DriveItemRecordWithStorage,
    route?: DriveBrowserRouteContext,
    options?: {
      readonly unique?: boolean
      readonly maxUnique?: number
      readonly includeStandaloneRawImages?: boolean
    },
  ): Promise<ResolvedDriveMarkdownRelativeImage[]> {
    const extracted = extractDriveMarkdownRelativeImages(
      markdown,
      options?.maxUnique === undefined ? undefined : options.maxUnique + 1,
      {
        includeStandaloneRawImages: options?.includeStandaloneRawImages,
        dedupeKey: options?.unique
          ? (reference) => driveMarkdownImageResourceKey(reference.src)
          : undefined,
      },
    )
    const references = extracted
    if (options?.maxUnique !== undefined && references.length > options.maxUnique) {
      throw new PayloadTooLargeException(`Markdown 图片超过 ${options.maxUnique} 个，无法导出。`)
    }
    return this.resolveDriveMarkdownRelativeImageReferences(references, markdownItem, route)
  }

  private async resolveDriveMarkdownRelativeImageReferences(
    references: readonly DriveMarkdownRelativeImageReference[],
    markdownItem: DriveItemRecordWithStorage,
    route?: DriveBrowserRouteContext,
    signal?: AbortSignal,
    shareFileImageIdsOverride?: ReadonlySet<string>,
  ): Promise<ResolvedDriveMarkdownRelativeImage[]> {
    if (references.length === 0) return []
    if (signal?.aborted) throw new Error("DRIVE_PDF_EXPORT_ABORTED")
    const shareRoot = route?.context === "share"
      ? await this.findActiveDriveItem(markdownItem.userId, route.rootItemId)
      : null
    const shareFolderRootId = shareRoot?.type === DRIVE_ITEM_TYPE.folder ? shareRoot.id : null
    const shareFileImageIds = route?.context === "share" && shareRoot?.type === DRIVE_ITEM_TYPE.file
      ? shareFileImageIdsOverride ?? await this.resolveShareMarkdownImageIds(route.shareId, shareRoot)
      : null
    const lookupCache: RelativeImageLookupCache = {
      itemById: new Map(),
      childByParentAndName: new Map(),
      folderChildrenByParentId: new Map(),
      descendantById: new Map(),
    }

    return Promise.all(references.map(async (reference) => {
      if (signal?.aborted) throw new Error("DRIVE_PDF_EXPORT_ABORTED")
      const resolved = await this.resolveDriveMarkdownRelativeImageItem(markdownItem, reference, lookupCache)
      if (signal?.aborted) throw new Error("DRIVE_PDF_EXPORT_ABORTED")
      const allowed = resolved && (shareFolderRootId
        ? await this.isDescendantOfCached(resolved.id, shareFolderRootId, lookupCache)
        : shareFileImageIds
          ? shareFileImageIds.has(resolved.id)
          : true)
      const item = allowed ? resolved : null
      return { reference, item }
    }))
  }

  private async isDescendantOfCached(
    itemId: string,
    ancestorId: string,
    lookupCache: RelativeImageLookupCache,
  ): Promise<boolean> {
    let pending = lookupCache.descendantById.get(itemId)
    if (!pending) {
      pending = this.isDescendantOf(itemId, ancestorId)
      lookupCache.descendantById.set(itemId, pending)
    }
    return pending
  }

  private async resolveDriveMarkdownRelativeImageItem(
    markdownItem: DriveItemRecordWithStorage,
    reference: DriveMarkdownRelativeImageReference,
    lookupCache?: RelativeImageLookupCache,
  ): Promise<DriveItemRecordWithStorage | null> {
    if (reference.segments.length === 0 || reference.segments.length > DRIVE_MARKDOWN_IMAGE_PATH_MAX_SEGMENTS) return null

    let folderId = markdownItem.parentId
    let target: DriveItemRecordWithStorage | null = null
    for (let index = 0; index < reference.segments.length; index += 1) {
      const segment = reference.segments[index]
      const finalSegment = index === reference.segments.length - 1
      if (segment === ".") {
        target = null
        continue
      }
      if (segment === "..") {
        if (!folderId) return null
        const folder = lookupCache
          ? await this.findActiveDriveItemCached(markdownItem.userId, folderId, lookupCache)
          : await this.findActiveDriveItem(markdownItem.userId, folderId)
        if (!folder || folder.type !== DRIVE_ITEM_TYPE.folder) return null
        folderId = folder.parentId
        target = null
        continue
      }

      const child = await this.findActiveDriveChildByName(markdownItem.userId, folderId, segment, lookupCache)
      if (!child) return null
      if (finalSegment) {
        target = child
        continue
      }
      if (child.type !== DRIVE_ITEM_TYPE.folder) return null
      folderId = child.id
      target = child
    }

    if (!target || target.type !== DRIVE_ITEM_TYPE.file || !isSafeDriveMarkdownRasterName(target.name)) return null
    return target
  }

  private async findActiveDriveItemCached(
    userId: string,
    itemId: string,
    lookupCache: RelativeImageLookupCache,
  ): Promise<DriveItemRecordWithStorage | null> {
    let pending = lookupCache.itemById.get(itemId)
    if (!pending) {
      pending = this.findActiveDriveItem(userId, itemId)
      lookupCache.itemById.set(itemId, pending)
    }
    return pending
  }

  private async findActiveDriveChildByName(
    userId: string,
    parentId: string | null,
    normalizedName: string,
    lookupCache?: RelativeImageLookupCache,
  ): Promise<DriveItemRecordWithStorage | null> {
    const cacheKey = `${parentId ?? ""}\0${normalizedName}`
    if (lookupCache) {
      const existing = lookupCache.childByParentAndName.get(cacheKey)
      if (existing) return existing
    }
    const loadChild = async (): Promise<DriveItemRecordWithStorage | null> => {
      const activeChildrenWhere = {
        userId,
        parentId,
        deletedAt: null,
        storageStatus: DRIVE_STORAGE_STATUS.active,
        lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active,
        publicAsset: null,
      } as const
      const directMatches = await this.prisma.driveItem.findMany({
        where: { ...activeChildrenWhere, name: normalizedName },
        include: driveItemWithShares,
      }) as DriveItemRecordWithStorage[]
      const exactDirectMatches = directMatches.filter((child) => child.name.normalize("NFC") === normalizedName)
      if (exactDirectMatches.length === 1) return exactDirectMatches[0]
      if (exactDirectMatches.length > 1) return null

      const parentCacheKey = parentId ?? ""
      let folderChildrenPromise = lookupCache?.folderChildrenByParentId.get(parentCacheKey)
      if (!folderChildrenPromise) {
        folderChildrenPromise = this.prisma.driveItem.findMany({
          where: activeChildrenWhere,
          include: driveItemWithShares,
        }) as Promise<DriveItemRecordWithStorage[]>
        lookupCache?.folderChildrenByParentId.set(parentCacheKey, folderChildrenPromise)
      }
      const normalizedMatches = await folderChildrenPromise
      const exactNormalizedMatches = normalizedMatches.filter((child) => child.name.normalize("NFC") === normalizedName)
      return exactNormalizedMatches.length === 1 ? exactNormalizedMatches[0] : null
    }
    const pending = loadChild()
    lookupCache?.childByParentAndName.set(cacheKey, pending)
    return pending
  }

  private async resolveShareMarkdownImageDownload(
    share: DrivePublicShareValue,
    itemId: string,
  ): Promise<DriveItemRecordWithStorage> {
    const markdownItem = await this.findActiveDriveItem(share.ownerId, share.item.id)
    const imageItem = await this.findActiveDriveItem(share.ownerId, itemId)
    if (
      !markdownItem
      || !isPlainDriveMarkdownItem(markdownItem)
      || !imageItem
      || imageItem.type !== DRIVE_ITEM_TYPE.file
      || !isSafeDriveMarkdownRasterName(imageItem.name)
    ) {
      throw new NotFoundException("文件未找到")
    }

    const allowedIds = await this.resolveShareMarkdownImageIds(share.shareId, markdownItem)
    if (!allowedIds.has(imageItem.id)) throw new NotFoundException("文件未找到")
    return imageItem
  }

  private async resolveShareMarkdownImageIds(
    shareId: string,
    markdownItem: DriveItemRecordWithStorage,
  ): Promise<ReadonlySet<string>> {
    const versionId = await this.findCurrentDriveFileVersionId(markdownItem)
    if (!versionId) return new Set()
    const latestChange = await this.prisma.driveChange.findFirst({
      where: { userId: markdownItem.userId },
      orderBy: { sequence: "desc" },
      select: { sequence: true },
    })
    const cacheKey = `${shareId}:${versionId}:${latestChange?.sequence.toString() ?? "0"}`
    let allowedIds = this.markdownShareImageIds.get(cacheKey)
    if (!allowedIds) {
      const storageKey = this.requireActiveFileStorage(markdownItem)
      const preview = await this.readTextPreview(storageKey)
      const resolved = await this.resolveDriveMarkdownRelativeImages(preview.text, markdownItem, undefined, {
        includeStandaloneRawImages: isPlainDriveMarkdownItem(markdownItem),
      })
      allowedIds = new Set(resolved.flatMap(({ item }) => item ? [item.id] : []))
      this.rememberMarkdownShareImageIds(cacheKey, allowedIds)
    }
    return allowedIds
  }

  private rememberMarkdownShareImageIds(cacheKey: string, itemIds: ReadonlySet<string>): void {
    if (this.markdownShareImageIds.size >= DRIVE_MARKDOWN_SHARE_CACHE_MAX_ENTRIES) {
      const oldestKey = this.markdownShareImageIds.keys().next().value
      if (typeof oldestKey === "string") this.markdownShareImageIds.delete(oldestKey)
    }
    this.markdownShareImageIds.set(cacheKey, itemIds)
  }

  private async assertShareMarkdownRelativeImageEditAllowed(input: {
    readonly share: DrivePublicShareValue
    readonly item: DriveItemRecordWithStorage
    readonly nextMarkdown: string
  }): Promise<void> {
    const storageKey = this.requireActiveFileStorage(input.item)
    const currentMarkdown = await this.readInlineEditableTextFile(storageKey)
    const currentSources = new Set(extractDriveMarkdownRelativeImages(currentMarkdown).map(({ src }) => src))
    const nextReferences = extractDriveMarkdownRelativeImages(input.nextMarkdown)
    const addedReferences = nextReferences.filter(({ src }) => !currentSources.has(src))
    if (addedReferences.length === 0) return

    const currentResolved = await this.resolveDriveMarkdownRelativeImages(currentMarkdown, input.item)
    const currentItemIds = new Set(currentResolved.flatMap(({ item }) => item ? [item.id] : []))
    const shareRoot = input.share.type === "folder"
      ? await this.findActiveDriveItem(input.share.ownerId, input.share.item.id)
      : null

    for (const reference of addedReferences) {
      const resolved = await this.resolveDriveMarkdownRelativeImageItem(input.item, reference)
      const allowed = input.share.type === "file"
        ? Boolean(resolved && currentItemIds.has(resolved.id))
        : Boolean(resolved && shareRoot && await this.isDescendantOf(resolved.id, shareRoot.id))
      if (!allowed) throw new ForbiddenException("不能通过编辑扩大分享文件的图片访问范围。")
    }
  }

  private async readTextPreview(storageKey: string): Promise<{ readonly text: string; readonly truncated: boolean }> {
    const object = await this.storage.getObjectStream({ key: storageKey })
    return readStreamTextPrefix(object.stream, DRIVE_MAX_FILE_BYTES)
  }

  private async readInlineEditableTextFile(storageKey: string): Promise<string> {
    const object = await this.storage.getObjectStream({ key: storageKey })
    const content = await readStreamTextPrefix(object.stream, DRIVE_MAX_FILE_BYTES)
    if (content.truncated) throw new PayloadTooLargeException(`文件超过 ${DRIVE_MAX_FILE_SIZE_LABEL} 限制。`)
    return content.text
  }

  private requireActiveFileStorage(item: DriveItemRecordWithStorage): string {
    if (item.type !== DRIVE_ITEM_TYPE.file || item.storageStatus !== DRIVE_STORAGE_STATUS.active || !item.storageKey) {
      throw new NotFoundException("文件未找到")
    }
    return item.storageKey
  }

  private assertActiveBrowserItem(item: DriveItemRecordWithStorage): void {
    if (item.storageStatus !== DRIVE_STORAGE_STATUS.active) throw new NotFoundException("文件未找到")
  }

  private async assertNoFolderCycle(itemId: string, parentId: string | null): Promise<void> {
    let currentParentId = parentId
    while (currentParentId) {
      if (currentParentId === itemId) throw new BadRequestException("不能移动到子文件夹。")
      const parent = await this.prisma.driveItem.findUnique({
        where: { id: currentParentId },
        select: { parentId: true },
      })
      currentParentId = parent?.parentId ?? null
    }
  }

  private async isDescendantOf(itemId: string, ancestorId: string): Promise<boolean> {
    let current = await this.prisma.driveItem.findUnique({
      where: { id: itemId },
      select: { parentId: true },
    })
    while (current?.parentId) {
      if (current.parentId === ancestorId) return true
      current = await this.prisma.driveItem.findUnique({
        where: { id: current.parentId },
        select: { parentId: true },
      })
    }
    return false
  }

  private async failUploadSession(
    userId: string,
    sessionId: string,
    itemId: string,
    reservedBytes: bigint,
    status: string,
    now = new Date(),
    storageKey?: string,
  ): Promise<boolean> {
    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.driveUploadSession.updateMany({
        where: { id: sessionId, userId, status: DRIVE_UPLOAD_STATUS.pending },
        data: { status, failedAt: now },
      })
      if (updated.count === 0) return { transitioned: false, overwrite: false }
      const item = await tx.driveItem.findUnique({
        where: { id: itemId },
        select: { storageKey: true, storageStatus: true },
      })
      const overwrite = Boolean(item && storageKey && item.storageStatus === DRIVE_STORAGE_STATUS.active && item.storageKey !== storageKey)
      if (!overwrite) {
        await tx.driveItem.update({
          where: { id: itemId },
          data: { storageStatus: DRIVE_STORAGE_STATUS.failed, uploadStatus: status },
        })
      }
      if (reservedBytes > 0n) {
        await tx.driveUsage.update({
          where: { userId },
          data: { reservedBytes: { decrement: reservedBytes } },
        })
      }
      return { transitioned: true, overwrite }
    })
    if (result.transitioned && storageKey) {
      if (result.overwrite) await this.deleteTemporaryUploadObject(storageKey)
      else await this.deleteStorageObject(itemId, storageKey)
    }
    return result.transitioned
  }

  private async rollbackFolderUploadPrepare(
    userId: string,
    rootItemId: string,
    preservedItemIds: ReadonlySet<string> = new Set(),
    preparedSessionIds: readonly string[] = [],
    now = new Date(),
  ): Promise<void> {
    const itemIds = await this.listDriveSubtreeItemIds(this.prisma, userId, rootItemId)
    const rollbackItemIds = itemIds.filter((itemId) => !preservedItemIds.has(itemId))
    if (rollbackItemIds.length === 0 && preparedSessionIds.length === 0) return

    await this.prisma.$transaction(async (tx) => {
      const pendingSessions = await tx.driveUploadSession.findMany({
        where: {
          userId,
          status: DRIVE_UPLOAD_STATUS.pending,
          OR: [
            ...(rollbackItemIds.length > 0 ? [{ itemId: { in: rollbackItemIds } }] : []),
            ...(preparedSessionIds.length > 0 ? [{ id: { in: [...preparedSessionIds] } }] : []),
          ],
        },
        select: { id: true, reservedBytes: true },
      })
      const pendingSessionIds = pendingSessions.map((session) => session.id)
      const reservedBytes = pendingSessions.reduce((sum, session) => sum + session.reservedBytes, 0n)

      if (pendingSessionIds.length > 0) {
        await tx.driveUploadSession.updateMany({
          where: { id: { in: pendingSessionIds }, userId, status: DRIVE_UPLOAD_STATUS.pending },
          data: { status: DRIVE_UPLOAD_STATUS.failed, failedAt: now },
        })
      }
      if (rollbackItemIds.length > 0) {
        await tx.driveChange.deleteMany({
          where: { userId, itemId: { in: rollbackItemIds } },
        })
        await tx.driveItem.updateMany({
          where: { id: { in: rollbackItemIds }, userId, deletedAt: null },
          data: {
            deletedAt: now,
            storageStatus: DRIVE_STORAGE_STATUS.failed,
            uploadStatus: DRIVE_UPLOAD_STATUS.failed,
          },
        })
      }
      if (reservedBytes > 0n) {
        await tx.driveUsage.update({
          where: { userId },
          data: { reservedBytes: { decrement: reservedBytes } },
        })
      }
    })
  }

  private async listDriveSubtreeItemIds(prisma: DrivePrismaClient, userId: string, rootItemId: string): Promise<string[]> {
    const itemIds: string[] = []
    const queue = [rootItemId]

    while (queue.length > 0) {
      const itemId = queue.shift()!
      itemIds.push(itemId)
      const children = await prisma.driveItem.findMany({
        where: { userId, parentId: itemId },
        select: { id: true },
      })
      queue.push(...children.map((child) => child.id))
    }

    return itemIds
  }

  private async updateShareAccessSettings(
    shareId: string,
    material: DrivePasswordMaterial,
    accessMode: DriveShareAccessMode,
    editorEmails: readonly string[],
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.driveShareEditor.deleteMany({ where: { driveShareId: shareId } })
      return tx.driveShare.update({
        where: { id: shareId },
        data: {
          ...toDrivePasswordUpdateData(material),
          accessMode,
          ...(editorEmails.length > 0
            ? { editors: { create: editorEmails.map((email) => ({ email })) } }
            : {}),
        },
        include: driveShareWithEditors,
      })
    })
  }

  private async buildExistingSharePasswordMaterial(
    share: {
      readonly passwordEnabled: boolean
      readonly passwordHash: string | null
      readonly passwordEncrypted: string | null
      readonly expiresAt: Date | null
    },
    normalizedSettings: NormalizedDriveAccessSettings,
    explicitSettings: DriveAccessSettingsUpdateInput,
  ): Promise<DrivePasswordMaterial> {
    const expiresAt = explicitSettings.expiresIn === undefined
      ? share.expiresAt
      : computeDriveAccessExpiresAt(normalizedSettings.expiresIn)
    if (!normalizedSettings.passwordEnabled) {
      return {
        passwordEnabled: false,
        password: null,
        passwordHash: null,
        passwordEncrypted: null,
        expiresAt,
      }
    }
    if (explicitSettings.passwordEnabled === true || !share.passwordEnabled || !share.passwordHash || !share.passwordEncrypted) {
      const material = await createDrivePasswordMaterial(normalizedSettings, this.accessSecret)
      return { ...material, expiresAt }
    }
    return {
      passwordEnabled: true,
      password: this.decryptStoredPassword(share.passwordEncrypted),
      passwordHash: share.passwordHash,
      passwordEncrypted: share.passwordEncrypted,
      expiresAt,
    }
  }

  private async createUniqueShare(
    itemId: string,
    userId: string,
    type: string,
    material: DrivePasswordMaterial,
    accessMode: DriveShareAccessMode,
    editorEmails: readonly string[],
  ) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        return await this.prisma.driveShare.create({
          data: {
            itemId,
            userId,
            type,
            shareId: createDriveShareId(),
            ...toDrivePasswordUpdateData(material),
            accessMode,
            ...(editorEmails.length > 0
              ? { editors: { create: editorEmails.map((email) => ({ email })) } }
              : {}),
          },
          include: driveShareWithEditors,
        })
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error
        const racedShare = await this.prisma.driveShare.findFirst({
          where: { itemId, userId, enabled: true },
          include: driveShareWithEditors,
        })
        if (racedShare) {
          return this.updateShareAccessSettings(racedShare.id, material, accessMode, editorEmails)
        }
      }
    }
    throw new Error("Unable to create unique drive share id.")
  }

  private async recordDriveAudit(input: {
    readonly userId: string
    readonly action: string
    readonly targetType: string
    readonly targetId: string
    readonly detail: Record<string, unknown>
    readonly ipAddress?: string
  }): Promise<void> {
    try {
      const actorEmail = await this.resolveDriveAuditActorEmail(input.userId)
      await this.auditLog?.record({
        adminEmail: actorEmail,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        detail: redactDriveAuditDetail(input.detail),
        ipAddress: input.ipAddress ?? "system",
      })
    } catch (error) {
      this.logger.warn({
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        errorName: error instanceof Error ? error.name : typeof error,
        errorLength: String(error).length,
      }, "Drive audit log write failed")
    }
  }

  private async resolveDriveAuditActorEmail(userId: string): Promise<string> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    })
    return user?.email ?? userId
  }

  private async *createFolderZipEntries(userId: string, folderId: string): AsyncIterable<DriveFolderZipEntry> {
    const usedPaths = new Set<string>()
    const queue: Array<{ readonly parentId: string; readonly prefix: string }> = [{ parentId: folderId, prefix: "" }]

    while (queue.length > 0) {
      const current = queue.shift()!
      const children = await this.listActiveChildren(userId, current.parentId)
      for (const child of children) {
        const childPath = current.prefix ? `${current.prefix}/${child.name}` : child.name
        if (child.type === DRIVE_ITEM_TYPE.folder) {
          const folderPath = createUniqueDriveZipEntryPath(childPath, usedPaths)
          yield { path: `${folderPath}/`, storageKey: null }
          queue.push({ parentId: child.id, prefix: folderPath })
          continue
        }
        if (!child.storageKey) continue
        yield { path: createUniqueDriveZipEntryPath(childPath, usedPaths), storageKey: child.storageKey }
      }
    }
  }

  private async createOpenApiFolderEntries(
    userId: string,
    folderId: string,
  ): Promise<DriveOpenApiDownloadEntry[] | null> {
    const pending: Array<{ readonly parentId: string; readonly prefix: string }> = [
      { parentId: folderId, prefix: "" },
    ]
    const records: Array<
      | { readonly kind: "directory"; readonly relativePath: string }
      | { readonly kind: "file"; readonly relativePath: string; readonly item: DriveItemRecordWithStorage }
    > = []
    let fileCount = 0
    let totalBytes = 0n

    while (pending.length > 0) {
      const current = pending.shift()!
      const children = (await this.listActiveChildren(userId, current.parentId))
        .sort(compareOpenApiDriveItems)
      for (const child of children) {
        const relativePath = current.prefix ? `${current.prefix}/${child.name}` : child.name
        if (child.type === DRIVE_ITEM_TYPE.folder) {
          records.push({ kind: "directory", relativePath: `${relativePath}/` })
          pending.push({ parentId: child.id, prefix: relativePath })
          continue
        }
        fileCount += 1
        totalBytes += child.size
        if (fileCount > DRIVE_OPEN_API_ARCHIVE_MAX_FILES || totalBytes > DRIVE_OPEN_API_ARCHIVE_MAX_BYTES) {
          return null
        }
        records.push({ kind: "file", relativePath, item: child })
      }
    }

    records.sort((left, right) => compareCodePoints(left.relativePath, right.relativePath))
    const entries: DriveOpenApiDownloadEntry[] = []
    for (const record of records) {
      if (record.kind === "directory") {
        entries.push({
          entryType: "directory",
          relativePath: record.relativePath,
          storageKey: null,
          driveFileVersionId: null,
          immutableId: null,
          size: null,
          mimeType: null,
          etag: null,
          sha256: null,
        })
        continue
      }
      const version = await this.requireCurrentOpenApiFileVersion(record.item)
      entries.push(toOpenApiDriveFileEntry(version, record.relativePath))
    }
    return entries
  }

  private async requireCurrentOpenApiFileVersion(item: DriveItemRecordWithStorage) {
    const storageKey = this.requireActiveFileStorage(item)
    await this.prisma.$transaction((tx) => ensureCurrentDriveFileVersion(tx, { item }))
    const version = await this.prisma.driveFileVersion.findFirst({
      where: {
        itemId: item.id,
        storageKey,
        deletedAt: null,
        deletePending: false,
      },
    })
    if (!version) throw new NotFoundException("文件未找到")
    return version
  }

  private decryptStoredPassword(value: string | null | undefined): string | null {
    if (!value) return null
    return decryptDrivePassword(value, this.accessSecret)
  }

  private async deleteItemInternal(input: {
    readonly itemId: string
    readonly userId?: string
    readonly actorEmail: string
    readonly ipAddress: string
    readonly admin: boolean
  }): Promise<void> {
    const root = input.userId
      ? await this.requireOwnedItem(input.userId, input.itemId)
      : await this.prisma.driveItem.findFirst({ where: { id: input.itemId, deletedAt: null }, include: driveItemWithShares })
    if (!root) throw new NotFoundException("文件不存在。")
    const items = await this.collectSubtree(root.id)
    const itemIds = items.map((item) => item.id)
    const activeFiles = items.filter((item) => item.type === DRIVE_ITEM_TYPE.file && item.storageKey && item.storageStatus === DRIVE_STORAGE_STATUS.active)
    const deletedAt = new Date()
    let cancelledUploadSessions = 0
    let releasedReservedBytes = 0n
    let pendingUploadCleanup: Array<{ readonly itemId: string; readonly storageKey: string }> = []
    await this.prisma.$transaction(async (tx) => {
      const pendingUploadSessions = await tx.driveUploadSession.findMany({
        where: { userId: root.userId, itemId: { in: itemIds }, status: DRIVE_UPLOAD_STATUS.pending },
        select: { id: true, itemId: true, storageKey: true, reservedBytes: true },
      })
      const pendingSessionIds = pendingUploadSessions.map((session) => session.id)
      const pendingItemIds = pendingUploadSessions.map((session) => session.itemId)
      const pendingReservedBytes = pendingUploadSessions.reduce((sum, session) => sum + session.reservedBytes, 0n)

      await tx.driveShare.updateMany({
        where: { itemId: { in: itemIds } },
        data: { enabled: false, disabledAt: deletedAt },
      })
      if (pendingSessionIds.length > 0) {
        await tx.driveUploadSession.updateMany({
          where: { id: { in: pendingSessionIds }, userId: root.userId, status: DRIVE_UPLOAD_STATUS.pending },
          data: { status: DRIVE_UPLOAD_STATUS.cancelled, failedAt: deletedAt },
        })
      }
      await tx.driveItem.updateMany({
        where: { id: { in: itemIds } },
        data: {
          deletedAt,
          storageStatus: DRIVE_STORAGE_STATUS.deleted,
          uploadStatus: DRIVE_UPLOAD_STATUS.completed,
        },
      })
      if (pendingItemIds.length > 0) {
        await tx.driveItem.updateMany({
          where: { id: { in: pendingItemIds } },
          data: { uploadStatus: DRIVE_UPLOAD_STATUS.cancelled },
        })
      }
      const usageDelta = activeFiles.reduce((sum, item) => sum + item.size, 0n)
      if (usageDelta > 0n) {
        await tx.driveUsage.update({
          where: { userId: root.userId },
          data: { usedBytes: { decrement: usageDelta } },
        })
      }
      if (pendingReservedBytes > 0n) {
        await tx.driveUsage.update({
          where: { userId: root.userId },
          data: { reservedBytes: { decrement: pendingReservedBytes } },
        })
      }
      cancelledUploadSessions = pendingUploadSessions.length
      releasedReservedBytes = pendingReservedBytes
      pendingUploadCleanup = pendingUploadSessions.map((session) => ({
        itemId: session.itemId,
        storageKey: session.storageKey,
      }))
    })
    await this.recordDriveDeleteAuditSafely({
      adminEmail: input.actorEmail,
      action: input.admin ? "admin.drive.delete" : "drive.delete",
      targetType: "drive_item",
      targetId: root.id,
      detail: {
        count: itemIds.length,
        cancelledUploadSessions,
        releasedReservedBytes: releasedReservedBytes.toString(),
      },
      ipAddress: input.ipAddress,
    })
    for (const file of activeFiles) {
      await this.deleteStorageObject(file.id, file.storageKey!)
    }
    for (const session of pendingUploadCleanup) {
      await this.deleteStorageObject(session.itemId, session.storageKey)
    }
  }

  private async collectSubtree(rootId: string) {
    const result = []
    const queue = [rootId]
    while (queue.length > 0) {
      const ids = queue.splice(0, queue.length)
      const batch = await this.prisma.driveItem.findMany({
        where: { id: { in: ids }, deletedAt: null },
      })
      result.push(...batch)
      const children = await this.prisma.driveItem.findMany({
        where: { parentId: { in: ids }, deletedAt: null },
        select: { id: true },
      })
      queue.push(...children.map((child) => child.id))
    }
    return result
  }

  private async deleteStorageObject(itemId: string, storageKey: string): Promise<void> {
    try {
      await this.storage.deleteObject(storageKey)
    } catch (error) {
      this.logger.warn({
        itemId,
        storageKeyLength: storageKey.length,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: formatAuditError(error),
      }, "Drive storage object delete failed")
      await this.prisma.driveItem.update({
        where: { id: itemId },
        data: {
          storageDeletePending: true,
          storageStatus: DRIVE_STORAGE_STATUS.deletePending,
        },
      })
    }
  }

  private async deleteTemporaryUploadObject(storageKey: string): Promise<void> {
    try {
      await this.storage.deleteObject(storageKey)
    } catch (error) {
      this.logger.warn({
        storageKeyLength: storageKey.length,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: formatAuditError(error),
      }, "Drive temporary upload object delete failed")
    }
  }

  private async finalizeFileVersionDelete(input: {
    readonly userId: string
    readonly itemId: string
    readonly versionId: string
    readonly size: bigint
  }): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.driveFileVersion.updateMany({
        where: {
          id: input.versionId,
          itemId: input.itemId,
          userId: input.userId,
          deletedAt: null,
          deletePending: true,
        },
        data: { deletedAt: new Date(), deletePending: false },
      })
      if (updated.count === 0) return false
      await tx.driveUsage.update({
        where: { userId: input.userId },
        data: { usedBytes: { decrement: input.size } },
      })
      return true
    })
  }

  private async recordDriveDeleteAuditSafely(input: Parameters<AuditLogService["record"]>[0]): Promise<void> {
    try {
      await this.auditLog?.record(input)
    } catch (error) {
      this.logger.warn({
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        errorName: error instanceof Error ? error.name : typeof error,
        errorMessage: formatAuditError(error),
      }, "Failed to record drive delete audit log")
    }
  }

  private getLifecycleService(): DriveLifecycleService {
    return this.lifecycle ?? new DriveLifecycleService(this.prisma, this.storage, this.auditLog, this.changes)
  }

  private async recordDriveChange(input: DriveChangeAppendInput, client?: DrivePrismaClient): Promise<void> {
    if (!this.changes) return
    if (client) {
      await this.changes.append(input, client)
      return
    }
    await this.changes.append(input)
  }

  private async recordFolderCreatedChange(userId: string, folder: DriveItemDto, client?: DrivePrismaClient): Promise<void> {
    await this.recordDriveChange({
      userId,
      itemId: folder.id,
      parentId: folder.parentId,
      type: "created",
      name: folder.name,
      actor: userId,
    }, client)
  }

  private async recordFolderCreatedAudit(userId: string, folder: DriveItemDto, auditContext: DriveAuditContext): Promise<void> {
    await this.recordDriveAudit({
      userId,
      action: "drive.folder.create",
      targetType: "drive.item",
      targetId: folder.id,
      detail: { userId, itemId: folder.id, parentId: folder.parentId, name: folder.name },
      ipAddress: auditContext.ipAddress,
    })
  }
}

function redactDriveAuditDetail(value: Record<string, unknown>): Record<string, unknown> {
  return redactDriveAuditValue(value) as Record<string, unknown>
}

function driveDownloadTransferErrorMetadata(error: unknown): { readonly errorName: string; readonly errorLength: number } {
  const message = error instanceof Error ? error.message : String(error)
  return {
    errorName: error instanceof Error ? error.name : typeof error,
    errorLength: message.length,
  }
}

function redactDriveAuditValue(value: unknown): unknown {
  if (typeof value === "string") {
    return isPublicDriveShareId(value) ? "[redacted-share-id]" : value
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDriveAuditValue(item))
  }
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, entryValue]) => [
    key,
    key === "shareId" || key === "requestedShareId"
      ? redactDriveAuditShareValue(entryValue)
      : redactDriveAuditValue(entryValue),
  ]))
}

function redactDriveAuditShareValue(value: unknown): unknown {
  return typeof value === "string" ? "[redacted-share-id]" : redactDriveAuditValue(value)
}

function isPublicDriveShareId(value: string): boolean {
  return /^shr_[A-Za-z0-9]+$/u.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === "[object Object]"
}

async function ensureUsage(client: DrivePrismaClient, userId: string) {
  return ensureDriveUsage(client, userId)
}

function isOverwriteUploadSession(session: {
  readonly storageKey: string
  readonly item: { readonly storageKey: string | null; readonly storageStatus: string }
}): boolean {
  return session.item.storageStatus === DRIVE_STORAGE_STATUS.active && session.item.storageKey !== null && session.item.storageKey !== session.storageKey
}

function versionFileName(name: string, versionNumber: number): string {
  return `v${versionNumber}-${name}`
}

async function updateDriveUsageAfterUploadCompletion(
  client: DrivePrismaClient,
  userId: string,
  input: { readonly reservedBytes: bigint; readonly usedBytesDelta: bigint },
): Promise<void> {
  const data: Prisma.DriveUsageUpdateInput = {}
  if (input.reservedBytes > 0n) data.reservedBytes = { decrement: input.reservedBytes }
  if (input.usedBytesDelta > 0n) data.usedBytes = { increment: input.usedBytesDelta }
  if (input.usedBytesDelta < 0n) data.usedBytes = { decrement: -input.usedBytesDelta }
  if (Object.keys(data).length === 0) return
  await client.driveUsage.update({ where: { userId }, data })
}

function normalizeDriveName(value: string): string {
  const name = value.normalize("NFC")
  if (!isValidDriveItemName(name)) throw new BadRequestException("文件名无效。")
  return name
}

function normalizeDriveFolderPathSegments(value: readonly string[]): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new BadRequestException("文件夹路径不能为空。")
  return value.map(normalizeDriveName)
}

function normalizeDriveItemTreePage(input: DriveItemTreeListInput): { readonly offset: number; readonly limit: number } {
  const offset = typeof input.offset === "number" && Number.isFinite(input.offset) && input.offset > 0
    ? Math.floor(input.offset)
    : 0
  const requestedLimit = typeof input.limit === "number" && Number.isFinite(input.limit) && input.limit > 0
    ? Math.floor(input.limit)
    : DRIVE_ITEM_TREE_DEFAULT_LIMIT
  return {
    offset,
    limit: Math.min(requestedLimit, DRIVE_ITEM_TREE_MAX_LIMIT),
  }
}

function summarizeReorganizationMoves(
  moves: readonly DriveReorganizationPlannedMoveDto[],
): DriveReorganizationAppliedMoveDto[] {
  return moves.slice(0, DRIVE_REORGANIZATION_AUDIT_MOVE_LIMIT).map((move) => ({
    itemId: move.itemId,
    fromParentId: move.fromParentId,
    targetParentId: move.targetParentId,
  }))
}

function buildDriveItemTreeEntries(items: readonly DriveItemDto[], parentId: string | null): DriveItemTreeEntryDto[] {
  const childrenByParent = new Map<string | null, DriveItemDto[]>()
  const itemById = new Map(items.map((item) => [item.id, item]))
  for (const item of items) {
    const children = childrenByParent.get(item.parentId) ?? []
    children.push(item)
    childrenByParent.set(item.parentId, children)
  }

  const entries: DriveItemTreeEntryDto[] = []

  const findPath = (itemId: string): string => {
    const chain: string[] = []
    let current = itemById.get(itemId)
    while (current) {
      chain.unshift(current.name)
      current = current.parentId ? itemById.get(current.parentId) : undefined
    }
    return chain.join("/")
  }

  const walk = (currentParentId: string | null, prefix: string, depth: number, ancestors: readonly import("@synapse/shared").DriveItemAncestorDto[]) => {
    for (const child of childrenByParent.get(currentParentId) ?? []) {
      const path = prefix ? `${prefix}/${child.name}` : child.name
      entries.push({ ...child, path, depth, ancestors })
      if (child.type === "folder") walk(child.id, path, depth + 1, [...ancestors, { id: child.id, parentId: child.parentId, name: child.name, type: child.type }])
    }
  }

  if (parentId) {
    const parents: import("@synapse/shared").DriveItemAncestorDto[] = []
    let parent = itemById.get(parentId)
    while (parent) { parents.unshift({ id: parent.id, parentId: parent.parentId, name: parent.name, type: parent.type }); parent = parent.parentId ? itemById.get(parent.parentId) : undefined }
    walk(parentId, findPath(parentId), 1, parents)
  } else {
    walk(null, "", 0, [])
  }
  return entries
}

function numericCount(value: bigint | number): number {
  return typeof value === "bigint" ? Number(value) : value
}

function isDriveItemTreeEntryQueryRow(row: DriveItemTreeQueryRow): row is DriveItemTreeEntryQueryRow {
  return row.id !== null
    && row.type !== null
    && row.name !== null
    && row.size !== null
    && row.storageStatus !== null
    && row.createdAt !== null
    && row.updatedAt !== null
    && row.path !== null
    && row.depth !== null
}

function ordinaryDriveItemWhere(input: {
  readonly userId: string
  readonly id?: string
  readonly parentId?: string | null
  readonly type?: string
}): Prisma.DriveItemWhereInput {
  return {
    userId: input.userId,
    ...(input.id ? { id: input.id } : {}),
    ...("parentId" in input ? { parentId: input.parentId ?? null } : {}),
    ...(input.type ? { type: input.type } : {}),
    deletedAt: null,
    lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active,
    publicAsset: null,
    NOT: {
      uploadSessions: {
        some: {
          purpose: DRIVE_UPLOAD_PURPOSE.publicAssetUpload,
          status: DRIVE_UPLOAD_STATUS.pending,
        },
      },
    },
  }
}

function toDriveItemTreeEntryDto(row: DriveItemTreeEntryQueryRow): DriveItemTreeEntryDto {
  return {
    ...toDriveItemDto({
      id: row.id,
      parentId: row.parentId,
      type: row.type,
      name: row.name,
      size: row.size,
      mimeType: row.mimeType,
      storageStatus: row.storageStatus,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      shares: row.activeShareId ? [{ id: row.activeShareId, enabled: true }] : [],
    }),
    path: row.path,
    depth: row.depth,
    ...(row.ancestors ? { ancestors: row.ancestors } : {}),
  }
}

function parseRequestedSize(value: string): bigint {
  if (!/^\d+$/u.test(value)) throw new BadRequestException("文件大小无效。")
  const size = BigInt(value)
  return size
}

function normalizeRelativePath(value: string): string[] {
  const parts = value
    .split(/[\\/]+/u)
    .map((part) => normalizeDriveName(part))
  if (parts.length === 0 || parts.some((part) => part === "." || part === "..")) {
    throw new BadRequestException("文件路径无效。")
  }
  return parts
}

function isHtmlDriveItem(name: string, mimeType: string | null): boolean {
  const lowerName = name.toLowerCase()
  return lowerName.endsWith(".html") || lowerName.endsWith(".htm") || mimeType === "text/html"
}

function isMarkdownDriveItem(name: string, mimeType: string | null): boolean {
  const lowerName = name.toLowerCase()
  const normalizedMimeType = mimeType?.toLowerCase() ?? ""
  return lowerName.endsWith(".md")
    || lowerName.endsWith(".markdown")
    || normalizedMimeType === "text/markdown"
    || normalizedMimeType === "text/x-markdown"
}

function toDrivePublicShareValue(share: {
  readonly id: string
  readonly shareId: string
  readonly passwordEnabled?: boolean
  readonly accessMode: string
  readonly editors?: readonly { readonly email: string }[]
  readonly item: Parameters<typeof toDriveItemDto>[0] & {
    readonly userId: string
    readonly storageKey: string | null
  }
}): DrivePublicShareValue {
  return {
    id: share.id,
    shareId: share.shareId,
    item: toDriveItemDto(share.item),
    ownerId: share.item.userId,
    storageKey: share.item.storageKey,
    type: share.item.type === DRIVE_ITEM_TYPE.folder ? "folder" : "file",
    passwordEnabled: share.passwordEnabled ?? false,
    accessMode: normalizeDriveShareAccessMode(share.accessMode),
    editorEmails: share.editors?.map((editor) => editor.email) ?? [],
  }
}

function toDriveBrowserSourceItem(item: DriveItemRecord): DriveBrowserSourceItem {
  const dto = toDriveItemDto(item)
  const activeShare = item.shares?.find((share) => (
    share.enabled && (!share.expiresAt || share.expiresAt > new Date())
  ))
  return {
    id: dto.id,
    name: dto.name,
    type: dto.type,
    size: dto.size,
    mimeType: dto.mimeType,
    updatedAt: dto.updatedAt,
    shareId: activeShare?.shareId ?? null,
  }
}

async function readStreamTextPrefix(
  stream: NodeJS.ReadableStream,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<{ readonly text: string; readonly truncated: boolean }> {
  const chunks: Buffer[] = []
  let bytes = 0
  let truncated = false
  const readable = stream as NodeJS.ReadableStream & AsyncIterable<Buffer | string>
  const destroy = () => (stream as { destroy?: (error?: Error) => void }).destroy?.(new Error("DRIVE_READ_ABORTED"))
  if (signal?.aborted) destroy()
  else signal?.addEventListener("abort", destroy, { once: true })

  try {
    for await (const chunk of readable) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      const available = maxBytes - bytes
      if (buffer.length > available) {
        if (available > 0) chunks.push(buffer.subarray(0, available))
        bytes = maxBytes
        truncated = true
        const destroyable = stream as { destroy?: () => void }
        destroyable.destroy?.()
        break
      }
      chunks.push(buffer)
      bytes += buffer.length
    }
  } finally {
    signal?.removeEventListener("abort", destroy)
  }

  return { text: decodeUtf8Prefix(Buffer.concat(chunks, bytes), bytes), truncated }
}

function toDriveShareDto(
  share: {
    id: string
    shareId: string
    itemId: string
    enabled: boolean
    passwordEnabled?: boolean
    expiresAt?: Date | null
    accessMode?: string
    editors?: readonly { readonly email: string }[]
    createdAt: Date
  },
  publicAppUrl: string,
  password: string | null = null,
): DriveShareDto {
  const url = buildDriveShareUrl({ publicAppUrl, shareId: share.shareId })
  const passwordEnabled = share.passwordEnabled ?? false
  return {
    id: share.id,
    shareId: share.shareId,
    itemId: share.itemId,
    enabled: share.enabled,
    url,
    urlWithPassword: buildDriveUrlWithPassword(url, passwordEnabled ? password : null),
    passwordEnabled,
    password: passwordEnabled ? password : null,
    expiresAt: share.expiresAt?.toISOString() ?? null,
    accessMode: normalizeDriveShareAccessMode(share.accessMode),
    editorEmails: share.editors?.map((editor) => editor.email) ?? [],
    createdAt: share.createdAt.toISOString(),
  }
}

function toDrivePasswordUpdateData(material: DrivePasswordMaterial, appliedAt = new Date()) {
  return {
    passwordEnabled: material.passwordEnabled,
    passwordHash: material.passwordHash,
    passwordEncrypted: material.passwordEncrypted,
    expiresAt: material.expiresAt,
    accessSettingsAppliedAt: appliedAt,
  }
}

function buildAdminWhere(filters: DriveAdminFilters): Prisma.DriveItemWhereInput {
  const where: Prisma.DriveItemWhereInput = {
    OR: [
      { deletedAt: null },
      { storageDeletePending: true, storageStatus: DRIVE_STORAGE_STATUS.deletePending },
    ],
  }
  if (filters.userId) where.userId = filters.userId
  if (filters.type) where.type = filters.type
  if (filters.storageStatus) where.storageStatus = filters.storageStatus
  if (filters.shared === "true") where.shares = { some: { enabled: true } }
  if (filters.shared === "false") where.shares = { none: { enabled: true } }
  if (filters.search) {
    where.AND = [
      {
        OR: [
          { id: { contains: filters.search, mode: "insensitive" } },
          { name: { contains: filters.search, mode: "insensitive" } },
        ],
      },
    ]
  }
  return where
}

function buildAdminStorageBucket(
  rows: readonly {
    readonly lifecycleStatus: string
    readonly _count: { readonly _all: number }
    readonly _sum: { readonly size: bigint | null }
  }[],
): DriveAdminStorageSummaryDto["normalDrive"] {
  const bucket = {
    active: { count: 0, bytes: 0n },
    trashed: { count: 0, bytes: 0n },
    hidden: { count: 0, bytes: 0n },
  }
  for (const row of rows) {
    if (row.lifecycleStatus === DRIVE_ITEM_LIFECYCLE_STATUS.active) {
      bucket.active.count += row._count._all
      bucket.active.bytes += row._sum.size ?? 0n
      continue
    }
    if (row.lifecycleStatus === DRIVE_ITEM_LIFECYCLE_STATUS.trashed) {
      bucket.trashed.count += row._count._all
      bucket.trashed.bytes += row._sum.size ?? 0n
      continue
    }
    if (row.lifecycleStatus === DRIVE_ITEM_LIFECYCLE_STATUS.hidden) {
      bucket.hidden.count += row._count._all
      bucket.hidden.bytes += row._sum.size ?? 0n
    }
  }
  return {
    active: { count: bucket.active.count, bytes: bucket.active.bytes.toString() },
    trashed: { count: bucket.trashed.count, bytes: bucket.trashed.bytes.toString() },
    hidden: { count: bucket.hidden.count, bytes: bucket.hidden.bytes.toString() },
  }
}

function bucketQuotaBytes(bucket: DriveAdminStorageSummaryDto["normalDrive"]): bigint {
  return BigInt(bucket.active.bytes) + BigInt(bucket.trashed.bytes)
}

function createUniqueDriveZipEntryPath(path: string, usedPaths: Set<string>): string {
  const firstKey = driveZipEntryPathKey(path)
  if (!usedPaths.has(firstKey)) {
    usedPaths.add(firstKey)
    return path
  }

  const slashIndex = path.lastIndexOf("/")
  const directory = slashIndex >= 0 ? path.slice(0, slashIndex + 1) : ""
  const filename = slashIndex >= 0 ? path.slice(slashIndex + 1) : path
  const extensionIndex = filename.lastIndexOf(".")
  const hasExtension = extensionIndex > 0
  const baseName = hasExtension ? filename.slice(0, extensionIndex) : filename
  const extension = hasExtension ? filename.slice(extensionIndex) : ""

  for (let index = 2; ; index += 1) {
    const candidate = `${directory}${baseName} (${index})${extension}`
    const candidateKey = driveZipEntryPathKey(candidate)
    if (!usedPaths.has(candidateKey)) {
      usedPaths.add(candidateKey)
      return candidate
    }
  }
}

function driveZipEntryPathKey(path: string): string {
  return path.toLowerCase()
}

function normalizeDriveBrowserChildrenPage(input?: DriveBrowserChildrenPageInput): { readonly offset: number; readonly limit: number } {
  const requestedOffset = input?.offset
  const requestedLimit = input?.limit
  const offset = typeof requestedOffset === "number" && Number.isFinite(requestedOffset) && requestedOffset > 0
    ? Math.floor(requestedOffset)
    : 0
  const rawLimit = typeof requestedLimit === "number" && Number.isFinite(requestedLimit) && requestedLimit > 0
    ? Math.floor(requestedLimit)
    : DRIVE_BROWSER_CHILDREN_DEFAULT_LIMIT
  return {
    offset,
    limit: Math.min(rawLimit, DRIVE_BROWSER_CHILDREN_MAX_LIMIT),
  }
}

function normalizeDriveItemListPage(input?: Pick<DriveItemListInput, "offset" | "limit">): { readonly offset: number; readonly limit: number } {
  const requestedOffset = input?.offset
  const requestedLimit = input?.limit
  const offset = typeof requestedOffset === "number" && Number.isFinite(requestedOffset) && requestedOffset > 0
    ? Math.floor(requestedOffset)
    : 0
  const rawLimit = typeof requestedLimit === "number" && Number.isFinite(requestedLimit) && requestedLimit > 0
    ? Math.floor(requestedLimit)
    : DRIVE_ITEM_LIST_DEFAULT_LIMIT
  return {
    offset,
    limit: Math.min(rawLimit, DRIVE_ITEM_LIST_MAX_LIMIT),
  }
}

const DRIVE_FILE_VERSION_SOURCES: ReadonlySet<DriveFileVersionSource> = new Set([
  "upload",
  "online_edit",
  "collaboration",
  "restore",
])

function parseVersionFilterTimestamp(value: string, label: string): Date {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException(`${label} 必须是有效的 ISO 时间。`)
  }
  return parsed
}

function buildDriveFileVersionWhere(
  base: Record<string, unknown>,
  input: Pick<DriveFileVersionListInput, "source" | "createdAfter" | "createdBefore">,
): Record<string, unknown> {
  const andClauses: Record<string, unknown>[] = []
  if (input.source !== undefined) {
    if (!DRIVE_FILE_VERSION_SOURCES.has(input.source)) {
      throw new BadRequestException("变更来源筛选值无效。")
    }
    andClauses.push({ source: input.source })
  }
  const afterDate = input.createdAfter ? parseVersionFilterTimestamp(input.createdAfter, "createdAfter") : null
  const beforeDate = input.createdBefore ? parseVersionFilterTimestamp(input.createdBefore, "createdBefore") : null
  if (afterDate && beforeDate && afterDate > beforeDate) {
    throw new BadRequestException("createdAfter 不能晚于 createdBefore。")
  }
  if (afterDate) andClauses.push({ createdAt: { gte: afterDate } })
  if (beforeDate) andClauses.push({ createdAt: { lte: beforeDate } })
  if (andClauses.length === 0) return base
  return { ...base, AND: andClauses }
}

function normalizeDrivePublicLinksPage(input?: DrivePublicLinksPageInput): { readonly offset: number; readonly limit: number; readonly search?: string } {
  const requestedOffset = input?.offset
  const requestedLimit = input?.limit
  const search = input?.search?.trim()
  const offset = typeof requestedOffset === "number" && Number.isFinite(requestedOffset) && requestedOffset > 0
    ? Math.floor(requestedOffset)
    : 0
  const rawLimit = typeof requestedLimit === "number" && Number.isFinite(requestedLimit) && requestedLimit > 0
    ? Math.floor(requestedLimit)
    : 20
  return {
    offset,
    limit: Math.min(rawLimit, 100),
    ...(search ? { search } : {}),
  }
}

function buildDriveBrowserChildrenPage(
  input: { readonly offset: number; readonly limit: number },
  fetchedCount: number,
): DriveBrowserChildrenPageDto {
  const hasMore = fetchedCount > input.limit
  return {
    offset: input.offset,
    limit: input.limit,
    hasMore,
    nextOffset: hasMore ? input.offset + input.limit : null,
  }
}

function buildDriveBrowserAnnotationCapability(input: {
  readonly item: { readonly name: string; readonly type: string; readonly mimeType: string | null }
  readonly canComment: boolean
  readonly reason?: DriveBrowserAnnotationCapabilityDto["reason"]
}): DriveBrowserAnnotationCapabilityDto | null {
  if (!isCommentableMarkdownItem(input.item)) return null
  return {
    canComment: input.canComment,
    reason: input.canComment ? null : input.reason ?? "permission_denied",
  }
}

function buildDrivePublicLinksPage(
  input: { readonly offset: number; readonly limit: number },
  fetchedCount: number,
): DriveBrowserChildrenPageDto {
  return buildDriveBrowserChildrenPage(input, fetchedCount)
}

function emptyDriveBrowserChildrenPage(input?: DriveBrowserChildrenPageInput): DriveBrowserChildrenResult {
  const pageInput = normalizeDriveBrowserChildrenPage(input)
  return {
    items: [],
    page: buildDriveBrowserChildrenPage(pageInput, 0),
  }
}

function createDriveShareUnlockRequiredException(): UnauthorizedException {
  return new UnauthorizedException({
    code: DRIVE_SHARE_UNLOCK_REQUIRED_ERROR_CODE,
    message: "需要先解锁分享。",
  })
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"
}

/**
 * Raised when a write is based on a version that is no longer current. The
 * caller must re-read the file and redo its change on top of the newest content
 * instead of replacing it. The message carries that instruction because MCP
 * surfaces only the message string to the agent.
 */
function driveFileContentStaleConflict(currentVersionId?: string | null): ConflictException {
  return new ConflictException({
    code: "DRIVE_FILE_CONTENT_STALE",
    message: "文件已有新内容，请重新检查版本、重新定位后再提交。",
    currentVersionId: currentVersionId ?? null,
  })
}

function driveReadSnapshotExpired(): ConflictException {
  return new ConflictException({ code: "DRIVE_FILE_READ_SNAPSHOT_EXPIRED", message: "读取快照已过期，请重新检查文件版本。" })
}

async function readDriveExactText(storage: DriveStoragePort, key: string, expectedSize: bigint): Promise<string> {
  if (expectedSize < 0n || expectedSize > driveMaxFileBytes) throw new PayloadTooLargeException(`文件超过 ${DRIVE_MAX_FILE_SIZE_LABEL} 限制。`)
  const object = await storage.getObjectStream({ key })
  if (object.size !== undefined && object.size !== expectedSize) throw driveReadSnapshotExpired()
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of object.stream as AsyncIterable<Buffer | string>) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.length
    if (BigInt(size) > expectedSize) throw driveReadSnapshotExpired()
    chunks.push(bytes)
  }
  if (BigInt(size) !== expectedSize) throw driveReadSnapshotExpired()
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size))
  } catch {
    throw new BadRequestException({ code: "DRIVE_FILE_TEXT_INVALID_UTF8", message: "文件不是有效的 UTF-8 文本。" })
  }
}

async function lockActiveDriveParent(client: Prisma.TransactionClient, userId: string, parentId: string | null): Promise<void> {
  if (!parentId) return
  if (typeof client.$queryRaw === "function") await client.$queryRaw`SELECT "id" FROM "DriveItem" WHERE "id" = ${parentId} FOR SHARE`
  const parent = await client.driveItem.findFirst({ where: { id: parentId, userId, type: DRIVE_ITEM_TYPE.folder, lifecycleStatus: DRIVE_ITEM_LIFECYCLE_STATUS.active, deletedAt: null }, select: { id: true } })
  if (!parent) throw new ConflictException("目标文件夹已变化，请重新预览。")
}

async function lockDriveItemMutation(client: Prisma.TransactionClient, itemId: string): Promise<void> {
  if (typeof client.$queryRaw !== "function") return
  await client.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${itemId}, 0))::text AS "lock"`
}

function appendDriveMarkdownUrlSuffix(url: string, suffix: string): string {
  return suffix ? `${url}${suffix}` : url
}

function resolveDriveDownloadContentType(
  fileName: string,
  objectContentType: string | null | undefined,
  itemMimeType: string | null | undefined,
): string | null | undefined {
  const explicitContentType = [objectContentType, itemMimeType]
    .find((contentType) => contentType && contentType !== "application/octet-stream")
  return explicitContentType
    ?? inferDrivePublicAssetMimeType(fileName)
    ?? objectContentType
    ?? itemMimeType
}

function toOpenApiDriveFileEntry(version: {
  readonly id: string
  readonly storageKey: string
  readonly size: bigint
  readonly mimeType: string | null
  readonly etag: string | null
}, relativePath: string | null): DriveOpenApiDownloadEntry {
  return {
    entryType: "file",
    relativePath,
    storageKey: version.storageKey,
    driveFileVersionId: version.id,
    immutableId: version.id,
    size: version.size,
    mimeType: version.mimeType,
    etag: version.etag,
    sha256: null,
  }
}

function compareOpenApiDriveItems(
  left: { readonly name: string; readonly type: string; readonly id: string },
  right: { readonly name: string; readonly type: string; readonly id: string },
): number {
  return compareCodePoints(left.name, right.name)
    || compareCodePoints(left.type, right.type)
    || compareCodePoints(left.id, right.id)
}

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function readUserAccessJwtSecret(source: NodeJS.ProcessEnv): string {
  const secret = source.USER_ACCESS_JWT_SECRET
  if (!secret || secret.length < 32) throw new Error("服务端环境变量无效：USER_ACCESS_JWT_SECRET")
  return secret
}

type RelativeImageLookupCache = {
  readonly itemById: Map<string, Promise<DriveItemRecordWithStorage | null>>
  readonly childByParentAndName: Map<string, Promise<DriveItemRecordWithStorage | null>>
  readonly folderChildrenByParentId: Map<string, Promise<DriveItemRecordWithStorage[]>>
  readonly descendantById: Map<string, Promise<boolean>>
}

function estimatePreparedMarkdownBytes(doc: {
  readonly sourceText: string
  readonly renderedText: string
  readonly projection: DriveMarkdownProjectionDto
}): number {
  return (
    doc.sourceText.length * 4
    + doc.renderedText.length * 10
    + doc.projection.blocks.length * 256
    + doc.projection.segments.length * 128
    + (doc.projection.images?.length ?? 0) * 256
  )
}
