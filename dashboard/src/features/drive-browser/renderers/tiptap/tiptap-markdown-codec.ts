import type { Mark, Node as ProseMirrorNode, Schema } from '@tiptap/pm/model'
import { Fragment, Slice } from '@tiptap/pm/model'
import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkStringify from 'remark-stringify'
import { unified } from 'unified'
import {
  parseDriveImageCrossOrigin,
  parseDriveImageDecoding,
  parseDriveImageFetchPriority,
  parseDriveImageLoading,
  parseDriveImageReferrerPolicy,
  parsePositiveImageDimension,
  sanitizeDriveImageSrc,
  type DriveImageAttributes,
  type DriveImageCrossOrigin,
  type DriveImageDecoding,
  type DriveImageFetchPriority,
  type DriveImageLoading,
  type DriveImageReferenceType,
  type DriveImageReferrerPolicy,
  type DriveSourceMeta,
  type DriveTableTextAlign,
  type RawMarkdownBlockKind,
  type RawMarkdownInlineKind,
} from './tiptap-schema-extensions'

export type TipTapDocumentContext = {
  readonly originalMarkdown: string
  readonly hasBom: boolean
  readonly lineEnding: '\n' | '\r\n'
  readonly hasTrailingNewline: boolean
  readonly leadingWhitespace: string
  readonly trailingWhitespace: string
  readonly originalTopLevelIds: readonly string[]
}

export type ParsedTipTapDocument = {
  readonly doc: ProseMirrorNode
  readonly context: TipTapDocumentContext
}

type MdastPoint = {
  readonly line?: number
  readonly column?: number
  readonly offset?: number
}

type MdastPosition = {
  readonly start?: MdastPoint
  readonly end?: MdastPoint
}

type MdastNode = {
  readonly type: string
  readonly value?: string
  readonly url?: string
  readonly alt?: string | null
  readonly title?: string | null
  readonly lang?: string | null
  readonly meta?: string | null
  readonly depth?: number
  readonly ordered?: boolean | null
  readonly start?: number | null
  readonly spread?: boolean | null
  readonly checked?: boolean | null
  readonly align?: readonly (string | null)[] | null
  readonly identifier?: string
  readonly label?: string | null
  readonly referenceType?: string
  readonly children?: readonly MdastNode[]
  readonly position?: MdastPosition
}

type ResolvedDefinition = {
  readonly url: string
  readonly title: string | null
}

type ParsedSafeImage = {
  readonly src: string
  readonly alt: string | null
  readonly title: string | null
  readonly width: number | null
  readonly height: number | null
  readonly loading: DriveImageLoading
  readonly decoding: DriveImageDecoding
  readonly fetchPriority: DriveImageFetchPriority
  readonly referrerPolicy: DriveImageReferrerPolicy
  readonly crossOrigin: DriveImageCrossOrigin
}

type StringifySafeConfig = {
  readonly before?: string
  readonly after?: string
  readonly encode?: readonly string[]
}

type StringifyUnsafeRule = {
  readonly character?: string
  readonly inConstruct?: string | readonly string[]
}

type StringifyState = {
  unsafe: StringifyUnsafeRule[]
  safe: (value: string | null | undefined, config: StringifySafeConfig) => string
}

const SINGLE_HTML_COMMENT_RE = /^\s*<!--(?:(?!-->)[\s\S])*-->\s*$/u
const LINE_BREAK_HTML_RE = /^<br\s*\/?>$/iu
const SINGLE_IMG_TAG_SHAPE_RE = /^\s*<img(?=\s|\/?>)(?:[^"'<>]|"[^"]*"|'[^']*')*\/?>\s*$/iu
const STANDALONE_IMG_BODY_RE = /^\s*<img(?=\s|\/?>)((?:[^"'<>]|"[^"]*"|'[^']*')*)>\s*$/iu
const IMG_ATTR_STEP_RE = /^([a-zA-Z][a-zA-Z0-9:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+)))?/u
const LOOSE_RELATIVE_IMAGE_RE = /!\[([^\]\r\n]*)\]\(([^()\r\n]* [^()\r\n]*)\)/gu
const RELATIVE_URI_SCHEME_RE = /^[a-z][a-z\d+.-]*:/iu
const RELATIVE_ENCODED_SEP_RE = /%(?:2f|5c)/iu
const RELATIVE_CTRL_CHAR_RE = /[\u0000-\u001f\u007f]/u
const SAFE_RASTER_EXTENSION_RE = /\.(?:png|jpe?g|webp|gif|avif|ico)$/iu
const UNSAFE_URI_SCHEME_RE = /^(?:javascript:|vbscript:|data:text\/)/iu
const CLOSING_HTML_TAG_RE = /^<\/[a-zA-Z][a-zA-Z0-9-]*\s*>$/u
const HTML_PI_TAG_RE = /^<\?(?:(?!\?>)[\s\S])*\?>$/u
const HTML_CDATA_TAG_RE = /^<!\[CDATA\[(?:(?!\]\]>)[\s\S])*\]\]>$/u
const HTML_DECLARATION_TAG_RE = /^<![a-zA-Z][\s\S]*>$/u
const OPEN_HTML_TAG_RE =
  /^<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z_:][a-zA-Z0-9_.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*)\s*\/?>$/u
const AUTOLINK_URL_RE = /^<[a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*>$/u
const AUTOLINK_EMAIL_RE = /^<[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*>$/u
const UNCLOSED_HTML_TAG_OPENER_RE = /<\/?([a-zA-Z][a-zA-Z0-9-]*)(?=[\s>]|$|\/>)/uy
const UNCLOSED_SPECIAL_DECL_PREFIX_RE = /^<!(?:[a-zA-Z]|\\?\[CDATA\\?\[)/u
const MARKDOWN_PUNCTUATION_ESCAPE_RE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/gu
const INLINE_CODE_OPEN_TAG_RE = /^<code>$/iu
const INLINE_CODE_CLOSE_TAG_RE = /^<\/code>$/iu

const ALLOWED_IMG_ATTRIBUTES = new Set([
  'src',
  'alt',
  'title',
  'width',
  'height',
  'loading',
  'decoding',
  'fetchpriority',
  'referrerpolicy',
  'crossorigin',
])

/**
 * CommonMark HTML block Rule 1 (raw containers) and Rule 6 (block elements) tag names
 * that open an HTML block even when the opening tag lacks a closing `>`.
 */
const COMMONMARK_BLOCK_HTML_TAGS = new Set([
  // CommonMark Rule 1 (raw HTML containers)
  'pre', 'script', 'style', 'textarea',
  // CommonMark Rule 6 (HTML block tags)
  'address', 'article', 'aside', 'base', 'basefont', 'blockquote', 'body',
  'caption', 'center', 'col', 'colgroup', 'dd', 'details', 'dialog', 'dir',
  'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form',
  'frame', 'frameset', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header',
  'hr', 'html', 'iframe', 'legend', 'li', 'link', 'main', 'menu', 'menuitem',
  'nav', 'noframes', 'ol', 'optgroup', 'option', 'p', 'param', 'search',
  'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead',
  'title', 'tr', 'track', 'ul',
])

/**
 * Standard HTML5, SVG, and security-sensitive tags that must always map to
 * inert `rawMarkdownInline` nodes rather than plain text when encountered in Markdown.
 */
const STANDARD_HTML_AND_SVG_TAGS = new Set([
  // HTML5 document & sectioning
  'html', 'head', 'title', 'base', 'link', 'meta', 'style', 'body',
  'article', 'section', 'nav', 'aside', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'hgroup', 'header', 'footer', 'address', 'main', 'search',
  // Grouping & text semantics
  'p', 'hr', 'pre', 'blockquote', 'ol', 'ul', 'menu', 'li', 'dl', 'dt', 'dd',
  'figure', 'figcaption', 'div', 'a', 'em', 'strong', 'small', 's', 'cite',
  'q', 'dfn', 'abbr', 'ruby', 'rt', 'rp', 'data', 'time', 'code', 'var',
  'samp', 'kbd', 'sub', 'sup', 'i', 'b', 'u', 'mark', 'bdi', 'bdo', 'span',
  'br', 'wbr', 'ins', 'del',
  // Embedded & interactive & scripting
  'picture', 'source', 'img', 'iframe', 'embed', 'object', 'param', 'video',
  'audio', 'track', 'map', 'area', 'canvas', 'noscript', 'script', 'slot',
  'template', 'portal', 'dialog', 'details', 'summary',
  // Forms & tables
  'table', 'caption', 'colgroup', 'col', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th',
  'form', 'label', 'input', 'button', 'select', 'datalist', 'optgroup', 'option',
  'textarea', 'output', 'progress', 'meter', 'fieldset', 'legend',
  // Legacy / security-sensitive HTML
  'applet', 'acronym', 'basefont', 'big', 'blink', 'center', 'dir', 'font',
  'frame', 'frameset', 'isindex', 'keygen', 'listing', 'marquee', 'menuitem',
  'noframes', 'plaintext', 'strike', 'tt', 'xmp',
  // Common SVG & MathML elements
  'svg', 'g', 'defs', 'symbol', 'use', 'path', 'circle', 'ellipse', 'rect',
  'line', 'polyline', 'polygon', 'clippath', 'mask', 'pattern',
  'lineargradient', 'radialgradient', 'stop', 'filter', 'foreignobject',
  'animate', 'animatetransform', 'desc', 'marker', 'tspan',
  'math', 'mrow', 'mi', 'mo', 'mn', 'msup', 'msub', 'mfrac', 'msqrt',
])

const MARK_ORDER = new Map<string, number>([
  ['link', 0],
  ['bold', 1],
  ['italic', 2],
  ['strike', 3],
])

const remarkParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkFrontmatter, ['yaml', 'toml'])

const filteredUnsafeRulesCache = new WeakMap<
  StringifyState['unsafe'],
  StringifyState['unsafe']
>()

function createRemarkStringifier() {
  return unified()
    .use(remarkGfm)
    .use(remarkFrontmatter, ['yaml', 'toml'])
    .use(remarkStringify, {
      bullet: '-',
      emphasis: '*',
      strong: '*',
      rule: '-',
      fences: true,
      listItemIndent: 'one',
      handlers: {
        text(node: { readonly value?: string }, _parent: unknown, state: unknown, info: StringifySafeConfig) {
          const stringifyState = state as StringifyState
          const originalUnsafe = stringifyState.unsafe
          let filteredUnsafe = filteredUnsafeRulesCache.get(originalUnsafe)
          if (!filteredUnsafe) {
            filteredUnsafe = originalUnsafe.filter(
              (rule) => !(rule.character === '<' && rule.inConstruct !== 'destinationLiteral'),
            )
            filteredUnsafeRulesCache.set(originalUnsafe, filteredUnsafe)
          }
          stringifyState.unsafe = filteredUnsafe
          try {
            const safeValue = stringifyState.safe(node.value, info)
            return escapeSignificantAngleBrackets(safeValue)
          } finally {
            stringifyState.unsafe = originalUnsafe
          }
        },
      },
    } as Record<string, unknown>)
}

const remarkStringifier = createRemarkStringifier()

function parseRemarkTree(markdown: string): MdastNode {
  const tree = remarkParser.parse(markdown) as unknown as MdastNode
  normalizeLooseRelativeImageNodes(tree, markdown)
  return tree
}

function isValidLooseRelativeRasterSrc(source: string): boolean {
  if (
    !source
    || source !== source.trim()
    || source.startsWith('/')
    || source.startsWith('#')
    || source.startsWith('//')
    || source.includes('<')
    || source.includes('>')
    || source.includes('"')
    || source.includes('\'')
    || RELATIVE_URI_SCHEME_RE.test(source)
    || RELATIVE_CTRL_CHAR_RE.test(source)
  ) {
    return false
  }
  const queryIndex = source.indexOf('?')
  const fragmentIndex = source.indexOf('#')
  const suffixStart =
    queryIndex < 0
      ? fragmentIndex
      : fragmentIndex < 0
        ? queryIndex
        : Math.min(queryIndex, fragmentIndex)
  const rawPath = suffixStart < 0 ? source : source.slice(0, suffixStart)
  const suffix = suffixStart < 0 ? '' : source.slice(suffixStart)
  if (suffix.includes('\\')) return false

  let normalizedPath = rawPath
  if (rawPath.includes('\\')) {
    if (rawPath.includes('/') || (!rawPath.startsWith('.\\') && !rawPath.startsWith('..\\'))) {
      return false
    }
    normalizedPath = rawPath.replaceAll('\\', '/')
  }
  if (!normalizedPath || RELATIVE_ENCODED_SEP_RE.test(normalizedPath)) return false

  const rawSegments = normalizedPath.split('/')
  if (rawSegments.some((segment) => segment.length === 0)) return false

  let lastSegment = ''
  for (const rawSegment of rawSegments) {
    let decoded: string
    try {
      decoded = decodeURIComponent(rawSegment).normalize('NFC')
    } catch {
      return false
    }
    if (!decoded || decoded.includes('/') || decoded.includes('\\') || RELATIVE_CTRL_CHAR_RE.test(decoded)) {
      return false
    }
    lastSegment = decoded
  }

  return SAFE_RASTER_EXTENSION_RE.test(lastSegment)
}

const ASCII_PUNCTUATION_CHAR_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/u

function collectEscapedValueIndices(sourceSlice: string, value: string): ReadonlySet<number> {
  const escaped = new Set<number>()
  let si = 0
  let vi = 0
  while (si < sourceSlice.length && vi < value.length) {
    if (
      sourceSlice[si] === '\\'
      && si + 1 < sourceSlice.length
      && ASCII_PUNCTUATION_CHAR_RE.test(sourceSlice[si + 1])
      && value[vi] === sourceSlice[si + 1]
    ) {
      escaped.add(vi)
      si += 2
      vi += 1
      continue
    }
    if (sourceSlice[si] === value[vi]) {
      si += 1
      vi += 1
      continue
    }
    if (sourceSlice[si] === '&') {
      const semi = sourceSlice.indexOf(';', si + 1)
      if (semi > si) {
        si = semi + 1
        vi += 1
        continue
      }
    }
    si += 1
    vi += 1
  }
  return escaped
}

function splitLooseRelativeImagesInTextNode(
  node: MdastNode,
  normalizedMarkdown: string,
): MdastNode[] {
  const value = node.value ?? ''
  if (!value.includes('![') || !value.includes(' ')) {
    return [node]
  }
  const startOffset = node.position?.start?.offset
  const endOffset = node.position?.end?.offset
  const sourceSlice =
    typeof startOffset === 'number'
    && typeof endOffset === 'number'
    && startOffset >= 0
    && endOffset >= startOffset
    && endOffset <= normalizedMarkdown.length
      ? normalizedMarkdown.slice(startOffset, endOffset)
      : null
  const escapedIndices =
    sourceSlice !== null && sourceSlice !== value && sourceSlice.includes('\\')
      ? collectEscapedValueIndices(sourceSlice, value)
      : null

  const result: MdastNode[] = []
  let cursor = 0
  LOOSE_RELATIVE_IMAGE_RE.lastIndex = 0

  for (const match of value.matchAll(LOOSE_RELATIVE_IMAGE_RE)) {
    const start = match.index
    if (
      (start > 0 && isEscapedAt(value, start))
      || escapedIndices?.has(start)
      || escapedIndices?.has(start + 1)
    ) {
      continue
    }
    const source = match[2] ?? ''
    if (!isValidLooseRelativeRasterSrc(source)) continue
    if (start > cursor) {
      result.push({ type: 'text', value: value.slice(cursor, start) })
    }
    result.push({
      type: 'image',
      url: source,
      alt: match[1] ?? '',
      title: null,
    })
    cursor = start + match[0].length
  }

  if (cursor === 0) return [node]
  if (cursor < value.length) {
    result.push({ type: 'text', value: value.slice(cursor) })
  }
  return result
}

function normalizeLooseRelativeImageNodes(
  node: MdastNode,
  normalizedMarkdown: string,
): void {
  if (node.type === 'code' || node.type === 'inlineCode') return
  const children = node.children
  if (!children || children.length === 0) return

  let changed = false
  const nextChildren: MdastNode[] = []
  for (const child of children) {
    if (child.type === 'text' && typeof child.value === 'string') {
      const split = splitLooseRelativeImagesInTextNode(child, normalizedMarkdown)
      if (split.length !== 1 || split[0] !== child) {
        changed = true
      }
      nextChildren.push(...split)
    } else {
      normalizeLooseRelativeImageNodes(child, normalizedMarkdown)
      nextChildren.push(child)
    }
  }
  if (changed) {
    (node as { children: readonly MdastNode[] }).children = nextChildren
  }
}

function normalizeReferenceIdentifier(value: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLowerCase()
}

function hasSafeUriScheme(trimmed: string): boolean {
  const normalized = trimmed.replace(/[\u0000-\u0020]+/gu, '')
  return !UNSAFE_URI_SCHEME_RE.test(normalized)
}

function sanitizeImageUrl(value: unknown): string | null {
  return sanitizeDriveImageSrc(value)
}

function isSafeLinkHref(value: unknown): value is string {
  if (typeof value !== 'string') return false
  return hasSafeUriScheme(value.trim())
}

function decodeBasicHtmlEntities(value: string): string {
  return value.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/gu, (full, dec, hex, named) => {
    if (dec) {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
    }
    if (hex) {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full
    }
    switch (named) {
      case 'amp': return '&'
      case 'lt': return '<'
      case 'gt': return '>'
      case 'quot': return '"'
      case 'apos': return '\''
      default: return full
    }
  })
}

function escapeHtmlAttr(value: string, encodePipe = false): string {
  const escaped = value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  return encodePipe ? escaped.replaceAll('|', '&#124;') : escaped
}

function parsePureSafeImgTag(rawHtml: string): ParsedSafeImage | null {
  const tagMatch = STANDALONE_IMG_BODY_RE.exec(rawHtml)
  if (!tagMatch) return null

  const rawBody = tagMatch[1] ?? ''
  // Strip a single XHTML self-closing `/` immediately preceding `>` without touching `/` inside quoted values.
  const body = rawBody.endsWith('/') ? rawBody.slice(0, -1) : rawBody
  const attributes = new Map<string, string>()
  let cursor = 0

  while (cursor < body.length) {
    const rest = body.slice(cursor)
    const leadingSpaces = /^\s+/u.exec(rest)
    if (leadingSpaces) {
      cursor += leadingSpaces[0].length
      continue
    }
    if (cursor > 0 && !/^\s/u.test(body.slice(cursor - 1, cursor))) {
      return null
    }
    const attrMatch = IMG_ATTR_STEP_RE.exec(rest)
    if (!attrMatch) return null

    const attrName = attrMatch[1].toLowerCase()
    if (!ALLOWED_IMG_ATTRIBUTES.has(attrName) || attributes.has(attrName)) {
      return null
    }
    const hasExplicitValue =
      attrMatch[2] !== undefined || attrMatch[3] !== undefined || attrMatch[4] !== undefined
    if (!hasExplicitValue) {
      // Only `crossorigin` is a valid HTML5 empty/boolean attribute among allowed `<img>` attributes.
      if (attrName !== 'crossorigin') {
        return null
      }
      attributes.set(attrName, '')
      cursor += attrMatch[0].length
      continue
    }
    // Keep `src` strictly quoted to stay aligned with server-side Markdown preview parsing.
    if (attrName === 'src' && attrMatch[4] !== undefined) {
      return null
    }
    const rawAttrVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? ''
    attributes.set(attrName, decodeBasicHtmlEntities(rawAttrVal))
    cursor += attrMatch[0].length
  }

  const src = sanitizeImageUrl(attributes.get('src'))
  if (!src) return null

  const parsePositiveIntAttr = (name: 'width' | 'height'): number | null | 'invalid' => {
    if (!attributes.has(name)) return null
    const parsed = parsePositiveImageDimension(attributes.get(name))
    return parsed ?? 'invalid'
  }

  const width = parsePositiveIntAttr('width')
  const height = parsePositiveIntAttr('height')
  if (width === 'invalid' || height === 'invalid') return null

  const loading: DriveImageLoading | 'invalid' = attributes.has('loading')
    ? (parseDriveImageLoading(attributes.get('loading')) ?? 'invalid')
    : null
  const decoding: DriveImageDecoding | 'invalid' = attributes.has('decoding')
    ? (parseDriveImageDecoding(attributes.get('decoding')) ?? 'invalid')
    : null
  const fetchPriority: DriveImageFetchPriority | 'invalid' = attributes.has('fetchpriority')
    ? (parseDriveImageFetchPriority(attributes.get('fetchpriority')) ?? 'invalid')
    : null
  const referrerPolicy: DriveImageReferrerPolicy | 'invalid' = attributes.has('referrerpolicy')
    ? (parseDriveImageReferrerPolicy(attributes.get('referrerpolicy')) ?? 'invalid')
    : null
  const crossOrigin: DriveImageCrossOrigin | 'invalid' = attributes.has('crossorigin')
    ? (parseDriveImageCrossOrigin(attributes.get('crossorigin')) ?? 'invalid')
    : null
  if (
    loading === 'invalid'
    || decoding === 'invalid'
    || fetchPriority === 'invalid'
    || referrerPolicy === 'invalid'
    || crossOrigin === 'invalid'
  ) {
    return null
  }

  const rawTitle = attributes.get('title')
  return {
    src,
    alt: attributes.has('alt') ? (attributes.get('alt') ?? null) : null,
    title: rawTitle && rawTitle.length > 0 ? rawTitle : null,
    width,
    height,
    loading,
    decoding,
    fetchPriority,
    referrerPolicy,
    crossOrigin,
  }
}

function classifyHtmlFragment(value: string): 'comment' | 'break' | 'raw-html' | 'text' {
  if (SINGLE_HTML_COMMENT_RE.test(value)) return 'comment'
  const trimmed = value.trim()
  if (LINE_BREAK_HTML_RE.test(trimmed)) return 'break'
  if (
    CLOSING_HTML_TAG_RE.test(trimmed)
    || HTML_PI_TAG_RE.test(trimmed)
    || HTML_CDATA_TAG_RE.test(trimmed)
    || HTML_DECLARATION_TAG_RE.test(trimmed)
  ) {
    return 'raw-html'
  }

  const openMatch = OPEN_HTML_TAG_RE.exec(trimmed)
  if (!openMatch) return 'text'

  const tagName = openMatch[1].toLowerCase()
  const hasAttributes = openMatch[2].trim().length > 0
  if (hasAttributes || STANDARD_HTML_AND_SVG_TAGS.has(tagName)) {
    return 'raw-html'
  }
  return 'text'
}

function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0
  for (let pos = index - 1; pos >= 0 && text.charCodeAt(pos) === 92; pos--) {
    backslashes++
  }
  return backslashes % 2 === 1
}

function findNextClosingAngleBracket(text: string, fromIndex: number): number {
  let inSingle = false
  let inDouble = false
  for (let i = fromIndex + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\n' || ch === '\r') return -1
    if (ch === '"' && !inSingle) inDouble = !inDouble
    else if (ch === '\'' && !inDouble) inSingle = !inSingle
    else if (ch === '<' && !inSingle && !inDouble) return -1
    else if (ch === '>' && !inSingle && !inDouble) return i
  }
  return -1
}

function findNextRawClosingAngleBracket(text: string, fromIndex: number): number {
  for (let i = fromIndex + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\n' || ch === '\r' || ch === '<') return -1
    if (ch === '>') return i
  }
  return -1
}

function unescapeMarkdownPunctuation(value: string): string {
  return value.includes('\\')
    ? value.replace(MARKDOWN_PUNCTUATION_ESCAPE_RE, '$1')
    : value
}

function isAutolinkCandidate(candidate: string): boolean {
  return AUTOLINK_URL_RE.test(candidate) || AUTOLINK_EMAIL_RE.test(candidate)
}

function shouldEscapeAngleBracketAt(text: string, index: number): boolean {
  if (isEscapedAt(text, index)) return false
  if (text.startsWith('<!--', index) || text.startsWith('<?', index)) {
    return true
  }
  const declPrefix = text.slice(index, index + 16)
  if (UNCLOSED_SPECIAL_DECL_PREFIX_RE.test(declPrefix)) {
    return true
  }

  // CommonMark autolinks do not treat quotes as delimiters, so inspect the first raw '>' on the line
  // before quote-aware HTML scanning (otherwise a later quote on the same line balances an apostrophe).
  const rawEnd = findNextRawClosingAngleBracket(text, index)
  if (rawEnd >= 0) {
    const rawCandidate = unescapeMarkdownPunctuation(text.slice(index, rawEnd + 1))
    if (isAutolinkCandidate(rawCandidate)) {
      return true
    }
  }

  const end = findNextClosingAngleBracket(text, index)
  if (end < 0) {
    UNCLOSED_HTML_TAG_OPENER_RE.lastIndex = index
    const unclosedMatch = UNCLOSED_HTML_TAG_OPENER_RE.exec(text)
    if (!unclosedMatch) return false
    const tagName = unclosedMatch[1].toLowerCase()
    return COMMONMARK_BLOCK_HTML_TAGS.has(tagName)
  }

  const unescapedCandidate = unescapeMarkdownPunctuation(text.slice(index, end + 1))
  if (isAutolinkCandidate(unescapedCandidate)) {
    return true
  }
  return classifyHtmlFragment(unescapedCandidate) !== 'text'
}

function escapeSignificantAngleBrackets(text: string): string {
  if (!text.includes('<')) return text
  let out = ''
  let last = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) !== 60) continue
    if (shouldEscapeAngleBracketAt(text, i)) {
      out += text.slice(last, i) + '\\<'
      last = i + 1
    }
  }
  return last === 0 ? text : out + text.slice(last)
}

function collectDefinitions(root: MdastNode): ReadonlyMap<string, ResolvedDefinition> {
  const definitions = new Map<string, ResolvedDefinition>()
  const visit = (node: MdastNode): void => {
    if (node.type === 'definition' && typeof node.identifier === 'string' && typeof node.url === 'string') {
      const key = normalizeReferenceIdentifier(node.identifier)
      if (key && !definitions.has(key)) {
        definitions.set(key, {
          url: node.url.trim(),
          title: typeof node.title === 'string' && node.title.length > 0 ? node.title : null,
        })
      }
    }
    for (const child of node.children ?? []) {
      visit(child)
    }
  }
  visit(root)
  return definitions
}

function extractNodeSourceSlice(node: MdastNode, normalizedMarkdown: string): string {
  const start = node.position?.start?.offset
  const end = node.position?.end?.offset
  if (typeof start === 'number' && typeof end === 'number' && start >= 0 && end >= start && end <= normalizedMarkdown.length) {
    return normalizedMarkdown.slice(start, end)
  }
  if (node.type === 'yaml' && typeof node.value === 'string') {
    return `---\n${node.value}\n---`
  }
  if (node.type === 'toml' && typeof node.value === 'string') {
    return `+++\n${node.value}\n+++`
  }
  if (typeof node.value === 'string') return node.value
  try {
    return String(remarkStringifier.stringify({ type: 'root', children: [node] } as never)).replace(/\n$/u, '')
  } catch {
    return JSON.stringify(node)
  }
}

function normalizeTableAlign(value: unknown): DriveTableTextAlign {
  if (value === 'left' || value === 'center' || value === 'right') return value
  return null
}

function isDriveSourceMeta(value: unknown): value is DriveSourceMeta {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.id === 'string'
    && candidate.id.length > 0
    && typeof candidate.sourceSlice === 'string'
    && typeof candidate.leadingSeparator === 'string'
    && typeof candidate.initialFingerprint === 'string'
  )
}

type DualHashState = {
  h1: number
  h2: number
  length: number
}

const blockFingerprintCache = new WeakMap<ProseMirrorNode, string>()
const serializedBlockCache = new WeakMap<ProseMirrorNode, string>()
const originalIndexByIdCache = new WeakMap<TipTapDocumentContext, Map<string, number>>()

function hashCodeUnit(state: DualHashState, code: number): void {
  state.h1 = Math.imul(state.h1 ^ code, 0x01000193) >>> 0
  state.h2 = Math.imul(state.h2 ^ ((code + 0x9e3779b9) >>> 0), 0x85ebca6b) >>> 0
  state.length++
}

function hashInt(state: DualHashState, value: number): void {
  hashCodeUnit(state, value & 0xffff)
  hashCodeUnit(state, (value >>> 16) & 0xffff)
}

function hashString(state: DualHashState, value: string): void {
  hashCodeUnit(state, 0x73)
  hashInt(state, value.length)
  for (let i = 0; i < value.length; i++) {
    hashCodeUnit(state, value.charCodeAt(i))
  }
}

function hashAttributeRecord(
  state: DualHashState,
  attrs: Record<string, unknown>,
  skipSourceMeta: boolean,
): void {
  const keys: string[] = []
  for (const key of Object.keys(attrs)) {
    if (skipSourceMeta && key === '__sourceMeta') continue
    if (attrs[key] !== undefined) keys.push(key)
  }
  keys.sort()
  hashCodeUnit(state, 0x41)
  hashInt(state, keys.length)
  for (const key of keys) {
    hashString(state, key)
    hashUnknownValue(state, attrs[key])
  }
}

function hashUnknownValue(state: DualHashState, value: unknown): void {
  if (value === null) {
    hashCodeUnit(state, 0x30)
    return
  }
  switch (typeof value) {
    case 'boolean':
      hashCodeUnit(state, 0x62)
      hashCodeUnit(state, value ? 1 : 0)
      return
    case 'number':
      hashCodeUnit(state, 0x6e)
      if (Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff) {
        hashInt(state, value)
      } else {
        hashString(state, Object.is(value, -0) ? '0' : String(value))
      }
      return
    case 'string':
      hashString(state, value)
      return
    case 'object': {
      if (Array.isArray(value)) {
        hashCodeUnit(state, 0x5b)
        hashInt(state, value.length)
        for (let i = 0; i < value.length; i++) {
          hashUnknownValue(state, value[i])
        }
        return
      }
      hashAttributeRecord(state, value as Record<string, unknown>, false)
      return
    }
    default:
      hashCodeUnit(state, 0x75)
      return
  }
}

function hashProseMirrorNode(state: DualHashState, node: ProseMirrorNode): void {
  hashCodeUnit(state, 0x4e)
  hashString(state, node.type.name)
  hashAttributeRecord(state, node.attrs as Record<string, unknown>, true)

  hashCodeUnit(state, 0x4d)
  hashInt(state, node.marks.length)
  for (const mark of node.marks) {
    hashString(state, mark.type.name)
    hashAttributeRecord(state, mark.attrs as Record<string, unknown>, false)
  }

  if (node.isText) {
    hashCodeUnit(state, 0x54)
    hashString(state, node.text ?? '')
    return
  }

  hashCodeUnit(state, 0x43)
  hashInt(state, node.childCount)
  for (let i = 0; i < node.childCount; i++) {
    hashProseMirrorNode(state, node.child(i))
  }
}

/**
 * Computes a deterministic structural fingerprint for a ProseMirror block node,
 * stripping `__sourceMeta` recursively so source attachment never alters equality.
 */
export function computeTipTapBlockFingerprint(node: ProseMirrorNode): string {
  const cached = blockFingerprintCache.get(node)
  if (cached !== undefined) return cached

  const state: DualHashState = {
    h1: 0x811c9dc5,
    h2: 0x9e3779b1,
    length: 0,
  }
  hashProseMirrorNode(state, node)
  const fingerprint = `${state.h1.toString(36)}-${state.h2.toString(36)}-${state.length}`
  blockFingerprintCache.set(node, fingerprint)
  return fingerprint
}

function attachSourceMeta(node: ProseMirrorNode, meta: DriveSourceMeta): ProseMirrorNode {
  if (!('__sourceMeta' in node.attrs)) return node
  const attached = node.type.create({ ...node.attrs, __sourceMeta: meta }, node.content, node.marks)
  blockFingerprintCache.set(attached, meta.initialFingerprint)
  return attached
}

function createDriveImageNode(
  schema: Schema,
  attrs: DriveImageAttributes,
  marks: readonly Mark[],
): ProseMirrorNode {
  const imgMarks = marks.filter((mark) => mark.type.name !== 'code')
  return schema.nodes.driveImage.create(attrs, undefined, imgMarks)
}

function makeRawInlineNode(
  schema: Schema,
  raw: string,
  kind: RawMarkdownInlineKind,
  label: string | null,
  marks: readonly Mark[],
): ProseMirrorNode {
  const inlineMarks = marks.filter((mark) => mark.type.name !== 'code')
  return schema.nodes.rawMarkdownInline.create(
    { raw, kind, label: label && label.length > 0 ? label : null },
    undefined,
    inlineMarks,
  )
}

function makeRawBlockNode(
  schema: Schema,
  raw: string,
  kind: RawMarkdownBlockKind,
  label: string | null = null,
): ProseMirrorNode {
  return schema.nodes.rawMarkdownBlock.create({
    raw,
    kind,
    label: label && label.length > 0 ? label : null,
  })
}

function convertInlineHtmlNode(
  node: MdastNode,
  schema: Schema,
  marks: readonly Mark[],
): ProseMirrorNode[] {
  const raw = node.value ?? ''
  const classification = classifyHtmlFragment(raw)
  if (classification === 'comment') {
    const commentMarks = marks.filter((mark) => mark.type.name !== 'code')
    return [schema.nodes.htmlCommentInline.create({ raw }, undefined, commentMarks)]
  }
  if (classification === 'break') {
    return [schema.nodes.hardBreak.create()]
  }
  if (classification === 'text') {
    return raw.length > 0 ? [schema.text(raw, marks)] : []
  }

  if (SINGLE_IMG_TAG_SHAPE_RE.test(raw)) {
    const safeImg = parsePureSafeImgTag(raw)
    if (safeImg) {
      return [
        createDriveImageNode(
          schema,
          {
            src: safeImg.src,
            alt: safeImg.alt,
            title: safeImg.title,
            width: safeImg.width,
            height: safeImg.height,
            loading: safeImg.loading,
            decoding: safeImg.decoding,
            fetchPriority: safeImg.fetchPriority,
            referrerPolicy: safeImg.referrerPolicy,
            crossOrigin: safeImg.crossOrigin,
            rawHtmlTag: raw,
            referenceId: null,
            referenceType: null,
            referenceLabel: null,
          },
          marks,
        ),
      ]
    }
  }

  return [makeRawInlineNode(schema, raw, 'html', null, marks)]
}

type DanglingImageRefMatch = {
  readonly start: number
  readonly end: number
  readonly alt: string
  readonly ref: string
}

function findLastNewlineInRange(value: string, minIndex: number, endExclusive: number): number {
  for (let i = endExclusive - 1; i >= minIndex; i--) {
    const code = value.charCodeAt(i)
    if (code === 10 || code === 13) return i
  }
  return -1
}

function findNextDanglingImageReference(
  value: string,
  fromIndex: number,
): DanglingImageRefMatch | null {
  let searchFrom = fromIndex
  while (searchFrom < value.length) {
    const start = value.indexOf('![', searchFrom)
    if (start < 0) return null

    const close1 = value.indexOf(']', start + 2)
    if (close1 < 0) return null

    const lastNl1 = findLastNewlineInRange(value, start + 2, close1)
    if (lastNl1 >= 0) {
      searchFrom = lastNl1 + 1
      continue
    }

    if (value.charCodeAt(close1 + 1) !== 91) {
      searchFrom = close1 + 1
      continue
    }

    const close2 = value.indexOf(']', close1 + 2)
    if (close2 < 0) return null

    const lastNl2 = findLastNewlineInRange(value, close1 + 2, close2)
    if (lastNl2 >= 0) {
      searchFrom = lastNl2 + 1
      continue
    }

    if (start > 0 && isEscapedAt(value, start)) {
      searchFrom = close2 + 1
      continue
    }

    return {
      start,
      end: close2 + 1,
      alt: value.slice(start + 2, close1),
      ref: value.slice(close1 + 2, close2),
    }
  }
  return null
}

function hasDanglingImageReference(value: string): boolean {
  return value.includes('![') && findNextDanglingImageReference(value, 0) !== null
}

export function splitDanglingImageReferencesInText(
  value: string,
  schema: Schema,
  marks: readonly Mark[],
): ProseMirrorNode[] {
  if (!value.includes('![')) {
    return value.length > 0 ? [schema.text(value, marks)] : []
  }

  const nodes: ProseMirrorNode[] = []
  let cursor = 0

  while (cursor < value.length) {
    const match = findNextDanglingImageReference(value, cursor)
    if (!match) break
    if (match.start > cursor) {
      nodes.push(schema.text(value.slice(cursor, match.start), marks))
    }
    const raw = value.slice(match.start, match.end)
    const label = (match.ref || match.alt || '').trim() || null
    nodes.push(makeRawInlineNode(schema, raw, 'image-reference', label, marks))
    cursor = match.end
  }

  if (cursor === 0) {
    return value.length > 0 ? [schema.text(value, marks)] : []
  }
  if (cursor < value.length) {
    nodes.push(schema.text(value.slice(cursor), marks))
  }
  return nodes
}

function extractCodeHtmlChildText(
  node: MdastNode,
  normalizedMarkdown: string,
): string | null {
  if (node.type === 'text') {
    return node.value ?? ''
  }
  if (
    node.type === 'link'
    && !node.title
    && (!node.position || isBareAutolinkLiteral(node, normalizedMarkdown))
  ) {
    const children = node.children ?? []
    if (children.length > 0 && children.every((child) => child.type === 'text')) {
      return children.map((child) => child.value ?? '').join('')
    }
  }
  return null
}

function tryCoalesceInlineCodeHtmlSpan(
  nodes: readonly MdastNode[],
  startIndex: number,
  normalizedMarkdown: string,
  schema: Schema,
  marks: readonly Mark[],
): { readonly node: ProseMirrorNode; readonly endIndex: number } | null {
  const opener = nodes[startIndex]
  if (opener.type !== 'html' || !INLINE_CODE_OPEN_TAG_RE.test(opener.value ?? '')) {
    return null
  }
  let combinedText = ''
  for (let j = startIndex + 1; j < nodes.length; j++) {
    const candidate = nodes[j]
    if (candidate.type === 'html' && INLINE_CODE_CLOSE_TAG_RE.test(candidate.value ?? '')) {
      if (combinedText.length === 0) return null
      return {
        node: schema.text(combinedText, schema.marks.code.create().addToSet(marks)),
        endIndex: j,
      }
    }
    const part = extractCodeHtmlChildText(candidate, normalizedMarkdown)
    if (part === null) return null
    combinedText += part
  }
  return null
}

function convertInlineNodes(
  nodes: readonly MdastNode[] | undefined,
  normalizedMarkdown: string,
  definitions: ReadonlyMap<string, ResolvedDefinition>,
  schema: Schema,
  marks: readonly Mark[] = [],
): ProseMirrorNode[] {
  if (!nodes || nodes.length === 0) return []
  const output: ProseMirrorNode[] = []

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    switch (node.type) {
      case 'text': {
        const text = node.value ?? ''
        if (text.length > 0) {
          output.push(...splitDanglingImageReferencesInText(text, schema, marks))
        }
        break
      }
      case 'strong': {
        const nextMarks = schema.marks.bold.create().addToSet(marks)
        output.push(...convertInlineNodes(node.children, normalizedMarkdown, definitions, schema, nextMarks))
        break
      }
      case 'emphasis': {
        const nextMarks = schema.marks.italic.create().addToSet(marks)
        output.push(...convertInlineNodes(node.children, normalizedMarkdown, definitions, schema, nextMarks))
        break
      }
      case 'delete': {
        const nextMarks = schema.marks.strike.create().addToSet(marks)
        output.push(...convertInlineNodes(node.children, normalizedMarkdown, definitions, schema, nextMarks))
        break
      }
      case 'inlineCode': {
        const codeText = node.value ?? ''
        if (codeText.length > 0) {
          const codeMarks = schema.marks.code.create().addToSet(marks)
          output.push(schema.text(codeText, codeMarks))
        }
        break
      }
      case 'break': {
        output.push(schema.nodes.hardBreak.create())
        break
      }
      case 'link': {
        const childNodes = node.children ?? []
        if (!node.position) {
          output.push(...convertInlineNodes(childNodes, normalizedMarkdown, definitions, schema, marks))
          break
        }
        const href = node.url ?? ''
        if (!isSafeLinkHref(href) || childNodes.length === 0) {
          const raw = extractNodeSourceSlice(node, normalizedMarkdown)
          output.push(makeRawInlineNode(schema, raw, 'markdown', null, marks))
          break
        }
        const linkMark = schema.marks.link.create({
          href,
          title: typeof node.title === 'string' && node.title.length > 0 ? node.title : null,
        })
        const nextMarks = linkMark.addToSet(marks)
        const converted = convertInlineNodes(childNodes, normalizedMarkdown, definitions, schema, nextMarks)
        if (converted.length === 0) {
          const raw = extractNodeSourceSlice(node, normalizedMarkdown)
          output.push(makeRawInlineNode(schema, raw, 'markdown', null, marks))
        } else {
          output.push(...converted)
        }
        break
      }
      case 'image': {
        const src = sanitizeImageUrl(node.url)
        if (!src) {
          const raw = extractNodeSourceSlice(node, normalizedMarkdown)
          output.push(makeRawInlineNode(schema, raw, 'markdown', null, marks))
          break
        }
        output.push(
          createDriveImageNode(
            schema,
            {
              src,
              alt: typeof node.alt === 'string' ? node.alt : null,
              title: typeof node.title === 'string' && node.title.length > 0 ? node.title : null,
              width: null,
              height: null,
              loading: null,
              decoding: null,
              fetchPriority: null,
              referrerPolicy: null,
              crossOrigin: null,
              rawHtmlTag: null,
              referenceId: null,
              referenceType: null,
              referenceLabel: null,
            },
            marks,
          ),
        )
        break
      }
      case 'imageReference': {
        const identifier = typeof node.identifier === 'string' ? node.identifier : ''
        const def = identifier ? definitions.get(normalizeReferenceIdentifier(identifier)) : undefined
        const safeSrc = def ? sanitizeImageUrl(def.url) : null
        if (def && safeSrc) {
          const refType: DriveImageReferenceType =
            node.referenceType === 'shortcut' || node.referenceType === 'collapsed' || node.referenceType === 'full'
              ? node.referenceType
              : null
          output.push(
            createDriveImageNode(
              schema,
              {
                src: safeSrc,
                alt: typeof node.alt === 'string' ? node.alt : null,
                title: def.title,
                width: null,
                height: null,
                loading: null,
                decoding: null,
                fetchPriority: null,
                referrerPolicy: null,
                crossOrigin: null,
                rawHtmlTag: null,
                referenceId: identifier,
                referenceType: refType,
                referenceLabel: typeof node.label === 'string' && node.label.length > 0 ? node.label : identifier,
              },
              marks,
            ),
          )
        } else {
          const raw = extractNodeSourceSlice(node, normalizedMarkdown)
          const label = typeof node.label === 'string' ? node.label : identifier || null
          output.push(makeRawInlineNode(schema, raw, 'image-reference', label, marks))
        }
        break
      }
      case 'linkReference': {
        const raw = extractNodeSourceSlice(node, normalizedMarkdown)
        const label = typeof node.label === 'string' ? node.label : node.identifier ?? null
        output.push(makeRawInlineNode(schema, raw, 'link-reference', label, marks))
        break
      }
      case 'footnoteReference': {
        const raw = extractNodeSourceSlice(node, normalizedMarkdown)
        const label = typeof node.label === 'string' ? node.label : node.identifier ?? null
        output.push(makeRawInlineNode(schema, raw, 'footnote-reference', label, marks))
        break
      }
      case 'html': {
        const coalescedCode = tryCoalesceInlineCodeHtmlSpan(
          nodes,
          i,
          normalizedMarkdown,
          schema,
          marks,
        )
        if (coalescedCode) {
          output.push(coalescedCode.node)
          i = coalescedCode.endIndex
          break
        }
        output.push(...convertInlineHtmlNode(node, schema, marks))
        break
      }
      default: {
        const raw = extractNodeSourceSlice(node, normalizedMarkdown)
        output.push(makeRawInlineNode(schema, raw, 'markdown', node.type, marks))
        break
      }
    }
  }

  return output
}

function convertListRun(
  items: readonly MdastNode[],
  ordered: boolean,
  start: number,
  isTask: boolean,
  normalizedMarkdown: string,
  definitions: ReadonlyMap<string, ResolvedDefinition>,
  schema: Schema,
): ProseMirrorNode {
  if (isTask) {
    const taskItems = items.map((item) => {
      const children = convertContainerChildren(item.children, normalizedMarkdown, definitions, schema)
      return schema.nodes.taskItem.create({ checked: Boolean(item.checked) }, children)
    })
    return schema.nodes.taskList.create(null, taskItems)
  }

  const listItems = items.map((item) => {
    const children = convertContainerChildren(item.children, normalizedMarkdown, definitions, schema)
    return schema.nodes.listItem.create(null, children)
  })
  if (ordered) {
    return schema.nodes.orderedList.create({ start }, listItems)
  }
  return schema.nodes.bulletList.create(null, listItems)
}

type ListRunSlice = {
  readonly isTask: boolean
  readonly startIndex: number
  readonly items: readonly MdastNode[]
}

function partitionListItems(items: readonly MdastNode[]): readonly ListRunSlice[] {
  const runs: ListRunSlice[] = []
  let currentIsTask: boolean | null = null
  let currentStartIndex = 0
  let currentItems: MdastNode[] = []

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const isTask = typeof item.checked === 'boolean'
    if (currentIsTask === null || currentIsTask !== isTask) {
      if (currentItems.length > 0 && currentIsTask !== null) {
        runs.push({ isTask: currentIsTask, startIndex: currentStartIndex, items: currentItems })
      }
      currentIsTask = isTask
      currentStartIndex = i
      currentItems = [item]
    } else {
      currentItems.push(item)
    }
  }
  if (currentItems.length > 0 && currentIsTask !== null) {
    runs.push({ isTask: currentIsTask, startIndex: currentStartIndex, items: currentItems })
  }
  return runs
}

function convertContainerChildren(
  children: readonly MdastNode[] | undefined,
  normalizedMarkdown: string,
  definitions: ReadonlyMap<string, ResolvedDefinition>,
  schema: Schema,
): ProseMirrorNode[] {
  const blocks: ProseMirrorNode[] = []
  for (const child of children ?? []) {
    blocks.push(...convertBlockNode(child, normalizedMarkdown, definitions, schema, true))
  }
  return blocks.length > 0 ? blocks : [schema.nodes.paragraph.create()]
}

function convertTableBlock(
  node: MdastNode,
  normalizedMarkdown: string,
  definitions: ReadonlyMap<string, ResolvedDefinition>,
  schema: Schema,
): ProseMirrorNode {
  const rawRows = node.children ?? []
  if (rawRows.length === 0) {
    return makeRawBlockNode(schema, extractNodeSourceSlice(node, normalizedMarkdown), 'markdown', 'table')
  }
  const align = node.align ?? []
  let maxCols = align.length
  for (const row of rawRows) {
    maxCols = Math.max(maxCols, row.children?.length ?? 0)
  }
  if (maxCols === 0) {
    return makeRawBlockNode(schema, extractNodeSourceSlice(node, normalizedMarkdown), 'markdown', 'table')
  }

  const pmRows = rawRows.map((row, rowIndex) => {
    const cellType = rowIndex === 0 ? schema.nodes.tableHeader : schema.nodes.tableCell
    const rowCells = row.children ?? []
    const pmCells: ProseMirrorNode[] = []

    for (let col = 0; col < maxCols; col++) {
      const mdastCell = rowCells[col]
      const textAlign = normalizeTableAlign(align[col] ?? null)
      const inlineChildren = mdastCell
        ? convertInlineNodes(mdastCell.children, normalizedMarkdown, definitions, schema)
        : []
      const cellParagraph = inlineChildren.length > 0
        ? schema.nodes.paragraph.create(null, inlineChildren)
        : schema.nodes.paragraph.create()
      pmCells.push(cellType.create({ textAlign }, [cellParagraph]))
    }

    return schema.nodes.tableRow.create(null, pmCells)
  })

  return schema.nodes.table.create(null, pmRows)
}

function extractContainerSafeBlockRaw(
  node: MdastNode,
  normalizedMarkdown: string,
  inContainer: boolean,
): string {
  if (!inContainer) {
    return extractNodeSourceSlice(node, normalizedMarkdown)
  }
  if (typeof node.value === 'string') {
    return node.value
  }
  try {
    return String(remarkStringifier.stringify({ type: 'root', children: [node] } as never)).replace(/\n$/u, '')
  } catch {
    return extractNodeSourceSlice(node, normalizedMarkdown)
  }
}

function isPlainTextBlockHtml(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) return false
  if (OPEN_HTML_TAG_RE.test(trimmed)) {
    return classifyHtmlFragment(trimmed) === 'text'
  }
  const firstBreak = trimmed.indexOf('\n')
  if (firstBreak < 0) return false
  const firstLine = trimmed.slice(0, firstBreak).trim()
  if (!OPEN_HTML_TAG_RE.test(firstLine) || classifyHtmlFragment(firstLine) !== 'text') {
    return false
  }
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) === 60 && shouldEscapeAngleBracketAt(trimmed, i)) {
      return false
    }
  }
  return true
}

function convertBlockHtmlNode(
  node: MdastNode,
  normalizedMarkdown: string,
  schema: Schema,
): ProseMirrorNode {
  const value = node.value ?? extractNodeSourceSlice(node, normalizedMarkdown)

  if (SINGLE_HTML_COMMENT_RE.test(value)) {
    return schema.nodes.htmlCommentBlock.create({ raw: value })
  }

  if (SINGLE_IMG_TAG_SHAPE_RE.test(value)) {
    const inlineNodes = convertInlineHtmlNode({ type: 'html', value }, schema, [])
    if (inlineNodes.length > 0) {
      return schema.nodes.paragraph.create(null, inlineNodes)
    }
  }

  if (isPlainTextBlockHtml(value)) {
    return schema.nodes.paragraph.create(
      null,
      value.length > 0 ? [schema.text(value)] : [],
    )
  }

  return makeRawBlockNode(schema, value, 'html', 'HTML')
}

function convertBlockNode(
  node: MdastNode,
  normalizedMarkdown: string,
  definitions: ReadonlyMap<string, ResolvedDefinition>,
  schema: Schema,
  inContainer = false,
): ProseMirrorNode[] {
  try {
    switch (node.type) {
      case 'paragraph': {
        const inlineChildren = convertInlineNodes(node.children, normalizedMarkdown, definitions, schema)
        return [schema.nodes.paragraph.create(null, inlineChildren)]
      }
      case 'heading': {
        const rawDepth = typeof node.depth === 'number' ? Math.trunc(node.depth) : 1
        const level = Math.min(6, Math.max(1, rawDepth))
        const inlineChildren = convertInlineNodes(node.children, normalizedMarkdown, definitions, schema)
        return [schema.nodes.heading.create({ level }, inlineChildren)]
      }
      case 'thematicBreak': {
        return [schema.nodes.horizontalRule.create()]
      }
      case 'blockquote': {
        const children = convertContainerChildren(node.children, normalizedMarkdown, definitions, schema)
        return [schema.nodes.blockquote.create(null, children)]
      }
      case 'code': {
        const codeText = node.value ?? ''
        const language = typeof node.lang === 'string' && node.lang.length > 0 ? node.lang : null
        const meta = typeof node.meta === 'string' && node.meta.length > 0 ? node.meta : null
        const children = codeText.length > 0 ? [schema.text(codeText)] : undefined
        return [schema.nodes.codeBlock.create({ language, meta }, children)]
      }
      case 'list': {
        const items = node.children ?? []
        if (items.length === 0) {
          return [
            makeRawBlockNode(
              schema,
              extractContainerSafeBlockRaw(node, normalizedMarkdown, inContainer),
              'markdown',
              'list',
            ),
          ]
        }
        const ordered = Boolean(node.ordered)
        const baseStart = typeof node.start === 'number' && Number.isInteger(node.start) && node.start >= 0
          ? node.start
          : 1
        const runs = partitionListItems(items)
        return runs.map((run) =>
          convertListRun(
            run.items,
            ordered,
            baseStart + run.startIndex,
            run.isTask,
            normalizedMarkdown,
            definitions,
            schema,
          ),
        )
      }
      case 'table': {
        return [convertTableBlock(node, normalizedMarkdown, definitions, schema)]
      }
      case 'yaml':
      case 'toml': {
        const raw = extractContainerSafeBlockRaw(node, normalizedMarkdown, inContainer)
        const label = node.type === 'toml' ? 'TOML Frontmatter' : 'Frontmatter'
        return [makeRawBlockNode(schema, raw, 'frontmatter', label)]
      }
      case 'html': {
        return [convertBlockHtmlNode(node, normalizedMarkdown, schema)]
      }
      case 'footnoteDefinition': {
        const raw = extractContainerSafeBlockRaw(node, normalizedMarkdown, inContainer)
        const label = typeof node.label === 'string' && node.label.length > 0
          ? node.label
          : (node.identifier ?? null)
        return [makeRawBlockNode(schema, raw, 'footnote-definition', label)]
      }
      case 'definition': {
        const raw = extractContainerSafeBlockRaw(node, normalizedMarkdown, inContainer)
        const label = typeof node.label === 'string' && node.label.length > 0
          ? node.label
          : (node.identifier ?? null)
        return [makeRawBlockNode(schema, raw, 'definition', label)]
      }
      default: {
        const raw = extractContainerSafeBlockRaw(node, normalizedMarkdown, inContainer)
        return [makeRawBlockNode(schema, raw, 'markdown', node.type)]
      }
    }
  } catch {
    const raw = extractContainerSafeBlockRaw(node, normalizedMarkdown, inContainer)
    return [makeRawBlockNode(schema, raw, 'markdown', node.type)]
  }
}

function buildTopLevelBlocksWithMeta(
  root: MdastNode,
  normalizedMarkdown: string,
  definitions: ReadonlyMap<string, ResolvedDefinition>,
  schema: Schema,
): {
  readonly nodes: ProseMirrorNode[]
  readonly leadingWhitespace: string
  readonly trailingWhitespace: string
  readonly originalTopLevelIds: readonly string[]
} {
  const topBlocks = root.children ?? []
  if (topBlocks.length === 0) {
    return {
      nodes: [schema.nodes.paragraph.create()],
      leadingWhitespace: normalizedMarkdown,
      trailingWhitespace: '',
      originalTopLevelIds: [],
    }
  }

  const nodes: ProseMirrorNode[] = []
  const originalTopLevelIds: string[] = []
  let prevEnd = 0
  const firstStart = topBlocks[0]?.position?.start?.offset
  const leadingWhitespace = typeof firstStart === 'number' ? normalizedMarkdown.slice(0, firstStart) : ''

  for (let i = 0; i < topBlocks.length; i++) {
    const block = topBlocks[i]
    const blockStart = block.position?.start?.offset
    const blockEnd = block.position?.end?.offset
    const hasBlockOffsets = typeof blockStart === 'number' && typeof blockEnd === 'number'

    if (block.type === 'list' && (block.children?.length ?? 0) > 0) {
      const items = block.children ?? []
      const runs = partitionListItems(items)
      if (runs.length > 1) {
        const ordered = Boolean(block.ordered)
        const baseStart = typeof block.start === 'number' && Number.isInteger(block.start) && block.start >= 0
          ? block.start
          : 1
        let runPrevEnd = prevEnd
        let allRunsHaveOffsets = hasBlockOffsets
        for (const run of runs) {
          const firstItemStart = run.items[0]?.position?.start?.offset
          const lastItemEnd = run.items[run.items.length - 1]?.position?.end?.offset
          if (typeof firstItemStart !== 'number' || typeof lastItemEnd !== 'number') {
            allRunsHaveOffsets = false
            break
          }
        }

        if (allRunsHaveOffsets && typeof blockStart === 'number' && typeof blockEnd === 'number') {
          try {
            const runNodes: ProseMirrorNode[] = []
            const runIds: string[] = []
            for (let r = 0; r < runs.length; r++) {
              const run = runs[r]
              const pmRun = convertListRun(
                run.items,
                ordered,
                baseStart + run.startIndex,
                run.isTask,
                normalizedMarkdown,
                definitions,
                schema,
              )
              const runStart = r === 0 ? blockStart : (run.items[0]?.position?.start?.offset as number)
              const runEnd = r === runs.length - 1 ? blockEnd : (run.items[run.items.length - 1]?.position?.end?.offset as number)
              const id = `b${i}#${r}`
              const meta: DriveSourceMeta = {
                id,
                sourceSlice: normalizedMarkdown.slice(runStart, runEnd),
                leadingSeparator: normalizedMarkdown.slice(runPrevEnd, runStart),
                initialFingerprint: computeTipTapBlockFingerprint(pmRun),
              }
              runNodes.push(attachSourceMeta(pmRun, meta))
              runIds.push(id)
              runPrevEnd = runEnd
            }
            nodes.push(...runNodes)
            originalTopLevelIds.push(...runIds)
            prevEnd = blockEnd
            continue
          } catch {
            const raw = extractNodeSourceSlice(block, normalizedMarkdown)
            const pmFallback = makeRawBlockNode(schema, raw, 'markdown', 'list')
            const id = `b${i}`
            const meta: DriveSourceMeta = {
              id,
              sourceSlice: normalizedMarkdown.slice(blockStart, blockEnd),
              leadingSeparator: normalizedMarkdown.slice(prevEnd, blockStart),
              initialFingerprint: computeTipTapBlockFingerprint(pmFallback),
            }
            nodes.push(attachSourceMeta(pmFallback, meta))
            originalTopLevelIds.push(id)
            prevEnd = blockEnd
            continue
          }
        }
      }
    }

    const converted = convertBlockNode(block, normalizedMarkdown, definitions, schema)
    if (converted.length === 1 && hasBlockOffsets && typeof blockStart === 'number' && typeof blockEnd === 'number') {
      const pmNode = converted[0]
      const id = `b${i}`
      const meta: DriveSourceMeta = {
        id,
        sourceSlice: normalizedMarkdown.slice(blockStart, blockEnd),
        leadingSeparator: normalizedMarkdown.slice(prevEnd, blockStart),
        initialFingerprint: computeTipTapBlockFingerprint(pmNode),
      }
      nodes.push(attachSourceMeta(pmNode, meta))
      originalTopLevelIds.push(id)
      prevEnd = blockEnd
    } else {
      for (const pmNode of converted) {
        nodes.push(pmNode)
      }
      if (typeof blockEnd === 'number') prevEnd = blockEnd
    }
  }

  const lastEnd = topBlocks[topBlocks.length - 1]?.position?.end?.offset
  const trailingWhitespace = typeof lastEnd === 'number' ? normalizedMarkdown.slice(lastEnd) : ''

  return {
    nodes,
    leadingWhitespace,
    trailingWhitespace,
    originalTopLevelIds,
  }
}

/**
 * Parses any CommonMark / GFM / Frontmatter Markdown document into a TipTap ProseMirror
 * document with top-level source slice metadata and zero failure throws.
 */
export function parseMarkdownToTipTapDoc(markdown: string, schema: Schema): ParsedTipTapDocument {
  const hasBom = markdown.startsWith('\uFEFF')
  const withoutBom = hasBom ? markdown.slice(1) : markdown
  const lineEnding: '\n' | '\r\n' = withoutBom.includes('\r\n') ? '\r\n' : '\n'
  const normalized = withoutBom.replace(/\r\n/gu, '\n')
  const hasTrailingNewline = normalized.endsWith('\n')

  const tree = parseRemarkTree(normalized)
  const definitions = collectDefinitions(tree)
  const built = buildTopLevelBlocksWithMeta(tree, normalized, definitions, schema)
  const doc = schema.nodes.doc.create(null, built.nodes)

  return {
    doc,
    context: {
      originalMarkdown: markdown,
      hasBom,
      lineEnding,
      hasTrailingNewline,
      leadingWhitespace: built.leadingWhitespace,
      trailingWhitespace: built.trailingWhitespace,
      originalTopLevelIds: built.originalTopLevelIds,
    },
  }
}

function getMarkKey(mark: Mark): string {
  const name = mark.type.name
  if (name === 'link') {
    const href = typeof mark.attrs.href === 'string' ? mark.attrs.href : ''
    const title = typeof mark.attrs.title === 'string' ? mark.attrs.title : ''
    return `link:${href}\u0000${title}`
  }
  return name
}

function getSortedOuterMarks(marks: readonly Mark[]): Mark[] {
  return marks
    .filter((mark) => MARK_ORDER.has(mark.type.name))
    .sort((a, b) => (MARK_ORDER.get(a.type.name) ?? 99) - (MARK_ORDER.get(b.type.name) ?? 99))
}

function formatSafeImgTag(attrs: Record<string, unknown>, insideTableCell = false): string {
  const parts = [`src="${escapeHtmlAttr(String(attrs.src ?? ''), insideTableCell)}"`]
  if (typeof attrs.alt === 'string') {
    parts.push(`alt="${escapeHtmlAttr(attrs.alt, insideTableCell)}"`)
  }
  if (typeof attrs.title === 'string' && attrs.title.length > 0) {
    parts.push(`title="${escapeHtmlAttr(attrs.title, insideTableCell)}"`)
  }
  for (const dim of ['width', 'height'] as const) {
    const normalized = parsePositiveImageDimension(attrs[dim])
    if (normalized !== null) {
      parts.push(`${dim}="${String(normalized)}"`)
    }
  }
  const loading = parseDriveImageLoading(attrs.loading)
  if (loading !== null) {
    parts.push(`loading="${loading}"`)
  }
  const decoding = parseDriveImageDecoding(attrs.decoding)
  if (decoding !== null) {
    parts.push(`decoding="${decoding}"`)
  }
  const fetchPriority = parseDriveImageFetchPriority(attrs.fetchPriority)
  if (fetchPriority !== null) {
    parts.push(`fetchpriority="${fetchPriority}"`)
  }
  const referrerPolicy = parseDriveImageReferrerPolicy(attrs.referrerPolicy)
  if (referrerPolicy !== null) {
    parts.push(`referrerpolicy="${referrerPolicy}"`)
  }
  const crossOrigin = parseDriveImageCrossOrigin(attrs.crossOrigin)
  if (crossOrigin !== null) {
    parts.push(`crossorigin="${crossOrigin}"`)
  }
  return `<img ${parts.join(' ')}>`
}

function driveImageToMdast(node: ProseMirrorNode, insideTableCell = false): MdastNode {
  const attrs = node.attrs
  const src = typeof attrs.src === 'string' ? attrs.src : ''
  const alt = typeof attrs.alt === 'string' ? attrs.alt : null
  const title = typeof attrs.title === 'string' && attrs.title.length > 0 ? attrs.title : null
  const width = parsePositiveImageDimension(attrs.width)
  const height = parsePositiveImageDimension(attrs.height)
  const loading = parseDriveImageLoading(attrs.loading)
  const decoding = parseDriveImageDecoding(attrs.decoding)
  const fetchPriority = parseDriveImageFetchPriority(attrs.fetchPriority)
  const referrerPolicy = parseDriveImageReferrerPolicy(attrs.referrerPolicy)
  const crossOrigin = parseDriveImageCrossOrigin(attrs.crossOrigin)

  if (typeof attrs.rawHtmlTag === 'string' && attrs.rawHtmlTag.length > 0) {
    const parsedOriginal = parsePureSafeImgTag(attrs.rawHtmlTag)
    if (
      parsedOriginal
      && parsedOriginal.src === src
      && parsedOriginal.alt === alt
      && parsedOriginal.title === title
      && parsedOriginal.width === width
      && parsedOriginal.height === height
      && parsedOriginal.loading === loading
      && parsedOriginal.decoding === decoding
      && parsedOriginal.fetchPriority === fetchPriority
      && parsedOriginal.referrerPolicy === referrerPolicy
      && parsedOriginal.crossOrigin === crossOrigin
    ) {
      const safeRawHtml = insideTableCell && attrs.rawHtmlTag.includes('|')
        ? attrs.rawHtmlTag.replaceAll('|', '&#124;')
        : attrs.rawHtmlTag
      return { type: 'html', value: safeRawHtml }
    }
  }

  if (
    width !== null
    || height !== null
    || loading !== null
    || decoding !== null
    || fetchPriority !== null
    || referrerPolicy !== null
    || crossOrigin !== null
  ) {
    return { type: 'html', value: formatSafeImgTag(attrs, insideTableCell) }
  }

  if (typeof attrs.referenceId === 'string' && attrs.referenceId.length > 0) {
    const label = typeof attrs.referenceLabel === 'string' && attrs.referenceLabel.length > 0
      ? attrs.referenceLabel
      : attrs.referenceId
    const altText = alt ?? ''
    const rawRefType = attrs.referenceType
    const referenceType =
      (rawRefType === 'shortcut' || rawRefType === 'collapsed') && altText === label
        ? rawRefType
        : 'full'
    return {
      type: 'imageReference',
      identifier: attrs.referenceId,
      label,
      referenceType,
      alt: altText,
    }
  }

  return {
    type: 'image',
    url: src,
    alt: alt ?? '',
    title,
  }
}

type MarkedInlineItem = {
  readonly mdastNode: MdastNode
  readonly outerMarks: readonly Mark[]
}

function wrapMdastWithMark(mark: Mark, children: readonly MdastNode[]): MdastNode {
  switch (mark.type.name) {
    case 'bold':
      return { type: 'strong', children }
    case 'italic':
      return { type: 'emphasis', children }
    case 'strike':
      return { type: 'delete', children }
    case 'link':
      return {
        type: 'link',
        url: typeof mark.attrs.href === 'string' ? mark.attrs.href : '',
        title: typeof mark.attrs.title === 'string' && mark.attrs.title.length > 0 ? mark.attrs.title : null,
        children,
      }
    default:
      return children[0] ?? { type: 'text', value: '' }
  }
}

function groupMarkedInlineItems(items: readonly MarkedInlineItem[]): MdastNode[] {
  const result: MdastNode[] = []
  let index = 0

  while (index < items.length) {
    const current = items[index]
    if (current.outerMarks.length === 0) {
      result.push(current.mdastNode)
      index++
      continue
    }

    const headMark = current.outerMarks[0]
    const headKey = getMarkKey(headMark)
    const grouped: MarkedInlineItem[] = []

    while (
      index < items.length
      && items[index].outerMarks.length > 0
      && getMarkKey(items[index].outerMarks[0]) === headKey
    ) {
      grouped.push({
        mdastNode: items[index].mdastNode,
        outerMarks: items[index].outerMarks.slice(1),
      })
      index++
    }

    result.push(wrapMdastWithMark(headMark, groupMarkedInlineItems(grouped)))
  }

  return result
}

function escapeUnescapedTablePipes(value: string): string {
  return value.replace(/(\\*)(\|)/gu, (_match, slashes: string) => (
    slashes.length % 2 === 1 ? `${slashes}|` : `${slashes}\\|`
  ))
}

function escapeInlineCodeHtmlForTableCell(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('|', '&#124;')
    .replaceAll('\\', '&#92;')
    .replaceAll('`', '&#96;')
    .replaceAll('*', '&#42;')
    .replaceAll('_', '&#95;')
    .replaceAll('~', '&#126;')
    .replaceAll('[', '&#91;')
    .replaceAll(']', '&#93;')
    .replaceAll(':', '&#58;')
    .replaceAll('@', '&#64;')
}

function convertProseMirrorInlineChildren(
  parentNode: ProseMirrorNode,
  insideTableCell = false,
): MdastNode[] {
  const items: MarkedInlineItem[] = []

  parentNode.forEach((child) => {
    const outerMarks = getSortedOuterMarks(child.marks)
    if (child.isText) {
      const value = child.text ?? ''
      if (value.length === 0) return
      const hasCodeMark = child.marks.some((mark) => mark.type.name === 'code')
      if (hasCodeMark && insideTableCell && /(?:^|[^\\])(?:\\\\)*\\\|/u.test(value)) {
        items.push({
          mdastNode: { type: 'html', value: `<code>${escapeInlineCodeHtmlForTableCell(value)}</code>` },
          outerMarks,
        })
        return
      }
      items.push({
        mdastNode: hasCodeMark ? { type: 'inlineCode', value } : { type: 'text', value },
        outerMarks,
      })
      return
    }

    switch (child.type.name) {
      case 'hardBreak':
        items.push({
          mdastNode: insideTableCell ? { type: 'html', value: '<br>' } : { type: 'break' },
          outerMarks: [],
        })
        break
      case 'driveImage':
        items.push({
          mdastNode: driveImageToMdast(child, insideTableCell),
          outerMarks,
        })
        break
      case 'rawMarkdownInline':
      case 'htmlCommentInline': {
        const raw = String(child.attrs.raw ?? '')
        items.push({
          mdastNode: {
            type: 'html',
            value: insideTableCell ? escapeUnescapedTablePipes(raw) : raw,
          },
          outerMarks,
        })
        break
      }
      default: {
        const text = child.textContent
        if (text.length > 0) {
          items.push({ mdastNode: { type: 'text', value: text }, outerMarks })
        }
        break
      }
    }
  })

  return groupMarkedInlineItems(items)
}

function convertProseMirrorListItem(itemNode: ProseMirrorNode, isTask: boolean): MdastNode {
  const children: MdastNode[] = []
  itemNode.forEach((child) => {
    children.push(convertProseMirrorBlockToMdast(child))
  })
  const nonParagraphNestedListOnly =
    itemNode.childCount === 2
    && (itemNode.lastChild?.type.name === 'bulletList'
      || itemNode.lastChild?.type.name === 'orderedList'
      || itemNode.lastChild?.type.name === 'taskList')
  const spread = itemNode.childCount > 1 && !nonParagraphNestedListOnly
  return {
    type: 'listItem',
    checked: isTask ? Boolean(itemNode.attrs.checked) : null,
    spread,
    children,
  }
}

function convertProseMirrorTableToMdast(tableNode: ProseMirrorNode): MdastNode {
  const rows: MdastNode[] = []
  let maxCols = 0
  tableNode.forEach((row) => {
    maxCols = Math.max(maxCols, row.childCount)
  })

  const align: (string | null)[] = Array.from({ length: maxCols }, () => null)

  tableNode.forEach((row) => {
    const cells: MdastNode[] = []
    for (let col = 0; col < row.childCount; col++) {
      const cell = row.child(col)
      const cellAlign = normalizeTableAlign(cell.attrs.textAlign ?? cell.attrs.align)
      if (cellAlign && align[col] === null) {
        align[col] = cellAlign
      }

      const cellInlineNodes: MdastNode[] = []
      cell.forEach((block, _offset, blockIndex) => {
        if (blockIndex > 0) {
          cellInlineNodes.push({ type: 'html', value: '<br>' })
        }
        if (block.type.name === 'paragraph' || block.type.name === 'heading') {
          cellInlineNodes.push(...convertProseMirrorInlineChildren(block, true))
        } else {
          const text = block.textContent
          if (text.length > 0) cellInlineNodes.push({ type: 'text', value: text })
        }
      })

      cells.push({ type: 'tableCell', children: cellInlineNodes })
    }
    rows.push({ type: 'tableRow', children: cells })
  })

  return {
    type: 'table',
    align,
    children: rows,
  }
}

function convertProseMirrorBlockToMdast(node: ProseMirrorNode): MdastNode {
  switch (node.type.name) {
    case 'paragraph':
      return {
        type: 'paragraph',
        children: convertProseMirrorInlineChildren(node),
      }
    case 'heading':
      return {
        type: 'heading',
        depth: typeof node.attrs.level === 'number' ? Math.min(6, Math.max(1, node.attrs.level)) : 1,
        children: convertProseMirrorInlineChildren(node),
      }
    case 'horizontalRule':
      return { type: 'thematicBreak' }
    case 'blockquote': {
      const children: MdastNode[] = []
      node.forEach((child) => {
        children.push(convertProseMirrorBlockToMdast(child))
      })
      return { type: 'blockquote', children }
    }
    case 'codeBlock':
      return {
        type: 'code',
        lang: typeof node.attrs.language === 'string' && node.attrs.language.length > 0
          ? node.attrs.language
          : null,
        meta: typeof node.attrs.meta === 'string' && node.attrs.meta.length > 0
          ? node.attrs.meta
          : null,
        value: node.textContent,
      }
    case 'bulletList':
    case 'orderedList':
    case 'taskList': {
      const ordered = node.type.name === 'orderedList'
      const isTask = node.type.name === 'taskList'
      const items: MdastNode[] = []
      node.forEach((item) => {
        items.push(convertProseMirrorListItem(item, isTask))
      })
      const spread = items.some((item) => Boolean(item.spread))
      const start = ordered && typeof node.attrs.start === 'number' && Number.isInteger(node.attrs.start) && node.attrs.start >= 0
        ? node.attrs.start
        : 1
      return {
        type: 'list',
        ordered,
        ...(ordered ? { start } : {}),
        spread,
        children: items,
      }
    }
    case 'table':
      return convertProseMirrorTableToMdast(node)
    case 'rawMarkdownBlock':
    case 'htmlCommentBlock':
      return {
        type: 'html',
        value: String(node.attrs.raw ?? ''),
      }
    default:
      return {
        type: 'paragraph',
        children: node.textContent.length > 0 ? [{ type: 'text', value: node.textContent }] : [],
      }
  }
}

function serializeSingleProseMirrorBlock(node: ProseMirrorNode): string {
  const cached = serializedBlockCache.get(node)
  if (cached !== undefined) return cached

  let serialized: string
  if (node.type.name === 'rawMarkdownBlock' || node.type.name === 'htmlCommentBlock') {
    serialized = String(node.attrs.raw ?? '')
  } else {
    const mdastBlock = convertProseMirrorBlockToMdast(node)
    const stringified = String(
      remarkStringifier.stringify({ type: 'root', children: [mdastBlock] } as never),
    )
    serialized = stringified.replace(/\n$/u, '')
  }
  serializedBlockCache.set(node, serialized)
  return serialized
}

function getOriginalIndexById(context: TipTapDocumentContext): ReadonlyMap<string, number> {
  let cached = originalIndexByIdCache.get(context)
  if (!cached) {
    cached = new Map<string, number>()
    context.originalTopLevelIds.forEach((id, index) => {
      cached!.set(id, index)
    })
    originalIndexByIdCache.set(context, cached)
  }
  return cached
}

type SerializedEntry = {
  readonly text: string
  readonly unchanged: boolean
  readonly originalIndex: number | null
  readonly leadingSeparator: string
  readonly docChildIndex: number
}

/**
 * Serializes a TipTap ProseMirror document back into Markdown, returning untouched
 * top-level blocks byte-for-byte via their original `sourceSlice` and separators.
 */
export function serializeTipTapDocToMarkdown(
  doc: ProseMirrorNode,
  context: TipTapDocumentContext,
  options?: { readonly docChanged?: boolean },
): string {
  if (options?.docChanged === false) {
    return context.originalMarkdown
  }

  if (
    doc.childCount === 1
    && doc.child(0).type.name === 'paragraph'
    && doc.child(0).childCount === 0
    && !isDriveSourceMeta(doc.child(0).attrs.__sourceMeta)
  ) {
    return context.originalTopLevelIds.length === 0
      ? context.originalMarkdown
      : (context.hasBom ? '\uFEFF' : '')
  }

  const originalIndexById = getOriginalIndexById(context)

  const claimedIds = new Set<string>()
  const entries: SerializedEntry[] = []

  for (let i = 0; i < doc.childCount; i++) {
    const child = doc.child(i)
    const meta = isDriveSourceMeta(child.attrs.__sourceMeta) ? child.attrs.__sourceMeta : null
    const isUnchangedCandidate =
      meta !== null
      && !claimedIds.has(meta.id)
      && originalIndexById.has(meta.id)
      && computeTipTapBlockFingerprint(child) === meta.initialFingerprint

    if (isUnchangedCandidate && meta) {
      claimedIds.add(meta.id)
      entries.push({
        text: meta.sourceSlice,
        unchanged: true,
        originalIndex: originalIndexById.get(meta.id) ?? null,
        leadingSeparator: meta.leadingSeparator,
        docChildIndex: i,
      })
      continue
    }

    const serialized = serializeSingleProseMirrorBlock(child)
    if (serialized.length === 0 && child.type.name === 'paragraph' && child.childCount === 0) {
      continue
    }
    entries.push({
      text: serialized,
      unchanged: false,
      originalIndex: null,
      leadingSeparator: '\n\n',
      docChildIndex: i,
    })
  }

  if (entries.length === 0) {
    return context.hasBom ? '\uFEFF' : ''
  }

  let result = ''
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (i === 0) {
      let preservedLead: string
      if (entry.unchanged && entry.docChildIndex === 0 && entry.originalIndex === 0) {
        preservedLead = entry.leadingSeparator
      } else if (context.originalTopLevelIds.length === 0) {
        const lastNewlineIndex = context.leadingWhitespace.lastIndexOf('\n')
        preservedLead = lastNewlineIndex >= 0
          ? context.leadingWhitespace.slice(0, lastNewlineIndex + 1)
          : ''
      } else {
        preservedLead = context.leadingWhitespace
      }
      result += preservedLead + entry.text
      continue
    }

    const prev = entries[i - 1]
    const preservedAdjacency =
      prev.unchanged
      && entry.unchanged
      && prev.docChildIndex + 1 === entry.docChildIndex
      && prev.originalIndex !== null
      && entry.originalIndex === prev.originalIndex + 1
    result += (preservedAdjacency ? entry.leadingSeparator : '\n\n') + entry.text
  }

  const last = entries[entries.length - 1]
  const preservedTail =
    last.unchanged
    && last.docChildIndex === doc.childCount - 1
    && last.originalIndex === context.originalTopLevelIds.length - 1
  if (preservedTail) {
    result += context.trailingWhitespace
  } else if (context.hasTrailingNewline) {
    result += '\n'
  }

  const withLineEndings = context.lineEnding === '\r\n' ? result.replace(/\n/gu, '\r\n') : result
  return context.hasBom ? `\uFEFF${withLineEndings}` : withLineEndings
}

function isBareAutolinkLiteral(node: MdastNode, normalizedMarkdown: string): boolean {
  if (node.type !== 'link') return false
  const start = node.position?.start?.offset
  const end = node.position?.end?.offset
  if (typeof start !== 'number' || typeof end !== 'number') return false
  const slice = normalizedMarkdown.slice(start, end)
  return !slice.startsWith('[') && !slice.startsWith('<')
}

function containsExplicitMarkdownSyntax(
  ast: MdastNode,
  pmDoc: ProseMirrorNode,
  normalizedMarkdown: string,
): boolean {
  const astBlocks = ast.children ?? []
  if (astBlocks.length === 0) return false

  // Any non-paragraph converted block or marked/non-text inline node indicates explicit markup
  let hasNonPlainBlock = false
  let hasExplicitInlineMarkup = false
  pmDoc.forEach((block) => {
    if (block.type.name !== 'paragraph') {
      hasNonPlainBlock = true
      return
    }
    block.forEach((inline) => {
      if (!inline.isText || inline.marks.length > 0) {
        hasExplicitInlineMarkup = true
      }
    })
  })

  if (hasNonPlainBlock) return true
  if (!hasExplicitInlineMarkup) return false

  // If the only markup detected came from GFM bare URL/email autolink literals, treat as plain text
  let hasNonBareMarkup = false
  const visitInline = (node: MdastNode): void => {
    if (hasNonBareMarkup) return
    switch (node.type) {
      case 'root':
      case 'paragraph':
        for (const child of node.children ?? []) visitInline(child)
        break
      case 'text':
        if (hasDanglingImageReference(node.value ?? '')) {
          hasNonBareMarkup = true
        }
        break
      case 'html':
        if (classifyHtmlFragment(node.value ?? '') !== 'text') {
          hasNonBareMarkup = true
        }
        break
      case 'link':
        if (!isBareAutolinkLiteral(node, normalizedMarkdown)) {
          hasNonBareMarkup = true
        }
        break
      default:
        hasNonBareMarkup = true
        break
    }
  }
  visitInline(ast)
  return hasNonBareMarkup
}

/**
 * Parses pasted `text/plain` content into a ProseMirror `Slice` when it contains
 * explicit Markdown syntax; returns `null` for plain text so default paste applies.
 */
export function parsePastedMarkdownFragment(text: string, schema: Schema): Slice | null {
  if (!text || text.trim().length === 0) return null
  const normalized = text.replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n')

  try {
    const ast = parseRemarkTree(normalized)
    const definitions = collectDefinitions(ast)
    const blocks: ProseMirrorNode[] = []
    for (const block of ast.children ?? []) {
      blocks.push(...convertBlockNode(block, normalized, definitions, schema))
    }
    if (blocks.length === 0) return null

    const doc = schema.nodes.doc.create(null, blocks)
    if (!containsExplicitMarkdownSyntax(ast, doc, normalized)) {
      return null
    }

    const singleInlineParagraph =
      doc.childCount === 1
      && doc.child(0).type.name === 'paragraph'
      && !normalized.replace(/\n+$/u, '').includes('\n')
    if (singleInlineParagraph) {
      return new Slice(Fragment.from(doc.child(0)), 1, 1)
    }
    return new Slice(doc.content, 0, 0)
  } catch {
    return null
  }
}
