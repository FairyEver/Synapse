import {
  Button,
  buttonVariants,
  Chip,
  Link,
  Modal,
  Skeleton,
  Table,
  Tooltip,
  toast,
} from '@heroui/react'
import { useState, type ReactNode } from 'react'
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query'
import {
  buildOwnerDriveChangesUrl,
  buildShareDriveChangesUrl,
  type DriveFileVersionDto,
  type DriveFileVersionSource,
} from '@synapse/shared'
import {
  ArrowUpRight,
  Download,
  GitCompareArrows,
  Loader2,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { RelativeTime } from '@/components/relative-time'
import { trackedDriveFileVersionsApi as driveFileVersionsApi } from './shared/drive-telemetry-api'
import { cn } from '@/lib/utils'
import { formatDriveBrowserBytes } from './shared/drive-format'
import { startDriveOperation } from './shared/drive-telemetry'
const versionPageSize = 100
const versionSkeletonRows = [0, 1, 2] as const
type ConfirmTarget =
  | {
      action: 'restore'
      version: DriveFileVersionDto
    }
  | {
      action: 'delete'
      version: DriveFileVersionDto
    }
  | null
export type DriveFileVersionShareContext = {
  readonly shareId: string
  readonly itemId?: string | null
}

export function DriveFileVersionsDialog({
  itemId,
  open,
  shareContext,
  canRestore,
  canDelete,
  canViewChangeHistory = false,
  hasUnsavedChanges = false,
  onChanged,
  onOpenChange,
}: {
  readonly itemId: string
  readonly open: boolean
  readonly shareContext?: DriveFileVersionShareContext
  readonly canRestore?: boolean
  readonly canDelete?: boolean
  readonly canViewChangeHistory?: boolean
  readonly hasUnsavedChanges?: boolean
  readonly onChanged?: () => void | Promise<unknown>
  readonly onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget>(null)
  const isShare = Boolean(shareContext)
  const effectiveCanRestore = canRestore ?? !isShare
  const effectiveCanDelete = canDelete ?? !isShare
  const versionsQueryKey = shareContext
    ? ['drive-file-versions', 'share', shareContext.shareId, shareContext.itemId ?? null, itemId]
    : ['drive-file-versions', itemId]
  const changeHistoryUrl = shareContext
    ? buildShareDriveChangesUrl(shareContext.shareId, shareContext.itemId)
    : buildOwnerDriveChangesUrl(itemId)
  const getDownloadUrl = (versionId: string) =>
    shareContext
      ? driveFileVersionsApi.shareDownloadUrl(shareContext.shareId, shareContext.itemId, versionId)
      : driveFileVersionsApi.downloadUrl(itemId, versionId)
  const versionsQuery = useInfiniteQuery({
    queryKey: versionsQueryKey,
    queryFn: ({ pageParam }) =>
      shareContext
        ? driveFileVersionsApi.listShare(shareContext.shareId, shareContext.itemId, {
            offset: pageParam,
            limit: versionPageSize,
          })
        : driveFileVersionsApi.list(itemId, {
            offset: pageParam,
            limit: versionPageSize,
          }),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.page.nextOffset ?? undefined,
    enabled: open,
  })
  const versions = versionsQuery.data?.pages.flatMap((page) => page.items) ?? []
  const invalidateVersionState = () => {
    void queryClient.invalidateQueries({
      queryKey: versionsQueryKey,
    })
    void queryClient.invalidateQueries({ queryKey: ['drive-browser'] })
    void Promise.resolve(onChanged?.()).catch(() => undefined)
  }
  const restoreMutation = useMutation({
    mutationFn: (versionId: string) =>
      trackVersionOperation('web.drive.version.restore', () =>
        driveFileVersionsApi.restore(itemId, versionId)
      ),
    onSuccess: () => {
      setConfirmTarget(null)
      invalidateVersionState()
      toast.success('已恢复')
    },
    onError: (error: Error) => toast.danger(error.message),
  })
  const deleteMutation = useMutation({
    mutationFn: (versionId: string) =>
      trackVersionOperation('web.drive.version.delete', () =>
        driveFileVersionsApi.delete(itemId, versionId)
      ),
    onSuccess: (result) => {
      setConfirmTarget(null)
      invalidateVersionState()
      toast.success(result.deletePending ? '清理中' : '已删除')
    },
    onError: (error: Error) => toast.danger(error.message),
  })
  const confirming = restoreMutation.isPending || deleteMutation.isPending
  const restoreWillDiscardDraft =
    confirmTarget?.action === 'restore' && hasUnsavedChanges
  const confirmTitle = restoreWillDiscardDraft
    ? '放弃本地修改？'
    : confirmTarget?.action === 'restore'
      ? '恢复版本'
      : '删除版本'
  const confirmText = confirmTarget?.action === 'restore' ? '恢复' : '删除'
  const confirmDesc =
    confirmTarget?.action === 'restore'
      ? restoreWillDiscardDraft
        ? `恢复 v${confirmTarget.version.versionNumber} 会放弃当前未保存修改。`
        : `将 v${confirmTarget.version.versionNumber} 恢复为当前版本。`
      : `删除 v${confirmTarget?.version.versionNumber ?? ''} 后无法恢复。`
  return (
    <>
      <Modal.Backdrop isOpen={open} onOpenChange={onOpenChange}>
        <Modal.Container>
          <Modal.Dialog
            data-drive-telemetry-scope='portal'
            className='sm:max-w-3xl'
            aria-describedby={undefined}
          >
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>{'\u5386\u53F2\u7248\u672C'}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              <DriveFileVersionContent
                itemId={itemId}
                versions={versions}
                totalCount={versionsQuery.data?.pages[0]?.total}
                canViewChangeHistory={canViewChangeHistory}
                changeHistoryUrl={changeHistoryUrl}
                getDownloadUrl={getDownloadUrl}
                canRestore={effectiveCanRestore}
                canDelete={effectiveCanDelete}
                loading={versionsQuery.isLoading}
                error={
                  versions.length === 0 &&
                  versionsQuery.error instanceof Error
                    ? versionsQuery.error.message
                    : null
                }
                loadMoreError={
                  versions.length > 0 &&
                  versionsQuery.isFetchNextPageError &&
                  versionsQuery.error instanceof Error
                    ? versionsQuery.error.message
                    : null
                }
                hasMore={versionsQuery.hasNextPage}
                loadingMore={versionsQuery.isFetchingNextPage}
                onRetry={() => {
                  void versionsQuery.refetch()
                }}
                onLoadMore={() => {
                  void versionsQuery.fetchNextPage()
                }}
                onRestore={(version) =>
                  setConfirmTarget({ action: 'restore', version })
                }
                onDelete={(version) =>
                  setConfirmTarget({ action: 'delete', version })
                }
              />
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      {confirmTarget ? (
        <ConfirmDialog
          contentProps={{ 'data-drive-telemetry-scope': 'portal' }}
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setConfirmTarget(null)
          }}
          title={confirmTitle}
          desc={confirmDesc}
          cancelBtnText='取消'
          confirmText={confirmText}
          destructive={confirmTarget.action === 'delete'}
          isLoading={confirming}
          handleConfirm={() => {
            if (confirmTarget.action === 'restore') {
              restoreMutation.mutate(confirmTarget.version.id)
              return
            }
            deleteMutation.mutate(confirmTarget.version.id)
          }}
        />
      ) : null}
    </>
  )
}
export function DriveFileVersionContent({
  itemId,
  versions,
  totalCount,
  canViewChangeHistory = false,
  changeHistoryUrl,
  getDownloadUrl,
  canRestore = true,
  canDelete = true,
  loading,
  error,
  loadMoreError,
  hasMore,
  loadingMore,
  onRetry,
  onLoadMore,
  onRestore,
  onDelete,
}: {
  readonly itemId: string
  readonly versions: readonly DriveFileVersionDto[]
  readonly totalCount?: number
  readonly canViewChangeHistory?: boolean
  readonly changeHistoryUrl?: string
  readonly getDownloadUrl?: (versionId: string) => string
  readonly canRestore?: boolean
  readonly canDelete?: boolean
  readonly loading: boolean
  readonly error: string | null
  readonly loadMoreError: string | null
  readonly hasMore: boolean
  readonly loadingMore: boolean
  readonly onRetry: () => void
  readonly onLoadMore: () => void
  readonly onRestore: (version: DriveFileVersionDto) => void
  readonly onDelete: (version: DriveFileVersionDto) => void
}) {
  if (loading) {
    return <DriveFileVersionTable skeleton />
  }
  if (error) {
    return (
      <div className='flex min-h-48 flex-1 flex-col items-center justify-center gap-3 rounded-2xl border border-separator p-4 text-center'>
        <div className='grid gap-1 text-sm'>
          <div className='font-medium'>读取失败</div>
          <div className='text-muted'>{error}</div>
        </div>
        <Button type='button' variant='outline' size='sm' onPress={onRetry}>
          重试
        </Button>
      </div>
    )
  }
  if (versions.length === 0) {
    return (
      <div className='flex min-h-48 flex-1 items-center justify-center rounded-2xl border border-separator p-4 text-sm text-muted'>
        暂无历史版本
      </div>
    )
  }
  const footer =
    hasMore || loadMoreError ? (
      <Table.Footer className='flex-col justify-center gap-2'>
        {loadMoreError ? (
          <div className='text-center text-sm text-danger'>
            加载更多失败：{loadMoreError}
          </div>
        ) : null}
        {hasMore ? (
          <Button
            type='button'
            variant='outline'
            size='sm'
            isDisabled={loadingMore}
            onPress={onLoadMore}
          >
            {loadingMore ? <Loader2 className='animate-spin' /> : null}
            {loadingMore ? '加载中' : '加载更多'}
          </Button>
        ) : null}
      </Table.Footer>
    ) : null
  const displayTotal = totalCount ?? versions.length
  return (
    <>
      {canViewChangeHistory ? (
        <div className='mb-3 flex flex-wrap items-center justify-between gap-2'>
          <span className='text-sm tabular-nums text-muted'>
            共 {displayTotal} 个版本
          </span>
          <a
            href={changeHistoryUrl ?? buildOwnerDriveChangesUrl(itemId)}
            target='_blank'
            rel='noopener noreferrer'
            data-drive-telemetry-event='web.drive.version.change-history-open'
            className={buttonVariants({ variant: 'secondary', size: 'sm' })}
          >
            <GitCompareArrows className='size-4' aria-hidden />
            变更历史
            <ArrowUpRight className='size-3.5 text-muted' aria-hidden />
          </a>
        </div>
      ) : null}
      <DriveFileVersionTable footer={footer}>
        {versions.map((version) => (
          <DriveFileVersionRow
            key={version.id}
            itemId={itemId}
            version={version}
            downloadUrl={
              getDownloadUrl
                ? getDownloadUrl(version.id)
                : driveFileVersionsApi.downloadUrl(itemId, version.id)
            }
            canRestore={canRestore}
            canDelete={canDelete}
            onRestore={onRestore}
            onDelete={onDelete}
          />
        ))}
      </DriveFileVersionTable>
    </>
  )
}
function DriveFileVersionTable({
  children,
  footer,
  skeleton = false,
}: {
  readonly children?: ReactNode
  readonly footer?: ReactNode
  readonly skeleton?: boolean
}) {
  return (
    <Table>
      <Table.ScrollContainer>
        <Table.Content
          aria-label='文件列表'
          className='min-w-[680px] table-fixed'
        >
          <Table.Header>
            <Table.Column isRowHeader className='w-40'>
              版本
            </Table.Column>
            <Table.Column className='w-24'>来源</Table.Column>
            <Table.Column className='w-24 text-right'>大小</Table.Column>
            <Table.Column className='w-44'>创建时间</Table.Column>
            <Table.Column className='w-40 text-right' aria-label='操作' />
          </Table.Header>
          <Table.Body>
            {skeleton ? <DriveFileVersionTableSkeleton /> : children}
          </Table.Body>
        </Table.Content>
      </Table.ScrollContainer>
      {footer}
    </Table>
  )
}
function DriveFileVersionTableSkeleton() {
  return (
    <>
      {versionSkeletonRows.map((row) => (
        <Table.Row key={row}>
          <Table.Cell>
            <div className='flex items-center gap-2'>
              <Skeleton className='h-4 w-10' />
              <Skeleton className='h-5 w-12' />
            </div>
          </Table.Cell>
          <Table.Cell>
            <Skeleton className='h-5 w-12' />
          </Table.Cell>
          <Table.Cell>
            <Skeleton className='ml-auto h-4 w-14' />
          </Table.Cell>
          <Table.Cell>
            <Skeleton className='h-4 w-32' />
          </Table.Cell>
          <Table.Cell>
            <Skeleton className='ml-auto h-8 w-28' />
          </Table.Cell>
        </Table.Row>
      ))}
    </>
  )
}
function DriveFileVersionRow({
  itemId,
  version,
  downloadUrl,
  canRestore,
  canDelete,
  onRestore,
  onDelete,
}: {
  readonly itemId: string
  readonly version: DriveFileVersionDto
  readonly downloadUrl?: string
  readonly canRestore: boolean
  readonly canDelete: boolean
  readonly onRestore: (version: DriveFileVersionDto) => void
  readonly onDelete: (version: DriveFileVersionDto) => void
}) {
  const canDownload = !version.deletePending
  const canModify = !version.isCurrent && !version.deletePending
  return (
    <Table.Row>
      <Table.Cell>
        <div className='flex min-w-0 items-center gap-2'>
          <span className='shrink-0 font-medium tabular-nums'>
            v{version.versionNumber}
          </span>
          <DriveFileVersionBadges version={version} />
        </div>
      </Table.Cell>
      <Table.Cell>
        <Chip variant='secondary'>
          {driveVersionSourceLabel(version.source)}
        </Chip>
      </Table.Cell>
      <Table.Cell className='text-right tabular-nums text-muted'>
        {formatDriveBrowserBytes(version.size)}
      </Table.Cell>
      <Table.Cell className='truncate tabular-nums text-muted'>
        <RelativeTime value={version.createdAt} />
      </Table.Cell>
      <Table.Cell>
        <div className='flex items-center justify-end gap-1'>
          {canDownload ? (
            <DriveVersionActionButton
              telemetryEvent='web.drive.version.download'
              href={downloadUrl ?? driveFileVersionsApi.downloadUrl(itemId, version.id)}
              label={`下载 v${version.versionNumber}`}
              tooltip='下载'
            >
              <Download className='size-4' />
            </DriveVersionActionButton>
          ) : null}
          {canRestore && canModify ? (
            <DriveVersionActionButton
              telemetryEvent='web.drive.version.restore-open'
              label={`恢复 v${version.versionNumber}`}
              tooltip='恢复'
              onClick={() => onRestore(version)}
            >
              <RotateCcw />
            </DriveVersionActionButton>
          ) : null}
          {canDelete && canModify ? (
            <DriveVersionActionButton
              telemetryEvent='web.drive.version.delete-open'
              destructive
              label={`删除 v${version.versionNumber}`}
              tooltip='删除'
              onClick={() => onDelete(version)}
            >
              <Trash2 />
            </DriveVersionActionButton>
          ) : null}
        </div>
      </Table.Cell>
    </Table.Row>
  )
}
function DriveFileVersionBadges({
  version,
}: {
  readonly version: DriveFileVersionDto
}) {
  return (
    <div className='flex min-w-0 items-center gap-1'>
      {version.isCurrent ? <Chip>当前</Chip> : null}
      {version.deletePending ? <Chip variant='soft'>待清理</Chip> : null}
    </div>
  )
}
function DriveVersionActionButton({
  children,
  destructive = false,
  disabled = false,
  href,
  label,
  onClick,
  tooltip,
  telemetryEvent,
}: {
  readonly children: ReactNode
  readonly destructive?: boolean
  readonly disabled?: boolean
  readonly href?: string
  readonly label: string
  readonly onClick?: () => void
  readonly tooltip: string
  readonly telemetryEvent: string
}) {
  const className = cn('size-8', destructive && 'text-danger hover:text-danger')
  const button = href ? (
    <Link
      className={className}
      aria-label={label}
      data-drive-telemetry-event={telemetryEvent}
      href={href}
    >
      <Link.Icon className='size-4'>{children}</Link.Icon>
    </Link>
  ) : (
    <Button
      data-drive-telemetry-event={telemetryEvent}
      type='button'
      variant='ghost'
      isIconOnly
      className={className}
      aria-label={label}
      isDisabled={disabled}
      onPress={onClick}
    >
      {children}
    </Button>
  )
  return (
    <Tooltip>
      {button}
      <Tooltip.Content>{tooltip}</Tooltip.Content>
    </Tooltip>
  )
}
async function trackVersionOperation<T>(
  eventKey: string,
  operation: () => Promise<T>
): Promise<T> {
  const finish = startDriveOperation(eventKey, 'drive-versions')
  try {
    const result = await operation()
    finish('success')
    return result
  } catch (error) {
    finish('failure')
    throw error
  }
}
function driveVersionSourceLabel(source: DriveFileVersionSource) {
  const labels: Record<DriveFileVersionSource, string> = {
    upload: '上传',
    online_edit: '编辑',
    collaboration: '协同编辑',
    restore: '恢复',
  }
  return labels[source]
}
