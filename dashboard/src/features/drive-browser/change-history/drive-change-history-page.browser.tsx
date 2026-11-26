import '@/styles/globals.css'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { DriveBrowserSnapshotDto, DriveFileVersionDto } from '@synapse/shared'
import { driveBrowserApi, driveFileVersionsApi } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'
import { DriveChangeHistoryPage } from './drive-change-history-page'

afterEach(() => {
  vi.restoreAllMocks()
  useAuthStore.getState().auth.reset()
  window.scrollTo(0, 0)
})

function makeVersion(
  versionNumber: number,
  overrides: Partial<DriveFileVersionDto> = {}
): DriveFileVersionDto {
  return {
    id: `v${versionNumber}`,
    itemId: 'item-1',
    versionNumber,
    size: String(120 + versionNumber * 35),
    mimeType: 'text/markdown',
    source: versionNumber === 1 ? 'upload' : 'online_edit',
    isCurrent: false,
    deletePending: false,
    restoredFromVersionId: null,
    createdAt: `2026-11-${String(Math.min(26, 10 + versionNumber)).padStart(2, '0')}T10:00:00+08:00`,
    createdBy: 'user-1',
    ...overrides,
  }
}

function makeSnapshot(name: string): DriveBrowserSnapshotDto {
  return {
    context: 'owner',
    surface: 'standalone',
    current: {
      id: 'item-1',
      name,
      type: 'file',
      size: '512',
      mimeType: 'text/markdown',
      updatedAt: '2026-11-26T10:00:00+08:00',
      previewKind: 'markdown',
      browserUrl: '/drive/items/item-1',
      downloadUrl: '/drive/items/item-1/download',
    },
    breadcrumbs: [],
    children: [],
    childrenPage: { offset: 0, limit: 100, hasMore: false, nextOffset: null },
    preview: null,
    edit: {
      canEdit: true,
      editorKind: 'text',
      currentVersionId: 'v12',
      reason: null,
    },
    canDownload: true,
    canZip: false,
  }
}

async function renderChangeHistory(options: {
  readonly fileName?: string
  readonly versionCount?: number
} = {}) {
  const versionCount = options.versionCount ?? 3
  const versions = Array.from({ length: versionCount }, (_, index) => {
    const num = versionCount - index
    return makeVersion(num, { isCurrent: index === 0 })
  })

  vi.spyOn(driveBrowserApi, 'getOwnerItem').mockResolvedValue(
    makeSnapshot(options.fileName ?? 'architecture-specification.md')
  )
  vi.spyOn(driveFileVersionsApi, 'list').mockResolvedValue({
    items: versions,
    total: versions.length,
    page: { offset: 0, limit: 100, hasMore: false, nextOffset: null },
  })
  vi.spyOn(driveFileVersionsApi, 'getContent').mockImplementation(
    async (_itemId, versionId) => {
      const num = Number(versionId.replace('v', ''))
      return {
        itemId: 'item-1',
        versionId,
        versionNumber: num,
        size: '256',
        mimeType: 'text/markdown',
        text: [
          '# Synapse 变更历史规格文档',
          `当前文档迭代版本：release-v${num}，用于验证行内高亮与分栏排版。`,
          '保持上下文行稳定以验证折叠块行为。',
          `第 ${num} 次修订补充说明。`,
        ].join('\n'),
      }
    }
  )

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  await render(
    <QueryClientProvider client={client}>
      <DriveChangeHistoryPage itemId='item-1' />
    </QueryClientProvider>
  )

  await expect
    .element(page.getByText(`v${versionCount - 1} → v${versionCount}`))
    .toBeVisible()
  await expect
    .element(page.getByText('保持上下文行稳定以验证折叠块行为。'))
    .toBeVisible()
}

describe('DriveChangeHistoryPage real browser layout & interaction', () => {
  it('keeps header single-row without overlapping sticky timeline at 1024px and renders distinct inline diff marks', async () => {
    await page.viewport(1024, 800)
    await renderChangeHistory({
      fileName:
        'ultra-long-enterprise-architecture-and-migration-design-specification-final-v2026-11-26.md',
      versionCount: 3,
    })

    const header = document.querySelector<HTMLElement>('header')!
    const aside = document.querySelector<HTMLElement>('aside[aria-label="版本时间线"]')!
    const headerRect = header.getBoundingClientRect()
    const asideRect = aside.getBoundingClientRect()

    // Header stays single-row (56px) and never overlaps sticky timeline rail.
    expect(headerRect.height).toBeLessThanOrEqual(60)
    expect(asideRect.top).toBeGreaterThanOrEqual(headerRect.bottom)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1024)

    // Header controls (Tabs & 统一/分栏) share the exact same 36px baseline height.
    const tabsListContainer = header.querySelector<HTMLElement>('[role="tablist"]')!.parentElement!
    const headerDiffGroup = header.querySelector<HTMLElement>('[aria-label="对比视图"]')!
    expect(Math.abs(tabsListContainer.getBoundingClientRect().height - 36)).toBeLessThanOrEqual(1.5)
    expect(Math.abs(headerDiffGroup.getBoundingClientRect().height - 36)).toBeLessThanOrEqual(1.5)

    // Filter bar controls share the unified 36px md baseline height and align on the same centerline.
    const timeGroup = document.querySelector<HTMLElement>('[aria-label="时间段筛选"]')!
    const customBtn = document.querySelector<HTMLElement>('button[aria-label="自定义时间段"]')!
    const sourceBtn = document.querySelector<HTMLElement>('button[aria-label="变更来源筛选"]')!
    const cumulativeBtn = [...document.querySelectorAll<HTMLElement>('button')].find((b) =>
      b.textContent?.includes('查看该时段累计变更')
    )!
    const filterRects = [
      timeGroup.getBoundingClientRect(),
      customBtn.getBoundingClientRect(),
      sourceBtn.getBoundingClientRect(),
      cumulativeBtn.getBoundingClientRect(),
    ]
    for (const rect of filterRects) {
      expect(Math.abs(rect.height - 36)).toBeLessThanOrEqual(1.5)
    }
    const baseMidY = filterRects[0]!.top + filterRects[0]!.height / 2
    for (const rect of filterRects) {
      expect(Math.abs(rect.top + rect.height / 2 - baseMidY)).toBeLessThanOrEqual(1.5)
    }

    // Inline word-level diff highlight has a visibly distinct background from its row cell.
    const mark = document.querySelector<HTMLElement>('mark')
    expect(mark).not.toBeNull()
    const markBg = getComputedStyle(mark!).backgroundColor
    const rowCell = mark!.closest('td')!
    const rowBg = getComputedStyle(rowCell.parentElement!).backgroundColor
    expect(markBg).not.toBe(rowBg)
    expect(markBg).not.toBe('rgba(0, 0, 0, 0)')

    await page.screenshot({ path: '/tmp/synapse-change-history-1024-single.png' })
  })

  it('supports expanded source dropdown, custom date popover with secondary inputs, reset, and header split-diff toggle', async () => {
    await page.viewport(1280, 860)
    await renderChangeHistory({ versionCount: 3 })

    // Header split-diff toggle works and diff card does not duplicate it on desktop.
    const visibleDiffGroups = [
      ...document.querySelectorAll<HTMLElement>('[aria-label="对比视图"]'),
    ].filter((el) => el.getBoundingClientRect().width > 0)
    expect(visibleDiffGroups).toHaveLength(1)
    await page.getByRole('radio', { name: '分栏' }).click()
    await expect
      .element(page.getByRole('region', { name: '分栏差异对比内容' }))
      .toBeVisible()

    // Open source dropdown, verify expanded menu bounds & selection, then reset.
    const sourceTrigger = page.getByRole('button', { name: '变更来源筛选' })
    await sourceTrigger.click()
    const uploadMenuItem = page.getByRole('menuitemradio', { name: '上传' })
    await expect.element(uploadMenuItem).toBeVisible()
    const menuEl = document.querySelector<HTMLElement>('[role="menu"][aria-label="变更来源"]')!
    const menuPopover = menuEl.closest<HTMLElement>('[data-slot="dropdown-popover"], [data-slot="popover"]') ?? menuEl.parentElement!
    await vi.waitFor(() => {
      expect(menuPopover.hasAttribute('data-entering')).toBe(false)
      expect(Number(getComputedStyle(menuPopover).opacity)).toBe(1)
    })
    const menuRect = menuEl.getBoundingClientRect()
    expect(menuRect.left).toBeGreaterThanOrEqual(0)
    expect(menuRect.right).toBeLessThanOrEqual(1280)
    expect(menuRect.bottom).toBeLessThanOrEqual(860)
    await page.screenshot({ path: '/tmp/synapse-change-history-1280-source-menu.png' })
    await uploadMenuItem.click()
    await expect.element(page.getByRole('button', { name: '重置' })).toBeVisible()

    // Open custom date popover, verify secondary input contrast on white surface & apply.
    await page.getByRole('button', { name: '自定义时间段' }).click()
    await expect.element(page.getByText('自定义时间范围')).toBeVisible()
    const startInput = document.querySelector<HTMLInputElement>('input[aria-label="开始日期"]')!
    expect(startInput).not.toBeNull()
    const datePopover = startInput.closest<HTMLElement>('[data-slot="popover-content"], [data-slot="popover"]') ?? startInput.parentElement!
    await vi.waitFor(() => {
      expect(datePopover.hasAttribute('data-entering')).toBe(false)
      expect(Number(getComputedStyle(datePopover).opacity)).toBe(1)
    })
    const inputBg = getComputedStyle(startInput).backgroundColor
    expect(inputBg).not.toBe('rgb(255, 255, 255)')
    expect(inputBg).not.toBe('rgba(0, 0, 0, 0)')
    await page.screenshot({ path: '/tmp/synapse-change-history-1280-custom-date.png' })
    await page.getByRole('button', { name: '应用' }).click()
    await expect.element(page.getByText('自定义时间范围')).not.toBeInTheDocument()

    // Reset clears both source and custom time filters.
    await page.getByRole('button', { name: '重置' }).click()
    await expect.element(page.getByRole('button', { name: '重置' })).not.toBeInTheDocument()
    await expect.element(page.getByText('来源：全部')).toBeVisible()
  })

  it('supports range endpoint chips, swap, reversed indicator, and feed expansion beyond 10 items at 1280px', async () => {
    await page.viewport(1280, 860)
    await renderChangeHistory({ versionCount: 12 })

    // Switch to Range mode
    await page.getByRole('tab', { name: '范围对比' }).click()
    await expect.element(page.getByText('点选基准')).toBeVisible()
    await expect.element(page.getByText('互换')).toBeVisible()

    // Swap v11 -> v12 into reversed v12 -> v11
    await page.getByRole('button', { name: '互换' }).click()
    await expect.element(page.getByText('逆向对比')).toBeVisible()
    await expect.element(page.getByText('调换顺序')).toBeVisible()
    expect(document.body.textContent).not.toContain('v$')
    await page.screenshot({ path: '/tmp/synapse-change-history-1280-range.png' })

    // Swap back
    await page.getByRole('button', { name: '调换顺序' }).click()
    await expect.element(page.getByText('v11 → v12')).toBeVisible()

    // Switch to Feed mode and click v1 (beyond initial 10-item feed limit)
    await page.getByRole('tab', { name: '按次总览' }).click()
    await expect
      .element(page.getByText('当前展示 10 / 12 次变更', { exact: true }))
      .toBeVisible()
    await page.getByRole('button', { name: /v1\b/ }).click()
    await expect
      .element(page.getByText('当前展示 12 / 12 次变更', { exact: true }))
      .toBeVisible()
    await expect.element(page.getByText('初始创建 · v1')).toBeVisible()
  })

  it('avoids horizontal overflow, header collision, and diff clipping on narrow 390px viewports', async () => {
    await page.viewport(390, 844)
    await renderChangeHistory({ versionCount: 3 })

    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390)

    // Header sits at top of viewport; title and mode tabs stack cleanly without colliding.
    const header = document.querySelector<HTMLElement>('header')!
    const title = document.querySelector<HTMLElement>('header h1')!
    const tabList = document.querySelector<HTMLElement>('header [role="tablist"]')!
    expect(header.getBoundingClientRect().top).toBe(0)
    expect(title.getBoundingClientRect().width).toBeGreaterThan(80)
    expect(tabList.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      title.getBoundingClientRect().bottom
    )

    // All 5 time presets sit cleanly below the header and fit within the 390px container without clipping.
    const timeGroup = document.querySelector<HTMLElement>(
      '[aria-label="时间段筛选"]'
    )!
    const timeGroupWrapper = timeGroup.parentElement!
    expect(timeGroup.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      header.getBoundingClientRect().bottom
    )
    expect(timeGroupWrapper.scrollWidth).toBeLessThanOrEqual(
      timeGroupWrapper.clientWidth
    )
    expect(timeGroup.getBoundingClientRect().right).toBeLessThanOrEqual(
      timeGroupWrapper.getBoundingClientRect().right
    )

    // Unified diff table wraps inside 390px card without horizontal clipping.
    const diffRegion = document.querySelector<HTMLElement>(
      '[role="region"][aria-label="统一差异对比内容"]'
    )!
    expect(diffRegion.scrollWidth).toBeLessThanOrEqual(diffRegion.clientWidth)

    await page.screenshot({ path: '/tmp/synapse-change-history-390.png' })
  })

  it('allows shared non-owner viewers to inspect change history and download versions without showing restore', async () => {
    await page.viewport(1280, 860)
    const versions = [
      makeVersion(3, { isCurrent: true, createdBy: null }),
      makeVersion(2, { createdBy: null }),
      makeVersion(1, { createdBy: null }),
    ]
    vi.spyOn(driveBrowserApi, 'getShareRoot').mockResolvedValue({
      ...makeSnapshot('shared-guide.md'),
      context: 'share',
      isOwner: false,
    })
    vi.spyOn(driveFileVersionsApi, 'listShare').mockResolvedValue({
      items: versions,
      total: versions.length,
      page: { offset: 0, limit: 100, hasMore: false, nextOffset: null },
    })
    vi.spyOn(driveFileVersionsApi, 'getShareContent').mockImplementation(
      async (_shareId, _itemId, versionId) => {
        const num = Number(versionId.replace('v', ''))
        return {
          itemId: 'item-1',
          versionId,
          versionNumber: num,
          size: '256',
          mimeType: 'text/markdown',
          text: `# Shared Guide\n\nVersion ${num} content`,
        }
      }
    )

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    await render(
      <QueryClientProvider client={client}>
        <DriveChangeHistoryPage context='share' shareId='shr-public' />
      </QueryClientProvider>
    )

    await expect.element(page.getByText('v2 → v3')).toBeVisible()
    await page.getByRole('button', { name: /v2\b/ }).click()
    await expect.element(page.getByText('v1 → v2')).toBeVisible()
    expect(document.body.textContent).not.toContain('恢复到此版本')
    const downloadLink = document.querySelector<HTMLAnchorElement>(
      'a[href="/api/drive/browser/shares/shr-public/versions/v2/download"]'
    )
    expect(downloadLink).not.toBeNull()
  })

  it('shows restore on a shared change history page only when the signed-in viewer is the owner', async () => {
    await page.viewport(1280, 860)
    useAuthStore.getState().auth.setUser({
      userId: 'user-1',
      email: 'owner@example.com',
      handle: 'owner',
      nickname: 'Owner',
      sessionId: 'sess-1',
    })
    const versions = [
      makeVersion(2, { isCurrent: true }),
      makeVersion(1),
    ]
    vi.spyOn(driveBrowserApi, 'getShareRoot').mockResolvedValue({
      ...makeSnapshot('owner-shared.md'),
      context: 'share',
      isOwner: true,
    })
    vi.spyOn(driveFileVersionsApi, 'listShare').mockResolvedValue({
      items: versions,
      total: versions.length,
      page: { offset: 0, limit: 100, hasMore: false, nextOffset: null },
    })
    vi.spyOn(driveFileVersionsApi, 'getShareContent').mockImplementation(
      async (_shareId, _itemId, versionId) => {
        const num = Number(versionId.replace('v', ''))
        return {
          itemId: 'item-1',
          versionId,
          versionNumber: num,
          size: '128',
          mimeType: 'text/markdown',
          text: `Version ${num}`,
        }
      }
    )

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    await render(
      <QueryClientProvider client={client}>
        <DriveChangeHistoryPage context='share' shareId='shr-owner' />
      </QueryClientProvider>
    )

    await expect.element(page.getByText('v1 → v2')).toBeVisible()
    await page.getByRole('button', { name: /v1\b/ }).click()
    await expect.element(page.getByRole('button', { name: '恢复到此版本' })).toBeVisible()
  })

  it('supports incremental expansion on large unchanged gaps without losing layout integrity', async () => {
    await page.viewport(1280, 860)
    const lines = Array.from({ length: 120 }, (_, i) => `稳定段落第 ${i + 1} 行`)
    const v1Text = lines.join('\n')
    const v2Lines = [...lines]
    v2Lines[0] = '稳定段落第 1 行（已修改）'
    v2Lines[119] = '稳定段落第 120 行（已修改）'
    const v2Text = v2Lines.join('\n')

    vi.spyOn(driveBrowserApi, 'getOwnerItem').mockResolvedValue(makeSnapshot('large-gap.md'))
    vi.spyOn(driveFileVersionsApi, 'list').mockResolvedValue({
      items: [
        makeVersion(2, { isCurrent: true }),
        makeVersion(1),
      ],
      total: 2,
      page: { offset: 0, limit: 100, hasMore: false, nextOffset: null },
    })
    vi.spyOn(driveFileVersionsApi, 'getContent').mockImplementation(async (_itemId, versionId) => ({
      itemId: 'item-1',
      versionId,
      versionNumber: versionId === 'v2' ? 2 : 1,
      size: '2048',
      mimeType: 'text/markdown',
      text: versionId === 'v2' ? v2Text : v1Text,
    }))

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await render(
      <QueryClientProvider client={client}>
        <DriveChangeHistoryPage itemId='item-1' />
      </QueryClientProvider>
    )

    await expect.element(page.getByRole('button', { name: '向下展开 20 行' })).toBeVisible()
    await expect.element(page.getByRole('button', { name: '向上展开 20 行' })).toBeVisible()
    expect(document.body.textContent).not.toContain('完整文档')

    await page.getByRole('button', { name: '向下展开 20 行' }).click()
    await expect.element(page.getByText('稳定段落第 20 行', { exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: /展开全部 92 行/ })).toBeVisible()
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1280)
  })
})
