import type { DriveSearchFilters } from "./drive-search.js"

export const DRIVE_PUBLIC_PATH_PREFIX = "/share"
export const DRIVE_PUBLIC_ASSET_PATH_PREFIX = "/files"
export const PLATFORM_OBJECT_PATH_PREFIX = "/object"
export const DRIVE_SITE_PATH_PREFIX = "/sites"
export const DRIVE_OWNER_BROWSER_PATH_PREFIX = "/drive/items"
export const DRIVE_CONSOLE_BROWSER_PATH_PREFIX = "/console/drive"
export const DRIVE_SHARE_BROWSER_PATH_PREFIX = DRIVE_PUBLIC_PATH_PREFIX
export const DRIVE_MAX_FILE_BYTES = 100 * 1024 * 1024
export const DRIVE_DEFAULT_QUOTA_BYTES = 5 * 1024 * 1024 * 1024
export const DRIVE_SITE_DEFAULT_PAGE_SIZE = 50
export const DRIVE_SITE_MAX_PAGE_SIZE = 200
export const DRIVE_SITE_MAX_FILES = 1000
export const DRIVE_SITE_MAX_TOTAL_BYTES = 200 * 1024 * 1024
export const DRIVE_DOCUMENT_IMAGE_MAX_BYTES = 20 * 1024 * 1024
export const DRIVE_MAX_FILE_SIZE_LABEL = "100MB"
export const DRIVE_DEFAULT_QUOTA_LABEL = "5GB"
export const DRIVE_SITE_MAX_TOTAL_SIZE_LABEL = "200MB"
export const DRIVE_PUBLIC_ASSET_IMAGE_MIME_BY_EXTENSION = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  ico: "image/x-icon",
} as const
export const DRIVE_PUBLIC_ASSET_DOCUMENT_MIME_BY_EXTENSION = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
} as const
export const DRIVE_PUBLIC_ASSET_MIME_BY_EXTENSION = {
  ...DRIVE_PUBLIC_ASSET_IMAGE_MIME_BY_EXTENSION,
  ...DRIVE_PUBLIC_ASSET_DOCUMENT_MIME_BY_EXTENSION,
} as const
export const DRIVE_PUBLIC_ASSET_IMAGE_UNSUPPORTED_FORMAT_MESSAGE = "仅支持 PNG、JPG、JPEG、GIF、WebP、AVIF、ICO 图片；不支持 SVG。"
export const DRIVE_DOCUMENT_IMAGE_MAX_SIZE_LABEL = "20MB"
export const DRIVE_PUBLIC_ASSET_UNSUPPORTED_FORMAT_MESSAGE = "仅支持 PNG、JPG、JPEG、GIF、WebP、AVIF、ICO、PDF、DOCX、XLSX、PPTX、TXT、MD、CSV 文件；不支持 SVG。"

export type DriveItemType = "file" | "folder"
export type DriveShareItemType = "file" | "folder"
export type DriveShareClipboardKind = DriveShareItemType | "webpage" | "site"
export type DriveStorageStatus = "pending" | "active" | "delete_pending" | "deleted" | "failed"
export type DriveUploadSessionStatus = "pending" | "completed" | "cancelled" | "expired" | "failed"
export type DriveAccessExpiresIn = "3d" | "7d" | "30d" | "1y" | "forever"
export type DriveShareAccessMode = "link_read" | "link_edit" | "specified_users_edit"
export type DriveBrowserAccessContext = "owner" | "share"
export type DriveBrowserSurface = "standalone" | "console"
export type DriveBrowserPreviewKind = "image" | "text" | "html-source" | "markdown" | "download-only"
export type DriveBrowserEditKind = "text" | "replace" | "none"
export type DriveBrowserEditUnavailableReason = "unsupported" | "truncated" | "login_required" | "permission_denied" | "quota"
export type DriveBrowserAnnotationUnavailableReason = "login_required" | "permission_denied"
export type DriveFileVersionSource = "upload" | "online_edit" | "restore" | "collaboration"
export type DriveItemLifecycleStatus = "active" | "trashed" | "hidden" | "legacy_missing"
export type DriveTrashItemKind = "normal" | "public_asset"
export type DrivePublicAssetContentKind = "image" | "document"
export type DriveSiteStatus = "active" | "disabled" | "expired" | "deleted" | "failed"
export type DriveSiteAccessMode = "public" | "password"
export const DRIVE_CHANGE_TYPES = [
  "created",
  "content_updated",
  "renamed",
  "moved",
  "trashed",
  "restored",
  "deleted",
] as const
export type DriveChangeType = typeof DRIVE_CHANGE_TYPES[number]
export const DRIVE_SYNC_BINDING_STATUSES = [
  "initializing",
  "active",
  "paused",
  "conflict",
  "error",
  "removed",
] as const
export type DriveSyncBindingStatus = typeof DRIVE_SYNC_BINDING_STATUSES[number]
export const DRIVE_SYNC_OPERATION_STATUSES = [
  "pending",
  "running",
  "succeeded",
  "retry_wait",
  "conflict",
  "error",
] as const
export type DriveSyncOperationStatus = typeof DRIVE_SYNC_OPERATION_STATUSES[number]
export const DRIVE_SYNC_OPERATION_KINDS = [
  "download",
  "upload",
  "delete_local",
  "delete_remote",
  "move_local",
  "move_remote",
  "scan",
  "resync",
] as const
export type DriveSyncOperationKind = typeof DRIVE_SYNC_OPERATION_KINDS[number]
export const DRIVE_SYNC_INITIAL_DIRECTIONS = ["remote_to_local", "local_to_remote", "bind_existing"] as const
export type DriveSyncInitialDirection = typeof DRIVE_SYNC_INITIAL_DIRECTIONS[number]
export const DRIVE_SYNC_BINDING_PREVIEW_STATUSES = ["ready", "blocked", "warning"] as const
export type DriveSyncBindingPreviewStatus = typeof DRIVE_SYNC_BINDING_PREVIEW_STATUSES[number]
export const DRIVE_SYNC_CONFLICT_RESOLUTIONS = ["keep_local", "keep_remote", "keep_both", "confirm_delete", "skip"] as const
export type DriveSyncConflictResolutionAction = typeof DRIVE_SYNC_CONFLICT_RESOLUTIONS[number]
export const DRIVE_SYNC_HEALTH_STATUSES = ["idle", "syncing", "retrying", "paused", "error"] as const
export type DriveSyncHealth = typeof DRIVE_SYNC_HEALTH_STATUSES[number]

function isDriveMarkdownMimeType(mimeType: string | null): boolean {
  const normalizedMimeType = mimeType?.split(";", 1)[0]?.trim().toLowerCase() ?? ""
  return normalizedMimeType === "text/markdown" || normalizedMimeType === "text/x-markdown"
}

export function isDriveMarkdownItem(item: {
  readonly type: DriveItemType | string
  readonly name: string
  readonly mimeType: string | null
}): boolean {
  if (item.type !== "file") return false
  const lowerName = item.name.toLowerCase()
  return lowerName.endsWith(".md")
    || lowerName.endsWith(".markdown")
    || lowerName.endsWith(".mdx")
    || isDriveMarkdownMimeType(item.mimeType)
}

export function isPlainDriveMarkdownItem(item: {
  readonly type: DriveItemType | string
  readonly name: string
  readonly mimeType: string | null
}): boolean {
  if (item.name.toLowerCase().endsWith(".mdx")) return false
  return isDriveMarkdownItem(item)
}

export function isDriveCommentableMarkdownItem(item: {
  readonly type: DriveItemType | string
  readonly name: string
  readonly mimeType: string | null
}): boolean {
  if (item.type !== "file") return false
  return /\.md$/iu.test(item.name)
    || isDriveMarkdownMimeType(item.mimeType)
}

export interface DriveAccessSettingsInput {
  readonly passwordEnabled: boolean
  readonly expiresIn: DriveAccessExpiresIn
  readonly accessMode?: DriveShareAccessMode
  readonly editorEmails?: readonly string[]
}

export type DriveAccessSettingsUpdateInput = Partial<DriveAccessSettingsInput>

export const DRIVE_DEFAULT_ACCESS_SETTINGS: DriveAccessSettingsInput = {
  passwordEnabled: false,
  expiresIn: "forever",
  accessMode: "link_read",
  editorEmails: [],
}

export const DRIVE_DEFAULT_SITE_ACCESS_SETTINGS = {
  accessMode: "public",
  expiresIn: "forever",
} as const satisfies {
  readonly accessMode: DriveSiteAccessMode
  readonly expiresIn: DriveAccessExpiresIn
}

export function resolveDriveShareClipboardKind(item: {
  readonly name: string
  readonly type: DriveItemType | string
  readonly previewKind?: DriveBrowserPreviewKind | null
}): Exclude<DriveShareClipboardKind, "site"> {
  if (item.type === "folder") return "folder"
  return item.previewKind === "html-source" || /\.html?$/iu.test(item.name) ? "webpage" : "file"
}

export function buildDriveShareClipboardText(
  itemName: string,
  shareKind: DriveShareClipboardKind,
  shareUrl: string,
  baseUrl?: string,
): string {
  const extensionIndex = itemName.lastIndexOf(".")
  const shouldStripExtension = shareKind === "file" || shareKind === "webpage"
  const displayName = shouldStripExtension && extensionIndex > 0 ? itemName.slice(0, extensionIndex) : itemName
  const label = shareKind === "folder" ? "文件夹分享" : shareKind === "file" ? "文件分享" : "网页分享"
  return `${label}：${displayName}\n${new URL(shareUrl, baseUrl).href}`
}

export interface DriveItemDto {
  readonly id: string
  readonly parentId: string | null
  readonly type: DriveItemType
  readonly name: string
  readonly size: string
  readonly mimeType: string | null
  readonly storageStatus: DriveStorageStatus
  readonly shared: boolean
  readonly activeShareId?: string | null
  readonly activeShare?: DriveItemActiveShareDto | null
  readonly createdAt: string
  readonly updatedAt: string
}

export interface DriveItemListInput {
  readonly parentId?: string | null
  readonly offset?: number
  readonly limit?: number
}

export interface DriveItemListPageDto {
  readonly items: readonly DriveItemDto[]
  readonly page: DriveBrowserChildrenPageDto
}

export interface DriveChangeDto {
  readonly id: string
  readonly sequence: string
  readonly itemId: string
  readonly parentId: string | null
  readonly type: DriveChangeType
  readonly versionId?: string | null
  readonly etag?: string | null
  readonly name?: string | null
  readonly pathHint?: string | null
  readonly currentPathHint?: string | null
  readonly itemKind?: DriveItemType | null
  readonly actor?: string | null
  readonly occurredAt: string
}

export interface DriveChangeListInput {
  readonly cursor?: string | null
  readonly limit?: number
  readonly rootItemId?: string | null
  readonly rootPathHint?: string | null
}

export interface DriveChangeListPageDto {
  readonly items: readonly DriveChangeDto[]
  readonly nextCursor: string | null
  readonly hasMore: boolean
  readonly resyncRequired: boolean
}

export { DRIVE_ITEM_BATCH_LIMIT, DRIVE_CHANGE_BATCH_LIMIT, DRIVE_CHANGE_BATCH_PAGE_LIMIT } from "./drive-sync-constants.js"

export interface DriveBatchReadError {
  readonly status: number
  readonly code: string
  readonly message: string
  readonly retryAfterMs?: number
}

export type DriveItemAncestorDto = Pick<DriveItemDto, "id" | "parentId" | "name" | "type">
export interface DriveItemBatchData {
  readonly item: DriveItemDto
  /** Ordered from the Drive root to the immediate parent. */
  readonly ancestors: readonly DriveItemAncestorDto[]
  readonly currentVersionId: string | null
  readonly etag: string | null
}
export interface DriveItemBatchResult {
  readonly itemId: string
  readonly data: DriveItemBatchData | null
  readonly error: DriveBatchReadError | null
}
export interface DriveItemBatchResponse { readonly results: readonly DriveItemBatchResult[] }

export interface DriveChangeBatchRequest extends DriveChangeListInput {
  readonly requestId: string
  readonly rootItemId: string
}
export interface DriveChangeBatchResult {
  readonly requestId: string
  readonly data: DriveChangeListPageDto | null
  readonly error: DriveBatchReadError | null
}
export interface DriveChangeBatchResponse { readonly results: readonly DriveChangeBatchResult[] }

export interface DriveSyncBindingDto {
  readonly removalDisposition?: DriveSyncRemovalDisposition
  readonly id: string
  readonly driveItemId: string
  readonly driveItemName: string
  readonly drivePathHint: string | null
  readonly kind: DriveItemType
  readonly localPath: string
  readonly status: DriveSyncBindingStatus
  readonly remoteCursor: string | null
  readonly excludeRules: DriveSyncExcludeRulesDto
  readonly createdAt: string
  readonly updatedAt: string
  readonly lastSyncedAt: string | null
  readonly lastError: string | null
}

export interface DriveSyncConflictDto {
  readonly id: string
  readonly bindingId: string
  readonly relativePath: string
  readonly type: string
  readonly localSummary: string | null
  readonly remoteSummary: string | null
  readonly availableActions: readonly DriveSyncConflictResolutionAction[]
  readonly createdAt: string
}

export interface DriveSyncOperationDto {
  readonly id: string
  readonly bindingId: string
  readonly kind: DriveSyncOperationKind
  readonly relativePath: string
  readonly status: DriveSyncOperationStatus
  readonly message: string | null
  readonly attemptCount: number
  readonly nextRetryAt: string | null
  readonly completedBytes: number | null
  readonly totalBytes: number | null
  readonly updatedAt: string
}

export interface DriveSyncSnapshotDto {
  readonly bindings: readonly DriveSyncBindingDto[]
  readonly conflicts: readonly DriveSyncConflictDto[]
  readonly operations: readonly DriveSyncOperationDto[]
  readonly health: {
    readonly status: DriveSyncHealth
    readonly connectivity: "online" | "offline"
    readonly readOnly: boolean
    readonly lastError: string | null
    readonly updatedAt: string
  }
  readonly summary: {
    readonly activeBindingCount: number
    readonly runningOperationCount: number
    readonly retryWaitingOperationCount: number
    readonly conflictCount: number
    readonly errorCount: number
  }
}

export interface DriveSyncBindingPreviewDto {
  readonly status: DriveSyncBindingPreviewStatus
  readonly direction: DriveSyncInitialDirection | null
  readonly reason: string | null
  readonly localPath: string
  readonly localKind: "missing" | "file" | "folder" | "other"
  readonly localEmpty: boolean | null
  readonly forcedExcludeRules: readonly string[]
  readonly defaultExcludeRules: readonly string[]
  readonly importedGitignoreRules: readonly string[]
  readonly detectedGitignoreRules: readonly string[]
  readonly initialTransfer?: DriveSyncInitialTransferPreviewDto | null
  readonly confirmationToken?: string
  readonly alignment?: DriveSyncAlignmentPreview
}

export interface DriveSyncAlignmentPreview {
  readonly changes: readonly { readonly relativePath: string; readonly action: "upload" | "download" | "delete_local" | "delete_remote"; readonly kind: "file" | "folder" }[]
  readonly unchanged: number
}

export type DriveSyncInitialTransferAction =
  | "upload_file"
  | "download_file"
  | "create_remote_folder"
  | "create_local_folder"

export interface DriveSyncInitialTransferPreviewEntryDto {
  readonly action: DriveSyncInitialTransferAction
  readonly relativePath: string
  readonly size: string | null
}

export interface DriveSyncInitialTransferPreviewDto {
  readonly totalEntries: number
  readonly fileCount: number
  readonly folderCount: number
  readonly totalBytes: string
  readonly entries: readonly DriveSyncInitialTransferPreviewEntryDto[]
  readonly truncated: boolean
}

export interface DriveSyncCreateSafeBindingInput {
  /** Explicit one-time authority for bind_existing; omitted preserves exact-match binding. */
  readonly authority?: "local" | "remote"
  readonly confirmationToken?: string
  readonly replaceBindingId?: string

  readonly driveItemId: string
  readonly driveItemName: string
  readonly kind: DriveItemType
  readonly drivePathHint?: string | null
  readonly targetParentId?: string | null
  readonly localPath: string
  readonly direction: DriveSyncInitialDirection
  readonly excludeRules?: readonly string[]
  readonly useDefaultExcludes?: boolean
  readonly importGitignore?: boolean
}

export interface DriveSyncUpdateExcludeRulesInput {
  readonly id: string
  readonly defaults: readonly string[]
  readonly importedGitignore: readonly string[]
  readonly user: readonly string[]
}

export interface DriveSyncExcludeRulesDto {
  readonly forced: readonly string[]
  readonly defaults: readonly string[]
  readonly importedGitignore: readonly string[]
  readonly user: readonly string[]
}

export interface DriveSyncConflictResolutionInput {
  readonly conflictId: string
  readonly action: DriveSyncConflictResolutionAction
}

export interface DriveItemActiveShareDto {
  readonly id: string
  readonly passwordEnabled: boolean
  readonly expiresAt: string | null
  readonly accessMode: DriveShareAccessMode
  readonly editorCount: number
}

export interface DriveUploadPrepareResult {
  readonly sessionId: string
  readonly item: DriveItemDto
  readonly upload: {
    readonly method: "PUT"
    readonly url: string
    readonly expiresAt: string
    readonly headers: Record<string, string>
  }
  // Absent when the server predates overwrite reporting; present as null for a
  // brand-new file. A client must treat a missing value as "unknown target".
  readonly overwrite?: DriveUploadOverwriteTargetDto | null
}

export interface DriveUploadOverwriteTargetDto {
  readonly itemId: string
  readonly name: string
  readonly currentVersionId: string | null
  /**
   * The target is a Markdown or plain-text document: hand-authored content that
   * the online editor can also change at any time. Standalone HTML is excluded
   * because republishing a rebuilt page over it is an intentional replacement.
   */
  readonly documentText: boolean
}

export interface DriveDocumentImageUploadPrepareResult {
  readonly sessionId: string
  readonly imageId: string
  readonly upload: DriveUploadPrepareResult["upload"]
}

export interface DriveHostedDocumentImageDto {
  readonly imageId: string
  readonly name: string
  readonly size: string
  readonly mimeType: string
  readonly url: string
}

export interface DriveFolderUploadPrepareFileInput {
  readonly expectedItemId?: string | null
  readonly expectedVersionId?: string | null
  readonly createOnly?: boolean
  readonly relativePath: string
  readonly size: string
  readonly mimeType?: string | null
}

export interface DriveFolderUploadPrepareDirectoryInput {
  readonly relativePath: string
}

export interface DriveFolderUploadPrepareResult {
  readonly root: DriveItemDto
  readonly rootCreated: boolean
  readonly entries: Array<{
    readonly relativePath: string
    readonly sessionId: string
    readonly item: DriveItemDto
    readonly upload: DriveUploadPrepareResult["upload"]
  }>
}

export interface DriveFileVersionDto {
  readonly id: string
  readonly itemId: string
  readonly versionNumber: number
  readonly size: string
  readonly mimeType: string | null
  readonly source: DriveFileVersionSource
  readonly isCurrent: boolean
  readonly deletePending: boolean
  readonly restoredFromVersionId: string | null
  readonly createdAt: string
  readonly createdBy: string | null
}

export interface DriveFileVersionContentDto {
  readonly itemId: string
  readonly versionId: string
  readonly versionNumber: number
  readonly size: string
  readonly mimeType: string | null
  readonly text: string
}

export const DRIVE_FILE_VERSION_DIFF_MAX_BYTES = 1024 * 1024

export interface DriveFileVersionListInput {
  readonly offset?: number
  readonly limit?: number
  readonly source?: DriveFileVersionSource
  readonly createdAfter?: string
  readonly createdBefore?: string
}

export interface DriveFileVersionListPageDto {
  readonly items: readonly DriveFileVersionDto[]
  readonly total: number
  readonly page: DriveBrowserChildrenPageDto
  readonly precedingVersion?: DriveFileVersionDto | null
  readonly changesUrl?: string
}

export type DriveDocumentTarget =
  | { readonly kind: "owned"; readonly itemId: string }
  | { readonly kind: "share"; readonly url: string; readonly password?: string; readonly itemId?: string; readonly path?: string }

export interface DriveFileVersionAgentListInput extends DriveFileVersionListInput {
  readonly target?: DriveDocumentTarget
  readonly itemId?: string
}

export type DriveFileChangeDiffMode = "single" | "range" | "period" | "overview"

export interface DriveFileChangeDiffInput {
  readonly target?: DriveDocumentTarget
  readonly itemId?: string
  readonly versionId?: string
  readonly baseVersionId?: string
  readonly targetVersionId?: string
  readonly recentCount?: number
  readonly source?: DriveFileVersionSource
  readonly createdAfter?: string
  readonly createdBefore?: string
  readonly contextLines?: number
  readonly summaryOnly?: boolean
  readonly hunkOffset?: number
  readonly hunkLimit?: number
  readonly maxBytes?: number
}

export interface DriveFileChangeDiffHunkDto {
  readonly index: number
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  readonly additions: number
  readonly deletions: number
  readonly sectionHeading?: string | null
  readonly header: string
  readonly patch?: string
}

export interface DriveFileChangeRevisionSummaryDto {
  readonly version: DriveFileVersionDto
  readonly previousVersion: DriveFileVersionDto | null
  readonly identical: boolean
  readonly stats: {
    readonly additions: number
    readonly deletions: number
    readonly totalHunks: number
  }
  readonly sectionHeadings: readonly string[]
}

export interface DriveFileChangeDiffDto {
  readonly itemId: string
  readonly name: string
  readonly previewKind: DriveBrowserPreviewKind
  readonly mode: DriveFileChangeDiffMode
  readonly baseVersion: DriveFileVersionDto | null
  readonly targetVersion: DriveFileVersionDto
  readonly coveredVersionCount: number
  readonly isReversed: boolean
  readonly identical: boolean
  readonly stats: {
    readonly additions: number
    readonly deletions: number
    readonly totalHunks: number
  }
  readonly hunks: readonly DriveFileChangeDiffHunkDto[]
  readonly revisions?: readonly DriveFileChangeRevisionSummaryDto[]
  readonly page: {
    readonly hunkOffset: number
    readonly hunkLimit: number
    readonly hasMoreHunks: boolean
    readonly nextHunkOffset: number | null
  }
  readonly truncated: boolean
  readonly changesUrl: string
}

export interface DrivePublicAssetDto {
  readonly assetId: string
  readonly itemId: string
  readonly name: string
  readonly size: string
  readonly mimeType: string
  readonly url: string
  readonly lifecycleStatus: DriveItemLifecycleStatus
  readonly accessCount: string
  readonly responseBytes: string
  readonly lastAccessedAt: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export interface DrivePublicAssetListPageDto {
  readonly items: readonly DrivePublicAssetDto[]
  readonly total: number
  readonly page: DriveBrowserChildrenPageDto
}

export interface DriveTrashItemDto {
  readonly id: string
  readonly kind: DriveTrashItemKind
  readonly name: string
  readonly type: DriveItemType
  readonly size: string
  readonly mimeType: string | null
  readonly originalPath: string | null
  readonly assetId?: string
  readonly trashedAt: string
}

export interface DriveTrashListPageDto {
  readonly items: readonly DriveTrashItemDto[]
  readonly total: number
  readonly page: DriveBrowserChildrenPageDto
}

export interface DriveSiteCreateInput {
  readonly sourceFolderItemId: string
  readonly name: string
  readonly entryPath?: string | null
  readonly accessMode?: DriveSiteAccessMode
  readonly password?: string | null
  readonly expiresIn?: DriveAccessExpiresIn
}

export interface DriveSiteAccessUpdateInput {
  readonly accessMode: DriveSiteAccessMode
  readonly password?: string | null
  readonly expiresIn: DriveAccessExpiresIn
}

export interface DriveSiteDto {
  readonly needsRepublish?: boolean | null
  readonly sourceAvailable?: boolean
  readonly id: string
  readonly siteId: string
  readonly name: string
  readonly status: DriveSiteStatus
  readonly accessMode: DriveSiteAccessMode
  readonly url: string
  readonly urlWithPassword: string
  readonly passwordEnabled: boolean
  readonly password: string | null
  readonly expiresIn: DriveAccessExpiresIn
  readonly expiresAt: string | null
  readonly sourceFolderItemId: string | null
  readonly sourceFolderName: string | null
  readonly entryPath: string | null
  readonly fileCount: number
  readonly totalBytes: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly lastPublishedAt: string | null
}

export interface DriveSitePreflightDto {
  readonly sourceFolderItemId: string
  readonly sourceFolderName: string
  readonly htmlFiles: readonly string[]
  readonly defaultEntryPath: string | null
  readonly fileCount: number
  readonly totalBytes: string
  readonly includesJavaScript: boolean
}

export interface DriveSiteListPageDto {
  readonly items: readonly DriveSiteDto[]
  readonly total: number
  readonly page: DriveBrowserChildrenPageDto
}

export interface DriveSiteListInput {
  readonly offset?: number
  readonly limit?: number
  readonly search?: string
  readonly status?: DriveSiteStatus | "all"
}

export interface DriveFileVersionDownloadResultDto {
  readonly itemId: string
  readonly versionId: string
  readonly versionNumber: number
  readonly outputPath: string
}

export interface DriveShareDto {
  readonly id: string
  readonly shareId: string
  readonly itemId: string
  readonly enabled: boolean
  readonly url: string
  readonly urlWithPassword: string
  readonly passwordEnabled: boolean
  readonly password: string | null
  readonly expiresAt: string | null
  readonly accessMode: DriveShareAccessMode
  readonly editorEmails: readonly string[]
  readonly createdAt: string
}

export interface DriveShareListItemDto {
  readonly id: string
  readonly shareId: string
  readonly itemId: string
  readonly itemName: string
  readonly itemType: DriveShareItemType
  readonly sourceDeleted: boolean
  readonly url: string
  readonly urlWithPassword: string
  readonly passwordEnabled: boolean
  readonly password: string | null
  readonly expiresAt: string | null
  readonly accessMode: DriveShareAccessMode
  readonly editorEmails: readonly string[]
  readonly createdAt: string
}

export interface DriveUsageDto {
  readonly usedBytes: string
  readonly reservedBytes: string
  readonly quotaBytes: string
}

export interface DriveStatsDto extends DriveUsageDto {
  readonly itemCount: number
  readonly fileCount: number
  readonly folderCount: number
}

export interface DriveItemTreeEntryDto extends DriveItemDto {
  readonly path: string
  readonly depth: number
  readonly ancestors?: readonly DriveItemAncestorDto[]
}

export interface DriveItemTreeListInput extends DriveSearchFilters {
  readonly parentId?: string | null
  readonly offset?: number
  readonly limit?: number
}

export interface DriveItemTreeListPageDto {
  readonly items: readonly DriveItemTreeEntryDto[]
  readonly total: number
  readonly fileCount: number
  readonly folderCount: number
  readonly hasMore: boolean
  readonly nextOffset: number | null
}

export interface DriveFolderPathEnsureInput {
  readonly parentId?: string | null
  readonly segments: readonly string[]
}

export interface DriveFolderPathEnsureResultDto {
  readonly item: DriveItemDto
  readonly created: readonly DriveItemDto[]
  readonly reused: readonly DriveItemDto[]
}

export interface DriveReorganizationMoveInput {
  readonly itemId: string
  readonly targetParentId: string | null
}

export interface DriveReorganizationPreviewInput {
  readonly moves: readonly DriveReorganizationMoveInput[]
}

export interface DriveReorganizationPlannedMoveDto {
  readonly itemId: string
  readonly name: string
  readonly fromParentId: string | null
  readonly targetParentId: string | null
  readonly updatedAt: string
}

export interface DriveReorganizationSkippedMoveDto {
  readonly itemId: string
  readonly reason: string
}

export interface DriveReorganizationConflictDto {
  readonly itemId?: string
  readonly reason: string
}

export interface DriveReorganizationPreviewDto {
  readonly planId: string
  readonly expiresAt: string
  readonly summary: {
    readonly moveCount: number
    readonly skippedCount: number
    readonly conflictCount: number
  }
  readonly moves: readonly DriveReorganizationPlannedMoveDto[]
  readonly skipped: readonly DriveReorganizationSkippedMoveDto[]
  readonly conflicts: readonly DriveReorganizationConflictDto[]
}

export interface DriveReorganizationApplyInput {
  readonly planId: string
}

export interface DriveReorganizationAppliedMoveDto {
  readonly itemId: string
  readonly fromParentId: string | null
  readonly targetParentId: string | null
}

export interface DriveReorganizationApplyResultDto {
  readonly ok: true
  readonly movedCount: number
  readonly skippedCount: number
  readonly moves: readonly DriveReorganizationAppliedMoveDto[]
  readonly moveDetailsTruncated?: boolean
}

export interface DriveBrowserItemDto {
  readonly id: string
  readonly name: string
  readonly type: DriveItemType
  readonly size: string
  readonly mimeType: string | null
  readonly updatedAt: string
  readonly previewKind: DriveBrowserPreviewKind
  readonly browserUrl: string
  readonly downloadUrl: string | null
  readonly shareUrl?: string | null
}

export interface DriveBrowserBreadcrumbDto {
  readonly id: string
  readonly name: string
  readonly browserUrl: string
}

export interface DriveMarkdownOutlineItemDto {
  readonly id: string
  readonly text: string
  readonly depth: number
  readonly children: readonly DriveMarkdownOutlineItemDto[]
}

export interface DriveBrowserPreviewDto {
  readonly kind: DriveBrowserPreviewKind
  readonly text: string | null
  readonly html: string | null
  readonly outline: readonly DriveMarkdownOutlineItemDto[] | null
  readonly truncated: boolean
  readonly imageUrl: string | null
  readonly visitUrl: string | null
  readonly relativeImages: readonly {
    readonly src: string
    readonly resolvedUrl: string | null
  }[]
  readonly markdownProjection?: DriveMarkdownProjectionDto | null
}

export interface DriveBrowserEditDto {
  readonly canEdit: boolean
  readonly editorKind: DriveBrowserEditKind
  readonly currentVersionId: string | null
  readonly reason: DriveBrowserEditUnavailableReason | null
}

export interface DriveBrowserAnnotationCapabilityDto {
  readonly canComment: boolean
  readonly reason: DriveBrowserAnnotationUnavailableReason | null
}

export type DriveCollaborationUnavailableReason =
  | "disabled"
  | "unsupported_file"
  | "login_required"
  | "permission_denied"

export interface DriveBrowserCollaborationCapabilityDto {
  readonly enabled: boolean
  readonly canRead: boolean
  readonly canWrite: boolean
  readonly epoch: string | null
  readonly checkpointVersionId: string | null
  readonly websocketPath: "/api/drive/collaboration"
  readonly reason: DriveCollaborationUnavailableReason | null
}

export interface DriveFileTextUpdateInput {
  readonly contentType: "text"
  readonly text: string
  readonly baseVersionId: string
}

export interface DriveFileContentUpdateResult {
  readonly item: DriveItemDto
  readonly version: DriveFileVersionDto
}

export interface DriveFileContentInspectResult {
  readonly itemId: string
  readonly name: string
  readonly kind: "markdown" | "text" | "html-source"
  readonly sizeBytes: number
  readonly versionId: string
  readonly editable: boolean
}

export interface DriveFileContentChunkResult {
  readonly itemId: string
  readonly versionId: string
  readonly text: string
  readonly startByte: number
  readonly endByte: number
  readonly totalBytes: number
  readonly nextCursor: string | null
  readonly endOfFile: boolean
}

export interface DriveFileContentPatchResult {
  readonly itemId: string
  readonly previousVersionId: string
  readonly versionId: string
  readonly sizeBytes: number
  readonly appliedCount: number
  readonly applied: readonly { readonly operationIndex: number; readonly startByte: number; readonly endByte: number }[]
}

export type DriveFileContentPatchOperation =
  | { readonly type: "append"; readonly text: string }
  | { readonly type: "insert_before" | "insert_after" | "replace_exact"; readonly target: { readonly exact: string; readonly prefix?: string; readonly suffix?: string }; readonly text: string }

export interface DriveFileContentPatchInput {
  readonly baseVersionId: string
  readonly idempotencyKey: string
  readonly operations: readonly DriveFileContentPatchOperation[]
}

export interface DriveBrowserChildrenPageDto {
  readonly offset: number
  readonly limit: number
  readonly hasMore: boolean
  readonly nextOffset: number | null
}

export interface DrivePublicLinksPageInput {
  readonly offset?: number
  readonly limit?: number
  readonly search?: string
}

export interface DrivePublicLinksPageDto<TItem> {
  readonly items: readonly TItem[]
  readonly page: DriveBrowserChildrenPageDto
}

export type DriveShareListPageDto = DrivePublicLinksPageDto<DriveShareListItemDto>

export interface DriveBrowserSnapshotDto {
  readonly context: DriveBrowserAccessContext
  readonly surface: DriveBrowserSurface
  readonly isOwner?: boolean
  readonly current: DriveBrowserItemDto
  readonly breadcrumbs: readonly DriveBrowserBreadcrumbDto[]
  readonly children: readonly DriveBrowserItemDto[]
  readonly childrenPage?: DriveBrowserChildrenPageDto
  readonly preview: DriveBrowserPreviewDto | null
  readonly edit: DriveBrowserEditDto | null
  readonly annotation: DriveBrowserAnnotationCapabilityDto | null
  readonly collaboration?: DriveBrowserCollaborationCapabilityDto | null
  readonly canDownload: boolean
  readonly canZip: boolean
}

export interface DriveBrowserPasswordRequiredDto {
  readonly passwordRequired: true
  readonly message: string
}

export const DRIVE_SHARE_UNLOCK_REQUIRED_ERROR_CODE = "DRIVE_SHARE_UNLOCK_REQUIRED"

export const DRIVE_LINK_SUPPORTED_PATH_PREFIXES = [DRIVE_PUBLIC_PATH_PREFIX, DRIVE_SITE_PATH_PREFIX, DRIVE_PUBLIC_ASSET_PATH_PREFIX] as const
export const DRIVE_LINK_INTAKE_SCOPES = ["entry", "text", "all"] as const
export const DRIVE_LINK_INTAKE_DEFAULT_MAX_FILES = 200
export const DRIVE_LINK_INTAKE_DEFAULT_MAX_BYTES = 50 * 1024 * 1024

export type DriveLinkType = "share" | "share_item" | "site" | "site_path" | "public_asset"
export type DriveLinkRefKind = "share" | "site" | "public_asset"
export type DriveLinkAccessStatus = "ok" | "password_required" | "login_required" | "not_found"
export type DriveLinkRootType = "file" | "folder" | "site" | "asset" | "protected"
export type DriveLinkEntryType = "file" | "folder" | "site" | "asset"
export type DriveLinkPreviewKind = DriveBrowserPreviewKind | "html" | "text"
export type DriveLinkMaterializeScope = typeof DRIVE_LINK_INTAKE_SCOPES[number]
export type DriveLinkMaterializedFileKind = "markdown" | "html" | "text" | "image" | "binary" | "folder"

export interface DriveLinkAccessDto {
  readonly status: DriveLinkAccessStatus
  readonly canRead: boolean
  readonly canList: boolean
  readonly canReadText: boolean
  readonly canDownload: boolean
}

export interface DriveLinkRefDto {
  readonly kind: DriveLinkRefKind
  readonly shareId: string | null
  readonly itemId: string | null
  readonly siteId: string | null
  readonly path: string | null
  readonly assetId: string | null
}

export interface DriveLinkRootDto {
  readonly name: string
  readonly type: DriveLinkRootType
  readonly previewKind: DriveLinkPreviewKind
}

export interface DriveLinkResolveInput {
  readonly url: string
  readonly password?: string
}

export interface DriveLinkResolveDto {
  readonly ok: true
  readonly linkType: DriveLinkType
  readonly access: DriveLinkAccessDto
  readonly root: DriveLinkRootDto
  readonly ref: DriveLinkRefDto
}

export interface DriveLinkPageDto {
  readonly hasMore: boolean
  readonly nextOffset: number | null
}

export interface DriveLinkEntryDto {
  readonly path: string
  readonly name: string
  readonly type: DriveLinkEntryType
  readonly mimeType: string | null
  readonly previewKind: DriveLinkPreviewKind
  readonly size: string
  readonly itemId?: string | null
}

export interface DriveLinkListInput extends DriveLinkResolveInput {
  readonly path?: string
  readonly itemId?: string
  readonly offset?: number
  readonly limit?: number
}

export interface DriveLinkListDto {
  readonly items: readonly DriveLinkEntryDto[]
  readonly page: DriveLinkPageDto
}

export interface DriveLinkReadTextInput extends DriveLinkResolveInput {
  readonly itemId?: string
  readonly path?: string
  readonly versionId?: string
  readonly maxBytes?: number
}

export interface DriveLinkReadTextDto {
  readonly path: string
  readonly mimeType: string | null
  readonly previewKind: DriveLinkPreviewKind
  readonly text: string
  readonly truncated: boolean
  readonly source: {
    readonly linkType: DriveLinkType
    readonly versionId?: string | null
  }
  readonly markdownImages?: readonly DriveLinkMarkdownImageDto[]
}

export interface DriveLinkMarkdownImageDto {
  readonly imageId: string
  readonly index: number
  readonly source: string
  readonly alt: string
  readonly title: string | null
}

export interface DriveLinkAnnotationTextTargetInput {
  readonly kind?: never
  readonly exact: string
  readonly prefix?: string
  readonly suffix?: string
}

export interface DriveLinkAnnotationImageTargetInput {
  readonly kind: "image"
  readonly imageId: string
}

export type DriveLinkAnnotationTargetInput = DriveLinkAnnotationTextTargetInput | DriveLinkAnnotationImageTargetInput

export interface DriveLinkAnnotationBaseInput extends DriveLinkResolveInput {
  readonly itemId?: string
  readonly path?: string
}

export type DriveLinkAnnotationThreadListInput = DriveLinkAnnotationBaseInput

export interface DriveLinkAnnotationThreadListDto {
  readonly itemId: string
  readonly canComment: boolean
  readonly threads: readonly DriveAnnotationThreadDto[]
}

export interface DriveLinkAnnotationThreadCreateInput extends DriveLinkAnnotationBaseInput {
  readonly target: DriveLinkAnnotationTargetInput
  readonly body: string
  readonly idempotencyKey: string
}

export interface DriveLinkAnnotationCommentCreateInput extends DriveLinkAnnotationBaseInput {
  readonly threadId: string
  readonly parentCommentId?: string | null
  readonly body: string
}

export interface DriveLinkAnnotationCommentUpdateInput extends DriveLinkAnnotationBaseInput {
  readonly commentId: string
  readonly body: string
}

export interface DriveLinkAnnotationCommentDeleteInput extends DriveLinkAnnotationBaseInput {
  readonly commentId: string
}

export interface DriveLinkAnnotationThreadDeleteInput extends DriveLinkAnnotationBaseInput {
  readonly threadId: string
}

export interface DriveLinkAnnotationThreadStatusUpdateInput extends DriveLinkAnnotationBaseInput {
  readonly threadId: string
  readonly status: DriveAnnotationThreadStatus
}

export interface DriveLinkMaterializeInput extends DriveLinkResolveInput {
  readonly scope?: DriveLinkMaterializeScope
  readonly maxFiles?: number
  readonly maxBytes?: number
}

export interface DriveLinkMaterializedFileDto {
  readonly relativePath: string
  readonly kind: DriveLinkMaterializedFileKind
  readonly size: string
}

export interface DriveLinkSkippedEntryDto {
  readonly path: string
  readonly reason: string
}

export interface DriveLinkMaterializeDto {
  readonly localRootPath: string
  readonly manifestPath: string
  readonly entryPath: string | null
  readonly files: readonly DriveLinkMaterializedFileDto[]
  readonly skipped: readonly DriveLinkSkippedEntryDto[]
  readonly warnings: readonly string[]
}

export interface DriveLinkDownloadFileInput extends DriveLinkResolveInput {
  readonly itemId?: string
  readonly path?: string
  readonly versionId?: string
  readonly outputPath?: string
}

export interface DriveLinkDownloadFileDto {
  readonly localPath: string
  readonly mimeType: string | null
  readonly size: string
}

export type DriveAnnotationTargetKind = "textRange" | "image"
export type DriveAnnotationAnchorStatus = "attached" | "shifted" | "orphaned"
export type DriveAnnotationPositionStatus = "attached" | "source_deleted" | "ambiguous" | "orphaned" | "unavailable"
export type DriveAnnotationQuoteStatus = "exact" | "modified" | "deleted"
export const DRIVE_ANNOTATION_COMMENT_MAX_LENGTH = 4000
export const DRIVE_MESSAGE_BODY_MAX_LENGTH = 4000

export interface DriveMessageAuthorDto {
  readonly id: string
  readonly email: string | null
  readonly handle: string | null
}

export interface DriveMessageCommentDto {
  readonly id: string
  readonly messageId: string
  readonly parentCommentId: string | null
  readonly body: string
  readonly bodyHtml: string
  readonly author: DriveMessageAuthorDto
  readonly createdAt: string
  readonly updatedAt: string
  readonly editedAt: string | null
  readonly permissions: { readonly canEdit: boolean; readonly canDelete: boolean }
}

export interface DriveMessageDto {
  readonly id: string
  readonly itemId: string
  readonly body: string
  readonly bodyHtml: string
  readonly author: DriveMessageAuthorDto
  readonly createdAt: string
  readonly updatedAt: string
  readonly editedAt: string | null
  readonly comments: readonly DriveMessageCommentDto[]
  readonly permissions: { readonly canEdit: boolean; readonly canDelete: boolean }
}

export interface DriveMessageListDto {
  readonly itemId: string
  readonly canPost: boolean
  readonly messages: readonly DriveMessageDto[]
}

export type DriveMessageTarget =
  | { readonly kind: "owned"; readonly itemId: string }
  | { readonly kind: "share"; readonly url: string; readonly password?: string; readonly itemId?: string; readonly path?: string }

export interface DriveMessageAgentInput {
  readonly target: DriveMessageTarget
  readonly messageId?: string
  readonly commentId?: string
  readonly parentCommentId?: string | null
  readonly body?: string
}
export const DRIVE_ANNOTATION_QUOTE_EXACT_MAX_LENGTH = 1000
export const DRIVE_ANNOTATION_QUOTE_CONTEXT_MAX_LENGTH = 200

export interface DriveAnnotationCrdtRangeSelector {
  readonly epoch: string
  readonly start: string
  readonly end: string
}

export interface DriveAnnotationSemanticRangeSelector {
  readonly blockId: string
  readonly start: number
  readonly end: number
  readonly blockType?: string
  readonly headingPath?: readonly string[]
}

export interface DriveAnnotationTextPositionSelector {
  readonly start: number
  readonly end: number
}

export interface DriveAnnotationTextQuoteSelector {
  readonly exact: string
  readonly prefix: string
  readonly suffix: string
}

export interface DriveAnnotationTextSelectorsV2 {
  readonly schemaVersion: 2
  readonly renderedTextNormalized?: true
  readonly kind?: "textRange"
  readonly crdt?: DriveAnnotationCrdtRangeSelector
  readonly semantic?: DriveAnnotationSemanticRangeSelector
  readonly position: DriveAnnotationTextPositionSelector
  readonly renderedPosition?: DriveAnnotationTextPositionSelector
  readonly quote: DriveAnnotationTextQuoteSelector
}

export interface DriveAnnotationImageSelectorsV2 {
  readonly schemaVersion: 2
  readonly kind: "image"
  readonly crdt?: DriveAnnotationCrdtRangeSelector
  readonly position: DriveAnnotationTextPositionSelector
  readonly semantic: {
    readonly blockId: string
    readonly imageIndex: number
    readonly headingPath: readonly string[]
  }
  readonly identity: {
    readonly imageId: string
    readonly resourceKey: string
  }
}

export type DriveAnnotationSelectorsV2 = DriveAnnotationTextSelectorsV2 | DriveAnnotationImageSelectorsV2

export interface DriveAnnotationAnchorDto {
  readonly schemaVersion: 2
  readonly baseVersionId: string | null
  readonly selectors: DriveAnnotationSelectorsV2
  readonly positionStatus: DriveAnnotationPositionStatus
  readonly quoteStatus: DriveAnnotationQuoteStatus
  readonly resolvedSourceRange: DriveAnnotationTextPositionSelector | null
  readonly resolvedRenderedRange: DriveAnnotationTextPositionSelector | null
  readonly confidence: number | null
  readonly lastResolvedVersionId: string | null
}

export interface DriveAnnotationAuthorDto {
  readonly id: string
  readonly email: string | null
  readonly handle: string | null
}

export interface DriveAnnotationTextRangeTargetV1 {
  readonly schemaVersion: 1
  readonly kind: "textRange"
  readonly surface: "markdownRenderedText"
  readonly range: {
    readonly start: number
    readonly end: number
  }
  readonly quote: {
    readonly exact: string
    readonly prefix: string
    readonly suffix: string
  }
  readonly source?: {
    readonly startOffset: number
    readonly endOffset: number
    readonly lineStart: number
    readonly lineEnd: number
  }
  readonly blockHint?: {
    readonly path: readonly number[]
    readonly type: string
    readonly textHash: string
  }
}

export interface DriveAnnotationImageTargetV1 {
  readonly schemaVersion: 1
  readonly kind: "image"
  readonly surface: "markdownRenderedImage"
  readonly imageId: string
  readonly resourceKey: string
  readonly source: {
    readonly startOffset: number
    readonly endOffset: number
  }
  readonly snapshot: {
    readonly src: string
    readonly alt: string
    readonly title: string | null
  }
  readonly blockHint: {
    readonly blockId: string
    readonly blockIndex: number
    readonly imageIndex: number
    readonly headingPath: readonly string[]
  }
}

export type DriveAnnotationTargetDto = DriveAnnotationTextRangeTargetV1 | DriveAnnotationImageTargetV1

export interface DriveAnnotationCommentDto {
  readonly id: string
  readonly threadId: string
  readonly parentCommentId: string | null
  readonly body: string
  readonly shortCode: string
  readonly author: DriveAnnotationAuthorDto
  readonly createdAt: string
  readonly updatedAt: string
  readonly editedAt: string | null
  readonly deletedAt: string | null
  readonly deleted: boolean
  readonly permissions: {
    readonly canEdit: boolean
    readonly canDelete: boolean
  }
}

export type DriveAnnotationThreadStatus = "open" | "resolved"

export interface DriveAnnotationThreadStatusUpdateInput {
  readonly status: DriveAnnotationThreadStatus
}

export interface DriveAnnotationThreadDto {
  readonly id: string
  readonly itemId: string
  readonly baseVersionId: string | null
  readonly targetKind: DriveAnnotationTargetKind
  readonly target: DriveAnnotationTargetDto
  readonly anchorStatus: DriveAnnotationAnchorStatus
  readonly status: DriveAnnotationThreadStatus
  readonly anchor: DriveAnnotationAnchorDto | null
  readonly author: DriveAnnotationAuthorDto
  readonly comments: readonly DriveAnnotationCommentDto[]
  readonly createdAt: string
  readonly updatedAt: string
  readonly permissions: {
    readonly canDelete: boolean
    readonly canChangeStatus: boolean
  }
}

export interface DriveAnnotationCreateInput {
  readonly baseVersionId?: string | null
  readonly epoch?: string | null
  readonly stateVector?: string | null
  readonly selectors?: DriveAnnotationSelectorsV2
  readonly idempotencyKey?: string
  readonly targetKind: DriveAnnotationTargetKind
  readonly target: DriveAnnotationTargetDto
  readonly body: string
}

export interface DriveMarkdownProjectionBlockDto {
  readonly blockId: string
  readonly type: string
  readonly parentBlockId: string | null
  readonly headingPath: readonly string[]
  readonly sourceStart: number
  readonly sourceEnd: number
  readonly renderedStart: number
  readonly renderedEnd: number
  readonly textFingerprint: string
  readonly authoredCarriageReturnOffsets?: readonly number[]
}

export interface DriveMarkdownProjectionSegmentDto {
  readonly segmentId: string
  readonly blockId: string
  readonly sourceStart: number
  readonly sourceEnd: number
  readonly renderedStart: number
  readonly renderedEnd: number
  readonly mapping: "identity" | "markdown_syntax" | "generated"
}

export interface DriveMarkdownProjectionImageDto {
  readonly imageId: string
  readonly segmentId: string
  readonly blockId: string
  readonly imageIndex: number
  readonly documentIndex: number
  readonly sourceStart: number
  readonly sourceEnd: number
  readonly renderedStart: number
  readonly renderedEnd: number
  readonly source: string
  readonly resourceKey: string
  readonly alt: string
  readonly title: string | null
}

export interface DriveMarkdownProjectionDto {
  readonly schemaVersion: 1
  readonly parserVersion: string
  readonly sourceSha256: string
  readonly blocks: readonly DriveMarkdownProjectionBlockDto[]
  readonly segments: readonly DriveMarkdownProjectionSegmentDto[]
  readonly imageAnchorsVersion?: 1
  readonly images?: readonly DriveMarkdownProjectionImageDto[]
}

export const DRIVE_COLLABORATION_PROTOCOL_VERSION = 1

export type DriveCollaborationJoinContext =
  | { readonly kind: "owner"; readonly itemId: string }
  | { readonly kind: "share"; readonly shareId: string; readonly itemId?: string }

export interface DriveCollaborationJoinMessage {
  readonly type: "join"
  readonly protocolVersion: typeof DRIVE_COLLABORATION_PROTOCOL_VERSION
  readonly clientId: string
  readonly context: DriveCollaborationJoinContext
  readonly epoch: string | null
  readonly stateVector: string | null
}

export type DriveCollaborationControlMessage =
  | {
      readonly type: "joined"
      readonly protocolVersion: typeof DRIVE_COLLABORATION_PROTOCOL_VERSION
      readonly itemId: string
      readonly epoch: string
      readonly checkpointVersionId: string
      readonly canWrite: boolean
      readonly durableSequence: string
    }
  | { readonly type: "durable_ack"; readonly epoch: string; readonly sequence: string; readonly updateId: string }
  | { readonly type: "checkpoint.changed"; readonly itemId: string; readonly epoch: string; readonly checkpointVersionId: string }
  | { readonly type: "permission_changed"; readonly canWrite: boolean; readonly reason: string }
  | { readonly type: "epoch_replaced"; readonly epoch: string; readonly checkpointVersionId: string }
  | { readonly type: "annotation.changed"; readonly itemId: string }
  | { readonly type: "message.changed"; readonly itemId: string }
  | { readonly type: "preview.changed"; readonly itemId: string; readonly epoch: string; readonly stateVector: string; readonly html: string; readonly outline: readonly DriveMarkdownOutlineItemDto[]; readonly projection: DriveMarkdownProjectionDto }
  | { readonly type: "error"; readonly code: string; readonly message: string }

export interface DriveCollaborationCheckpointInput {
  readonly epoch: string
  readonly idempotencyKey: string
}

export interface DriveCollaborationCheckpointResultDto {
  readonly created: boolean
  readonly item: DriveItemDto | null
  readonly version: DriveFileVersionDto | null
}

export interface DriveAnnotationReplyInput {
  readonly parentCommentId?: string | null
  readonly body: string
}

export interface DriveAnnotationCommentUpdateInput {
  readonly body: string
}

export function buildDriveShareUrl(input: {
  readonly publicAppUrl: string
  readonly shareId: string
}): string {
  return `${normalizePublicAppUrl(input.publicAppUrl)}${DRIVE_PUBLIC_PATH_PREFIX}/${encodeURIComponent(input.shareId)}`
}

export function buildDrivePublicAssetUrl(input: {
  readonly publicAppUrl: string
  readonly assetId: string
}): string {
  return `${normalizePublicAppUrl(input.publicAppUrl)}${DRIVE_PUBLIC_ASSET_PATH_PREFIX}/${encodeURIComponent(input.assetId)}`
}

export function parseDrivePublicAssetUrl(value: string): { readonly assetId: string } | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null
  const { pathname } = url
  const prefix = `${DRIVE_PUBLIC_ASSET_PATH_PREFIX}/`
  if (!pathname.startsWith(prefix)) return null
  const encodedAssetId = pathname.slice(prefix.length)
  if (!encodedAssetId || encodedAssetId.includes("/")) return null
  let assetId: string
  try {
    assetId = decodeURIComponent(encodedAssetId)
  } catch {
    return null
  }
  return isDrivePublicAssetId(assetId) ? { assetId } : null
}

export function buildDriveSiteUrl(input: {
  readonly publicAppUrl: string
  readonly siteId: string
}): string {
  return `${normalizePublicAppUrl(input.publicAppUrl)}${DRIVE_SITE_PATH_PREFIX}/${encodeURIComponent(input.siteId)}/`
}

export function isDrivePublicAssetId(value: string): boolean {
  return /^asset_[0-9A-Za-z]{32}$/u.test(value)
}

export function isDriveDocumentImageId(value: string): boolean {
  return /^img_[0-9A-Za-z]{32}$/u.test(value)
}

export function inferDrivePublicAssetMimeType(name: string): string | null {
  const extension = name.split(".").pop()?.toLowerCase()
  if (!extension) return null
  return DRIVE_PUBLIC_ASSET_MIME_BY_EXTENSION[extension as keyof typeof DRIVE_PUBLIC_ASSET_MIME_BY_EXTENSION] ?? null
}

export function drivePublicAssetContentKind(mimeType: string | null | undefined): DrivePublicAssetContentKind | null {
  const normalized = mimeType?.trim().toLowerCase()
  if (!normalized) return null
  if ((Object.values(DRIVE_PUBLIC_ASSET_IMAGE_MIME_BY_EXTENSION) as readonly string[]).includes(normalized)) return "image"
  if ((Object.values(DRIVE_PUBLIC_ASSET_DOCUMENT_MIME_BY_EXTENSION) as readonly string[]).includes(normalized)) return "document"
  return null
}

export function isDrivePublicAssetTextMimeType(mimeType: string | null | undefined): boolean {
  const normalized = mimeType?.trim().toLowerCase()
  return normalized === "text/plain" || normalized === "text/markdown" || normalized === "text/csv"
}

export function isDriveTextDiffPreviewKind(kind: DriveBrowserPreviewKind): boolean {
  return kind === "markdown" || kind === "text" || kind === "html-source"
}

export function buildOwnerDriveBrowserUrl(itemId: string): string {
  return `${DRIVE_OWNER_BROWSER_PATH_PREFIX}/${encodeURIComponent(itemId)}`
}

export function buildOwnerDriveChangesUrl(itemId: string): string {
  return `${buildOwnerDriveBrowserUrl(itemId)}/changes`
}

export function buildOwnerDriveDownloadUrl(itemId: string): string {
  return `${buildOwnerDriveBrowserUrl(itemId)}/download`
}

export function buildOwnerDriveRenderUrl(itemId: string): string {
  return `${buildOwnerDriveBrowserUrl(itemId)}/render`
}

export function buildConsoleDriveRootUrl(): string {
  return DRIVE_CONSOLE_BROWSER_PATH_PREFIX
}

export function buildConsoleDriveBrowserUrl(folderId: string): string {
  return `${DRIVE_CONSOLE_BROWSER_PATH_PREFIX}/folders/${encodeURIComponent(folderId)}`
}

export function buildConsoleDriveItemBrowserUrl(itemId: string): string {
  return `${DRIVE_CONSOLE_BROWSER_PATH_PREFIX}/items/${encodeURIComponent(itemId)}?surface=console`
}

export function buildShareDriveBrowserUrl(shareId: string, itemId?: string | null): string {
  const rootUrl = `${DRIVE_SHARE_BROWSER_PATH_PREFIX}/${encodeURIComponent(shareId)}`
  return itemId ? `${rootUrl}/items/${encodeURIComponent(itemId)}` : rootUrl
}

export function buildShareDriveChangesUrl(shareId: string, itemId?: string | null): string {
  return `${buildShareDriveBrowserUrl(shareId, itemId)}/changes`
}

export function buildShareDriveReaderUrl(shareId: string, itemId?: string | null): string {
  return `${buildShareDriveBrowserUrl(shareId, itemId)}/reader`
}

export function buildShareDriveDownloadUrl(shareId: string, itemId?: string | null): string {
  return `${buildShareDriveBrowserUrl(shareId, itemId)}/download`
}

export function buildShareDriveRenderUrl(shareId: string, itemId?: string | null): string {
  return `${buildShareDriveBrowserUrl(shareId, itemId)}/render`
}

export function buildDriveUrlWithPassword(url: string, password: string | null | undefined): string {
  if (!password) return url
  try {
    const parsed = new URL(url)
    parsed.searchParams.set("password", password)
    return parsed.toString()
  } catch {
    return buildRelativeUrlWithPassword(url, password)
  }
}

export function maskDriveShareUrl(value: string): string {
  return maskDriveBrowserUrl(value)
}

export function maskDriveBrowserUrl(value: string): string {
  try {
    const parsed = new URL(value)
    const userinfoChanged = parsed.username !== "" || parsed.password !== ""
    parsed.username = ""
    parsed.password = ""
    const maskedPathname = maskDriveBrowserPath(parsed.pathname)
    const pathChanged = maskedPathname !== parsed.pathname
    parsed.pathname = maskedPathname
    const queryChanged = maskSensitiveDriveSearchParams(parsed.searchParams)
    return userinfoChanged || pathChanged || queryChanged ? parsed.toString() : value
  } catch {
    return maskSensitiveDriveQuery(maskDriveBrowserPath(value))
  }
}

function normalizePublicAppUrl(value: string): string {
  return value.trim().replace(/\/+$/u, "")
}

function maskDriveBrowserPath(value: string): string {
  return value
    .replace(/\/drive\/items\/[^/?#]+/u, "/drive/items/***")
    .replace(/\/console\/drive\/folders\/[^/?#]+/u, "/console/drive/folders/***")
    .replace(/\/console\/drive\/items\/[^/?#]+/u, "/console/drive/items/***")
    .replace(/\/share\/[^/?#]+/u, "/share/***")
    .replace(/(\/share\/\*\*\*\/items\/)[^/?#]+/u, "$1***")
    .replace(/\/sites\/[^/?#]+/u, "/sites/***")
    .replace(/\/files\/[^/?#]+/u, "/files/***")
}

function buildRelativeUrlWithPassword(url: string, password: string): string {
  const hashIndex = url.indexOf("#")
  const beforeHash = hashIndex >= 0 ? url.slice(0, hashIndex) : url
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : ""
  const queryIndex = beforeHash.indexOf("?")
  const path = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash
  const query = queryIndex >= 0 ? beforeHash.slice(queryIndex + 1) : ""
  const params = new URLSearchParams(query)
  params.set("password", password)
  return `${path}?${params.toString()}${hash}`
}

function maskSensitiveDriveQuery(value: string): string {
  try {
    const parsed = new URL(value)
    const changed = maskSensitiveDriveSearchParams(parsed.searchParams)
    return changed ? parsed.toString() : value
  } catch {
    return value.replace(/([?&](?:password|token|access_token|api_?key|signature|sig)=)[^&#]*/giu, "$1***")
  }
}

function maskSensitiveDriveSearchParams(params: URLSearchParams): boolean {
  let changed = false
  for (const key of [...params.keys()]) {
    if (isSensitiveDriveQueryKey(key)) {
      params.set(key, "***")
      changed = true
    }
  }
  return changed
}

function isSensitiveDriveQueryKey(key: string): boolean {
  return /^(?:password|token|access_token|api_?key|signature|sig)$/iu.test(key)
}

/** Reviewed whole-file replacement; independent finished local bytes are allowed. */
export interface DriveFileReplaceInput { readonly itemId: string; readonly filePath: string }
export interface DriveFileReplaceApplyInput extends DriveFileReplaceInput { readonly confirmationToken: string }
export interface DriveFileReplacePreviewDto {
  readonly itemId: string
  readonly name: string
  readonly localName: string
  readonly size: string
  readonly previousSize: string
  readonly versionId: string
  readonly confirmationToken: string
  readonly syncImpacts: readonly { readonly bindingId: string; readonly localPath: string; readonly status: DriveSyncBindingStatus }[]
  readonly blockedReason: string | null
}
export interface DriveFileReplaceResultDto { readonly item: DriveItemDto; readonly versionId: string; readonly syncPending: boolean }
export type DriveSyncRemovalDisposition = "keep_both" | "keep_local" | "keep_remote" | "delete_both"
export interface DriveSyncRemovalInput { readonly id: string; readonly disposition?: DriveSyncRemovalDisposition; readonly confirmationToken?: string }
export interface DriveSyncRemovalPreviewDto {
  readonly bindingId: string
  readonly disposition: DriveSyncRemovalDisposition
  readonly localPath: string
  readonly drivePathHint: string | null
  readonly localPaths: readonly string[]
  readonly remotePaths: readonly string[]
  readonly warnings: readonly string[]
  readonly blockedReason: string | null
  readonly confirmationToken: string
}
export interface DriveSyncRemovalResultDto {
  readonly bindingId: string
  readonly local: "retained" | "trashed" | "failed"
  readonly remote: "retained" | "trashed" | "failed"
  readonly errors: readonly string[]
}
