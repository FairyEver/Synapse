import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Checkbox, Radio, RadioGroup, SearchField, toast } from '@heroui/react'
import type { DashboardApiKey } from '@/lib/api'
import type { CloudKeyResources } from '@synapse/shared'
import { cloudTableApi } from './cloud-table-api'
import { CloudModal } from './cloud-table-controls'
import { useAuthStore } from '@/stores/auth-store'

type SelectedTableSummary = { id: string; name: string | null }

export function CloudKeyResourcesDialog({ apiKey, onClose }: { apiKey: DashboardApiKey; onClose: () => void }) {
  const session = useAuthStore(s => s.auth.user?.sessionId ?? 'anonymous')
  const cache = useQueryClient()
  const [mode, setMode] = useState<CloudKeyResources['mode']>(apiKey.tableResources?.mode ?? 'selected')
  const [selected, setSelected] = useState(apiKey.tableResources?.tableIds ?? [])
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState<string | undefined>()
  const [history, setHistory] = useState<(string | undefined)[]>([])
  const [tableNames, setTableNames] = useState<Record<string, string>>({})

  const tables = useQuery({
    queryKey: ['cloud-tables', session, 'key-resources', cursor],
    queryFn: ({ signal }) => cloudTableApi.list(false, cursor, signal),
  })

  useEffect(() => {
    const current = tables.data?.data
    if (!current) return
    setTableNames(names => Object.fromEntries([
      ...Object.entries(names),
      ...current.map(table => [table.id, table.name] as const),
    ]))
  }, [tables.data?.data])

  const totalTables = tables.data?.data.length ?? 0
  const visibleTables = useMemo(() => {
    const current = tables.data?.data ?? []
    const normalized = query.trim().toLocaleLowerCase()
    if (!normalized) return current
    return current.filter(table => `${table.name} ${table.id}`.toLocaleLowerCase().includes(normalized))
  }, [query, tables.data?.data])
  const selectedTables = useMemo<SelectedTableSummary[]>(() => selected.map(id => ({ id, name: tableNames[id] ?? null })), [selected, tableNames])
  const visibleSelected = visibleTables.length > 0 && visibleTables.every(table => selected.includes(table.id))

  const mutation = useMutation({
    mutationFn: () => cloudTableApi.resources(apiKey.id, { mode, tableIds: mode === 'all_owned' ? [] : selected }),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ['dashboard-api-keys'] }); onClose() },
    onError: (e: Error) => toast.danger(e.message),
  })

  function toggleTable(id: string, checked: boolean) {
    setSelected(current => {
      if (checked) return current.includes(id) ? current : [...current, id]
      return current.filter(value => value !== id)
    })
  }

  function toggleVisibleTables() {
    if (visibleSelected) {
      const visibleIds = new Set(visibleTables.map(table => table.id))
      setSelected(current => current.filter(id => !visibleIds.has(id)))
      return
    }
    setSelected(current => [...current, ...visibleTables.map(table => table.id).filter(id => !current.includes(id))])
  }

  function removeSelected(id: string) {
    setSelected(current => current.filter(value => value !== id))
  }

  function goPrevious() {
    setHistory(current => {
      const previous = current.at(-1)
      setCursor(previous)
      return current.slice(0, -1)
    })
  }

  function goNext() {
    const nextCursor = tables.data?.nextCursor
    if (!nextCursor) return
    setHistory(current => [...current, cursor])
    setCursor(nextCursor)
  }

  const hasPages = history.length > 0 || Boolean(tables.data?.nextCursor)

  return <CloudModal
    title='密钥的表资源'
    subtitle={`当前密钥：${apiKey.name}`}
    dialogClassName='sm:max-w-4xl'
    saveLabel='保存更改'
    onClose={onClose}
    onSave={() => mutation.mutate()}
    pending={mutation.isPending}
  >
    <div className='@container space-y-4'>
      <RadioGroup
        variant='secondary'
        orientation='horizontal'
        aria-label='资源范围'
        value={mode}
        onChange={value => setMode(value as CloudKeyResources['mode'])}
        isDisabled={mutation.isPending}
        className='grid gap-3 @md:grid-cols-2'
      >
        <Radio value='selected' className='w-full min-w-0'>
          <Radio.Content className='flex w-full min-w-0 items-start gap-3 rounded-xl border border-border bg-surface px-3.5 py-2.5 transition-colors hover:bg-surface-secondary data-[selected=true]:border-accent data-[selected=true]:bg-accent-soft data-[selected=true]:hover:bg-accent-soft'>
            <Radio.Control className='mt-0.5'><Radio.Indicator /></Radio.Control>
            <span className='min-w-0 flex-1'>
              <span className='block text-sm font-medium text-foreground'>仅限选中的表</span>
              <span className='mt-0.5 block text-xs font-normal text-muted'>权限边界清晰，适合固定的自动化任务</span>
            </span>
          </Radio.Content>
        </Radio>
        <Radio value='all_owned' className='w-full min-w-0'>
          <Radio.Content className='flex w-full min-w-0 items-start gap-3 rounded-xl border border-border bg-surface px-3.5 py-2.5 transition-colors hover:bg-surface-secondary data-[selected=true]:border-accent data-[selected=true]:bg-accent-soft data-[selected=true]:hover:bg-accent-soft'>
            <Radio.Control className='mt-0.5'><Radio.Indicator /></Radio.Control>
            <span className='min-w-0 flex-1'>
              <span className='block text-sm font-medium text-foreground'>自己的全部表</span>
              <span className='mt-0.5 block text-xs font-normal text-muted'>包含以后创建的表，适合内部脚本</span>
            </span>
          </Radio.Content>
        </Radio>
      </RadioGroup>

      {mode === 'all_owned' ? <section className='rounded-xl border border-border bg-surface-secondary p-4' aria-label='全部自有表'>
        <div className='flex items-start justify-between gap-3'>
          <div className='space-y-1'>
            <h2 className='text-sm font-medium text-foreground'>全部自有表</h2>
            <p className='text-sm text-muted'>新建的表也会自动包含在这把密钥的资源范围内。</p>
          </div>
          <span className='shrink-0 rounded-full bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent-soft-foreground'>全部</span>
        </div>
      </section> : <div className='flex min-h-0 flex-col overflow-clip rounded-xl border border-border bg-surface @2xl:max-h-[clamp(22rem,52dvh,29rem)] @2xl:flex-row'>
        <section className='flex min-h-0 min-w-0 flex-col bg-surface @2xl:flex-[1.35_1_0%]' aria-labelledby='table-directory-heading'>
          <div className='flex shrink-0 items-center justify-between gap-2 border-b border-separator px-4 py-2.5'>
            <div className='flex min-w-0 items-baseline gap-2'>
              <h2 id='table-directory-heading' className='text-sm font-medium text-foreground'>表目录</h2>
              <span className='text-xs text-muted tabular-nums'>
                {query.trim() ? `${visibleTables.length} / ${totalTables}` : `${totalTables} 张表`}
              </span>
            </div>
            <Button type='button' variant='ghost' size='sm' className='shrink-0' isDisabled={visibleTables.length === 0 || mutation.isPending} onPress={toggleVisibleTables}>
              {visibleSelected ? '取消当前选择' : '选择当前显示'}
            </Button>
          </div>
          <div className='shrink-0 border-b border-separator px-4 py-2.5'>
            <SearchField
              variant='secondary'
              fullWidth
              aria-label='搜索表名称或标识'
              value={query}
              isDisabled={mutation.isPending}
              onChange={setQuery}
            >
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input aria-label='搜索表名称或标识' placeholder='搜索表名称或标识' />
                <SearchField.ClearButton />
              </SearchField.Group>
            </SearchField>
          </div>
          <div data-directory-list='true' className='max-h-64 min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 [scrollbar-gutter:stable] @2xl:max-h-none'>
            {tables.isLoading ? <p className='px-2 py-6 text-center text-sm text-muted'>加载中…</p> : null}
            {tables.error ? <div role='alert' className='grid gap-2 px-2 py-4'><p className='text-sm text-danger'>{tables.error.message}</p><Button variant='outline' isDisabled={tables.isFetching} onPress={() => void tables.refetch()}>重试</Button></div> : null}
            {!tables.isLoading && !tables.error && visibleTables.length === 0 ? <p className='px-2 py-6 text-center text-sm text-muted'>{query.trim() ? '没有匹配的表' : '暂无可选的数据表'}</p> : null}
            {!tables.isLoading && !tables.error ? visibleTables.map(table => <Checkbox key={table.id} variant='secondary' className='w-full min-w-0' isSelected={selected.includes(table.id)} isDisabled={mutation.isPending} onChange={checked => toggleTable(table.id, checked)}>
              <Checkbox.Content className='w-full min-w-0 items-center gap-3 rounded-lg px-2.5 py-2 transition-colors hover:bg-surface-secondary'>
                <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                <span className='min-w-0 flex-1'>
                  <span className='block truncate text-sm font-medium text-foreground' title={table.name}>{table.name}</span>
                  <span className='block truncate font-mono text-xs font-normal text-muted' title={table.id}>{table.id}</span>
                </span>
              </Checkbox.Content>
            </Checkbox>) : null}
          </div>
          <div data-directory-footer='true' className='flex shrink-0 items-center justify-between gap-2 border-t border-separator px-4 py-2.5'>
            <span className='text-xs text-muted tabular-nums'>
              {hasPages ? `第 ${history.length + 1} 页 · 显示 ${visibleTables.length} 张` : `显示 ${visibleTables.length} 张`}
            </span>
            <div className='flex items-center gap-2'>
              <Button type='button' variant='secondary' size='sm' isDisabled={!history.length || mutation.isPending} onPress={goPrevious}>上一页</Button>
              <Button type='button' variant='secondary' size='sm' isDisabled={!tables.data?.nextCursor || mutation.isPending} onPress={goNext}>下一页</Button>
            </div>
          </div>
        </section>

        <section className='flex min-h-0 min-w-0 flex-col border-t border-separator bg-surface-secondary @2xl:flex-[1_1_0%] @2xl:border-s @2xl:border-t-0' aria-labelledby='selected-resources-heading'>
          <div className='flex shrink-0 items-center justify-between gap-2 border-b border-separator px-4 py-2.5'>
            <div className='flex min-w-0 items-center gap-2'>
              <h2 id='selected-resources-heading' className='text-sm font-medium text-foreground'>已选资源</h2>
              <span className='rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent-soft-foreground tabular-nums'>{selected.length}</span>
            </div>
            <Button type='button' variant='ghost' size='sm' className='shrink-0' isDisabled={selected.length === 0 || mutation.isPending} onPress={() => setSelected([])}>全部移除</Button>
          </div>
          <div data-selected-list='true' className='max-h-56 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 [scrollbar-gutter:stable] @2xl:max-h-none'>
            {selectedTables.length === 0 ? <div className='flex flex-col items-center justify-center gap-1 py-8 text-center'>
              <p className='text-sm text-muted'>尚未选择表</p>
              <p className='text-xs text-muted'>跨页选择会保留在这里</p>
            </div> : <div className='divide-y divide-separator'>
              {selectedTables.map(table => <div key={table.id} className='flex items-center justify-between gap-3 py-2.5'>
                <span className='min-w-0 flex-1'>
                  {table.name ? <>
                    <span className='block truncate text-sm font-medium text-foreground' title={table.name}>{table.name}</span>
                    <span className='block truncate font-mono text-xs text-muted' title={table.id}>{table.id}</span>
                  </> : <>
                    <span className='block truncate font-mono text-sm font-medium text-foreground' title={table.id}>{table.id}</span>
                    <span className='block text-xs text-muted'>其他页或已不可见的表</span>
                  </>}
                </span>
                <Button type='button' variant='ghost' size='sm' className='shrink-0' isDisabled={mutation.isPending} aria-label={`移除表 ${table.id}`} onPress={() => removeSelected(table.id)}>移除</Button>
              </div>)}
            </div>}
          </div>
          <div data-selected-footer='true' className='flex shrink-0 items-center justify-between gap-2 border-t border-separator px-4 py-2.5'>
            <div className='flex min-h-8 flex-1 items-center justify-between gap-2'>
              <span className='text-xs text-muted tabular-nums'>{selected.length} 张表将获得访问权限</span>
              <span className='shrink-0 text-xs text-muted'>跨页自动保留</span>
            </div>
          </div>
        </section>
      </div>}
    </div>
  </CloudModal>
}
