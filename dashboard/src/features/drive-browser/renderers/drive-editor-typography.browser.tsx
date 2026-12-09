import '../reader.css'
import '@/styles/globals.css'
import '@mdxeditor/editor/style.css'
import type { ComponentProps } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type {
  DriveBrowserEditDto,
  DriveBrowserItemDto,
  DriveBrowserPreviewDto,
} from '@synapse/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import { FilePreviewLayout } from '@/features/file-browser/preview/file-preview-layout'
import { driveAnnotationApi, driveMessageApi } from '@/lib/api'
import { DriveMDXeditorRenderer } from './mdxeditor-renderer'
import { DriveTipTapRenderer } from './tiptap/tiptap-renderer'
import { DriveRendererToolbarProvider } from './drive-renderer-toolbar-context'

let host: HTMLElement | null = null
let lateVendorStyle: HTMLStyleElement | null = null

afterEach(() => {
  host?.remove()
  lateVendorStyle?.remove()
  host = null
  lateVendorStyle = null
  vi.restoreAllMocks()
})

describe('drive editor typography in Chromium', () => {
  for (const editor of [
    {
      name: 'MDXEditor',
      rootSelector: '.drive-mdxeditor-content',
      scrollSelector: '[data-drive-mdxeditor-scroll="true"]',
      renderEditor: (props: ComponentProps<typeof DriveMDXeditorRenderer>) => (
        <DriveMDXeditorRenderer {...props} />
      ),
    },
    {
      name: 'TipTap',
      rootSelector: '.drive-tiptap-content',
      scrollSelector: '[data-drive-tiptap-scroll="true"]',
      renderEditor: (props: ComponentProps<typeof DriveMDXeditorRenderer>) => (
        <DriveTipTapRenderer {...props} />
      ),
    },
  ] as const) {
    for (const width of [1280, 360]) {
      it(`keeps the ${editor.name} body and document messages on the reading surface at ${width}px`, async () => {
        await page.viewport(width, 800)
        vi.spyOn(driveAnnotationApi, 'listOwner').mockResolvedValue([])
        vi.spyOn(driveMessageApi, 'list').mockResolvedValue({ itemId: 'file', canPost: true, messages: [] })
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
        const screen = await render(
          <QueryClientProvider client={client}>
            <div data-surface-reference className='bg-surface' />
            <FilePreviewLayout className='h-[600px] bg-background'>
              <DriveRendererToolbarProvider>
                {editor.renderEditor({
                  current: current(),
                  preview: preview(),
                  edit: editable(),
                  editContext: editContext(),
                  annotationContext: { context: 'owner', itemId: 'file' },
                })}
              </DriveRendererToolbarProvider>
            </FilePreviewLayout>
          </QueryClientProvider>
        )
        try {
          await expect.poll(() => document.querySelector(`${editor.rootSelector} h1`)).not.toBeNull()
          await expect.poll(() => document.querySelector('textarea[aria-label="新建留言"]')).not.toBeNull()
          const scroller = document.querySelector<HTMLElement>(editor.scrollSelector)!
          const reference = document.querySelector<HTMLElement>('[data-surface-reference]')!
          const color = (element: HTMLElement) => {
            const context = document.createElement('canvas').getContext('2d')!
            context.fillStyle = getComputedStyle(element).backgroundColor
            context.fillRect(0, 0, 1, 1)
            return [...context.getImageData(0, 0, 1, 1).data]
          }
          expect(color(scroller)).toEqual(color(reference))
          expect(color(scroller)[3]).toBe(255)
          expect(document.querySelector('textarea[aria-label="新建留言"]')?.classList.contains('textarea--secondary')).toBe(true)
          await page.screenshot({ path: `/tmp/synapse-editor-${editor.name.toLowerCase()}-surface-${width}.png` })
        } finally {
          await screen.unmount()
          client.clear()
          await page.viewport(1280, 800)
        }
      })
    }
  }

  it('applies matching Drive document typography and theme colors to MDXEditor and TipTap', async () => {
    const consoleError = vi.spyOn(console, 'error')
    const mdxScreen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <DriveRendererToolbarProvider>
          <DriveMDXeditorRenderer
            current={current()}
            preview={preview()}
            edit={editable()}
            editContext={editContext()}
          />
        </DriveRendererToolbarProvider>
      </QueryClientProvider>
    )

    let mdxTypography: ReturnType<typeof readTypographyParitySnapshot>
    try {
      await expect
        .poll(() =>
          document.querySelector<HTMLElement>('.drive-mdxeditor-content th')
        )
        .not.toBeNull()
      const mdxRoot = document.querySelector<HTMLElement>(
        '.drive-mdxeditor-content'
      )!

      expect(
        consoleError.mock.calls
          .flat()
          .some((message) =>
            String(message).includes('Cannot update a component')
          )
      ).toBe(false)
      expect(getComputedStyle(mdxRoot.querySelector('h1')!).fontSize).toBe('32px')
      expect(getComputedStyle(mdxRoot.querySelector('h6')!).fontSize).toBe('16px')
      expect(getComputedStyle(mdxRoot.querySelector('p')!).lineHeight).toBe('24px')
      expect(getComputedStyle(mdxRoot.querySelector('code')!).color).toBe(
        getComputedStyle(mdxRoot).color
      )
      mdxTypography = readTypographyParitySnapshot(mdxRoot)
    } finally {
      await mdxScreen.unmount()
    }

    const tiptapScreen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <div data-theme-tokens className='hidden'>
          <span data-token-foreground className='text-foreground' />
          <span data-token-muted className='text-muted' />
          <span data-token-surface-secondary className='bg-surface-secondary' />
          <span data-token-border className='border border-border' />
        </div>
        <DriveRendererToolbarProvider>
          <DriveTipTapRenderer
            current={current()}
            preview={preview()}
            edit={editable()}
            editContext={editContext()}
          />
        </DriveRendererToolbarProvider>
      </QueryClientProvider>
    )

    try {
      await expect
        .poll(() =>
          document.querySelector<HTMLElement>('.drive-tiptap-content pre code')
        )
        .not.toBeNull()
      const tiptapRoot = document.querySelector<HTMLElement>(
        '.drive-tiptap-content'
      )!
      expect(
        consoleError.mock.calls
          .flat()
          .some((message) =>
            String(message).includes('Cannot update a component')
          )
      ).toBe(false)

      const foregroundColor = getComputedStyle(
        document.querySelector('[data-token-foreground]')!
      ).color
      const mutedColor = getComputedStyle(
        document.querySelector('[data-token-muted]')!
      ).color
      const surfaceSecondaryColor = getComputedStyle(
        document.querySelector('[data-token-surface-secondary]')!
      ).backgroundColor
      const borderColor = getComputedStyle(
        document.querySelector('[data-token-border]')!
      ).borderTopColor

      const expectedHeadings = [
        ['h1', '32px', '1px'],
        ['h2', '24px', '1px'],
        ['h3', '20px', '0px'],
        ['h4', '16px', '0px'],
        ['h5', '16px', '0px'],
        ['h6', '16px', '0px'],
      ] as const
      for (const [tag, fontSize, borderBottomWidth] of expectedHeadings) {
        const heading = tiptapRoot.querySelector<HTMLElement>(tag)!
        const style = getComputedStyle(heading)
        expect(style.fontSize).toBe(fontSize)
        expect(style.fontWeight).toBe('600')
        expect(style.borderBottomWidth).toBe(borderBottomWidth)
        expect(style.color).toBe(tag === 'h6' ? mutedColor : foregroundColor)
      }

      const paragraphStyle = getComputedStyle(tiptapRoot.querySelector('p')!)
      expect(paragraphStyle.fontSize).toBe('16px')
      expect(paragraphStyle.lineHeight).toBe('24px')
      expect(paragraphStyle.color).toBe(foregroundColor)

      const inlineCodeStyle = getComputedStyle(
        tiptapRoot.querySelector('p code')!
      )
      expect(inlineCodeStyle.color).toBe(foregroundColor)
      expect(inlineCodeStyle.backgroundColor).toBe(surfaceSecondaryColor)
      expect(inlineCodeStyle.fontSize).toBe('14px')

      const codePre = tiptapRoot.querySelector<HTMLElement>('pre')!
      const codePreStyle = getComputedStyle(codePre)
      const codeBlockCodeStyle = getComputedStyle(codePre.querySelector('code')!)
      expect(codePreStyle.fontSize).toBe('14px')
      expect(codePreStyle.lineHeight).toBe('21px')
      expect(codePreStyle.color).toBe(foregroundColor)
      expect(codePreStyle.backgroundColor).toBe(surfaceSecondaryColor)
      expect(codeBlockCodeStyle.color).toBe(foregroundColor)

      const th = tiptapRoot.querySelector<HTMLElement>('th:not([data-tool-cell])')!
      const td = tiptapRoot.querySelector<HTMLElement>('td:not([data-tool-cell])')!
      const tdP = td.querySelector<HTMLElement>('p')!
      const thStyle = getComputedStyle(th)
      const tdStyle = getComputedStyle(td)
      expect(thStyle.fontWeight).toBe('600')
      expect(thStyle.backgroundColor).toBe(surfaceSecondaryColor)
      expect(thStyle.paddingInlineStart).toBe('12px')
      expect(thStyle.borderTopWidth).toBe('1px')
      expect(thStyle.borderTopColor).toBe(borderColor)
      expect(tdStyle.paddingInlineStart).toBe('12px')
      expect(tdStyle.borderTopWidth).toBe('1px')
      expect(tdStyle.borderTopColor).toBe(borderColor)
      expect(getComputedStyle(tdP).marginBottom).toBe('0px')

      expect(readTypographyParitySnapshot(tiptapRoot)).toEqual(mdxTypography)
    } finally {
      await tiptapScreen.unmount()
      consoleError.mockRestore()
    }
  })

  it.each([
    { rootClass: 'drive-mdxeditor-content' },
    { rootClass: 'drive-tiptap-content' },
  ] as const)(
    'wins over $rootClass styles injected after the project stylesheet',
    ({ rootClass }) => {
      const root = renderSyntheticEditorFixture(rootClass)
      const before = snapshotStyles(root)
      lateVendorStyle = document.createElement('style')
      lateVendorStyle.textContent = `
        .${rootClass} h1 { color: var(--danger); font-size: 2.625rem; font-weight: 400; }
        .${rootClass} code { color: var(--danger); font-size: 2rem; }
      `
      document.head.append(lateVendorStyle)

      expect(snapshotStyles(root)).toEqual(before)
    }
  )

  it.each([
    { rootClass: 'drive-mdxeditor-content' },
    { rootClass: 'drive-tiptap-content' },
  ] as const)(
    'does not apply document-cell styling to $rootClass table controls',
    ({ rootClass }) => {
      const root = renderSyntheticEditorFixture(rootClass)
      const contentCell = root.querySelector<HTMLElement>(
        'td:not([data-tool-cell])'
      )!
      const toolCell = root.querySelector<HTMLElement>('td[data-tool-cell]')!

      expect(getComputedStyle(contentCell).paddingInlineStart).toBe('12px')
      expect(getComputedStyle(toolCell).paddingInlineStart).not.toBe('12px')
    }
  )
})

function renderSyntheticEditorFixture(
  rootClass = 'drive-mdxeditor-content'
): HTMLElement {
  host = document.createElement('main')
  host.innerHTML = `<section class="${rootClass}">
    <h1>Heading 1</h1>
    <p>Paragraph with <code>inline code</code>.</p>
    <table><tbody><tr><th>Heading</th><td>Value</td><td data-tool-cell="true">Tools</td></tr></tbody></table>
  </section>`
  document.body.append(host)
  return host.querySelector(`.${rootClass}`)!
}

function readTypographyParitySnapshot(root: HTMLElement) {
  return [
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'p',
    'p code',
    'th:not([data-tool-cell])',
    'td:not([data-tool-cell])',
  ].map((selector) => {
    const styles = getComputedStyle(root.querySelector(selector)!)
    return {
      selector,
      color: styles.color,
      backgroundColor: styles.backgroundColor,
      fontSize: styles.fontSize,
      fontWeight: styles.fontWeight,
      lineHeight: styles.lineHeight,
      paddingInlineStart: styles.paddingInlineStart,
    }
  })
}

function snapshotStyles(root: HTMLElement): readonly string[] {
  return ['h1', 'code'].flatMap((selector) => {
    const styles = getComputedStyle(root.querySelector(selector)!)
    return [styles.color, styles.fontSize, styles.fontWeight]
  })
}

const MARKDOWN = [
  '# Heading 1',
  '## Heading 2',
  '### Heading 3',
  '#### Heading 4',
  '##### Heading 5',
  '###### Heading 6',
  '',
  'Paragraph with `inline code`.',
  '',
  '| Heading | Value |',
  '| --- | --- |',
  '| Cell A | Cell B |',
  '',
  '```ts',
  'const answer = 42',
  '```',
].join('\n')

function current(): DriveBrowserItemDto {
  return {
    id: 'file',
    name: 'notes.md',
    type: 'file',
    size: '12',
    mimeType: 'text/markdown',
    updatedAt: '2026-09-08T00:00:00.000Z',
    previewKind: 'markdown',
    browserUrl: '/console/drive/items/file',
    downloadUrl: '/api/drive/items/file/content',
  }
}

function preview(): DriveBrowserPreviewDto {
  return {
    kind: 'markdown',
    text: MARKDOWN,
    html: '<h1>Heading 1</h1>',
    outline: [],
    truncated: false,
    imageUrl: null,
    visitUrl: null,
    relativeImages: [],
  }
}

function editable(): DriveBrowserEditDto {
  return {
    canEdit: true,
    editorKind: 'text',
    currentVersionId: 'version-1',
    reason: null,
  }
}

function editContext(): NonNullable<
  ComponentProps<typeof DriveMDXeditorRenderer>['editContext']
> {
  return {
    reload: vi.fn(async () => ({}) as never),
    reloading: false,
    saveText: vi.fn(async () => ({}) as never),
    savingText: false,
  }
}
