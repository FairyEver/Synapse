import {
  DRIVE_DOCUMENT_IMAGE_MAX_BYTES,
  DRIVE_DOCUMENT_IMAGE_MAX_SIZE_LABEL,
  DRIVE_PUBLIC_ASSET_IMAGE_MIME_BY_EXTENSION,
} from '@synapse/shared'
import {
  DOMParser as ProseMirrorDOMParser,
  Fragment,
  Slice,
  type Node as ProseMirrorNode,
  type Schema,
} from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorProps, EditorView } from '@tiptap/pm/view'
import {
  driveDocumentImageAltText,
  driveDocumentImageValidationError,
} from '../drive-document-image-upload'
import { parsePastedMarkdownFragment } from './tiptap-markdown-codec'

export const DRIVE_PENDING_IMAGE_UPLOAD_PREFIX = 'urn:drive-image-upload:'
const IGNORED_WRAPPER_METADATA_TAGS = new Set([
  'BASE',
  'LINK',
  'META',
  'NOSCRIPT',
  'SCRIPT',
  'STYLE',
  'TITLE',
])
const HARMLESS_SINGLE_IMAGE_CONTAINERS = new Set([
  'DIV',
  'FIGURE',
  'P',
  'PICTURE',
  'SPAN',
])
const DANGEROUS_PASTE_ELEMENTS_SELECTOR =
  'script, style, iframe, object, embed, noscript, template'
const DATA_URI_HEADER_RE = /^data:([^;,]+)((?:;[^;,=]+=[^;,]+)*)(;base64)?$/iu

const EXTENSION_BY_MIME = new Map<string, string>(
  Object.entries(DRIVE_PUBLIC_ASSET_IMAGE_MIME_BY_EXTENSION).map(
    ([ext, mime]) => [mime, ext],
  ),
)

export type DriveTipTapPastePlaceholderSettlement =
  | {
      readonly kind: 'resolved'
      readonly placeholderSrc: string
      readonly url: string
    }
  | {
      readonly kind: 'rejected'
      readonly placeholderSrc: string
    }

export type DriveTipTapPasteHandlerDeps = {
  readonly canEdit: () => boolean
  readonly uploadImage: (file: File) => Promise<string>
  readonly onError: (message: string) => void
  readonly getUploadSession?: () => unknown
  readonly onPlaceholderImageSettled?: (
    settlement: DriveTipTapPastePlaceholderSettlement,
  ) => void
  readonly isSourceMode?: () => boolean
  readonly onSourceModeImageUploaded?: (input: {
    readonly alt: string
    readonly url: string
  }) => void
  readonly getMarkdownDraft?: () => string
}

type PendingDataImage = {
  readonly placeholderSrc: string
  readonly file: File
}

let pendingTokenCounter = 0

function createPendingImageSrc(): string {
  pendingTokenCounter += 1
  return `${DRIVE_PENDING_IMAGE_UPLOAD_PREFIX}${Date.now()}-${pendingTokenCounter}`
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * Appends a Markdown image block cleanly to an existing draft, escaping brackets
 * and backslashes in alt text once without disturbing leading indentation.
 */
export function appendMarkdownImage(
  markdown: string,
  alt: string,
  url: string,
): string {
  const escapedAlt = alt.replace(/[\\[\]]/gu, '\\$&')
  const imageMarkdown = `![${escapedAlt}](${url})`
  const trimmedEnd = markdown.replace(/\n+$/u, '')
  return trimmedEnd.trim().length > 0
    ? `${trimmedEnd}\n\n${imageMarkdown}`
    : imageMarkdown
}

/**
 * Removes any Markdown or HTML image referencing a rejected temporary upload token
 * from a Markdown draft string, localized to the token and its immediately adjacent
 * blank line so unrelated paragraphs and fenced code blocks keep exact spacing.
 */
export function removePlaceholderTokenFromMarkdown(
  markdown: string,
  placeholderSrc: string,
): string {
  const escaped = escapeRegExp(placeholderSrc)
  const tokenRe = new RegExp(
    `!\\[(?:\\\\.|[^\\]\\\\\\r\\n])*\\]\\((?:<${escaped}>|${escaped})(?:\\s+(?:"[^"\\r\\n]*"|'[^'\\r\\n]*'))?\\)|<img\\b[^>]*\\bsrc\\s*=\\s*(?:"${escaped}"|'${escaped}')[^>]*\\/?>`,
    'giu',
  )

  let result = markdown
  for (;;) {
    tokenRe.lastIndex = 0
    const match = tokenRe.exec(result)
    if (!match) break
    const start = match.index
    const end = start + match[0].length

    const prevNewlineIdx = result.lastIndexOf('\n', start - 1)
    const lineStart = prevNewlineIdx === -1 ? 0 : prevNewlineIdx + 1
    const nextNewlineIdx = result.indexOf('\n', end)
    const lineEnd =
      nextNewlineIdx === -1
        ? result.length
        : nextNewlineIdx > end && result[nextNewlineIdx - 1] === '\r'
          ? nextNewlineIdx - 1
          : nextNewlineIdx

    const beforeOnLine = result.slice(lineStart, start)
    const afterOnLine = result.slice(end, lineEnd)
    if (beforeOnLine.trim().length > 0 || afterOnLine.trim().length > 0) {
      result = result.slice(0, start) + result.slice(end)
      continue
    }

    const lineBreakAfter =
      nextNewlineIdx === -1 ? '' : result.slice(lineEnd, nextNewlineIdx + 1)
    const afterLineStart = lineEnd + lineBreakAfter.length
    const beforeLineStart = result.slice(0, lineStart)

    if (afterLineStart === result.length) {
      if (lineStart === 0) {
        result = ''
        continue
      }
      const blankBeforeMatch = /(\r?\n)([ \t]*\r?\n)$/u.exec(beforeLineStart)
      if (lineBreakAfter.length > 0) {
        if (blankBeforeMatch && blankBeforeMatch.index > 0) {
          result = result.slice(
            0,
            blankBeforeMatch.index + blankBeforeMatch[1].length,
          )
          continue
        }
        result = beforeLineStart
        continue
      }
      if (blankBeforeMatch && blankBeforeMatch.index > 0) {
        result = result.slice(0, blankBeforeMatch.index)
        continue
      }
      const prevBreakMatch = /\r?\n$/u.exec(beforeLineStart)
      result = prevBreakMatch
        ? beforeLineStart.slice(0, prevBreakMatch.index)
        : beforeLineStart
      continue
    }

    const trailingBlankMatch = /^[ \t]*\r?\n/u.exec(result.slice(afterLineStart))
    const hasBlankBefore =
      lineStart === 0 || /(\r?\n)[ \t]*\r?\n$/u.test(beforeLineStart)
    const removeTo =
      trailingBlankMatch && hasBlankBefore
        ? afterLineStart + trailingBlankMatch[0].length
        : afterLineStart

    result = result.slice(0, lineStart) + result.slice(removeTo)
  }

  return result
}

function getSignificantChildren(
  parent: ParentNode,
  options?: { readonly insidePicture?: boolean },
): Element[] | null {
  const elements: Element[] = []
  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType === Node.COMMENT_NODE) continue
    if (child.nodeType === Node.TEXT_NODE) {
      if ((child.textContent ?? '').trim().length > 0) return null
      continue
    }
    if (!(child instanceof Element)) continue
    const tag = child.tagName.toUpperCase()
    if (IGNORED_WRAPPER_METADATA_TAGS.has(tag)) continue
    if (options?.insidePicture && tag === 'SOURCE') continue
    elements.push(child)
  }
  return elements
}

function isSingleImageElementTree(element: Element): boolean {
  const tag = element.tagName.toUpperCase()
  if (tag === 'IMG') return true
  if (tag === 'A' || HARMLESS_SINGLE_IMAGE_CONTAINERS.has(tag)) {
    const children = getSignificantChildren(element, {
      insidePicture: tag === 'PICTURE',
    })
    if (!children || children.length !== 1) return false
    return isSingleImageElementTree(children[0])
  }
  return false
}

function isSingleImageDocument(doc: Document): boolean {
  const children = getSignificantChildren(doc.body)
  if (!children || children.length !== 1) return false
  return isSingleImageElementTree(children[0])
}

/**
 * Checks via DOMParser whether pasted `text/html` is merely a single-image wrapper
 * (e.g. `<img>`, `<a><img></a>`, or metadata/whitespace around a single image) rather
 * than structured HTML like Excel/Feishu tables or multi-block prose.
 */
export function isPureSingleImageWrapperHtml(html: string): boolean {
  if (!html || html.trim().length === 0) return false
  const parsed = new window.DOMParser().parseFromString(html, 'text/html')
  return isSingleImageDocument(parsed)
}

function hasMeaningfulBodyContent(body: HTMLElement): boolean {
  const children = getSignificantChildren(body)
  return children === null || children.length > 0
}

function isFallbackImageFilename(name: string): boolean {
  const lastDot = name.lastIndexOf('.')
  if (lastDot < 0 || lastDot === name.length - 1) return false
  const extension = name.slice(lastDot + 1).toLowerCase()
  return Object.prototype.hasOwnProperty.call(
    DRIVE_PUBLIC_ASSET_IMAGE_MIME_BY_EXTENSION,
    extension,
  )
}

/**
 * Extracts image files from a clipboard `DataTransfer`, preferring `image/*` items and
 * falling back to `files` with image-extension MIME lookup only when `file.type` is empty.
 */
export function extractClipboardImageFiles(
  clipboardData: DataTransfer,
): readonly (File | null)[] {
  const imageItems = Array.from(clipboardData.items ?? []).filter((item) =>
    item.type.startsWith('image/'),
  )
  if (imageItems.length > 0) {
    return imageItems.map((item) => item.getAsFile())
  }
  return Array.from(clipboardData.files ?? []).filter((file) => {
    if (file.type.startsWith('image/')) return true
    if (file.type.trim().length > 0) return false
    return isFallbackImageFilename(file.name)
  })
}

export function dataImageUriToFile(
  dataUri: string,
  index: number,
): { readonly file: File } | { readonly error: string } {
  const trimmed = dataUri.trim()
  const commaIndex = trimmed.indexOf(',')
  if (commaIndex === -1) {
    return { error: '格式不支持。' }
  }
  const rawHeader = trimmed.slice(0, commaIndex)
  const payload = trimmed.slice(commaIndex + 1)
  const normalizedHeader = rawHeader.replace(/[\u0000-\u0020\u007f]+/gu, '')
  const match = DATA_URI_HEADER_RE.exec(normalizedHeader)
  if (!match) {
    return { error: '格式不支持。' }
  }
  const mimeType = match[1].trim().toLowerCase()
  const isBase64 = Boolean(match[3])
  const extension = EXTENSION_BY_MIME.get(mimeType)
  if (!extension) {
    return { error: '格式不支持。' }
  }

  let bytes: Uint8Array<ArrayBuffer>
  try {
    if (isBase64) {
      const cleaned = payload.replace(/\s+/gu, '')
      if (!cleaned) {
        return { error: '图片内容为空，请重新复制或选择图片。' }
      }
      const padding = cleaned.endsWith('==')
        ? 2
        : cleaned.endsWith('=')
          ? 1
          : 0
      const estimatedBytes = Math.floor((cleaned.length * 3) / 4) - padding
      if (estimatedBytes <= 0) {
        return { error: '图片内容为空，请重新复制或选择图片。' }
      }
      if (estimatedBytes > DRIVE_DOCUMENT_IMAGE_MAX_BYTES) {
        return {
          error: `图片超过 ${DRIVE_DOCUMENT_IMAGE_MAX_SIZE_LABEL} 限制。`,
        }
      }
      const binary = atob(cleaned)
      const buffer = new ArrayBuffer(binary.length)
      bytes = new Uint8Array(buffer)
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i)
      }
    } else {
      if (
        payload.length > DRIVE_DOCUMENT_IMAGE_MAX_BYTES * 3 ||
        (!payload.includes('%') &&
          payload.length > DRIVE_DOCUMENT_IMAGE_MAX_BYTES)
      ) {
        return {
          error: `图片超过 ${DRIVE_DOCUMENT_IMAGE_MAX_SIZE_LABEL} 限制。`,
        }
      }
      const decoded = decodeURIComponent(payload)
      const encoded = new TextEncoder().encode(decoded)
      if (encoded.byteLength === 0) {
        return { error: '图片内容为空，请重新复制或选择图片。' }
      }
      if (encoded.byteLength > DRIVE_DOCUMENT_IMAGE_MAX_BYTES) {
        return {
          error: `图片超过 ${DRIVE_DOCUMENT_IMAGE_MAX_SIZE_LABEL} 限制。`,
        }
      }
      const buffer = new ArrayBuffer(encoded.byteLength)
      bytes = new Uint8Array(buffer)
      bytes.set(encoded)
    }
  } catch {
    return { error: '图片内容为空，请重新复制或选择图片。' }
  }

  const file = new File([bytes], `pasted-image-${index + 1}.${extension}`, {
    type: mimeType,
  })
  const validationError = driveDocumentImageValidationError(file)
  if (validationError) {
    return { error: validationError }
  }
  return { file }
}

function isSelectionInCodeBlock(view: EditorView): boolean {
  const parentType = view.state.selection.$from.parent.type
  return Boolean(parentType.spec.code || parentType.name === 'codeBlock')
}

function isShiftPlainPasteEvent(view: EditorView, event: ClipboardEvent): boolean {
  const pmViewInput = (
    view as unknown as {
      readonly input?: {
        readonly shiftKey?: boolean
        readonly lastKeyCode?: number
      }
    }
  ).input
  const viewShift = Boolean(
    pmViewInput?.shiftKey && pmViewInput.lastKeyCode !== 45,
  )
  const eventShift = Boolean(
    (event as unknown as { readonly shiftKey?: boolean }).shiftKey,
  )
  return viewShift || eventShift
}

function insertPlainText(
  view: EditorView,
  plainText: string,
  inCodeBlock: boolean,
): boolean {
  const normalized = plainText.replace(/\r\n?/gu, '\n')
  if (inCodeBlock || !normalized.includes('\n')) {
    view.dispatch(
      view.state.tr
        .insertText(normalized)
        .scrollIntoView()
        .setMeta('paste', true)
        .setMeta('uiEvent', 'paste'),
    )
    return true
  }

  const { schema } = view.state
  const marks = view.state.selection.$from.marks()
  const lines = normalized.split('\n')
  const paragraphs = lines.map((line) =>
    line.length > 0
      ? schema.nodes.paragraph.create(null, schema.text(line, marks))
      : schema.nodes.paragraph.create(),
  )
  const slice = new Slice(Fragment.fromArray(paragraphs), 1, 1)
  view.dispatch(
    view.state.tr
      .replaceSelection(slice)
      .scrollIntoView()
      .setMeta('paste', true)
      .setMeta('uiEvent', 'paste'),
  )
  return true
}

function findDriveImagePosBySrc(
  doc: ProseMirrorNode,
  targetSrc: string,
): { readonly pos: number; readonly node: ProseMirrorNode } | null {
  let found: { readonly pos: number; readonly node: ProseMirrorNode } | null =
    null
  doc.descendants((node, pos) => {
    if (found) return false
    if (node.type.name === 'driveImage' && node.attrs.src === targetSrc) {
      found = { pos, node }
      return false
    }
    return true
  })
  return found
}

function updatePlaceholderImageSrc(
  view: EditorView,
  placeholderSrc: string,
  uploadedUrl: string,
): void {
  if (view.isDestroyed) return
  const match = findDriveImagePosBySrc(view.state.doc, placeholderSrc)
  if (!match) return
  const tr = view.state.tr
    .setNodeMarkup(match.pos, undefined, {
      ...match.node.attrs,
      src: uploadedUrl,
    })
    .setMeta('addToHistory', false)
  view.dispatch(tr)
}

function removePlaceholderImage(view: EditorView, placeholderSrc: string): void {
  if (view.isDestroyed) return
  const match = findDriveImagePosBySrc(view.state.doc, placeholderSrc)
  if (!match) return
  const $pos = view.state.doc.resolve(match.pos)
  const shouldRemoveEmptyParentParagraph =
    $pos.depth === 1 &&
    $pos.parent.type.name === 'paragraph' &&
    $pos.parent.childCount === 1 &&
    view.state.doc.childCount > 1

  const from = shouldRemoveEmptyParentParagraph ? $pos.before(1) : match.pos
  const to = shouldRemoveEmptyParentParagraph
    ? $pos.after(1)
    : match.pos + match.node.nodeSize
  view.dispatch(view.state.tr.delete(from, to).setMeta('addToHistory', false))
}

function insertDriveImageNode(
  view: EditorView,
  schema: Schema,
  src: string,
  alt: string,
  insertPos?: number,
): void {
  if (view.isDestroyed) return
  const imageNode = schema.nodes.driveImage.create({ src, alt })
  let tr = view.state.tr
  if (typeof insertPos === 'number') {
    const clampedPos = Math.max(0, Math.min(insertPos, view.state.doc.content.size))
    tr = tr.setSelection(TextSelection.near(tr.doc.resolve(clampedPos)))
  }
  tr = tr.replaceSelectionWith(imageNode).scrollIntoView()
  view.dispatch(tr)
}

function uploadAndInsertImageFiles(
  view: EditorView,
  files: readonly (File | null)[],
  deps: DriveTipTapPasteHandlerDeps,
  insertPos?: number,
): boolean {
  const firstValidationError =
    files
      .map((file) => driveDocumentImageValidationError(file))
      .find((message) => message !== null) ?? null
  if (firstValidationError) {
    deps.onError(firstValidationError)
    return true
  }

  const validFiles = files.filter((file): file is File => file !== null)
  if (validFiles.length === 0) return false

  const sessionAtStart = deps.getUploadSession?.()
  const isStaleSession = () =>
    deps.getUploadSession !== undefined && deps.getUploadSession() !== sessionAtStart

  void (async () => {
    let nextPos = insertPos
    for (const file of validFiles) {
      if (
        isStaleSession() ||
        !deps.canEdit() ||
        (view.isDestroyed && !deps.onSourceModeImageUploaded)
      ) {
        return
      }
      try {
        const url = await deps.uploadImage(file)
        if (isStaleSession() || !deps.canEdit()) return
        const alt = driveDocumentImageAltText(file.name)
        if (
          deps.isSourceMode?.() ||
          (view.isDestroyed && deps.onSourceModeImageUploaded)
        ) {
          deps.onSourceModeImageUploaded?.({ alt, url })
          continue
        }
        if (view.isDestroyed) return
        insertDriveImageNode(
          view,
          view.state.schema,
          url,
          alt,
          nextPos,
        )
        nextPos = undefined
      } catch (error) {
        if (isStaleSession()) return
        if (
          view.isDestroyed &&
          !deps.isSourceMode?.() &&
          !deps.onSourceModeImageUploaded
        ) {
          return
        }
        deps.onError(error instanceof Error ? error.message : '图片上传失败。')
        return
      }
    }
  })()

  return true
}

const UNSAFE_HTML_IMAGE_SCHEME_RE = /^(?:javascript:|vbscript:|data:text\/)/iu

function normalizeSchemeSrc(rawSrc: string): string {
  return rawSrc.trim().replace(/[\u0000-\u0020]+/gu, '')
}

function pasteStructuredHtmlWithImages(
  view: EditorView,
  parsedHtml: Document,
  deps: DriveTipTapPasteHandlerDeps,
): boolean {
  parsedHtml.body
    .querySelectorAll(DANGEROUS_PASTE_ELEMENTS_SELECTOR)
    .forEach((node) => node.remove())

  const pendingUploads: PendingDataImage[] = []
  let firstError: string | null = null
  let imageIndex = 0

  for (const img of Array.from(parsedHtml.body.querySelectorAll('img'))) {
    const rawSrc = (img.getAttribute('src') ?? '').trim()
    const normalizedScheme = normalizeSchemeSrc(rawSrc)
    if (/^blob:/iu.test(normalizedScheme)) {
      firstError ??= '不支持直接粘贴本地 blob 图片，请重新复制图片或通过上传插入。'
      img.remove()
      continue
    }
    if (UNSAFE_HTML_IMAGE_SCHEME_RE.test(normalizedScheme)) {
      img.remove()
      continue
    }
    if (!/^data:/iu.test(normalizedScheme)) continue
    const converted = dataImageUriToFile(rawSrc, imageIndex++)
    if ('error' in converted) {
      firstError ??= converted.error
      img.remove()
      continue
    }
    const placeholderSrc = createPendingImageSrc()
    img.setAttribute('src', placeholderSrc)
    pendingUploads.push({ placeholderSrc, file: converted.file })
  }

  const pmParser = ProseMirrorDOMParser.fromSchema(view.state.schema)
  const parsedSlice = pmParser.parseSlice(parsedHtml.body, {
    context: view.state.selection.$from,
  })

  if (parsedSlice.size > 0) {
    view.dispatch(
      view.state.tr
        .replaceSelection(parsedSlice)
        .scrollIntoView()
        .setMeta('paste', true)
        .setMeta('uiEvent', 'paste'),
    )
  }

  const sessionAtStart = deps.getUploadSession?.()
  const isStaleSession = () =>
    deps.getUploadSession !== undefined && deps.getUploadSession() !== sessionAtStart

  for (const pending of pendingUploads) {
    void deps
      .uploadImage(pending.file)
      .then((uploadedUrl) => {
        if (isStaleSession() || !deps.canEdit()) return
        if (!view.isDestroyed) {
          updatePlaceholderImageSrc(view, pending.placeholderSrc, uploadedUrl)
        }
        deps.onPlaceholderImageSettled?.({
          kind: 'resolved',
          placeholderSrc: pending.placeholderSrc,
          url: uploadedUrl,
        })
      })
      .catch((error: unknown) => {
        if (isStaleSession()) return
        const inRichDoc =
          !view.isDestroyed &&
          findDriveImagePosBySrc(view.state.doc, pending.placeholderSrc) !== null
        const inDraft = deps.getMarkdownDraft
          ? deps.getMarkdownDraft().includes(pending.placeholderSrc)
          : inRichDoc
        const placeholderExisted =
          deps.isSourceMode?.() || view.isDestroyed ? inDraft : inRichDoc
        if (inRichDoc) {
          removePlaceholderImage(view, pending.placeholderSrc)
        }
        deps.onPlaceholderImageSettled?.({
          kind: 'rejected',
          placeholderSrc: pending.placeholderSrc,
        })
        if (placeholderExisted) {
          deps.onError(error instanceof Error ? error.message : '图片上传失败。')
        }
      })
  }

  // Report mixed-paste validation errors after starting valid uploads so synchronous
  // `onError(null)` inside `uploadDocumentImage` does not wipe `firstError`.
  if (firstError) {
    deps.onError(firstError)
  }

  return true
}

/**
 * Builds the ProseMirror `handlePaste` hook for Drive TipTap editors:
 * - Preserves literal text in code blocks and Shift+Paste
 * - Arbitrates single-image wrapper HTML vs structured HTML vs image/* payloads
 * - Extracts and uploads embedded `data:image/*` from HTML without leaving `data:`/`blob:` URLs
 * - Parses plain-text Markdown fragments into structured ProseMirror slices
 */
export function createDriveTipTapPasteHandler(
  deps: DriveTipTapPasteHandlerDeps,
): NonNullable<EditorProps['handlePaste']> {
  return (view, event, slice) => {
    if (!deps.canEdit() || !view.editable) {
      return true
    }

    const clipboardData = event.clipboardData
    if (!clipboardData) {
      return false
    }

    const plainText =
      clipboardData.getData('text/plain') ||
      clipboardData.getData('Text') ||
      ''
    const html = clipboardData.getData('text/html') ?? ''
    const inCodeBlock = isSelectionInCodeBlock(view)
    const isShiftPlain = isShiftPlainPasteEvent(view, event)

    if ((inCodeBlock || isShiftPlain) && plainText.length > 0) {
      return insertPlainText(view, plainText, inCodeBlock)
    }

    const imageFiles = extractClipboardImageFiles(clipboardData)
    const hasHtml = html.trim().length > 0

    if (hasHtml) {
      if (
        imageFiles.length === 0 &&
        slice.size > 0 &&
        !/<img\b/iu.test(html)
      ) {
        return false
      }
      const parsedDoc = new window.DOMParser().parseFromString(html, 'text/html')
      const bodyHasContent = hasMeaningfulBodyContent(parsedDoc.body)
      const isSingleImageHtml = isSingleImageDocument(parsedDoc)

      if ((isSingleImageHtml || !bodyHasContent) && imageFiles.length > 0) {
        return uploadAndInsertImageFiles(view, imageFiles, deps)
      }

      if (bodyHasContent) {
        const containsDataOrBlobImages = Array.from(
          parsedDoc.body.querySelectorAll('img'),
        ).some((img) =>
          /^(?:data|blob):/iu.test(normalizeSchemeSrc(img.getAttribute('src') ?? '')),
        )

        if (containsDataOrBlobImages) {
          return pasteStructuredHtmlWithImages(view, parsedDoc, deps)
        }

        // Preserve internal ProseMirror slice metadata when already parsed by ProseMirror
        if (parsedDoc.body.querySelector('[data-pm-slice]') && slice.size > 0) {
          return false
        }

        if (slice.size > 0) {
          return false
        }

        return pasteStructuredHtmlWithImages(view, parsedDoc, deps)
      }
    }

    if (imageFiles.length > 0) {
      return uploadAndInsertImageFiles(view, imageFiles, deps)
    }

    if (plainText.length > 0) {
      const markdownSlice = parsePastedMarkdownFragment(
        plainText,
        view.state.schema,
      )
      if (markdownSlice) {
        view.dispatch(
          view.state.tr
            .replaceSelection(markdownSlice)
            .scrollIntoView()
            .setMeta('paste', true)
            .setMeta('uiEvent', 'paste'),
        )
        return true
      }
    }

    return false
  }
}

/**
 * Builds the ProseMirror `handleDrop` hook for uploading dropped image files
 * through the Drive document image host while leaving internal node moves untouched.
 */
export function createDriveTipTapDropHandler(
  deps: DriveTipTapPasteHandlerDeps,
): NonNullable<EditorProps['handleDrop']> {
  return (view, event, _slice, moved) => {
    if (moved) return false
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (files.length === 0) return false
    if (!deps.canEdit() || !view.editable) return true

    let dropPos: number | undefined
    try {
      dropPos = view.posAtCoords({
        left: event.clientX,
        top: event.clientY,
      })?.pos
    } catch {
      dropPos = undefined
    }
    return uploadAndInsertImageFiles(view, files, deps, dropPos)
  }
}
