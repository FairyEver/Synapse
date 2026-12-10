import {
  Button,
  ButtonGroup,
  Dropdown,
  FieldError,
  Input,
  Label,
  Modal,
  Separator,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Toolbar,
  type Key,
  type Selection,
} from '@heroui/react'
import { CellSelection, isInTable, selectedRect } from '@tiptap/pm/tables'
import { redoDepth, undoDepth } from '@tiptap/pm/history'
import type { ResolvedPos } from '@tiptap/pm/model'
import { useEditorState, type Editor } from '@tiptap/react'
import {
  Bold,
  ChevronDown,
  Code,
  Code2,
  Columns,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Pilcrow,
  Quote,
  Redo2,
  Rows,
  Strikethrough,
  Table,
  Trash2,
  Undo2,
  type LucideIcon,
} from 'lucide-react'
import { memo, useEffect, useMemo, useState, type FormEvent } from 'react'

type BlockTypeKey = 'paragraph' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
type InlineMarkKey = 'bold' | 'italic' | 'strike' | 'code'
type ListTypeKey = 'bulletList' | 'orderedList' | 'taskList'

const BLOCK_TYPE_OPTIONS: readonly {
  readonly id: BlockTypeKey
  readonly label: string
  readonly icon: LucideIcon
}[] = [
  { id: 'paragraph', label: '正文', icon: Pilcrow },
  { id: 'h1', label: '标题 1', icon: Heading1 },
  { id: 'h2', label: '标题 2', icon: Heading2 },
  { id: 'h3', label: '标题 3', icon: Heading3 },
  { id: 'h4', label: '标题 4', icon: Heading4 },
  { id: 'h5', label: '标题 5', icon: Heading5 },
  { id: 'h6', label: '标题 6', icon: Heading6 },
]

const ALLOWED_LINK_SCHEMES = new Set([
  'http',
  'https',
  'mailto',
  'tel',
  'ftp',
  'ftps',
])
const URI_SCHEME_PREFIX_RE = /^([a-z][a-z0-9+.-]*):/iu

function isSafeLinkUrl(value: string): boolean {
  const normalized = value.trim().replace(/[\u0000-\u0020\u007f]+/gu, '')
  if (!normalized) return false
  const schemeMatch = URI_SCHEME_PREFIX_RE.exec(normalized)
  if (schemeMatch) {
    return ALLOWED_LINK_SCHEMES.has(schemeMatch[1].toLowerCase())
  }
  if (/^(?:\/|\.\/|\.\.\/|#)/u.test(normalized)) {
    return true
  }
  return !/^[^/?#]*:/u.test(normalized)
}

type ToolbarEditorState = {
  readonly blockType: BlockTypeKey
  readonly isBold: boolean
  readonly isItalic: boolean
  readonly isStrike: boolean
  readonly isCode: boolean
  readonly listType: ListTypeKey | null
  readonly isBlockquote: boolean
  readonly isCodeBlock: boolean
  readonly isLink: boolean
  readonly isInTable: boolean
  readonly canUndo: boolean
  readonly canRedo: boolean
  readonly canAddRowBefore: boolean
  readonly canAddRowAfter: boolean
  readonly canDeleteRow: boolean
  readonly canAddColumnBefore: boolean
  readonly canAddColumnAfter: boolean
  readonly canDeleteColumn: boolean
  readonly canDeleteTable: boolean
}

const IDLE_TOOLBAR_STATE: ToolbarEditorState = Object.freeze({
  blockType: 'paragraph',
  isBold: false,
  isItalic: false,
  isStrike: false,
  isCode: false,
  listType: null,
  isBlockquote: false,
  isCodeBlock: false,
  isLink: false,
  isInTable: false,
  canUndo: false,
  canRedo: false,
  canAddRowBefore: false,
  canAddRowAfter: false,
  canDeleteRow: false,
  canAddColumnBefore: false,
  canAddColumnAfter: false,
  canDeleteColumn: false,
  canDeleteTable: false,
})

function areToolbarStatesEqual(
  prev: ToolbarEditorState,
  next: ToolbarEditorState | null,
): boolean {
  if (!next) return false
  return (
    prev === next ||
    (prev.blockType === next.blockType &&
      prev.isBold === next.isBold &&
      prev.isItalic === next.isItalic &&
      prev.isStrike === next.isStrike &&
      prev.isCode === next.isCode &&
      prev.listType === next.listType &&
      prev.isBlockquote === next.isBlockquote &&
      prev.isCodeBlock === next.isCodeBlock &&
      prev.isLink === next.isLink &&
      prev.isInTable === next.isInTable &&
      prev.canUndo === next.canUndo &&
      prev.canRedo === next.canRedo &&
      prev.canAddRowBefore === next.canAddRowBefore &&
      prev.canAddRowAfter === next.canAddRowAfter &&
      prev.canDeleteRow === next.canDeleteRow &&
      prev.canAddColumnBefore === next.canAddColumnBefore &&
      prev.canAddColumnAfter === next.canAddColumnAfter &&
      prev.canDeleteColumn === next.canDeleteColumn &&
      prev.canDeleteTable === next.canDeleteTable)
  )
}

function hasTableAncestor($pos: ResolvedPos): boolean {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.spec.tableRole === 'table') return true
  }
  return false
}

function getBlockTypeLabel(key: BlockTypeKey): string {
  return BLOCK_TYPE_OPTIONS.find((item) => item.id === key)?.label ?? '正文'
}

export type DriveTipTapToolbarProps = {
  readonly editor: Editor | null
  readonly canEdit: boolean
  readonly sourceMode: boolean
  readonly uploadingImage: boolean
  readonly canInsertImage: boolean
  readonly onSourceModeChange: (nextSourceMode: boolean) => void
  readonly onInsertImageClick: () => void
}

/**
 * HeroUI v3 editor formatting toolbar for `DriveTipTapRenderer`.
 * Includes inline/block formatting, link editor modal, contextual table controls, and rich-text/source toggle.
 */
export const DriveTipTapToolbar = memo(function DriveTipTapToolbar({
  editor,
  canEdit,
  sourceMode,
  uploadingImage,
  canInsertImage,
  onSourceModeChange,
  onInsertImageClick,
}: DriveTipTapToolbarProps) {
  const [linkModalOpen, setLinkModalOpen] = useState(false)
  const [linkHref, setLinkHref] = useState('')
  const [linkText, setLinkText] = useState('')
  const [initialLinkText, setInitialLinkText] = useState('')
  const [hasActiveLink, setHasActiveLink] = useState(false)
  const [linkError, setLinkError] = useState<string | null>(null)

  const formatDisabled = !canEdit || sourceMode || !editor

  useEffect(() => {
    if (formatDisabled) {
      setLinkModalOpen(false)
    }
  }, [formatDisabled])

  const editorState = useEditorState({
    editor,
    selector: ({ editor: activeEditor }) => {
      if (!activeEditor || activeEditor.isDestroyed || sourceMode || !canEdit) {
        return IDLE_TOOLBAR_STATE
      }

      const pmState = activeEditor.state
      const selection = pmState.selection

      let blockType: BlockTypeKey = 'paragraph'
      let listType: ListTypeKey | null = null
      let isBold = false
      let isItalic = false
      let isStrike = false
      let isCode = false
      let isLink = false
      let isBlockquote = false
      let isCodeBlock = false
      let isInTableFlag = false
      let canDeleteTable = false
      let tableNode: import('@tiptap/pm/model').Node | null = null
      let rowNode: import('@tiptap/pm/model').Node | null = null
      let cellNode: import('@tiptap/pm/model').Node | null = null

      if (selection.empty) {
        const $from = selection.$from
        let hasBulletList = false
        let hasOrderedList = false
        let hasTaskList = false
        for (let depth = $from.depth; depth > 0; depth--) {
          const ancestor = $from.node(depth)
          const typeName = ancestor.type.name
          if (typeName === 'heading' && blockType === 'paragraph') {
            const level = Number(ancestor.attrs.level)
            if (level >= 1 && level <= 6) {
              blockType = `h${level}` as BlockTypeKey
            }
          } else if (typeName === 'bulletList') {
            hasBulletList = true
          } else if (typeName === 'orderedList') {
            hasOrderedList = true
          } else if (typeName === 'taskList') {
            hasTaskList = true
          } else if (typeName === 'blockquote') {
            isBlockquote = true
          } else if (typeName === 'codeBlock') {
            isCodeBlock = true
          } else if (typeName === 'tableCell' || typeName === 'tableHeader') {
            if (!cellNode) cellNode = ancestor
          } else if (typeName === 'tableRow') {
            if (!rowNode) rowNode = ancestor
          } else if (typeName === 'table') {
            isInTableFlag = true
            canDeleteTable = true
            if (!tableNode) tableNode = ancestor
          }
        }
        listType = hasBulletList
          ? 'bulletList'
          : hasOrderedList
            ? 'orderedList'
            : hasTaskList
              ? 'taskList'
              : null
        const marks = pmState.storedMarks ?? $from.marks()
        for (const mark of marks) {
          switch (mark.type.name) {
            case 'bold':
              isBold = true
              break
            case 'italic':
              isItalic = true
              break
            case 'strike':
              isStrike = true
              break
            case 'code':
              isCode = true
              break
            case 'link':
              isLink = true
              break
          }
        }
      } else {
        for (const level of [1, 2, 3, 4, 5, 6] as const) {
          if (activeEditor.isActive('heading', { level })) {
            blockType = `h${level}` as BlockTypeKey
            break
          }
        }
        listType = activeEditor.isActive('bulletList')
          ? 'bulletList'
          : activeEditor.isActive('orderedList')
            ? 'orderedList'
            : activeEditor.isActive('taskList')
              ? 'taskList'
              : null
        isBold = activeEditor.isActive('bold')
        isItalic = activeEditor.isActive('italic')
        isStrike = activeEditor.isActive('strike')
        isCode = activeEditor.isActive('code')
        isBlockquote = activeEditor.isActive('blockquote')
        isCodeBlock = activeEditor.isActive('codeBlock')
        isLink = activeEditor.isActive('link')
        canDeleteTable = hasTableAncestor(selection.$anchor)
        isInTableFlag = canDeleteTable || activeEditor.isActive('table')
      }

      const inTableCells = selection.empty ? cellNode !== null : isInTable(pmState)
      let canDeleteRow = false
      let canDeleteColumn = false
      if (inTableCells) {
        if (
          !(selection instanceof CellSelection) &&
          tableNode !== null &&
          rowNode !== null &&
          cellNode !== null &&
          (cellNode.attrs.colspan ?? 1) === 1 &&
          (cellNode.attrs.rowspan ?? 1) === 1
        ) {
          canDeleteRow = tableNode.childCount > 1
          canDeleteColumn = rowNode.childCount > 1
        } else {
          try {
            const rect = selectedRect(pmState)
            canDeleteRow = !(rect.top === 0 && rect.bottom === rect.map.height)
            canDeleteColumn = !(rect.left === 0 && rect.right === rect.map.width)
          } catch {
            canDeleteRow = false
            canDeleteColumn = false
          }
        }
      }

      return {
        blockType,
        isBold,
        isItalic,
        isStrike,
        isCode,
        listType,
        isBlockquote,
        isCodeBlock,
        isLink,
        isInTable: inTableCells || isInTableFlag,
        canUndo: undoDepth(pmState) > 0,
        canRedo: redoDepth(pmState) > 0,
        canAddRowBefore: inTableCells,
        canAddRowAfter: inTableCells,
        canDeleteRow,
        canAddColumnBefore: inTableCells,
        canAddColumnAfter: inTableCells,
        canDeleteColumn,
        canDeleteTable,
      }
    },
    equalityFn: areToolbarStatesEqual,
  })

  const state = editorState ?? IDLE_TOOLBAR_STATE

  const inlineKeys = useMemo(() => {
    const keys = new Set<Key>()
    if (state.isBold) keys.add('bold')
    if (state.isItalic) keys.add('italic')
    if (state.isStrike) keys.add('strike')
    if (state.isCode) keys.add('code')
    return keys
  }, [state.isBold, state.isItalic, state.isStrike, state.isCode])

  const listKeys = useMemo(() => {
    const keys = new Set<Key>()
    if (state.listType) keys.add(state.listType)
    return keys
  }, [state.listType])

  const blockSelectedKeys = useMemo(
    () => [state.blockType] as const,
    [state.blockType],
  )

  const handleBlockTypeSelection = (keys: Selection) => {
    if (formatDisabled || keys === 'all') return
    const selectedKey = Array.from(keys)[0]
    if (typeof selectedKey !== 'string') return
    if (selectedKey === 'paragraph') {
      editor.chain().focus().setParagraph().run()
      return
    }
    const levelMatch = /^h([1-6])$/u.exec(selectedKey)
    if (!levelMatch) return
    const level = Number(levelMatch[1]) as 1 | 2 | 3 | 4 | 5 | 6
    editor.chain().focus().setHeading({ level }).run()
  }

  const handleInlineSelectionChange = (nextKeys: Set<Key>) => {
    if (formatDisabled) return
    const inlineOrder: readonly InlineMarkKey[] = ['bold', 'italic', 'strike', 'code']
    for (const key of inlineOrder) {
      if (nextKeys.has(key) === inlineKeys.has(key)) continue
      switch (key) {
        case 'bold':
          editor.chain().focus().toggleBold().run()
          break
        case 'italic':
          editor.chain().focus().toggleItalic().run()
          break
        case 'strike':
          editor.chain().focus().toggleStrike().run()
          break
        case 'code':
          editor.chain().focus().toggleCode().run()
          break
      }
    }
  }

  const handleListSelectionChange = (nextKeys: Set<Key>) => {
    if (formatDisabled) return
    const currentKey = state.listType ?? undefined
    const targetKey = Array.from(nextKeys).find(
      (key) => key !== currentKey,
    ) as ListTypeKey | undefined
    const toggleKey = targetKey ?? currentKey
    if (!toggleKey) return
    switch (toggleKey) {
      case 'bulletList':
        editor.chain().focus().toggleBulletList().run()
        break
      case 'orderedList':
        editor.chain().focus().toggleOrderedList().run()
        break
      case 'taskList':
        editor.chain().focus().toggleTaskList().run()
        break
    }
  }

  const handleOpenLinkModal = () => {
    if (formatDisabled) return
    const existingHref =
      typeof editor.getAttributes('link').href === 'string'
        ? editor.getAttributes('link').href
        : ''
    const isLinkActive = editor.isActive('link')
    if (isLinkActive) {
      editor.chain().extendMarkRange('link').run()
    }
    const { from, to } = editor.state.selection
    const selectedText =
      from < to ? editor.state.doc.textBetween(from, to, ' ') : ''
    setLinkHref(existingHref)
    setLinkText(selectedText)
    setInitialLinkText(selectedText)
    setHasActiveLink(isLinkActive)
    setLinkError(null)
    setLinkModalOpen(true)
  }

  const handleLinkSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (!editor || formatDisabled) return
    const trimmedHref = linkHref.trim()
    if (!trimmedHref) {
      if (hasActiveLink) {
        editor.chain().focus().unsetLink().run()
        setLinkModalOpen(false)
        return
      }
      setLinkError('请输入链接地址。')
      return
    }
    if (!isSafeLinkUrl(trimmedHref)) {
      setLinkError('不支持该链接协议。')
      return
    }

    const { from, to } = editor.state.selection
    const trimmedText = linkText.trim()
    const applied =
      from < to && trimmedText === initialLinkText.trim()
        ? editor.chain().focus().setLink({ href: trimmedHref }).run()
        : editor
            .chain()
            .focus()
            .insertContent({
              type: 'text',
              text: trimmedText || trimmedHref,
              marks: [{ type: 'link', attrs: { href: trimmedHref } }],
            })
            .run()
    if (!applied) {
      setLinkError('不支持该链接协议。')
      return
    }
    setLinkModalOpen(false)
  }

  const handleRemoveLink = () => {
    if (!editor || formatDisabled) return
    editor.chain().focus().extendMarkRange('link').unsetLink().run()
    setLinkModalOpen(false)
  }

  return (
    <div
      data-drive-tiptap-toolbar="true"
      data-drive-markdown-comment-excluded="true"
      className="shrink-0 border-b border-border bg-surface"
    >
      <div className="flex flex-nowrap items-center gap-2 overflow-x-auto px-3 py-1.5 md:flex-wrap md:justify-between md:overflow-visible">
        <Toolbar
          aria-label="文档格式工具栏"
          className="flex shrink-0 flex-nowrap items-center gap-1.5 md:shrink md:flex-wrap"
        >
          <ButtonGroup size="sm" variant="tertiary" isDisabled={formatDisabled}>
            <Button
              type="button"
              isIconOnly
              aria-label="撤销"
              isDisabled={formatDisabled || !state.canUndo}
              onPress={() => editor?.chain().focus().undo().run()}
            >
              <Undo2 />
            </Button>
            <Button
              type="button"
              isIconOnly
              aria-label="重做"
              isDisabled={formatDisabled || !state.canRedo}
              onPress={() => editor?.chain().focus().redo().run()}
            >
              <ButtonGroup.Separator />
              <Redo2 />
            </Button>
          </ButtonGroup>

          <Separator orientation="vertical" className="h-5" />

          <Dropdown>
            <Button
              type="button"
              size="sm"
              variant="outline"
              isDisabled={formatDisabled}
              aria-label={`段落与标题层级：${getBlockTypeLabel(state.blockType)}`}
            >
              <Pilcrow data-icon="inline-start" aria-hidden="true" />
              {getBlockTypeLabel(state.blockType)}
              <ChevronDown data-icon="inline-end" aria-hidden="true" />
            </Button>
            <Dropdown.Popover data-drive-markdown-comment-excluded="true">
              <Dropdown.Menu
                aria-label="段落与标题层级"
                selectionMode="single"
                selectedKeys={blockSelectedKeys}
                onSelectionChange={handleBlockTypeSelection}
              >
                <Dropdown.Section>
                  {BLOCK_TYPE_OPTIONS.map((option) => {
                    const OptionIcon = option.icon
                    return (
                      <Dropdown.Item
                        key={option.id}
                        id={option.id}
                        textValue={option.label}
                      >
                        <Dropdown.ItemIndicator />
                        <OptionIcon
                          aria-hidden="true"
                          className="size-4 shrink-0 text-muted"
                        />
                        <Label>{option.label}</Label>
                      </Dropdown.Item>
                    )
                  })}
                </Dropdown.Section>
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>

          <Separator orientation="vertical" className="h-5" />

          <ToggleButtonGroup
            aria-label="行内格式"
            size="sm"
            selectionMode="multiple"
            selectedKeys={inlineKeys}
            isDisabled={formatDisabled}
            onSelectionChange={handleInlineSelectionChange}
          >
            <ToggleButton isIconOnly id="bold" aria-label="加粗">
              <Bold />
            </ToggleButton>
            <ToggleButton isIconOnly id="italic" aria-label="斜体">
              <ToggleButtonGroup.Separator />
              <Italic />
            </ToggleButton>
            <ToggleButton isIconOnly id="strike" aria-label="删除线">
              <ToggleButtonGroup.Separator />
              <Strikethrough />
            </ToggleButton>
            <ToggleButton isIconOnly id="code" aria-label="行内代码">
              <ToggleButtonGroup.Separator />
              <Code />
            </ToggleButton>
          </ToggleButtonGroup>

          <Separator orientation="vertical" className="h-5" />

          <ToggleButtonGroup
            aria-label="列表"
            size="sm"
            selectionMode="single"
            selectedKeys={listKeys}
            isDisabled={formatDisabled}
            onSelectionChange={handleListSelectionChange}
          >
            <ToggleButton isIconOnly id="bulletList" aria-label="无序列表">
              <List />
            </ToggleButton>
            <ToggleButton isIconOnly id="orderedList" aria-label="有序列表">
              <ToggleButtonGroup.Separator />
              <ListOrdered />
            </ToggleButton>
            <ToggleButton isIconOnly id="taskList" aria-label="任务列表">
              <ToggleButtonGroup.Separator />
              <ListTodo />
            </ToggleButton>
          </ToggleButtonGroup>

          <Separator orientation="vertical" className="h-5" />

          <ToggleButton
            size="sm"
            variant="ghost"
            isIconOnly
            aria-label="引用"
            isSelected={state.isBlockquote}
            isDisabled={formatDisabled}
            onPress={() => editor?.chain().focus().toggleBlockquote().run()}
          >
            <Quote />
          </ToggleButton>
          <ToggleButton
            size="sm"
            variant="ghost"
            isIconOnly
            aria-label="代码块"
            isSelected={state.isCodeBlock}
            isDisabled={formatDisabled}
            onPress={() => editor?.chain().focus().toggleCodeBlock().run()}
          >
            <Code2 />
          </ToggleButton>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            isIconOnly
            aria-label="分割线"
            isDisabled={formatDisabled}
            onPress={() => editor?.chain().focus().setHorizontalRule().run()}
          >
            <Minus />
          </Button>
          <Button
            type="button"
            size="sm"
            variant={state.isLink ? 'secondary' : 'ghost'}
            isIconOnly
            aria-label="链接"
            aria-haspopup="dialog"
            isDisabled={formatDisabled}
            onPress={handleOpenLinkModal}
          >
            <Link2 aria-hidden="true" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            isDisabled={formatDisabled || uploadingImage || !canInsertImage}
            onPress={onInsertImageClick}
          >
            <ImagePlus data-icon="inline-start" />
            插入图片
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            isIconOnly
            aria-label="插入表格"
            isDisabled={formatDisabled}
            onPress={() =>
              editor
                ?.chain()
                .focus()
                .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                .run()
            }
          >
            <Table />
          </Button>
        </Toolbar>

        <ButtonGroup size="sm" className="shrink-0" aria-label="编辑模式切换">
          <Button
            type="button"
            variant={!sourceMode ? 'secondary' : 'tertiary'}
            aria-pressed={!sourceMode}
            onPress={() => {
              if (sourceMode) onSourceModeChange(false)
            }}
          >
            富文本
          </Button>
          <Button
            type="button"
            variant={sourceMode ? 'secondary' : 'tertiary'}
            aria-pressed={sourceMode}
            onPress={() => {
              if (!sourceMode) onSourceModeChange(true)
            }}
          >
            <ButtonGroup.Separator />
            源码
          </Button>
        </ButtonGroup>
      </div>

      {!sourceMode && canEdit && state.isInTable ? (
        <div
          data-drive-tiptap-table-toolbar="true"
          data-drive-markdown-comment-excluded="true"
          className="overflow-x-auto border-t border-separator bg-surface-secondary/50 px-3 py-1 md:overflow-visible"
        >
          <Toolbar aria-label="表格操作" className="flex w-max flex-nowrap items-center gap-1.5 md:w-auto md:flex-wrap">
            <Button
              type="button"
              size="sm"
              variant="tertiary"
              isDisabled={!state.canAddRowBefore}
              onPress={() => editor?.chain().focus().addRowBefore().run()}
            >
              <Rows data-icon="inline-start" />
              上方插行
            </Button>
            <Button
              type="button"
              size="sm"
              variant="tertiary"
              isDisabled={!state.canAddRowAfter}
              onPress={() => editor?.chain().focus().addRowAfter().run()}
            >
              下方插行
            </Button>
            <Button
              type="button"
              size="sm"
              variant="tertiary"
              isDisabled={!state.canDeleteRow}
              onPress={() => editor?.chain().focus().deleteRow().run()}
            >
              删除行
            </Button>
            <Separator orientation="vertical" className="h-4" />
            <Button
              type="button"
              size="sm"
              variant="tertiary"
              isDisabled={!state.canAddColumnBefore}
              onPress={() => editor?.chain().focus().addColumnBefore().run()}
            >
              <Columns data-icon="inline-start" />
              左侧插列
            </Button>
            <Button
              type="button"
              size="sm"
              variant="tertiary"
              isDisabled={!state.canAddColumnAfter}
              onPress={() => editor?.chain().focus().addColumnAfter().run()}
            >
              右侧插列
            </Button>
            <Button
              type="button"
              size="sm"
              variant="tertiary"
              isDisabled={!state.canDeleteColumn}
              onPress={() => editor?.chain().focus().deleteColumn().run()}
            >
              删除列
            </Button>
            <Separator orientation="vertical" className="h-4" />
            <Button
              type="button"
              size="sm"
              variant="danger-soft"
              isDisabled={!state.canDeleteTable}
              onPress={() => editor?.chain().focus().deleteTable().run()}
            >
              <Trash2 data-icon="inline-start" />
              删除表格
            </Button>
          </Toolbar>
        </div>
      ) : null}

      <Modal.Backdrop isOpen={linkModalOpen} onOpenChange={setLinkModalOpen}>
        <Modal.Container size="md">
          <Modal.Dialog data-drive-markdown-comment-excluded="true">
            <Modal.CloseTrigger />
            <form className="flex min-h-0 flex-1 flex-col" onSubmit={handleLinkSubmit}>
              <Modal.Header className="gap-1 pe-8">
                <Modal.Heading className="wrap-anywhere">编辑链接</Modal.Heading>
              </Modal.Header>
              <Modal.Body className="space-y-3">
                <TextField
                  className="w-full"
                  name="href"
                  isInvalid={Boolean(linkError)}
                >
                  <Label>链接地址</Label>
                  <Input
                    autoFocus
                    variant="secondary"
                    fullWidth
                    value={linkHref}
                    placeholder="https://example.com"
                    onChange={(event) => {
                      setLinkHref(event.currentTarget.value)
                      setLinkError(null)
                    }}
                  />
                  {linkError ? <FieldError>{linkError}</FieldError> : null}
                </TextField>
                <TextField className="w-full" name="text">
                  <Label>显示文本</Label>
                  <Input
                    variant="secondary"
                    fullWidth
                    value={linkText}
                    placeholder="留空则使用链接地址"
                    onChange={(event) => setLinkText(event.currentTarget.value)}
                  />
                </TextField>
              </Modal.Body>
              <Modal.Footer className="flex-wrap justify-between gap-2">
                {hasActiveLink ? (
                  <Button
                    type="button"
                    variant="danger-soft"
                    onPress={handleRemoveLink}
                  >
                    移除链接
                  </Button>
                ) : (
                  <span />
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    onPress={() => setLinkModalOpen(false)}
                  >
                    取消
                  </Button>
                  <Button type="submit" variant="primary">
                    确定
                  </Button>
                </div>
              </Modal.Footer>
            </form>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </div>
  )
})
