import { Button } from '@heroui/react'
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildCollapsedDiffBlocks,
  buildSplitDiffRows,
  type DiffLineOp,
  type GapExpansionRange,
  type InlineDiffSegment,
  type SplitDiffRow,
} from './change-history-diff'
import type { ChangeHistoryDiffStyle } from './change-history-model'
import { cn } from '@/lib/utils'

const INITIAL_VISIBLE_ROWS = 250
const ROW_BATCH_SIZE = 200
const TBODY_CHUNK_SIZE = 50
export const GAP_INCREMENTAL_STEP = 20
const LARGE_GAP_THRESHOLD = 40

export type GapExpandAction = 'top' | 'bottom' | 'all'

type UnifiedEntry =
  | {
      readonly kind: 'gap'
      readonly key: string
      readonly count: number
      readonly canExpandTop: boolean
      readonly canExpandBottom: boolean
    }
  | { readonly kind: 'row'; readonly key: string; readonly op: DiffLineOp }

type SplitEntry =
  | {
      readonly kind: 'gap'
      readonly key: string
      readonly count: number
      readonly canExpandTop: boolean
      readonly canExpandBottom: boolean
    }
  | { readonly kind: 'row'; readonly key: string; readonly row: SplitDiffRow }

function chunkItems<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size))
  }
  return chunks
}

function InlineLineText({
  op,
  kind,
}: {
  readonly op: DiffLineOp
  readonly kind: 'add' | 'del' | 'eq'
}) {
  if (!op.segments || op.segments.length === 0) {
    return <>{op.text || '\u00A0'}</>
  }
  return (
    <>
      {op.segments.map((segment: InlineDiffSegment, index: number) => {
        if (!segment.changed || kind === 'eq') {
          return <span key={index}>{segment.text}</span>
        }
        return (
          <mark
            key={index}
            className={cn(
              'rounded-xs px-0.5 text-foreground',
              kind === 'add'
                ? 'bg-success/30 font-medium ring-1 ring-inset ring-success/40'
                : 'bg-danger/30 line-through ring-1 ring-inset ring-danger/40'
            )}
          >
            {segment.text}
          </mark>
        )
      })}
    </>
  )
}

function GapExpandRow({
  colSpan,
  count,
  canExpandTop,
  canExpandBottom,
  onExpand,
}: {
  readonly colSpan: number
  readonly count: number
  readonly canExpandTop: boolean
  readonly canExpandBottom: boolean
  readonly onExpand: (action: GapExpandAction) => void
}) {
  const isLargeGap = count > LARGE_GAP_THRESHOLD
  const actionClass =
    'inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium text-accent transition-colors hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'

  return (
    <tr className='border-y border-separator bg-surface-secondary'>
      <td colSpan={colSpan} className='px-3 py-1.5 font-sans text-xs text-muted'>
        <div className='flex flex-wrap items-center gap-1.5'>
          {isLargeGap ? (
            <>
              {canExpandTop ? (
                <button
                  type='button'
                  onClick={() => onExpand('top')}
                  className={actionClass}
                >
                  <ArrowDown className='size-3.5 shrink-0' aria-hidden />
                  向下展开 {GAP_INCREMENTAL_STEP} 行
                </button>
              ) : null}
              {canExpandBottom ? (
                <button
                  type='button'
                  onClick={() => onExpand('bottom')}
                  className={actionClass}
                >
                  <ArrowUp className='size-3.5 shrink-0' aria-hidden />
                  向上展开 {GAP_INCREMENTAL_STEP} 行
                </button>
              ) : null}
              <button
                type='button'
                onClick={() => onExpand('all')}
                className={actionClass}
              >
                <ChevronsUpDown className='size-3.5 shrink-0' aria-hidden />
                展开全部 {count} 行未改动内容
              </button>
            </>
          ) : (
            <button
              type='button'
              onClick={() => onExpand('all')}
              className={actionClass}
            >
              <ChevronsUpDown className='size-3.5 shrink-0' aria-hidden />
              展开 {count} 行未改动内容
            </button>
          )}
        </div>
      </td>
    </tr>
  )
}

function ProgressiveLoadFooter({
  remainingCount,
  onLoadMore,
}: {
  readonly remainingCount: number
  readonly onLoadMore: () => void
}) {
  const sentinelRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const node = sentinelRef.current
    if (!node || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onLoadMore()
        }
      },
      { rootMargin: '400px 0px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [onLoadMore])

  return (
    <div
      ref={sentinelRef}
      className='flex items-center justify-center border-t border-separator bg-surface-secondary px-4 py-2.5'
    >
      <Button type='button' variant='outline' size='sm' onPress={onLoadMore}>
        继续显示后续 {Math.min(ROW_BATCH_SIZE, remainingCount)} 行（剩余{' '}
        {remainingCount} 行）
      </Button>
    </div>
  )
}

export const DriveChangeHistoryDiffView = memo(function DriveChangeHistoryDiffView({
  ops,
  style,
  gapExpansions,
  keyPrefix,
  onExpandGap,
}: {
  readonly ops: readonly DiffLineOp[]
  readonly style: ChangeHistoryDiffStyle
  readonly gapExpansions: ReadonlyMap<string, GapExpansionRange>
  readonly keyPrefix: string
  readonly onExpandGap: (gapKey: string, action: GapExpandAction) => void
}) {
  const [visibleRowLimit, setVisibleRowLimit] = useState(INITIAL_VISIBLE_ROWS)

  useEffect(() => {
    setVisibleRowLimit(INITIAL_VISIBLE_ROWS)
  }, [keyPrefix, style])

  const blocks = useMemo(
    () =>
      buildCollapsedDiffBlocks(ops, {
        contextLines: 3,
        gapExpansions,
        keyPrefix,
      }),
    [gapExpansions, keyPrefix, ops]
  )

  const splitEntries = useMemo<readonly SplitEntry[]>(() => {
    if (style !== 'split') return []
    const entries: SplitEntry[] = []
    blocks.forEach((block, blockIndex) => {
      if (block.kind === 'gap') {
        entries.push({
          kind: 'gap',
          key: block.key,
          count: block.count,
          canExpandTop: block.canExpandTop,
          canExpandBottom: block.canExpandBottom,
        })
        return
      }
      const splitRows = buildSplitDiffRows(block.ops)
      splitRows.forEach((row, rowIndex) => {
        entries.push({
          kind: 'row',
          key: `${blockIndex}:${rowIndex}`,
          row,
        })
      })
    })
    return entries
  }, [blocks, style])

  const unifiedEntries = useMemo<readonly UnifiedEntry[]>(() => {
    if (style !== 'unified') return []
    const entries: UnifiedEntry[] = []
    blocks.forEach((block, blockIndex) => {
      if (block.kind === 'gap') {
        entries.push({
          kind: 'gap',
          key: block.key,
          count: block.count,
          canExpandTop: block.canExpandTop,
          canExpandBottom: block.canExpandBottom,
        })
        return
      }
      block.ops.forEach((op, rowIndex) => {
        entries.push({
          kind: 'row',
          key: `${blockIndex}:${rowIndex}`,
          op,
        })
      })
    })
    return entries
  }, [blocks, style])

  const handleLoadMore = useMemo(
    () => () => setVisibleRowLimit((prev) => prev + ROW_BATCH_SIZE),
    []
  )

  if (style === 'split') {
    const visibleEntries =
      splitEntries.length > visibleRowLimit
        ? splitEntries.slice(0, visibleRowLimit)
        : splitEntries
    const remainingCount = splitEntries.length - visibleEntries.length
    const chunks = chunkItems(visibleEntries, TBODY_CHUNK_SIZE)
    const useContentVisibility = splitEntries.length > INITIAL_VISIBLE_ROWS

    return (
      <div
        tabIndex={0}
        role='region'
        aria-label='分栏差异对比内容'
        className='overflow-x-auto bg-surface focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent'
      >
        <table className='w-full min-w-[720px] table-fixed border-collapse font-mono text-xs leading-6'>
          <colgroup>
            <col className='w-11' />
            <col className='w-5' />
            <col className='w-[calc(50%-4rem)]' />
            <col className='w-11' />
            <col className='w-5' />
            <col className='w-[calc(50%-4rem)]' />
          </colgroup>
          {chunks.map((chunk, chunkIndex) => (
            <tbody
              key={chunkIndex}
              className={
                useContentVisibility
                  ? '[content-visibility:auto] [contain-intrinsic-size:auto_1400px]'
                  : undefined
              }
            >
              {chunk.map((entry) => {
                if (entry.kind === 'gap') {
                  return (
                    <GapExpandRow
                      key={entry.key}
                      colSpan={6}
                      count={entry.count}
                      canExpandTop={entry.canExpandTop}
                      canExpandBottom={entry.canExpandBottom}
                      onExpand={(action) => onExpandGap(entry.key, action)}
                    />
                  )
                }
                const { row } = entry
                return (
                  <tr key={entry.key}>
                    {row.left ? (
                      <>
                        <td
                          className={cn(
                            'select-none border-r border-separator px-2 text-right tabular-nums',
                            row.left.type === 'del'
                              ? 'bg-danger-soft text-danger-soft-foreground'
                              : 'bg-surface text-muted'
                          )}
                        >
                          {row.left.oldLineNumber ?? ''}
                        </td>
                        <td
                          className={cn(
                            'select-none text-center font-semibold',
                            row.left.type === 'del'
                              ? 'bg-danger-soft text-danger-soft-foreground'
                              : 'bg-surface text-muted'
                          )}
                        >
                          {row.left.type === 'del' ? '−' : ' '}
                        </td>
                        <td
                          className={cn(
                            'whitespace-pre-wrap break-words px-2 py-0.5 text-foreground',
                            row.left.type === 'del'
                              ? 'bg-danger-soft/55'
                              : 'bg-surface'
                          )}
                        >
                          <InlineLineText
                            op={row.left}
                            kind={row.left.type === 'del' ? 'del' : 'eq'}
                          />
                        </td>
                      </>
                    ) : (
                      <>
                        <td className='border-r border-separator bg-surface-secondary' />
                        <td className='bg-surface-secondary' />
                        <td className='bg-surface-secondary' />
                      </>
                    )}
                    {row.right ? (
                      <>
                        <td
                          className={cn(
                            'select-none border-x border-separator px-2 text-right tabular-nums',
                            row.right.type === 'add'
                              ? 'bg-success-soft text-success-soft-foreground'
                              : 'bg-surface text-muted'
                          )}
                        >
                          {row.right.newLineNumber ?? ''}
                        </td>
                        <td
                          className={cn(
                            'select-none text-center font-semibold',
                            row.right.type === 'add'
                              ? 'bg-success-soft text-success-soft-foreground'
                              : 'bg-surface text-muted'
                          )}
                        >
                          {row.right.type === 'add' ? '+' : ' '}
                        </td>
                        <td
                          className={cn(
                            'whitespace-pre-wrap break-words px-2 py-0.5 text-foreground',
                            row.right.type === 'add'
                              ? 'bg-success-soft/55'
                              : 'bg-surface'
                          )}
                        >
                          <InlineLineText
                            op={row.right}
                            kind={row.right.type === 'add' ? 'add' : 'eq'}
                          />
                        </td>
                      </>
                    ) : (
                      <>
                        <td className='border-x border-separator bg-surface-secondary' />
                        <td className='bg-surface-secondary' />
                        <td className='bg-surface-secondary' />
                      </>
                    )}
                  </tr>
                )
              })}
            </tbody>
          ))}
        </table>
        {remainingCount > 0 ? (
          <ProgressiveLoadFooter
            remainingCount={remainingCount}
            onLoadMore={handleLoadMore}
          />
        ) : null}
      </div>
    )
  }

  const visibleEntries =
    unifiedEntries.length > visibleRowLimit
      ? unifiedEntries.slice(0, visibleRowLimit)
      : unifiedEntries
  const remainingCount = unifiedEntries.length - visibleEntries.length
  const chunks = chunkItems(visibleEntries, TBODY_CHUNK_SIZE)
  const useContentVisibility = unifiedEntries.length > INITIAL_VISIBLE_ROWS

  return (
    <div
      tabIndex={0}
      role='region'
      aria-label='统一差异对比内容'
      className='overflow-x-auto bg-surface focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent'
    >
      <table className='w-full table-fixed border-collapse font-mono text-xs leading-6'>
        <colgroup>
          <col className='w-10 sm:w-12' />
          <col className='w-10 sm:w-12' />
          <col className='w-5 sm:w-6' />
          <col />
        </colgroup>
        {chunks.map((chunk, chunkIndex) => (
          <tbody
            key={chunkIndex}
            className={
              useContentVisibility
                ? '[content-visibility:auto] [contain-intrinsic-size:auto_1400px]'
                : undefined
            }
          >
            {chunk.map((entry) => {
              if (entry.kind === 'gap') {
                return (
                  <GapExpandRow
                    key={entry.key}
                    colSpan={4}
                    count={entry.count}
                    canExpandTop={entry.canExpandTop}
                    canExpandBottom={entry.canExpandBottom}
                    onExpand={(action) => onExpandGap(entry.key, action)}
                  />
                )
              }
              const { op } = entry
              const rowClass =
                op.type === 'add'
                  ? 'bg-success-soft/55'
                  : op.type === 'del'
                    ? 'bg-danger-soft/55'
                    : 'bg-surface'
              const gutterClass =
                op.type === 'add'
                  ? 'bg-success-soft text-success-soft-foreground'
                  : op.type === 'del'
                    ? 'bg-danger-soft text-danger-soft-foreground'
                    : 'bg-surface text-muted'
              return (
                <tr key={entry.key} className={rowClass}>
                  <td
                    className={cn(
                      'select-none border-r border-separator px-2 text-right tabular-nums',
                      gutterClass
                    )}
                  >
                    {op.oldLineNumber ?? ''}
                  </td>
                  <td
                    className={cn(
                      'select-none border-r border-separator px-2 text-right tabular-nums',
                      gutterClass
                    )}
                  >
                    {op.newLineNumber ?? ''}
                  </td>
                  <td
                    className={cn(
                      'select-none text-center font-semibold',
                      gutterClass
                    )}
                  >
                    {op.type === 'add' ? '+' : op.type === 'del' ? '−' : ' '}
                  </td>
                  <td className='whitespace-pre-wrap break-words px-3 py-0.5 text-foreground'>
                    <InlineLineText op={op} kind={op.type} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        ))}
      </table>
      {remainingCount > 0 ? (
        <ProgressiveLoadFooter
          remainingCount={remainingCount}
          onLoadMore={handleLoadMore}
        />
      ) : null}
    </div>
  )
})
