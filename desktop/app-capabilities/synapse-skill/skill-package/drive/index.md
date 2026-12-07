# Synapse Drive MCP

> **Reaching Synapse tools.** The Synapse MCP server publishes only two tools, `search` and `invoke`. Call `search` first with the user's intent or the exact `app_*` name, then call `invoke` with the exact name and the `arguments` described by the `inputSchema` that `search` returned. Never guess a name or arguments. In Synapse Agent conversations the same two tools appear as `mcp__synapse-tool-router__search` and `mcp__synapse-tool-router__invoke`.

Use Synapse Drive MCP tools when the user wants to find files by name or extension, filter or refine file search results, upload, keep a local file or folder synchronized, open, preview, download, share, manage comments on a shared Markdown document, publish a static site, organize, delete, restore, or create Drive-backed public asset links in Synapse Drive.

## Cloud Document And Storage Terminology

When the user says “云文档”, “在线文档”, “云盘”, “云存储”, “云空间”, “网盘”, or an equivalent generic cloud file storage term, treat it as Synapse Drive unless they explicitly name another cloud storage or document platform. This includes possessive forms such as “我的云空间”. Do not ask which platform they mean solely because they used these words. Follow the requested operation:

- “帮我找 / 搜索云盘文件”: use `app_drive_item_tree_list` with filename keywords and the requested metadata filters; follow **Finding Files**.
- “看看云文档 / 网盘上有什么文件”: list the relevant Drive folder with `app_drive_item_list`, using root when no folder is named and paginating as needed.
- “把某个文件传到我的云存储 / 云空间里”: resolve the local file and upload it with `app_drive_file_upload`, following **Upload Destination Selection**.
- “获取某一个云文档的分享链接”: resolve the owned Drive item, then use `app_drive_share_create` to create or reuse its share and return the URL. Write the URL itself out as SKILL.md's link rule requires — on its own line, never inside a table.
- “把我的 xxxx 文件存成在线文档”: save the named file in Drive through the existing upload flow. Preserve its format unless the user explicitly requests a supported conversion; “在线文档” alone does not imply a new document type.
- “看看我的云空间还剩多少容量”: use `app_drive_usage_get`.

These names alone do not authorize publishing a share or site, creating a public asset, or binding persistent local sync. If the user explicitly names another platform, do not route that request to Synapse Drive.

## Personal Browsing History

Desktop Drive's “浏览历史” drawer is a private UI feature, separate from owned-file search, share management and version history. It lists successful browser visits belonging to the account signed into that browser; repeated opens remain separate records. Its unified search matches title, link and available author identity, with an optional content-type filter. Clicking an entry opens its original link in the system default browser and rechecks its access permissions there.

Browsing-history list and clear operations are UI-private IPC, not MCP tools. Do not invent history tools, use administrator access logs, or enumerate other users' files to reconstruct browsing history. Existing `app_drive_item_tree_list` searches owned files, not the user's browsing history.

Clearing history erases its title, link and author search snapshots. A detail-free event receipt remains only to prevent a delayed retry from restoring a cleared record; a real new visit always receives a new event identity.

## Finding Files

### Choose the operation

“帮我找、找一下、找找、搜索、查找” a file in Synapse Drive means `app_drive_item_tree_list`, not a root-only listing or a single-item get without an ID. Reach it through `search` with `domain: "drive"` and the user's file-finding intent, then `invoke` its returned schema. “云盘里有哪些文件” is browsing with `app_drive_item_list`. “分享链接有哪些” is `app_drive_share_list`; “已分享的文档” is a file search with `shareStatus: "shared"`. Trash, public assets and version history use their own existing tools. An explicitly named other cloud platform or local filesystem is not Synapse Drive.

### Translate the request

Extract only filename/extension terms into `query`; do not send the whole user sentence, folder names, dates or “已分享” as filename keywords. Matching is literal, case-insensitive NFKC normalization, with all whitespace-separated terms required. Preserve exact quoted filenames. Use the supplied schema; do not invent full-text, fuzzy, synonym, extension-array or date-end parameters.

- Scope: omit `parentId` for the whole ordinary Drive. A named folder must first be resolved using `fileType: "folder"`, its full path or `app_drive_item_list`. Confirm ambiguous same-name folders by their paths, then pass the selected folder ID. `parentId` searches descendants. Do not put a path in `query` or silently substitute the current browsing folder for a requested Drive-wide search.
- Type: map documents, images, archives and folders to `fileType`. A specific extension such as PDF also needs a filename term `.pdf`; combine with other terms, for example `query: "合同 .pdf", fileType: "document"`. Verify the final extension in returned names before describing them as PDFs: substring matching can also find `合同.pdf.md`. Do not present `total` as an exact extension count if some rows have not been checked.
- Time: turn “今天 / 最近 7 天 / 最近 30 天” into inclusive `updatedAfter` using the trusted current date/time and user's timezone. Match the desktop convention: local midnight today minus N−1 days. Use `sort: "modified"` for “最近 / 最新”, otherwise relevance. This filters last modification time, not upload/creation/share time. A fixed interval such as “上周” requires an unsupported upper bound; explain that limitation rather than silently treating it as “since last Monday”.
- Sharing: “已分享” means an enabled, unexpired share, using `shareStatus: "shared"`; “未分享” uses `private`. If the user explicitly means historically shared, including expired/disabled links, explain that this filter only describes current sharing and use the existing share listing if appropriate. Never create a share merely to search or deliver an owner preview.
- Pagination: use `limit: 20` initially (the MCP search default), retain all conditions and continue with `nextOffset` while `hasMore`. Restart at zero after a condition changes. Counts describe the full filtered set, not just the returned page. Do not claim no match after inspecting only a root listing or an incomplete folder-resolution page.

For “找最近一周已分享的文档”, omit `query` unless there is a filename clue, set `fileType: "document"`, `shareStatus: "shared"`, the local seven-day `updatedAfter`, `sort: "modified"`, and `limit: 20`. For “在项目资料文件夹里找设计方案”, resolve the folder identity first, then search its descendants with `query: "设计方案"`. Neither request authorizes reading file bodies.

### Handle missing or ambiguous results

Keep the user's explicit folder, type, time and sharing constraints throughout. If a non-exact name clue has no match, try at most two additional filename variants: split a phrase into terms (`设计方案` → `设计 方案`) or use a familiar abbreviation (`产品需求文档` → `PRD`). Explain which alternative terms were tried; literal matches do not prove semantic equivalence. Do not rewrite an exact quoted filename, silently relax filters, expand the folder, download every file or loop through the entire Drive. If still empty, state the searched scope/conditions and offer a specific change. A failed request is an error, not “no files”. Filename lookup does not provide full-text or semantic search; do not read bodies to simulate it.

### Present and continue

Search responses include normalized `search` conditions and, on each item, `resultNumber`, `id`, `name`, `path`, `updatedAt`, and an authenticated owner `previewUrl`. Show a small numbered list with the actual filename, full path and update time; write the returned preview URL itself on its own line, following the main Skill's link rule. Never invent a URL, convert it to a public share, call browser preview snapshots to obtain links or open every result automatically. Distinguish same-name results with their paths. Say how many matched and whether more pages remain without dumping all pages by default.

For “打开第二个”, use the most recently displayed result-to-ID mapping, re-read the selected item with `app_drive_item_get` to check that it is still available, then reuse its owner preview link or existing open flow. Do not rerun search and reinterpret the same position after reordering. If the intended list is ambiguous or unavailable, ask which path. For “再找最近一个月的”, retain the previous filename, folder, type and sharing constraints, replace only the time condition, and restart at offset zero. Later mutations use the selected item ID after revalidation, never a same-name guess. Keep this context in the existing conversation; no hidden persistent search history or cross-account state.

## Scope

New Markdown annotation threads, document messages, and their replies automatically notify related accounts on the server. Do not send a second System Notifier message for the same creation. Editing, deleting, resolving, and reopening do not notify; historical creations are not backfilled. Notifications contain plain-text excerpts, an optional event-time context snapshot, and an exact discussion link subject to the current document and original share access. The snapshot includes a full detail title, up to 500 code points of new content, and up to 200 each of the original quote and replied-to content, with the replied-to author. Image comments include only a description, never an image resource URL. Missing snapshots on old notifications are expected; snapshots are not current document contents and must not be used to relocate anchors. Legacy participation without a recorded share can still receive new-reply notifications, but its link can be unavailable; do not create or choose another share to work around this.

Annotation comments carry a document-scoped `shortCode` such as `#A3F9`, shown in the document comment rail. Copied comment links carry it as `#discussion=annotation&code=A3F9`. For a `/share/...` link, remove the fragment and call `app_drive_link_annotation_thread_list`; for a `/console/drive/items/<itemId>` link, extract `itemId` and call `app_drive_annotation_thread_list`. Match `shortCode`; never infer the target from list position. Use the returned `threadId` and `commentId` for writes. After addressing a referenced comment, reply “已改” under it; do not repeat the parent code in the reply body, and list the processed codes in the final summary. Resolve or reopen remains limited to the discussion creator.

Use these tools only for Synapse Drive:

- `app_drive_item_list`
- `app_drive_item_get`
- `app_drive_file_upload`
- `app_drive_file_replace_preview`
- `app_drive_file_replace_apply`
- `app_drive_folder_upload`
- `app_drive_folder_create`
- `app_drive_item_rename`
- `app_drive_item_move`
- `app_drive_item_delete`
- `app_drive_item_preview_get`
- `app_drive_file_content_inspect`
- `app_drive_file_content_read_chunk`
- `app_drive_file_content_patch`
- `app_drive_file_download_create`
- `app_drive_file_version_list`
- `app_drive_file_change_diff_get`
- `app_drive_file_version_download_create`
- `app_drive_file_version_restore`
- `app_drive_file_version_delete`
- `app_drive_link_resolve`
- `app_drive_link_list`
- `app_drive_link_read_text`
- `app_drive_link_annotation_thread_list`
- `app_drive_link_annotation_thread_create`
- `app_drive_link_annotation_comment_create`
- `app_drive_link_annotation_comment_update`
- `app_drive_link_annotation_comment_delete`
- `app_drive_link_annotation_thread_status_update`
- `app_drive_link_annotation_thread_delete`
- `app_drive_annotation_thread_list`
- `app_drive_annotation_thread_create`
- `app_drive_annotation_comment_create`
- `app_drive_annotation_comment_update`
- `app_drive_annotation_comment_delete`
- `app_drive_annotation_thread_status_update`
- `app_drive_annotation_thread_delete`
- `app_drive_message_list`
- `app_drive_message_create`
- `app_drive_message_update`
- `app_drive_message_delete`
- `app_drive_message_comment_create`
- `app_drive_message_comment_update`
- `app_drive_message_comment_delete`
- `app_drive_link_materialize`
- `app_drive_link_download_file`
- `app_drive_folder_zip_create`
- `app_drive_share_list`
- `app_drive_share_create`
- `app_drive_share_disable`
- `app_drive_site_create`
- `app_drive_site_list`
- `app_drive_site_update_access`
- `app_drive_site_disable`
- `app_drive_site_enable`
- `app_drive_site_delete`
- `app_drive_site_republish`
- `app_drive_usage_get`
- `app_drive_stats_get`
- `app_drive_item_tree_list`
- `app_drive_folder_path_ensure`
- `app_drive_reorganization_preview`
- `app_drive_reorganization_apply`
- `app_drive_sync_snapshot_get`
- `app_drive_sync_binding_preview`
- `app_drive_sync_binding_create`
- `app_drive_sync_binding_pause`
- `app_drive_sync_binding_resume`
- `app_drive_sync_binding_removal_preview`
- `app_drive_sync_binding_remove`
- `app_drive_sync_binding_exclude_rules_update`
- `app_drive_sync_binding_rescan`
- `app_drive_sync_conflict_resolve`
- `app_drive_direct_link_upload`
- `app_drive_direct_link_list`
- `app_drive_direct_link_get`
- `app_drive_direct_link_update`
- `app_drive_direct_link_rename`
- `app_drive_direct_link_delete`
- `app_drive_direct_link_restore`
- `app_drive_trash_list`
- `app_drive_trash_delete`
- `app_drive_item_restore`

Do not use this skill for database records, Resource Repository resources, Automation schedules/items, workflow definitions, provider settings, or general local file editing unrelated to a Drive operation.

Markdown realtime collaboration, presence, collaboration-room control, and shared-document content editing remain browser UI capabilities. Drive MCP can manage comments only through the seven `app_drive_link_annotation_*` tools for shared Markdown documents identified by a `.md` name or `text/markdown` / `text/x-markdown` MIME type. These annotation calls do not join a browser collaboration room. Edits to an owned saved text file use `app_drive_file_content_patch` on its inspected version.

Images pasted, dropped, or selected in the browser Markdown/MDX editor use a separate platform-owned `/object/<objectId>` store and do not consume user Drive quota. This browser-only convenience has no MCP upload, list, migration, or ownership tool. MCP uploads continue to follow the local Markdown, HTML, and explicit public-asset rules below.

## One-Time Upload Versus Persistent Sync

Choose the route from the user's actual intent before calling any write tool.

- “Upload to Drive”, “send to Drive”, or equivalent wording without a continuing relationship means a one-time upload. Use `app_drive_file_upload` or `app_drive_folder_upload`. These tools never create a sync binding.
- “Sync”, “keep synchronized”, “continuous sync”, “upload and sync”, “bind to Drive”, or equivalent wording about a local file, folder, or path means persistent local sync. Call `app_drive_sync_binding_preview`, then `app_drive_sync_binding_create`. Do not call an ordinary upload tool as a shortcut.
- Judge continuity from the whole request, not one keyword. “以后改了云盘也更新”, “自动跟着变”, “镜像这个目录”, and “挂到云盘” express a continuing relationship and therefore mean sync. “备份”, “存到云盘”, “归档”, or “自动上传” alone can mean either one-time upload or continuing sync; ask one concise question: “只上传这一次，还是以后本地变化也持续同步？”
- An explicit sync request already authorizes choosing the sync workflow; do not ask a redundant “upload or sync?” question. Normal MCP permission or high-risk approval still applies.
- “Synchronize the live site”, “update the published site”, or equivalent wording about an existing `/sites/...` publication means update its Drive source and use `app_drive_site_republish`. It is not a local filesystem sync request unless the user explicitly identifies a local path and asks for a continuing Drive relationship.

## Local File And Folder Sync Flow

Use this flow for one or more local files, folders, or paths.

1. Resolve each input to a stable absolute path.
   - A normal path may be resolved against the Agent's workspace.
   - A dragged or attached file is eligible only when the Agent can identify its original stable filesystem path.
   - If the Agent receives only attachment bytes, an opaque reference, or a temporary/cache path, ask for the original local path. Never bind a temporary upload or Agent cache.
2. Choose the Drive parent.
   - When the user names a Drive folder path, call `app_drive_folder_path_ensure` first and use its item id as `targetParentId`.
   - Otherwise omit `targetParentId` or pass `null` to use Drive root.
   - For `local_to_remote`, omit `name` to use the local basename unless the user requests another Drive name.
   - For `remote_to_local` or `bind_existing`, resolve the user's Drive name or path to an owned item id. Use `app_drive_item_tree_list` with pagination for a Drive-wide name/path lookup, or traverse the stated parent path with `app_drive_item_list`. Match the full path when one was given. If zero items match, report that; if multiple plausible items match, show the shortest distinguishing paths and ask which one instead of guessing.
3. Check the selected Drive parent for an existing same-name item with `app_drive_item_list`, following pagination when needed.
   - When no same-name item exists, call `app_drive_sync_binding_preview` with `direction: "local_to_remote"`, then create only if the preview is not blocked.
   - When a same-name item of the same type exists, call preview with `direction: "bind_existing"` and its `driveItemId`. Without authority, create only when content matches exactly. If the user explicitly chooses one side, pass authority (`local` or `remote`), show alignment changes, and pass the reviewed confirmationToken to create.
   - When content differs or file/folder types conflict, do not overwrite or merge. Ask the user to choose another Drive name/location or explicitly reconcile the two sides.
4. Always call `app_drive_sync_binding_preview` before `app_drive_sync_binding_create`. Creation repeats the full preflight; a blocked create result is authoritative and must not be bypassed. For a ready preview, summarize `initialTransfer` before high-risk creation: report file/folder counts and total bytes, mention when `truncated` means only the first 200 entries are shown, and provide the entry list when the user asks what will change.
5. A folder creates one recursive binding for its included subtree. `.git/` and Synapse transfer files remain forcibly excluded. Recommended defaults are enabled unless explicitly changed. `importGitignore: true` copies the root `.gitignore` rules once; later `.gitignore` edits do not change the stored rules.
6. For multiple unrelated inputs, process each path independently and sequentially. Keep successful bindings when a later path fails, do not roll them back, and report successes and failures together.
7. After creation, report the local path, Drive item, binding id, and current status. Explain that syncing runs while the Synapse client is open, logged in, and online.

Use `remote_to_local` only when the user selects an existing owned Drive item and a new safe local destination. Shared items owned by another user cannot be synchronized.

## Sync Lifecycle And Conflicts

Background sync batches owned item metadata, complete parent chains and change pages automatically. Each binding keeps its own cursor, pagination, retention recovery and errors; one failed read does not mean the item was deleted. Respect the recorded retry time after rate limiting instead of repeatedly polling, rescanning or recreating bindings. Alignment still hashes every included file and rechecks current versions before writing. These internal reads add no public MCP tool; use the existing sync tools below.

The desktop file list shows clickable sharing and local-sync Tags beside item names. A child may inherit its folder's binding: “管理文件夹同步” refers to that entire binding, not a separate child binding. “已排除同步” means its relative path is excluded by that binding's rules; “含同步项” means only listed descendants are bound. These labels describe the current account on this computer, not all devices. Resolve relationships by item/ancestor IDs and the snapshot's exclude rules, never by matching names or treating a failed snapshot/ancestry read as no binding. Conflicts affect their paths and descendants; an aggregate binding conflict does not mean every child conflicts.

- Call `app_drive_sync_snapshot_get` for binding status, current operations, health, and conflicts. Resolve phrases such as “这个项目”, “刚才那个同步”, a local path, or a Drive item name against the snapshot's binding id, normalized `localPath`, and Drive item metadata. Act directly only on one unambiguous match; otherwise ask the user to choose from the matching local and Drive paths.
- Pause with `app_drive_sync_binding_pause`; resume and catch up with `app_drive_sync_binding_resume`.
- Use `app_drive_sync_binding_rescan` for “sync now”, “check again”, or a complete manual catch-up.
- `app_drive_sync_binding_remove` defaults to `keep_both`, detaching the relationship while retaining both sides. For `keep_local` (trash cloud), `keep_remote` (trash local), or `delete_both`, first call `app_drive_sync_binding_removal_preview`, explain the listed paths, protected contents and cross-device/share impact, then submit its unchanged `confirmationToken` and disposition. Never infer deletion from “stop sync” or “解除同步”.
- Check separate `local`, `remote` and `errors` results. A partial failure is detached already: do not resume/recreate the relationship to retry cleanup. Preview and retry by the same binding id; completed paths are not processed again. Changed pending contents are protected.
- To remap an existing relationship, preview/create with `replaceBindingId`, the new same-kind target and an explicit one-time authority; preserve old files. A failed remap can leave paused old/new records; report the actual states and review again rather than claim file rollback or repeat the old decision.
- Replace editable folder rules with `app_drive_sync_binding_exclude_rules_update`; preserve any rule groups the user did not ask to change by copying them from the current binding snapshot.
- Never guess a conflict resolution. Use `app_drive_sync_conflict_resolve` only after the user explicitly selects an available action:
  - `keep_local` overwrites the Drive side with the local state.
  - `keep_remote` overwrites the local side with the Drive state.
  - `keep_both` keeps conflict copies and is available only for supported file conflicts.
  - `confirm_delete` propagates the deletion to the remaining side using recoverable trash behavior.
  - `skip` leaves the conflict open.
- After lifecycle or conflict operations, call `app_drive_sync_snapshot_get` when the user needs the refreshed state.
- For multiple bindings or conflicts, resolve the complete target set first, then apply the existing single-item tools sequentially. Keep successful operations when a later item fails and report successes, failures, and skipped items together. A request such as “所有当前冲突都以本地为准” is an explicit choice for that stated set, but apply it only where `keep_local` appears in each conflict's `availableActions`.

To change a local root or Drive target, resolve existing same-type objects and use bind_existing with explicit authority and replaceBindingId. Preserve all editable rule groups. Preview the replacement and present its changes, then create with the reviewed confirmationToken. The service pauses the old binding before validation and removes it only after successful alignment. Failure keeps paused records; do not claim atomic rollback or resume overlapping bindings. Remove the unwanted relationship before retrying. A previously paused binding stays paused after replacement.

## Drive Link Intake Flow

When the user provides a Synapse `/share/...`, `/sites/...`, or `/files/...` URL, use Drive Link tools instead of owner Drive item tools.

1. Call `app_drive_link_resolve` with `url` and optional `password`.
   - `password` must be the actual password string. MCP parameters do not expand `$ENV_VAR`; read the variable in your own runtime first, or ask the user for the password.
   - If `access.status` is `password_required`, stop and ask for the password. A protected result may use `root.type: "protected"` until access is unlocked.
   - `app_drive_link_list`, `app_drive_link_read_text`, and `app_drive_link_download_file` also report password-required protected links; do not treat that as a missing file.
2. If the result is a folder or site, call `app_drive_link_list` before reading content.
3. For Markdown, HTML source, JSON, or text, call `app_drive_link_read_text`. For `/share` children, prefer the `itemId` returned by `app_drive_link_list`; use `path` mainly for `/sites` assets or as a share fallback.
4. For HTML prototypes, folders, images, or binary attachments that need local inspection, call `app_drive_link_materialize`. The returned `files` and manifest include materialized folders, including empty folders. This writes to the local Drive link intake cache and is subject to local write permission and audit.
5. For one specific linked file or public asset, call `app_drive_link_download_file`. For `/share` children, prefer the listed `itemId`; for `/sites`, pass the site-relative `path`.

For comments on a `/share/...` Markdown document identified by a `.md` name or Markdown MIME type, use the annotation tools with the same `url`, optional `password`, and optional `itemId` or `path`. `itemId` takes precedence over `path`.

For unanchored messages below an owned or shared Markdown document, use `app_drive_message_*` tools. Pass `target: { kind: "owned", itemId }` for your own file or `target: { kind: "share", url, password?, itemId?, path? }` for a shared file. List first to obtain message/reply ids and permissions. Message and reply bodies support Markdown, at most 4000 characters. Results include server-sanitized `bodyHtml`; `body` remains the original Markdown. Image uploads are browser-only; no MCP image upload tool is provided. Reply with `messageId` and optional `parentCommentId` for any depth. Editing requires authorship; deletion requires authorship or file ownership and removes all descendants. Confirm the exact target before deletion.

In user requests, “留言” / “留个言” means an unanchored message below the document; “在这段原文上评论” / “正文批注” means an annotation anchored to selected text. Do not create an annotation thread for a request to leave a message below the document.

- List threads before acting so ids and current permissions are fresh. The list includes all visible cross-version threads, nested comments, anchors, and per-comment permissions.
- Treat `thread.anchor` as the current authoritative position. `thread.target` preserves the original text or image snapshot. Link annotation list and mutation results always return `author.email: null`; use the author id or handle for identity.
- For a new text thread, pass visible text as `target.exact`; add `prefix` and/or `suffix` when the exact text repeats. For a whole-image thread, first call `app_drive_link_read_text`, take the current `imageId` from `markdownImages`, then pass `target: { kind: "image", imageId }`. If the server reports a missing or ambiguous target, reread the document or ask for more context. Never guess an anchor.
- Reuse the same stable `idempotencyKey` when retrying the same thread creation.
- Comments cannot be manually reassociated. When text is deleted or an image resource is replaced or deleted, the thread remains visible as unlocated.
- Resolve or reopen only an explicitly identified discussion with `permissions.canChangeStatus`, using `app_drive_link_annotation_thread_status_update` and `status: "resolved"` or `"open"`. Only the discussion creator has this permission. Resolved threads retain all comments and accept replies without changing status; source or anchor changes never reopen them automatically. This status does not apply to document messages.
- Reply with `parentCommentId` only when targeting a specific comment. Comment bodies are limited to 4000 characters.
- Edit only comments whose returned permissions allow editing. Delete only after the user explicitly identifies the exact comment or thread target, even though deletion is registered as an ordinary mutation.
- Do not use annotation tools for `/sites`, `/files`, folders, files without either a `.md` name or Markdown MIME type, document editing, presence, or collaboration-room control.

Do not use Drive Link tools to edit shared files, import shared content into the user's Drive, or crawl arbitrary websites.
Do not repeat passwords in the final answer.
When using Codex `--json` or raw MCP event logs for debugging, remember tool arguments can include passwords. Do not save, quote, or attach those raw logs unless the password parameters are removed first.

## Upload Destination Selection

Choose one Drive destination before uploading and reuse it for every ordinary Drive item produced by the request.

1. Use an explicitly requested Drive folder or path. Create or reuse it before uploading.
2. For one local file with no requested destination, upload it to the Drive root without creating a wrapper folder.
3. For one local folder with no requested destination, use the local folder basename as the Drive folder name under the Drive root. Reuse a same-name Drive folder and preserve the local relative structure.
4. For multiple explicitly selected files with no requested destination:
   - Use the primary Markdown basename without its extension when the user identifies a primary Markdown or exactly one selected Markdown exists.
   - Otherwise, use the common local parent folder basename.
   - If there are multiple Markdown candidates with no primary one, or no meaningful common parent folder, ask one concise naming question before any remote write.
   - Create or reuse that Drive folder as the layout root. Upload directly contained files to it and recreate required subdirectories instead of flattening relative paths.
5. Keep the Markdown, its referenced local images, standalone HTML files, explicitly included attachments, and HTML dependency source folders inside the selected Drive destination. A site URL or share URL is a public identity for an item in that destination, not a replacement storage location.
6. For `.md` and `.markdown`, keep supported local image references unchanged and preserve the same relative layout between the Markdown and image files in Drive. Do not send local Markdown dependencies to the browser-only `/object/` store. Use `app_drive_direct_link_upload` only when the user explicitly asks for a user-owned public asset/direct link or asks to replace the Markdown references with public URLs.

## Markdown Image Syntax

When the Agent creates or rewrites a relative image reference, prefer these CommonMark-compatible forms, all of which Synapse resolves:

- Use the standard inline form `![alt](images/diagram.png)` by default. An optional title may follow the destination, for example `![alt](images/diagram.png "Diagram")`.
- Forward slashes are the standard separators. Bare relative paths such as `images/diagram.png`, explicit current-directory paths such as `./images/diagram.png`, and parent-directory paths such as `../images/diagram.png` are supported.
- When the destination contains whitespace, prefer the angle-bracket form `![alt](<images/team photo.png>)`; percent-encoding each space as `%20`, as in `![alt](images/team%20photo.png)`, is also supported.
- Reference images are supported, for example `![alt][diagram]` with `[diagram]: <images/team photo.png> "Diagram"` on a separate line.
- Never generate backslash-separated image paths. Synapse accepts explicit Windows-style `.\images\diagram.png` and `..\images\diagram.png` only as compatibility input when the path uses backslashes consistently. A bare backslash path such as `images\diagram.png`, as well as rooted, drive-letter, UNC, and mixed-separator paths, remains unsupported.
- Never generate the ambiguous raw-space form `![alt](images/team photo.png)`. Synapse accepts this form only as compatibility input for safe raster images. Apply these writing rules only to links the Agent creates or changes; do not normalize unchanged user-authored Markdown solely for upload.

## Local Markdown Publishing Flow

Use this flow when the user asks to upload or share a local Markdown document. Treat explicitly selected inputs and the Markdown's referenced local assets as one publishing transaction, and apply **Upload Destination Selection** before any remote write.

1. Preflight the source before any remote write.
   - Read the Markdown and inventory local image targets from Markdown image links, image reference definitions, and HTML `<img src>` elements. Inventory local `.html` targets from Markdown links.
   - Resolve local targets relative to the source Markdown directory. Leave `http:`, `https:`, `data:`, and fragment-only targets unchanged.
   - Deduplicate references by resolved local path so each source file is uploaded once.
   - Stop and ask when a referenced file is missing. For local images, accept only PNG, JPG, JPEG, GIF, WebP, AVIF, and ICO; stop and ask how to handle SVG or another unsupported image format.
   - Ignore unrelated neighboring files. If the user explicitly includes an unreferenced HTML file or a whole directory, upload it as requested, but do not share that HTML merely because it is next to the Markdown.
   - Native relative-image rendering applies only to `.md` and `.markdown`, not `.mdx`. It supports relative raster targets in inline images, reference images, and standalone quoted `<img src>` elements; it does not support root-relative paths, SVG, or relative HTML resources.
2. For `.md` and `.markdown`, upload every supported referenced local image as an ordinary Drive file while preserving the same relative path from the Markdown file.
   - Use the closest common local ancestor of the Markdown and its referenced images as the layout root, then mirror their paths below the selected Drive destination. If every image is below the Markdown's directory, that directory can be the layout root.
   - When the user selected the complete source folder, prefer `app_drive_folder_upload` so the directory structure is preserved in one operation. Check `failures` before treating the Markdown upload as complete.
   - Otherwise, use `app_drive_folder_path_ensure` to create or reuse only the required relative directories, then upload each referenced image with `app_drive_file_upload` to its matching parent folder. Upload dependencies before the Markdown when possible.
   - Keep the original relative image targets unchanged. Do not create public assets, replace them with `/files/<assetId>` URLs, or create a `_final.md` copy solely for relative images.
3. Inspect each referenced local HTML file without modifying it.
   - For standalone HTML, call `app_drive_file_upload`, then `app_drive_share_create`; use the returned `/share/...` URL in the Markdown.
   - For HTML with complete local relative dependencies, upload the dependency folder with `app_drive_folder_upload`, publish it with `app_drive_site_create`, and use the returned `/sites/...` URL in the Markdown.
   - If dependencies are missing or the route cannot be determined, ask one concise question before uploading the HTML or rewriting its link.
   - If the user explicitly says to upload the HTML as-is, upload the unchanged HTML file and share that file even when referenced local dependencies are missing. Do not silently bundle, rewrite, or repair the HTML; report that missing dependencies can affect rendering.
   - Never upload HTML as a public asset. A referenced HTML target must receive its own share or site URL even when the top-level request says only to upload the Markdown.
4. If local HTML links need remote URLs, derive a sibling path by inserting `_final` before the source extension, ask before overwriting an existing file, and rewrite only the inventoried HTML targets in that copy. Otherwise upload the original Markdown unchanged.
5. Upload the chosen Markdown with `app_drive_file_upload` while passing the original Markdown basename as `name`, unless the unchanged file was already uploaded by `app_drive_folder_upload`. Within the native preview limits, use `app_drive_item_preview_get` to confirm each supported relative image has a non-null `resolvedUrl`; do not claim the upload is complete while a required image is unresolved.
6. If the user asked to share the Markdown, call `app_drive_share_create` for the uploaded Markdown item itself. A single-file Markdown share can read only the relative images that its current content actually references. Do not create a folder share as a shortcut, and keep every referenced HTML share or site independent.
7. Pass only share settings the user explicitly requested, and apply them to every file share in this transaction unless the user scopes them to one artifact. When the user did not specify password enablement, expiry, access mode, or editor emails, omit `passwordEnabled`, `expiresIn`, `accessMode`, and `editorEmails` so the current Synapse version supplies its defaults. Do not hardcode those defaults in this skill. For `app_drive_site_create`, also omit `accessMode` and `expiresIn` when the user did not specify them.
8. Do not upload the Markdown when a required dependency upload, HTML share/site publication, rewrite, or verification fails. A folder upload may have completed some remote writes before reporting failures; do not delete them without explicit authorization, and report the completed writes and the blocking failure.

## HTML Image Hosting

When publishing or updating a webpage, upload its images to Drive 公开素材 only when the user explicitly asks for 图床, 公开素材, or image direct links. A webpage containing images does not by itself request image hosting. Without that instruction, preserve local relative assets and use the folder-backed site route when needed.

1. Inventory the referenced images before uploading any webpage files. Resolve HTML `src` / `srcset` against the document base and CSS `url()` against its stylesheet (or the document for inline styles). For script references, inspect the actual URL construction: DOM image URLs normally use the document base, while `new URL(..., import.meta.url)` uses the module URL. Include repeated references only once per resolved image. Preserve fragments, responsive candidates and unrelated references; never apply a blind global basename replacement.
2. Discover `app_drive_direct_link_upload` and upload each supported image using its absolute `filePath`. Save every returned asset id and stable `/files/<assetId>` URL. This uses user-owned public assets and Drive quota, not browser-only `/object/` uploads. SVG is unsupported; if a required image is missing or unsupported, stop the affected publication and explain rather than silently converting or omitting it.
3. Only after every required upload succeeds, rewrite the corresponding references in the publishable HTML, CSS and scripts using the returned URLs. Do not invent URLs or embed credentials. For already hosted remote images, reuse their URLs unless the user explicitly requests migration. If a dynamic script reference cannot be resolved safely, clarify it before publishing.
4. Reinspect the rewritten files for missing resources and remaining local dependencies. Then apply **HTML Sharing Route** to the final artifact: a standalone HTML with only remote images can use file sharing; remaining local CSS, scripts or other resources require a site. An image-hosting request alone does not authorize publishing unrelated files or changing an existing public link's identity.
5. If an image upload or reference rewrite fails, do not upload or republish the affected webpage. Report successful asset receipts and the blocker; do not silently fall back to local image hosting or delete successful uploads. Reuse confirmed asset receipts after interruption instead of uploading duplicates. Verify the published page actually loads every rewritten image.

## HTML Sharing Route

Choose the public route from both the final publishable artifact and the user's explicit intent. A standalone HTML file defaults to a Drive file share and never receives sibling relative-resource access. Casual words such as "page", "website", or "site" do not by themselves request a folder-backed webpage share.

1. Inspect the generated files immediately before uploading. If the user requested image hosting, complete **HTML Image Hosting** first and inspect the rewritten artifact.
2. If the user explicitly asks to publish the whole folder or directory as a website or site, upload the local folder with `app_drive_folder_upload` when needed, then call `app_drive_site_create` for the Drive folder.
   - A folder containing only one `index.html` file is a valid site source. File count does not determine whether explicit whole-folder publishing is allowed.
   - Merely naming a Drive destination folder for an uploaded HTML file does not mean the user wants that folder published.
3. Otherwise, if the result is one standalone HTML file, call `app_drive_file_upload`, then `app_drive_share_create`. This is the preferred route even when the user casually calls the file a website or site.
   - Standalone means the HTML does not require sibling local CSS, JavaScript, images, fonts, or other files. Inline content, data URLs, and remote URLs do not make it a multi-file site.
4. If the result contains multiple HTML pages, a build output bundle, or HTML that depends on local relative assets, call `app_drive_folder_upload`, then `app_drive_site_create` for the uploaded folder.
5. If local dependencies are missing or the artifact shape cannot be inspected, ask one concise question instead of guessing the route, unless the user explicitly requested an unchanged as-is file upload.

## Updating Published HTML

Identify the existing public identity before uploading. Resolve a provided `/share/...` or `/sites/...` URL with `app_drive_link_resolve`; otherwise search `app_drive_share_list` or `app_drive_site_list`. If more than one existing target matches, ask the user which one to update instead of creating a new public link.

### Shared HTML

1. Resolve the shared file item id, then call `app_drive_item_get` to obtain its current `parentId` and name.
2. Upload the replacement with `app_drive_file_upload` to the same parent and name. Same-name upload keeps the item id and existing `/share/...` link.
3. Do not call `app_drive_share_create` again for a normal update. Report that the existing link is unchanged and visitors can see the current file after refreshing or reopening it.

### Published Site

1. Find the existing site with `app_drive_site_list` and keep its `siteId` and `sourceFolderItemId`. Update the remembered source folder rather than creating another folder or site.
2. For a complete local build folder, call `app_drive_item_get` for the source folder, then call `app_drive_folder_upload` with the source folder's current parent and name so the upload merges into that folder. For individual files, upload them to their existing source paths and names.
3. Folder upload overwrites and adds files but does not remove Drive files missing from the local build. For a continuing exact mirror, use reviewed `bind_existing` authority alignment and its delete preview.  If the user requests an exact mirror, list the differences and confirm deletions separately before deleting anything.
4. After the source update succeeds:
   - If the user explicitly asked to update the public site, publish the update, redeploy, or synchronize the live website, call `app_drive_site_republish` with the existing `siteId` without asking again.
   - If the user asked only to update or synchronize the Drive source files, finish the upload and ask whether to republish the public site.
5. Site results include optional `needsRepublish` and `sourceAvailable`. `needsRepublish: true` means the source differs from the live deployment; null/missing is unknown, not proof the site is up to date. A missing source does not remove the current public deployment. Never call `app_drive_site_create` for an ordinary update. Republishing preserves the `/sites/<siteId>/` URL and switches deployments only after the new copy succeeds.
6. If source upload fails, do not republish. If republishing fails, report that the Drive source was updated but the previous public deployment remains online.

### Visitor Refresh Behavior

Updating either route does not live-reload pages already open in a visitor's browser. Tell the user that no new link is needed, but visitors must refresh or reopen the page. Public site HTML revalidates on refresh; unchanged CSS, JavaScript, image, or font URLs may remain cached for up to five minutes. Password-protected site assets are not stored in the browser cache.

## Reading A Saved Document

1. Call `app_drive_file_content_inspect` first. Use its `versionId` for baseline reads and downloads; do not switch silently to a newer version.
2. When only the beginning or end is needed, read the relevant `app_drive_file_content_read_chunk` blocks. For a file at most 64 KiB that needs full reading, follow `nextCursor` to `endOfFile=true` and verify the byte ranges are continuous from 0 to `totalBytes`.
3. For a file over 64 KiB that needs full reading or a search for an unknown section, first check whether local processing and write permission are available. If they are, call `app_drive_file_version_download_create` with the inspected `versionId`, then search or process the fixed local copy by section. Do not stream the whole file through `read_chunk` merely to repeat the same search or transformation locally. The 64 KiB threshold selects the default reading path; it is not a server file-size limit.
4. If the fixed-version download is unavailable or permission is denied, continue with `read_chunk` only within the actual tool and context budget. Report the byte range read unless it covers the entire file. Clean up task-only local copies when finished.

## Uploading A New Version From A Finished Local File

Use this flow when the user explicitly asks to replace an owned existing Drive file with a finished local file, including Markdown. This intent differs from editing several passages of the existing source. Do not manufacture a base-version claim for independent bytes.

1. Resolve the exact owned `itemId`, using the supplied link or full path. Disambiguate multiple matches; do not replace by filename alone.
2. Call `app_drive_file_replace_preview` with `itemId` and an absolute `filePath`. The extension must match (case insensitive); the local basename may differ. Review `name`, `localName`, `previousSize`, `size`, `versionId`, `syncImpacts` and `blockedReason`.
3. The user's explicit replacement request authorizes the reviewed replacement when the target and effects are clear. Report any blocked reason; resolve pending local edits/conflicts through the existing sync tools, never detach or overwrite them silently.
4. Call `app_drive_file_replace_apply` with the same `itemId`, `filePath` and `confirmationToken`. The token expires after 15 minutes and binds the account, cloud identity/version, local bytes and sync configuration. Changed inputs require a fresh preview. Do not automatically force through a cloud version change.
5. The service creates and reads back a new version, preserving the Drive name/id, history and existing links. Report `versionId`; `syncPending` means local sync remains pending (including paused relationships), not that every computer is already updated.
6. If an error says the cloud update was committed but verification failed, inspect the current file/version before trying another upload. Do not blindly create another version. Paused relationships stay paused; other devices keep their own conflict checks.

## Editing An Existing Document

Use this flow for source edits, fixes and appends to a document already in Drive. For an explicit finished-local-file replacement, use **Uploading A New Version From A Finished Local File** instead.

1. Resolve the item id. When the user gives a share or site URL, use the Drive Link tools to resolve it; when they name a file in their own Drive, resolve it with `app_drive_item_list` or `app_drive_item_tree_list`.
2. Follow **Reading A Saved Document** to inspect the current version and read only the source needed for this edit.
3. For a local edit, choose a unique source anchor and send the new text only through `app_drive_file_content_patch`. Combine known edits into one call. For append, inspect and optionally read `tail` first; patch appends verbatim without adding a newline. Use the full-file reconstruction rule below only when the user intends changes across the whole file or local operations cannot express them.
4. Check the returned `versionId`, `sizeBytes`, and `applied` positions. Read `tail` after append or `around` at an `applied.startByte`/`endByte` after a located edit to verify placement. Use the returned `versionId` for the next edit.
5. On `DRIVE_FILE_CONTENT_STALE`, inspect the new version, reread and relocate anchors, then submit with a new idempotency key at most once. If it conflicts again, stop writing and report the unsaved edit. On ambiguous, missing, overlapping, or broad patches, fix the target or stop as the error requires; never split a broad edit to bypass the limit.

Rules:

- A local edit never uploads a copy built from an earlier version or calls `app_drive_file_upload` without `expectedVersionId`. For an intentional full-file reconstruction, download the fixed version, check the final size and diff against the user's intent, then upload with that version as `expectedVersionId`. After upload, inspect again and verify that the version changed and `sizeBytes` matches the local result. Download that new fixed version and compare its bytes or hash with the local result before reporting exact content verification. A version list alone confirms a new version exists, not that its content matches. If readback is unavailable, report the limited verification instead of claiming a byte-for-byte match.
- Creating a new document, replacing a standalone HTML page, replacing a binary file, or uploading a folder keeps using `app_drive_file_upload` / `app_drive_folder_upload`. HTML pages are rebuilt and replaced deliberately, so they are not part of the refusal.
- A user's own edits made in the online editor are versions too. Preserve them: the user asked to keep their changes and get yours on top.

## Default Flow

1. Apply **Upload Destination Selection**. Only a single local file with no requested destination goes directly to the Drive root; a local folder or multiple selected files use one shared Drive folder.
2. When listing a folder with `app_drive_item_list`, pass `limit` for large folders and continue with `page.nextOffset` until `page.hasMore` is false. Prefer a small page (around 20) over a large one; a large page costs the user real time and context. To answer "what is in my Drive", use `app_drive_item_list` on the folder the user means and offer to expand — do not reach for `app_drive_item_tree_list`, which walks the subtree and is meant for filtered name searches or organizing.
3. For a single local file, call `app_drive_file_upload` with `filePath`, optional `parentId`, optional `name`, and optional `mimeType`.
4. For a local folder, call `app_drive_folder_upload` with `folderPath`, optional `parentId`, and optional `folderName`. Preserve `uploadedFiles[].relativePath` and `createdDirectories[].relativePath` from the result.
   - Uploading a same-name file to the same Drive folder overwrites the existing newest active file while preserving its item id and share links.
   - Uploading a same-name folder merges into the existing folder; same-name files inside it are overwritten and missing files are added.
   - Empty subdirectories inside the local folder are preserved in Drive.
4. To open or preview an item for the owner, call `app_drive_item_preview_get`. It returns the browser snapshot, preview metadata, children, and available download/render URLs without creating a share.
5. To read saved text, follow **Reading A Saved Document**. Use `app_drive_file_download_create` for binary files.
6. To save Drive content locally, call `app_drive_file_download_create` for a file, `app_drive_file_version_download_create` for a specific file version, or `app_drive_folder_zip_create` for a folder. These tools write to the local filesystem and require write permission.
7. If the user explicitly asks to upload to `公开素材`, upload to a `图床`, generate a `直链`, generate an `外链`, create a `public asset`, or create a `direct link`, call `app_drive_direct_link_upload`. These assets belong to the user, consume Drive quota, appear in the user's public-asset list, and are distinct from browser-editor `/object/` uploads. Public assets support PNG/JPG/JPEG/GIF/WebP/AVIF/ICO images and PDF/DOCX/XLSX/PPTX/TXT/MD/CSV documents, do not support SVG, are flat, and allow duplicate names; every upload creates a new asset id and `/files/<assetId>` URL.
8. If the user asks to replace an existing public asset, call `app_drive_direct_link_update` with `assetId` and `filePath`. The `/files/<assetId>` URL is preserved. Images can replace images, and documents can replace documents; the two categories cannot replace each other.
9. If the user asks to rename an existing public asset, call `app_drive_direct_link_rename` with `assetId` and `name`. The `/files/<assetId>` URL is preserved.
10. If the user asks to share an existing Drive file or folder, call `app_drive_share_create` for the item and return the `/share/...` public URL.
   - When a share already exists, omit access settings unless the user explicitly asks to change password, expiry, or edit access. Reusing an existing share preserves its current settings.
   - Pass `passwordEnabled: false` only when the user asks for a no-password link. Otherwise omit it and let the current Synapse version apply its default.
   - Pass `expiresIn` when the user asks for a specific duration. Supported values are `3d`, `7d`, `30d`, `1y`, and `forever`; otherwise omit it and let the current Synapse version apply its default.
   - Pass `accessMode: "link_read"` for a new read-only link, `accessMode: "link_edit"` when logged-in link holders may edit supported text files, or `accessMode: "specified_users_edit"` with `editorEmails` when only specific logged-in users may edit.
   - Do not pass `editorEmails` for read-only or link-edit links. For `specified_users_edit`, provide one or more email addresses.
   - Use the `app_drive_share_create` result when the user needs the password for a specific share. `app_drive_share_list` lists existing shares without returning passwords.
11. After applying **HTML Sharing Route**, call `app_drive_site_create` for a Drive folder containing a multi-file static website, build bundle, multi-page HTML prototype, or product prototype site, or when the user explicitly asks to publish the whole folder as a webpage share. A folder containing only `index.html` is valid in the explicit whole-folder case. Webpage shares use `/sites/<siteId>/`, copy the folder at publish time, and do not grant Drive browse or edit access.
   - Use `sourceFolderItemId` and `name`; pass `accessMode` and `expiresIn` only when the user requested non-default access settings.
   - Set `entryPath` only when the homepage is not the default `index.html`.
   - Use `accessMode: "public"` for open sites or `accessMode: "password"` when the user asks for a password. Pass `password` only when the user provides a custom site password. Site MCP results never return passwords, so ask for a custom password when the user needs a known value.
   - Use `app_drive_site_list`, `app_drive_site_update_access`, `app_drive_site_disable`, `app_drive_site_enable`, `app_drive_site_delete`, and `app_drive_site_republish` for existing site management.
   - Site tools return `password: null` and `urlWithPassword` equal to `url`; do not infer or reveal site passwords from tool results.
12. If a folder needs to exist first, call `app_drive_folder_create`, then pass the returned folder id as `parentId`.
13. To organize the user's Drive, call `app_drive_stats_get` and `app_drive_item_tree_list` first. Classify primarily from metadata such as name, path, extension, MIME type, size, and timestamps.
14. Only read file content when necessary, and only for a small number of text-like candidates. Inspect before reading chunks. Do not attempt bulk content reads; Drive MCP does not provide a batch file-content API.
15. Use `app_drive_folder_path_ensure` to create or reuse target category folders, then call `app_drive_reorganization_preview` with item ids and target folder ids. For moves back to Drive root, set `targetParentId` to `null`. Show the preview summary to the user before applying.
16. Apply organization changes only with `app_drive_reorganization_apply` and the `planId` returned by the preview. Do not submit raw moves to apply.
17. For file history and document change history, follow **Viewing Document Change History** below. Call `app_drive_file_version_list` (with `itemId` or `target: { kind: "owned" | "share", ... }` and optional `source` / `createdAfter` / `createdBefore` filters) to inspect the timeline, and call `app_drive_file_change_diff_get` to inspect structured line-level diffs without pulling full multi-version document bodies into context. All historical versions are retained until explicitly deleted. Use `app_drive_file_version_restore` only when the user wants that version to become current, and `app_drive_file_version_delete` only for non-current versions the user wants removed (both remain owner-only). Skip versions marked `deletePending` or shown as pending cleanup; they cannot be downloaded, restored, or deleted again until cleanup retry finishes. If delete returns `deletePending: true`, tell the user the version is marked for cleanup instead of fully removed.

## Viewing Document Change History

Use `app_drive_file_version_list` and `app_drive_file_change_diff_get` to inspect document revision timelines and line-level text changes for Markdown, plain-text, and HTML source files — equivalent to the web Change History page (`/drive/items/<itemId>/changes` and `/share/<shareId>/changes`). Both tools work for owned Drive files (`itemId` or `target: { kind: "owned", itemId }`) and accessible `/share/...` links (`target: { kind: "share", url, password?, itemId?, path? }`).

- **Latest or single revision change** ("这篇文档最近改了什么 / v5 改了什么"): call `app_drive_file_change_diff_get` with the target (omit version parameters for the latest change, or pass `versionId` from `app_drive_file_version_list` for a specific revision). It compares that version against its immediately preceding comparable version (or empty document for v1).
- **Range comparison** ("对比 v2 和 v8 的差异"): resolve version IDs with `app_drive_file_version_list`, then call `app_drive_file_change_diff_get` with `baseVersionId` (or `"__empty__"` for creation-to-target) and `targetVersionId`.
- **Time-period or source cumulative diff** ("最近 7 天累计改了什么 / 协同编辑都改了哪些"): pass `createdAfter`, `createdBefore`, and/or `source` (`upload`, `online_edit`, `collaboration`, `restore`) directly to `app_drive_file_change_diff_get`. It resolves the earliest and latest matching versions in that window and diffs from the immediately preceding version before that window to the latest match.
- **Step-by-step overview across multiple revisions** ("按次看看最近几次都改了啥"): call `app_drive_file_change_diff_get` with `recentCount` (`1`–`10`, optionally combined with `source` / `createdAfter` / `createdBefore`) to obtain each revision's `+/-` stats and edited Markdown `sectionHeadings` in one call, then drill into specific revisions by `versionId`. For large single diffs, pass `summaryOnly: true` first to read `stats` and hunk headers (including Markdown `sectionHeading`), then fetch specific hunks using `hunkOffset` / `hunkLimit` while `page.hasMoreHunks` is true. Never fabricate unseen changes from a truncated diff.
- **Reading or downloading a specific historical version** ("看看 v3 当时的原文 / 下载分享文档的 v3"): for owned files, pass that `versionId` to `app_drive_file_content_read_chunk` or `app_drive_file_version_download_create`; for `/share/...` links, pass `versionId` to `app_drive_link_read_text` (text) or `app_drive_link_download_file` (any file/binary).
- **Web link and permissions**: both tools return `changesUrl`; when showing a web link to the user, place it on its own line per SKILL.md's link rule. Share access is strictly read-only — never attempt `app_drive_file_version_restore` or `app_drive_file_version_delete` on a shared file unless the user owns the file and explicitly asks to restore or delete.
18. Use `app_drive_trash_list` to inspect user-visible trash. Restore rows from that list with `app_drive_item_restore`; pass `kind` and `assetId` when the row kind is `public_asset`. Use `app_drive_direct_link_restore` only when the user directly provides a public asset id. Use `app_drive_trash_delete` only when the user clearly asks to remove an item from their visible trash.
19. Report the final item name, item id, share URL, public asset URL, or site URL when one was created.

## Safety

Never reveal COS AK, SK, Authorization headers, local secrets, share or site passwords from list results, or presigned upload URLs. Drive upload tools should return item and share results only; if an error includes a signed query string, summarize the failure without copying the sensitive URL.

Before deleting a file, folder, public asset, trash item, or disabling a share, make sure the user asked for that operation clearly.

`app_drive_item_delete` and `app_drive_direct_link_delete` move items to Drive trash. Deleting a Drive file or folder temporarily disables its `/share/...` links, including shares for files inside a deleted folder. Restoring the item reactivates share links that were disabled by that delete operation; shares manually disabled before the delete stay disabled. A trashed public asset keeps its asset id, but `/files/<assetId>` returns 404 until restored. `app_drive_trash_delete` hides a trashed item from ordinary user views; admins can still see and restore it.

Shares use `/share/...` and let others browse files and folders, render previewable HTML, download content, and, when the owner chooses an editable mode, edit supported text files after login. HTML shares are live links to the current Drive file, not static site snapshots.

Anyone with access to a shared Drive file can view its version history, read text change history diffs, and download historical versions through the share link (including password-protected shares after unlock). Only the file owner can restore a file to a previous version or delete historical versions. Editable shares update the owner's Drive file and create normal file versions owned by the file owner.

Sites use `/sites/<siteId>/` and are read-only static snapshots copied from a Drive folder. Site access settings do not change Drive shares, Drive item permissions, or public asset URLs.

Drive organization changes can move many user files. Always preview first, then apply by `planId` only after the user has confirmed. If apply reports that the Drive changed, refresh the tree and create a new preview.

File versions are full-copy history for owned Drive files. All historical versions are retained until explicitly deleted. Public share links expose read-only version history and text change diffs for shared files, while restoring or deleting versions remains owner-only. Restoring a version creates a new current version; deleting a historical version cannot be undone. Versions marked `deletePending` are cleanup placeholders and are not actionable.

Public asset access logs are admin-only and are not available through MCP. Do not invent or request access-log tools.

## Common Requests

- "改一下云盘上这份文档 / 在这份文档里加一段 / 把这份文档里的 X 改成 Y": apply **Editing An Existing Document** with inspect, relevant source chunks, and a version-checked patch.
- "用 Synapse Skill 把这个 Markdown 上传到云盘": apply **Local Markdown Publishing Flow**; preserve and upload supported relative images before the Markdown, publish referenced local HTML separately, but do not share the Markdown itself.
- "用 Synapse Skill 把这个 Markdown 上传到云盘并分享": apply **Local Markdown Publishing Flow**, then share the uploaded Markdown item separately.
- "把这几个文件上传到云盘": apply **Upload Destination Selection** and place every ordinary Drive item in the automatically named shared folder.
- "上传这个文件并给我链接": call `app_drive_file_upload`, then `app_drive_share_create`.
- "把这个单文件 HTML 做成网站": call `app_drive_file_upload`, then `app_drive_share_create` when it is standalone and the user did not explicitly ask to publish its whole folder.
- "发布这个包含 assets 的构建目录": call `app_drive_folder_upload`, then `app_drive_site_create`.
- "上传到公开素材": call `app_drive_direct_link_upload`.
- "上传到图床": call `app_drive_direct_link_upload`.
- "生成直链": call `app_drive_direct_link_upload`.
- "生成外链": call `app_drive_direct_link_upload`.
- "分享云盘文件": call `app_drive_share_create`.
- "将这个文件夹创建为网页分享": inspect the folder, then call `app_drive_site_create`; a folder containing only `index.html` is valid.
- "把这个多页 HTML 原型发成网站": call `app_drive_site_create`.
- "更新网页分享": call `app_drive_site_republish`.
- "更新这个分享网页并同步云盘": overwrite the existing Drive item with `app_drive_file_upload`; keep the existing share and do not call `app_drive_share_create`.
- "更新网页分享的源文件并同步线上": update the remembered source folder, then call `app_drive_site_republish` with the existing site id.
- "只更新网页分享的云盘文件": update the remembered source folder, then ask whether to update the webpage share.
- "管理网页分享": call `app_drive_site_list`.
- "停止网页分享": call `app_drive_site_disable`.
- "恢复网页分享": call `app_drive_site_enable`.
- "删除网页分享": call `app_drive_site_delete`.
- "把这个目录传到云盘": apply **Upload Destination Selection**, then call `app_drive_folder_upload` so the Drive folder uses the local folder basename.
- "打开/预览这个文件": call `app_drive_item_preview_get`.
- "读取这个 Markdown": inspect, then follow `app_drive_file_content_read_chunk` cursors as needed.
- "下载这个文件到本地": call `app_drive_file_download_create`.
- "下载 v3 历史版本": call `app_drive_file_version_list`, then `app_drive_file_version_download_create` with the selected version id.
- "这篇文档最近改了什么 / 查看变更历史": resolve the owned `itemId` or `/share/...` target, then call `app_drive_file_change_diff_get` (and `app_drive_file_version_list` when a timeline overview is needed).
- "最近 7 天 / 某时间段累计改了什么": call `app_drive_file_change_diff_get` with `createdAfter` / `createdBefore` (and optional `source`).
- "对比 v2 和 v5 的差异": call `app_drive_file_version_list` to get their version ids, then call `app_drive_file_change_diff_get` with `baseVersionId` and `targetVersionId`.
- "看看这个分享文档的历史版本和改动": call `app_drive_file_version_list` or `app_drive_file_change_diff_get` with `target: { kind: "share", url, password?, itemId?, path? }`; to read a specific historical version's text, call `app_drive_link_read_text` with `versionId`.
- "把这个本地 Markdown 上传为云端文件的新版本": use **Uploading A New Version From A Finished Local File**.
- "解除同步，只保留本地": preview removal with `keep_local`, then remove with the reviewed token.
- "更换这个同步的本地位置": preview/create the replacement using `replaceBindingId` and explicit authority.
- "恢复到上一个版本": call `app_drive_file_version_list`, then `app_drive_file_version_restore` with the selected version id.
- "下载整个文件夹": call `app_drive_folder_zip_create`.
- "新建一个资料文件夹": call `app_drive_folder_create`.
- "移动到某个文件夹": call `app_drive_item_move` with the target folder id.
- "重命名": call `app_drive_item_rename`.
- "分享这个 HTML": call `app_drive_share_create`.
- "替换公开素材": call `app_drive_direct_link_update`.
- "重命名公开素材": call `app_drive_direct_link_rename`.
- "恢复公开素材": call `app_drive_direct_link_restore`.
- "查看回收站": call `app_drive_trash_list`.
- "从回收站恢复": call `app_drive_item_restore`; include `kind` and `assetId` for `public_asset` trash rows.
- "公开链接列表": call `app_drive_share_list`.
- "看看云盘空间": call `app_drive_usage_get`.
- "整理我的云盘": call `app_drive_stats_get`, `app_drive_item_tree_list`, optional per-file inspect and relevant chunks, `app_drive_folder_path_ensure`, `app_drive_reorganization_preview`, then `app_drive_reorganization_apply` with the returned `planId`.
- "分析这个云盘分享链接": call `app_drive_link_resolve`, then `app_drive_link_list` or `app_drive_link_read_text`.
- "读取这个需求链接": call `app_drive_link_read_text`.
- "在这个文档下加一些留言": call `app_drive_message_list` to check posting permission, then `app_drive_message_create` with the document target.
- "读取并回复这个分享文档的正文评论": call `app_drive_link_annotation_thread_list`, then `app_drive_link_annotation_comment_create` with the selected thread or comment id.
- "在这段原文上评论": call `app_drive_link_annotation_thread_list`, then `app_drive_link_annotation_thread_create` with the exact visible text as the target and a stable idempotency key.
- "评论这张 Markdown 图片": call `app_drive_link_read_text`, choose the matching entry from `markdownImages`, then call `app_drive_link_annotation_thread_create` with `{ kind: "image", imageId }` and a stable idempotency key.
- "把这条正文评论标记为已解决": list the threads, verify the target and `permissions.canChangeStatus`, then call `app_drive_link_annotation_thread_status_update` with `status: "resolved"`. For "重新打开评论", set `status: "open"`.
- "删除这条评论": list first, verify the explicitly identified target and returned permission, warn that its descendant replies will also be deleted (or that the whole thread will be removed for the first comment), then call `app_drive_link_annotation_comment_delete`.
- "分析这个 HTML 原型站点": call `app_drive_link_resolve`, `app_drive_link_list`, then `app_drive_link_materialize` when local files are useful.
- "下载这个公开素材": call `app_drive_link_download_file`.

## Explicit Initial Alignment

`authority: "local" | "remote"` is valid only with `direction: "bind_existing"`. Never infer authority from a generic sync request. The chosen side replaces differing included files and removes target-only included entries through recoverable trash. Subsequent sync remains bidirectional. Excluded entries are not touched; type collisions and trashing folders containing exclusions are blocked.

Pass preview's `confirmationToken` unchanged to create after the user approves that plan. Account, scope, authority, identity, or content changes require a fresh preview. Optional `replaceBindingId` replaces an owned same-kind binding only after alignment succeeds. Interrupted authority execution remains paused and requires review again; an existing paused/error record is not a successful sync.
