import {
  Alert,
  Button,
  buttonVariants,
  Chip,
  Dropdown,
  Input,
  Label,
  ListBox,
  Popover,
  Select,
  Separator,
  Skeleton,
  Tabs,
  ToggleButton,
  ToggleButtonGroup,
  Toolbar,
  toast,
} from '@heroui/react'
import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import {
  isDriveTextDiffPreviewKind,
  type DriveBrowserSnapshotDto,
  type DriveFileVersionContentDto,
  type DriveFileVersionDto,
} from '@synapse/shared'
import {
  ArrowUpDown,
  Calendar,
  ChevronDown,
  Download,
  FileText,
  Filter,
  GitCompareArrows,
  Loader2,
  RotateCcw,
} from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-dialog'
import {
  RelativeTime,
  formatExactDateTime,
  formatRelativeDateTime,
} from '@/components/relative-time'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { cn } from '@/lib/utils'
import {
  DriveBrowserPasswordForm,
  DriveShareEntryLayout,
  DriveShareEntryLoading,
  DriveShareErrorState,
  DriveShareInvalidState,
} from '../drive-browser-page'
import { useDriveBrowser } from '../use-drive-browser'
import { formatDriveBrowserBytes } from '../shared/drive-format'
import {
  trackedDriveBrowserApi as driveBrowserApi,
  trackedDriveFileVersionsApi as driveFileVersionsApi,
} from '../shared/drive-telemetry-api'
import { DriveTelemetryBoundary } from '../shared/drive-telemetry-boundary'
import {
  computeLineDiff,
  getDiffStats,
  type DiffLineOp,
  type DiffStats,
  type GapExpansionRange,
} from './change-history-diff'
import {
  buildPreviousComparableMap,
  driveChangeSourceLabel,
  EMPTY_BASE_VERSION_ID,
  filterChangeHistoryVersions,
  resolveRangeCumulativeBounds,
  resolveServerVersionFilterParams,
  toLocalCalendarDate,
  type ChangeHistoryDiffStyle,
  type ChangeHistoryFeedOrder,
  type ChangeHistoryFilterState,
  type ChangeHistorySourceFilter,
  type ChangeHistoryTimePreset,
  type ChangeHistoryViewMode,
} from './change-history-model'
import {
  DriveChangeHistoryDiffView,
  GAP_INCREMENTAL_STEP,
  type GapExpandAction,
} from './drive-change-history-diff-view'

const VERSION_PAGE_SIZE = 100
const FEED_BATCH_SIZE = 10
const FEED_EAGER_ACTIVE_COUNT = 4
const FEED_JUMP_EXPAND_MAX = 20

function TimelineTime({ value }: { readonly value: string }) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return <span>-</span>
  const exact = formatExactDateTime(date)
  return (
    <time
      dateTime={date.toISOString()}
      title={exact}
      aria-label={exact}
      className='whitespace-nowrap'
    >
      {formatRelativeDateTime(date)}
    </time>
  )
}

const QUICK_TIME_PRESETS: ReadonlyArray<{
  readonly id: Exclude<ChangeHistoryTimePreset, 'custom'>
  readonly label: string
}> = [
  { id: 'all', label: '全部' },
  { id: '7d', label: '近 7 天' },
  { id: '14d', label: '近 14 天' },
  { id: '30d', label: '近 30 天' },
]

function formatCompactDateRange(from: string, to: string): string {
  const shortFrom = from ? from.slice(5) : ''
  const shortTo = to ? to.slice(5) : ''
  if (shortFrom && shortTo) return `${shortFrom} ~ ${shortTo}`
  if (shortFrom) return `${shortFrom} 起`
  if (shortTo) return `截至 ${shortTo}`
  return '自定义时段'
}

const SOURCE_OPTIONS: ReadonlyArray<{
  readonly id: ChangeHistorySourceFilter
  readonly label: string
}> = [
  { id: 'all', label: '全部来源' },
  { id: 'online_edit', label: '编辑' },
  { id: 'collaboration', label: '协同编辑' },
  { id: 'upload', label: '上传' },
  { id: 'restore', label: '恢复' },
]

export type DriveChangeHistoryPageProps =
  | {
      readonly context?: 'owner'
      readonly itemId: string
    }
  | {
      readonly context: 'share'
      readonly shareId: string
      readonly itemId?: string
      readonly initialPassword?: string
      readonly onInitialPasswordConsumed?: () => void
    }

type ChangeHistorySource =
  | {
      readonly kind: 'owner'
      readonly itemId: string
    }
  | {
      readonly kind: 'share'
      readonly shareId: string
      readonly shareItemId: string | null
      readonly itemId: string
    }

export function DriveChangeHistoryPage(props: DriveChangeHistoryPageProps) {
  if (props.context === 'share') {
    return (
      <DriveTelemetryBoundary scope='share'>
        <ShareDriveChangeHistoryLoader
          shareId={props.shareId}
          itemId={props.itemId}
          initialPassword={props.initialPassword}
          onInitialPasswordConsumed={props.onInitialPasswordConsumed}
        />
      </DriveTelemetryBoundary>
    )
  }
  return (
    <DriveTelemetryBoundary scope='owner'>
      <OwnerDriveChangeHistoryLoader itemId={props.itemId} />
    </DriveTelemetryBoundary>
  )
}

function OwnerDriveChangeHistoryLoader({
  itemId,
}: {
  readonly itemId: string
}) {
  const queryClient = useQueryClient()
  const itemQuery = useQuery({
    queryKey: ['drive-change-history-item', itemId],
    queryFn: () => driveBrowserApi.getOwnerItem(itemId, 'standalone'),
  })

  if (itemQuery.isLoading) {
    return (
      <div className='min-h-screen bg-background'>
        <div className='border-b border-separator bg-surface px-6 py-4'>
          <Skeleton className='h-6 w-64' />
        </div>
        <div className='mx-auto grid max-w-[1440px] gap-4 p-6 lg:grid-cols-[320px_minmax(0,1fr)]'>
          <Skeleton className='h-96 rounded-2xl' />
          <Skeleton className='h-96 rounded-2xl' />
        </div>
      </div>
    )
  }

  if (itemQuery.error instanceof Error || !itemQuery.data?.current) {
    return (
      <div className='flex min-h-screen items-center justify-center bg-background p-6'>
        <div className='w-full max-w-md'>
          <Alert status='danger'>
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>无法加载变更历史</Alert.Title>
              <Alert.Description>
                <p>
                  {itemQuery.error instanceof Error
                    ? itemQuery.error.message
                    : '文档不存在或无权访问。'}
                </p>
                <div className='mt-3'>
                  <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    onPress={() => void itemQuery.refetch()}
                  >
                    重试
                  </Button>
                </div>
              </Alert.Description>
            </Alert.Content>
          </Alert>
        </div>
      </div>
    )
  }

  return (
    <DriveChangeHistoryView
      snapshot={itemQuery.data}
      source={{ kind: 'owner', itemId }}
      canRestore
      onRestored={() => {
        void queryClient.invalidateQueries({
          queryKey: ['drive-change-history-item', itemId],
        })
      }}
    />
  )
}

function ShareDriveChangeHistoryLoader({
  shareId,
  itemId,
  initialPassword,
  onInitialPasswordConsumed,
}: {
  readonly shareId: string
  readonly itemId?: string
  readonly initialPassword?: string
  readonly onInitialPasswordConsumed?: () => void
}) {
  const state = useDriveBrowser({
    context: 'share',
    shareId,
    itemId,
    initialPassword,
  })
  const shareTargetKey = `${shareId}:${itemId ?? ''}`
  const [initialPasswordRejectedKey, setInitialPasswordRejectedKey] = useState<
    string | null
  >(null)
  const consumedInitialPasswordKeyRef = useRef<string | null>(null)

  useEffect(() => {
    if (!initialPassword) {
      consumedInitialPasswordKeyRef.current = null
      return
    }
    if (state.status !== 'ready' && state.status !== 'passwordRequired') return
    if (consumedInitialPasswordKeyRef.current === shareTargetKey) return
    consumedInitialPasswordKeyRef.current = shareTargetKey
    if (
      state.status === 'passwordRequired' &&
      initialPasswordRejectedKey !== shareTargetKey
    ) {
      setInitialPasswordRejectedKey(shareTargetKey)
    }
    onInitialPasswordConsumed?.()
  }, [
    initialPassword,
    initialPasswordRejectedKey,
    onInitialPasswordConsumed,
    shareTargetKey,
    state.status,
  ])

  useEffect(() => {
    if (state.status === 'ready' && initialPasswordRejectedKey !== null) {
      setInitialPasswordRejectedKey(null)
    }
  }, [initialPasswordRejectedKey, state.status])

  if (state.status !== 'ready') {
    return (
      <DriveShareEntryLayout>
        {state.status === 'loading' ? <DriveShareEntryLoading /> : null}
        {state.status === 'invalidShare' ? <DriveShareInvalidState /> : null}
        {state.status === 'error' ? (
          <DriveShareErrorState
            message={state.message}
            retrying={state.retrying}
            onRetry={state.retry}
          />
        ) : null}
        {state.status === 'passwordRequired' ? (
          <DriveBrowserPasswordForm
            message={state.message}
            unlocking={state.unlocking}
            unlockError={
              state.unlockError ??
              (initialPasswordRejectedKey === shareTargetKey
                ? state.message
                : null)
            }
            onUnlock={state.unlock}
          />
        ) : null}
      </DriveShareEntryLayout>
    )
  }

  return (
    <DriveChangeHistoryView
      snapshot={state.snapshot}
      source={{
        kind: 'share',
        shareId,
        shareItemId: itemId ?? null,
        itemId: state.snapshot.current.id,
      }}
      canRestore={Boolean(state.snapshot.isOwner)}
      onRestored={() => {
        void state.reload().catch(() => undefined)
      }}
    />
  )
}

function DriveChangeHistoryView({
  snapshot,
  source,
  canRestore,
  onRestored,
}: {
  readonly snapshot: DriveBrowserSnapshotDto
  readonly source: ChangeHistorySource
  readonly canRestore: boolean
  readonly onRestored: () => void
}) {
  const queryClient = useQueryClient()
  const [mode, setMode] = useState<ChangeHistoryViewMode>('single')
  const [filter, setFilter] = useState<ChangeHistoryFilterState>(() => ({
    preset: 'all',
    dateFrom: '',
    dateTo: toLocalCalendarDate(new Date()),
    source: 'all',
  }))
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null)
  const [baseVersionId, setBaseVersionId] = useState<string>(EMPTY_BASE_VERSION_ID)
  const [targetVersionId, setTargetVersionId] = useState<string | null>(null)
  const [rangeClickTarget, setRangeClickTarget] = useState<'base' | 'target'>('target')
  const [incompleteRangeBase, setIncompleteRangeBase] = useState(false)
  const [diffStyle, setDiffStyle] = useState<ChangeHistoryDiffStyle>('unified')
  const [feedOrder, setFeedOrder] = useState<ChangeHistoryFeedOrder>('desc')
  const [feedLimit, setFeedLimit] = useState(FEED_BATCH_SIZE)
  const [activatedFeedIds, setActivatedFeedIds] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [pendingScrollFeedVersionId, setPendingScrollFeedVersionId] = useState<
    string | null
  >(null)
  const [pendingRestorePrevLatestId, setPendingRestorePrevLatestId] = useState<
    string | null
  >(null)
  const [gapExpansions, setGapExpansions] = useState<
    ReadonlyMap<string, GapExpansionRange>
  >(() => new Map())
  const [restoreTarget, setRestoreTarget] = useState<DriveFileVersionDto | null>(
    null
  )
  const [customDateOpen, setCustomDateOpen] = useState(false)
  const [draftDateFrom, setDraftDateFrom] = useState('')
  const [draftDateTo, setDraftDateTo] = useState(() =>
    toLocalCalendarDate(new Date())
  )

  const item = snapshot.current
  const supportsTextDiff =
    item.type === 'file' && isDriveTextDiffPreviewKind(item.previewKind)

  useDocumentTitle(`${item.name} · 变更历史`)

  const serverFilterParams = useMemo(
    () => resolveServerVersionFilterParams(filter),
    [filter]
  )

  const versionsQueryKey = useMemo(
    () =>
      source.kind === 'share'
        ? ([
            'drive-file-versions',
            'share',
            source.shareId,
            source.shareItemId,
            source.itemId,
            serverFilterParams.source ?? '',
            serverFilterParams.createdAfter ?? '',
            serverFilterParams.createdBefore ?? '',
          ] as const)
        : ([
            'drive-file-versions',
            source.itemId,
            serverFilterParams.source ?? '',
            serverFilterParams.createdAfter ?? '',
            serverFilterParams.createdBefore ?? '',
          ] as const),
    [
      serverFilterParams.createdAfter,
      serverFilterParams.createdBefore,
      serverFilterParams.source,
      source,
    ]
  )

  const getDownloadUrl = useCallback(
    (versionId: string) =>
      source.kind === 'share'
        ? driveFileVersionsApi.shareDownloadUrl(
            source.shareId,
            source.shareItemId,
            versionId
          )
        : driveFileVersionsApi.downloadUrl(source.itemId, versionId),
    [source]
  )

  const versionsQuery = useInfiniteQuery({
    queryKey: versionsQueryKey,
    queryFn: ({ pageParam }) =>
      source.kind === 'share'
        ? driveFileVersionsApi.listShare(source.shareId, source.shareItemId, {
            offset: pageParam,
            limit: VERSION_PAGE_SIZE,
            ...serverFilterParams,
          })
        : driveFileVersionsApi.list(source.itemId, {
            offset: pageParam,
            limit: VERSION_PAGE_SIZE,
            ...serverFilterParams,
          }),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.page.nextOffset ?? undefined,
    enabled: supportsTextDiff,
  })

  const allVersionsDesc = useMemo(
    () => versionsQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [versionsQuery.data]
  )
  const serverPrecedingVersion = useMemo(
    () => versionsQuery.data?.pages.at(-1)?.precedingVersion ?? null,
    [versionsQuery.data]
  )
  const totalVersionCount =
    versionsQuery.data?.pages[0]?.total ?? allVersionsDesc.length

  const versionById = useMemo(() => {
    const map = new Map(allVersionsDesc.map((version) => [version.id, version]))
    if (serverPrecedingVersion && !map.has(serverPrecedingVersion.id)) {
      map.set(serverPrecedingVersion.id, serverPrecedingVersion)
    }
    return map
  }, [allVersionsDesc, serverPrecedingVersion])

  const previousComparableById = useMemo(
    () => buildPreviousComparableMap(allVersionsDesc, serverPrecedingVersion),
    [allVersionsDesc, serverPrecedingVersion]
  )

  const filteredVersionsDesc = useMemo(
    () => filterChangeHistoryVersions(allVersionsDesc, filter),
    [allVersionsDesc, filter]
  )

  const comparableAllDesc = useMemo(
    () => allVersionsDesc.filter((version) => !version.deletePending),
    [allVersionsDesc]
  )

  const comparableFilteredDesc = useMemo(
    () => filteredVersionsDesc.filter((version) => !version.deletePending),
    [filteredVersionsDesc]
  )

  // Keep selectedVersionId synchronized with available filtered versions.
  const activeSelectedId = useMemo(() => {
    if (
      selectedVersionId &&
      comparableFilteredDesc.some((version) => version.id === selectedVersionId)
    ) {
      return selectedVersionId
    }
    return comparableFilteredDesc[0]?.id ?? null
  }, [comparableFilteredDesc, selectedVersionId])

  const hasMoreOlder = Boolean(versionsQuery.hasNextPage)

  // Keep range endpoints synchronized when versions load.
  useEffect(() => {
    if (comparableAllDesc.length === 0) return
    if (targetVersionId && versionById.has(targetVersionId)) return
    const latest = comparableAllDesc[0]!
    const prev = previousComparableById.get(latest.id) ?? null
    setTargetVersionId(latest.id)
    setBaseVersionId(
      prev ? prev.id : hasMoreOlder ? latest.id : EMPTY_BASE_VERSION_ID
    )
    setIncompleteRangeBase(!prev && hasMoreOlder)
  }, [
    comparableAllDesc,
    hasMoreOlder,
    previousComparableById,
    targetVersionId,
    versionById,
  ])

  // Auto-load the next page if the selected version sits on a pagination boundary.
  const selectedPrevious = useMemo(
    () =>
      activeSelectedId
        ? (previousComparableById.get(activeSelectedId) ?? null)
        : null,
    [activeSelectedId, previousComparableById]
  )

  useEffect(() => {
    if (
      mode === 'single' &&
      activeSelectedId &&
      !selectedPrevious &&
      versionsQuery.hasNextPage &&
      !versionsQuery.isFetchingNextPage
    ) {
      void versionsQuery.fetchNextPage()
    }
  }, [
    activeSelectedId,
    mode,
    selectedPrevious,
    versionsQuery,
  ])

  // Focus the newly generated current version after a restore completes.
  useEffect(() => {
    if (pendingRestorePrevLatestId === null) return
    const latest = comparableAllDesc[0]
    if (!latest || latest.id === pendingRestorePrevLatestId) return
    setSelectedVersionId(latest.id)
    setTargetVersionId(latest.id)
    setPendingRestorePrevLatestId(null)
  }, [comparableAllDesc, pendingRestorePrevLatestId])

  // Reset feed pagination and expanded gaps when filter, ordering, or mode changes.
  useEffect(() => {
    setFeedLimit(FEED_BATCH_SIZE)
    setActivatedFeedIds(new Set())
    setGapExpansions(new Map())
  }, [filter, feedOrder])

  useEffect(() => {
    setGapExpansions(new Map())
  }, [mode])

  const activeTargetId =
    targetVersionId && versionById.has(targetVersionId)
      ? targetVersionId
      : comparableAllDesc[0]?.id ?? null

  const activeBaseId =
    baseVersionId === EMPTY_BASE_VERSION_ID || versionById.has(baseVersionId)
      ? baseVersionId
      : EMPTY_BASE_VERSION_ID

  const orderedFeedVersions = useMemo(
    () =>
      feedOrder === 'desc'
        ? comparableFilteredDesc
        : [...comparableFilteredDesc].reverse(),
    [comparableFilteredDesc, feedOrder]
  )

  const visibleFeedVersions = useMemo(
    () => orderedFeedVersions.slice(0, feedLimit),
    [feedLimit, orderedFeedVersions]
  )

  const handleActivateFeedVersion = useCallback((versionId: string) => {
    setActivatedFeedIds((prev) => {
      if (prev.has(versionId)) return prev
      const next = new Set(prev)
      next.add(versionId)
      return next
    })
  }, [])

  useEffect(() => {
    if (!pendingScrollFeedVersionId) return
    if (!visibleFeedVersions.some((v) => v.id === pendingScrollFeedVersionId)) return
    const card = document.getElementById(
      `change-feed-${pendingScrollFeedVersionId}`
    )
    card?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    setPendingScrollFeedVersionId(null)
  }, [pendingScrollFeedVersionId, visibleFeedVersions])

  // Collect exact immutable version IDs needed for the active view.
  const neededVersionIds = useMemo(() => {
    if (!supportsTextDiff) return [] as string[]
    const ids = new Set<string>()
    if (mode === 'single' && activeSelectedId) {
      if (selectedPrevious || !hasMoreOlder) {
        ids.add(activeSelectedId)
        if (selectedPrevious) ids.add(selectedPrevious.id)
      }
    } else if (mode === 'range') {
      if (activeBaseId !== EMPTY_BASE_VERSION_ID) ids.add(activeBaseId)
      if (activeTargetId) ids.add(activeTargetId)
    } else if (mode === 'feed') {
      const noObserver = typeof IntersectionObserver === 'undefined'
      visibleFeedVersions.forEach((version, index) => {
        if (
          !noObserver &&
          index >= FEED_EAGER_ACTIVE_COUNT &&
          !activatedFeedIds.has(version.id)
        ) {
          return
        }
        const prev = previousComparableById.get(version.id) ?? null
        if (prev || !hasMoreOlder) {
          ids.add(version.id)
          if (prev) ids.add(prev.id)
        }
      })
    }
    return [...ids]
  }, [
    activatedFeedIds,
    activeBaseId,
    activeSelectedId,
    activeTargetId,
    hasMoreOlder,
    mode,
    previousComparableById,
    selectedPrevious,
    supportsTextDiff,
    visibleFeedVersions,
  ])

  const contentQueries = useQueries({
    queries: neededVersionIds.map((versionId) => ({
      queryKey:
        source.kind === 'share'
          ? (['drive-file-version-content', 'share', source.shareId, source.shareItemId, versionId] as const)
          : (['drive-file-version-content', source.itemId, versionId] as const),
      queryFn: () =>
        source.kind === 'share'
          ? driveFileVersionsApi.getShareContent(source.shareId, source.shareItemId, versionId)
          : driveFileVersionsApi.getContent(source.itemId, versionId),
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: 1000 * 60 * 30,
      retry: false,
    })),
  })

  const stableContentStateRef = useRef<Map<string, ContentQueryState>>(new Map())
  const contentStateById = useMemo(() => {
    const prevCache = stableContentStateRef.current
    const map = new Map<string, ContentQueryState>()
    neededVersionIds.forEach((versionId, index) => {
      const query = contentQueries[index]
      const data = query?.data
      const isLoading = Boolean(query?.isLoading)
      const error = query?.error instanceof Error ? query.error.message : null
      const cached = prevCache.get(versionId)
      if (
        cached &&
        cached.data === data &&
        cached.isLoading === isLoading &&
        cached.error === error
      ) {
        map.set(versionId, cached)
      } else {
        const entry: ContentQueryState = {
          data,
          isLoading,
          error,
          refetch: () => {
            void query?.refetch()
          },
        }
        map.set(versionId, entry)
      }
    })
    stableContentStateRef.current = map
    return map
  }, [contentQueries, neededVersionIds])

  const restoreMutation = useMutation({
    mutationFn: (versionId: string) =>
      driveFileVersionsApi.restore(source.itemId, versionId),
    onSuccess: () => {
      setRestoreTarget(null)
      setPendingRestorePrevLatestId(comparableAllDesc[0]?.id ?? '')
      void queryClient.invalidateQueries({
        queryKey: ['drive-file-versions'],
      })
      onRestored()
      toast.success('已恢复为当前版本')
    },
    onError: (error: Error) => toast.danger(error.message),
  })

  const handleExpandGap = useCallback(
    (gapKey: string, action: GapExpandAction) => {
      setGapExpansions((prev) => {
        const next = new Map(prev)
        const existing = next.get(gapKey) ?? { top: 0, bottom: 0 }
        if (action === 'all') {
          next.set(gapKey, { ...existing, all: true })
        } else if (action === 'top') {
          next.set(gapKey, {
            ...existing,
            top: existing.top + GAP_INCREMENTAL_STEP,
          })
        } else {
          next.set(gapKey, {
            ...existing,
            bottom: existing.bottom + GAP_INCREMENTAL_STEP,
          })
        }
        return next
      })
    },
    []
  )

  const handleLoadMoreOlder = useCallback(() => {
    void versionsQuery.fetchNextPage()
  }, [versionsQuery])

  const handleApplyCumulativeRange = () => {
    const allWithPreceding =
      serverPrecedingVersion &&
      !allVersionsDesc.some((entry) => entry.id === serverPrecedingVersion.id)
        ? [...allVersionsDesc, serverPrecedingVersion]
        : allVersionsDesc
    const bounds = resolveRangeCumulativeBounds(
      allWithPreceding,
      filteredVersionsDesc,
      { hasMoreOlder }
    )
    if (!bounds) return
    setBaseVersionId(bounds.baseVersionId)
    setTargetVersionId(bounds.targetVersionId)
    setIncompleteRangeBase(bounds.incompleteBase)
    setMode('range')
  }

  const handleSwapRangeEndpoints = useCallback(() => {
    if (
      activeBaseId === EMPTY_BASE_VERSION_ID ||
      !activeTargetId ||
      activeBaseId === activeTargetId
    ) {
      return
    }
    setBaseVersionId(activeTargetId)
    setTargetVersionId(activeBaseId)
    setIncompleteRangeBase(false)
  }, [activeBaseId, activeTargetId])

  const handleSelectTimelineVersion = (version: DriveFileVersionDto) => {
    if (version.deletePending) return
    if (mode === 'single') {
      setSelectedVersionId(version.id)
      return
    }
    if (mode === 'range') {
      setIncompleteRangeBase(false)
      if (rangeClickTarget === 'base') {
        setBaseVersionId(version.id)
      } else {
        setTargetVersionId(version.id)
      }
      return
    }
    const feedIndex = orderedFeedVersions.findIndex(
      (entry) => entry.id === version.id
    )
    if (feedIndex === -1) return
    if (feedIndex >= feedLimit + FEED_JUMP_EXPAND_MAX) {
      setSelectedVersionId(version.id)
      setMode('single')
      return
    }
    if (feedIndex >= feedLimit) {
      setFeedLimit(feedIndex + 1)
    }
    handleActivateFeedVersion(version.id)
    setPendingScrollFeedVersionId(version.id)
  }

  if (!supportsTextDiff) {
    return (
      <div className='min-h-screen bg-background'>
        <header className='border-b border-separator bg-surface px-4 py-2.5 md:px-6 lg:flex lg:h-14 lg:items-center lg:py-0'>
          <div className='mx-auto flex w-full max-w-[1440px] items-center gap-2.5'>
            <div className='flex size-8 shrink-0 items-center justify-center rounded-xl bg-surface-secondary text-foreground'>
              <FileText className='size-4' aria-hidden />
            </div>
            <h1
              title={item.name}
              className='min-w-0 truncate text-base font-semibold text-foreground'
            >
              {item.name}
            </h1>
            <span className='hidden shrink-0 text-xs text-muted sm:inline'>
              · 变更历史
            </span>
          </div>
        </header>
        <main className='mx-auto max-w-2xl p-6'>
          <Alert>
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>该文件类型不支持文本变更对比</Alert.Title>
              <Alert.Description>
                当前仅支持 Markdown、纯文本与 HTML 源码类文档查看逐行变更历史。
              </Alert.Description>
            </Alert.Content>
          </Alert>
        </main>
      </div>
    )
  }

  const baseNum =
    activeBaseId === EMPTY_BASE_VERSION_ID
      ? 0
      : (versionById.get(activeBaseId)?.versionNumber ?? 0)
  const targetNum =
    activeTargetId ? (versionById.get(activeTargetId)?.versionNumber ?? 0) : 0
  const rangeLow = Math.min(baseNum, targetNum)
  const rangeHigh = Math.max(baseNum, targetNum)
  const canSwapRange =
    activeBaseId !== EMPTY_BASE_VERSION_ID &&
    Boolean(activeTargetId) &&
    activeBaseId !== activeTargetId

  const activeSelectedVersion = activeSelectedId
    ? (versionById.get(activeSelectedId) ?? null)
    : null
  const activeBaseVersion =
    activeBaseId === EMPTY_BASE_VERSION_ID
      ? null
      : (versionById.get(activeBaseId) ?? null)
  const activeTargetVersion = activeTargetId
    ? (versionById.get(activeTargetId) ?? null)
    : null

  const liveAnnouncement = (() => {
    if (versionsQuery.isLoading) return ''
    if (comparableFilteredDesc.length === 0) {
      return '当前筛选条件下没有可对比的变更记录'
    }
    if (mode === 'single' && activeSelectedVersion) {
      return selectedPrevious
        ? `当前查看 v${selectedPrevious.versionNumber} 到 v${activeSelectedVersion.versionNumber}`
        : hasMoreOlder
          ? `当前查看 v${activeSelectedVersion.versionNumber}，正在加载更早版本`
          : `当前查看初始创建 v${activeSelectedVersion.versionNumber}`
    }
    if (mode === 'range' && activeTargetVersion) {
      return activeBaseVersion
        ? `范围对比 v${activeBaseVersion.versionNumber} 到 v${activeTargetVersion.versionNumber}`
        : `范围对比 创建前到 v${activeTargetVersion.versionNumber}`
    }
    return `按次总览，当前展示 ${visibleFeedVersions.length} / ${comparableFilteredDesc.length} 次变更`
  })()

  return (
    <div className='flex min-h-screen flex-col bg-background text-foreground'>
      <div
        className='sr-only'
        role='status'
        aria-live='polite'
        aria-atomic='true'
      >
        {liveAnnouncement}
      </div>

      {/* Sticky Header (no back button; opens as dedicated page) */}
      <header className='sticky top-0 z-20 border-b border-separator bg-surface px-4 py-2.5 md:px-6 lg:flex lg:h-14 lg:items-center lg:py-0'>
        <div className='mx-auto flex w-full max-w-[1440px] flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between lg:gap-4'>
          <div className='flex min-w-0 items-center gap-2.5 lg:flex-1'>
            <div className='flex size-8 shrink-0 items-center justify-center rounded-xl bg-surface-secondary text-foreground'>
              <FileText className='size-4' aria-hidden />
            </div>
            <h1
              title={item.name}
              className='min-w-0 truncate text-base font-semibold text-foreground'
            >
              {item.name}
            </h1>
            <span className='hidden shrink-0 text-xs text-muted sm:inline'>
              · 变更历史
            </span>
          </div>

          <Toolbar
            aria-label='视图与对比设置'
            className='flex shrink-0 flex-wrap items-center gap-2.5'
          >
            <Tabs
              className='w-fit shrink-0'
              selectedKey={mode}
              onSelectionChange={(key) =>
                setMode(String(key) as ChangeHistoryViewMode)
              }
            >
              <Tabs.ListContainer>
                <Tabs.List aria-label='变更查看模式'>
                  <Tabs.Tab id='single' className='md:h-7'>
                    单次修改
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  <Tabs.Tab id='range' className='md:h-7'>
                    范围对比
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  <Tabs.Tab id='feed' className='md:h-7'>
                    按次总览
                    <Tabs.Indicator />
                  </Tabs.Tab>
                </Tabs.List>
              </Tabs.ListContainer>
            </Tabs>

            <Separator
              orientation='vertical'
              className='hidden h-5 sm:block'
            />

            <div className='hidden sm:block'>
              <ToggleButtonGroup
                aria-label='对比视图'
                selectionMode='single'
                disallowEmptySelection
                selectedKeys={new Set([diffStyle])}
                onSelectionChange={(keys) => {
                  const next = [...keys][0]
                  if (next === 'unified' || next === 'split') {
                    setDiffStyle(next)
                  }
                }}
              >
                <ToggleButton id='unified'>统一</ToggleButton>
                <ToggleButton id='split'>
                  <ToggleButtonGroup.Separator />
                  分栏
                </ToggleButton>
              </ToggleButtonGroup>
            </div>
          </Toolbar>
        </div>
      </header>

      {/* Filter Bar (all controls unified to HeroUI standard md height & pill radius) */}
      <div className='border-b border-separator bg-background px-4 py-2 md:px-6'>
        <Toolbar
          aria-label='版本筛选栏'
          className='mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-2.5'
        >
          <div className='flex min-w-0 max-w-full flex-wrap items-center gap-2'>
            <div className='max-w-full overflow-x-auto'>
              <ToggleButtonGroup
                aria-label='时间段筛选'
                selectionMode='single'
                className='w-max'
                selectedKeys={
                  filter.preset === 'custom'
                    ? new Set<string>()
                    : new Set([filter.preset])
                }
                onSelectionChange={(keys) => {
                  const next = [...keys][0]
                  if (!next) return
                  setFilter((prev) => ({
                    ...prev,
                    preset: String(next) as ChangeHistoryTimePreset,
                  }))
                }}
              >
                {QUICK_TIME_PRESETS.map((preset, index) => (
                  <ToggleButton
                    key={preset.id}
                    id={preset.id}
                    className='px-3 sm:px-3.5'
                  >
                    {index > 0 ? <ToggleButtonGroup.Separator /> : null}
                    {preset.label}
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>
            </div>

            <Popover
              isOpen={customDateOpen}
              onOpenChange={(open) => {
                if (open) {
                  setDraftDateFrom(filter.dateFrom)
                  setDraftDateTo(filter.dateTo || toLocalCalendarDate(new Date()))
                }
                setCustomDateOpen(open)
              }}
            >
              <Button
                type='button'
                variant={filter.preset === 'custom' ? 'secondary' : 'outline'}
                aria-label='自定义时间段'
              >
                <Calendar data-icon='inline-start' aria-hidden />
                <span className='tabular-nums'>
                  {filter.preset === 'custom'
                    ? formatCompactDateRange(filter.dateFrom, filter.dateTo)
                    : '自定义时段'}
                </span>
                <ChevronDown data-icon='inline-end' aria-hidden />
              </Button>
              <Popover.Content placement='bottom start' className='w-72'>
                <Popover.Dialog className='grid gap-3'>
                  <Popover.Heading className='text-xs font-semibold text-muted'>
                    自定义时间范围
                  </Popover.Heading>
                  <div className='grid gap-2'>
                    <label className='grid grid-cols-[2.75rem_minmax(0,1fr)] items-center gap-2 text-xs text-muted'>
                      <span>开始</span>
                      <Input
                        type='date'
                        variant='secondary'
                        aria-label='开始日期'
                        value={draftDateFrom}
                        max={draftDateTo || undefined}
                        onChange={(event) => {
                          const nextFrom = event.target.value
                          setDraftDateFrom(nextFrom)
                          if (nextFrom && draftDateTo && nextFrom > draftDateTo) {
                            setDraftDateTo(nextFrom)
                          }
                        }}
                        className='w-full tabular-nums'
                      />
                    </label>
                    <label className='grid grid-cols-[2.75rem_minmax(0,1fr)] items-center gap-2 text-xs text-muted'>
                      <span>结束</span>
                      <Input
                        type='date'
                        variant='secondary'
                        aria-label='结束日期'
                        value={draftDateTo}
                        min={draftDateFrom || undefined}
                        onChange={(event) => {
                          const nextTo = event.target.value
                          setDraftDateTo(nextTo)
                          if (nextTo && draftDateFrom && nextTo < draftDateFrom) {
                            setDraftDateFrom(nextTo)
                          }
                        }}
                        className='w-full tabular-nums'
                      />
                    </label>
                  </div>
                  <div className='flex items-center justify-end gap-2'>
                    <Button
                      type='button'
                      variant='ghost'
                      size='sm'
                      onPress={() => {
                        setFilter((prev) => ({
                          ...prev,
                          preset: 'all',
                          dateFrom: '',
                          dateTo: toLocalCalendarDate(new Date()),
                        }))
                        setCustomDateOpen(false)
                      }}
                    >
                      清空
                    </Button>
                    <Button
                      type='button'
                      variant='primary'
                      size='sm'
                      onPress={() => {
                        setFilter((prev) => ({
                          ...prev,
                          preset: 'custom',
                          dateFrom: draftDateFrom,
                          dateTo: draftDateTo,
                        }))
                        setCustomDateOpen(false)
                      }}
                    >
                      应用
                    </Button>
                  </div>
                </Popover.Dialog>
              </Popover.Content>
            </Popover>

            <Dropdown>
              <Button
                type='button'
                variant={filter.source === 'all' ? 'outline' : 'secondary'}
                aria-label='变更来源筛选'
              >
                <Filter data-icon='inline-start' aria-hidden />
                <span>
                  {filter.source === 'all'
                    ? '来源：全部'
                    : `来源：${SOURCE_OPTIONS.find((o) => o.id === filter.source)?.label ?? '全部'}`}
                </span>
                <ChevronDown data-icon='inline-end' aria-hidden />
              </Button>
              <Dropdown.Popover placement='bottom start' className='min-w-36'>
                <Dropdown.Menu
                  aria-label='变更来源'
                  selectionMode='single'
                  disallowEmptySelection
                  selectedKeys={new Set([filter.source])}
                  onSelectionChange={(keys) => {
                    const next = [...keys][0]
                    if (!next) return
                    setFilter((prev) => ({
                      ...prev,
                      source: String(next) as ChangeHistorySourceFilter,
                    }))
                  }}
                >
                  {SOURCE_OPTIONS.map((option) => (
                    <Dropdown.Item
                      key={option.id}
                      id={option.id}
                      textValue={option.label}
                    >
                      <Label>{option.label}</Label>
                      <Dropdown.ItemIndicator />
                    </Dropdown.Item>
                  ))}
                </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>

            {filter.preset !== 'all' || filter.source !== 'all' ? (
              <Button
                type='button'
                variant='ghost'
                onPress={() =>
                  setFilter({
                    preset: 'all',
                    dateFrom: '',
                    dateTo: toLocalCalendarDate(new Date()),
                    source: 'all',
                  })
                }
              >
                <RotateCcw data-icon='inline-start' aria-hidden />
                重置
              </Button>
            ) : null}
          </div>

          <Button
            type='button'
            variant='secondary'
            isDisabled={comparableFilteredDesc.length === 0}
            onPress={handleApplyCumulativeRange}
          >
            <GitCompareArrows data-icon='inline-start' aria-hidden />
            查看该时段累计变更
          </Button>
        </Toolbar>
      </div>

      {/* Main Workspace */}
      <main className='mx-auto grid w-full max-w-[1440px] flex-1 items-start gap-4 px-4 py-4 md:px-6 lg:grid-cols-[328px_minmax(0,1fr)]'>
        {/* Left Commit Timeline Rail */}
        <aside
          aria-label='版本时间线'
          className='flex flex-col overflow-hidden rounded-2xl border border-separator bg-surface shadow-surface lg:sticky lg:top-[4.5rem] lg:max-h-[calc(100vh-5.5rem)]'
        >
          <div className='flex items-center justify-between gap-2 border-b border-separator px-4 py-3'>
            <span className='flex items-center gap-1.5 text-sm font-semibold tabular-nums text-foreground'>
              <span>变更时间线</span>
              <span className='text-xs font-medium text-muted'>
                {filter.preset !== 'all' || filter.source !== 'all'
                  ? `${filteredVersionsDesc.length} / ${totalVersionCount}`
                  : `${totalVersionCount}`}
              </span>
            </span>
            {mode === 'feed' ? (
              <Button
                type='button'
                variant='ghost'
                size='sm'
                onPress={() =>
                  setFeedOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))
                }
              >
                {feedOrder === 'desc' ? '最新在前' : '从创建开始'}
              </Button>
            ) : null}
          </div>

          {mode === 'range' && comparableAllDesc.length > 0 ? (
            <div className='grid gap-2.5 border-b border-separator bg-surface-secondary p-3'>
              <div className='grid grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-2'>
                <span className='text-xs text-muted'>基准</span>
                <Select
                  aria-label='选择基准版本'
                  value={activeBaseId}
                  onChange={(value) => {
                    setIncompleteRangeBase(false)
                    setBaseVersionId(String(value ?? EMPTY_BASE_VERSION_ID))
                  }}
                >
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      <ListBox.Item
                        id={EMPTY_BASE_VERSION_ID}
                        textValue='空白（创建前）'
                      >
                        空白（创建前）
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                      {comparableAllDesc.map((version) => {
                        const label = `v${version.versionNumber} · ${toLocalCalendarDate(version.createdAt)}（${driveChangeSourceLabel(version.source)}）`
                        return (
                          <ListBox.Item
                            key={version.id}
                            id={version.id}
                            textValue={label}
                          >
                            {label}
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        )
                      })}
                    </ListBox>
                  </Select.Popover>
                </Select>
              </div>
              <div className='grid grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-2'>
                <span className='text-xs text-muted'>目标</span>
                <Select
                  aria-label='选择目标版本'
                  value={activeTargetId ?? undefined}
                  onChange={(value) => {
                    if (!value) return
                    setIncompleteRangeBase(false)
                    setTargetVersionId(String(value))
                  }}
                >
                  <Select.Trigger>
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      {comparableAllDesc.map((version) => {
                        const label = `v${version.versionNumber} · ${toLocalCalendarDate(version.createdAt)}（${driveChangeSourceLabel(version.source)}${version.isCurrent ? ' · 当前' : ''}）`
                        return (
                          <ListBox.Item
                            key={version.id}
                            id={version.id}
                            textValue={label}
                          >
                            {label}
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        )
                      })}
                    </ListBox>
                  </Select.Popover>
                </Select>
              </div>
              <div className='flex flex-wrap items-center justify-between gap-2 pt-0.5'>
                <ToggleButtonGroup
                  aria-label='点击时间线设置的端点'
                  selectionMode='single'
                  disallowEmptySelection
                  size='sm'
                  selectedKeys={new Set([rangeClickTarget])}
                  onSelectionChange={(keys) => {
                    const next = [...keys][0]
                    if (next === 'base' || next === 'target') {
                      setRangeClickTarget(next)
                    }
                  }}
                >
                  <ToggleButton id='base'>点选基准</ToggleButton>
                  <ToggleButton id='target'>
                    <ToggleButtonGroup.Separator />
                    点选目标
                  </ToggleButton>
                </ToggleButtonGroup>
                <Button
                  type='button'
                  variant='ghost'
                  size='sm'
                  isDisabled={!canSwapRange}
                  onPress={handleSwapRangeEndpoints}
                >
                  <ArrowUpDown className='size-3.5' aria-hidden />
                  互换
                </Button>
              </div>
            </div>
          ) : null}

          {versionsQuery.isLoading ? (
            <div className='grid gap-2 p-3'>
              <Skeleton className='h-14 rounded-xl' />
              <Skeleton className='h-14 rounded-xl' />
              <Skeleton className='h-14 rounded-xl' />
            </div>
          ) : versionsQuery.error instanceof Error &&
            allVersionsDesc.length === 0 ? (
            <div className='grid gap-2 p-4 text-center text-sm'>
              <span className='text-danger'>{versionsQuery.error.message}</span>
              <div>
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  onPress={() => void versionsQuery.refetch()}
                >
                  重试
                </Button>
              </div>
            </div>
          ) : filteredVersionsDesc.length === 0 ? (
            <div className='px-4 py-8 text-center text-sm text-muted'>
              当前筛选条件下没有变更记录
            </div>
          ) : (
            <ul className='m-0 flex list-none flex-col gap-0.5 overflow-y-auto p-2'>
              {filteredVersionsDesc.map((version, index) => {
                const isSelected =
                  mode === 'single' && version.id === activeSelectedId
                const isBase = mode === 'range' && version.id === activeBaseId
                const isTarget =
                  mode === 'range' && version.id === activeTargetId
                const isEndpoint = isBase || isTarget
                const isInRange =
                  mode === 'range' &&
                  !isEndpoint &&
                  version.versionNumber > rangeLow &&
                  version.versionNumber < rangeHigh
                const restoredFrom = version.restoredFromVersionId
                  ? versionById.get(version.restoredFromVersionId)
                  : null
                const isFirst = index === 0
                const isLast = index === filteredVersionsDesc.length - 1
                return (
                  <li key={version.id} className='relative'>
                    <span
                      aria-hidden
                      className={cn(
                        'pointer-events-none absolute left-3.5 w-px bg-separator',
                        isFirst ? 'top-4' : 'top-0',
                        isLast ? 'bottom-[calc(100%-1rem)]' : 'bottom-0'
                      )}
                    />
                    <button
                      type='button'
                      disabled={version.deletePending}
                      aria-current={isSelected ? 'true' : undefined}
                      onClick={() => handleSelectTimelineVersion(version)}
                      className={cn(
                        'relative flex w-full flex-col gap-1 rounded-xl border border-transparent py-2.5 pr-3 pl-7 text-left transition-colors',
                        'hover:bg-surface-secondary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
                        'disabled:cursor-not-allowed disabled:opacity-50',
                        isSelected && 'border-accent/30 bg-accent-soft',
                        isEndpoint && 'border-accent/40 bg-accent-soft',
                        isInRange && 'bg-accent-soft/40'
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          'pointer-events-none absolute top-3.5 left-2.5 size-2 rounded-full border-2 bg-surface',
                          isSelected || isEndpoint
                            ? 'border-accent bg-accent'
                            : isInRange
                              ? 'border-accent'
                              : 'border-muted'
                        )}
                      />
                      <div className='flex items-center justify-between gap-2'>
                        <div className='flex min-w-0 flex-wrap items-center gap-1.5'>
                          <span className='text-sm font-semibold tabular-nums text-foreground'>
                            v{version.versionNumber}
                          </span>
                          {isBase ? (
                            <Chip color='warning' variant='soft' size='sm'>
                              基准
                            </Chip>
                          ) : null}
                          {isTarget ? (
                            <Chip color='accent' variant='soft' size='sm'>
                              目标
                            </Chip>
                          ) : null}
                          {version.isCurrent ? (
                            <Chip size='sm'>当前</Chip>
                          ) : null}
                          <Chip variant='secondary' size='sm'>
                            {driveChangeSourceLabel(version.source)}
                          </Chip>
                          {version.deletePending ? (
                            <Chip variant='soft' size='sm'>
                              待清理
                            </Chip>
                          ) : null}
                        </div>
                        <span className='shrink-0 text-xs tabular-nums text-muted'>
                          {formatDriveBrowserBytes(version.size)}
                        </span>
                      </div>
                      <div className='flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-muted'>
                        <TimelineTime value={version.createdAt} />
                        <span>·</span>
                        <span>{toLocalCalendarDate(version.createdAt)}</span>
                        {restoredFrom ? (
                          <>
                            <span>·</span>
                            <span>恢复自 v{restoredFrom.versionNumber}</span>
                          </>
                        ) : null}
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}

          {versionsQuery.hasNextPage ? (
            <div className='border-t border-separator p-2.5 text-center'>
              <Button
                type='button'
                variant='outline'
                size='sm'
                isDisabled={versionsQuery.isFetchingNextPage}
                onPress={() => void versionsQuery.fetchNextPage()}
              >
                {versionsQuery.isFetchingNextPage ? (
                  <Loader2 className='size-3.5 animate-spin' aria-hidden />
                ) : null}
                {versionsQuery.isFetchingNextPage ? '加载中' : '加载更早版本'}
              </Button>
            </div>
          ) : null}
        </aside>

        {/* Right Diff Inspector */}
        <section className='flex min-w-0 flex-col gap-4'>
          {versionsQuery.isLoading ? (
            <div className='rounded-2xl border border-separator bg-surface p-6 shadow-surface'>
              <Skeleton className='mb-4 h-6 w-48' />
              <Skeleton className='h-64 w-full rounded-xl' />
            </div>
          ) : comparableFilteredDesc.length === 0 ? (
            <div className='rounded-2xl border border-separator bg-surface px-6 py-16 text-center shadow-surface'>
              <p className='text-sm font-medium text-foreground'>
                该时间段内没有可对比的变更记录
              </p>
              <p className='mt-1 text-xs text-muted'>
                可切换至「全部」或重置筛选查看完整变更历史。
              </p>
            </div>
          ) : mode === 'single' && activeSelectedVersion ? (
            <SingleDiffCard
              getDownloadUrl={getDownloadUrl}
              current={activeSelectedVersion}
              previous={selectedPrevious}
              hasMoreOlder={hasMoreOlder}
              isLoadingMoreOlder={versionsQuery.isFetchingNextPage}
              onLoadMoreOlder={handleLoadMoreOlder}
              restoredFromVersionNumber={
                activeSelectedVersion.restoredFromVersionId
                  ? (versionById.get(activeSelectedVersion.restoredFromVersionId)
                      ?.versionNumber ?? null)
                  : null
              }
              currentContentState={
                contentStateById.get(activeSelectedVersion.id) ?? null
              }
              previousContentState={
                selectedPrevious
                  ? (contentStateById.get(selectedPrevious.id) ?? null)
                  : null
              }
              diffStyle={diffStyle}
              gapExpansions={gapExpansions}
              onDiffStyleChange={setDiffStyle}
              onExpandGap={handleExpandGap}
              onRestore={canRestore ? setRestoreTarget : undefined}
            />
          ) : mode === 'range' && activeTargetVersion ? (
            <RangeDiffCard
              getDownloadUrl={getDownloadUrl}
              base={activeBaseVersion}
              target={activeTargetVersion}
              incompleteRangeBase={incompleteRangeBase && hasMoreOlder}
              isLoadingMoreOlder={versionsQuery.isFetchingNextPage}
              onLoadMoreOlder={handleLoadMoreOlder}
              onSwap={canSwapRange ? handleSwapRangeEndpoints : undefined}
              baseContentState={
                activeBaseVersion
                  ? (contentStateById.get(activeBaseVersion.id) ?? null)
                  : null
              }
              targetContentState={
                contentStateById.get(activeTargetVersion.id) ?? null
              }
              diffStyle={diffStyle}
              gapExpansions={gapExpansions}
              onDiffStyleChange={setDiffStyle}
              onExpandGap={handleExpandGap}
              onRestore={canRestore ? setRestoreTarget : undefined}
            />
          ) : (
            <>
              <div className='flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-separator bg-surface px-4 py-3 shadow-surface'>
                <div className='flex flex-col gap-0.5'>
                  <span className='text-sm font-semibold text-foreground'>
                    按次总览（{feedOrder === 'desc' ? '最新 → 最早' : '最早 → 最新'}）
                  </span>
                  <span className='text-xs tabular-nums text-muted'>
                    当前展示 {visibleFeedVersions.length} /{' '}
                    {comparableFilteredDesc.length} 次变更
                  </span>
                </div>
                <DiffControlsBar
                  className='sm:hidden'
                  diffStyle={diffStyle}
                  onDiffStyleChange={setDiffStyle}
                />
              </div>

              {visibleFeedVersions.map((version, index) => {
                const prev = previousComparableById.get(version.id) ?? null
                const isActive =
                  typeof IntersectionObserver === 'undefined' ||
                  index < FEED_EAGER_ACTIVE_COUNT ||
                  activatedFeedIds.has(version.id)
                return (
                  <FeedCardViewportObserver
                    key={version.id}
                    versionId={version.id}
                    isActive={isActive}
                    onActivate={handleActivateFeedVersion}
                  >
                    <SingleDiffCard
                      id={`change-feed-${version.id}`}
                      getDownloadUrl={getDownloadUrl}
                      current={version}
                      previous={prev}
                      hasMoreOlder={hasMoreOlder}
                      isLoadingMoreOlder={versionsQuery.isFetchingNextPage}
                      onLoadMoreOlder={handleLoadMoreOlder}
                      restoredFromVersionNumber={
                        version.restoredFromVersionId
                          ? (versionById.get(version.restoredFromVersionId)
                              ?.versionNumber ?? null)
                          : null
                      }
                      currentContentState={
                        isActive ? (contentStateById.get(version.id) ?? null) : null
                      }
                      previousContentState={
                        isActive && prev
                          ? (contentStateById.get(prev.id) ?? null)
                          : null
                      }
                      diffStyle={diffStyle}
                      showControls={false}
                      gapExpansions={gapExpansions}
                      onDiffStyleChange={setDiffStyle}
                      onExpandGap={handleExpandGap}
                      onRestore={canRestore ? setRestoreTarget : undefined}
                    />
                  </FeedCardViewportObserver>
                )
              })}

              {visibleFeedVersions.length < comparableFilteredDesc.length ? (
                <div className='flex justify-center pt-1'>
                  <Button
                    type='button'
                    variant='outline'
                    onPress={() =>
                      setFeedLimit((prev) => prev + FEED_BATCH_SIZE)
                    }
                  >
                    展开更多（剩余{' '}
                    {comparableFilteredDesc.length - visibleFeedVersions.length}{' '}
                    次）
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </section>
      </main>

      {canRestore && restoreTarget ? (
        <ConfirmDialog
          contentProps={{ 'data-drive-telemetry-scope': 'portal' }}
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setRestoreTarget(null)
          }}
          title='恢复版本'
          desc={`将 v${restoreTarget.versionNumber} 恢复为当前版本（会生成新版本，原有历史均会保留）。`}
          cancelBtnText='取消'
          confirmText='恢复'
          isLoading={restoreMutation.isPending}
          handleConfirm={() => restoreMutation.mutate(restoreTarget.id)}
        />
      ) : null}
    </div>
  )
}

function DiffControlsBar({
  diffStyle,
  onDiffStyleChange,
  className,
}: {
  readonly diffStyle: ChangeHistoryDiffStyle
  readonly onDiffStyleChange: (style: ChangeHistoryDiffStyle) => void
  readonly className?: string
}) {
  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)}>
      <ToggleButtonGroup
        aria-label='对比视图'
        selectionMode='single'
        disallowEmptySelection
        size='sm'
        selectedKeys={new Set([diffStyle])}
        onSelectionChange={(keys) => {
          const next = [...keys][0]
          if (next === 'unified' || next === 'split') {
            onDiffStyleChange(next)
          }
        }}
      >
        <ToggleButton id='unified'>统一</ToggleButton>
        <ToggleButton id='split'>
          <ToggleButtonGroup.Separator />
          分栏
        </ToggleButton>
      </ToggleButtonGroup>
    </div>
  )
}

interface ContentQueryState {
  readonly data: DriveFileVersionContentDto | undefined
  readonly isLoading: boolean
  readonly error: string | null
  readonly refetch: () => void
}

function FeedCardViewportObserver({
  versionId,
  isActive,
  onActivate,
  children,
}: {
  readonly versionId: string
  readonly isActive: boolean
  readonly onActivate: (versionId: string) => void
  readonly children: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (isActive) return
    const node = ref.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      onActivate(versionId)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onActivate(versionId)
          observer.disconnect()
        }
      },
      { rootMargin: '400px 0px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [isActive, onActivate, versionId])

  return <div ref={ref}>{children}</div>
}

function VersionDiffBody({
  ops,
  stats,
  loading,
  error,
  onRetry,
  diffStyle,
  gapExpansions,
  keyPrefix,
  onExpandGap,
}: {
  readonly ops: readonly DiffLineOp[] | null
  readonly stats: DiffStats | null
  readonly loading: boolean
  readonly error: string | null
  readonly onRetry: () => void
  readonly diffStyle: ChangeHistoryDiffStyle
  readonly gapExpansions: ReadonlyMap<string, GapExpansionRange>
  readonly keyPrefix: string
  readonly onExpandGap: (gapKey: string, action: GapExpandAction) => void
}) {
  if (loading || (!ops && !error)) {
    return (
      <div className='grid gap-2 p-4'>
        <Skeleton className='h-5 w-3/4' />
        <Skeleton className='h-5 w-full' />
        <Skeleton className='h-5 w-5/6' />
      </div>
    )
  }

  if (error || !ops || !stats) {
    return (
      <div className='p-4'>
        <Alert status='danger'>
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>无法读取版本内容</Alert.Title>
            <Alert.Description>
              <p>{error ?? '内容读取失败。'}</p>
              <div className='mt-2'>
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  onPress={onRetry}
                >
                  重试
                </Button>
              </div>
            </Alert.Description>
          </Alert.Content>
        </Alert>
      </div>
    )
  }

  if (stats.additions === 0 && stats.deletions === 0) {
    return (
      <div className='px-6 py-12 text-center text-sm text-muted'>
        两个版本的文本内容完全一致
      </div>
    )
  }

  return (
    <DriveChangeHistoryDiffView
      ops={ops}
      style={diffStyle}
      gapExpansions={gapExpansions}
      keyPrefix={keyPrefix}
      onExpandGap={onExpandGap}
    />
  )
}

const SingleDiffCard = memo(function SingleDiffCard({
  id,
  getDownloadUrl,
  current,
  previous,
  hasMoreOlder,
  isLoadingMoreOlder,
  onLoadMoreOlder,
  restoredFromVersionNumber,
  currentContentState,
  previousContentState,
  diffStyle,
  showControls = true,
  gapExpansions,
  onDiffStyleChange,
  onExpandGap,
  onRestore,
}: {
  readonly id?: string
  readonly getDownloadUrl: (versionId: string) => string
  readonly current: DriveFileVersionDto
  readonly previous: DriveFileVersionDto | null
  readonly hasMoreOlder: boolean
  readonly isLoadingMoreOlder: boolean
  readonly onLoadMoreOlder: () => void
  readonly restoredFromVersionNumber: number | null
  readonly currentContentState: ContentQueryState | null
  readonly previousContentState: ContentQueryState | null
  readonly diffStyle: ChangeHistoryDiffStyle
  readonly showControls?: boolean
  readonly gapExpansions: ReadonlyMap<string, GapExpansionRange>
  readonly onDiffStyleChange: (style: ChangeHistoryDiffStyle) => void
  readonly onExpandGap: (gapKey: string, action: GapExpandAction) => void
  readonly onRestore?: (version: DriveFileVersionDto) => void
}) {
  const needsOlderVersion = previous === null && hasMoreOlder
  const prevState = previous ? previousContentState : null
  const curState = currentContentState
  const ops = useMemo(() => {
    if (needsOlderVersion) return null
    if (!curState?.data) return null
    if (previous && !prevState?.data) return null
    return computeLineDiff(prevState?.data?.text ?? '', curState.data.text)
  }, [curState?.data, needsOlderVersion, prevState?.data, previous])
  const stats = useMemo(() => (ops ? getDiffStats(ops) : null), [ops])
  const loading = Boolean(prevState?.isLoading || curState?.isLoading)
  const error = curState?.error ?? prevState?.error ?? null

  const heading = previous
    ? `v${previous.versionNumber} → v${current.versionNumber}`
    : needsOlderVersion
      ? `v${current.versionNumber}`
      : `初始创建 · v${current.versionNumber}`

  return (
    <article
      id={id}
      className='scroll-mt-24 overflow-hidden rounded-2xl border border-separator bg-surface shadow-surface lg:scroll-mt-[4.5rem]'
    >
      <div className='flex flex-wrap items-center justify-between gap-3 border-b border-separator px-4 py-3'>
        <div className='flex min-w-0 flex-col gap-1'>
          <div className='flex flex-wrap items-center gap-2'>
            <h2 className='text-sm font-semibold tabular-nums text-foreground'>
              {heading}
            </h2>
            {current.isCurrent ? <Chip size='sm'>当前版本</Chip> : null}
            <Chip variant='secondary' size='sm'>
              {driveChangeSourceLabel(current.source)}
            </Chip>
            {stats ? (
              <>
                <Chip
                  color='success'
                  variant='soft'
                  size='sm'
                  className='font-mono tabular-nums'
                >
                  +{stats.additions}
                </Chip>
                <Chip
                  color='danger'
                  variant='soft'
                  size='sm'
                  className='font-mono tabular-nums'
                >
                  −{stats.deletions}
                </Chip>
              </>
            ) : null}
          </div>
          <div className='flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-muted'>
            <RelativeTime value={current.createdAt} />
            <span>·</span>
            <span>{toLocalCalendarDate(current.createdAt)}</span>
            <span>·</span>
            <span>{formatDriveBrowserBytes(current.size)}</span>
            {restoredFromVersionNumber !== null ? (
              <>
                <span>·</span>
                <span>恢复自 v{restoredFromVersionNumber}</span>
              </>
            ) : null}
          </div>
        </div>

        <div className='flex flex-wrap items-center gap-2'>
          {showControls ? (
            <DiffControlsBar
              className='sm:hidden'
              diffStyle={diffStyle}
              onDiffStyleChange={onDiffStyleChange}
            />
          ) : null}
          <a
            href={getDownloadUrl(current.id)}
            className={buttonVariants({ variant: 'ghost', size: 'sm' })}
          >
            <Download className='size-4' aria-hidden />
            下载 v{current.versionNumber}
          </a>
          {!current.isCurrent && onRestore ? (
            <Button
              type='button'
              variant='outline'
              size='sm'
              onPress={() => onRestore(current)}
            >
              <RotateCcw className='size-4' aria-hidden />
              恢复到此版本
            </Button>
          ) : null}
        </div>
      </div>

      {needsOlderVersion ? (
        <div className='flex flex-col items-center justify-center gap-3 px-6 py-12 text-center'>
          <p className='text-sm text-muted'>
            需要加载更早版本以对比 v{current.versionNumber} 的上一版变更
          </p>
          <Button
            type='button'
            variant='outline'
            size='sm'
            isDisabled={isLoadingMoreOlder}
            onPress={onLoadMoreOlder}
          >
            {isLoadingMoreOlder ? (
              <Loader2 className='size-3.5 animate-spin' aria-hidden />
            ) : null}
            {isLoadingMoreOlder ? '加载中' : '加载更早版本'}
          </Button>
        </div>
      ) : (
        <VersionDiffBody
          ops={ops}
          stats={stats}
          loading={loading}
          error={error}
          onRetry={() => {
            prevState?.refetch()
            curState?.refetch()
          }}
          diffStyle={diffStyle}
          gapExpansions={gapExpansions}
          keyPrefix={`single:${current.id}`}
          onExpandGap={onExpandGap}
        />
      )}
    </article>
  )
})

const RangeDiffCard = memo(function RangeDiffCard({
  getDownloadUrl,
  base,
  target,
  incompleteRangeBase,
  isLoadingMoreOlder,
  onLoadMoreOlder,
  onSwap,
  baseContentState,
  targetContentState,
  diffStyle,
  gapExpansions,
  onDiffStyleChange,
  onExpandGap,
  onRestore,
}: {
  readonly getDownloadUrl: (versionId: string) => string
  readonly base: DriveFileVersionDto | null
  readonly target: DriveFileVersionDto
  readonly incompleteRangeBase: boolean
  readonly isLoadingMoreOlder: boolean
  readonly onLoadMoreOlder: () => void
  readonly onSwap?: () => void
  readonly baseContentState: ContentQueryState | null
  readonly targetContentState: ContentQueryState | null
  readonly diffStyle: ChangeHistoryDiffStyle
  readonly gapExpansions: ReadonlyMap<string, GapExpansionRange>
  readonly onDiffStyleChange: (style: ChangeHistoryDiffStyle) => void
  readonly onExpandGap: (gapKey: string, action: GapExpandAction) => void
  readonly onRestore?: (version: DriveFileVersionDto) => void
}) {
  const baseState = base ? baseContentState : null
  const targetState = targetContentState
  const ops = useMemo(() => {
    if (!targetState?.data) return null
    if (base && !baseState?.data) return null
    return computeLineDiff(baseState?.data?.text ?? '', targetState.data.text)
  }, [base, baseState?.data, targetState?.data])
  const stats = useMemo(() => (ops ? getDiffStats(ops) : null), [ops])
  const loading = Boolean(baseState?.isLoading || targetState?.isLoading)
  const error = targetState?.error ?? baseState?.error ?? null

  const isReversed = base !== null && base.versionNumber > target.versionNumber
  const spanCount = Math.abs(target.versionNumber - (base?.versionNumber ?? 0))
  const heading = base
    ? `v${base.versionNumber} → v${target.versionNumber}`
    : `创建前 → v${target.versionNumber}`

  return (
    <article className='overflow-hidden rounded-2xl border border-separator bg-surface shadow-surface'>
      <div className='flex flex-wrap items-center justify-between gap-3 border-b border-separator px-4 py-3'>
        <div className='flex min-w-0 flex-col gap-1'>
          <div className='flex flex-wrap items-center gap-2'>
            <h2 className='text-sm font-semibold tabular-nums text-foreground'>
              {heading}
            </h2>
            <Chip variant='secondary' size='sm' className='tabular-nums'>
              累计跨 {spanCount} 次变更
            </Chip>
            {isReversed ? (
              <Chip color='warning' variant='soft' size='sm'>
                逆向对比
              </Chip>
            ) : null}
            {stats ? (
              <>
                <Chip
                  color='success'
                  variant='soft'
                  size='sm'
                  className='font-mono tabular-nums'
                >
                  +{stats.additions}
                </Chip>
                <Chip
                  color='danger'
                  variant='soft'
                  size='sm'
                  className='font-mono tabular-nums'
                >
                  −{stats.deletions}
                </Chip>
              </>
            ) : null}
          </div>
          <div className='flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-muted'>
            <span>
              {base
                ? `${toLocalCalendarDate(base.createdAt)} v${base.versionNumber}`
                : '空白文档'}
            </span>
            <span>→</span>
            <span>
              {toLocalCalendarDate(target.createdAt)} v{target.versionNumber}
            </span>
          </div>
        </div>

        <div className='flex flex-wrap items-center gap-2'>
          {isReversed && onSwap ? (
            <Button
              type='button'
              variant='outline'
              size='sm'
              onPress={onSwap}
            >
              <ArrowUpDown className='size-3.5' aria-hidden />
              调换顺序
            </Button>
          ) : null}
          <DiffControlsBar
            className='sm:hidden'
            diffStyle={diffStyle}
            onDiffStyleChange={onDiffStyleChange}
          />
          <a
            href={getDownloadUrl(target.id)}
            className={buttonVariants({ variant: 'ghost', size: 'sm' })}
          >
            <Download className='size-4' aria-hidden />
            下载 v{target.versionNumber}
          </a>
          {!target.isCurrent && onRestore ? (
            <Button
              type='button'
              variant='outline'
              size='sm'
              onPress={() => onRestore(target)}
            >
              <RotateCcw className='size-4' aria-hidden />
              恢复到此版本
            </Button>
          ) : null}
        </div>
      </div>

      {incompleteRangeBase ? (
        <div className='flex flex-wrap items-center justify-between gap-2 border-b border-separator bg-surface-secondary px-4 py-2 text-xs text-muted'>
          <span>
            更早历史版本尚未全部加载，当前基准暂以已加载的最早版本 v
            {base?.versionNumber ?? 1} 为起点。
          </span>
          <Button
            type='button'
            variant='outline'
            size='sm'
            isDisabled={isLoadingMoreOlder}
            onPress={onLoadMoreOlder}
          >
            {isLoadingMoreOlder ? '加载中' : '加载更早版本'}
          </Button>
        </div>
      ) : null}

      <VersionDiffBody
        ops={ops}
        stats={stats}
        loading={loading}
        error={error}
        onRetry={() => {
          baseState?.refetch()
          targetState?.refetch()
        }}
        diffStyle={diffStyle}
        gapExpansions={gapExpansions}
        keyPrefix={`range:${base?.id ?? EMPTY_BASE_VERSION_ID}:${target.id}`}
        onExpandGap={onExpandGap}
      />
    </article>
  )
})
