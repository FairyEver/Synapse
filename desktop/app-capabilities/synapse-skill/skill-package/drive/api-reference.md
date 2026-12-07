# Synapse Drive MCP API Reference

> **Reaching Synapse tools.** The Synapse MCP server publishes only two tools, `search` and `invoke`. Call `search` first with the user's intent or the exact `app_*` name, then call `invoke` with the exact name and the `arguments` described by the `inputSchema` that `search` returned. Never guess a name or arguments. In Synapse Agent conversations the same two tools appear as `mcp__synapse-tool-router__search` and `mcp__synapse-tool-router__invoke`.

Use these tools only for Synapse Drive files, folders, shares, public assets, trash, quota, and reorganization.

## File And Folder Tools

### `app_drive_item_list`

List files and folders under a parent folder.

Input:

- `parentId` optional: folder item id. Omit or pass `null` for Drive root.
- `offset` optional: pagination offset. Defaults to `0`.
- `limit` optional: page size. Defaults to the service page size.

Output:

- `items`: page of files and folders.
- `page.hasMore`: whether another page exists.
- `page.nextOffset`: pass this as `offset` for the next page when `hasMore` is true.

### `app_drive_item_get`

Get metadata for one file or folder. This does not open, download, or share it.

Input:

- `itemId` required: Drive item id.

### `app_drive_file_upload`

Upload one local file to Drive once. This does not create persistent sync. A same-name file in the target folder is replaced while preserving its item id and share links.

Input:

- `filePath` required: absolute local file path.
- `parentId` optional: target folder id. Omit or pass `null` for Drive root.
- `name` optional: Drive display name; defaults to local basename.
- `mimeType` optional.
- `expectedVersionId` optional: version of the existing file these bytes are based on. Required when the upload would replace an existing Markdown or plain-text file; omit it for a new file, an HTML page, or a binary file. Take the value from `app_drive_file_content_inspect` or `app_drive_file_version_list`.

Replacing an existing Markdown or plain-text file without `expectedVersionId` is rejected before any byte is uploaded, and the error points at `app_drive_file_content_patch`. When `expectedVersionId` is supplied and the file has moved on since that version, the upload fails with `DRIVE_FILE_CONTENT_STALE` and the current file is left untouched. Rebuilding a standalone HTML page and replacing it stays a plain overwrite.

For local changes to an existing document, use `app_drive_file_content_patch`. Use upload with `expectedVersionId` only for an intentional full-file reconstruction from a fixed version.

### `app_drive_file_replace_preview`

Preview an explicit finished-local-file replacement (including Markdown), distinct from a source edit. Input: `itemId` and absolute `filePath`. The extension must match; the basename may differ. Returns `name`, `localName`, `size`, `previousSize`, `versionId`, `syncImpacts` (`bindingId`, `localPath`, `status`), `blockedReason` and a 15-minute `confirmationToken`. Pending local changes/conflicts block replacement. Independent and inherited folder sync bindings are checked.

### `app_drive_file_replace_apply`

Input: the same `itemId`, `filePath` and reviewed `confirmationToken`. Revalidates account, target, version, local content and sync configuration, uploads a new version by stable item identity and verifies cloud content. Returns `{ item, versionId, syncPending }`; file id/name/share links are preserved. Paused sync stays paused. Cloud commit or verification errors must be inspected before retrying an upload; never claim all devices synced from this response.

### `app_drive_folder_upload`

Upload a local folder to Drive once. This does not create persistent sync. Relative paths are preserved, including empty subdirectories. Same-name folders are merged and same-name files are overwritten.

Input:

- `folderPath` required: absolute local folder path.
- `parentId` optional: target folder id. Omit or pass `null` for Drive root.
- `folderName` optional: Drive folder name; defaults to local basename.

Limits:

- The local preflight stops before upload when the folder contains more than 1,000 files, more than 1,000 subdirectories, or exceeds the supported folder depth.

Uploading a folder preserves the layout needed by relative images in `.md` and `.markdown`. Cloud preview, online editing, and Markdown file shares can resolve supported raster images from that Drive tree without rewriting the Markdown or converting images to public assets.

Images pasted, dropped, or selected in the browser Markdown/MDX editor use a separate platform-owned `/object/<objectId>` store. It has no MCP upload, list, migration, or ownership operation. Local Markdown uploads through these tools still upload referenced images as ordinary Drive files with relative paths; explicit direct-link uploads still create user-owned `/files/<assetId>` assets and consume user quota.

Output:

- `root`: root Drive folder item.
- `uploadedFiles`: successful file uploads, each with `relativePath` and `item`.
- `createdDirectories`: preserved directory paths, each with `relativePath`.
- `failures`: failed file uploads, each with `relativePath` and `error`.

### `app_drive_folder_create`

Create a Drive folder.

Input:

- `name` required: folder name.
- `parentId` optional: parent folder id. Omit or pass `null` for Drive root.

### `app_drive_item_rename`

Rename a Drive file or folder. Existing item id and share links are preserved.

Input:

- `itemId` required.
- `name` required: new item name.

### `app_drive_item_move`

Move a Drive file or folder.

Input:

- `itemId` required.
- `parentId` required: target folder id. Pass `null` to move to Drive root. Do not omit this field.

### `app_drive_item_delete`

Move a Drive file or folder to Drive trash.

This temporarily disables `/share/...` links for the deleted item and its folder subtree. Restoring the item reactivates share links disabled by that delete operation; shares manually disabled before the delete stay disabled.

Input:

- `itemId` required.

### `app_drive_item_preview_get`

Get the owner preview snapshot for a Drive item. This returns browser state and available URLs without creating a share.

Input:

- `itemId` required.
- `surface` optional: `standalone` or `console`.
- `childrenOffset` optional: folder child pagination offset.
- `childrenLimit` optional: folder child pagination page size.

For `.md` and `.markdown`, `preview.relativeImages` contains each supported relative image source and its `resolvedUrl`. A non-null URL means the current Drive directory tree resolves that PNG, JPG/JPEG, WebP, GIF, AVIF, or ICO reference. The Markdown content and saved file keep the original relative source unchanged. Standard `/` paths may be bare relative paths or start with `./` or one or more `../` segments. Explicit Windows-style `.\` and `..\` paths are accepted as compatibility input only when every path separator is a backslash; a bare path such as `images\diagram.png` is not accepted, and generated references should use `/`. Resolution covers the current 128 KiB Markdown preview and at most 256 unique relative image sources. This does not apply to `.mdx`, root-relative paths, SVG, or relative HTML resources.

For `.md`, the browser snapshot may also advertise browser-only realtime collaboration and include a Markdown projection used by the web comment UI. These fields do not create MCP collaboration, presence, comment, or anchor operations. MCP content changes remain explicit Drive versions and may replace the active browser collaboration Epoch.

### `app_drive_file_content_inspect`

Read an owned saved text file's `itemId`, `name`, `kind`, UTF-8 `sizeBytes`, immutable `versionId`, and `editable` status without returning source text or browser preview. Input: `itemId`.

### `app_drive_file_content_read_chunk`

Read source text from a fixed saved version. Input: `itemId`, `versionId`, and optionally `start` (`beginning`, `tail`, `around`), `anchorByte`, or `cursor`. `around` requires a byte position returned by `patch.applied`; pass `nextCursor` unchanged to continue and omit `start`/`anchorByte` on continuation. Output includes `text`, `startByte`, `endByte`, `totalBytes`, `nextCursor`, and `endOfFile`. The response contains no rendered HTML. A tail or around block is not the full document even when `endOfFile` is true. On `DRIVE_FILE_READ_SNAPSHOT_EXPIRED`, inspect again.

### `app_drive_file_content_patch`

Edit an existing owned Markdown, plain text, or HTML source file. Input: `itemId`, `baseVersionId`, a random `idempotencyKey`, and 1–10 ordered `operations`: `append {text}`, `insert_before`/`insert_after {target:{exact,prefix?,suffix?},text}`, or `replace_exact` with the same target and replacement text. Only `replace_exact` may use empty text for deletion. Added text totals at most 64 KiB; each exact target is at most 16 KiB and must identify one place in the full baseline. The response includes the new `versionId`, `sizeBytes`, and each operation's final `startByte`/`endByte`; it never returns the new body. Reuse a key only when retrying the identical request after an uncertain result.

`DRIVE_FILE_CONTENT_STALE` requires fresh inspection and newly located operations; automatically retry at most once. `DRIVE_FILE_PATCH_TARGET_NOT_FOUND` and `DRIVE_FILE_PATCH_TARGET_AMBIGUOUS` require a corrected source anchor. `DRIVE_FILE_PATCH_OVERLAP` requires non-overlapping operations. `DRIVE_FILE_PATCH_TOO_BROAD` requires stopping a local edit; use fixed-version download and `file_upload(expectedVersionId)` only when the user's intended change truly requires a checked full-file reconstruction. `DRIVE_FILE_PATCH_IDEMPOTENCY_CONFLICT` requires a new key for a different logical edit.

### `app_drive_file_download_create`

Download a Drive file to a local path. This writes to local filesystem and requires write permission.

Input:

- `itemId` required: Drive file item id.
- `outputPath` required: absolute local output path.

### `app_drive_folder_zip_create`

Download a Drive folder as a local zip file. This writes to local filesystem and requires write permission.

Input:

- `itemId` required: Drive folder item id.
- `outputPath` required: absolute local `.zip` output path.

## Local Sync Tools

These tools create and manage a persistent relationship between an owned Drive item and a stable local path while the Synapse client is running. Ordinary file and folder upload tools do not create this relationship.

### `app_drive_sync_snapshot_get`

Background metadata, ancestry and incremental reads are batched internally. Every binding retains its own cursor and error; incomplete reads never authorize deletion. HTTP 429 retry deadlines apply to all reads of that endpoint. Inspect existing retry/error state instead of repeatedly calling rescan or recreating a binding; no batch MCP command is required.

Input: none.

Returns all current-account `bindings`, visible `operations`, open `conflicts`, `health`, and summary counts. Offline or logged-out snapshots are read-only.

### `app_drive_sync_binding_preview`

Validate a binding without creating it. Always call this before creation.

Input:

- `localPath` required: stable absolute local file or folder path. Never pass a temporary attachment or Agent cache path.
- `direction` required: `local_to_remote`, `remote_to_local`, or `bind_existing`.
- `driveItemId` required for `remote_to_local` and `bind_existing`; omit it for `local_to_remote`.
- `targetParentId` optional for `local_to_remote`: target Drive folder id. Omit or pass `null` for Drive root.
- `name` optional for `local_to_remote`: new Drive item name. Defaults to the local basename.
- `excludeRules` optional: user rules for a folder binding.
- `useDefaultExcludes` optional: defaults to `true`.
- `importGitignore` optional: import the current root `.gitignore` once. Defaults to `false`.
- `authority` optional for `bind_existing`: `local` or `remote`, explicitly chosen by the user for initial alignment.
- `replaceBindingId` optional with authority: existing owned same-kind binding to replace after successful alignment.
- `confirmationToken` required for creation with authority: unchanged token from the approved preview.

Output includes `status` (`ready`, `warning`, or `blocked`), selected `direction`, `reason`, local path facts, forced/default rules, and detected/imported `.gitignore` rules. Do not bypass `blocked`.

A non-blocked preview without authority also includes `initialTransfer`:

- `totalEntries`, `fileCount`, `folderCount`, and decimal-string `totalBytes` summarize the first transfer.
- `entries` contains up to 200 `{ action, relativePath, size }` records. `relativePath: "."` is the binding root. Actions are `upload_file`, `download_file`, `create_remote_folder`, or `create_local_folder`.
- `truncated: true` means `totalEntries` is authoritative but `entries` is only the first 200 records.
- Without authority, `bind_existing` returns an empty transfer summary and validates equality. With authority, preview returns `alignment: { changes, unchanged }` and `confirmationToken`; actions are upload, download, delete_local and delete_remote. Explain target-only trash and overwrites before creating with the same token.

### `app_drive_sync_binding_create`

Uses the same input as preview. It repeats the complete safety preflight before creating the binding. A blocked preflight returns `ok: false` with the preview in `data` and creates no binding.

For `local_to_remote`, same-name Drive content is never overwritten or merged. Use `bind_existing` for existing same-type objects. Without authority exact content equality is required; explicit authority allows reviewed alignment.

Output is the created binding, including `id`, `driveItemId`, `driveItemName`, `kind`, `localPath`, `status`, exclude rules, timestamps, and error state.

### `app_drive_sync_binding_pause`

Input: `bindingId` required. Returns the paused binding.

### `app_drive_sync_binding_resume`

Input: `bindingId` required. Resumes and catches up the binding, then returns its current state.

### `app_drive_sync_binding_removal_preview`

Input: `bindingId` required and optional `disposition`: `keep_both` (default), `keep_local` (trash cloud), `keep_remote` (trash local), `delete_both`. Returns `bindingId`, `disposition`, both root paths, planned `localPaths` and `remotePaths`, `warnings`, `blockedReason`, and `confirmationToken`. Only managed included contents are eligible for recoverable trash; exclusions and unmanaged contents remain protected. Cloud deletion affects shares and other devices. Changed content invalidates the review.

### `app_drive_sync_binding_remove`

Input: `bindingId` required; optional `disposition` defaults to `keep_both`. Destructive dispositions require the unchanged `confirmationToken` from removal preview. Stops work and persists detachment before cleanup. Returns `{ bindingId, local, remote, errors }`; each side is `retained`, `trashed`, or `failed`. Inspect errors and never report both sides processed on partial failure. Preview and retry unfinished cleanup by the same binding id; completed paths never run again. Generic stop/unbind requests retain both sides.

### `app_drive_sync_binding_exclude_rules_update`

Input:

- `bindingId` required: folder binding id.
- `defaults` required: complete replacement list of enabled recommended rules; may be empty.
- `importedGitignore` required: complete replacement list of imported rules; may be empty.
- `user` required: complete replacement list of user rules; may be empty.

Forced rules such as `.git/` cannot be removed. Returns the updated binding.

### `app_drive_sync_binding_rescan`

Input: `bindingId` required. Runs a complete catch-up scan and returns the refreshed binding.

### `app_drive_sync_conflict_resolve`

Input:

- `conflictId` required: open conflict id from the snapshot.
- `action` required: `keep_local`, `keep_remote`, `keep_both`, `confirm_delete`, or `skip`; it must be an explicit user choice and must appear in the conflict's `availableActions`.

`keep_local` overwrites Drive, `keep_remote` overwrites local, `keep_both` is limited to supported file conflicts, `confirm_delete` propagates a recoverable delete, and `skip` leaves the conflict open. Returns `{ resolved: true }`; call the snapshot tool for refreshed state.

## Drive Link Intake Tools

Use these tools for Synapse `/share/...`, `/sites/...`, and `/files/...` URLs sent by another person. They do not modify remote Drive content.

Share URLs must target `/share/<shareId>` or `/share/<shareId>/items/<itemId>`, optionally followed by `/reader`, `/render`, or `/download`. A trailing slash, query, and fragment are allowed. Missing item ids, empty or dot path segments (including encoded forms), backslashes in paths, and unknown suffixes are rejected rather than falling back to the share root. Password query values and fragments are not path segments.

### `app_drive_link_resolve`

Input:

- `url` required.
- `password` optional: pass the actual password string. MCP parameters do not expand `$ENV_VAR`; read the variable first or ask the user.

Output includes `linkType`, `access`, `root`, and `ref`. When `access.status` is `password_required`, `root.type` may be `protected` and the real file/folder shape is intentionally hidden until a valid password is supplied.

Raw MCP or Codex `--json` event streams may include tool arguments. Do not save or quote logs that contain share or site passwords.

### `app_drive_link_list`

Input:

- `url` required.
- `password` optional.
- `path` optional.
- `itemId` optional.
- `offset` optional.
- `limit` optional.

Output includes `items` and `page`.

For `/share` folders, each file entry includes an `itemId`. Prefer that `itemId` for later `read_text` or `download_file` calls. For `/sites`, use the returned site-relative `path`.
Protected `/share` and `/sites` links require `password`; without it, this tool reports that the link needs a password rather than treating the link as missing.

### `app_drive_link_read_text`

Input:

- `url` required.
- `password` optional.
- `path` optional.
- `itemId` optional.
- `versionId` optional: historical version id (from `app_drive_file_version_list`) to read an earlier version of a `/share/...` text file. Rejected for `/sites` and `/files`.
- `maxBytes` optional.

Use for Markdown, HTML source, JSON, and text, including public TXT, MD, and CSV assets. PDF, Office, and other binary files should use `app_drive_link_download_file`.

For a complete, untruncated Markdown response, `markdownImages` contains each authored image's current `imageId`, 1-based document `index`, `source`, `alt`, and `title`. The field is omitted for truncated or non-Markdown content. Use a current `imageId` to create a whole-image comment.

For `/share` children, prefer `itemId` from `app_drive_link_list`; `path` is primarily for `/sites` assets and share fallback lookup.
Protected `/share` and `/sites` links require `password`; without it, this tool reports that the link needs a password rather than treating the link as missing.

### Owned Markdown annotation tools

These seven tools mirror the shared annotation tools for the current user's owned Markdown documents. They take `itemId` instead of a share URL.

A copied comment link can be either:

- `/share/<shareId>/items/<itemId>#discussion=annotation&code=ABCD` → use `app_drive_link_annotation_*`, pass the URL without the fragment, and match `shortCode`.
- `/console/drive/items/<itemId>?surface=console#discussion=annotation&code=ABCD` → extract `itemId` from the path, use `app_drive_annotation_*`, and match `shortCode`.

The `code` value is the target comment's `shortCode`; list comments first and match it instead of counting positions. Writes still take the returned `threadId` and `commentId`.

- `app_drive_annotation_thread_list` (`itemId` required) returns the same thread/comment shape as the shared list, including `shortCode`, anchors, status and permissions.
- `app_drive_annotation_thread_create` (`itemId`, `target`, `body`, `idempotencyKey`): `target` is visible text or a whole image. For an image, pass `imageId` from the current owner preview projection (`app_drive_item_preview_get`). The server rejects stale, missing or ambiguous targets and notifies related accounts automatically.
- `app_drive_annotation_comment_create` (`itemId`, `threadId`, optional `parentCommentId`, `body`): reply to a thread or a specific comment.
- `app_drive_annotation_comment_update` (`itemId`, `commentId`, `body`): edit a comment authored by the current user.
- `app_drive_annotation_comment_delete` (`itemId`, `commentId`): delete a permitted comment and its descendants; deleting the first comment removes the thread.
- `app_drive_annotation_thread_status_update` (`itemId`, `threadId`, `status: "open" | "resolved"`): only the discussion creator can change status.
- `app_drive_annotation_thread_delete` (`itemId`, `threadId`): delete a permitted thread.

These tools use the current desktop account session and reuse the existing owned-document annotation permissions, anchor resolution, notifications and audit. They do not expose document editing or collaboration-room controls; use the existing file content tools for edits.

### Shared Markdown annotation tools

All seven tools accept:

- `url` required: current Synapse `/share/...` URL.
- `password` optional: used only for this request and never returned.
- `itemId` optional: shared Markdown item id; takes precedence over `path`.
- `path` optional: share-relative Markdown path fallback.

They reject `/sites`, `/files`, folders, and files without either a `.md` name or `text/markdown` / `text/x-markdown` MIME type. They do not expose document editing, presence, or collaboration-room controls.

A copied share comment link may carry `#discussion=annotation&code=ABCD`. Remove the fragment before passing `url`, then match `ABCD` against the comment `shortCode` from the list.

All list and mutation results redact author email addresses as `author.email: null`. In every returned thread, `anchor` is the current authoritative position and `target` preserves the original text or image snapshot. Use `anchor.selectors`, `anchor.positionStatus`, and `anchor.quoteStatus` to inspect the current anchor. There is no manual reassociation operation.

### `app_drive_link_annotation_thread_list`

Returns `{ itemId, canComment, threads }`. `threads` includes every visible cross-version thread, nested comments, authoritative anchors, author-safe metadata with email addresses redacted, and projected thread/comment permissions including `permissions.canChangeStatus`. Every thread has `status: "open" | "resolved"`, independent from anchor position and deletion. Every comment includes a document-scoped `shortCode` such as `A3F9`, displayed as `#A3F9` in the comment rail. When the user refers to a comment by that code, match `shortCode`; list order is not a stable identifier. Writes still take the returned `threadId` and `commentId`.

### `app_drive_link_annotation_thread_create`

Additional input:

- `target` required: either `{ exact, prefix?, suffix? }` visible text, or `{ kind: "image", imageId }` for one whole Markdown image. Obtain `imageId` from a fresh `app_drive_link_read_text` response.
- `body` required: initial comment, at most 4000 characters.
- `idempotencyKey` required: stable 8-128 character key; reuse it when retrying the same creation.

The server resolves the current Markdown projection and version. Missing text or a stale image id returns `DRIVE_ANNOTATION_TARGET_NOT_FOUND`; unresolved text repetition returns `DRIVE_ANNOTATION_TARGET_AMBIGUOUS`. Add visible `prefix` or `suffix` context for text instead of guessing. Image comments cover the whole image only; point and region selection are not supported.

### `app_drive_link_annotation_comment_create`

Additional input: `threadId`, optional `parentCommentId`, and `body` up to 4000 characters. Omit `parentCommentId` for a top-level thread reply.

When the user referenced a comment by its `#ABCD` code and that comment has been addressed, reply “已改” under that comment. The reply receives its own `shortCode`; do not repeat the parent comment's code in the reply body. Mention the processed codes in the final summary instead. Resolving or reopening a discussion remains limited to its creator.

### `app_drive_link_annotation_comment_update`

Additional input: `commentId` and replacement `body` up to 4000 characters. Only the comment author can edit it.

### `app_drive_link_annotation_comment_delete`

Additional input: `commentId`. The author or file owner can delete the selected comment. Deletion also removes all descendant replies regardless of author; deleting the first comment removes the entire thread. Call only when the user explicitly identifies the comment to delete.

### `app_drive_link_annotation_thread_status_update`

Additional input: `threadId` and `status: "open" | "resolved"`. List first and confirm the requested discussion and `permissions.canChangeStatus`. Only the discussion creator can resolve or reopen a discussion, including unlocated threads; file owners, reply authors and users with document edit access cannot unless they created that discussion. Returns the updated thread with `status` and projected permissions. Repeating the same status is idempotent. Resolving preserves comments, replies and anchors; later replies or source changes never reopen it automatically. This does not update document content or document messages.

### `app_drive_link_annotation_thread_delete`

Additional input: `threadId`. The file owner can delete any thread; the thread creator can delete it only when all visible comments belong to that creator. Call only when the user explicitly identifies the thread to delete.

### Document message tools

`app_drive_message_list`, `app_drive_message_create`, `app_drive_message_update`, `app_drive_message_delete`, `app_drive_message_comment_create`, `app_drive_message_comment_update`, and `app_drive_message_comment_delete` manage unanchored messages below Markdown documents. All take `target: { kind: "owned", itemId }` or `target: { kind: "share", url, password?, itemId?, path? }`. Create/update operations take a Markdown `body` of 1–4000 characters. Results include server-sanitized `bodyHtml`; browser image uploads do not add an MCP tool. Message update/delete take `messageId`; reply update/delete take `commentId`; reply create takes `messageId` and optional `parentCommentId`. List returns `canPost`, messages, nested replies and per-entry permissions. Sharing redacts author email. A delete removes the selected entry and every descendant reply. The `comment` segment in these tool names is a stable internal identifier for a reply and does not mean an anchored annotation comment.

### `app_drive_link_materialize`

Input:

- `url` required.
- `password` optional.
- `scope` optional: `entry`, `text`, or `all`.
- `maxFiles` optional.
- `maxBytes` optional.

Writes a local cache directory and returns `localRootPath`, `manifestPath`, `entryPath`, `files`, `skipped`, and `warnings`. Folder entries are included in `files` and the manifest with `kind: "folder"`, including empty folders. The cache write requires local write permission and is audited with the cache root and manifest path.

### `app_drive_link_download_file`

Input:

- `url` required.
- `password` optional.
- `path` optional.
- `itemId` optional.
- `versionId` optional: historical version id (from `app_drive_file_version_list`) to download a specific version of a `/share/...` file. Rejected for `/sites` and `/files`.
- `outputPath` optional: absolute local output path.

Downloads one linked file or public asset. When `outputPath` is omitted, Synapse writes to the Drive link intake cache; that cache write requires local write permission and is audited with the final local path.

For `/share` children, prefer `itemId` from `app_drive_link_list`; for `/sites`, pass the site-relative `path`.
Protected `/share` and `/sites` links require `password`; without it, this tool reports that the link needs a password rather than treating the link as missing.

## Share Tools

Use share tools for `/share/...` links to existing Drive files or folders. Shares can be read-only or editable depending on access settings. Deleted or trashed source items temporarily disable affected share links. Restoring the item reactivates links disabled by that delete operation; manually disabled shares stay disabled.

Use a share by default for a standalone HTML file, including when the user casually calls it a website or site or names a Drive destination folder for the upload. Use a site instead only when the artifact requires a folder or the user explicitly asks to publish the whole folder. Updating the same Drive item changes what the existing `/share/...` link renders; do not create another share for a normal file update.

### `app_drive_share_list`

List current user's Drive share links. Passwords are not returned.

Input:

- `offset` optional.
- `limit` optional.
- `search` optional: match share id, share record id, or item name.

### `app_drive_share_create`

Create or reuse a public Drive share link and return the `/share/...` URL. Existing shares keep their current password, expiry, and access mode unless access settings are supplied.

Input:

- `itemId` required: Drive file or folder item id.
- `passwordEnabled` optional: `true` when the user asks for password protection. Omit it to use the current Synapse version's no-password default for a new share; existing shares keep their current setting when omitted.
- `expiresIn` optional: `3d`, `7d`, `30d`, `1y`, or `forever`. Omit it to use the current Synapse version's default for a new share; existing shares keep their current expiry when omitted.
- `accessMode` optional: `link_read`, `link_edit`, or `specified_users_edit`. Existing shares keep their current mode when omitted.
- `editorEmails` optional: email list for `specified_users_edit`; leave empty for other modes.

### `app_drive_share_disable`

Disable a Drive share link.

Input:

- `shareId` required: Drive share record id, item `activeShareId`, or public share id such as `shr_...`.

## Drive Webpage Share Tools

Use these compatibility-named site tools to create a Drive webpage share at `/sites/<siteId>/`. A webpage share copies the folder at publish or republish time. It does not create a `/share/...` link, does not grant Drive browse or edit access, and does not use `/files/<assetId>` public asset URLs.

Use a site when the publishable artifact is a multi-file folder, build bundle, multi-page site, or HTML that requires local relative assets, or when the user explicitly asks to publish the whole folder as a website or site. A folder containing only `index.html` is valid in the explicit whole-folder case. Merely naming an upload destination folder or casually saying page, website, or site does not request whole-folder publishing; a standalone HTML file still defaults to a normal share.

### `app_drive_site_create`

Create an independent static webpage share from a Drive folder.

Input:

- `sourceFolderItemId` required: Drive folder item id to copy.
- `name` required: site display name.
- `entryPath` optional: HTML entry path inside the folder. Omit when the homepage is `index.html`.
- `accessMode` optional: `public` or `password`. Omit it to use `public` for a new webpage share.
- `password` optional: custom site password. Use only with `accessMode: "password"`. MCP responses never return site passwords; ask for or pass a custom password when the user needs a known value.
- `expiresIn` optional: `3d`, `7d`, `30d`, `1y`, or `forever`. Omit it to use `forever` for a new webpage share.

Output:

- `siteId`: public id used in `/sites/<siteId>/`.
- `url`: public site URL.
- `urlWithPassword`: same as `url` in MCP responses.
- `password`: always `null` in MCP responses.

### `app_drive_site_list`

List the current user's Drive webpage shares.

Input:

- `offset` optional.
- `limit` optional.
- `search` optional: match site name, site id, source folder, or entry path.
- `status` optional: `active`, `disabled`, `expired`, `deleted`, `failed`, or `all`.

Output:

- Returns published site metadata. Site tool results never include passwords: `password` is `null`, and `urlWithPassword` is the same as `url`.

### `app_drive_site_update_access`

Update site access mode and expiry without republishing files.

Input:

- `siteId` required.
- `accessMode` required: `public` or `password`.
- `password` optional: custom site password. Use only with `accessMode: "password"`. MCP responses never return site passwords; ask for or pass a custom password when the user needs a known value.
- `expiresIn` required: `3d`, `7d`, `30d`, `1y`, or `forever`.

### `app_drive_site_disable`

Disable public access to a site while keeping its record and deployment.

Input:

- `siteId` required.

### `app_drive_site_enable`

Restore public access to a disabled site.

Input:

- `siteId` required.

### `app_drive_site_delete`

Delete a published site and make its `/sites/<siteId>/` URL inaccessible.

Input:

- `siteId` required.

### `app_drive_site_republish`

Copy the remembered source folder into a new site deployment. Use the existing `siteId` after updating that source folder; republishing preserves the public site URL. The active deployment switches only after success, so a failed republish leaves the previous deployment online.

Input:

- `siteId` required.
- `entryPath` optional: replacement HTML entry path inside the source folder.

## File Version & Change History Tools

Read-only version listing, text change diffing, and historical version reading are available for both owned Drive files and accessible `/share/...` links (including password-protected shares after supplying `password`). Restoring and deleting historical versions remain owner-only.

### `app_drive_file_version_list`

List historical versions for an owned or shared Drive file, optionally filtered by change source or creation time window.

Input (supply either `target` or `itemId`, not both):

- `target` optional: `{ kind: "owned", itemId }` or `{ kind: "share", url, password?, itemId?, path? }`.
- `itemId` optional: owned Drive file item id shortcut.
- `source` optional: `upload`, `online_edit`, `collaboration`, or `restore`.
- `createdAfter` optional: inclusive ISO-8601 lower bound for version creation time.
- `createdBefore` optional: inclusive ISO-8601 upper bound for version creation time.
- `offset` optional.
- `limit` optional (up to 100).

Output includes `items`, `total`, `page`, optional `precedingVersion` (immediately preceding comparable version before the oldest returned item when filtered or paginated), and `changesUrl`. Shared results redact `createdBy` to `null` and omit `deletePending` rows. Pagination: offset-based; continue with `page.nextOffset` while `page.hasMore`.

### `app_drive_file_change_diff_get`

Read structured line-level text diffs and unified diff hunks for an owned or shared Markdown, plain-text, or HTML source file (up to 1 MiB per compared version).

Input (supply either `target` or `itemId`, not both):

- `target` optional: `{ kind: "owned", itemId }` or `{ kind: "share", url, password?, itemId?, path? }`.
- `itemId` optional: owned Drive file item id shortcut.
- `versionId` optional (single-change mode): diff this version against its immediately preceding comparable version. Omit all version/filter parameters to inspect the latest version's change.
- `baseVersionId` optional (range mode): baseline version id, or `"__empty__"` for before creation.
- `targetVersionId` optional (range mode): target version id to compare against `baseVersionId`.
- `recentCount` optional (overview mode, `1`–`10`): return `revisions[]` with per-revision `+/-` stats and edited Markdown `sectionHeadings` across the latest N matching revisions in one call (mutually exclusive with `versionId` / `baseVersionId` / `targetVersionId`).
- `source` / `createdAfter` / `createdBefore` optional (period/overview mode): filter matching versions in the window (mutually exclusive with `versionId` / `baseVersionId` / `targetVersionId`).
- `contextLines` optional: unchanged context lines per hunk (`0`–`10`, default `3`).
- `summaryOnly` optional: when `true`, returns stats and hunk headers (including Markdown `sectionHeading`) without unified diff body lines.
- `hunkOffset` optional: zero-based hunk offset (default `0`).
- `hunkLimit` optional: hunks per page (`1`–`50`, default `20`).
- `maxBytes` optional: UTF-8 byte cap on returned hunk patches (`512`–`131072`, default `65536`).

Output includes `itemId`, `name`, `previewKind`, `mode` (`single` | `range` | `period` | `overview`), `baseVersion`, `targetVersion`, `coveredVersionCount`, `isReversed`, `identical`, `stats` (`additions`, `deletions`, `totalHunks`), `hunks` (each with optional Markdown `sectionHeading`), optional `revisions` (in `overview` mode), `page` (`hunkOffset`, `hunkLimit`, `hasMoreHunks`, `nextHunkOffset`), `truncated`, and `changesUrl`. Pagination: offset-based; continue with `page.nextHunkOffset` while `page.hasMoreHunks`.

### `app_drive_file_version_download_create`

Download a specific Drive file version that is not pending cleanup to a local path. This writes to local filesystem and requires write permission.

Input:

- `itemId` required: Drive file item id.
- `versionId` required.
- `outputPath` required: absolute local output path.

### `app_drive_file_version_restore`

Restore a non-current historical version that is not pending cleanup as the current file version.

Input:

- `itemId` required: Drive file item id.
- `versionId` required.

### `app_drive_file_version_delete`

Delete a non-current historical file version that is not pending cleanup. Current versions cannot be deleted.

Input:

- `itemId` required: Drive file item id.
- `versionId` required.

Output:

- `ok`: `true` when the delete request was accepted.
- `deletePending`: optional. When `true`, physical cleanup is still pending; report it as cleanup in progress.

## Usage And Reorganization Tools

Use these tools before reorganizing Drive content. Classify primarily from metadata; read file content only for a small number of necessary text candidates.

### `app_drive_usage_get`

Get Drive quota usage for the current user.

Input: none.

### `app_drive_stats_get`

Get Drive item counts and quota usage for the current user.

Input: none.

### `app_drive_item_tree_list`

Recursively list or search owned Drive metadata without reading contents. Excludes trash, public assets and their pending uploads. No search fields preserves the existing tree order.

Input:

- `parentId` optional: folder item id. Search its descendants; omit or pass `null` for the whole ordinary Drive.
- `query` optional: up to 200 characters. Literal filename/extension matching, NFKC and case normalization; all whitespace-separated terms must match. No content, regex or path search.
- `fileType` optional: `folder`, `document`, `image`, `archive`, `other`.
- `updatedAfter` optional: inclusive ISO timestamp with timezone.
- `shareStatus` optional: `shared` (enabled, unexpired) or `private` (including disabled or expired shares).
- `sort` optional: `relevance` (exact name, prefix, then other matches), `modified` (newest first), `name` (ascending). Stable item ID breaks ties.
- `offset` optional: non-negative integer offset within the filtered results.
- `limit` optional: positive integer page size. MCP searches default to 20; unfiltered tree listing retains the server default of 500. Explicit values are capped by the server.

Filtering and sorting happen before counts and pagination. Results contain `items` (with `path`, `depth` and optional `ancestors`), `total`, `fileCount`, `folderCount`, `hasMore`, `nextOffset`. Continue while `hasMore`; restart at zero after changing any condition. Re-read by item ID before navigating or mutating a result.

When any search condition (`query`, type, time, sharing or sort) is supplied, the MCP result also contains normalized `search` conditions (including `parentId`) and per-item `resultNumber` (offset + position + 1) and `previewUrl`. The preview is an authenticated owner URL generated by the existing account client, not a public share or a browser snapshot. It creates no share and reads no body. Original counts, IDs, paths, timestamps and continuation fields are preserved; unfiltered organization/tree results keep their existing shape. Follow-ups refer to the IDs in the last displayed list, not a fresh ranking. Retain explicit scope/filters when trying alternative non-exact filename keywords; no server fallback or full-text/semantic search occurs.

### `app_drive_folder_path_ensure`

Create or reuse a nested Drive folder path. Fails if any segment collides with an existing file.

Input:

- `segments` required: folder names from parent to leaf.
- `parentId` optional: folder item id. Omit or pass `null` for Drive root.

### `app_drive_reorganization_preview`

Validate a Drive reorganization plan and return a `planId`. This does not move files or read file contents.

Input:

- `moves` required: array of objects with:
  - `itemId` required: Drive item id to move.
  - `targetParentId` required: target folder id, or `null` for Drive root.

### `app_drive_reorganization_apply`

Apply a previously previewed Drive reorganization plan. Raw moves are not accepted.

Input:

- `planId` required: id returned by `app_drive_reorganization_preview`.

## Public Asset Tools

Use these tools for explicit Drive-backed `公开素材`, `图床`, `外链`, `直链`, `public asset`, or `direct link` requests. These assets belong to the current user, consume Drive quota, appear in the user's public-asset list, and are distinct from browser-editor `/object/<objectId>` uploads. Public assets support PNG/JPG/JPEG/GIF/WebP/AVIF/ICO images and PDF/DOCX/XLSX/PPTX/TXT/MD/CSV documents, do not support SVG, are flat, allow duplicate names, and use stable `/files/<assetId>` URLs.

Natural language mapping:

- `上传到公开素材` / `上传到图床` / `生成直链` / `生成外链` / `public asset` / `direct link` -> `app_drive_direct_link_upload`
- `重命名公开素材` / `重命名图床素材` / `rename public asset` -> `app_drive_direct_link_rename`
- `分享云盘文件` -> `app_drive_share_create`

### `app_drive_direct_link_upload`

Upload a supported image or document and create a new public asset id and URL.

Input:

- `filePath` required: absolute local file path. Supported formats are PNG/JPG/JPEG/GIF/WebP/AVIF/ICO/PDF/DOCX/XLSX/PPTX/TXT/MD/CSV; SVG is not supported.
- `name` optional: display name; defaults to local basename.
- `mimeType` optional: supported MIME type; inferred from the local `filePath` extension when omitted.

### `app_drive_direct_link_list`

List current user's public assets. Access logs are not returned.

Input:

- `offset` optional.
- `limit` optional.
- `search` optional: match public asset name or asset id.

### `app_drive_direct_link_get`

Get one public asset without access-log detail.

Input:

- `assetId` required.

### `app_drive_direct_link_update`

Replace a public asset while preserving the same `/files/<assetId>` URL. Images can replace images, and documents can replace documents; the two categories cannot replace each other. Supported formats are PNG/JPG/JPEG/GIF/WebP/AVIF/ICO/PDF/DOCX/XLSX/PPTX/TXT/MD/CSV; SVG is not supported.

Input:

- `assetId` required.
- `filePath` required: absolute local replacement file path.
- `name` optional.
- `mimeType` optional: supported MIME type inferred from the local `filePath` extension when omitted.

### `app_drive_direct_link_rename`

Rename a public asset while preserving the same `/files/<assetId>` URL.

Input:

- `assetId` required.
- `name` required: new public asset display name.

### `app_drive_direct_link_delete`

Move a public asset to Drive trash. Its public URL returns 404 until restored.

Input:

- `assetId` required.

### `app_drive_direct_link_restore`

Restore a trashed public asset and make the same public URL available again.

Input:

- `assetId` required.

## Trash Tools

### `app_drive_trash_list`

List user-visible Drive trash, including normal Drive files and public assets. Rows from this list can be restored with `app_drive_item_restore`; keep `kind` and `assetId` for public asset rows.

Input:

- `offset` optional.
- `limit` optional.
- `search` optional: match item name, original path, or public asset id.

### `app_drive_trash_delete`

Hide a trashed Drive item from the user. Admins can still see and restore it.

Input:

- `itemId` required.

### `app_drive_item_restore`

Restore a Drive item from trash. For public asset rows returned by `app_drive_trash_list`, pass `kind: "public_asset"` and the row `assetId`.

Input:

- `itemId` required.
- `kind` optional. Pass the row value from `app_drive_trash_list`; supported values are `normal` and `public_asset`.
- `assetId` required when `kind` is `public_asset`.

## Safety Notes

- Public asset access logs are admin-only and are not available through MCP.
- Do not reveal COS AK, SK, Authorization headers, local secrets, share or site passwords from list results, or presigned upload URLs.
- Before deleting a file, folder, public asset, trash item, or disabling a share, make sure the user asked for that operation clearly.
- Use `app_drive_reorganization_preview` before `app_drive_reorganization_apply`; apply only with the returned `planId`.

## Explicit Initial Alignment

`authority: "local" | "remote"` is valid only with `direction: "bind_existing"`. Never infer authority from a generic sync request. The chosen side replaces differing included files and removes target-only included entries through recoverable trash. Subsequent sync remains bidirectional. Excluded entries are not touched; type collisions and trashing folders containing exclusions are blocked.

Pass preview's `confirmationToken` unchanged to create after the user approves that plan. Account, scope, authority, identity, or content changes require a fresh preview. Optional `replaceBindingId` replaces an owned same-kind binding only after alignment succeeds. Interrupted authority execution remains paused and requires review again; an existing paused/error record is not a successful sync.

## Automatic discussion notifications

The existing annotation-thread creation, annotation reply, message creation, and message reply tools automatically notify the owner and relevant participants after committing. There is no separate notification parameter or tool. Recipients are deduplicated, the actor is excluded, and existing access checks remain authoritative. Editing/deleting/resolving/reopening does not notify. Do not send a duplicate notification or expose another participant's share context.

Discussion notifications may include an event-time plain-text snapshot of the full detail title, new content (500 code points), original quote and replied-to content (200 each), and replied-to author. Image comments include only a description, never an image resource URL. Short notification bodies contain 120 code points of new content and up to 60 of context. Missing snapshots on old notifications are expected; snapshots are not current document contents and must not be used to relocate anchors.
