import { useEffect, useState } from 'react'
import type { Transaction } from '@tiptap/pm/state'
import { NodeViewWrapper, type Editor, type NodeViewProps } from '@tiptap/react'
import { ImageOff } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useDriveTipTapEditorContext } from './tiptap-editor-context'
import {
  parseDriveImageCrossOrigin,
  parseDriveImageDecoding,
  parseDriveImageFetchPriority,
  parseDriveImageLoading,
  parseDriveImageReferrerPolicy,
} from './tiptap-schema-extensions'

const UNSAFE_IMAGE_SCHEME_RE = /^(?:javascript|vbscript|data|blob):/iu
const UNSAFE_RESOLVED_PREVIEW_SCHEME_RE = /^(?:javascript|vbscript|blob|data:(?!image\/))/iu
const URI_SCHEME_RE = /^[a-z][a-z\d+.-]*:/iu

const normalizedRelativeUrlIndexCache = new WeakMap<
  ReadonlyMap<string, string | null>,
  ReadonlyMap<string, string | null>
>()

function isRelativeImageSrc(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed || trimmed.startsWith('/') || trimmed.startsWith('#') || trimmed.startsWith('//')) {
    return false
  }
  return !URI_SCHEME_RE.test(trimmed)
}

function buildNormalizedRelativeImageKey(source: string): string {
  const trimmed = source.trim()
  const queryIndex = trimmed.indexOf('?')
  const fragmentIndex = trimmed.indexOf('#')
  const suffixStart =
    queryIndex < 0
      ? fragmentIndex
      : fragmentIndex < 0
        ? queryIndex
        : Math.min(queryIndex, fragmentIndex)
  const rawPath = suffixStart < 0 ? trimmed : trimmed.slice(0, suffixStart)
  const suffix = suffixStart < 0 ? '' : trimmed.slice(suffixStart)
  const isWindowsBackslash =
    rawPath.startsWith('.\\') || rawPath.startsWith('..\\') || /%5c/iu.test(rawPath)
  const normalizedPath = isWindowsBackslash
    ? rawPath.replace(/%5c/giu, '\\').replaceAll('\\', '/')
    : rawPath
  try {
    const segments = normalizedPath
      .split('/')
      .map((segment) => decodeURIComponent(segment).normalize('NFC'))
    return JSON.stringify([isWindowsBackslash ? 'windows' : 'portable', segments, suffix])
  } catch {
    return trimmed
  }
}

function getNormalizedRelativeUrlIndex(
  previewUrls: ReadonlyMap<string, string | null>,
): ReadonlyMap<string, string | null> {
  let cached = normalizedRelativeUrlIndexCache.get(previewUrls)
  if (!cached) {
    const index = new Map<string, string | null>()
    for (const [src, resolvedUrl] of previewUrls) {
      const key = buildNormalizedRelativeImageKey(src)
      if (!index.has(key)) {
        index.set(key, resolvedUrl)
      }
    }
    cached = index
    normalizedRelativeUrlIndexCache.set(previewUrls, cached)
  }
  return cached
}

function lookupRelativeImagePreviewUrl(
  previewUrls: ReadonlyMap<string, string | null>,
  authoredSrc: string,
): { readonly found: boolean; readonly url: string | null } {
  if (previewUrls.has(authoredSrc)) {
    return { found: true, url: previewUrls.get(authoredSrc) ?? null }
  }
  if (previewUrls.size === 0 || !isRelativeImageSrc(authoredSrc)) {
    return { found: false, url: null }
  }
  const key = buildNormalizedRelativeImageKey(authoredSrc)
  const index = getNormalizedRelativeUrlIndex(previewUrls)
  if (index.has(key)) {
    return { found: true, url: index.get(key) ?? null }
  }
  return { found: false, url: null }
}

function sanitizeAuthoredImageSrc(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed) return ''
  const normalized = trimmed.replace(/[\u0000-\u0020]+/gu, '')
  if (UNSAFE_IMAGE_SCHEME_RE.test(normalized)) return ''
  return trimmed
}

function sanitizeResolvedPreviewSrc(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed) return ''
  const normalized = trimmed.replace(/[\u0000-\u0020]+/gu, '')
  if (UNSAFE_RESOLVED_PREVIEW_SCHEME_RE.test(normalized)) return ''
  return trimmed
}

function resolveImageDimension(value: unknown): number | string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim()
  }
  return undefined
}

function isStandaloneImageParagraph(
  editor: Editor,
  getPos: () => number | undefined,
): boolean {
  try {
    const pos = getPos()
    if (typeof pos !== 'number' || pos < 0 || pos > editor.state.doc.content.size) {
      return false
    }
    const $pos = editor.state.doc.resolve(pos)
    return $pos.parent.type.name === 'paragraph' && $pos.parent.childCount === 1
  } catch {
    return false
  }
}

/**
 * Custom TipTap NodeView for images that resolves relative preview URLs strictly at display time
 * without mutating persisted relative paths or emitting empty title attributes.
 */
export function DriveImageView({ editor, getPos, node, selected }: NodeViewProps) {
  const { relativeImagePreviewUrls } = useDriveTipTapEditorContext()
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const [standalone, setStandalone] = useState(() =>
    isStandaloneImageParagraph(editor, getPos),
  )

  useEffect(() => {
    const syncStandalone = () => {
      const next = isStandaloneImageParagraph(editor, getPos)
      setStandalone((current) => (current === next ? current : next))
    }
    const handleTransaction = ({ transaction }: { readonly transaction: Transaction }) => {
      if (!transaction.docChanged) return
      syncStandalone()
    }
    syncStandalone()
    editor.on('transaction', handleTransaction)
    return () => {
      editor.off('transaction', handleTransaction)
    }
  }, [editor, getPos])

  const authoredSrc = typeof node.attrs.src === 'string' ? node.attrs.src : ''
  const safeAuthoredSrc = sanitizeAuthoredImageSrc(authoredSrc)
  const relativeLookup = safeAuthoredSrc
    ? lookupRelativeImagePreviewUrl(relativeImagePreviewUrls, authoredSrc)
    : { found: false, url: null }
  const displaySrc = safeAuthoredSrc
    ? relativeLookup.found
      ? sanitizeResolvedPreviewSrc(relativeLookup.url ?? '')
      : safeAuthoredSrc
    : ''

  const alt = typeof node.attrs.alt === 'string' ? node.attrs.alt : ''
  const title =
    typeof node.attrs.title === 'string' && node.attrs.title.length > 0
      ? node.attrs.title
      : undefined
  const width = resolveImageDimension(node.attrs.width)
  const height = resolveImageDimension(node.attrs.height)
  const loading = parseDriveImageLoading(node.attrs.loading)
  const decoding = parseDriveImageDecoding(node.attrs.decoding)
  const fetchPriority = parseDriveImageFetchPriority(node.attrs.fetchPriority)
  const referrerPolicy = parseDriveImageReferrerPolicy(node.attrs.referrerPolicy)
  const crossOrigin = parseDriveImageCrossOrigin(node.attrs.crossOrigin)

  const hasLoadError = displaySrc.length === 0 || failedSrc === displaySrc

  return (
    <NodeViewWrapper
      as="span"
      data-drive-image-wrapper="true"
      data-standalone={standalone ? 'true' : undefined}
      data-selected={selected ? 'true' : undefined}
      className={cn(
        'inline-block max-w-full align-middle',
        standalone && 'mx-auto block w-fit',
        selected && 'rounded-md ring-2 ring-accent ring-offset-2',
      )}
    >
      {displaySrc.length > 0 ? (
        <img
          src={displaySrc}
          alt={alt}
          {...(title ? { title } : {})}
          {...(width !== undefined ? { width } : {})}
          {...(height !== undefined ? { height } : {})}
          {...(loading ? { loading } : {})}
          {...(decoding ? { decoding } : {})}
          {...(fetchPriority ? { fetchPriority } : {})}
          {...(referrerPolicy ? { referrerPolicy } : {})}
          {...(crossOrigin ? { crossOrigin } : {})}
          hidden={hasLoadError || undefined}
          aria-hidden={hasLoadError ? 'true' : undefined}
          draggable={false}
          onLoad={() => setFailedSrc(null)}
          onError={() => setFailedSrc(displaySrc)}
          className="mx-auto block h-auto max-h-[min(70vh,48rem)] max-w-full rounded-sm object-contain"
        />
      ) : null}

      {hasLoadError ? (
        <span
          data-drive-markdown-image-fallback="true"
          data-drive-markdown-comment-excluded="true"
          data-drive-markdown-image-alt={alt}
          data-drive-image-src={authoredSrc}
          {...(title ? { 'data-drive-image-title': title } : {})}
          role="img"
          aria-label={alt.trim() ? `${alt.trim()}，图片无法显示` : '图片无法显示'}
          className="inline-flex min-h-16 max-w-full select-none items-center gap-3 rounded-lg border border-border bg-surface-secondary/40 px-4 py-3 align-middle text-foreground"
        >
          <ImageOff aria-hidden className="size-5 shrink-0 text-muted" />
          <span aria-hidden className="min-w-0">
            {alt.trim() ? (
              <span className="block truncate text-sm font-medium">{alt.trim()}</span>
            ) : null}
            <span className="block text-xs text-muted">图片无法显示</span>
          </span>
        </span>
      ) : null}
    </NodeViewWrapper>
  )
}
