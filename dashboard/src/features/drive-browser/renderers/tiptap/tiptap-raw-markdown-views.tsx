import { useEffect, useState } from 'react'
import {
  Button,
  Chip,
  FieldError,
  Input,
  Label,
  Modal,
  Popover,
  TextArea,
  TextField,
} from '@heroui/react'
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react'
import { cn } from '@/lib/utils'
import { useDriveTipTapEditorContext } from './tiptap-editor-context'
import type {
  RawMarkdownBlockKind,
  RawMarkdownInlineKind,
} from './tiptap-schema-extensions'

const BLOCK_KIND_LABELS: Record<RawMarkdownBlockKind, string> = {
  frontmatter: 'Frontmatter',
  html: 'HTML 片段',
  'footnote-definition': '脚注定义',
  definition: '引用定义',
  markdown: '原始 Markdown',
}

const INLINE_KIND_LABELS: Record<RawMarkdownInlineKind, string> = {
  html: 'HTML 片段',
  'footnote-reference': '脚注引用',
  'link-reference': '引用链接',
  'image-reference': '引用图片',
  markdown: '原始 Markdown',
}

function resolveBlockKind(value: unknown): RawMarkdownBlockKind {
  if (typeof value === 'string' && value in BLOCK_KIND_LABELS) {
    return value as RawMarkdownBlockKind
  }
  return 'markdown'
}

function resolveInlineKind(value: unknown): RawMarkdownInlineKind {
  if (typeof value === 'string' && value in INLINE_KIND_LABELS) {
    return value as RawMarkdownInlineKind
  }
  return 'markdown'
}

/**
 * Custom TipTap NodeView for unmodeled block-level Markdown/HTML passthrough nodes.
 * Always renders raw source strictly as plain React text (never innerHTML) and excludes UI chrome from comments.
 */
export function DriveRawMarkdownBlockView({
  editor,
  node,
  selected,
  updateAttributes,
  deleteNode,
}: NodeViewProps) {
  const { readOnly } = useDriveTipTapEditorContext()
  const isReadOnly = readOnly || !editor.isEditable

  const raw = typeof node.attrs.raw === 'string' ? node.attrs.raw : ''
  const kind = resolveBlockKind(node.attrs.kind)
  const kindLabel = BLOCK_KIND_LABELS[kind]
  const label =
    typeof node.attrs.label === 'string' && node.attrs.label.trim().length > 0
      ? node.attrs.label.trim()
      : null

  const [editOpen, setEditOpen] = useState(false)
  const [draft, setDraft] = useState(raw)

  useEffect(() => {
    if (isReadOnly) {
      setEditOpen(false)
    }
  }, [isReadOnly])

  const isDraftEmpty = draft.trim().length === 0

  const handleOpenEdit = () => {
    setDraft(raw)
    setEditOpen(true)
  }

  const handleSave = () => {
    if (draft.trim().length === 0) return
    updateAttributes({ raw: draft })
    setEditOpen(false)
  }

  const handleDelete = () => {
    setEditOpen(false)
    deleteNode()
    editor.commands.focus()
  }

  return (
    <NodeViewWrapper
      data-drive-raw-markdown-block="true"
      data-drive-markdown-comment-excluded="true"
      data-kind={kind}
      data-selected={selected ? 'true' : undefined}
      contentEditable={false}
      className={cn(
        'my-3 rounded-lg border border-border bg-surface-secondary/50 p-3 text-foreground',
        selected && 'ring-2 ring-accent ring-offset-2',
      )}
    >
      <div
        data-drive-markdown-comment-excluded="true"
        data-drive-tiptap-node-ui="true"
        className="flex flex-wrap items-center justify-between gap-2"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Chip size="sm" variant="secondary">
            {kindLabel}
          </Chip>
          {label && label !== kindLabel ? (
            <span className="truncate text-xs text-muted">{label}</span>
          ) : null}
        </div>
        {!isReadOnly ? (
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="tertiary"
              onPress={handleOpenEdit}
            >
              编辑源码
            </Button>
            <Button
              type="button"
              variant="danger-soft"
              onPress={handleDelete}
            >
              删除
            </Button>
          </div>
        ) : null}
      </div>

      <pre
        data-drive-raw-markdown-preview="true"
        data-drive-markdown-comment-excluded="true"
        className="mt-2 mb-0 max-h-48 overflow-auto rounded-md border border-border bg-surface p-2.5 font-mono text-xs leading-5 whitespace-pre-wrap break-words text-foreground"
      >
        <code>{raw}</code>
      </pre>

      {!isReadOnly && editOpen ? (
        <Modal.Backdrop isOpen={editOpen} onOpenChange={setEditOpen}>
          <Modal.Container size="lg">
            <Modal.Dialog data-drive-markdown-comment-excluded="true">
              <Modal.CloseTrigger />
              <Modal.Header className="gap-1 pe-8">
                <Modal.Heading className="wrap-anywhere">
                  {/^[A-Za-z]/u.test(kindLabel) ? `编辑 ${kindLabel} 源码` : `编辑${kindLabel}源码`}
                </Modal.Heading>
              </Modal.Header>
              <Modal.Body className="space-y-3">
                <TextField className="w-full" name="raw" isInvalid={isDraftEmpty}>
                  <Label>{kindLabel}源码</Label>
                  <TextArea
                    autoFocus
                    variant="secondary"
                    rows={8}
                    fullWidth
                    className="font-mono text-xs"
                    value={draft}
                    onChange={(event) => setDraft(event.currentTarget.value)}
                  />
                  {isDraftEmpty ? (
                    <FieldError>源码不能为空，如需移除请点击删除。</FieldError>
                  ) : null}
                </TextField>
              </Modal.Body>
              <Modal.Footer className="flex-wrap">
                <Button
                  type="button"
                  variant="secondary"
                  onPress={() => setEditOpen(false)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  isDisabled={isDraftEmpty}
                  onPress={handleSave}
                >
                  保存
                </Button>
              </Modal.Footer>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      ) : null}
    </NodeViewWrapper>
  )
}

/**
 * Custom TipTap NodeView for unmodeled inline Markdown/HTML passthrough nodes.
 * Displays an inert monospace pill and opens a HeroUI Popover to edit or delete when editable.
 */
export function DriveRawMarkdownInlineView({
  editor,
  node,
  selected,
  updateAttributes,
  deleteNode,
}: NodeViewProps) {
  const { readOnly } = useDriveTipTapEditorContext()
  const isReadOnly = readOnly || !editor.isEditable

  const raw = typeof node.attrs.raw === 'string' ? node.attrs.raw : ''
  const kind = resolveInlineKind(node.attrs.kind)
  const kindLabel = INLINE_KIND_LABELS[kind]

  const [popoverOpen, setPopoverOpen] = useState(false)
  const [draft, setDraft] = useState(raw)
  const [multilineMode, setMultilineMode] = useState(false)

  useEffect(() => {
    if (isReadOnly) {
      setPopoverOpen(false)
    }
  }, [isReadOnly])

  const isDraftEmpty = draft.trim().length === 0

  const handleOpenChange = (open: boolean) => {
    if (open) {
      setDraft(raw)
      setMultilineMode(raw.includes('\n'))
    }
    setPopoverOpen(open)
  }

  const handleSave = () => {
    if (draft.trim().length === 0) return
    updateAttributes({ raw: draft })
    setPopoverOpen(false)
  }

  const handleDelete = () => {
    setPopoverOpen(false)
    deleteNode()
    editor.commands.focus()
  }

  if (isReadOnly) {
    return (
      <NodeViewWrapper
        as="span"
        data-drive-raw-markdown-inline="true"
        data-drive-markdown-comment-excluded="true"
        data-kind={kind}
        data-selected={selected ? 'true' : undefined}
        contentEditable={false}
        className={cn(
          'inline-flex max-w-full items-center rounded-sm border border-border bg-surface-secondary px-1.5 py-0.5 align-baseline font-mono text-xs text-foreground',
          selected && 'ring-2 ring-accent ring-offset-1',
        )}
      >
        {raw || kindLabel}
      </NodeViewWrapper>
    )
  }

  return (
    <NodeViewWrapper
      as="span"
      data-drive-raw-markdown-inline="true"
      data-drive-markdown-comment-excluded="true"
      data-kind={kind}
      data-selected={selected ? 'true' : undefined}
      contentEditable={false}
      className="inline-block align-baseline"
    >
      <Popover isOpen={popoverOpen} onOpenChange={handleOpenChange}>
        <Button
          type="button"
          size="sm"
          variant="tertiary"
          data-drive-tiptap-node-ui="true"
          aria-label={`编辑${kindLabel}：${raw || kindLabel}`}
          className={cn(
            'inline-flex h-auto min-h-0 max-w-full rounded-sm border border-border bg-surface-secondary px-1.5 py-0.5 align-baseline font-mono text-xs font-normal text-foreground',
            selected && 'ring-2 ring-accent ring-offset-1',
          )}
        >
          {raw || kindLabel}
        </Button>
        <Popover.Content
          placement="bottom"
          className="w-80 max-w-[calc(100vw-2rem)]"
          data-drive-markdown-comment-excluded="true"
        >
          <Popover.Dialog
            data-drive-markdown-comment-excluded="true"
            className="space-y-3 p-3"
          >
            <Popover.Heading className="text-sm font-medium">
              编辑{kindLabel}
            </Popover.Heading>
            <TextField className="w-full" name="raw" isInvalid={isDraftEmpty}>
              <Label>{kindLabel}源码</Label>
              {multilineMode ? (
                <TextArea
                  autoFocus
                  variant="secondary"
                  rows={3}
                  fullWidth
                  className="font-mono text-xs"
                  value={draft}
                  onChange={(event) => setDraft(event.currentTarget.value)}
                />
              ) : (
                <Input
                  autoFocus
                  variant="secondary"
                  fullWidth
                  className="font-mono text-xs"
                  value={draft}
                  onChange={(event) => setDraft(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault()
                      handleSave()
                    }
                  }}
                />
              )}
              {isDraftEmpty ? (
                <FieldError>源码不能为空，如需移除请点击删除。</FieldError>
              ) : null}
            </TextField>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="danger-soft"
                onPress={handleDelete}
              >
                删除
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  onPress={() => setPopoverOpen(false)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  isDisabled={isDraftEmpty}
                  onPress={handleSave}
                >
                  保存
                </Button>
              </div>
            </div>
          </Popover.Dialog>
        </Popover.Content>
      </Popover>
    </NodeViewWrapper>
  )
}

/**
 * Hidden block NodeView for HTML comments; excluded from rendered text and comment measurement.
 */
export function DriveHtmlCommentBlockView({ node }: NodeViewProps) {
  const raw = typeof node.attrs.raw === 'string' ? node.attrs.raw : ''
  return (
    <NodeViewWrapper
      as="div"
      hidden
      aria-hidden="true"
      data-drive-html-comment-block="true"
      data-drive-markdown-comment-excluded="true"
      data-raw={raw}
      contentEditable={false}
    />
  )
}

/**
 * Hidden inline NodeView for HTML comments; excluded from rendered text and comment measurement.
 */
export function DriveHtmlCommentInlineView({ node }: NodeViewProps) {
  const raw = typeof node.attrs.raw === 'string' ? node.attrs.raw : ''
  return (
    <NodeViewWrapper
      as="span"
      hidden
      aria-hidden="true"
      data-drive-html-comment-inline="true"
      data-drive-markdown-comment-excluded="true"
      data-raw={raw}
      contentEditable={false}
    />
  )
}
