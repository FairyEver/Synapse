import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DriveBrowserSnapshotDto } from '@synapse/shared'
import { getDriveRendererOptions, selectDefaultDriveRenderer } from './drive-renderer-registry'

describe('Drive renderer registration', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('offers TipTap and MDXeditor in parallel for pure Markdown without changing the default renderer', () => {
    for (const name of ['notes.md', 'notes.markdown']) {
      const options = getDriveRendererOptions(snapshot({ name, mimeType: 'text/markdown' }))

      expect(options.map((option) => option.id)).toEqual(['markdown', 'tiptap', 'mdxeditor', 'code'])
      expect(options.map((option) => option.label)).toEqual(['预览', 'TipTap', 'MDXeditor', '代码'])
      expect(selectDefaultDriveRenderer(snapshot({ name }))?.id).toBe('markdown')
    }
  })

  it('keeps .mdx routed to preview, MDXeditor, and code without TipTap', () => {
    const options = getDriveRendererOptions(snapshot({ name: 'guide.mdx', mimeType: 'text/mdx' }))

    expect(options.map((option) => option.id)).toEqual(['markdown', 'mdxeditor', 'code'])
    expect(options.map((option) => option.label)).toEqual(['预览', 'MDXeditor', '代码'])
    expect(selectDefaultDriveRenderer(snapshot({ name: 'guide.mdx', mimeType: 'text/mdx' }))?.id).toBe('markdown')
  })

  it('disables both rich-text editors when the Markdown preview is truncated', () => {
    const options = getDriveRendererOptions(snapshot({ truncated: true }))
    const tiptap = options.find((option) => option.id === 'tiptap')
    const mdxeditor = options.find((option) => option.id === 'mdxeditor')

    expect(tiptap?.disabledReason).toBe('超过富文本限制')
    expect(mdxeditor?.disabledReason).toBe('超过富文本限制')
  })

  it('disables MDXeditor when the browser lacks structured cloning while keeping TipTap available', () => {
    vi.stubGlobal('structuredClone', undefined)

    const options = getDriveRendererOptions(snapshot())
    const tiptap = options.find((option) => option.id === 'tiptap')
    const mdxeditor = options.find((option) => option.id === 'mdxeditor')

    expect(tiptap?.disabledReason).toBeUndefined()
    expect(mdxeditor?.disabledReason).toBe('当前浏览器不支持')
    expect(selectDefaultDriveRenderer(snapshot())?.id).toBe('markdown')
  })
})

type SnapshotOverrides = {
  readonly name?: string
  readonly mimeType?: string | null
  readonly truncated?: boolean
}

function snapshot(overrides: SnapshotOverrides = {}): DriveBrowserSnapshotDto {
  return {
    context: 'owner',
    surface: 'console',
    current: {
      id: 'file',
      name: overrides.name ?? 'notes.md',
      type: 'file',
      size: '12',
      mimeType: overrides.mimeType === undefined ? 'text/markdown' : overrides.mimeType,
      updatedAt: '2026-09-08T00:00:00.000Z',
      previewKind: 'markdown',
      browserUrl: '/console/drive/items/file',
      downloadUrl: '/api/drive/items/file/content',
    },
    breadcrumbs: [],
    preview: {
      kind: 'markdown',
      text: '# Notes',
      html: '<h1>Notes</h1>',
      outline: [],
      truncated: overrides.truncated ?? false,
      imageUrl: null,
      visitUrl: null,
      relativeImages: [],
    },
    edit: null,
    annotations: null,
    collaboration: null,
  }
}
