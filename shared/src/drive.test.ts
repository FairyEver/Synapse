import { describe, expect, it } from "vitest"
import {
  DRIVE_DEFAULT_QUOTA_BYTES,
  DRIVE_DEFAULT_ACCESS_SETTINGS,
  DRIVE_DEFAULT_SITE_ACCESS_SETTINGS,
  DRIVE_CHANGE_TYPES,
  DRIVE_LINK_INTAKE_DEFAULT_MAX_BYTES,
  DRIVE_LINK_INTAKE_DEFAULT_MAX_FILES,
  DRIVE_LINK_INTAKE_SCOPES,
  DRIVE_LINK_SUPPORTED_PATH_PREFIXES,
  DRIVE_PUBLIC_ASSET_PATH_PREFIX,
  DRIVE_PUBLIC_ASSET_MIME_BY_EXTENSION,
  DRIVE_PUBLIC_ASSET_UNSUPPORTED_FORMAT_MESSAGE,
  DRIVE_MAX_FILE_BYTES,
  DRIVE_CONSOLE_BROWSER_PATH_PREFIX,
  DRIVE_OWNER_BROWSER_PATH_PREFIX,
  PLATFORM_OBJECT_PATH_PREFIX,
  DRIVE_SITE_DEFAULT_PAGE_SIZE,
  DRIVE_SITE_MAX_PAGE_SIZE,
  DRIVE_SITE_PATH_PREFIX,
  DRIVE_PUBLIC_PATH_PREFIX,
  DRIVE_SHARE_BROWSER_PATH_PREFIX,
  DRIVE_SYNC_BINDING_STATUSES,
  DRIVE_SYNC_BINDING_PREVIEW_STATUSES,
  DRIVE_SYNC_CONFLICT_RESOLUTIONS,
  DRIVE_SYNC_INITIAL_DIRECTIONS,
  DRIVE_SYNC_OPERATION_STATUSES,
  buildConsoleDriveBrowserUrl,
  buildConsoleDriveItemBrowserUrl,
  buildConsoleDriveRootUrl,
  buildDrivePublicAssetUrl,
  buildDriveShareClipboardText,
  buildDriveSiteUrl,
  buildDriveShareUrl,
  buildDriveUrlWithPassword,
  buildOwnerDriveBrowserUrl,
  buildOwnerDriveChangesUrl,
  buildOwnerDriveDownloadUrl,
  buildOwnerDriveRenderUrl,
  buildShareDriveBrowserUrl,
  buildShareDriveChangesUrl,
  buildShareDriveDownloadUrl,
  buildShareDriveReaderUrl,
  buildShareDriveRenderUrl,
  drivePublicAssetContentKind,
  inferDrivePublicAssetMimeType,
  isDrivePublicAssetTextMimeType,
  isDriveTextDiffPreviewKind,
  isDriveCommentableMarkdownItem,
  isDriveMarkdownItem,
  isPlainDriveMarkdownItem,
  isDrivePublicAssetId,
  parseDrivePublicAssetUrl,
  resolveDriveShareClipboardKind,
  type DriveAnnotationAnchorStatus,
  type DriveAnnotationCommentDto,
  type DriveAnnotationCreateInput,
  type DriveAnnotationTargetKind,
  type DriveAnnotationThreadDto,
  type DriveBrowserPreviewKind,
  type DriveLinkMaterializeScope,
  type DriveLinkResolveDto,
  maskDriveBrowserUrl,
  maskDriveShareUrl,
} from "./drive"

describe("drive URL helpers", () => {
  it("formats file, folder, HTML page, and website share clipboard text", () => {
    expect(resolveDriveShareClipboardKind({ name: "notes.md", type: "file" })).toBe("file")
    expect(resolveDriveShareClipboardKind({ name: "产品介绍.html", type: "file" })).toBe("webpage")
    expect(resolveDriveShareClipboardKind({ name: "download", type: "file", previewKind: "html-source" })).toBe("webpage")
    expect(resolveDriveShareClipboardKind({ name: "产品资料.v1", type: "folder" })).toBe("folder")
    expect(buildDriveShareClipboardText(
      "版本号规则.md",
      "file",
      "/share/shr_file",
      "https://synapse.d2.pub",
    )).toBe("文件分享：版本号规则\nhttps://synapse.d2.pub/share/shr_file")
    expect(buildDriveShareClipboardText(
      "产品资料.v1",
      "folder",
      "https://synapse.d2.pub/share/shr_folder",
    )).toBe("文件夹分享：产品资料.v1\nhttps://synapse.d2.pub/share/shr_folder")
    expect(buildDriveShareClipboardText(
      "产品介绍.html",
      "webpage",
      "https://synapse.d2.pub/share/shr_webpage",
    )).toBe("网页分享：产品介绍\nhttps://synapse.d2.pub/share/shr_webpage")
    expect(buildDriveShareClipboardText(
      "产品站点.v1",
      "site",
      "https://synapse.d2.pub/sites/site_1/",
    )).toBe("网页分享：产品站点.v1\nhttps://synapse.d2.pub/sites/site_1/")
  })

  it("uses a type-neutral namespace for platform objects", () => {
    expect(PLATFORM_OBJECT_PATH_PREFIX).toBe("/object")
  })

  it("builds public drive share URLs", () => {
    expect(buildDriveShareUrl({ publicAppUrl: "https://synapse.d2.pub/", shareId: "shr_abc" }))
      .toBe("https://synapse.d2.pub/share/shr_abc")
  })

  it("builds public asset URLs without filenames", () => {
    expect(DRIVE_PUBLIC_ASSET_PATH_PREFIX).toBe("/files")
    expect(buildDrivePublicAssetUrl({
      publicAppUrl: "https://synapse.example/",
      assetId: "asset_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ",
    })).toBe("https://synapse.example/files/asset_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ")
  })

  it("parses current public asset URLs", () => {
    expect(parseDrivePublicAssetUrl("https://synapse.test/files/asset_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ")).toEqual({
      assetId: "asset_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ",
    })
    expect(parseDrivePublicAssetUrl("https://synapse.test/files/not-an-asset")).toBeNull()
    expect(parseDrivePublicAssetUrl("https://synapse.test/share/shr_test")).toBeNull()
  })

  it("returns null for malformed encoded public asset paths", () => {
    expect(parseDrivePublicAssetUrl("https://synapse.test/files/%E0%A4%A")).toBeNull()
  })

  it("only parses exact public asset URL paths", () => {
    const assetId = "asset_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ"

    expect(parseDrivePublicAssetUrl(`https://synapse.test//files/${assetId}`)).toBeNull()
    expect(parseDrivePublicAssetUrl(`https://synapse.test/files/${assetId}/`)).toBeNull()
    expect(parseDrivePublicAssetUrl(`https://synapse.test/files//${assetId}`)).toBeNull()
  })

  it("only parses http and https public asset URLs", () => {
    const assetId = "asset_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ"

    expect(parseDrivePublicAssetUrl(`file:///files/${assetId}`)).toBeNull()
    expect(parseDrivePublicAssetUrl(`ftp://synapse.test/files/${assetId}`)).toBeNull()
    expect(parseDrivePublicAssetUrl(`mailto:${assetId}@synapse.test`)).toBeNull()
  })

  it("builds canonical site root URLs", () => {
    expect(DRIVE_SITE_PATH_PREFIX).toBe("/sites")
    expect(buildDriveSiteUrl({ publicAppUrl: "https://synapse.test/", siteId: "site_abc" }))
      .toBe("https://synapse.test/sites/site_abc/")
  })

  it("builds password-bearing site URLs", () => {
    const siteUrl = buildDriveSiteUrl({ publicAppUrl: "https://synapse.test/", siteId: "site_abc" })

    expect(buildDriveUrlWithPassword(siteUrl, "AbC234xy"))
      .toBe("https://synapse.test/sites/site_abc/?password=AbC234xy")
  })

  it("keeps site page limits stable", () => {
    expect(DRIVE_SITE_DEFAULT_PAGE_SIZE).toBe(50)
    expect(DRIVE_SITE_MAX_PAGE_SIZE).toBe(200)
  })

  it("trims public app URL whitespace for public asset URLs", () => {
    expect(buildDrivePublicAssetUrl({
      publicAppUrl: " https://synapse.example/ ",
      assetId: "asset_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ",
    })).toBe("https://synapse.example/files/asset_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ")
  })

  it("validates public asset ids", () => {
    expect(isDrivePublicAssetId("asset_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ")).toBe(true)
    expect(isDrivePublicAssetId("asset_short")).toBe(false)
    expect(isDrivePublicAssetId("shr_4Fz8kQ2mNv7RbP6xAa91Lc0Dm7Tn5YuZ")).toBe(false)
  })

  it("infers public asset MIME types from filenames", () => {
    expect(inferDrivePublicAssetMimeType("logo.PNG")).toBe("image/png")
    expect(inferDrivePublicAssetMimeType("photo.jpeg")).toBe("image/jpeg")
    expect(inferDrivePublicAssetMimeType("report.PDF")).toBe("application/pdf")
    expect(inferDrivePublicAssetMimeType("plan.docx")).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document")
    expect(inferDrivePublicAssetMimeType("notes.md")).toBe("text/markdown")
    expect(inferDrivePublicAssetMimeType("icon.svg")).toBeNull()
  })

  it("classifies public asset content kinds", () => {
    expect(drivePublicAssetContentKind(DRIVE_PUBLIC_ASSET_MIME_BY_EXTENSION.png)).toBe("image")
    expect(drivePublicAssetContentKind(DRIVE_PUBLIC_ASSET_MIME_BY_EXTENSION.pdf)).toBe("document")
    expect(drivePublicAssetContentKind("text/html")).toBeNull()
    expect(isDrivePublicAssetTextMimeType("text/csv")).toBe(true)
    expect(isDrivePublicAssetTextMimeType("application/pdf")).toBe(false)
  })

  it("describes supported public asset formats", () => {
    expect(DRIVE_PUBLIC_ASSET_UNSUPPORTED_FORMAT_MESSAGE).toContain("PNG")
    expect(DRIVE_PUBLIC_ASSET_UNSUPPORTED_FORMAT_MESSAGE).toContain("JPG")
    expect(DRIVE_PUBLIC_ASSET_UNSUPPORTED_FORMAT_MESSAGE).toContain("WebP")
    expect(DRIVE_PUBLIC_ASSET_UNSUPPORTED_FORMAT_MESSAGE).toContain("PDF")
    expect(DRIVE_PUBLIC_ASSET_UNSUPPORTED_FORMAT_MESSAGE).toContain("DOCX")
    expect(DRIVE_PUBLIC_ASSET_UNSUPPORTED_FORMAT_MESSAGE).toContain("SVG")
    expect(DRIVE_PUBLIC_ASSET_UNSUPPORTED_FORMAT_MESSAGE).toContain("不支持")
  })

  it("encodes share ids", () => {
    expect(buildDriveShareUrl({ publicAppUrl: "https://synapse.d2.pub", shareId: "shr_a/b" }))
      .toBe("https://synapse.d2.pub/share/shr_a%2Fb")
  })

  it("builds owner browser URLs with a single item id", () => {
    expect(buildOwnerDriveBrowserUrl("item/a")).toBe("/drive/items/item%2Fa")
    expect(buildOwnerDriveChangesUrl("item/a")).toBe("/drive/items/item%2Fa/changes")
    expect(buildOwnerDriveDownloadUrl("item/a")).toBe("/drive/items/item%2Fa/download")
    expect(buildOwnerDriveRenderUrl("item/a")).toBe("/drive/items/item%2Fa/render")
    expect(isDriveTextDiffPreviewKind("markdown")).toBe(true)
    expect(isDriveTextDiffPreviewKind("text")).toBe(true)
    expect(isDriveTextDiffPreviewKind("html-source")).toBe(true)
    expect(isDriveTextDiffPreviewKind("image")).toBe(false)
    expect(isDriveTextDiffPreviewKind("download-only")).toBe(false)
  })

  it("builds console drive browser URLs for folders", () => {
    expect(buildConsoleDriveRootUrl()).toBe("/console/drive")
    expect(buildConsoleDriveBrowserUrl("folder/a")).toBe("/console/drive/folders/folder%2Fa")
  })

  it("builds console drive browser URLs for files", () => {
    expect(buildConsoleDriveItemBrowserUrl("item/a")).toBe("/console/drive/items/item%2Fa?surface=console")
  })

  it("builds share browser URLs with root and child item ids", () => {
    expect(buildShareDriveBrowserUrl("shr/a")).toBe("/share/shr%2Fa")
    expect(buildShareDriveBrowserUrl("shr/a", "child/b")).toBe("/share/shr%2Fa/items/child%2Fb")
    expect(buildShareDriveChangesUrl("shr/a")).toBe("/share/shr%2Fa/changes")
    expect(buildShareDriveChangesUrl("shr/a", "child/b")).toBe("/share/shr%2Fa/items/child%2Fb/changes")
    expect(buildShareDriveReaderUrl("shr/a")).toBe("/share/shr%2Fa/reader")
    expect(buildShareDriveReaderUrl("shr/a", "child/b")).toBe("/share/shr%2Fa/items/child%2Fb/reader")
    expect(buildShareDriveDownloadUrl("shr/a")).toBe("/share/shr%2Fa/download")
    expect(buildShareDriveDownloadUrl("shr/a", "child/b")).toBe("/share/shr%2Fa/items/child%2Fb/download")
    expect(buildShareDriveRenderUrl("shr/a")).toBe("/share/shr%2Fa/render")
    expect(buildShareDriveRenderUrl("shr/a", "child/b")).toBe("/share/shr%2Fa/items/child%2Fb/render")
  })

  it("masks share URL ids for logs", () => {
    expect(maskDriveShareUrl("https://synapse.d2.pub/share/shr_secret"))
      .toBe("https://synapse.d2.pub/share/***")
    expect(maskDriveShareUrl("https://synapse.d2.pub/share/shr_secret/items/item_secret/download"))
      .toBe("https://synapse.d2.pub/share/***/items/***/download")
  })

  it("masks owner and console browser URL ids for logs", () => {
    expect(maskDriveBrowserUrl("/drive/items/item_secret/render"))
      .toBe("/drive/items/***/render")
    expect(maskDriveBrowserUrl("https://synapse.d2.pub/console/drive/folders/folder_secret"))
      .toBe("https://synapse.d2.pub/console/drive/folders/***")
    expect(maskDriveBrowserUrl("https://synapse.d2.pub/console/drive/items/item_secret?surface=console"))
      .toBe("https://synapse.d2.pub/console/drive/items/***?surface=console")
  })

  it("builds password-bearing drive URLs", () => {
    expect(buildDriveUrlWithPassword("https://synapse.d2.pub/share/shr_abc", "AbC234xy"))
      .toBe("https://synapse.d2.pub/share/shr_abc?password=AbC234xy")
  })

  it("builds password-bearing relative drive URLs", () => {
    expect(buildDriveUrlWithPassword("/share/shr_abc", "AbC234xy"))
      .toBe("/share/shr_abc?password=AbC234xy")
    expect(buildDriveUrlWithPassword("/share/shr_abc?password=old#top", "new"))
      .toBe("/share/shr_abc?password=new#top")
  })

  it("does not add a password query when the password is null", () => {
    expect(buildDriveUrlWithPassword("https://synapse.d2.pub/share/shr_abc", null))
      .toBe("https://synapse.d2.pub/share/shr_abc")
  })

  it("redacts drive password query values", () => {
    expect(maskDriveShareUrl("https://synapse.d2.pub/share/shr_secret?password=AbC234xy"))
      .toBe("https://synapse.d2.pub/share/***?password=***")
  })

  it("redacts drive password query values case-insensitively", () => {
    expect(maskDriveShareUrl("https://synapse.d2.pub/share/shr_secret?Password=AbC234xy"))
      .toBe("https://synapse.d2.pub/share/***?Password=***")
  })

  it("redacts public asset ids and sensitive query values", () => {
    expect(maskDriveBrowserUrl("https://synapse.d2.pub/files/asset_secret?password=AbC234xy&token=tok_123&name=logo.png"))
      .toBe("https://synapse.d2.pub/files/***?password=***&token=***&name=logo.png")
  })

  it("redacts drive site ids and sensitive query values", () => {
    expect(maskDriveBrowserUrl("https://synapse.d2.pub/sites/site_secret/docs/index.html?password=AbC234xy"))
      .toBe("https://synapse.d2.pub/sites/***/docs/index.html?password=***")
  })

  it("removes URL userinfo while masking drive browser URLs", () => {
    expect(maskDriveBrowserUrl("https://reader:secret-token@synapse.d2.pub/share/shr_secret?password=AbC234xy"))
      .toBe("https://synapse.d2.pub/share/***?password=***")
    expect(maskDriveBrowserUrl("https://reader:secret-token@example.test/external/page"))
      .toBe("https://example.test/external/page")
  })

  it("defines the default drive access settings", () => {
    expect(DRIVE_DEFAULT_ACCESS_SETTINGS).toEqual({
      passwordEnabled: false,
      expiresIn: "forever",
      accessMode: "link_read",
      editorEmails: [],
    })
    expect(DRIVE_DEFAULT_SITE_ACCESS_SETTINGS).toEqual({
      accessMode: "public",
      expiresIn: "forever",
    })
  })

  it("defines office-oriented drive upload limits", () => {
    expect(DRIVE_MAX_FILE_BYTES).toBe(100 * 1024 * 1024)
    expect(DRIVE_DEFAULT_QUOTA_BYTES).toBe(5 * 1024 * 1024 * 1024)
  })

  it("defines Drive link intake defaults and supported path prefixes", () => {
    expect(DRIVE_LINK_SUPPORTED_PATH_PREFIXES).toEqual(["/share", "/sites", "/files"])
    expect(DRIVE_LINK_INTAKE_SCOPES).toEqual(["entry", "text", "all"])
    expect(DRIVE_LINK_INTAKE_DEFAULT_MAX_FILES).toBe(200)
    expect(DRIVE_LINK_INTAKE_DEFAULT_MAX_BYTES).toBe(50 * 1024 * 1024)
  })

  it("keeps Drive link intake DTOs typed around raw material output", () => {
    const scope: DriveLinkMaterializeScope = "text"
    const resolved: DriveLinkResolveDto = {
      ok: true,
      linkType: "share",
      access: {
        status: "ok",
        canRead: true,
        canList: true,
        canReadText: true,
        canDownload: true,
      },
      root: {
        name: "受密码保护的分享",
        type: "protected",
        previewKind: "download-only",
      },
      ref: {
        kind: "share",
        shareId: "shr_123",
        itemId: null,
        siteId: null,
        path: null,
        assetId: null,
      },
    }

    expect(scope).toBe("text")
    expect(resolved.root.previewKind).toBe("download-only")
  })

  it("allows markdown as a drive browser preview kind", () => {
    const kind: DriveBrowserPreviewKind = "markdown"

    expect(kind).toBe("markdown")
  })

  it("recognizes markdown drive files by extension and mime type", () => {
    expect(isDriveMarkdownItem({ name: "notes.md", type: "file", mimeType: null })).toBe(true)
    expect(isDriveMarkdownItem({ name: "notes.markdown", type: "file", mimeType: null })).toBe(true)
    expect(isDriveMarkdownItem({ name: "component.mdx", type: "file", mimeType: null })).toBe(true)
    expect(isDriveMarkdownItem({ name: "upload.bin", type: "file", mimeType: "text/markdown" })).toBe(true)
    expect(isDriveMarkdownItem({ name: "legacy.bin", type: "file", mimeType: "text/x-markdown" })).toBe(true)
    expect(isDriveMarkdownItem({ name: "upload.bin", type: "file", mimeType: "text/markdown; charset=utf-8" })).toBe(true)
    expect(isDriveMarkdownItem({ name: "legacy.bin", type: "file", mimeType: " TEXT/X-MARKDOWN ; charset=utf-8" })).toBe(true)
    expect(isDriveMarkdownItem({ name: "folder.md", type: "folder", mimeType: "text/markdown" })).toBe(false)
    expect(isDriveMarkdownItem({ name: "notes.txt", type: "file", mimeType: "text/plain" })).toBe(false)
  })

  it("recognizes plain Markdown files while excluding MDX names", () => {
    expect(isPlainDriveMarkdownItem({ name: "notes.md", type: "file", mimeType: null })).toBe(true)
    expect(isPlainDriveMarkdownItem({ name: "NOTES.MARKDOWN", type: "file", mimeType: null })).toBe(true)
    expect(isPlainDriveMarkdownItem({ name: "README", type: "file", mimeType: "text/markdown" })).toBe(true)
    expect(isPlainDriveMarkdownItem({ name: "README", type: "file", mimeType: " TEXT/X-MARKDOWN ; charset=utf-8" })).toBe(true)
    expect(isPlainDriveMarkdownItem({ name: "component.mdx", type: "file", mimeType: "text/markdown" })).toBe(false)
    expect(isPlainDriveMarkdownItem({ name: "component.MDX", type: "file", mimeType: "text/x-markdown" })).toBe(false)
    expect(isPlainDriveMarkdownItem({ name: "folder.md", type: "folder", mimeType: "text/markdown" })).toBe(false)
    expect(isPlainDriveMarkdownItem({ name: "notes.txt", type: "file", mimeType: "text/plain" })).toBe(false)
  })

  it("recognizes commentable Markdown files by .md extension or MIME type", () => {
    expect(isDriveCommentableMarkdownItem({ name: "notes.md", type: "file", mimeType: null })).toBe(true)
    expect(isDriveCommentableMarkdownItem({ name: "NOTES.MD", type: "file", mimeType: null })).toBe(true)
    expect(isDriveCommentableMarkdownItem({ name: "notes", type: "file", mimeType: "text/markdown" })).toBe(true)
    expect(isDriveCommentableMarkdownItem({ name: "legacy.bin", type: "file", mimeType: "text/x-markdown" })).toBe(true)
    expect(isDriveCommentableMarkdownItem({ name: "notes", type: "file", mimeType: "text/markdown; charset=utf-8" })).toBe(true)
    expect(isDriveCommentableMarkdownItem({ name: "legacy.bin", type: "file", mimeType: " TEXT/X-MARKDOWN ; charset=utf-8" })).toBe(true)
    expect(isDriveCommentableMarkdownItem({ name: "notes.markdown", type: "file", mimeType: null })).toBe(false)
    expect(isDriveCommentableMarkdownItem({ name: "component.mdx", type: "file", mimeType: null })).toBe(false)
    expect(isDriveCommentableMarkdownItem({ name: "folder.md", type: "folder", mimeType: "text/markdown" })).toBe(false)
    expect(isDriveCommentableMarkdownItem({ name: "notes.txt", type: "file", mimeType: "text/plain" })).toBe(false)
  })

  it("defines drive annotation DTOs for text range comments", () => {
    const targetKind: DriveAnnotationTargetKind = "textRange"
    const anchorStatus: DriveAnnotationAnchorStatus = "attached"
    const comment: DriveAnnotationCommentDto = {
      id: "comment-1",
      threadId: "thread-1",
      parentCommentId: null,
      body: "Use the shorter term.",
      author: {
        id: "user-1",
        email: "reader@example.com",
        handle: "reader",
      },
      createdAt: "2026-06-21T00:00:00.000Z",
      updatedAt: "2026-06-21T00:00:00.000Z",
      editedAt: null,
      deletedAt: null,
      deleted: false,
      permissions: { canEdit: true, canDelete: true },
    }
    const thread: DriveAnnotationThreadDto = {
      id: "thread-1",
      itemId: "item-1",
      baseVersionId: "version-1",
      targetKind,
      target: {
        schemaVersion: 1,
        kind: "textRange",
        surface: "markdownRenderedText",
        range: { start: 3, end: 9 },
        quote: { exact: "重点", prefix: "这是 ", suffix: " 内容" },
      },
      anchorStatus,
      author: comment.author,
      comments: [comment],
      createdAt: "2026-06-21T00:00:00.000Z",
      updatedAt: "2026-06-21T00:00:00.000Z",
      status: "open",
      permissions: { canDelete: true, canChangeStatus: true },
    }
    const input: DriveAnnotationCreateInput = {
      targetKind,
      target: thread.target,
      body: "Comment body",
    }

    expect(thread.comments[0]?.body).toBe("Use the shorter term.")
    expect(input.target.kind).toBe("textRange")
  })

  it("uses the share public prefix", () => {
    expect(DRIVE_PUBLIC_PATH_PREFIX).toBe("/share")
    expect(DRIVE_SHARE_BROWSER_PATH_PREFIX).toBe("/share")
    expect(DRIVE_OWNER_BROWSER_PATH_PREFIX).toBe("/drive/items")
    expect(DRIVE_CONSOLE_BROWSER_PATH_PREFIX).toBe("/console/drive")
  })

  it("exports stable Drive change types for sync cursors", () => {
    expect(DRIVE_CHANGE_TYPES).toEqual([
      "created",
      "content_updated",
      "renamed",
      "moved",
      "trashed",
      "restored",
      "deleted",
    ])
  })

  it("exports stable Drive sync status values", () => {
    expect(DRIVE_SYNC_BINDING_STATUSES).toEqual([
      "initializing",
      "active",
      "paused",
      "conflict",
      "error",
      "removed",
    ])
    expect(DRIVE_SYNC_OPERATION_STATUSES).toEqual([
      "pending",
      "running",
      "succeeded",
      "retry_wait",
      "conflict",
      "error",
    ])
  })

  it("exports stable Drive sync completion values", () => {
    expect(DRIVE_SYNC_INITIAL_DIRECTIONS).toEqual(["remote_to_local", "local_to_remote", "bind_existing"])
    expect(DRIVE_SYNC_BINDING_PREVIEW_STATUSES).toEqual(["ready", "blocked", "warning"])
    expect(DRIVE_SYNC_CONFLICT_RESOLUTIONS).toEqual(["keep_local", "keep_remote", "keep_both", "confirm_delete", "skip"])
  })
})
