import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { Button, ListBox, Select, type Key } from '@heroui/react'
import { NodeSelection } from '@tiptap/pm/state'
import {
  NodeViewContent,
  NodeViewWrapper,
  type NodeViewProps,
} from '@tiptap/react'
import { cn } from '@/lib/utils'
import { useDriveTipTapEditorContext } from './tiptap-editor-context'

type CodeLanguageOption = {
  readonly id: string
  readonly label: string
}

const PLAIN_LANGUAGE_KEY = '__plain__'

const COMMON_CODE_LANGUAGE_OPTIONS: readonly CodeLanguageOption[] = [
  { id: PLAIN_LANGUAGE_KEY, label: '纯文本' },
  { id: 'mermaid', label: 'Mermaid' },
  { id: 'typescript', label: 'TypeScript' },
  { id: 'javascript', label: 'JavaScript' },
  { id: 'tsx', label: 'TSX' },
  { id: 'jsx', label: 'JSX' },
  { id: 'python', label: 'Python' },
  { id: 'java', label: 'Java' },
  { id: 'go', label: 'Go' },
  { id: 'rust', label: 'Rust' },
  { id: 'sql', label: 'SQL' },
  { id: 'bash', label: 'Bash' },
  { id: 'json', label: 'JSON' },
  { id: 'yaml', label: 'YAML' },
  { id: 'toml', label: 'TOML' },
  { id: 'html', label: 'HTML' },
  { id: 'css', label: 'CSS' },
  { id: 'markdown', label: 'Markdown' },
  { id: 'diff', label: 'Diff' },
  { id: 'xml', label: 'XML' },
  { id: 'c', label: 'C' },
  { id: 'cpp', label: 'C++' },
]

/**
 * Custom TipTap NodeView for fenced code blocks with language selection and safe Mermaid preview toggling.
 */
export function DriveCodeBlockView({
  editor,
  getPos,
  node,
  selected,
  updateAttributes,
}: NodeViewProps) {
  const {
    readOnly,
    registerMermaidPreviewElement,
    notifyEditorUpdate,
    renderMermaidSvg,
  } = useDriveTipTapEditorContext()

  const isReadOnly = readOnly || !editor.isEditable
  const language = typeof node.attrs.language === 'string' ? node.attrs.language : ''
  const trimmedLanguage = language.trim()
  const isMermaid = trimmedLanguage.toLowerCase() === 'mermaid'

  const matchedLanguageOption = useMemo(
    () =>
      trimmedLanguage.length > 0
        ? COMMON_CODE_LANGUAGE_OPTIONS.find(
            (option) =>
              option.id !== PLAIN_LANGUAGE_KEY &&
              option.id.toLowerCase() === trimmedLanguage.toLowerCase(),
          ) ?? null
        : null,
    [trimmedLanguage],
  )
  const selectedLanguageKey =
    trimmedLanguage.length > 0
      ? (matchedLanguageOption?.id ?? trimmedLanguage)
      : PLAIN_LANGUAGE_KEY

  const [mermaidViewMode, setMermaidViewMode] = useState<'preview' | 'source'>('preview')
  const [mermaidError, setMermaidError] = useState(false)

  const containerRef = useRef<HTMLDivElement | null>(null)
  const svgHostRef = useRef<HTMLDivElement | null>(null)
  const lastRenderedSvgRef = useRef<{
    readonly source: string
    readonly renderMermaidSvg: typeof renderMermaidSvg
    readonly svg: SVGSVGElement
  } | null>(null)
  const sourceRef = useRef(node.textContent)
  sourceRef.current = node.textContent
  const previousIsMermaidRef = useRef(isMermaid)

  useEffect(() => {
    if (!previousIsMermaidRef.current && isMermaid) {
      setMermaidViewMode('preview')
      setMermaidError(false)
    } else if (previousIsMermaidRef.current && !isMermaid) {
      setMermaidError(false)
    }
    previousIsMermaidRef.current = isMermaid
  }, [isMermaid])

  const isMermaidPreviewActive = isMermaid && mermaidViewMode === 'preview' && !mermaidError

  useEffect(() => {
    if (!isMermaidPreviewActive) return
    const element = containerRef.current
    if (!element) return
    const unregister = registerMermaidPreviewElement(element, () => sourceRef.current)
    notifyEditorUpdate()
    return () => {
      unregister()
      notifyEditorUpdate()
    }
  }, [isMermaidPreviewActive, registerMermaidPreviewElement, notifyEditorUpdate])

  useLayoutEffect(() => {
    const host = svgHostRef.current
    if (!isMermaidPreviewActive) {
      host?.replaceChildren()
      return
    }
    if (!host) return

    const source = node.textContent
    if (source.trim().length === 0) {
      host.replaceChildren()
      return
    }

    const cached = lastRenderedSvgRef.current
    if (
      cached &&
      cached.source === source &&
      cached.renderMermaidSvg === renderMermaidSvg
    ) {
      host.replaceChildren(cached.svg.cloneNode(true))
      setMermaidError(false)
      notifyEditorUpdate()
      return
    }

    const controller = new AbortController()
    let active = true
    const root = containerRef.current ?? host

    void renderMermaidSvg({
      source,
      root,
      signal: controller.signal,
    })
      .then((svg) => {
        if (!active || controller.signal.aborted) return
        lastRenderedSvgRef.current = {
          source,
          renderMermaidSvg,
          svg: svg.cloneNode(true) as SVGSVGElement,
        }
        host.replaceChildren(svg)
        setMermaidError(false)
        notifyEditorUpdate()
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return
        host.replaceChildren()
        setMermaidError(true)
        setMermaidViewMode('source')
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [isMermaidPreviewActive, node.textContent, renderMermaidSvg, notifyEditorUpdate])

  const languageOptions = useMemo(() => {
    if (trimmedLanguage.length === 0 || matchedLanguageOption) {
      return COMMON_CODE_LANGUAGE_OPTIONS
    }
    return [
      COMMON_CODE_LANGUAGE_OPTIONS[0]!,
      { id: trimmedLanguage, label: trimmedLanguage },
      ...COMMON_CODE_LANGUAGE_OPTIONS.slice(1),
    ]
  }, [matchedLanguageOption, trimmedLanguage])

  const handleLanguageChange = (nextValue: Key | Key[] | null) => {
    if (isReadOnly || nextValue == null || Array.isArray(nextValue)) return
    const nextKey = String(nextValue)
    if (nextKey === selectedLanguageKey) return
    const nextLanguage = nextKey === PLAIN_LANGUAGE_KEY ? null : nextKey
    setMermaidError(false)
    if ((nextLanguage ?? '').trim().toLowerCase() === 'mermaid') {
      setMermaidViewMode('preview')
    }
    updateAttributes({ language: nextLanguage })
  }

  const handleToggleMermaidMode = () => {
    if (isMermaidPreviewActive) {
      setMermaidError(false)
      setMermaidViewMode('source')
      return
    }
    setMermaidError(false)
    setMermaidViewMode('preview')
  }

  const selectCodeBlockNode = () => {
    if (editor.isDestroyed) return
    const pos = getPos()
    if (typeof pos !== 'number' || pos < 0 || pos >= editor.state.doc.content.size) {
      return
    }
    if (editor.state.doc.nodeAt(pos)?.type.name !== 'codeBlock') {
      return
    }
    const { selection } = editor.state
    if (!(selection instanceof NodeSelection && selection.from === pos)) {
      editor.commands.setNodeSelection(pos)
    }
    if (editor.isEditable) {
      editor.view.focus()
    }
  }

  const handleMermaidDiagramEvent = (event: ReactMouseEvent<HTMLElement>) => {
    event.stopPropagation()
    selectCodeBlockNode()
  }

  return (
    <NodeViewWrapper
      ref={containerRef}
      data-drive-code-block="true"
      data-language={trimmedLanguage || undefined}
      data-mermaid-mode={isMermaid ? (isMermaidPreviewActive ? 'preview' : 'source') : undefined}
      className={cn(
        'my-4 overflow-hidden rounded-md border border-border bg-surface-secondary',
        selected && 'ring-2 ring-accent ring-offset-2',
      )}
    >
      <div
        data-drive-markdown-comment-excluded="true"
        data-drive-tiptap-node-ui="true"
        contentEditable={false}
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-secondary px-3 py-1.5"
      >
        <Select
          aria-label="代码块语言"
          className="w-40"
          isDisabled={isReadOnly}
          value={selectedLanguageKey}
          onChange={handleLanguageChange}
        >
          <Select.Trigger>
            <Select.Value />
            <Select.Indicator />
          </Select.Trigger>
          <Select.Popover data-drive-markdown-comment-excluded="true">
            <ListBox>
              {languageOptions.map((option) => (
                <ListBox.Item key={option.id} id={option.id} textValue={option.label}>
                  {option.label}
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              ))}
            </ListBox>
          </Select.Popover>
        </Select>

        {isMermaid ? (
          <Button
            type="button"
            variant="tertiary"
            onPress={handleToggleMermaidMode}
          >
            {isMermaidPreviewActive ? (isReadOnly ? '查看源码' : '编辑源码') : '预览'}
          </Button>
        ) : null}
      </div>

      {isMermaid && mermaidError ? (
        <p
          role="status"
          data-drive-mermaid-error="true"
          data-drive-markdown-comment-excluded="true"
          contentEditable={false}
          className="m-0 border-b border-border bg-surface px-3 py-2 text-sm text-danger"
        >
          无法渲染流程图，已显示源码。
        </p>
      ) : null}

      {isMermaidPreviewActive ? (
        <figure
          data-drive-mermaid-diagram="true"
          data-drive-markdown-comment-excluded="true"
          contentEditable={false}
          onMouseDown={handleMermaidDiagramEvent}
          onClick={handleMermaidDiagramEvent}
          className="m-0 max-w-full overflow-x-auto bg-surface-secondary/40 p-4"
        >
          {node.textContent.trim().length === 0 ? (
            <p className="m-0 text-center text-sm text-muted">
              暂无流程图内容
            </p>
          ) : null}
          <div
            ref={svgHostRef}
            data-drive-mermaid-rendered="true"
            className="min-w-fit"
          />
        </figure>
      ) : null}

      <pre
        hidden={isMermaidPreviewActive}
        aria-hidden={isMermaidPreviewActive ? 'true' : undefined}
        data-drive-markdown-comment-excluded={isMermaidPreviewActive ? 'true' : undefined}
        className={cn(
          'm-0 overflow-auto bg-surface-secondary p-4 font-mono text-sm leading-6 text-foreground',
          isMermaidPreviewActive && 'hidden',
        )}
      >
        <NodeViewContent<'code'>
          as="code"
          className={trimmedLanguage ? `language-${trimmedLanguage}` : undefined}
        />
      </pre>
    </NodeViewWrapper>
  )
}
