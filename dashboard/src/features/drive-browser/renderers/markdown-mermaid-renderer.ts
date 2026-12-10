import type { Mermaid, MermaidConfig } from 'mermaid'

export type DriveMermaidApi = Pick<Mermaid, 'initialize' | 'render'>
export type DriveMermaidLoader = () => Promise<DriveMermaidApi>

type RenderDriveMermaidDiagramsInput = {
  readonly root: HTMLElement
  readonly signal?: AbortSignal
  readonly loadMermaid?: DriveMermaidLoader
}

type RenderDriveMermaidSvgInput = {
  readonly source: string
  readonly root: HTMLElement
  readonly signal?: AbortSignal
  readonly loadMermaid?: DriveMermaidLoader
}

const MERMAID_SOURCE_SELECTOR = 'pre > code.language-mermaid'
const MERMAID_DIAGRAM_SELECTOR = '[data-drive-mermaid-diagram="true"]'
const MERMAID_ERROR_SELECTOR = '[data-drive-mermaid-error="true"]'
const MERMAID_SECURE_CONFIG_KEYS = [
  'secure',
  'securityLevel',
  'startOnLoad',
  'maxTextSize',
  'suppressErrorRendering',
  'maxEdges',
  'theme',
  'themeVariables',
  'themeCSS',
  'fontFamily',
  'htmlLabels',
]
const MERMAID_THEME_TOKENS = [
  '--background',
  '--foreground',
  '--muted',
  '--border',
  '--accent',
  '--accent-foreground',
  '--surface-secondary',
] as const

const MERMAID_SVG_CACHE_MAX_ENTRIES = 64

let nextMermaidDiagramId = 1
let mermaidRenderQueue: Promise<void> = Promise.resolve()
let mermaidThemeCache = new WeakMap<
  Document,
  { readonly key: string; readonly variables: Record<string, string | boolean> }
>()
const mermaidSvgCache = new Map<string, string>()

export function resetDriveMermaidThemeCache(): void {
  mermaidThemeCache = new WeakMap()
  mermaidSvgCache.clear()
}

export async function renderDriveMermaidDiagrams({
  root,
  signal,
  loadMermaid = loadMermaidModule,
}: RenderDriveMermaidDiagramsInput): Promise<boolean> {
  const restored = restoreDriveMermaidDiagrams(root)
  const codeBlocks = Array.from(root.querySelectorAll<HTMLElement>(MERMAID_SOURCE_SELECTOR))
  if (codeBlocks.length === 0 || signal?.aborted) return restored

  let mutated = restored
  let mermaid: DriveMermaidApi
  try {
    mermaid = await loadMermaid()
  } catch {
    if (!signal?.aborted) {
      codeBlocks.forEach((code) => {
        const pre = code.parentElement
        if (pre?.tagName === 'PRE' && pre.isConnected) {
          showMermaidRenderError(pre)
          mutated = true
        }
      })
    }
    return mutated
  }
  if (signal?.aborted) return mutated
  const config = createDriveMermaidConfig(root)
  const useCache = loadMermaid === loadMermaidModule
  const configCacheKey = useCache ? buildMermaidConfigCacheKey(config) : null

  for (const code of codeBlocks) {
    if (signal?.aborted) return mutated
    const source = code.textContent ?? ''
    const pre = code.parentElement
    if (!pre || pre.tagName !== 'PRE') continue
    try {
      const svg = await renderMermaidMarkup(mermaid, config, source, signal, configCacheKey)
      if (signal?.aborted || !pre.isConnected) return mutated
      replaceMermaidSourceWithDiagram(pre, svg)
      mutated = true
    } catch {
      if (signal?.aborted || !pre.isConnected) return mutated
      showMermaidRenderError(pre)
      mutated = true
    }
  }
  return mutated
}

export async function renderDriveMermaidSvg({
  source,
  root,
  signal,
  loadMermaid = loadMermaidModule,
}: RenderDriveMermaidSvgInput): Promise<SVGSVGElement> {
  throwIfAborted(signal)
  const mermaid = await loadMermaid()
  throwIfAborted(signal)
  const config = createDriveMermaidConfig(root)
  const configCacheKey = loadMermaid === loadMermaidModule ? buildMermaidConfigCacheKey(config) : null
  const svgMarkup = await renderMermaidMarkup(mermaid, config, source, signal, configCacheKey)
  throwIfAborted(signal)
  return parseDriveMermaidSvg(root.ownerDocument, svgMarkup)
}

export function restoreDriveMermaidDiagrams(root: HTMLElement): boolean {
  const diagrams = root.querySelectorAll<HTMLElement>(MERMAID_DIAGRAM_SELECTOR)
  const errors = root.querySelectorAll<HTMLElement>(MERMAID_ERROR_SELECTOR)
  if (diagrams.length === 0 && errors.length === 0) return false
  diagrams.forEach((diagram) => {
    const source = diagram.querySelector<HTMLElement>('pre[data-drive-mermaid-source="true"]')
    if (!source) {
      diagram.remove()
      return
    }
    restoreMermaidSource(source)
    diagram.replaceWith(source)
  })
  errors.forEach((error) => error.remove())
  return true
}

export function createDriveMermaidConfig(root: HTMLElement): MermaidConfig {
  const themeVariables = resolveMermaidThemeVariables(root)
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    secure: MERMAID_SECURE_CONFIG_KEYS,
    htmlLabels: false,
    fontFamily: root.ownerDocument.defaultView?.getComputedStyle(root.ownerDocument.body).fontFamily || undefined,
    theme: themeVariables ? 'base' : 'neutral',
    ...(themeVariables ? { themeVariables } : {}),
    flowchart: {
      htmlLabels: false,
      useMaxWidth: false,
    },
    sequence: {
      useMaxWidth: false,
    },
  }
}

function resolveMermaidThemeVariables(root: HTMLElement): Record<string, string | boolean> | null {
  const document = root.ownerDocument
  const view = document.defaultView
  if (!view) return null
  const styles = view.getComputedStyle(document.documentElement)
  const tokens = new Map<string, string>()
  const tokenValues: string[] = []
  for (const token of MERMAID_THEME_TOKENS) {
    const value = styles.getPropertyValue(token).trim()
    if (!value) return null
    tokens.set(token, value)
    tokenValues.push(value)
  }
  const cacheKey = tokenValues.join('\0')
  const cached = mermaidThemeCache.get(document)
  if (cached && cached.key === cacheKey) {
    return cached.variables
  }
  const background = tokens.get('--background')
  if (!background) return null
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  const colors = new Map<string, string>()
  for (const [token, value] of tokens) {
    const color = cssColorToOpaqueHex(context, value, background)
    if (!color) return null
    colors.set(token, color)
  }
  const color = (token: typeof MERMAID_THEME_TOKENS[number]) => colors.get(token)!
  const variables: Record<string, string | boolean> = {
    background: color('--background'),
    primaryColor: color('--surface-secondary'),
    primaryTextColor: color('--foreground'),
    primaryBorderColor: color('--border'),
    secondaryColor: color('--surface-secondary'),
    secondaryTextColor: color('--foreground'),
    secondaryBorderColor: color('--border'),
    tertiaryColor: color('--background'),
    tertiaryTextColor: color('--foreground'),
    tertiaryBorderColor: color('--border'),
    lineColor: color('--muted'),
    textColor: color('--foreground'),
    noteBkgColor: color('--surface-secondary'),
    noteTextColor: color('--foreground'),
    noteBorderColor: color('--border'),
    mainBkg: color('--background'),
    actorBkg: color('--background'),
    actorBorder: color('--border'),
    actorTextColor: color('--foreground'),
    signalColor: color('--muted'),
    signalTextColor: color('--foreground'),
    labelBoxBkgColor: color('--surface-secondary'),
    labelBoxBorderColor: color('--border'),
    labelTextColor: color('--foreground'),
    loopTextColor: color('--foreground'),
    activationBkgColor: color('--accent'),
    activationBorderColor: color('--accent-foreground'),
  }
  mermaidThemeCache.set(document, { key: cacheKey, variables })
  return variables
}

function cssColorToOpaqueHex(
  context: CanvasRenderingContext2D,
  value: string,
  background: string,
): string | null {
  try {
    context.clearRect(0, 0, 1, 1)
    context.fillStyle = background
    context.fillRect(0, 0, 1, 1)
    context.fillStyle = value
    context.fillRect(0, 0, 1, 1)
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
    return `#${toHex(red)}${toHex(green)}${toHex(blue)}`
  } catch {
    return null
  }
}

function toHex(value: number): string {
  return value.toString(16).padStart(2, '0')
}

function parseDriveMermaidSvg(document: Document, svgMarkup: string): SVGSVGElement {
  const template = document.createElement('template')
  template.innerHTML = svgMarkup.trim()
  const svg = template.content.querySelector('svg')
  if (!svg) throw new Error('Mermaid did not return an SVG.')

  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', svg.querySelector('title')?.textContent?.trim() || 'Mermaid 流程图')
  svg.style.removeProperty('max-width')
  svg.classList.add('mx-auto', 'h-auto', 'w-auto', 'max-w-none')
  return svg
}

function replaceMermaidSourceWithDiagram(pre: HTMLElement, svgMarkup: string): void {
  const document = pre.ownerDocument
  const svg = parseDriveMermaidSvg(document, svgMarkup)

  const diagram = document.createElement('figure')
  diagram.dataset.driveMermaidDiagram = 'true'
  diagram.className = 'mx-0 my-4 max-w-full overflow-x-auto rounded-md bg-surface-secondary/40 p-4'
  const rendered = document.createElement('div')
  rendered.dataset.driveMermaidRendered = 'true'
  rendered.className = 'min-w-fit'
  rendered.append(svg)
  diagram.append(rendered)

  pre.replaceWith(diagram)
  pre.dataset.driveMermaidSource = 'true'
  pre.setAttribute('aria-hidden', 'true')
  pre.classList.add('hidden')
  diagram.append(pre)
}

function showMermaidRenderError(pre: HTMLElement): void {
  const error = pre.ownerDocument.createElement('p')
  error.dataset.driveMermaidError = 'true'
  error.className = 'text-sm text-danger'
  error.setAttribute('role', 'status')
  error.textContent = '无法渲染流程图，已显示源码。'
  pre.before(error)
}

function restoreMermaidSource(source: HTMLElement): void {
  source.removeAttribute('data-drive-mermaid-source')
  source.removeAttribute('aria-hidden')
  source.classList.remove('hidden')
}

function buildMermaidConfigCacheKey(config: MermaidConfig): string {
  return JSON.stringify([config.theme, config.fontFamily ?? '', config.themeVariables ?? null])
}

function getCachedMermaidSvg(key: string): string | undefined {
  const cached = mermaidSvgCache.get(key)
  if (cached !== undefined) {
    mermaidSvgCache.delete(key)
    mermaidSvgCache.set(key, cached)
  }
  return cached
}

function setCachedMermaidSvg(key: string, svg: string): void {
  mermaidSvgCache.delete(key)
  mermaidSvgCache.set(key, svg)
  if (mermaidSvgCache.size > MERMAID_SVG_CACHE_MAX_ENTRIES) {
    const oldestKey = mermaidSvgCache.keys().next().value
    if (oldestKey !== undefined) mermaidSvgCache.delete(oldestKey)
  }
}

function renderMermaidMarkup(
  mermaid: DriveMermaidApi,
  config: MermaidConfig,
  source: string,
  signal?: AbortSignal,
  configCacheKey: string | null = null,
): Promise<string> {
  const cacheKey = configCacheKey !== null ? `${configCacheKey}\0${source}` : null
  if (cacheKey !== null) {
    const cached = getCachedMermaidSvg(cacheKey)
    if (cached !== undefined) return Promise.resolve(cached)
  }
  return enqueueMermaidRender(async () => {
    throwIfAborted(signal)
    if (cacheKey !== null) {
      const cached = getCachedMermaidSvg(cacheKey)
      if (cached !== undefined) return cached
    }
    mermaid.initialize(config)
    const result = await mermaid.render(`drive-mermaid-${nextMermaidDiagramId++}`, source)
    if (cacheKey !== null) setCachedMermaidSvg(cacheKey, result.svg)
    return result.svg
  })
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  if (typeof signal.throwIfAborted === 'function') {
    signal.throwIfAborted()
    return
  }
  throw new DOMException('Aborted', 'AbortError')
}

function enqueueMermaidRender<T>(task: () => Promise<T>): Promise<T> {
  const result = mermaidRenderQueue.then(task, task)
  mermaidRenderQueue = result.then(() => undefined, () => undefined)
  return result
}

async function loadMermaidModule(): Promise<DriveMermaidApi> {
  return (await import('mermaid')).default
}
