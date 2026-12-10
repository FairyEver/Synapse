import { Button } from '@heroui/react'
import { memo, useCallback, useId, useMemo, useState } from 'react'
import type { DriveMarkdownOutlineItemDto } from '@synapse/shared'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
export const DRIVE_DOCUMENT_OUTLINE_PANEL_DEFAULT_SIZE = 16
export const DRIVE_DOCUMENT_OUTLINE_PANEL_MIN_SIZE = 12
export const DRIVE_DOCUMENT_OUTLINE_PANEL_MAX_SIZE = 32
type DriveDocumentOutlineTreeProps = {
  readonly items: readonly DriveMarkdownOutlineItemDto[]
  readonly compact?: boolean
  readonly activeItemId?: string | null
  readonly onSelect?: (itemId: string) => void
}
type DriveDocumentOutlineListProps = DriveDocumentOutlineTreeProps & {
  readonly compact: boolean
  readonly collapsedItemIds: ReadonlySet<string>
  readonly activeBranchIds: ReadonlySet<string> | null
  readonly onOpenChange: (itemId: string, open: boolean) => void
}
export function flattenDriveDocumentOutline(
  items: readonly DriveMarkdownOutlineItemDto[]
): DriveMarkdownOutlineItemDto[] {
  return items.flatMap((item) => [
    item,
    ...flattenDriveDocumentOutline(item.children),
  ])
}
function collectOutlineActiveBranchIds(
  items: readonly DriveMarkdownOutlineItemDto[],
  activeItemId: string,
  target: Set<string>
): boolean {
  for (const item of items) {
    if (
      item.id === activeItemId ||
      (item.children.length > 0 &&
        collectOutlineActiveBranchIds(item.children, activeItemId, target))
    ) {
      target.add(item.id)
      return true
    }
  }
  return false
}
export const DriveDocumentOutlineTree = memo(function DriveDocumentOutlineTree({
  items,
  compact = false,
  activeItemId,
  onSelect,
}: DriveDocumentOutlineTreeProps) {
  const [collapsedItemIds, setCollapsedItemIds] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const onOpenChange = useCallback((itemId: string, open: boolean) => {
    setCollapsedItemIds((current) => {
      const next = new Set(current)
      if (open) next.delete(itemId)
      else next.add(itemId)
      return next
    })
  }, [])
  const activeBranchIds = useMemo(() => {
    if (!activeItemId) return null
    const branch = new Set<string>()
    collectOutlineActiveBranchIds(items, activeItemId, branch)
    return branch
  }, [activeItemId, items])
  return (
    <DriveDocumentOutlineList
      items={items}
      compact={compact}
      activeItemId={activeItemId}
      activeBranchIds={activeBranchIds}
      onSelect={onSelect}
      collapsedItemIds={collapsedItemIds}
      onOpenChange={onOpenChange}
    />
  )
})
function DriveDocumentOutlineList({
  items,
  activeItemId,
  activeBranchIds,
  ...props
}: DriveDocumentOutlineListProps) {
  return (
    <ul className='flex flex-col gap-1'>
      {items.map((item) => {
        const inActiveBranch = Boolean(activeBranchIds?.has(item.id))
        return (
          <DriveDocumentOutlineNode
            key={item.id}
            item={item}
            activeItemId={inActiveBranch ? activeItemId : null}
            activeBranchIds={inActiveBranch ? activeBranchIds : null}
            {...props}
          />
        )
      })}
    </ul>
  )
}
const DriveDocumentOutlineNode = memo(function DriveDocumentOutlineNode({
  item,
  compact,
  activeItemId,
  activeBranchIds,
  onSelect,
  collapsedItemIds,
  onOpenChange,
}: Omit<DriveDocumentOutlineListProps, 'items'> & {
  readonly item: DriveMarkdownOutlineItemDto
}) {
  const childrenId = useId()
  const active = item.id === activeItemId
  const hasChildren = item.children.length > 0
  const open = !collapsedItemIds.has(item.id)
  const toggleSizeClassName = compact ? 'size-11' : 'size-6'
  return (
    <li>
      <div
        data-markdown-outline-row
        className={cn(
          'group/outline-row flex items-center rounded-sm',
          compact ? 'gap-1' : 'gap-0',
          outlineDepthClassName(item.depth),
          active && 'bg-surface-secondary'
        )}
      >
        {hasChildren ? (
          <Button
            variant='ghost'
            isIconOnly
            className={cn(
              toggleSizeClassName,
              !compact &&
                'opacity-0 group-hover/outline-row:opacity-100 focus-visible:opacity-100'
            )}
            aria-expanded={open}
            aria-controls={childrenId}
            onPress={() => onOpenChange(item.id, !open)}
            aria-label={`${open ? '折叠' : '展开'} ${item.text}`}
          >
            {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
          </Button>
        ) : (
          <span aria-hidden className={cn('shrink-0', toggleSizeClassName)} />
        )}
        <a
          className={cn(
            'flex min-w-0 flex-1 items-center self-stretch rounded-sm text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            compact ? 'min-h-11 py-2 text-sm' : 'py-1 text-xs',
            active && 'font-medium text-foreground'
          )}
          data-markdown-outline-id={item.id}
          href={`#${item.id}`}
          title={item.text}
          aria-current={active ? 'location' : undefined}
          onClick={(event) => {
            if (!onSelect) return
            event.preventDefault()
            onSelect(item.id)
          }}
        >
          <span className='truncate'>{item.text}</span>
        </a>
      </div>
      {hasChildren && open ? (
        <div id={childrenId} className='mt-1'>
          <DriveDocumentOutlineList
            items={item.children}
            compact={compact}
            activeItemId={activeItemId}
            activeBranchIds={activeBranchIds}
            onSelect={onSelect}
            collapsedItemIds={collapsedItemIds}
            onOpenChange={onOpenChange}
          />
        </div>
      ) : null}
    </li>
  )
})
function outlineDepthClassName(depth: number): string {
  if (depth <= 1) return 'pl-0'
  if (depth === 2) return 'pl-3'
  if (depth === 3) return 'pl-6'
  if (depth === 4) return 'pl-9'
  if (depth === 5) return 'pl-12'
  return 'pl-14'
}
