import { Alert } from '@heroui/react'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  buildOwnerDriveBrowserUrl,
  isDriveTextDiffPreviewKind,
  type DriveCollaborationJoinContext,
  type DriveBrowserEditUnavailableReason,
  type DriveBrowserSnapshotDto,
  type DriveFileContentUpdateResult,
} from '@synapse/shared'
import { FilePreviewLayout } from '@/features/file-browser/preview/file-preview-layout'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { cn } from '@/lib/utils'
import type { DriveDocumentImageUploadContext } from '@/lib/api'
import { getDriveFileVersionItemId } from '../shared/drive-view-model'
import type { DriveAnnotationContext } from '../use-drive-annotations'
import { trackDriveEvent } from '../shared/drive-telemetry'
import {
  DriveDiscussionLocationContext,
  useDriveDiscussionLocation,
  usePendingDriveDiscussion,
} from '../use-drive-discussion-location'
import { getDrivePreviewDriveBrowserUrl } from './drive-preview-actions'
import {
  DrivePreviewFloatingMenu,
  clampDriveFloatingMenuPosition,
  shouldSuppressDriveFloatingMenuOpen,
} from './drive-preview-floating-menu'
import { DrivePreviewHeader } from './drive-preview-header'
import {
  DriveRendererToolbarProvider,
  useDriveRendererToolbar,
  useRegisterDriveRendererToolbarItems,
} from './drive-renderer-toolbar-context'
import {
  findDriveRendererOption,
  getDriveRendererOptions,
  type DriveRendererId,
  type DriveRendererOption,
} from './drive-renderer-registry'
import { DriveDownloadRenderer } from './download-renderer'
import { DriveIframeRenderer } from './iframe-renderer'
import { DriveImageRenderer } from './image-renderer'
import { DriveMarkdownRenderer } from './markdown-renderer'
import {
  DriveCodeRenderer,
  DriveFileVersionsDialog,
  DriveMDXeditorRenderer,
  DriveTipTapRenderer,
} from './lazy-drive-renderers'
import { useDriveMarkdownPdfExport } from './use-drive-markdown-pdf-export'
const READING_CONTAINER_CLASSNAME =
  'mx-auto h-full w-full max-w-4xl px-4 md:px-6'
const MEDIA_CONTAINER_CLASSNAME = 'mx-auto w-full max-w-6xl px-4 md:px-6'
const FULL_CONTAINER_CLASSNAME = 'h-full min-h-0 w-full'
const DRIVE_EDIT_UNAVAILABLE_LABELS: Record<
  DriveBrowserEditUnavailableReason,
  string
> = {
  login_required: '需要登录才能编辑',
  permission_denied: '没有编辑权限',
  quota: '云盘空间不足，无法编辑',
  truncated: '文件过大，无法在线编辑',
  unsupported: '不支持编辑此文件类型',
}
export { clampDriveFloatingMenuPosition, shouldSuppressDriveFloatingMenuOpen }
export type DriveRendererEditContext = {
  readonly reload: () => Promise<DriveBrowserSnapshotDto>
  readonly reloading: boolean
  readonly saveText: (input: {
    readonly text: string
    readonly baseVersionId: string
  }) => Promise<DriveFileContentUpdateResult>
  readonly savingText: boolean
}
function getDriveCollaborationContext(
  snapshot: DriveBrowserSnapshotDto,
  annotationContext?: DriveAnnotationContext
): DriveCollaborationJoinContext {
  if (annotationContext?.context === 'share') {
    return {
      kind: 'share',
      shareId: annotationContext.shareId,
      itemId: snapshot.current.id,
    }
  }
  return { kind: 'owner', itemId: snapshot.current.id }
}
export function getDriveFloatingMenuNewWindowUrl(
  snapshot: DriveBrowserSnapshotDto
): string | null {
  if (snapshot.surface === 'standalone' || snapshot.context === 'share')
    return null
  return snapshot.preview?.visitUrl ?? null
}
export function getDriveFloatingMenuDriveBrowserUrl(
  snapshot: DriveBrowserSnapshotDto
): string | null {
  return getDrivePreviewDriveBrowserUrl(snapshot)
}
export function DriveRendererShell({
  snapshot,
  body = false,
  initialRendererId = null,
  rendererId,
  onRendererChange,
  editContext,
  annotationContext,
}: {
  readonly snapshot: DriveBrowserSnapshotDto
  readonly body?: boolean
  readonly initialRendererId?: DriveRendererId | null
  readonly rendererId?: DriveRendererId | null
  readonly onRendererChange?: (id: DriveRendererId) => void
  readonly editContext?: DriveRendererEditContext
  readonly annotationContext?: DriveAnnotationContext
}) {
  const options = useMemo(() => getDriveRendererOptions(snapshot), [snapshot])
  const discussion = useDriveDiscussionLocation(snapshot.current.id)
  const appliedDiscussionRef = useRef<string | null>(null)
  const initialRenderer = findDriveRendererOption(snapshot, initialRendererId)
  const [internalRendererId, setInternalRendererId] =
    useState<DriveRendererId | null>(
      initialRenderer?.id ?? options[0]?.id ?? null
    )
  const [rendererChangeError, setRendererChangeError] = useState<string | null>(
    null
  )
  const rendererRefreshQueueRef = useRef<Promise<void>>(Promise.resolve())
  const rendererRefreshesRef = useRef(new Map<string, Promise<void>>())
  const rendererRefreshCountRef = useRef(0)
  const activeRendererId =
    rendererId === undefined ? internalRendererId : rendererId
  const selected = findDriveRendererOption(snapshot, activeRendererId)
  const applyRenderer = (id: DriveRendererId) => {
    if (onRendererChange) {
      onRendererChange(id)
      return
    }
    setInternalRendererId(id)
  }
  const setRenderer = (id: DriveRendererId) => {
    if (
      id === selected?.id ||
      editContext?.reloading ||
      editContext?.savingText ||
      rendererRefreshCountRef.current > 0
    )
      return
    discussion.cancel()
    setRendererChangeError(null)
    trackDriveEvent({
      eventKey: 'web.drive.renderer.select',
      component: 'drive-renderer',
      action: 'select',
    })
    applyRenderer(id)
  }
  const refreshRendererMount = useCallback(
    (id: DriveRendererId, mountKey: string) => {
      const existingRefresh = rendererRefreshesRef.current.get(mountKey)
      if (existingRefresh) return existingRefresh
      rendererRefreshCountRef.current += 1
      const refresh = rendererRefreshQueueRef.current
        .catch(() => undefined)
        .then(() =>
          refreshBeforeDriveRendererMount({
            id,
            collaborationEnabled: Boolean(snapshot.collaboration?.enabled),
            reload: editContext?.reload,
          })
        )
      rendererRefreshQueueRef.current = refresh
      rendererRefreshesRef.current.set(mountKey, refresh)
      const clearRefresh = () => {
        if (rendererRefreshesRef.current.get(mountKey) === refresh)
          rendererRefreshesRef.current.delete(mountKey)
        rendererRefreshCountRef.current -= 1
      }
      void refresh.then(clearRefresh, clearRefresh)
      return refresh
    },
    [editContext?.reload, snapshot.collaboration?.enabled]
  )
  useEffect(() => {
    if (rendererId !== undefined) return
    setInternalRendererId(
      (current) =>
        findDriveRendererOption(snapshot, current)?.id ??
        findDriveRendererOption(snapshot, initialRendererId)?.id ??
        null
    )
  }, [initialRendererId, rendererId, snapshot])
  useEffect(() => {
    setRendererChangeError(null)
  }, [selected?.id, snapshot.current.id])
  useEffect(() => {
    if (
      !discussion.location ||
      appliedDiscussionRef.current === discussion.requestKey
    )
      return
    appliedDiscussionRef.current = discussion.requestKey
    if (
      selected?.id !== 'markdown' &&
      selected?.id !== 'tiptap' &&
      selected?.id !== 'mdxeditor' &&
      options.some((option) => option.id === 'markdown')
    )
      applyRenderer('markdown')
  }, [discussion.location, discussion.requestKey, options, selected?.id])
  if (!selected) return null
  return (
    <DriveDiscussionLocationContext value={discussion}>
      <DriveRendererToolbarProvider
        key={`${snapshot.current.id}:${selected.id}`}
      >
        <DriveRendererShellChrome
          snapshot={snapshot}
          body={body}
          options={options}
          selected={selected}
          onSelect={setRenderer}
          editContext={editContext}
          annotationContext={annotationContext}
          rendererChangeError={rendererChangeError}
          onRendererMountRefresh={refreshRendererMount}
          onRendererMountRefreshError={() =>
            setRendererChangeError('无法加载最新版本。')
          }
        />
      </DriveRendererToolbarProvider>
    </DriveDiscussionLocationContext>
  )
}
function DriveRendererChromeHeaderAndDialogs({
  snapshot,
  body,
  options,
  selected,
  onSelect,
  editContext,
  annotationContext,
}: {
  readonly snapshot: DriveBrowserSnapshotDto
  readonly body: boolean
  readonly options: readonly DriveRendererOption[]
  readonly selected: DriveRendererOption
  readonly onSelect: (id: DriveRendererId) => void
  readonly editContext?: DriveRendererEditContext
  readonly annotationContext?: DriveAnnotationContext
}) {
  const { hasUnsavedChanges, items } = useDriveRendererToolbar()
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [pendingRendererId, setPendingRendererId] =
    useState<DriveRendererId | null>(null)
  const versionItemId = getDriveFileVersionItemId(snapshot)
  useEffect(() => {
    if (!versionItemId) return
    const openRequestedHistory = () => {
      const url = new URL(window.location.href)
      const currentPath = new URL(
        snapshot.current.browserUrl,
        window.location.origin
      ).pathname
      if (
        url.pathname !== currentPath &&
        url.pathname !== buildOwnerDriveBrowserUrl(versionItemId)
      )
        return
      if (url.searchParams.get('versions') !== '1') return
      setVersionsOpen(true)
      url.searchParams.delete('versions')
      window.history.replaceState(
        window.history.state,
        '',
        `${url.pathname}${url.search}${url.hash}`
      )
    }
    openRequestedHistory()
    window.addEventListener('popstate', openRequestedHistory)
    return () => window.removeEventListener('popstate', openRequestedHistory)
  }, [snapshot.current.browserUrl, versionItemId])
  const pdfExport = useDriveMarkdownPdfExport({
    snapshot,
    context: annotationContext,
    hasUnsavedChanges,
  })
  const useFloatingChrome = body && selected.id === 'iframe'
  const hidePreviewChrome = useFloatingChrome && snapshot.context === 'share'
  const requestRendererChange = (id: DriveRendererId) => {
    if (id === selected.id || editContext?.reloading || editContext?.savingText)
      return
    if (hasUnsavedChanges) {
      setPendingRendererId(id)
      return
    }
    onSelect(id)
  }
  const confirmRendererChange = () => {
    if (!pendingRendererId || editContext?.reloading || editContext?.savingText)
      return
    const nextRendererId = pendingRendererId
    setPendingRendererId(null)
    onSelect(nextRendererId)
  }
  return (
    <>
      {hidePreviewChrome ? null : useFloatingChrome ? (
        <DrivePreviewFloatingMenu
          snapshot={snapshot}
          rendererItems={items}
          rendererOptions={options}
          selectedRendererId={selected.id}
          onRendererChange={requestRendererChange}
          onOpenVersions={() => setVersionsOpen(true)}
        />
      ) : (
        <DrivePreviewHeader
          snapshot={snapshot}
          rendererItems={items}
          rendererOptions={options}
          selectedRendererId={selected.id}
          onRendererChange={requestRendererChange}
          onOpenVersions={() => setVersionsOpen(true)}
          pdfExport={
            pdfExport.available
              ? {
                  exporting: pdfExport.exporting,
                  disabledReason: pdfExport.disabledReason,
                  onExport: pdfExport.exportPdf,
                }
              : undefined
          }
        />
      )}
      {versionsOpen && versionItemId ? (
        <DriveFileVersionsDialog
          itemId={versionItemId}
          open={versionsOpen}
          shareContext={
            snapshot.context === 'share' && annotationContext?.context === 'share'
              ? {
                  shareId: annotationContext.shareId,
                  itemId: annotationContext.itemId,
                }
              : undefined
          }
          canRestore={
            snapshot.context === 'owner' || Boolean(snapshot.isOwner)
          }
          canDelete={snapshot.context === 'owner'}
          canViewChangeHistory={isDriveTextDiffPreviewKind(
            snapshot.current.previewKind
          )}
          hasUnsavedChanges={hasUnsavedChanges}
          onChanged={editContext?.reload}
          onOpenChange={setVersionsOpen}
        />
      ) : null}
      <ConfirmDialog
        contentProps={{ 'data-drive-telemetry-scope': 'portal' }}
        open={pendingRendererId !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRendererId(null)
        }}
        title='放弃本地修改？'
        desc='切换打开方式会放弃当前未保存编辑。'
        cancelBtnText='取消'
        confirmText='放弃并切换'
        disabled={Boolean(editContext?.reloading || editContext?.savingText)}
        isLoading={Boolean(editContext?.reloading || editContext?.savingText)}
        handleConfirm={confirmRendererChange}
      />
    </>
  )
}
function DriveRendererShellChrome({
  snapshot,
  body,
  options,
  selected,
  onSelect,
  editContext,
  annotationContext,
  rendererChangeError,
  onRendererMountRefresh,
  onRendererMountRefreshError,
}: {
  readonly snapshot: DriveBrowserSnapshotDto
  readonly body: boolean
  readonly options: readonly DriveRendererOption[]
  readonly selected: DriveRendererOption
  readonly onSelect: (id: DriveRendererId) => void
  readonly editContext?: DriveRendererEditContext
  readonly annotationContext?: DriveAnnotationContext
  readonly rendererChangeError: string | null
  readonly onRendererMountRefresh: (
    id: DriveRendererId,
    mountKey: string
  ) => Promise<void>
  readonly onRendererMountRefreshError: () => void
}) {
  const discussion = usePendingDriveDiscussion()
  return (
    <FilePreviewLayout className='flex h-full min-h-0 w-full flex-col overflow-hidden bg-background'>
      <DriveRendererChromeHeaderAndDialogs
        snapshot={snapshot}
        body={body}
        options={options}
        selected={selected}
        onSelect={onSelect}
        editContext={editContext}
        annotationContext={annotationContext}
      />
      {rendererChangeError ? (
        <Alert status='danger' className='rounded-none border-x-0 border-t-0'>
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{rendererChangeError}</Alert.Description>
          </Alert.Content>
        </Alert>
      ) : null}
      {discussion?.error ? (
        <Alert>
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{discussion.error}</Alert.Description>
          </Alert.Content>
        </Alert>
      ) : null}
      <div
        className='min-h-0 flex-1 overflow-hidden'
        onInputCapture={discussion?.cancel}
      >
        <DriveRendererMountGate
          snapshot={snapshot}
          selected={selected}
          body={body}
          editContext={editContext}
          annotationContext={annotationContext}
          onRefresh={onRendererMountRefresh}
          onRefreshError={onRendererMountRefreshError}
        />
      </div>
    </FilePreviewLayout>
  )
}
function DriveRendererMountGate({
  snapshot,
  selected,
  body,
  editContext,
  annotationContext,
  onRefresh,
  onRefreshError,
}: {
  readonly snapshot: DriveBrowserSnapshotDto
  readonly selected: DriveRendererOption
  readonly body: boolean
  readonly editContext?: DriveRendererEditContext
  readonly annotationContext?: DriveAnnotationContext
  readonly onRefresh: (id: DriveRendererId, mountKey: string) => Promise<void>
  readonly onRefreshError: () => void
}) {
  const refreshRequired =
    (selected.id === 'mdxeditor' || selected.id === 'tiptap') &&
    Boolean(snapshot.collaboration?.enabled && editContext?.reload)
  const [ready, setReady] = useState(!refreshRequired)
  const refreshRequestedRef = useRef(false)
  const snapshotBeforeExistingReloadRef =
    useRef<DriveBrowserSnapshotDto | null>(null)
  const refreshRef = useRef(onRefresh)
  const refreshErrorRef = useRef(onRefreshError)
  refreshRef.current = onRefresh
  refreshErrorRef.current = onRefreshError
  useEffect(() => {
    if (!refreshRequired || ready || refreshRequestedRef.current) return
    if (editContext?.reloading) {
      snapshotBeforeExistingReloadRef.current ??= snapshot
      return
    }
    if (snapshotBeforeExistingReloadRef.current) {
      const reloadUpdatedSnapshot =
        snapshotBeforeExistingReloadRef.current !== snapshot
      snapshotBeforeExistingReloadRef.current = null
      if (reloadUpdatedSnapshot) {
        setReady(true)
        return
      }
    }
    refreshRequestedRef.current = true
    void refreshRef
      .current(selected.id, `${snapshot.current.id}:${selected.id}`)
      .then(() => {
        setReady(true)
      })
      .catch(() => {
        refreshErrorRef.current()
      })
  }, [
    editContext?.reloading,
    ready,
    refreshRequired,
    selected.id,
    snapshot.current.id,
  ])
  if (!ready) return null
  return (
    <DriveRendererContent
      snapshot={snapshot}
      selected={selected}
      body={body}
      editContext={editContext}
      annotationContext={annotationContext}
    />
  )
}
export async function refreshBeforeDriveRendererMount(input: {
  readonly id: DriveRendererId
  readonly collaborationEnabled: boolean
  readonly reload?: () => Promise<DriveBrowserSnapshotDto>
}): Promise<void> {
  if (
    (input.id !== 'mdxeditor' && input.id !== 'tiptap') ||
    !input.collaborationEnabled ||
    !input.reload
  )
    return
  await input.reload()
}
export function DriveRendererContent({
  snapshot,
  selected,
  body = false,
  editContext,
  annotationContext,
}: {
  readonly snapshot: DriveBrowserSnapshotDto
  readonly selected: DriveRendererOption
  readonly body?: boolean
  readonly editContext?: DriveRendererEditContext
  readonly annotationContext?: DriveAnnotationContext
}) {
  const preview = snapshot.preview
  const editUnavailableLabel = getDriveEditUnavailableLabel(snapshot)
  const editUnavailableItems = useMemo(
    () =>
      editUnavailableLabel
        ? [
            {
              kind: 'status' as const,
              id: 'drive-edit-unavailable-reason',
              label: editUnavailableLabel,
            },
          ]
        : [],
    [editUnavailableLabel]
  )
  useRegisterDriveRendererToolbarItems(
    'drive-edit-unavailable',
    editUnavailableItems
  )
  const imageUploadContext = useMemo(
    () => getDriveDocumentImageUploadContext(snapshot, annotationContext),
    [annotationContext, snapshot]
  )
  const collaborationContext = useMemo(
    () => getDriveCollaborationContext(snapshot, annotationContext),
    [annotationContext, snapshot]
  )
  const containerClassName =
    selected.container === 'media'
      ? MEDIA_CONTAINER_CLASSNAME
      : selected.container === 'reading'
        ? READING_CONTAINER_CLASSNAME
        : FULL_CONTAINER_CLASSNAME
  const contentHostClassName = cn(
    'h-full min-h-0',
    selected.container === 'full' || selected.id === 'markdown'
      ? 'overflow-hidden'
      : 'overflow-auto'
  )
  const renderContent = (content: ReactNode) => (
    <div className={contentHostClassName}>
      {body || selected.id === 'markdown' ? (
        content
      ) : (
        <div className={containerClassName}>{content}</div>
      )}
    </div>
  )
  if (!preview || selected.id === 'download') {
    return renderContent(<DriveDownloadRenderer current={snapshot.current} />)
  }
  if (selected.id === 'markdown') {
    return renderContent(
      <DriveMarkdownRenderer
        current={snapshot.current}
        preview={preview}
        edit={snapshot.edit}
        editContext={editContext}
        annotationContext={annotationContext}
        collaboration={snapshot.collaboration}
        collaborationContext={collaborationContext}
      />
    )
  }
  if (selected.id === 'tiptap') {
    return renderContent(
      <DriveTipTapRenderer
        current={snapshot.current}
        preview={preview}
        edit={snapshot.edit}
        editContext={editContext}
        annotationContext={annotationContext}
        imageUploadContext={imageUploadContext}
      />
    )
  }
  if (selected.id === 'mdxeditor') {
    return renderContent(
      <DriveMDXeditorRenderer
        current={snapshot.current}
        preview={preview}
        edit={snapshot.edit}
        editContext={editContext}
        annotationContext={annotationContext}
        imageUploadContext={imageUploadContext}
      />
    )
  }
  if (selected.id === 'code') {
    return renderContent(
      <DriveCodeRenderer
        current={snapshot.current}
        preview={preview}
        edit={snapshot.edit}
        editContext={editContext}
        collaboration={snapshot.collaboration}
        collaborationContext={collaborationContext}
      />
    )
  }
  if (selected.id === 'image') {
    return renderContent(
      <DriveImageRenderer current={snapshot.current} preview={preview} />
    )
  }
  if (selected.id === 'iframe' && preview.visitUrl) {
    return renderContent(
      <DriveIframeRenderer
        current={snapshot.current}
        visitUrl={preview.visitUrl}
      />
    )
  }
  return renderContent(
    <DriveCodeRenderer
      current={snapshot.current}
      preview={preview}
      edit={snapshot.edit}
      editContext={editContext}
      collaboration={snapshot.collaboration}
      collaborationContext={collaborationContext}
    />
  )
}
function getDriveEditUnavailableLabel(
  snapshot: DriveBrowserSnapshotDto
): string | null {
  const reason = snapshot.edit?.canEdit === false ? snapshot.edit.reason : null
  return reason ? DRIVE_EDIT_UNAVAILABLE_LABELS[reason] : null
}
function getDriveDocumentImageUploadContext(
  snapshot: DriveBrowserSnapshotDto,
  annotationContext?: DriveAnnotationContext
): DriveDocumentImageUploadContext | undefined {
  if (snapshot.current.type !== 'file' || snapshot.preview?.kind !== 'markdown')
    return undefined
  if (annotationContext?.context === 'share') {
    const rootItemId = snapshot.breadcrumbs[0]?.id ?? snapshot.current.id
    return {
      kind: 'share',
      shareId: annotationContext.shareId,
      itemId: snapshot.current.id === rootItemId ? null : snapshot.current.id,
    }
  }
  return { kind: 'owner', itemId: snapshot.current.id }
}
