import '@/styles/globals.css'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { DashboardApiKey } from '@/lib/api'
import { CloudKeyResourcesDialog } from './cloud-key-resources'
import { cloudTableApi } from './cloud-table-api'

afterEach(() => vi.restoreAllMocks())

function makeTables(count: number) {
  const names = [
    'prr_prs',
    'prr_events',
    'prr_workers',
    'prr_logs',
    'prr_reviews',
    'prr_rules',
    'prr_confirmations',
    'TeamRobot Screen3 项目配置与推送策略表',
    'TeamRobot Screen4 告警规则与订阅表',
    'prr_release_batches',
  ]
  return Array.from({ length: count }, (_, index) => ({
    id: `cmw4jztt600xso22${String(index).padStart(8, '0')}`,
    name: names[index] ?? `团队自动化数据表_${index + 1}`,
  }))
}

async function mountDialog({
  tableCount,
  selectedIds,
  keyName = 'Robot PR 写入与统计维护密钥',
}: {
  tableCount: number
  selectedIds: string[]
  keyName?: string
}) {
  const list = makeTables(tableCount)
  vi.spyOn(cloudTableApi, 'list').mockResolvedValue({
    data: list,
    nextCursor: tableCount > 10 ? 'cursor-next' : null,
  })
  const apiKey = {
    id: 'key-1',
    name: keyName,
    prefix: 'syn_test',
    scopes: ['cloud_tables.read'],
    lastUsedAt: null,
    createdAt: '2026-11-01T00:00:00Z',
    tableResources: { mode: 'selected', tableIds: selectedIds },
  } as DashboardApiKey
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = await render(
    <QueryClientProvider client={client}>
      <CloudKeyResourcesDialog apiKey={apiKey} onClose={() => undefined} />
    </QueryClientProvider>,
  )
  await expect.element(page.getByRole('heading', { name: '密钥的表资源', exact: true })).toBeVisible()
  if (tableCount > 0) {
    await expect.element(page.getByText(list[0]!.name, { exact: true }).first()).toBeVisible()
  }
  await expect.poll(() =>
    document.getAnimations().some((animation) => animation.playState === 'running'),
  ).toBe(false)
  return {
    view,
    client,
    list,
    dialog: document.querySelector<HTMLElement>('[data-slot="modal-dialog"]')!,
    header: document.querySelector<HTMLElement>('[data-slot="modal-header"]')!,
    heading: page.getByRole('heading', { name: '密钥的表资源', exact: true }).element(),
    body: document.querySelector<HTMLElement>('[data-slot="modal-body"]')!,
    footer: document.querySelector<HTMLElement>('[data-slot="modal-footer"]')!,
    closeTrigger: document.querySelector<HTMLElement>('[data-slot="modal-close-trigger"]')!,
  }
}

describe('cloud key resources dialog geometry', () => {
  it('renders wide side-by-side panels without double scroll or dead space at 1280x800', async () => {
    await page.viewport(1280, 800)
    const tables = makeTables(17)
    const selectedIds = tables.slice(0, 12).map((t) => t.id)
    const { dialog, header, heading, body, footer, closeTrigger } = await mountDialog({
      tableCount: 17,
      selectedIds,
    })

    const dialogRect = dialog.getBoundingClientRect()
    const headerRect = header.getBoundingClientRect()
    const bodyRect = body.getBoundingClientRect()
    const footerRect = footer.getBoundingClientRect()
    const closeRect = closeTrigger.getBoundingClientRect()

    expect(dialogRect.width).toBeGreaterThanOrEqual(800)
    expect(dialogRect.left).toBeGreaterThanOrEqual(0)
    expect(dialogRect.right).toBeLessThanOrEqual(1280)
    expect(dialogRect.top).toBeGreaterThanOrEqual(0)
    expect(dialogRect.bottom).toBeLessThanOrEqual(800)

    expect(headerRect.left - dialogRect.left).toBeGreaterThanOrEqual(20)
    expect(headerRect.top - dialogRect.top).toBeGreaterThanOrEqual(20)
    expect(heading.getBoundingClientRect().right).toBeLessThanOrEqual(closeRect.left - 8)
    expect(footerRect.top - bodyRect.bottom).toBeGreaterThanOrEqual(16)
    expect(footerRect.bottom).toBeLessThanOrEqual(800)

    const radios = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="radio"]'))
    expect(radios.length).toBe(2)
    const r0 = radios[0]!.getBoundingClientRect()
    const r1 = radios[1]!.getBoundingClientRect()
    expect(Math.abs(r0.top - r1.top)).toBeLessThanOrEqual(2)
    expect(r1.left).toBeGreaterThan(r0.right)
    expect(r0.top).toBeGreaterThanOrEqual(bodyRect.top - 1)

    const selectedRadioContent = radios[0]!.querySelector<HTMLElement>('[data-slot="radio-content"]')!
    expect(selectedRadioContent.getAttribute('data-selected')).toBe('true')
    expect(getComputedStyle(selectedRadioContent).backgroundColor).not.toBe(
      getComputedStyle(dialog).backgroundColor,
    )

    expect(body.scrollHeight).toBeLessThanOrEqual(body.clientHeight + 2)

    const dirSection = document.querySelector<HTMLElement>('[aria-labelledby="table-directory-heading"]')!
    const selSection = document.querySelector<HTMLElement>('[aria-labelledby="selected-resources-heading"]')!
    const dirRect = dirSection.getBoundingClientRect()
    const selRect = selSection.getBoundingClientRect()
    expect(Math.abs(dirRect.top - selRect.top)).toBeLessThanOrEqual(2)
    expect(Math.abs(dirRect.bottom - selRect.bottom)).toBeLessThanOrEqual(2)
    expect(selRect.left).toBeGreaterThanOrEqual(dirRect.right - 1)

    const dirHeader = dirSection.firstElementChild!.getBoundingClientRect()
    const selHeader = selSection.firstElementChild!.getBoundingClientRect()
    expect(Math.abs(dirHeader.bottom - selHeader.bottom)).toBeLessThanOrEqual(2)

    const dirFooter = dirSection.querySelector<HTMLElement>('[data-directory-footer="true"]')!.getBoundingClientRect()
    const selFooter = selSection.querySelector<HTMLElement>('[data-selected-footer="true"]')!.getBoundingClientRect()
    expect(Math.abs(dirFooter.top - selFooter.top)).toBeLessThanOrEqual(2)
    expect(Math.abs(selRect.bottom - selFooter.bottom)).toBeLessThanOrEqual(2)

    const dirList = dirSection.querySelector<HTMLElement>('[data-directory-list="true"]')!
    const selList = selSection.querySelector<HTMLElement>('[data-selected-list="true"]')!
    expect(dirList.scrollHeight).toBeGreaterThan(dirList.clientHeight)
    expect(selList.scrollHeight).toBeGreaterThan(selList.clientHeight)

    const searchGroup = document.querySelector<HTMLElement>('[data-slot="search-field-group"]')!
    expect(getComputedStyle(searchGroup).backgroundColor).not.toBe(
      getComputedStyle(dialog).backgroundColor,
    )

    await page.screenshot({ animations: 'disabled', path: '/tmp/synapse-key-resources-1280-long.png' })
  })

  it('shrinks naturally for short lists and all_owned mode at 1280x800', async () => {
    await page.viewport(1280, 800)
    const { dialog: longDialog, view: longView } = await mountDialog({
      tableCount: 17,
      selectedIds: makeTables(17).slice(0, 12).map((t) => t.id),
    })
    const longHeight = longDialog.getBoundingClientRect().height
    await longView.unmount()

    const { dialog, view } = await mountDialog({
      tableCount: 2,
      selectedIds: [makeTables(2)[0]!.id],
    })
    const shortRect = dialog.getBoundingClientRect()
    expect(shortRect.height).toBeLessThan(longHeight - 40)

    const dirSection = document.querySelector<HTMLElement>('[aria-labelledby="table-directory-heading"]')!
    const selSection = document.querySelector<HTMLElement>('[aria-labelledby="selected-resources-heading"]')!
    const selFooter = selSection.querySelector<HTMLElement>('[data-selected-footer="true"]')!
    expect(Math.abs(dirSection.getBoundingClientRect().bottom - selSection.getBoundingClientRect().bottom)).toBeLessThanOrEqual(2)
    expect(Math.abs(selSection.getBoundingClientRect().bottom - selFooter.getBoundingClientRect().bottom)).toBeLessThanOrEqual(2)
    await page.screenshot({ animations: 'disabled', path: '/tmp/synapse-key-resources-1280-short.png' })

    await page.getByText('自己的全部表', { exact: true }).click()
    await expect.element(page.getByText('全部自有表', { exact: true })).toBeVisible()
    const allOwnedRect = dialog.getBoundingClientRect()
    expect(allOwnedRect.height).toBeLessThan(400)
    expect(Math.abs(allOwnedRect.width - shortRect.width)).toBeLessThanOrEqual(2)
    await view.unmount()
  })

  it('stays inside a short 1280x560 desktop viewport with scrollable body and visible footer', async () => {
    await page.viewport(1280, 560)
    const tables = makeTables(17)
    const { dialog, body, footer } = await mountDialog({
      tableCount: 17,
      selectedIds: tables.slice(0, 12).map((t) => t.id),
    })
    const dialogRect = dialog.getBoundingClientRect()
    const footerRect = footer.getBoundingClientRect()
    expect(dialogRect.top).toBeGreaterThanOrEqual(0)
    expect(dialogRect.bottom).toBeLessThanOrEqual(560)
    expect(footerRect.bottom).toBeLessThanOrEqual(560)
    expect(body.getBoundingClientRect().bottom).toBeLessThanOrEqual(footerRect.top)
    await page.screenshot({ animations: 'disabled', path: '/tmp/synapse-key-resources-1280x560.png' })
  })

  for (const width of [320, 390]) {
    it(`stacks cleanly without horizontal overflow or title overlap at ${width}px`, async () => {
      await page.viewport(width, 800)
      const longKeyName = 'K'.repeat(80)
      const tables = makeTables(12)
      const { dialog, header, heading, footer, closeTrigger } = await mountDialog({
        tableCount: 12,
        selectedIds: tables.slice(0, 8).map((t) => t.id),
        keyName: longKeyName,
      })

      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width + 1)
      const dialogRect = dialog.getBoundingClientRect()
      expect(dialogRect.left).toBeGreaterThanOrEqual(0)
      expect(dialogRect.right).toBeLessThanOrEqual(width + 1)

      const headerRect = header.getBoundingClientRect()
      const closeRect = closeTrigger.getBoundingClientRect()
      expect(headerRect.left - dialogRect.left).toBeGreaterThanOrEqual(20)
      for (const target of [heading, header.querySelector('p')!]) {
        const range = document.createRange()
        range.selectNodeContents(target)
        for (const rect of range.getClientRects()) {
          expect(rect.left).toBeGreaterThanOrEqual(dialogRect.left + 20)
          expect(rect.right).toBeLessThanOrEqual(closeRect.left + 1)
        }
      }

      const dirRect = document.querySelector<HTMLElement>('[aria-labelledby="table-directory-heading"]')!.getBoundingClientRect()
      const selRect = document.querySelector<HTMLElement>('[aria-labelledby="selected-resources-heading"]')!.getBoundingClientRect()
      expect(selRect.top).toBeGreaterThanOrEqual(dirRect.bottom - 1)

      const footerRect = footer.getBoundingClientRect()
      expect(footerRect.bottom).toBeLessThanOrEqual(800)
      const saveBtn = page.getByRole('button', { name: '保存更改', exact: true }).element().getBoundingClientRect()
      const cancelBtn = page.getByRole('button', { name: '取消', exact: true }).element().getBoundingClientRect()
      expect(saveBtn.right).toBeLessThanOrEqual(dialogRect.right)
      expect(cancelBtn.left).toBeGreaterThanOrEqual(dialogRect.left)

      await page.screenshot({ animations: 'disabled', path: `/tmp/synapse-key-resources-${width}.png` })
    })
  }
})
