import type { Node as ProseMirrorNode, Slice } from '@tiptap/pm/model'
import { EditorState, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import {
  AddMarkStep,
  AddNodeMarkStep,
  Mapping,
  RemoveMarkStep,
  RemoveNodeMarkStep,
  ReplaceStep,
  type Step,
} from '@tiptap/pm/transform'
import { StarterKit } from '@tiptap/starter-kit'
import {
  Extension,
  Mark,
  Node,
  mergeAttributes,
  resolveExtensions,
  type Editor,
  type Extensions,
  type NodeViewRenderer,
} from '@tiptap/react'
import { DRIVE_HIERARCHICAL_LIST_MARKER_ATTRIBUTE } from '../drive-hierarchical-list-markers'

import { Image, type ImageOptions } from '@tiptap/extension-image'
import { Link } from '@tiptap/extension-link'
import { Placeholder } from '@tiptap/extension-placeholder'
import {
  Table,
  TableCell,
  TableHeader,
  TableRow,
  type TableCellOptions,
  type TableHeaderOptions,
} from '@tiptap/extension-table'
import { TaskItem } from '@tiptap/extension-task-item'
import { TaskList } from '@tiptap/extension-task-list'

/**
 * Replaces the editor document cleanly with a fresh ProseMirror `EditorState`
 * so authoritative replacements (reload, document switch, source sync) wipe undo/redo history
 * without firing `onUpdate`.
 */
export function replaceEditorDocWithResetHistory(
  editor: Editor,
  doc: ProseMirrorNode,
): void {
  if (editor.isDestroyed) return
  const viewState = editor.view.state
  const nextState = EditorState.create({
    doc,
    schema: viewState.schema,
    plugins: viewState.plugins,
  })
  const selectionChanged = !viewState.selection.eq(nextState.selection)
  const syntheticTr = nextState.tr
  editor.view.updateState(nextState)
  editor.emit('transaction', {
    editor,
    transaction: syntheticTr,
    appendedTransactions: [],
  })
  if (!editor.isDestroyed && selectionChanged) {
    editor.emit('selectionUpdate', {
      editor,
      transaction: syntheticTr,
    })
  }
}

/**
 * Original Markdown block metadata attached to top-level ProseMirror blocks
 * for unchanged-block byte-identical serialization.
 */
export type DriveSourceMeta = {
  readonly id: string
  readonly sourceSlice: string
  readonly leadingSeparator: string
  readonly initialFingerprint: string
}

/** Allowed kinds for unmodeled block-level Markdown passthrough nodes. */
export type RawMarkdownBlockKind = 'frontmatter' | 'html' | 'footnote-definition' | 'definition' | 'markdown'

/** Allowed kinds for unmodeled inline Markdown passthrough nodes. */
export type RawMarkdownInlineKind = 'html' | 'footnote-reference' | 'link-reference' | 'image-reference' | 'markdown'

/** Editor mode selector shared between document body and discussion message composers. */
export type DriveTipTapEditorMode = 'document' | 'message'

/** Optional NodeView renderers injected by the React presentation layer. */
export type DriveTipTapNodeViewFactories = {
  readonly codeBlock?: NodeViewRenderer
  readonly driveImage?: NodeViewRenderer
  readonly rawMarkdownBlock?: NodeViewRenderer
  readonly rawMarkdownInline?: NodeViewRenderer
  readonly htmlCommentBlock?: NodeViewRenderer
  readonly htmlCommentInline?: NodeViewRenderer
}

export type DriveTableTextAlign = 'left' | 'center' | 'right' | null

export type DriveImageReferenceType = 'shortcut' | 'collapsed' | 'full' | null

export type DriveImageAttributes = {
  readonly src: string
  readonly alt?: string | null
  readonly title?: string | null
  readonly width?: number | string | null
  readonly height?: number | string | null
  readonly rawHtmlTag?: string | null
  readonly referenceId?: string | null
  readonly referenceType?: DriveImageReferenceType
  readonly referenceLabel?: string | null
}

/**
 * Every top-level block node type allowed as a direct child of `doc`.
 * `__sourceMeta` is registered globally across these nodes.
 */
export const DRIVE_TOP_LEVEL_SOURCE_META_TYPES = [
  'paragraph',
  'heading',
  'blockquote',
  'bulletList',
  'orderedList',
  'taskList',
  'codeBlock',
  'horizontalRule',
  'table',
  'rawMarkdownBlock',
  'htmlCommentBlock',
] as const satisfies readonly string[]

const COMMENT_EXCLUDED_ATTR = 'data-drive-markdown-comment-excluded'
const SOURCE_META_PLUGIN_KEY = new PluginKey('driveSourceMetaAntiCloning')
const HIERARCHICAL_LIST_MARKERS_PLUGIN_KEY = new PluginKey<DecorationSet>(
  'driveHierarchicalListMarkers',
)

const RAW_MARKDOWN_BLOCK_KINDS = new Set<RawMarkdownBlockKind>([
  'frontmatter',
  'html',
  'footnote-definition',
  'definition',
  'markdown',
])

const RAW_MARKDOWN_INLINE_KINDS = new Set<RawMarkdownInlineKind>([
  'html',
  'footnote-reference',
  'link-reference',
  'image-reference',
  'markdown',
])

const UNSAFE_IMAGE_SCHEME_RE = /^(?:javascript|vbscript|data|blob):/iu
const POSITIVE_INT_DIMENSION_RE = /^[1-9]\d*$/u

function normalizeTableTextAlign(value: unknown): DriveTableTextAlign {
  if (value === 'left' || value === 'center' || value === 'right') return value
  return null
}

function parseTableTextAlignFromElement(element: HTMLElement): DriveTableTextAlign {
  const styleAlign = (element.style.textAlign || '').trim().toLowerCase()
  const attrAlign = (element.getAttribute('align') || '').trim().toLowerCase()
  return normalizeTableTextAlign(styleAlign || attrAlign)
}

/**
 * Sanitizes image `src` attributes on `driveImage`, rejecting `javascript:`, `vbscript:`,
 * `data:`, and `blob:` schemes even when obfuscated with whitespace or control characters.
 */
export function sanitizeDriveImageSrc(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  // Strip ASCII control characters and whitespace before scheme inspection to prevent obfuscated unsafe URIs.
  const normalizedSchemeCheck = trimmed.replace(/[\u0000-\u0020]+/gu, '')
  if (UNSAFE_IMAGE_SCHEME_RE.test(normalizedSchemeCheck)) return null
  return trimmed
}

/**
 * Parses a strictly positive integer image dimension from a number or numeric string,
 * rejecting `<= 0`, non-integer, or non-numeric values consistently across schema & codec.
 */
export function parsePositiveImageDimension(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!POSITIVE_INT_DIMENSION_RE.test(trimmed)) return null
    const parsed = Number.parseInt(trimmed, 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function parseImageDimensionAttr(value: string | null): number | null {
  return parsePositiveImageDimension(value)
}

function formatImageDimensionAttr(key: 'width' | 'height', value: unknown): Record<string, string> {
  const parsed = parsePositiveImageDimension(value)
  return parsed !== null ? { [key]: String(parsed) } : {}
}

function isDriveSourceMeta(value: unknown): value is DriveSourceMeta {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.id === 'string' && candidate.id.length > 0
}

function createTableCellTextAlignAttribute() {
  return {
    default: null as DriveTableTextAlign,
    parseHTML: (element: HTMLElement) => parseTableTextAlignFromElement(element),
    renderHTML: (attributes: Record<string, unknown>) => {
      const align = normalizeTableTextAlign(attributes.textAlign ?? attributes.align)
      return align ? { style: `text-align: ${align}` } : {}
    },
  }
}

function extendTableCellWithTextAlign<T extends typeof TableCell | typeof TableHeader>(extension: T) {
  return (extension as Node<TableCellOptions | TableHeaderOptions, any>).extend({
    addAttributes() {
      const parentAttributes = (this.parent?.() ?? {}) as Record<string, Record<string, unknown> | undefined>
      return {
        ...parentAttributes,
        // Keep TipTap's built-in `align` field passive so `textAlign` is the single source of truth for rendering/clearing alignment.
        align: {
          ...(parentAttributes.align ?? {}),
          default: null,
          parseHTML: () => null,
          renderHTML: () => ({}),
        },
        textAlign: createTableCellTextAlignAttribute(),
      }
    },
  })
}

const STARTER_KIT_EXTENSIONS = resolveExtensions([StarterKit])

function requireStarterKitNode(name: 'blockquote' | 'listItem' | 'codeBlock'): Node<any, any> {
  const found = STARTER_KIT_EXTENSIONS.find((extension) => extension.name === name && extension.type === 'node')
  if (!found) {
    throw new Error(`StarterKit node "${name}" is not available`)
  }
  return found as Node<any, any>
}

function requireStarterKitMark(name: 'code'): Mark<any, any> {
  const found = STARTER_KIT_EXTENSIONS.find((extension) => extension.name === name && extension.type === 'mark')
  if (!found) {
    throw new Error(`StarterKit mark "${name}" is not available`)
  }
  return found as Mark<any, any>
}

const BaseBlockquote = requireStarterKitNode('blockquote')
const BaseListItem = requireStarterKitNode('listItem')
const BaseCodeBlock = requireStarterKitNode('codeBlock')
const BaseCode = requireStarterKitMark('code')

const DriveCodeMarkExtension = BaseCode.extend({
  excludes: '',
})

const DriveBlockquoteExtension = BaseBlockquote.extend({
  content: 'block+',
})

const DriveListItemExtension = BaseListItem.extend({
  content: 'block+',
})

const DriveTaskItemExtension = TaskItem.extend({
  content() {
    return this.options.nested ? 'block+' : 'paragraph+'
  },
})

const DriveTableExtension = Table.extend({
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      'Shift-Enter': () => {
        if (this.editor.isActive('codeBlock')) return false
        if (!this.editor.isActive('tableCell') && !this.editor.isActive('tableHeader')) return false
        return this.editor.commands.setHardBreak()
      },
    }
  },
})

const DriveTableHeaderExtension = extendTableCellWithTextAlign(TableHeader)
const DriveTableCellExtension = extendTableCellWithTextAlign(TableCell)

export type DriveCodeBlockOptions = {
  readonly languageClassPrefix: string
  readonly exitOnTripleEnter: boolean
  readonly exitOnArrowDown: boolean
  readonly exitOnArrowUp: boolean
  readonly defaultLanguage: string | null
  readonly enableTabIndentation: boolean
  readonly tabSize: number
  readonly HTMLAttributes: Record<string, unknown>
  readonly nodeView: NodeViewRenderer | null
}

const DriveCodeBlockExtension = BaseCodeBlock.extend<DriveCodeBlockOptions>({
  addOptions() {
    return {
      ...this.parent?.(),
      languageClassPrefix: 'language-',
      exitOnTripleEnter: true,
      exitOnArrowDown: true,
      exitOnArrowUp: true,
      defaultLanguage: null,
      enableTabIndentation: false,
      tabSize: 4,
      HTMLAttributes: {},
      nodeView: null,
    }
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      meta: {
        default: null as string | null,
        parseHTML: (element: HTMLElement) => element.getAttribute('data-meta') || null,
        renderHTML: (attributes: Record<string, unknown>) => {
          return typeof attributes.meta === 'string' && attributes.meta.length > 0
            ? { 'data-meta': attributes.meta }
            : {}
        },
      },
    }
  },
  addNodeView() {
    return this.options.nodeView ?? null
  },
})

export interface DriveImageOptions extends ImageOptions {
  readonly nodeView: NodeViewRenderer | null
}

const DriveImageExtension = Image.extend<DriveImageOptions>({
  name: 'driveImage',
  addOptions() {
    return {
      ...this.parent?.(),
      inline: true,
      allowBase64: false,
      HTMLAttributes: {},
      resize: false,
      nodeView: null,
    }
  },
  addAttributes() {
    return {
      src: {
        default: null as string | null,
        parseHTML: (element: HTMLElement) => sanitizeDriveImageSrc(element.getAttribute('src')),
        renderHTML: (attributes: Record<string, unknown>) => {
          const src = sanitizeDriveImageSrc(attributes.src)
          return src ? { src } : {}
        },
      },
      alt: {
        default: null as string | null,
        parseHTML: (element: HTMLElement) => element.getAttribute('alt'),
        renderHTML: (attributes: Record<string, unknown>) => {
          return attributes.alt != null ? { alt: String(attributes.alt) } : {}
        },
      },
      title: {
        default: null as string | null,
        parseHTML: (element: HTMLElement) => {
          const title = element.getAttribute('title')
          return title && title.length > 0 ? title : null
        },
        renderHTML: (attributes: Record<string, unknown>) => {
          return typeof attributes.title === 'string' && attributes.title.length > 0
            ? { title: attributes.title }
            : {}
        },
      },
      width: {
        default: null as number | string | null,
        parseHTML: (element: HTMLElement) => parseImageDimensionAttr(element.getAttribute('width')),
        renderHTML: (attributes: Record<string, unknown>) => formatImageDimensionAttr('width', attributes.width),
      },
      height: {
        default: null as number | string | null,
        parseHTML: (element: HTMLElement) => parseImageDimensionAttr(element.getAttribute('height')),
        renderHTML: (attributes: Record<string, unknown>) => formatImageDimensionAttr('height', attributes.height),
      },
      rawHtmlTag: {
        default: null as string | null,
        rendered: false,
      },
      referenceId: {
        default: null as string | null,
        rendered: false,
      },
      referenceType: {
        default: null as DriveImageReferenceType,
        rendered: false,
      },
      referenceLabel: {
        default: null as string | null,
        rendered: false,
      },
    }
  },
  parseHTML() {
    return [
      {
        tag: this.options.allowBase64 ? 'img[src]' : 'img[src]:not([src^="data:"])',
        getAttrs: (element) => {
          if (!(element instanceof HTMLElement)) return false
          const rawSrc = element.getAttribute('src')
          const sanitized = sanitizeDriveImageSrc(rawSrc)
          if (!sanitized) return false
          if (
            !this.options.allowBase64
            && /^data:/iu.test(sanitized.replace(/[\u0000-\u0020]+/gu, ''))
          ) {
            return false
          }
          return null
        },
      },
    ]
  },
  renderHTML({ HTMLAttributes }) {
    const attributes = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)
    if (attributes.title == null || attributes.title === '') {
      delete attributes.title
    }
    return ['img', attributes]
  },
  addNodeView() {
    return this.options.nodeView ?? null
  },
})

type AtomicNodeViewOptions = {
  readonly HTMLAttributes: Record<string, unknown>
  readonly nodeView: NodeViewRenderer | null
}

function createRawMarkdownExtension<TKind extends string>(config: {
  readonly name: 'rawMarkdownBlock' | 'rawMarkdownInline'
  readonly inline: boolean
  readonly tag: 'div' | 'span'
  readonly flagAttribute: 'data-drive-raw-markdown-block' | 'data-drive-raw-markdown-inline'
  readonly normalizeKind: (value: unknown) => TKind
}) {
  return Node.create<AtomicNodeViewOptions>({
    name: config.name,
    inline: config.inline,
    group: config.inline ? 'inline' : 'block',
    atom: true,
    selectable: true,
    addOptions() {
      return {
        HTMLAttributes: {},
        nodeView: null,
      }
    },
    addAttributes() {
      return {
        raw: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-raw') ?? element.textContent ?? '',
          renderHTML: () => ({}),
        },
        kind: {
          default: config.normalizeKind('markdown'),
          parseHTML: (element: HTMLElement) => config.normalizeKind(element.getAttribute('data-kind')),
          renderHTML: () => ({}),
        },
        label: {
          default: null as string | null,
          parseHTML: (element: HTMLElement) => element.getAttribute('data-label') || null,
          renderHTML: () => ({}),
        },
      }
    },
    parseHTML() {
      return [{ tag: `${config.tag}[${config.flagAttribute}="true"]` }]
    },
    renderHTML({ node, HTMLAttributes }) {
      const raw = typeof node.attrs.raw === 'string' ? node.attrs.raw : ''
      const kind = config.normalizeKind(node.attrs.kind)
      const label = typeof node.attrs.label === 'string' && node.attrs.label.length > 0
        ? node.attrs.label
        : null
      const attributes = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        [config.flagAttribute]: 'true',
        'data-kind': kind,
        ...(label ? { 'data-label': label } : {}),
        'data-raw': raw,
        [COMMENT_EXCLUDED_ATTR]: 'true',
      })
      // Render raw text as a ProseMirror Text node (never innerHTML) so raw HTML/scripts remain inert.
      return raw.length > 0
        ? [config.tag, attributes, raw]
        : [config.tag, attributes]
    },
    addNodeView() {
      return this.options.nodeView ?? null
    },
  })
}

function createHtmlCommentExtension(config: {
  readonly name: 'htmlCommentBlock' | 'htmlCommentInline'
  readonly inline: boolean
  readonly tag: 'div' | 'span'
  readonly flagAttribute: 'data-drive-html-comment-block' | 'data-drive-html-comment-inline'
}) {
  return Node.create<AtomicNodeViewOptions>({
    name: config.name,
    inline: config.inline,
    group: config.inline ? 'inline' : 'block',
    atom: true,
    selectable: true,
    addOptions() {
      return {
        HTMLAttributes: {},
        nodeView: null,
      }
    },
    addAttributes() {
      return {
        raw: {
          default: '',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-raw') ?? '',
          renderHTML: () => ({}),
        },
      }
    },
    parseHTML() {
      return [{ tag: `${config.tag}[${config.flagAttribute}="true"]` }]
    },
    renderHTML({ node, HTMLAttributes }) {
      const raw = typeof node.attrs.raw === 'string' ? node.attrs.raw : ''
      return [
        config.tag,
        mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
          [config.flagAttribute]: 'true',
          'data-raw': raw,
          [COMMENT_EXCLUDED_ATTR]: 'true',
          'aria-hidden': 'true',
          hidden: '',
        }),
      ]
    },
    addNodeView() {
      return this.options.nodeView ?? null
    },
  })
}

const RawMarkdownBlockExtension = createRawMarkdownExtension<RawMarkdownBlockKind>({
  name: 'rawMarkdownBlock',
  inline: false,
  tag: 'div',
  flagAttribute: 'data-drive-raw-markdown-block',
  normalizeKind: (value) => (
    typeof value === 'string' && RAW_MARKDOWN_BLOCK_KINDS.has(value as RawMarkdownBlockKind)
      ? (value as RawMarkdownBlockKind)
      : 'markdown'
  ),
})

const RawMarkdownInlineExtension = createRawMarkdownExtension<RawMarkdownInlineKind>({
  name: 'rawMarkdownInline',
  inline: true,
  tag: 'span',
  flagAttribute: 'data-drive-raw-markdown-inline',
  normalizeKind: (value) => (
    typeof value === 'string' && RAW_MARKDOWN_INLINE_KINDS.has(value as RawMarkdownInlineKind)
      ? (value as RawMarkdownInlineKind)
      : 'markdown'
  ),
})

const HtmlCommentBlockExtension = createHtmlCommentExtension({
  name: 'htmlCommentBlock',
  inline: false,
  tag: 'div',
  flagAttribute: 'data-drive-html-comment-block',
})

const HtmlCommentInlineExtension = createHtmlCommentExtension({
  name: 'htmlCommentInline',
  inline: true,
  tag: 'span',
  flagAttribute: 'data-drive-html-comment-inline',
})

type TopLevelCandidate = {
  readonly pos: number
  readonly node: ProseMirrorNode
}

function pickKeeperCandidate(
  candidates: readonly TopLevelCandidate[],
  previousEntry: TopLevelCandidate | undefined,
  combinedMapping: Mapping,
): TopLevelCandidate {
  if (!previousEntry) return candidates[0]
  // Map with assoc = 1 so inserting a cloned block at pos 0 moves the original block's mapped start forward.
  const mappedStartPos = combinedMapping.map(previousEntry.pos, 1)
  const exactMatches = candidates.filter((candidate) => candidate.node.eq(previousEntry.node))
  if (exactMatches.length > 0) {
    return exactMatches.find((candidate) => candidate.pos === mappedStartPos) ?? exactMatches[0]
  }
  return candidates.find((candidate) => candidate.pos === mappedStartPos) ?? candidates[0]
}

const cleanContainerNodes = new WeakSet<ProseMirrorNode>()

function isInlineOnlySlice(slice: Slice): boolean {
  if (slice.openStart !== 0 || slice.openEnd !== 0) return false
  for (let i = 0; i < slice.content.childCount; i++) {
    if (!slice.content.child(i).isInline) return false
  }
  return true
}

function isMarkStep(step: Step): boolean {
  return (
    step instanceof AddMarkStep
    || step instanceof RemoveMarkStep
    || step instanceof AddNodeMarkStep
    || step instanceof RemoveNodeMarkStep
  )
}

function isTextblockInlineOnlyEdit(
  transactions: readonly Transaction[],
  oldState: EditorState,
  newState: EditorState,
): boolean {
  if (newState.doc.childCount !== oldState.doc.childCount) return false
  for (const tr of transactions) {
    if (!tr.docChanged) continue
    if (tr.steps.length === 0) return false
    for (let i = 0; i < tr.steps.length; i++) {
      const step = tr.steps[i]
      if (isMarkStep(step)) continue
      if (!(step instanceof ReplaceStep)) return false
      if (!isInlineOnlySlice(step.slice)) return false
      const docBeforeStep = tr.docs[i]
      if (!docBeforeStep) return false
      if (step.from < 0 || step.to > docBeforeStep.content.size) return false
      const $from = docBeforeStep.resolve(step.from)
      const $to = docBeforeStep.resolve(step.to)
      if (!$from.sameParent($to) || !$from.parent.isTextblock) return false
    }
  }
  return true
}

const SourceMetaExtension = Extension.create({
  name: 'driveSourceMeta',
  addGlobalAttributes() {
    return [
      {
        types: [...DRIVE_TOP_LEVEL_SOURCE_META_TYPES],
        attributes: {
          __sourceMeta: {
            default: null as DriveSourceMeta | null,
            rendered: false,
            keepOnSplit: false,
          },
        },
      },
    ]
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: SOURCE_META_PLUGIN_KEY,
        appendTransaction: (transactions, oldState, newState) => {
          if (!transactions.some((tr) => tr.docChanged)) return null
          if (isTextblockInlineOnlyEdit(transactions, oldState, newState)) return null

          const candidatesById = new Map<string, TopLevelCandidate[]>()
          const clearTargets: TopLevelCandidate[] = []

          newState.doc.forEach((node, offset) => {
            const meta = node.attrs.__sourceMeta
            if (isDriveSourceMeta(meta)) {
              const bucket = candidatesById.get(meta.id)
              if (bucket) bucket.push({ pos: offset, node })
              else candidatesById.set(meta.id, [{ pos: offset, node }])
            } else if (meta !== null && meta !== undefined) {
              clearTargets.push({ pos: offset, node })
            }

            // Nested blocks inside containers (e.g. wrapped into blockquote/list) must not carry stale top-level metadata.
            if (!node.isTextblock && node.childCount > 0 && !cleanContainerNodes.has(node)) {
              const contentBasePos = offset + 1
              let foundNestedMeta = false
              node.descendants((child, relativePos) => {
                if (child.attrs.__sourceMeta !== undefined && child.attrs.__sourceMeta !== null) {
                  foundNestedMeta = true
                  clearTargets.push({ pos: contentBasePos + relativePos, node: child })
                }
                if (!child.isTextblock && child.childCount > 0 && cleanContainerNodes.has(child)) {
                  return false
                }
                return undefined
              })
              if (!foundNestedMeta) {
                cleanContainerNodes.add(node)
              }
            }
          })

          let hasDuplicateIds = false
          for (const candidates of candidatesById.values()) {
            if (candidates.length > 1) {
              hasDuplicateIds = true
              break
            }
          }

          if (hasDuplicateIds) {
            const oldBlocksById = new Map<string, TopLevelCandidate>()
            oldState.doc.forEach((node, offset) => {
              const meta = node.attrs.__sourceMeta
              if (isDriveSourceMeta(meta) && !oldBlocksById.has(meta.id)) {
                oldBlocksById.set(meta.id, { pos: offset, node })
              }
            })

            const combinedMapping = new Mapping()
            for (const tr of transactions) {
              combinedMapping.appendMapping(tr.mapping)
            }
            for (const [id, candidates] of candidatesById.entries()) {
              if (candidates.length <= 1) continue
              const keeper = pickKeeperCandidate(candidates, oldBlocksById.get(id), combinedMapping)
              for (const candidate of candidates) {
                if (candidate !== keeper) {
                  clearTargets.push(candidate)
                }
              }
            }
          }

          if (clearTargets.length === 0) return null

          const nextTr = newState.tr
          if (transactions.every((tr) => tr.getMeta('addToHistory') === false)) {
            nextTr.setMeta('addToHistory', false)
          }
          for (const target of clearTargets) {
            nextTr.setNodeMarkup(target.pos, undefined, {
              ...target.node.attrs,
              __sourceMeta: null,
            })
          }
          return nextTr
        },
      }),
    ]
  },
})

function isNestedListOnlyItem(node: ProseMirrorNode): boolean {
  if (node.childCount === 0) return false
  let containsNestedList = false
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i)
    const name = child.type.name
    if (name === 'orderedList' || name === 'bulletList' || name === 'taskList') {
      containsNestedList = true
      continue
    }
    return false
  }
  return containsNestedList
}

function buildHierarchicalListMarkerDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []

  const walk = (node: ProseMirrorNode, contentStartPos: number, ancestorPath: readonly number[]) => {
    if (node.type.name === 'orderedList') {
      const startAttr = typeof node.attrs.start === 'number' && Number.isFinite(node.attrs.start)
        ? node.attrs.start
        : 1
      let current = startAttr
      let renderedItemCount = 0
      let previousPath: readonly number[] | undefined

      node.forEach((child, offset) => {
        const childPos = contentStartPos + offset
        if (child.type.name !== 'listItem') {
          walk(child, childPos + 1, ancestorPath)
          return
        }
        if (isNestedListOnlyItem(child)) {
          walk(child, childPos + 1, previousPath ?? ancestorPath)
          return
        }
        if (renderedItemCount > 0) {
          current += 1
        }
        const path = [...ancestorPath, current]
        previousPath = path
        renderedItemCount += 1
        const marker = path.length === 1 ? `${current}.` : path.join('.')
        decorations.push(
          Decoration.node(childPos, childPos + child.nodeSize, {
            [DRIVE_HIERARCHICAL_LIST_MARKER_ATTRIBUTE]: marker,
          }),
        )
        walk(child, childPos + 1, path)
      })
      return
    }

    if (node.isLeaf || node.isTextblock) return
    node.forEach((child, offset) => {
      walk(child, contentStartPos + offset + 1, ancestorPath)
    })
  }

  walk(doc, 0, [])
  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty
}

const DriveHierarchicalListMarkersExtension = Extension.create({
  name: 'driveHierarchicalListMarkers',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: HIERARCHICAL_LIST_MARKERS_PLUGIN_KEY,
        state: {
          init: (_config, state) => buildHierarchicalListMarkerDecorations(state.doc),
          apply: (tr, value, _oldState, newState) =>
            tr.docChanged ? buildHierarchicalListMarkerDecorations(newState.doc) : value,
        },
        props: {
          decorations: (state) =>
            HIERARCHICAL_LIST_MARKERS_PLUGIN_KEY.getState(state) ?? DecorationSet.empty,
        },
      }),
    ]
  },
})

/**
 * Builds the shared TipTap v3 extension list for Drive Markdown document and message editors.
 * Both modes share the exact same block/table schema so Markdown serialization stays uniform.
 */
export function createDriveTipTapExtensions(options?: {
  readonly mode?: DriveTipTapEditorMode
  readonly placeholder?: string
  readonly nodeViews?: DriveTipTapNodeViewFactories
}): Extensions {
  // Keep schema identical across 'document' and 'message' modes; UI differences belong in toolbar/editor wrappers.
  void options?.mode
  const nodeViews = options?.nodeViews

  const extensions: Extensions = [
    StarterKit.configure({
      blockquote: false,
      code: false,
      codeBlock: false,
      link: false,
      listItem: false,
      trailingNode: false,
      underline: false,
    }),
    DriveCodeMarkExtension,
    DriveBlockquoteExtension,
    DriveListItemExtension,
    Link.configure({
      autolink: false,
      openOnClick: false,
      linkOnPaste: false,
    }),
    TaskList,
    DriveTaskItemExtension.configure({
      nested: true,
    }),
    DriveTableExtension.configure({
      resizable: false,
      renderWrapper: true,
    }),
    TableRow,
    DriveTableHeaderExtension,
    DriveTableCellExtension,
    DriveCodeBlockExtension.configure({
      nodeView: nodeViews?.codeBlock ?? null,
    }),
    DriveImageExtension.configure({
      nodeView: nodeViews?.driveImage ?? null,
    }),
    RawMarkdownBlockExtension.configure({
      nodeView: nodeViews?.rawMarkdownBlock ?? null,
    }),
    RawMarkdownInlineExtension.configure({
      nodeView: nodeViews?.rawMarkdownInline ?? null,
    }),
    HtmlCommentBlockExtension.configure({
      nodeView: nodeViews?.htmlCommentBlock ?? null,
    }),
    HtmlCommentInlineExtension.configure({
      nodeView: nodeViews?.htmlCommentInline ?? null,
    }),
    DriveHierarchicalListMarkersExtension,
    SourceMetaExtension,
  ]

  if (options?.placeholder) {
    extensions.push(
      Placeholder.configure({
        placeholder: options.placeholder,
      }),
    )
  }

  return extensions
}
