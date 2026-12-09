import type { DriveBrowserSnapshotDto } from '@synapse/shared'

export type DriveRendererId = 'tiptap' | 'mdxeditor' | 'markdown' | 'code' | 'image' | 'iframe' | 'download'
export type DriveRendererContainer = 'reading' | 'media' | 'full'

export type DriveRendererOption = {
  readonly id: DriveRendererId
  readonly label: string
  readonly container: DriveRendererContainer
  readonly disabledReason?: string
}

const RENDERERS: Record<DriveRendererId, DriveRendererOption> = {
  tiptap: { id: 'tiptap', label: 'TipTap', container: 'full' },
  mdxeditor: { id: 'mdxeditor', label: 'MDXeditor', container: 'full' },
  markdown: { id: 'markdown', label: '预览', container: 'reading' },
  code: { id: 'code', label: '代码', container: 'full' },
  image: { id: 'image', label: '图片', container: 'media' },
  iframe: { id: 'iframe', label: '网页', container: 'full' },
  download: { id: 'download', label: '下载', container: 'reading' },
}

export function getDriveRendererOptions(snapshot: DriveBrowserSnapshotDto): readonly DriveRendererOption[] {
  if (snapshot.current.type === 'folder') return []
  const preview = snapshot.preview
  if (!preview || preview.kind === 'download-only') return [RENDERERS.download]
  if (preview.kind === 'markdown') {
    if (!/\.mdx$/iu.test(snapshot.current.name)) {
      return [
        RENDERERS.markdown,
        driveTipTapRendererOption(snapshot),
        driveMdxEditorRendererOption(snapshot),
        RENDERERS.code,
      ]
    }
    return [
      RENDERERS.markdown,
      driveMdxEditorRendererOption(snapshot),
      RENDERERS.code,
    ]
  }
  if (preview.kind === 'image') return [RENDERERS.image]
  if (preview.kind === 'html-source') {
    return preview.visitUrl
      ? [RENDERERS.iframe, RENDERERS.code]
      : [RENDERERS.code]
  }
  return [RENDERERS.code]
}

export function selectDefaultDriveRenderer(snapshot: DriveBrowserSnapshotDto): DriveRendererOption | null {
  return firstEnabledDriveRendererOption(getDriveRendererOptions(snapshot))
}

export function findDriveRendererOption(
  snapshot: DriveBrowserSnapshotDto,
  rendererId: DriveRendererId | null
): DriveRendererOption | null {
  const options = getDriveRendererOptions(snapshot)
  const fallback = firstEnabledDriveRendererOption(options)
  if (!rendererId) return fallback
  const selected = options.find((option) => option.id === rendererId)
  if (selected && !selected.disabledReason) return selected
  return fallback
}

function firstEnabledDriveRendererOption(options: readonly DriveRendererOption[]): DriveRendererOption | null {
  return options.find((option) => !option.disabledReason) ?? null
}

function driveTipTapRendererOption(snapshot: DriveBrowserSnapshotDto): DriveRendererOption {
  return canRenderDriveRichTextEditor(snapshot)
    ? RENDERERS.tiptap
    : { ...RENDERERS.tiptap, disabledReason: '超过富文本限制' }
}

function driveMdxEditorRendererOption(snapshot: DriveBrowserSnapshotDto): DriveRendererOption {
  const disabledReason = !canRenderDriveRichTextEditor(snapshot)
    ? '超过富文本限制'
    : canUseDriveMdxEditor()
      ? undefined
      : '当前浏览器不支持'
  return disabledReason ? { ...RENDERERS.mdxeditor, disabledReason } : RENDERERS.mdxeditor
}

function canRenderDriveRichTextEditor(snapshot: DriveBrowserSnapshotDto): boolean {
  const preview = snapshot.preview
  return Boolean(preview && preview.kind === 'markdown' && !preview.truncated && preview.text !== null)
}

function canUseDriveMdxEditor(): boolean {
  return typeof globalThis.structuredClone === 'function'
    && typeof Reflect.get(String.prototype, 'replaceAll') === 'function'
}
