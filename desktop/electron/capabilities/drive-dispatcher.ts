import { randomUUID } from "node:crypto"
import { parseDriveSearchFilters } from "@synapse/shared/drive-search"
import path from "node:path"
import { createReadStream } from "node:fs"
import { lstat, readdir, stat } from "node:fs/promises"

import type {
  DriveAccessExpiresIn,
  DriveAccessSettingsUpdateInput,
  DriveBrowserSnapshotDto,
  DriveDocumentTarget,
  DriveFileChangeDiffDto,
  DriveFileChangeDiffInput,
  DriveFileContentInspectResult,
  DriveFileContentChunkResult,
  DriveFileContentPatchInput,
  DriveFileContentPatchResult,
  DriveFileVersionAgentListInput,
  DriveFileVersionListInput,
  DriveFileVersionListPageDto,
  DriveFileVersionSource,
  DriveFolderUploadPrepareResult,
  DriveFolderPathEnsureInput,
  DriveFolderPathEnsureResultDto,
  DriveItemDto,
  DriveItemListInput,
  DriveItemListPageDto,
  DriveItemTreeListInput,
  DriveItemTreeListPageDto,
  DriveLinkDownloadFileDto,
  DriveLinkDownloadFileInput,
  DriveLinkAnnotationCommentCreateInput,
  DriveLinkAnnotationCommentDeleteInput,
  DriveLinkAnnotationCommentUpdateInput,
  DriveLinkAnnotationThreadCreateInput,
  DriveLinkAnnotationThreadDeleteInput,
  DriveLinkAnnotationThreadStatusUpdateInput,
  DriveLinkAnnotationThreadListInput,
  DriveMessageTarget,
  DriveLinkListDto,
  DriveLinkListInput,
  DriveLinkMaterializeDto,
  DriveLinkMaterializeInput,
  DriveLinkReadTextDto,
  DriveLinkReadTextInput,
  DriveLinkResolveDto,
  DriveLinkResolveInput,
  DrivePublicAssetDto,
  DrivePublicAssetListPageDto,
  DrivePublicLinksPageInput,
  DriveReorganizationApplyInput,
  DriveReorganizationApplyResultDto,
  DriveReorganizationPreviewDto,
  DriveReorganizationPreviewInput,
  DriveSiteAccessMode,
  DriveSiteAccessUpdateInput,
  DriveSiteCreateInput,
  DriveSiteDto,
  DriveSiteListInput,
  DriveSiteListPageDto,
  DriveShareAccessMode,
  DriveShareDto,
  DriveShareListPageDto,
  DriveStatsDto,
  DriveSyncConflictResolutionAction,
  DriveSyncCreateSafeBindingInput,
  DriveSyncInitialDirection,
  DriveSyncRemovalDisposition,
  DriveTrashItemDto,
  DriveTrashListPageDto,
  DriveUploadOverwriteTargetDto,
  DriveUploadPrepareResult,
  DriveUsageDto,
} from "@synapse/shared" with { "resolution-mode": "import" }
import type { DispatchContext, DispatchResult } from "../../synapse-capabilities/shared/types"
import type { ActorIdentity, AuditSink, PermissionGuard } from "../runtime/security"
import { checkCapabilityPermission } from "./permission-audit"
import {
  DRIVE_LOCAL_UPLOAD_MAX_DIRECTORIES,
  DRIVE_LOCAL_UPLOAD_MAX_FILES,
  DRIVE_LOCAL_UPLOAD_MAX_FOLDER_DEPTH,
  createDriveLocalUploadTooDeepError,
  createDriveLocalUploadTooManyDirectoriesError,
  createDriveLocalUploadTooManyFilesError,
} from "../../src/lib/drive-local-upload-limits"
import type { DriveSyncService } from "../services/drive-sync-service"

const sharedDrivePromise = import("@synapse/shared")

type DriveAccountServicePort = {
  readonly listDriveItems: (parentId: string | null) => Promise<DriveItemDto[]>
  readonly listDriveItemsPage: (input: DriveItemListInput) => Promise<DriveItemListPageDto>
  readonly getDriveItem: (itemId: string) => Promise<DriveItemDto>
  readonly prepareDriveUpload: (input: {
    readonly parentId?: string | null
    readonly name: string
    readonly size: string
    readonly mimeType?: string | null
    readonly expectedVersionId?: string | null
  }) => Promise<DriveUploadPrepareResult>
  readonly prepareDriveFolderUpload: (input: {
    readonly parentId?: string | null
    readonly folderName: string
    readonly files: Array<{ readonly relativePath: string; readonly size: string; readonly mimeType?: string | null }>
    readonly directories?: Array<{ readonly relativePath: string }>
  }) => Promise<DriveFolderUploadPrepareResult>
  readonly completeDriveUpload: (sessionId: string) => Promise<DriveItemDto>
  readonly cancelDriveUpload: (sessionId: string) => Promise<{ ok: true }>
  readonly createDriveFolder: (input: { readonly parentId?: string | null; readonly name: string }) => Promise<DriveItemDto>
  readonly renameDriveItem: (itemId: string, name: string) => Promise<DriveItemDto>
  readonly moveDriveItem: (itemId: string, parentId: string | null) => Promise<DriveItemDto>
  readonly deleteDriveItem: (itemId: string) => Promise<{ ok: true }>
  readonly shareDriveItem: (itemId: string, settings?: DriveAccessSettingsUpdateInput) => Promise<DriveShareDto>
  readonly disableDriveShare: (shareId: string) => Promise<{ ok: true }>
  readonly getDriveUsage: () => Promise<DriveUsageDto>
  readonly getDriveStats: () => Promise<DriveStatsDto>
  readonly listDriveItemTree: (input: DriveItemTreeListInput) => Promise<DriveItemTreeListPageDto>
  readonly getDriveItemPreviewUrl: (itemId: string) => Promise<{ readonly url: string }>
  readonly ensureDriveFolderPath: (input: DriveFolderPathEnsureInput) => Promise<DriveFolderPathEnsureResultDto>
  readonly previewDriveReorganization: (input: DriveReorganizationPreviewInput) => Promise<DriveReorganizationPreviewDto>
  readonly applyDriveReorganization: (input: DriveReorganizationApplyInput) => Promise<DriveReorganizationApplyResultDto>
  readonly listDriveShares: (input?: DrivePublicLinksPageInput) => Promise<DriveShareListPageDto>
  readonly createDriveSite: (input: DriveSiteCreateInput) => Promise<DriveSiteDto>
  readonly listDriveSites: (input?: DriveSiteListInput) => Promise<DriveSiteListPageDto>
  readonly updateDriveSiteAccess: (input: { readonly siteId: string } & DriveSiteAccessUpdateInput) => Promise<DriveSiteDto>
  readonly disableDriveSite: (siteId: string) => Promise<DriveSiteDto>
  readonly enableDriveSite: (siteId: string) => Promise<DriveSiteDto>
  readonly deleteDriveSite: (siteId: string) => Promise<{ ok: true }>
  readonly republishDriveSite: (input: { readonly siteId: string; readonly entryPath?: string | null }) => Promise<DriveSiteDto>
  readonly getDriveItemPreview: (input: {
    readonly itemId: string
    readonly surface?: "standalone" | "console"
    readonly childrenOffset?: number
    readonly childrenLimit?: number
  }) => Promise<DriveBrowserSnapshotDto>
  readonly inspectDriveFileContent: (itemId: string) => Promise<DriveFileContentInspectResult>
  readonly readDriveFileContentChunk: (input: { readonly itemId: string; readonly versionId: string; readonly cursor?: string; readonly start?: "beginning" | "tail" | "around"; readonly anchorByte?: number }) => Promise<DriveFileContentChunkResult>
  readonly patchDriveFileContent: (input: { readonly itemId: string } & DriveFileContentPatchInput) => Promise<DriveFileContentPatchResult>
  readonly downloadDriveFile: (input: { readonly itemId: string; readonly outputPath: string }) => Promise<unknown>
  readonly listDriveFileVersions: (itemId: string, input?: DriveFileVersionListInput) => Promise<DriveFileVersionListPageDto>
  readonly listDriveDocumentVersions?: (input: DriveFileVersionAgentListInput) => Promise<DriveFileVersionListPageDto>
  readonly getDriveFileChangeDiff?: (input: DriveFileChangeDiffInput) => Promise<DriveFileChangeDiffDto>
  readonly downloadDriveFileVersion: (input: {
    readonly itemId: string
    readonly versionId: string
    readonly outputPath: string
  }) => Promise<unknown>
  readonly restoreDriveFileVersion: (itemId: string, versionId: string) => Promise<DriveItemDto>
  readonly deleteDriveFileVersion: (itemId: string, versionId: string) => Promise<{ readonly ok: true; readonly deletePending?: boolean }>
  readonly resolveDriveLink: (input: DriveLinkResolveInput) => Promise<DriveLinkResolveDto>
  readonly listDriveLink: (input: DriveLinkListInput) => Promise<DriveLinkListDto>
  readonly readDriveLinkText: (input: DriveLinkReadTextInput) => Promise<DriveLinkReadTextDto>
  readonly materializeDriveLink: (input: DriveLinkMaterializeInput) => Promise<DriveLinkMaterializeDto>
  readonly downloadDriveLinkFile: (input: DriveLinkDownloadFileInput) => Promise<DriveLinkDownloadFileDto>
  readonly listDriveLinkAnnotationThreads: (input: DriveLinkAnnotationThreadListInput) => Promise<unknown>
  readonly createDriveLinkAnnotationThread: (input: DriveLinkAnnotationThreadCreateInput) => Promise<unknown>
  readonly createDriveLinkAnnotationComment: (input: DriveLinkAnnotationCommentCreateInput) => Promise<unknown>
  readonly updateDriveLinkAnnotationComment: (input: DriveLinkAnnotationCommentUpdateInput) => Promise<unknown>
  readonly deleteDriveLinkAnnotationComment: (input: DriveLinkAnnotationCommentDeleteInput) => Promise<unknown>
  readonly updateDriveLinkAnnotationThreadStatus: (input: DriveLinkAnnotationThreadStatusUpdateInput) => Promise<unknown>
  readonly deleteDriveLinkAnnotationThread: (input: DriveLinkAnnotationThreadDeleteInput) => Promise<unknown>
  readonly listOwnerDriveAnnotationThreads: (itemId: string) => Promise<unknown>
  readonly createOwnerDriveAnnotationThread: (input: {
    itemId: string
    target: DriveLinkAnnotationThreadCreateInput["target"]
    body: string
    idempotencyKey: string
  }) => Promise<unknown>
  readonly createOwnerDriveAnnotationComment: (input: {
    itemId: string
    threadId: string
    parentCommentId: string | null
    body: string
  }) => Promise<unknown>
  readonly updateOwnerDriveAnnotationComment: (input: {
    itemId: string
    commentId: string
    body: string
  }) => Promise<unknown>
  readonly deleteOwnerDriveAnnotationComment: (input: { itemId: string; commentId: string }) => Promise<unknown>
  readonly updateOwnerDriveAnnotationThreadStatus: (input: {
    itemId: string
    threadId: string
    status: "open" | "resolved"
  }) => Promise<unknown>
  readonly deleteOwnerDriveAnnotationThread: (input: { itemId: string; threadId: string }) => Promise<unknown>
  readonly listDriveMessages: (input: { target: DriveMessageTarget }) => Promise<unknown>
  readonly createDriveMessage: (input: { target: DriveMessageTarget; body: string }) => Promise<unknown>
  readonly updateDriveMessage: (input: { target: DriveMessageTarget; messageId: string; body: string }) => Promise<unknown>
  readonly deleteDriveMessage: (input: { target: DriveMessageTarget; messageId: string }) => Promise<unknown>
  readonly createDriveMessageComment: (input: { target: DriveMessageTarget; messageId: string; parentCommentId: string | null; body: string }) => Promise<unknown>
  readonly updateDriveMessageComment: (input: { target: DriveMessageTarget; commentId: string; body: string }) => Promise<unknown>
  readonly deleteDriveMessageComment: (input: { target: DriveMessageTarget; commentId: string }) => Promise<unknown>
  readonly downloadDriveFolderZip: (input: { readonly itemId: string; readonly outputPath: string }) => Promise<unknown>
  readonly listDrivePublicAssets: (input?: DrivePublicLinksPageInput) => Promise<DrivePublicAssetListPageDto>
  readonly getDrivePublicAsset: (assetId: string) => Promise<DrivePublicAssetDto>
  readonly uploadDrivePublicAssets: (input: {
    readonly files: ReadonlyArray<{
      readonly path: string
      readonly name: string
      readonly mimeType?: string | null
    }>
  }) => Promise<{
    readonly results: ReadonlyArray<
      | { readonly status: "fulfilled"; readonly fileName: string; readonly asset: DrivePublicAssetDto }
      | { readonly status: "rejected"; readonly fileName: string; readonly message: string }
    >
  }>
  readonly replaceDrivePublicAssetFile: (input: {
    readonly assetId: string
    readonly path: string
    readonly name: string
    readonly mimeType?: string | null
  }) => Promise<DrivePublicAssetDto>
  readonly renameDrivePublicAsset: (assetId: string, name: string) => Promise<DrivePublicAssetDto>
  readonly trashDrivePublicAsset: (assetId: string) => Promise<DrivePublicAssetDto>
  readonly restoreDrivePublicAsset: (assetId: string) => Promise<DrivePublicAssetDto>
  readonly listDriveTrash: (input?: DrivePublicLinksPageInput) => Promise<DriveTrashListPageDto>
  readonly deleteDriveTrashItem: (itemId: string) => Promise<{ ok: true }>
  readonly restoreDriveTrashItem: (input: {
    readonly itemId: string
    readonly kind?: DriveTrashItemDto["kind"]
    readonly assetId?: string
  }) => Promise<DriveItemDto | DrivePublicAssetDto>
}

type FileSystemPort = {
  readonly createReadStream: typeof createReadStream
  readonly lstat: typeof lstat
  readonly readdir: typeof readdir
  readonly stat: typeof stat
}

type DriveCapabilityDispatcherDeps = {
  readonly accountService: DriveAccountServicePort
  readonly driveSyncService?: DriveSyncService
  readonly permissionGuard?: PermissionGuard
  readonly auditSink?: AuditSink
  readonly actor?: ActorIdentity
  readonly fileSystem?: FileSystemPort
  readonly fetch?: typeof fetch
}

type LocalFileEntry = {
  readonly absolutePath: string
  readonly relativePath: string
  readonly size: string
  readonly sizeBytes: number
}

type LocalFolderEntries = {
  readonly files: LocalFileEntry[]
  readonly directories: Array<{ readonly relativePath: string }>
}

type DriveMutationSecurity = {
  readonly actor: ActorIdentity
  readonly resource: string
  readonly metadata: Record<string, unknown>
}

const DEFAULT_ACTOR: ActorIdentity = { kind: "user", id: "synapse-mcp", display: "Synapse MCP" }
const defaultFileSystem: FileSystemPort = { createReadStream, lstat, readdir, stat }
const DRIVE_ACCESS_EXPIRES_IN_VALUES = new Set<DriveAccessExpiresIn>(["3d", "7d", "30d", "1y", "forever"])
const DRIVE_SITE_STATUS_VALUES = new Set<DriveSiteListInput["status"]>(["active", "disabled", "expired", "deleted", "failed", "all"])

// Enumeration views (list and tree) drop fields that are derived or that only the
// Drive UI renders. `shared` is literally `activeShares.length > 0` and is
// redundant with `activeShareId` at every call site; `activeShare` is a five-field
// display sub-object; `storageStatus` is "active" for everything these views can
// return, and its one behavioural guard reads it through `app.drive.item.get`.
// Timestamps stay: they are information the user asks for, not rendering detail.
// `app.drive.item.get` keeps returning the full object. Neither the renderer nor
// Drive sync reaches this dispatcher, so only the Agent/MCP surface sees this shape.
const DRIVE_ENUMERATION_OMITTED_KEYS: readonly string[] = ["activeShare", "shared", "storageStatus"]

function toDriveEnumerationItem(item: unknown): unknown {
  if (!item || typeof item !== "object" || Array.isArray(item)) return item
  const projected = { ...(item as Record<string, unknown>) }
  for (const key of DRIVE_ENUMERATION_OMITTED_KEYS) delete projected[key]
  return projected
}

function toDriveEnumerationPage<T extends { readonly items: readonly unknown[] }>(page: T): T {
  return { ...page, items: page.items.map(toDriveEnumerationItem) } as T
}

export function createDriveCapabilityDispatcher(deps: DriveCapabilityDispatcherDeps) {
  const fileSystem = deps.fileSystem ?? defaultFileSystem
  const fetchImpl = deps.fetch ?? fetch

  return {
    async dispatch(action: string, params: Record<string, unknown>, context: DispatchContext): Promise<DispatchResult> {
      switch (action) {
        case "app.drive.item.list":
          return dispatchDriveRead(deps, action, params, context, async () => {
            const parentId = optionalNullableString(params.parentId)
            const page = await deps.accountService.listDriveItemsPage({
              parentId,
              offset: optionalNumber(params.offset),
              limit: optionalNumber(params.limit),
            })
            return { ok: true, data: toDriveEnumerationPage(page), total: page.items.length }
          })
        case "app.drive.item.get":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.getDriveItem(requireString(params, "itemId")),
          }))
        case "app.drive.file.replace.preview":
          return dispatchDriveRead(deps, action, params, context, async () => {
            const filePath = requireLocalPath(params, "filePath")
            await authorizeFileRead(deps, filePath, context, action)
            return { ok: true, data: await requireDriveSyncService(deps).previewFileReplacement({ itemId: requireString(params, "itemId"), filePath }) }
          })
        case "app.drive.file.replace.apply":
          return dispatchDriveMutation(deps, action, params, context, async () => {
            const filePath = requireLocalPath(params, "filePath")
            await authorizeFileRead(deps, filePath, context, action)
            return { ok: true, data: await requireDriveSyncService(deps).applyFileReplacement({ itemId: requireString(params, "itemId"), filePath, confirmationToken: requireString(params, "confirmationToken") }) }
          })
        case "app.drive.file.upload":
          return dispatchDriveMutation(deps, action, params, context, () =>
            uploadFile(deps, fileSystem, fetchImpl, params, context))
        case "app.drive.folder.upload":
          return dispatchDriveMutation(deps, action, params, context, () =>
            uploadFolder(deps, fileSystem, fetchImpl, params, context))
        case "app.drive.folder.create":
          return dispatchDriveMutation(deps, action, params, context, async () => {
            const item = await deps.accountService.createDriveFolder({
              parentId: optionalNullableString(params.parentId),
              name: requireString(params, "name"),
            })
            return { ok: true, data: item }
          })
        case "app.drive.item.rename":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.renameDriveItem(
              requireString(params, "itemId"),
              requireString(params, "name"),
            ),
          }))
        case "app.drive.item.move":
          return dispatchDriveMutation(deps, action, params, context, async () => {
            const item = await deps.accountService.moveDriveItem(
              requireString(params, "itemId"),
              requireNullableString(params, "parentId"),
            )
            return { ok: true, data: item }
          })
        case "app.drive.item.delete":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.deleteDriveItem(requireString(params, "itemId")),
          }))
        case "app.drive.item_preview.get":
          return dispatchDriveRead(deps, action, params, context, async () => {
            const childrenOffset = optionalNumber(params.childrenOffset)
            const childrenLimit = optionalNumber(params.childrenLimit)
            return {
              ok: true,
              data: await deps.accountService.getDriveItemPreview({
                itemId: requireString(params, "itemId"),
                surface: optionalDrivePreviewSurface(params.surface) ?? "standalone",
                ...(childrenOffset === undefined ? {} : { childrenOffset }),
                ...(childrenLimit === undefined ? {} : { childrenLimit }),
              }),
            }
          })
        case "app.drive.file_content.inspect":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.inspectDriveFileContent(requireString(params, "itemId")),
          }))
        case "app.drive.file_content.read_chunk":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.readDriveFileContentChunk({
              itemId: requireString(params, "itemId"),
              versionId: requireString(params, "versionId"),
              cursor: optionalString(params.cursor),
              start: optionalDriveReadStart(params.start),
              anchorByte: optionalNumber(params.anchorByte),
            }),
          }))
        case "app.drive.file_content.patch":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.patchDriveFileContent({
              itemId: requireString(params, "itemId"),
              baseVersionId: requireString(params, "baseVersionId"),
              idempotencyKey: requireString(params, "idempotencyKey"),
              operations: requireDrivePatchOperations(params.operations),
            }),
          }))
        case "app.drive.file_download.create":
          return dispatchDriveMutation(deps, action, params, context, async () => {
            const itemId = requireString(params, "itemId")
            const outputPath = requireAbsoluteOutputPath(params)
            await authorizeFileWrite(deps, action, itemId, outputPath, context)
            return {
              ok: true,
              data: await deps.accountService.downloadDriveFile({ itemId, outputPath }),
            }
          })
        case "app.drive.file_version.list":
          return dispatchDriveRead(deps, action, params, context, async () => {
            if (params.target !== undefined) {
              if (params.itemId !== undefined) {
                throw new Error("Provide either 'target' or 'itemId', not both")
              }
              if (!deps.accountService.listDriveDocumentVersions) {
                throw new Error("Drive document version listing is unavailable")
              }
              const target = parseDriveDocumentTarget(params.target)
              const listInput = parseDriveVersionListInput(params)
              const versions = await deps.accountService.listDriveDocumentVersions({
                target,
                ...listInput,
              })
              return { ok: true, data: versions, total: versions.total }
            }
            const itemId = requireString(params, "itemId")
            const versions = await deps.accountService.listDriveFileVersions(itemId, parseDriveVersionListInput(params))
            return { ok: true, data: versions, total: versions.total }
          })
        case "app.drive.file_change_diff.get":
          return dispatchDriveRead(deps, action, params, context, async () => {
            if (!deps.accountService.getDriveFileChangeDiff) {
              throw new Error("Drive change diff service is unavailable")
            }
            const diff = await deps.accountService.getDriveFileChangeDiff(parseDriveFileChangeDiffInput(params))
            return { ok: true, data: diff }
          })
        case "app.drive.file_version_download.create":
          return dispatchDriveMutation(deps, action, params, context, async () => {
            const itemId = requireString(params, "itemId")
            const versionId = requireString(params, "versionId")
            const outputPath = requireAbsoluteOutputPath(params)
            await authorizeFileWrite(deps, action, itemId, outputPath, context)
            return {
              ok: true,
              data: await deps.accountService.downloadDriveFileVersion({ itemId, versionId, outputPath }),
            }
          })
        case "app.drive.file_version.restore":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.restoreDriveFileVersion(
              requireString(params, "itemId"),
              requireString(params, "versionId"),
            ),
          }))
        case "app.drive.file_version.delete":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.deleteDriveFileVersion(
              requireString(params, "itemId"),
              requireString(params, "versionId"),
            ),
          }))
        case "app.drive.link.resolve":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.resolveDriveLink(parseDriveLinkResolveInput(params)),
          }))
        case "app.drive.link.list":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.listDriveLink(parseDriveLinkListInput(params)),
          }))
        case "app.drive.link.read_text":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.readDriveLinkText(parseDriveLinkReadTextInput(params)),
          }))
        case "app.drive.link.annotation.thread.list":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.listDriveLinkAnnotationThreads(parseDriveLinkAnnotationBaseInput(params)),
          }))
        case "app.drive.link.annotation.thread.create":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.createDriveLinkAnnotationThread(parseDriveLinkAnnotationThreadCreateInput(params)),
          }))
        case "app.drive.link.annotation.comment.create":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.createDriveLinkAnnotationComment(parseDriveLinkAnnotationCommentCreateInput(params)),
          }))
        case "app.drive.link.annotation.comment.update":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.updateDriveLinkAnnotationComment(parseDriveLinkAnnotationCommentUpdateInput(params)),
          }))
        case "app.drive.link.annotation.comment.delete":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.deleteDriveLinkAnnotationComment(parseDriveLinkAnnotationCommentDeleteInput(params)),
          }))
        case "app.drive.link.annotation.thread.status.update":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.updateDriveLinkAnnotationThreadStatus(parseDriveLinkAnnotationThreadStatusUpdateInput(params)),
          }))
        case "app.drive.link.annotation.thread.delete":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.deleteDriveLinkAnnotationThread(parseDriveLinkAnnotationThreadDeleteInput(params)),
          }))
        case "app.drive.annotation.thread.list":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.listOwnerDriveAnnotationThreads(requireString(params, "itemId")),
          }))
        case "app.drive.annotation.thread.create":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.createOwnerDriveAnnotationThread(parseOwnerAnnotationThreadCreateInput(params)),
          }))
        case "app.drive.annotation.comment.create":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.createOwnerDriveAnnotationComment(parseOwnerAnnotationCommentCreateInput(params)),
          }))
        case "app.drive.annotation.comment.update":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.updateOwnerDriveAnnotationComment(parseOwnerAnnotationCommentUpdateInput(params)),
          }))
        case "app.drive.annotation.comment.delete":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.deleteOwnerDriveAnnotationComment(parseOwnerAnnotationCommentDeleteInput(params)),
          }))
        case "app.drive.annotation.thread.status.update":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.updateOwnerDriveAnnotationThreadStatus(parseOwnerAnnotationThreadStatusUpdateInput(params)),
          }))
        case "app.drive.annotation.thread.delete":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.deleteOwnerDriveAnnotationThread(parseOwnerAnnotationThreadDeleteInput(params)),
          }))
        case "app.drive.message.list":
          return dispatchDriveRead(deps, action, params, context, async () => ({ ok: true, data: await deps.accountService.listDriveMessages({ target: parseDriveMessageTarget(params.target) }) }))
        case "app.drive.message.create":
          return dispatchDriveMutation(deps, action, params, context, async () => ({ ok: true, data: await deps.accountService.createDriveMessage({ target: parseDriveMessageTarget(params.target), body: requireString(params, "body") }) }))
        case "app.drive.message.update":
          return dispatchDriveMutation(deps, action, params, context, async () => ({ ok: true, data: await deps.accountService.updateDriveMessage({ target: parseDriveMessageTarget(params.target), messageId: requireString(params, "messageId"), body: requireString(params, "body") }) }))
        case "app.drive.message.delete":
          return dispatchDriveMutation(deps, action, params, context, async () => ({ ok: true, data: await deps.accountService.deleteDriveMessage({ target: parseDriveMessageTarget(params.target), messageId: requireString(params, "messageId") }) }))
        case "app.drive.message.comment.create":
          return dispatchDriveMutation(deps, action, params, context, async () => ({ ok: true, data: await deps.accountService.createDriveMessageComment({ target: parseDriveMessageTarget(params.target), messageId: requireString(params, "messageId"), parentCommentId: optionalNullableString(params.parentCommentId), body: requireString(params, "body") }) }))
        case "app.drive.message.comment.update":
          return dispatchDriveMutation(deps, action, params, context, async () => ({ ok: true, data: await deps.accountService.updateDriveMessageComment({ target: parseDriveMessageTarget(params.target), commentId: requireString(params, "commentId"), body: requireString(params, "body") }) }))
        case "app.drive.message.comment.delete":
          return dispatchDriveMutation(deps, action, params, context, async () => ({ ok: true, data: await deps.accountService.deleteDriveMessageComment({ target: parseDriveMessageTarget(params.target), commentId: requireString(params, "commentId") }) }))
        case "app.drive.link.materialize":
          return dispatchDriveMutation(deps, action, params, context, async () => {
            const input = parseDriveLinkMaterializeInput(params)
            const cacheAudit = await authorizeDriveLinkMaterializeCacheWrite(deps, action, input, context)
            try {
              const data = await deps.accountService.materializeDriveLink(input)
              recordDriveLinkMaterializeCacheWrite(deps, cacheAudit, "allowed", {
                fileCount: data.files.length,
                skippedCount: data.skipped.length,
                warningCount: data.warnings.length,
              })
              return { ok: true, data }
            } catch (error) {
              recordDriveLinkMaterializeCacheWrite(deps, cacheAudit, "failed", {
                errorName: error instanceof Error ? error.name : typeof error,
                errorLength: String(error).length,
              })
              throw error
            }
          })
        case "app.drive.link.download_file":
          return dispatchDriveMutation(deps, action, params, context, async () => {
            const input = parseDriveLinkDownloadFileInput(params)
            if (input.outputPath) {
              await authorizeFileWrite(
                deps,
                action,
                await maskDriveBrowserUrlForAudit(input.url),
                input.outputPath,
                context,
              )
            }
            if (!input.outputPath) {
              const cacheAudit = await authorizeDriveLinkDownloadCacheWrite(deps, action, input, context)
              try {
                const data = await deps.accountService.downloadDriveLinkFile(input)
                recordDriveLinkDownloadCacheWrite(deps, cacheAudit, "allowed", {
                  localPath: data.localPath,
                  mimeType: data.mimeType,
                  size: data.size,
                })
                return { ok: true, data }
              } catch (error) {
                recordDriveLinkDownloadCacheWrite(deps, cacheAudit, "failed", {
                  errorName: error instanceof Error ? error.name : typeof error,
                  errorLength: String(error).length,
                })
                throw error
              }
            }
            return {
              ok: true,
              data: await deps.accountService.downloadDriveLinkFile(input),
            }
          })
        case "app.drive.folder_zip.create":
          return dispatchDriveMutation(deps, action, params, context, async () => {
            const itemId = requireString(params, "itemId")
            const outputPath = requireAbsoluteOutputPath(params)
            await authorizeFileWrite(deps, action, itemId, outputPath, context)
            return {
              ok: true,
              data: await deps.accountService.downloadDriveFolderZip({ itemId, outputPath }),
            }
          })
        case "app.drive.share.list":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: sanitizeDriveShareList(await deps.accountService.listDriveShares(parsePublicLinksPageInput(params))),
          }))
        case "app.drive.share.create":
          return dispatchDriveMutation(deps, action, params, context, async () => {
            const settings = hasDriveAccessSettingsInput(params)
              ? parseDriveAccessSettings(params)
              : undefined
            return {
              ok: true,
              data: await deps.accountService.shareDriveItem(
                requireString(params, "itemId"),
                settings,
              ),
            }
          })
        case "app.drive.share.disable":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.disableDriveShare(requireString(params, "shareId")),
          }))
        case "app.drive.site.create":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: sanitizeDriveSite(await deps.accountService.createDriveSite(parseDriveSiteCreateInput(params))),
          }))
        case "app.drive.site.list":
          return dispatchDriveRead(deps, action, params, context, async () => {
            const sites = sanitizeDriveSiteList(await deps.accountService.listDriveSites(parseDriveSiteListInput(params)))
            return { ok: true, data: sites, total: sites.total }
          })
        case "app.drive.site.update_access":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: sanitizeDriveSite(await deps.accountService.updateDriveSiteAccess(parseDriveSiteAccessUpdateInput(params))),
          }))
        case "app.drive.site.disable":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: sanitizeDriveSite(await deps.accountService.disableDriveSite(requireString(params, "siteId"))),
          }))
        case "app.drive.site.enable":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: sanitizeDriveSite(await deps.accountService.enableDriveSite(requireString(params, "siteId"))),
          }))
        case "app.drive.site.delete":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.deleteDriveSite(requireString(params, "siteId")),
          }))
        case "app.drive.site.republish":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: sanitizeDriveSite(await deps.accountService.republishDriveSite({
              siteId: requireString(params, "siteId"),
              entryPath: optionalNullableString(params.entryPath),
            })),
          }))
        case "app.drive.usage.get":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.getDriveUsage(),
          }))
        case "app.drive.stats.get":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.getDriveStats(),
          }))
        case "app.drive.item_tree.list":
          return dispatchDriveRead(deps, action, params, context, async () => {
            const input = parseDriveTreeListInput(params)
            const filters = parseDriveSearchFilters(input)
            const searching = Object.keys(filters).length > 0
            const tree = await deps.accountService.listDriveItemTree(searching ? { ...input, limit: input.limit ?? 20 } : input)
            if (!searching) return { ok: true, data: toDriveEnumerationPage(tree), total: tree.total }
            const items = await Promise.all(tree.items.map(async (item, index) => ({
              ...toDriveEnumerationItem(item) as Record<string, unknown>,
              resultNumber: (input.offset ?? 0) + index + 1,
              previewUrl: (await deps.accountService.getDriveItemPreviewUrl(item.id)).url,
            })))
            return { ok: true, data: { ...tree, items, search: { ...filters, parentId: input.parentId ?? null } }, total: tree.total }
          })
        case "app.drive.folder_path.ensure":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.ensureDriveFolderPath(parseFolderPathEnsureInput(params)),
          }))
        case "app.drive.reorganization.preview":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.previewDriveReorganization(parseReorganizationPreviewInput(params)),
          }))
        case "app.drive.reorganization.apply":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.applyDriveReorganization({ planId: requireString(params, "planId") }),
          }))
        case "app.drive.sync.snapshot.get":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: await requireDriveSyncService(deps).getSnapshot(),
          }))
        case "app.drive.sync.binding.preview":
          return dispatchDriveRead(deps, action, params, context, async () => {
            const prepared = await prepareDriveSyncBindingInput(deps, fileSystem, params, context, action)
            return {
              ok: true,
              data: await requireDriveSyncService(deps).previewBinding({
                ...prepared.input,
                remoteExists: prepared.remoteExists,
                directionHint: prepared.input.direction,
              }),
            }
          })
        case "app.drive.sync.binding.create":
          return dispatchDriveMutation(deps, action, params, context, async () => {
            const service = requireDriveSyncService(deps)
            const prepared = await prepareDriveSyncBindingInput(deps, fileSystem, params, context, action)
            const preview = await service.previewBinding({
              ...prepared.input,
              remoteExists: prepared.remoteExists,
              directionHint: prepared.input.direction,
            })
            if (preview.status === "blocked") {
              return {
                ok: false,
                error: preview.reason ?? "Drive sync binding preflight was blocked.",
                data: preview,
              }
            }
            return { ok: true, data: await service.createSafeBinding(prepared.input) }
          })
        case "app.drive.sync.binding.pause":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await requireDriveSyncService(deps).pauseBinding(requireString(params, "bindingId")),
          }))
        case "app.drive.sync.binding.resume":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await requireDriveSyncService(deps).resumeBinding(requireString(params, "bindingId")),
          }))
        case "app.drive.sync.binding.removal.preview":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true, data: await requireDriveSyncService(deps).previewRemoval({ id: requireString(params, "bindingId"), disposition: parseRemovalDisposition(params.disposition) }),
          }))
        case "app.drive.sync.binding.remove":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true, data: await requireDriveSyncService(deps).removeBinding(requireString(params, "bindingId"), {
              disposition: parseRemovalDisposition(params.disposition), confirmationToken: optionalString(params.confirmationToken) }),
          }))
        case "app.drive.sync.binding.exclude_rules.update":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await requireDriveSyncService(deps).updateExcludeRules({
              id: requireString(params, "bindingId"),
              defaults: requireStringList(params, "defaults"),
              importedGitignore: requireStringList(params, "importedGitignore"),
              user: requireStringList(params, "user"),
            }),
          }))
        case "app.drive.sync.binding.rescan":
          return dispatchDriveMutation(deps, action, params, context, async () => {
            const service = requireDriveSyncService(deps)
            const bindingId = requireString(params, "bindingId")
            await service.rescanBinding(bindingId)
            const binding = (await service.getSnapshot()).bindings.find((candidate) => candidate.id === bindingId)
            if (!binding) throw new Error("Drive sync binding no longer exists.")
            return { ok: true, data: binding }
          })
        case "app.drive.sync.conflict.resolve":
          return dispatchDriveMutation(deps, action, params, context, async () => {
            await requireDriveSyncService(deps).resolveConflict({
              conflictId: requireString(params, "conflictId"),
              action: requireDriveSyncConflictResolution(params.action),
            })
            return { ok: true, data: { resolved: true } }
          })
        case "app.drive.direct_link.upload":
          return dispatchDriveMutation(deps, action, params, context, () =>
            uploadPublicAsset(deps, fileSystem, params, context, action))
        case "app.drive.direct_link.list":
          return dispatchDriveRead(deps, action, params, context, async () => {
            const assets = await deps.accountService.listDrivePublicAssets(parsePublicLinksPageInput(params))
            return { ok: true, data: assets, total: assets.total }
          })
        case "app.drive.direct_link.get":
          return dispatchDriveRead(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.getDrivePublicAsset(requireString(params, "assetId")),
          }))
        case "app.drive.direct_link.update":
          return dispatchDriveMutation(deps, action, params, context, () =>
            replacePublicAsset(deps, fileSystem, params, context, action))
        case "app.drive.direct_link.rename":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.renameDrivePublicAsset(
              requireString(params, "assetId"),
              requireString(params, "name"),
            ),
          }))
        case "app.drive.direct_link.delete":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.trashDrivePublicAsset(requireString(params, "assetId")),
          }))
        case "app.drive.direct_link.restore":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.restoreDrivePublicAsset(requireString(params, "assetId")),
          }))
        case "app.drive.trash.list":
          return dispatchDriveRead(deps, action, params, context, async () => {
            const trash = await deps.accountService.listDriveTrash(parsePublicLinksPageInput(params))
            return { ok: true, data: trash, total: trash.total }
          })
        case "app.drive.trash.delete":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.deleteDriveTrashItem(requireString(params, "itemId")),
          }))
        case "app.drive.item.restore":
          return dispatchDriveMutation(deps, action, params, context, async () => ({
            ok: true,
            data: await deps.accountService.restoreDriveTrashItem(parseDriveTrashRestoreInput(params)),
          }))
        default:
          throw new Error(`Unknown drive action: ${action}`)
      }
    },
  }
}

function describeUnbasedOverwrite(target: DriveUploadOverwriteTargetDto): string {
  return `"${target.name}" already exists in the target folder (itemId: ${target.itemId}). For a local text edit, inspect it with app_drive_file_content_inspect and submit app_drive_file_content_patch using that versionId. Pass expectedVersionId to app_drive_file_upload only when full replacement bytes were produced from that exact version.`
}

async function uploadFile(
  deps: DriveCapabilityDispatcherDeps,
  fileSystem: FileSystemPort,
  fetchImpl: typeof fetch,
  params: Record<string, unknown>,
  context: DispatchContext,
): Promise<DispatchResult> {
  const filePath = requireLocalPath(params, "filePath")
  await authorizeFileRead(deps, filePath, context, "app.drive.file.upload")
  const fileStat = await requireLocalUploadFile(fileSystem, filePath)

  const expectedVersionId = optionalString(params.expectedVersionId)
  const prepared = await deps.accountService.prepareDriveUpload({
    parentId: optionalNullableString(params.parentId),
    name: optionalString(params.name) ?? path.basename(filePath),
    size: String(fileStat.size),
    mimeType: optionalString(params.mimeType) ?? null,
    ...(expectedVersionId ? { expectedVersionId } : {}),
  })
  // Replacing a document without saying which version the bytes came from is how
  // an agent silently drops content someone saved in the meantime. Refuse before
  // any byte is uploaded and point at the read-then-write path instead.
  if (!expectedVersionId && prepared.overwrite?.documentText) {
    await deps.accountService.cancelDriveUpload(prepared.sessionId).catch(() => undefined)
    throw new Error(describeUnbasedOverwrite(prepared.overwrite))
  }

  try {
    await putPreparedUploadFromPath(fetchImpl, fileSystem, prepared.upload, filePath, fileStat.size)
    const item = await completeDriveUploadWithRetry(deps.accountService, prepared.sessionId)
    return { ok: true, data: item }
  } catch (error) {
    await deps.accountService.cancelDriveUpload(prepared.sessionId).catch(() => undefined)
    throw error
  }
}

async function uploadFolder(
  deps: DriveCapabilityDispatcherDeps,
  fileSystem: FileSystemPort,
  fetchImpl: typeof fetch,
  params: Record<string, unknown>,
  context: DispatchContext,
): Promise<DispatchResult> {
  const folderPath = requireLocalPath(params, "folderPath")
  await authorizeFileRead(deps, folderPath, context, "app.drive.folder.upload")
  const folderStat = await fileSystem.lstat(folderPath)
  if (folderStat.isSymbolicLink()) throw new Error("Folder upload does not support symbolic links.")
  if (!folderStat.isDirectory()) throw new Error("folderPath must point to a directory.")

  const entries = await listLocalFolderEntries(fileSystem, folderPath)
  if (entries.files.length === 0 && entries.directories.length === 0) {
    const prepared = await deps.accountService.prepareDriveFolderUpload({
      parentId: optionalNullableString(params.parentId),
      folderName: optionalString(params.folderName) ?? path.basename(folderPath),
      files: [],
    })
    return {
      ok: true,
      data: {
        root: prepared.root,
        rootCreated: prepared.rootCreated,
        completed: 0,
        failed: 0,
        uploadedFiles: [],
        createdDirectories: [],
        failures: [],
        cleanupRootDeleted: false,
        cleanupRootDeleteFailed: false,
      },
    }
  }

  const prepared = await deps.accountService.prepareDriveFolderUpload({
    parentId: optionalNullableString(params.parentId),
    folderName: optionalString(params.folderName) ?? path.basename(folderPath),
    ...(entries.directories.length > 0 ? { directories: entries.directories } : {}),
    files: entries.files.map((entry) => ({
      relativePath: entry.relativePath,
      size: entry.size,
      mimeType: null,
    })),
  })
  const preparedByPath = new Map(prepared.entries.map((entry) => [entry.relativePath, entry]))
  const uploadedFiles: Array<{ readonly relativePath: string; readonly item: DriveItemDto }> = []
  const failures: Array<{ readonly relativePath: string; readonly error: string }> = []
  let completed = 0
  let cleanupRootDeleted = false
  let cleanupRootDeleteFailed = false

  for (const entry of entries.files) {
    const preparedEntry = preparedByPath.get(entry.relativePath)
    if (!preparedEntry) {
      failures.push({ relativePath: entry.relativePath, error: "Missing upload session." })
      continue
    }
    try {
      await putPreparedUploadFromPath(fetchImpl, fileSystem, preparedEntry.upload, entry.absolutePath, entry.sizeBytes)
      const item = await completeDriveUploadWithRetry(deps.accountService, preparedEntry.sessionId)
      uploadedFiles.push({ relativePath: entry.relativePath, item })
      completed += 1
    } catch (error) {
      await deps.accountService.cancelDriveUpload(preparedEntry.sessionId).catch(() => undefined)
      failures.push({ relativePath: entry.relativePath, error: error instanceof Error ? error.message : "Upload failed." })
    }
  }

  if (prepared.rootCreated && completed === 0 && failures.length > 0) {
    try {
      await deps.accountService.deleteDriveItem(prepared.root.id)
      cleanupRootDeleted = true
    } catch {
      cleanupRootDeleteFailed = true
    }
  }

  const data = {
    root: prepared.root,
    rootCreated: prepared.rootCreated,
    completed,
    failed: failures.length,
    uploadedFiles,
    createdDirectories: entries.directories,
    failures,
    cleanupRootDeleted,
    cleanupRootDeleteFailed,
  }
  if (failures.length > 0) {
    return {
      ok: false,
      error: "Folder upload completed with failed files.",
      code: "DRIVE_FOLDER_UPLOAD_PARTIAL_FAILURE",
      errors: failures,
      data,
    }
  }

  return {
    ok: true,
    data,
  }
}

async function completeDriveUploadWithRetry(
  accountService: Pick<DriveAccountServicePort, "completeDriveUpload">,
  sessionId: string,
): Promise<DriveItemDto> {
  try {
    return await accountService.completeDriveUpload(sessionId)
  } catch (firstError) {
    try {
      return await accountService.completeDriveUpload(sessionId)
    } catch {
      throw firstError
    }
  }
}

async function uploadPublicAsset(
  deps: DriveCapabilityDispatcherDeps,
  fileSystem: FileSystemPort,
  params: Record<string, unknown>,
  context: DispatchContext,
  action: string,
): Promise<DispatchResult> {
  const filePath = requireLocalPath(params, "filePath")
  const name = optionalString(params.name) ?? path.basename(filePath)
  await authorizeFileRead(deps, filePath, context, action)
  await requireLocalUploadFile(fileSystem, filePath)
  const mimeType = await resolvePublicAssetAllowedMimeType(path.basename(filePath), optionalString(params.mimeType))
  if (!mimeType.ok) return { ok: false, error: mimeType.error }
  const result = await deps.accountService.uploadDrivePublicAssets({
    files: [{
      path: filePath,
      name,
      mimeType: mimeType.value,
    }],
  })
  const first = result.results[0]
  if (!first) {
    return { ok: false, error: "Public asset upload did not return a result.", data: result }
  }
  if (first.status === "rejected") {
    return { ok: false, error: first.message, data: first }
  }
  return { ok: true, data: first.asset }
}

async function replacePublicAsset(
  deps: DriveCapabilityDispatcherDeps,
  fileSystem: FileSystemPort,
  params: Record<string, unknown>,
  context: DispatchContext,
  action: string,
): Promise<DispatchResult> {
  const assetId = requireString(params, "assetId")
  const filePath = requireLocalPath(params, "filePath")
  const name = optionalString(params.name) ?? path.basename(filePath)
  await authorizeFileRead(deps, filePath, context, action)
  await requireLocalUploadFile(fileSystem, filePath)
  const mimeType = await resolvePublicAssetAllowedMimeType(path.basename(filePath), optionalString(params.mimeType))
  if (!mimeType.ok) return { ok: false, error: mimeType.error }
  return {
    ok: true,
    data: await deps.accountService.replaceDrivePublicAssetFile({
      assetId,
      path: filePath,
      name,
      mimeType: mimeType.value,
    }),
  }
}

async function requireLocalUploadFile(fileSystem: FileSystemPort, filePath: string) {
  const fileStat = await fileSystem.lstat(filePath)
  if (fileStat.isSymbolicLink()) throw new Error("File upload does not support symbolic links.")
  if (!fileStat.isFile()) throw new Error("filePath must point to a file.")
  return fileStat
}

async function resolvePublicAssetMimeType(name: string, mimeType?: string): Promise<string | null> {
  if (mimeType) return mimeType.trim().toLowerCase()
  const { inferDrivePublicAssetMimeType } = await import("@synapse/shared")
  return inferDrivePublicAssetMimeType(name)
}

async function resolvePublicAssetAllowedMimeType(name: string, mimeType?: string): Promise<
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: string }
> {
  const shared = await import("@synapse/shared")
  const resolved = await resolvePublicAssetMimeType(name, mimeType)
  const supportedMimeTypes = new Set<string>(Object.values(shared.DRIVE_PUBLIC_ASSET_MIME_BY_EXTENSION))
  if (!resolved || !supportedMimeTypes.has(resolved)) {
    return { ok: false, error: shared.DRIVE_PUBLIC_ASSET_UNSUPPORTED_FORMAT_MESSAGE }
  }
  return { ok: true, value: resolved }
}

async function putPreparedUpload(
  fetchImpl: typeof fetch,
  upload: DriveUploadPrepareResult["upload"],
  body: RequestInit["body"],
  sizeBytes: number,
): Promise<void> {
  const init: RequestInit & { duplex: "half" } = {
    method: upload.method,
    headers: withContentLengthHeader(upload.headers, sizeBytes),
    body,
    duplex: "half",
  }
  const response = await fetchImpl(upload.url, init)
  if (!response.ok) throw new Error("Drive upload failed.")
}

async function putPreparedUploadFromPath(
  fetchImpl: typeof fetch,
  fileSystem: FileSystemPort,
  upload: DriveUploadPrepareResult["upload"],
  filePath: string,
  sizeBytes: number,
): Promise<void> {
  const stream = fileSystem.createReadStream(filePath)
  try {
    await putPreparedUpload(fetchImpl, upload, stream as unknown as RequestInit["body"], sizeBytes)
  } finally {
    stream.destroy()
  }
}

async function listLocalFolderEntries(fileSystem: FileSystemPort, rootPath: string): Promise<LocalFolderEntries> {
  const files: LocalFileEntry[] = []
  const directories: Array<{ readonly relativePath: string }> = []

  async function walk(directoryPath: string, relativePrefix: string, depth: number): Promise<void> {
    if (depth > DRIVE_LOCAL_UPLOAD_MAX_FOLDER_DEPTH) {
      throw createDriveLocalUploadTooDeepError()
    }

    const entries = await fileSystem.readdir(directoryPath, { withFileTypes: true })
    for (const entry of entries) {
      const absolutePath = path.join(directoryPath, entry.name)
      const relativePath = relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name
      const entryStat = await fileSystem.lstat(absolutePath)
      if (entryStat.isSymbolicLink()) throw new Error("Folder upload does not support symbolic links.")
      if (entryStat.isDirectory()) {
        if (directories.length >= DRIVE_LOCAL_UPLOAD_MAX_DIRECTORIES) {
          throw createDriveLocalUploadTooManyDirectoriesError()
        }

        directories.push({ relativePath })
        await walk(absolutePath, relativePath, depth + 1)
      } else if (entryStat.isFile()) {
        if (files.length >= DRIVE_LOCAL_UPLOAD_MAX_FILES) {
          throw createDriveLocalUploadTooManyFilesError()
        }

        files.push({ absolutePath, relativePath, size: String(entryStat.size), sizeBytes: entryStat.size })
      }
    }
  }

  await walk(rootPath, "", 0)
  return { files, directories }
}

async function dispatchDriveRead(
  deps: DriveCapabilityDispatcherDeps,
  action: string,
  params: Record<string, unknown>,
  context: DispatchContext,
  operation: () => Promise<DispatchResult>,
): Promise<DispatchResult> {
  const security = driveMutationSecurity(deps, action, params, context)
  await authorizeDriveMutation(deps, security)
  try {
    const result = await operation()
    deps.auditSink?.record({
      action: "network.connect",
      actor: security.actor,
      resource: security.resource,
      outcome: driveResultAuditOutcome(result),
      metadata: {
        ...security.metadata,
        ...driveReadResultCorrelation(result),
      },
    })
    return result
  } catch (error) {
    deps.auditSink?.record({
      action: "network.connect",
      actor: security.actor,
      resource: security.resource,
      outcome: "failed",
      metadata: {
        ...security.metadata,
        errorName: error instanceof Error ? error.name : typeof error,
        errorLength: String(error).length,
      },
    })
    throw error
  }
}

async function dispatchDriveMutation(
  deps: DriveCapabilityDispatcherDeps,
  action: string,
  params: Record<string, unknown>,
  context: DispatchContext,
  operation: () => Promise<DispatchResult>,
): Promise<DispatchResult> {
  const security = driveMutationSecurity(deps, action, params, context)
  await authorizeDriveMutation(deps, security)
  try {
    const result = await operation()
    deps.auditSink?.record({
      action: "network.connect",
      actor: security.actor,
      resource: security.resource,
      outcome: driveResultAuditOutcome(result),
      metadata: {
        ...security.metadata,
        ...driveResultCorrelation(result),
      },
    })
    return result
  } catch (error) {
    deps.auditSink?.record({
      action: "network.connect",
      actor: security.actor,
      resource: security.resource,
      outcome: "failed",
      metadata: {
        ...security.metadata,
        errorName: error instanceof Error ? error.name : typeof error,
        errorLength: String(error).length,
      },
    })
    throw error
  }
}

function driveMutationSecurity(
  deps: DriveCapabilityDispatcherDeps,
  action: string,
  params: Record<string, unknown>,
  context: DispatchContext,
): DriveMutationSecurity {
  const correlation = driveParamCorrelation(params)
  const target = typeof correlation.itemId === "string"
    ? correlation.itemId
    : typeof correlation.assetId === "string"
      ? correlation.assetId
    : typeof correlation.shareId === "string"
      ? correlation.shareId
      : action
  return {
    actor: context.actor ?? deps.actor ?? DEFAULT_ACTOR,
    resource: `synapse-drive:${target}`,
    metadata: {
      source: context.source ?? "api",
      driveAction: action,
      ...correlation,
    },
  }
}

function driveParamCorrelation(params: Record<string, unknown>): Record<string, unknown> {
  const metadata: Record<string, unknown> = {}
  for (const key of ["itemId", "assetId", "versionId", "shareId", "siteId", "sourceFolderItemId", "parentId", "targetParentId", "bindingId", "conflictId", "threadId", "commentId", "direction", "name", "folderName", "passwordEnabled", "accessMode", "expiresIn", "planId"]) {
    const value = params[key]
    if (typeof value === "string" || typeof value === "boolean" || value === null) {
      metadata[key] = key === "shareId" && typeof value === "string"
        ? driveShareIdForAudit(value)
        : value
    }
  }
  return metadata
}

function driveShareIdForAudit(value: string): string {
  return /^shr_[A-Za-z0-9_-]+$/.test(value) ? "public-share:[redacted]" : value
}

function driveReadResultCorrelation(result: DispatchResult): Record<string, unknown> {
  const metadata: Record<string, unknown> = {}
  const total = (result as { readonly total?: unknown }).total
  if (typeof total === "number") metadata.total = total
  const data = result.data
  if (!data || typeof data !== "object" || Array.isArray(data)) return metadata
  const record = data as Record<string, unknown>
  for (const key of ["usedBytes", "reservedBytes", "quotaBytes"]) {
    const value = record[key]
    if (typeof value === "string" || typeof value === "number") metadata[key] = value
  }
  return metadata
}

function driveResultAuditOutcome(result: DispatchResult): "allowed" | "failed" {
  if (!result.ok) return "failed"
  const data = result.data
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const failed = (data as Record<string, unknown>).failed
    if (typeof failed === "number" && failed > 0) return "failed"
  }
  return "allowed"
}

function driveResultCorrelation(result: DispatchResult): Record<string, unknown> {
  const metadata: Record<string, unknown> = {}
  if (!result.ok) {
    if (result.error) metadata.error = result.error
  }
  const data = result.data
  if (!data || typeof data !== "object" || Array.isArray(data)) return metadata
  const record = data as Record<string, unknown>
  if (typeof record.itemId === "string") metadata.itemId = record.itemId
  if (typeof record.driveItemId === "string") metadata.driveItemId = record.driveItemId
  if (typeof record.id === "string" && typeof record.driveItemId === "string") metadata.bindingId = record.id
  if (typeof record.assetId === "string") metadata.assetId = record.assetId
  if (typeof record.siteId === "string") metadata.siteId = record.siteId
  if (typeof record.shareId === "string" && typeof record.id === "string") metadata.shareRecordId = record.id
  if (typeof record.id === "string" && !metadata.itemId && !metadata.shareRecordId && !metadata.bindingId) metadata.itemId = record.id
  if (typeof record.completed === "number") metadata.completed = record.completed
  if (typeof record.failed === "number") metadata.failed = record.failed
  if (typeof record.rootCreated === "boolean") metadata.rootCreated = record.rootCreated
  if (typeof record.cleanupRootDeleted === "boolean") metadata.cleanupRootDeleted = record.cleanupRootDeleted
  if (typeof record.cleanupRootDeleteFailed === "boolean") metadata.cleanupRootDeleteFailed = record.cleanupRootDeleteFailed
  if (typeof record.movedCount === "number") metadata.movedCount = record.movedCount
  if (typeof record.skippedCount === "number") metadata.skippedCount = record.skippedCount
  const moves = driveReorganizationMoveCorrelation(record.moves)
  if (moves.length > 0) metadata.moves = moves
  if (typeof record.moveDetailsTruncated === "boolean") metadata.moveDetailsTruncated = record.moveDetailsTruncated
  if (record.root && typeof record.root === "object" && !Array.isArray(record.root)) {
    const rootId = (record.root as Record<string, unknown>).id
    if (typeof rootId === "string") metadata.rootItemId = rootId
  }
  return metadata
}

function driveReorganizationMoveCorrelation(value: unknown): Array<{
  readonly itemId: string
  readonly fromParentId: string | null
  readonly targetParentId: string | null
}> {
  if (!Array.isArray(value)) return []
  const moves: Array<{ readonly itemId: string; readonly fromParentId: string | null; readonly targetParentId: string | null }> = []
  for (const move of value) {
    if (!move || typeof move !== "object" || Array.isArray(move)) continue
    const record = move as Record<string, unknown>
    if (typeof record.itemId !== "string") continue
    const fromParentId = record.fromParentId
    const targetParentId = record.targetParentId
    if (!(typeof fromParentId === "string" || fromParentId === null)) continue
    if (!(typeof targetParentId === "string" || targetParentId === null)) continue
    moves.push({ itemId: record.itemId, fromParentId, targetParentId })
  }
  return moves
}

function sanitizeDriveShareList(page: DriveShareListPageDto): DriveShareListPageDto {
  return {
    ...page,
    items: page.items.map((item) => ({
      ...item,
      urlWithPassword: item.url,
      password: null,
    })),
  }
}

function sanitizeDriveSiteList(page: DriveSiteListPageDto): DriveSiteListPageDto {
  return {
    ...page,
    items: page.items.map(sanitizeDriveSite),
  }
}

function sanitizeDriveSite(site: DriveSiteDto): DriveSiteDto {
  return {
    ...site,
    urlWithPassword: site.url,
    password: null,
  }
}

async function authorizeDriveMutation(
  deps: DriveCapabilityDispatcherDeps,
  security: DriveMutationSecurity,
): Promise<void> {
  const permission = await checkCapabilityPermission({
    permissionGuard: deps.permissionGuard,
    auditSink: deps.auditSink,
    action: "network.connect",
    actor: security.actor,
    resource: "synapse-drive",
    context: security.metadata,
  })
  if (permission && !permission.allowed) {
    deps.auditSink?.record({
      action: "network.connect",
      actor: security.actor,
      resource: "synapse-drive",
      outcome: "denied",
      metadata: { ...security.metadata, reason: permission.reason, policyId: permission.policyId },
    })
    throw new Error(permission.reason)
  }
}

async function authorizeFileRead(
  deps: DriveCapabilityDispatcherDeps,
  filePath: string,
  context: DispatchContext,
  action = "drive.upload",
): Promise<void> {
  if (!path.isAbsolute(filePath)) {
    throw new Error("Local upload path must be absolute.")
  }
  const actor = context.actor ?? deps.actor ?? DEFAULT_ACTOR
  const metadata = { source: context.source ?? "api", driveAction: action }
  const permission = await checkCapabilityPermission({
    permissionGuard: deps.permissionGuard,
    auditSink: deps.auditSink,
    action: "fs.read.outside-userdata",
    actor,
    resource: filePath,
    context: metadata,
  })
  if (permission && !permission.allowed) {
    deps.auditSink?.record({
      action: "fs.read.outside-userdata",
      actor,
      resource: filePath,
      outcome: "denied",
      metadata: { ...metadata, reason: permission.reason, policyId: permission.policyId },
    })
    throw new Error(permission.reason)
  }
  deps.auditSink?.record({
    action: "fs.read.outside-userdata",
    actor,
    resource: filePath,
    outcome: "allowed",
    metadata,
  })
}

async function authorizeFileWrite(
  deps: DriveCapabilityDispatcherDeps,
  action: string,
  itemId: string,
  outputPath: string,
  context: DispatchContext,
): Promise<void> {
  const actor = context.actor ?? deps.actor ?? DEFAULT_ACTOR
  const metadata = {
    source: context.source ?? "api",
    driveAction: action,
    itemId,
  }
  const permission = await checkCapabilityPermission({
    permissionGuard: deps.permissionGuard,
    auditSink: deps.auditSink,
    action: "fs.write.outside-userdata",
    actor,
    resource: outputPath,
    context: metadata,
  })
  if (permission && !permission.allowed) {
    deps.auditSink?.record({
      action: "fs.write.outside-userdata",
      actor,
      resource: outputPath,
      outcome: "denied",
      metadata: { ...metadata, reason: permission.reason, policyId: permission.policyId },
    })
    throw new Error(permission.reason)
  }
  deps.auditSink?.record({
    action: "fs.write.outside-userdata",
    actor,
    resource: outputPath,
    outcome: "allowed",
    metadata,
  })
}

type DriveLinkMaterializeCacheAudit = {
  readonly actor: ActorIdentity
  readonly resource: string
  readonly metadata: Record<string, unknown>
}

async function authorizeDriveLinkMaterializeCacheWrite(
  deps: DriveCapabilityDispatcherDeps,
  action: string,
  input: DriveLinkMaterializeInput,
  context: DispatchContext,
): Promise<DriveLinkMaterializeCacheAudit> {
  const actor = context.actor ?? deps.actor ?? DEFAULT_ACTOR
  const resource = "synapse-drive:link-intake-cache"
  const metadata = {
    source: context.source ?? "api",
    driveAction: action,
    url: await maskDriveBrowserUrlForAudit(input.url),
    scope: input.scope ?? "text",
  }
  const permission = await checkCapabilityPermission({
    permissionGuard: deps.permissionGuard,
    auditSink: deps.auditSink,
    action: "fs.write",
    actor,
    resource,
    context: metadata,
  })
  if (permission && !permission.allowed) {
    deps.auditSink?.record({
      action: "fs.write",
      actor,
      resource,
      outcome: "denied",
      metadata: { ...metadata, reason: permission.reason, policyId: permission.policyId },
    })
    throw new Error(permission.reason)
  }
  return { actor, resource, metadata }
}

function recordDriveLinkMaterializeCacheWrite(
  deps: DriveCapabilityDispatcherDeps,
  audit: DriveLinkMaterializeCacheAudit,
  outcome: "allowed" | "failed",
  metadata: Record<string, unknown>,
): void {
  deps.auditSink?.record({
    action: "fs.write",
    actor: audit.actor,
    resource: audit.resource,
    outcome,
    metadata: { ...audit.metadata, ...metadata },
  })
}

async function authorizeDriveLinkDownloadCacheWrite(
  deps: DriveCapabilityDispatcherDeps,
  action: string,
  input: DriveLinkDownloadFileInput,
  context: DispatchContext,
): Promise<DriveLinkMaterializeCacheAudit> {
  const actor = context.actor ?? deps.actor ?? DEFAULT_ACTOR
  const resource = "synapse-drive:link-intake-cache"
  const metadata = {
    source: context.source ?? "api",
    driveAction: action,
    url: await maskDriveBrowserUrlForAudit(input.url),
    path: input.path ?? null,
    itemId: input.itemId ?? null,
  }
  const permission = await checkCapabilityPermission({
    permissionGuard: deps.permissionGuard,
    auditSink: deps.auditSink,
    action: "fs.write",
    actor,
    resource,
    context: metadata,
  })
  if (permission && !permission.allowed) {
    deps.auditSink?.record({
      action: "fs.write",
      actor,
      resource,
      outcome: "denied",
      metadata: { ...metadata, reason: permission.reason, policyId: permission.policyId },
    })
    throw new Error(permission.reason)
  }
  return { actor, resource, metadata }
}

async function maskDriveBrowserUrlForAudit(value: string): Promise<string> {
  const { maskDriveBrowserUrl } = await sharedDrivePromise
  return maskDriveBrowserUrl(value)
}

function recordDriveLinkDownloadCacheWrite(
  deps: DriveCapabilityDispatcherDeps,
  audit: DriveLinkMaterializeCacheAudit,
  outcome: "allowed" | "failed",
  metadata: Record<string, unknown>,
): void {
  deps.auditSink?.record({
    action: "fs.write",
    actor: audit.actor,
    resource: typeof metadata.localPath === "string" ? metadata.localPath : audit.resource,
    outcome,
    metadata: { ...audit.metadata, ...metadata },
  })
}

function requireString(params: Record<string, unknown>, key: string): string {
  const value = params[key]
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Missing or invalid '${key}': expected non-empty string`)
  }
  return value.trim()
}

function requireAbsoluteOutputPath(params: Record<string, unknown>): string {
  const outputPath = requireLocalPath(params, "outputPath")
  if (!path.isAbsolute(outputPath)) {
    throw new Error("Missing or invalid 'outputPath': expected absolute local output path")
  }
  return outputPath
}

function requireLocalPath(params: Record<string, unknown>, key: string): string {
  const value = params[key]
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing or invalid '${key}': expected non-empty string`)
  }
  return value
}

function requireAbsoluteLocalPath(params: Record<string, unknown>, key: string): string {
  const localPath = requireLocalPath(params, key)
  if (!path.isAbsolute(localPath)) {
    throw new Error(`Missing or invalid '${key}': expected absolute local path`)
  }
  return localPath
}

function requireDriveSyncService(deps: DriveCapabilityDispatcherDeps): DriveSyncService {
  if (!deps.driveSyncService) throw new Error("Drive sync service is unavailable.")
  return deps.driveSyncService
}

async function prepareDriveSyncBindingInput(
  deps: DriveCapabilityDispatcherDeps,
  fileSystem: FileSystemPort,
  params: Record<string, unknown>,
  context: DispatchContext,
  action: string,
): Promise<{ readonly input: DriveSyncCreateSafeBindingInput; readonly remoteExists: boolean }> {
  const localPath = requireAbsoluteLocalPath(params, "localPath")
  const direction = requireDriveSyncDirection(params.direction)
  const excludeRules = optionalStringList(params.excludeRules, "excludeRules")
  const useDefaultExcludes = optionalBooleanValue(params.useDefaultExcludes, "useDefaultExcludes")
  const importGitignore = optionalBooleanValue(params.importGitignore, "importGitignore")
  const authority = optionalString(params.authority)
  if (authority && authority !== "local" && authority !== "remote") throw new Error("authority must be local or remote.")
  const replaceBindingId = optionalString(params.replaceBindingId)
  if ((authority || replaceBindingId) && direction !== "bind_existing") throw new Error("authority and replacement require bind_existing.")
  if (replaceBindingId && !authority) throw new Error("Replacing a binding requires an explicit authority.")
  const ruleInput = {
    ...(authority ? { authority: authority as "local" | "remote" } : {}),
    ...(replaceBindingId ? { replaceBindingId } : {}),
    ...(optionalString(params.confirmationToken) ? { confirmationToken: optionalString(params.confirmationToken)! } : {}),
    ...(excludeRules === undefined ? {} : { excludeRules }),
    ...(useDefaultExcludes === undefined ? {} : { useDefaultExcludes }),
    ...(importGitignore === undefined ? {} : { importGitignore }),
  }

  if (direction === "local_to_remote") {
    if (params.driveItemId !== undefined && params.driveItemId !== null) {
      throw new Error("driveItemId must be omitted for local_to_remote sync.")
    }
    await authorizeFileRead(deps, localPath, context, action)
    const localStat = await fileSystem.lstat(localPath)
    const kind = localStat.isFile() ? "file" : localStat.isDirectory() ? "folder" : null
    if (!kind || localStat.isSymbolicLink()) {
      throw new Error("localPath must be a regular file or directory and cannot be a symbolic link.")
    }
    const driveItemName = optionalString(params.name) ?? path.basename(localPath)
    const targetParentId = optionalNullableString(params.targetParentId)
    return {
      remoteExists: false,
      input: {
        driveItemId: `pending-drive-sync:${randomUUID()}`,
        driveItemName,
        kind,
        drivePathHint: driveItemName,
        targetParentId,
        localPath,
        direction,
        ...ruleInput,
      },
    }
  }

  if (params.name !== undefined && params.name !== null) {
    throw new Error("name is supported only for local_to_remote sync.")
  }
  if (params.targetParentId !== undefined && params.targetParentId !== null) {
    throw new Error("targetParentId is supported only for local_to_remote sync.")
  }
  const driveItem = await deps.accountService.getDriveItem(requireString(params, "driveItemId"))
  return {
    remoteExists: true,
    input: {
      driveItemId: driveItem.id,
      driveItemName: driveItem.name,
      kind: driveItem.type,
      drivePathHint: driveItem.name,
      localPath,
      direction,
      ...ruleInput,
    },
  }
}

function requireDriveSyncDirection(value: unknown): DriveSyncInitialDirection {
  if (value === "local_to_remote" || value === "remote_to_local" || value === "bind_existing") return value
  throw new Error("Missing or invalid 'direction': expected local_to_remote, remote_to_local, or bind_existing.")
}

function requireDriveSyncConflictResolution(value: unknown): DriveSyncConflictResolutionAction {
  if (value === "keep_local" || value === "keep_remote" || value === "keep_both" || value === "confirm_delete" || value === "skip") return value
  throw new Error("Missing or invalid 'action': expected a Drive sync conflict resolution.")
}

function optionalBooleanValue(value: unknown, key: string): boolean | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "boolean") throw new Error(`Missing or invalid '${key}': expected boolean`)
  return value
}

function optionalStringList(value: unknown, key: string): string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw new Error(`Missing or invalid '${key}': expected string array`)
  return value.map((entry, index) => {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new Error(`Missing or invalid '${key}[${index}]': expected non-empty string`)
    }
    return entry
  })
}

function requireStringList(params: Record<string, unknown>, key: string): string[] {
  const value = optionalStringList(params[key], key)
  if (!value) throw new Error(`Missing or invalid '${key}': expected string array`)
  return value
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function parseDriveTrashRestoreInput(params: Record<string, unknown>): {
  readonly itemId: string
  readonly kind?: DriveTrashItemDto["kind"]
  readonly assetId?: string
} {
  const itemId = requireString(params, "itemId")
  const kind = optionalDriveTrashItemKind(params.kind)
  const assetId = optionalString(params.assetId)
  if (kind === "public_asset" && assetId === undefined) {
    throw new Error("Missing or invalid 'assetId': expected non-empty string for public_asset trash items")
  }
  return {
    itemId,
    ...(kind === undefined ? {} : { kind }),
    ...(assetId === undefined ? {} : { assetId }),
  }
}

function optionalDriveTrashItemKind(value: unknown): DriveTrashItemDto["kind"] | undefined {
  if (value === undefined || value === null) return undefined
  if (value === "normal" || value === "public_asset") return value
  throw new Error("Missing or invalid 'kind': expected normal or public_asset")
}

function optionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "boolean") throw new Error("Expected boolean parameter.")
  return value
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Expected non-negative number parameter.")
  return value
}

function optionalDrivePreviewSurface(value: unknown): "standalone" | "console" | undefined {
  if (value === undefined || value === null) return undefined
  if (value === "standalone" || value === "console") return value
  throw new Error("Expected surface to be standalone or console.")
}

function optionalDriveReadStart(value: unknown): "beginning" | "tail" | "around" | undefined {
  if (value === undefined || value === null) return undefined
  if (value === "beginning" || value === "tail" || value === "around") return value
  throw new Error("Expected start to be beginning, tail, or around.")
}

function requireDrivePatchOperations(value: unknown): DriveFileContentPatchInput["operations"] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10) throw new Error("operations must contain 1 to 10 entries.")
  let addedBytes = 0
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Invalid patch operation.")
    const operation = entry as Record<string, unknown>
    if (typeof operation.text !== "string") throw new Error("Patch operation text must be a string.")
    addedBytes += Buffer.byteLength(operation.text, "utf8")
    if (addedBytes > 64 * 1024) throw new Error("Patch added text exceeds 64 KiB.")
    if (operation.type === "append") return { type: "append", text: operation.text }
    if (operation.type !== "insert_before" && operation.type !== "insert_after" && operation.type !== "replace_exact") throw new Error("Invalid patch operation type.")
    if (!operation.target || typeof operation.target !== "object" || Array.isArray(operation.target)) throw new Error("Patch target is required.")
    const target = operation.target as Record<string, unknown>
    if (typeof target.exact !== "string" || target.exact.length === 0) throw new Error("Patch target exact text is required.")
    if (typeof target.prefix !== "undefined" && typeof target.prefix !== "string") throw new Error("Patch target prefix must be a string.")
    if (typeof target.suffix !== "undefined" && typeof target.suffix !== "string") throw new Error("Patch target suffix must be a string.")
    return { type: operation.type, target: { exact: target.exact, ...(target.prefix === undefined ? {} : { prefix: target.prefix as string }), ...(target.suffix === undefined ? {} : { suffix: target.suffix as string }) }, text: operation.text }
  })
}

function parsePublicLinksPageInput(params: Record<string, unknown>): DrivePublicLinksPageInput | undefined {
  const offset = optionalNumber(params.offset)
  const limit = optionalNumber(params.limit)
  const search = optionalString(params.search)
  if (offset === undefined && limit === undefined && search === undefined) return undefined
  return {
    ...(offset === undefined ? {} : { offset }),
    ...(limit === undefined ? {} : { limit }),
    ...(search === undefined ? {} : { search }),
  }
}

function parseDriveSiteCreateInput(params: Record<string, unknown>): DriveSiteCreateInput {
  const accessMode = optionalDriveSiteAccessMode(params.accessMode)
  const expiresIn = optionalDriveAccessExpiresIn(params.expiresIn)
  return {
    sourceFolderItemId: requireString(params, "sourceFolderItemId"),
    name: requireString(params, "name"),
    entryPath: optionalNullableString(params.entryPath),
    ...(accessMode === undefined ? {} : { accessMode }),
    password: optionalNullableString(params.password),
    ...(expiresIn === undefined ? {} : { expiresIn }),
  }
}

function parseDriveSiteListInput(params: Record<string, unknown>): DriveSiteListInput | undefined {
  const offset = optionalNumber(params.offset)
  const limit = optionalNumber(params.limit)
  const search = optionalString(params.search)
  const status = optionalDriveSiteStatus(params.status)
  if (offset === undefined && limit === undefined && search === undefined && status === undefined) return undefined
  return {
    ...(offset === undefined ? {} : { offset }),
    ...(limit === undefined ? {} : { limit }),
    ...(search === undefined ? {} : { search }),
    ...(status === undefined ? {} : { status }),
  }
}

function parseDriveSiteAccessUpdateInput(
  params: Record<string, unknown>,
): { readonly siteId: string } & DriveSiteAccessUpdateInput {
  const accessMode = requireDriveSiteAccessMode(params.accessMode)
  return {
    siteId: requireString(params, "siteId"),
    accessMode,
    password: optionalNullableString(params.password),
    expiresIn: requireDriveAccessExpiresIn(params.expiresIn),
  }
}

const DRIVE_VERSION_SOURCES: ReadonlySet<DriveFileVersionSource> = new Set([
  "upload",
  "online_edit",
  "collaboration",
  "restore",
])

function optionalDriveVersionSource(value: unknown): DriveFileVersionSource | undefined {
  const raw = optionalString(value)
  if (!raw) return undefined
  if (!DRIVE_VERSION_SOURCES.has(raw as DriveFileVersionSource)) {
    throw new Error("Invalid 'source': expected upload, online_edit, collaboration, or restore")
  }
  return raw as DriveFileVersionSource
}

function parseDriveVersionListInput(params: Record<string, unknown>): DriveFileVersionListInput | undefined {
  const offset = optionalNumber(params.offset)
  const limit = optionalNumber(params.limit)
  const source = optionalDriveVersionSource(params.source)
  const createdAfter = optionalString(params.createdAfter)
  const createdBefore = optionalString(params.createdBefore)
  if (
    offset === undefined &&
    limit === undefined &&
    source === undefined &&
    createdAfter === undefined &&
    createdBefore === undefined
  ) {
    return undefined
  }
  return {
    ...(offset === undefined ? {} : { offset }),
    ...(limit === undefined ? {} : { limit }),
    ...(source === undefined ? {} : { source }),
    ...(createdAfter === undefined ? {} : { createdAfter }),
    ...(createdBefore === undefined ? {} : { createdBefore }),
  }
}

function parseDriveDocumentTarget(value: unknown): DriveDocumentTarget {
  return parseDriveMessageTarget(value)
}

function parseDriveFileChangeDiffInput(params: Record<string, unknown>): DriveFileChangeDiffInput {
  const hasTarget = params.target !== undefined
  const itemId = optionalString(params.itemId)
  if (hasTarget && itemId) {
    throw new Error("Provide either 'target' or 'itemId', not both")
  }
  if (!hasTarget && !itemId) {
    throw new Error("Missing 'target' or 'itemId'")
  }
  const target = hasTarget ? parseDriveDocumentTarget(params.target) : undefined
  const versionId = optionalString(params.versionId)
  const baseVersionId = optionalString(params.baseVersionId)
  const targetVersionId = optionalString(params.targetVersionId)
  const recentCount = optionalNumber(params.recentCount)
  const source = optionalDriveVersionSource(params.source)
  const createdAfter = optionalString(params.createdAfter)
  const createdBefore = optionalString(params.createdBefore)
  const contextLines = optionalNumber(params.contextLines)
  const summaryOnly = typeof params.summaryOnly === "boolean" ? params.summaryOnly : undefined
  const hunkOffset = optionalNumber(params.hunkOffset)
  const hunkLimit = optionalNumber(params.hunkLimit)
  const maxBytes = optionalNumber(params.maxBytes)
  return {
    ...(target ? { target } : {}),
    ...(itemId ? { itemId } : {}),
    ...(versionId ? { versionId } : {}),
    ...(baseVersionId ? { baseVersionId } : {}),
    ...(targetVersionId ? { targetVersionId } : {}),
    ...(recentCount !== undefined ? { recentCount } : {}),
    ...(source ? { source } : {}),
    ...(createdAfter ? { createdAfter } : {}),
    ...(createdBefore ? { createdBefore } : {}),
    ...(contextLines !== undefined ? { contextLines } : {}),
    ...(summaryOnly !== undefined ? { summaryOnly } : {}),
    ...(hunkOffset !== undefined ? { hunkOffset } : {}),
    ...(hunkLimit !== undefined ? { hunkLimit } : {}),
    ...(maxBytes !== undefined ? { maxBytes } : {}),
  }
}

function parseDriveLinkResolveInput(params: Record<string, unknown>): DriveLinkResolveInput {
  return { url: requireString(params, "url"), password: optionalString(params.password) }
}

function parseDriveLinkListInput(params: Record<string, unknown>): DriveLinkListInput {
  return {
    ...parseDriveLinkResolveInput(params),
    path: optionalString(params.path),
    itemId: optionalString(params.itemId),
    offset: optionalNumber(params.offset),
    limit: optionalNumber(params.limit),
  }
}

function parseDriveLinkReadTextInput(params: Record<string, unknown>): DriveLinkReadTextInput {
  const versionId = optionalString(params.versionId)
  return {
    ...parseDriveLinkResolveInput(params),
    path: optionalString(params.path),
    itemId: optionalString(params.itemId),
    ...(versionId ? { versionId } : {}),
    maxBytes: optionalNumber(params.maxBytes),
  }
}

function parseDriveLinkAnnotationBaseInput(params: Record<string, unknown>): DriveLinkAnnotationThreadListInput {
  return {
    ...parseDriveLinkResolveInput(params),
    path: optionalString(params.path),
    itemId: optionalString(params.itemId),
  }
}

function parseDriveMessageTarget(value: unknown): DriveMessageTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Missing or invalid 'target': expected object")
  const target = value as Record<string, unknown>
  if (target.kind === "owned") return { kind: "owned", itemId: requireString(target, "itemId") }
  if (target.kind === "share") return {
    kind: "share", url: requireString(target, "url"),
    password: optionalString(target.password), itemId: optionalString(target.itemId), path: optionalString(target.path),
  }
  throw new Error("Missing or invalid 'target.kind': expected owned or share")
}

function parseDriveLinkAnnotationThreadCreateInput(params: Record<string, unknown>): DriveLinkAnnotationThreadCreateInput {
  return {
    ...parseDriveLinkAnnotationBaseInput(params),
    target: parseDriveLinkAnnotationTarget(params.target),
    body: requireString(params, "body"),
    idempotencyKey: requireString(params, "idempotencyKey"),
  }
}

function parseDriveLinkAnnotationCommentCreateInput(params: Record<string, unknown>): DriveLinkAnnotationCommentCreateInput {
  return {
    ...parseDriveLinkAnnotationBaseInput(params),
    threadId: requireString(params, "threadId"),
    parentCommentId: optionalNullableString(params.parentCommentId),
    body: requireString(params, "body"),
  }
}

function parseDriveLinkAnnotationCommentUpdateInput(params: Record<string, unknown>): DriveLinkAnnotationCommentUpdateInput {
  return {
    ...parseDriveLinkAnnotationBaseInput(params),
    commentId: requireString(params, "commentId"),
    body: requireString(params, "body"),
  }
}

function parseDriveLinkAnnotationCommentDeleteInput(params: Record<string, unknown>): DriveLinkAnnotationCommentDeleteInput {
  return {
    ...parseDriveLinkAnnotationBaseInput(params),
    commentId: requireString(params, "commentId"),
  }
}

function parseDriveLinkAnnotationThreadStatusUpdateInput(params: Record<string, unknown>): DriveLinkAnnotationThreadStatusUpdateInput {
  const status = requireString(params, "status")
  if (status !== "open" && status !== "resolved") throw new Error("Invalid 'status': expected open or resolved")
  return { ...parseDriveLinkAnnotationBaseInput(params), threadId: requireString(params, "threadId"), status }
}

function parseDriveLinkAnnotationThreadDeleteInput(params: Record<string, unknown>): DriveLinkAnnotationThreadDeleteInput {
  return {
    ...parseDriveLinkAnnotationBaseInput(params),
    threadId: requireString(params, "threadId"),
  }
}

function parseOwnerAnnotationBaseInput(params: Record<string, unknown>): { readonly itemId: string } {
  return { itemId: requireString(params, "itemId") }
}

function parseOwnerAnnotationThreadCreateInput(params: Record<string, unknown>) {
  return {
    ...parseOwnerAnnotationBaseInput(params),
    target: parseDriveLinkAnnotationTarget(params.target),
    body: requireString(params, "body"),
    idempotencyKey: requireString(params, "idempotencyKey"),
  }
}

function parseOwnerAnnotationCommentCreateInput(params: Record<string, unknown>) {
  return {
    ...parseOwnerAnnotationBaseInput(params),
    threadId: requireString(params, "threadId"),
    parentCommentId: optionalNullableString(params.parentCommentId),
    body: requireString(params, "body"),
  }
}

function parseOwnerAnnotationCommentUpdateInput(params: Record<string, unknown>) {
  return {
    ...parseOwnerAnnotationBaseInput(params),
    commentId: requireString(params, "commentId"),
    body: requireString(params, "body"),
  }
}

function parseOwnerAnnotationCommentDeleteInput(params: Record<string, unknown>) {
  return {
    ...parseOwnerAnnotationBaseInput(params),
    commentId: requireString(params, "commentId"),
  }
}

function parseOwnerAnnotationThreadStatusUpdateInput(params: Record<string, unknown>): {
  readonly itemId: string
  readonly threadId: string
  readonly status: "open" | "resolved"
} {
  const status = requireString(params, "status")
  if (status !== "open" && status !== "resolved") throw new Error("Invalid 'status': expected open or resolved")
  return { ...parseOwnerAnnotationBaseInput(params), threadId: requireString(params, "threadId"), status }
}

function parseOwnerAnnotationThreadDeleteInput(params: Record<string, unknown>) {
  return {
    ...parseOwnerAnnotationBaseInput(params),
    threadId: requireString(params, "threadId"),
  }
}

function parseDriveLinkAnnotationTarget(value: unknown): DriveLinkAnnotationThreadCreateInput["target"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Missing or invalid 'target': expected object")
  }
  const target = value as Record<string, unknown>
  if (target.kind === "image") {
    return {
      kind: "image",
      imageId: requireString(target, "imageId"),
    }
  }
  if (target.kind !== undefined) throw new Error("Missing or invalid 'target.kind': expected image or omitted")
  return {
    exact: requireDriveLinkAnnotationText(target, "exact"),
    prefix: optionalDriveLinkAnnotationContext(target.prefix, "prefix"),
    suffix: optionalDriveLinkAnnotationContext(target.suffix, "suffix"),
  }
}

function requireDriveLinkAnnotationText(params: Record<string, unknown>, key: string): string {
  const value = params[key]
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing or invalid '${key}': expected non-empty string`)
  }
  return value
}

function optionalDriveLinkAnnotationContext(value: unknown, key: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "string") throw new Error(`Missing or invalid '${key}': expected string`)
  return value
}

function parseDriveLinkMaterializeInput(params: Record<string, unknown>): DriveLinkMaterializeInput {
  return {
    ...parseDriveLinkResolveInput(params),
    scope: optionalDriveLinkMaterializeScope(params.scope),
    maxFiles: optionalNumber(params.maxFiles),
    maxBytes: optionalNumber(params.maxBytes),
  }
}

function parseDriveLinkDownloadFileInput(params: Record<string, unknown>): DriveLinkDownloadFileInput {
  const versionId = optionalString(params.versionId)
  return {
    ...parseDriveLinkResolveInput(params),
    path: optionalString(params.path),
    itemId: optionalString(params.itemId),
    ...(versionId ? { versionId } : {}),
    outputPath: optionalAbsoluteOutputPath(params),
  }
}

function optionalAbsoluteOutputPath(params: Record<string, unknown>): string | undefined {
  const outputPath = optionalLocalPath(params.outputPath, "outputPath")
  if (outputPath !== undefined && !path.isAbsolute(outputPath)) {
    throw new Error("Missing or invalid 'outputPath': expected absolute local output path")
  }
  return outputPath
}

function optionalLocalPath(value: unknown, key: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value !== "string") {
    throw new Error(`Missing or invalid '${key}': expected string`)
  }
  return value
}

function optionalDriveLinkMaterializeScope(value: unknown): DriveLinkMaterializeInput["scope"] {
  if (value === undefined || value === null) return undefined
  if (value === "entry" || value === "text" || value === "all") return value
  throw new Error("Expected scope to be entry, text, or all.")
}

function parseDriveTreeListInput(params: Record<string, unknown>): DriveItemTreeListInput {
  const offset = optionalNumber(params.offset), limit = optionalNumber(params.limit)
  if (offset !== undefined && !Number.isSafeInteger(offset)) throw new Error("Expected integer pagination offset.")
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error("Expected positive integer page limit.")
  return {
    ...parseDriveSearchFilters(params),
    parentId: optionalNullableString(params.parentId), offset, limit,
  }
}

function parseFolderPathEnsureInput(params: Record<string, unknown>): DriveFolderPathEnsureInput {
  return {
    parentId: optionalNullableString(params.parentId),
    segments: requireStringArray(params, "segments"),
  }
}

function parseReorganizationPreviewInput(params: Record<string, unknown>): DriveReorganizationPreviewInput {
  if (!Array.isArray(params.moves)) throw new Error("moves must be an array.")
  return {
    moves: params.moves.map((move, index) => {
      if (!move || typeof move !== "object" || Array.isArray(move)) {
        throw new Error(`moves[${index}] must be an object.`)
      }
      const input = move as Record<string, unknown>
      if (!Object.hasOwn(input, "targetParentId")) {
        throw new Error(`moves[${index}].targetParentId is required. Use null only when moving to Drive root.`)
      }
      return {
        itemId: requireString(input, "itemId"),
        targetParentId: optionalNullableString(input.targetParentId),
      }
    }),
  }
}

function optionalDriveAccessExpiresIn(value: unknown): DriveAccessExpiresIn | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "string" || !DRIVE_ACCESS_EXPIRES_IN_VALUES.has(value as DriveAccessExpiresIn)) {
    throw new Error("Expected expiresIn to be one of 3d, 7d, 30d, 1y, or forever.")
  }
  return value as DriveAccessExpiresIn
}

function requireDriveAccessExpiresIn(value: unknown): DriveAccessExpiresIn {
  const expiresIn = optionalDriveAccessExpiresIn(value)
  if (!expiresIn) throw new Error("Missing or invalid 'expiresIn': expected one of 3d, 7d, 30d, 1y, or forever.")
  return expiresIn
}

function optionalDriveShareAccessMode(value: unknown): DriveShareAccessMode | undefined {
  if (value === undefined || value === null) return undefined
  if (value === "link_read" || value === "link_edit" || value === "specified_users_edit") return value
  throw new Error("Expected accessMode to be one of link_read, link_edit, or specified_users_edit.")
}

function optionalDriveSiteAccessMode(value: unknown): DriveSiteAccessMode | undefined {
  if (value === undefined || value === null) return undefined
  if (value === "public" || value === "password") return value
  throw new Error("Expected accessMode to be public or password.")
}

function requireDriveSiteAccessMode(value: unknown): DriveSiteAccessMode {
  const accessMode = optionalDriveSiteAccessMode(value)
  if (accessMode) return accessMode
  throw new Error("Missing or invalid 'accessMode': expected public or password.")
}

function optionalDriveSiteStatus(value: unknown): DriveSiteListInput["status"] | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === "string" && DRIVE_SITE_STATUS_VALUES.has(value as DriveSiteListInput["status"])) {
    return value as DriveSiteListInput["status"]
  }
  throw new Error("Missing or invalid 'status': expected Drive site status.")
}

function parseDriveAccessSettings(
  params: Record<string, unknown>,
): DriveAccessSettingsUpdateInput {
  const accessMode = optionalDriveShareAccessMode(params.accessMode)
  const editorEmails = params.editorEmails === undefined || params.editorEmails === null
    ? undefined
    : normalizeEmailArray(params.editorEmails, "editorEmails")
  if (accessMode === undefined && editorEmails !== undefined && editorEmails.length === 0) {
    throw new Error("editorEmails must contain at least one email when supplied.")
  }
  return {
    ...(params.passwordEnabled === undefined || params.passwordEnabled === null
      ? {}
      : { passwordEnabled: optionalBoolean(params.passwordEnabled) }),
    ...(params.expiresIn === undefined || params.expiresIn === null
      ? {}
      : { expiresIn: optionalDriveAccessExpiresIn(params.expiresIn) }),
    ...(accessMode === undefined ? {} : { accessMode }),
    ...(editorEmails === undefined ? {} : { editorEmails }),
  }
}

function normalizeEmailArray(value: unknown, key: string): string[] {
  return optionalStringArray(value, key)?.map((email) => email.trim().toLowerCase()) ?? []
}

function hasDriveAccessSettingsInput(params: Record<string, unknown>): boolean {
  return ["passwordEnabled", "expiresIn", "accessMode", "editorEmails"].some((key) => params[key] !== undefined && params[key] !== null)
}

function optionalStringArray(value: unknown, key: string): string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw new Error(`Missing or invalid '${key}': expected string array`)
  const normalized: string[] = []
  const seen = new Set<string>()
  value.forEach((entry, index) => {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new Error(`Missing or invalid '${key}[${index}]': expected non-empty string`)
    }
    const next = entry.trim().toLowerCase()
    if (seen.has(next)) return
    seen.add(next)
    normalized.push(next)
  })
  return normalized
}

function optionalNullableString(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== "string") throw new Error("Expected string or null.")
  return value.trim() || null
}

function requireNullableString(params: Record<string, unknown>, key: string): string | null {
  if (!(key in params)) throw new Error(`${key} is required`)
  const value = params[key]
  if (value === null) return null
  if (typeof value !== "string") throw new Error(`Missing or invalid '${key}': expected string or null`)
  const normalized = value.trim()
  if (normalized === "") throw new Error(`Missing or invalid '${key}': expected non-empty string or null`)
  return normalized
}

function requireStringArray(params: Record<string, unknown>, key: string): string[] {
  const value = params[key]
  if (!Array.isArray(value) || value.length === 0) throw new Error(`Missing or invalid '${key}': expected non-empty string array`)
  return value.map((entry, index) => {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new Error(`Missing or invalid '${key}[${index}]': expected non-empty string`)
    }
    return entry.trim()
  })
}

function withContentLengthHeader(headers: Record<string, string>, sizeBytes: number): Record<string, string> {
  if (Object.keys(headers).some((key) => key.toLowerCase() === "content-length")) return headers
  return { ...headers, "Content-Length": String(sizeBytes) }
}

function parseRemovalDisposition(value: unknown): DriveSyncRemovalDisposition {
  if (value === undefined) return "keep_both"
  if (value === "keep_both" || value === "keep_local" || value === "keep_remote" || value === "delete_both") return value
  throw new Error("Invalid sync removal disposition.")
}
