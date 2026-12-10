import './tiptap-editor.css'
import {
  Button,
  ButtonGroup,
  FieldError,
  Input,
  Label,
  Modal,
  Separator,
  TextArea,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Toolbar,
  type Key,
} from '@heroui/react'
import { redoDepth, undoDepth } from '@tiptap/pm/history'
import { TextSelection } from '@tiptap/pm/state'
import {
  EditorContent,
  getSchema,
  useEditor,
  useEditorState,
  type Editor,
} from '@tiptap/react'
import {
  Bold,
  Code2,
  Italic,
  Link2,
  List,
  ListOrdered,
  ListTodo,
  Redo2,
  Undo2,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type Ref,
} from 'react'
import { DRIVE_HIERARCHICAL_LIST_MARKER_CLASSNAME } from '../drive-hierarchical-list-markers'
import {
  createDriveTipTapNodeViews,
  DriveTipTapEditorContextProvider,
} from './tiptap-editor-context'
import {
  parseMarkdownToTipTapDoc,
  serializeTipTapDocToMarkdown,
  type TipTapDocumentContext,
} from './tiptap-markdown-codec'
import {
  appendMarkdownImage,
  createDriveTipTapDropHandler,
  createDriveTipTapPasteHandler,
  type DriveTipTapPastePlaceholderSettlement,
} from './tiptap-paste-handler'
import {
  createDriveTipTapExtensions,
  replaceEditorDocWithResetHistory,
} from './tiptap-schema-extensions'

type MessageInlineMarkKey = 'bold' | 'italic'
type MessageListTypeKey = 'bulletList' | 'orderedList' | 'taskList'

type MessageEditorToolbarState = {
  readonly isBold: boolean
  readonly isItalic: boolean
  readonly listType: MessageListTypeKey | null
  readonly isCodeBlock: boolean
  readonly isLink: boolean
  readonly canUndo: boolean
  readonly canRedo: boolean
}

const IDLE_TOOLBAR_STATE: MessageEditorToolbarState = Object.freeze({
  isBold: false,
  isItalic: false,
  listType: null,
  isCodeBlock: false,
  isLink: false,
  canUndo: false,
  canRedo: false,
})

function areToolbarStatesEqual(
  prev: MessageEditorToolbarState,
  next: MessageEditorToolbarState | null,
): boolean {
  if (!next) return false
  return (
    prev === next ||
    (prev.isBold === next.isBold &&
      prev.isItalic === next.isItalic &&
      prev.listType === next.listType &&
      prev.isCodeBlock === next.isCodeBlock &&
      prev.isLink === next.isLink &&
      prev.canUndo === next.canUndo &&
      prev.canRedo === next.canRedo)
  )
}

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

function focusEditorAtEnd(editor: Editor): void {
  if (editor.isDestroyed || !editor.view?.dom?.isConnected) return
  const selection = TextSelection.atEnd(editor.state.doc)
  if (!editor.state.selection.eq(selection)) {
    editor.view.dispatch(editor.state.tr.setSelection(selection))
  }
  editor.view.focus()
}

export type TipTapMessageEditorHandle = {
  readonly focus: () => void
  readonly insertImage: (url: string, alt: string) => boolean
  readonly isSourceMode: () => boolean
}

export type TipTapMessageEditorProps = {
  readonly value: string
  readonly onChange: (value: string) => void
  readonly label: string
  readonly placeholder?: string
  readonly disabled?: boolean
  readonly autoFocus?: boolean
  readonly fieldVariant?: 'primary' | 'secondary'
  readonly onUploadImage: (file: File) => Promise<string>
  readonly onError: (message: string) => void
  readonly getUploadSession?: () => unknown
  readonly onPlaceholderImageSettled?: (
    settlement: DriveTipTapPastePlaceholderSettlement,
  ) => void
  readonly onSourceModeChange?: (sourceMode: boolean) => void
  readonly onSourceModeImageUploaded?: (input: {
    readonly alt: string
    readonly url: string
  }) => void
  readonly getMarkdownDraft?: () => string
  readonly editorRef?: Ref<TipTapMessageEditorHandle | null>
}

/**
 * Compact TipTap Markdown editor for Drive document messages and replies.
 * Shares the exact same remark codec, NodeViews, and paste/drop handlers as `DriveTipTapRenderer`.
 */
export function TipTapMessageEditor({
  value,
  onChange,
  label,
  placeholder = '写下留言…',
  disabled = false,
  autoFocus = true,
  fieldVariant = 'primary',
  onUploadImage,
  onError,
  getUploadSession,
  onPlaceholderImageSettled,
  onSourceModeChange,
  onSourceModeImageUploaded,
  getMarkdownDraft,
  editorRef: imperativeRef,
}: TipTapMessageEditorProps) {
  const [sourceMode, setSourceMode] = useState(false)
  const [linkModalOpen, setLinkModalOpen] = useState(false)
  const [linkHref, setLinkHref] = useState('')
  const [linkText, setLinkText] = useState('')
  const [initialLinkText, setInitialLinkText] = useState('')
  const [hasActiveLink, setHasActiveLink] = useState(false)
  const [linkError, setLinkError] = useState<string | null>(null)

  const applyingProgrammaticSyncRef = useRef(false)
  const hasAutoFocusedRef = useRef(false)
  const mountedRef = useRef(true)

  const sourceModeRef = useRef(sourceMode)
  sourceModeRef.current = sourceMode

  const disabledRef = useRef(disabled)
  disabledRef.current = disabled

  const valueRef = useRef(value)
  valueRef.current = value

  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const onUploadImageRef = useRef(onUploadImage)
  onUploadImageRef.current = onUploadImage

  const onErrorRef = useRef(onError)
  onErrorRef.current = onError

  const getUploadSessionRef = useRef(getUploadSession)
  getUploadSessionRef.current = getUploadSession

  const onPlaceholderSettledRef = useRef(onPlaceholderImageSettled)
  onPlaceholderSettledRef.current = onPlaceholderImageSettled

  const onSourceModeImageUploadedRef = useRef(onSourceModeImageUploaded)
  onSourceModeImageUploadedRef.current = onSourceModeImageUploaded

  const getMarkdownDraftRef = useRef(getMarkdownDraft)
  getMarkdownDraftRef.current = getMarkdownDraft

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const handleSourceModeImageUploaded = useCallback(
    (input: { readonly alt: string; readonly url: string }) => {
      if (onSourceModeImageUploadedRef.current) {
        onSourceModeImageUploadedRef.current(input)
        return
      }
      if (!mountedRef.current) return
      const next = appendMarkdownImage(valueRef.current, input.alt, input.url)
      valueRef.current = next
      onChangeRef.current(next)
    },
    [],
  )

  const nodeViews = useMemo(() => createDriveTipTapNodeViews(), [])
  const extensions = useMemo(
    () =>
      createDriveTipTapExtensions({
        mode: 'message',
        placeholder,
        nodeViews,
      }),
    [nodeViews, placeholder],
  )
  const schema = useMemo(() => getSchema(extensions), [extensions])

  const [initialParsed] = useState(() => parseMarkdownToTipTapDoc(value, schema))
  const initialEditorContent = useMemo(
    () => initialParsed.doc.toJSON(),
    [initialParsed],
  )
  const docContextRef = useRef<TipTapDocumentContext>(initialParsed.context)
  const richTextSyncedMarkdownRef = useRef<string>(value)

  const pasteHandler = useMemo(
    () =>
      createDriveTipTapPasteHandler({
        canEdit: () => !disabledRef.current,
        uploadImage: (file) => onUploadImageRef.current(file),
        onError: (message) => onErrorRef.current(message),
        getUploadSession: () => getUploadSessionRef.current?.(),
        onPlaceholderImageSettled: (settlement) =>
          onPlaceholderSettledRef.current?.(settlement),
        isSourceMode: () => sourceModeRef.current,
        onSourceModeImageUploaded: handleSourceModeImageUploaded,
        getMarkdownDraft: () =>
          getMarkdownDraftRef.current?.() ?? valueRef.current,
      }),
    [handleSourceModeImageUploaded],
  )

  const dropHandler = useMemo(
    () =>
      createDriveTipTapDropHandler({
        canEdit: () => !disabledRef.current,
        uploadImage: (file) => onUploadImageRef.current(file),
        onError: (message) => onErrorRef.current(message),
        getUploadSession: () => getUploadSessionRef.current?.(),
        isSourceMode: () => sourceModeRef.current,
        onSourceModeImageUploaded: handleSourceModeImageUploaded,
        getMarkdownDraft: () =>
          getMarkdownDraftRef.current?.() ?? valueRef.current,
      }),
    [handleSourceModeImageUploaded],
  )

  const editorProps = useMemo(
    () => ({
      attributes: {
        'aria-label': label,
        class: `drive-tiptap-content min-h-24 max-h-72 overflow-y-auto px-3 py-2 ${DRIVE_HIERARCHICAL_LIST_MARKER_CLASSNAME}`,
      },
      handlePaste: pasteHandler,
      handleDrop: dropHandler,
    }),
    [dropHandler, label, pasteHandler],
  )

  const editor = useEditor(
    {
      extensions,
      content: initialEditorContent,
      editable: !disabled,
      editorProps,
      onUpdate: ({ editor: activeEditor, transaction }) => {
        if (applyingProgrammaticSyncRef.current) return
        if (!transaction.docChanged || disabledRef.current) return

        const serialized = serializeTipTapDocToMarkdown(
          activeEditor.state.doc,
          docContextRef.current,
          { docChanged: true },
        )
        if (sourceModeRef.current) {
          if (valueRef.current === richTextSyncedMarkdownRef.current) {
            richTextSyncedMarkdownRef.current = serialized
            onChangeRef.current(serialized)
          } else {
            richTextSyncedMarkdownRef.current = serialized
          }
          return
        }

        richTextSyncedMarkdownRef.current = serialized
        onChangeRef.current(serialized)
      },
    },
    [extensions],
  )

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.setOptions({ editorProps })
  }, [editor, editorProps])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    const nextEditable = !disabled
    if (editor.isEditable !== nextEditable) {
      editor.setEditable(nextEditable, false)
    }
  }, [disabled, editor])

  useEffect(() => {
    if (!editor || editor.isDestroyed || sourceMode) return
    if (value === richTextSyncedMarkdownRef.current) return

    const parsed = parseMarkdownToTipTapDoc(value, editor.schema)
    docContextRef.current = parsed.context
    richTextSyncedMarkdownRef.current = value
    applyingProgrammaticSyncRef.current = true
    try {
      replaceEditorDocWithResetHistory(editor, parsed.doc)
    } finally {
      applyingProgrammaticSyncRef.current = false
    }
  }, [editor, sourceMode, value])

  useEffect(() => {
    if (!autoFocus || sourceMode || disabled || hasAutoFocusedRef.current) return
    if (!editor || editor.isDestroyed || !editor.view?.dom?.isConnected) return
    hasAutoFocusedRef.current = true
    focusEditorAtEnd(editor)
  }, [autoFocus, disabled, editor, sourceMode])

  useImperativeHandle(
    imperativeRef,
    () => ({
      focus: () => {
        if (!sourceModeRef.current && editor && !editor.isDestroyed) {
          focusEditorAtEnd(editor)
        }
      },
      insertImage: (url: string, alt: string) => {
        if (sourceModeRef.current || !editor || editor.isDestroyed) {
          return false
        }
        return editor.chain().focus().setImage({ src: url, alt }).run()
      },
      isSourceMode: () => sourceModeRef.current,
    }),
    [editor],
  )

  const editorState = useEditorState({
    editor,
    selector: ({ editor: activeEditor }) => {
      if (!activeEditor || activeEditor.isDestroyed || sourceMode || disabled) {
        return IDLE_TOOLBAR_STATE
      }

      const pmState = activeEditor.state
      const selection = pmState.selection
      if (selection.empty) {
        const $from = selection.$from
        let hasBulletList = false
        let hasOrderedList = false
        let hasTaskList = false
        let isCodeBlock = false
        for (let depth = $from.depth; depth > 0; depth--) {
          const typeName = $from.node(depth).type.name
          if (typeName === 'bulletList') hasBulletList = true
          else if (typeName === 'orderedList') hasOrderedList = true
          else if (typeName === 'taskList') hasTaskList = true
          else if (typeName === 'codeBlock') isCodeBlock = true
        }
        let isBold = false
        let isItalic = false
        let isLink = false
        const marks = pmState.storedMarks ?? $from.marks()
        for (const mark of marks) {
          if (mark.type.name === 'bold') isBold = true
          else if (mark.type.name === 'italic') isItalic = true
          else if (mark.type.name === 'link') isLink = true
        }
        const emptyListType: MessageListTypeKey | null = hasBulletList
          ? 'bulletList'
          : hasOrderedList
            ? 'orderedList'
            : hasTaskList
              ? 'taskList'
              : null
        return {
          isBold,
          isItalic,
          listType: emptyListType,
          isCodeBlock,
          isLink,
          canUndo: undoDepth(pmState) > 0,
          canRedo: redoDepth(pmState) > 0,
        }
      }

      const listType: MessageListTypeKey | null = activeEditor.isActive(
        'bulletList',
      )
        ? 'bulletList'
        : activeEditor.isActive('orderedList')
          ? 'orderedList'
          : activeEditor.isActive('taskList')
            ? 'taskList'
            : null

      return {
        isBold: activeEditor.isActive('bold'),
        isItalic: activeEditor.isActive('italic'),
        listType,
        isCodeBlock: activeEditor.isActive('codeBlock'),
        isLink: activeEditor.isActive('link'),
        canUndo: undoDepth(pmState) > 0,
        canRedo: redoDepth(pmState) > 0,
      }
    },
    equalityFn: areToolbarStatesEqual,
  })

  const state = editorState ?? IDLE_TOOLBAR_STATE

  const inlineKeys = useMemo(() => {
    const keys = new Set<Key>()
    if (state.isBold) keys.add('bold')
    if (state.isItalic) keys.add('italic')
    return keys
  }, [state.isBold, state.isItalic])

  const listKeys = useMemo(() => {
    const keys = new Set<Key>()
    if (state.listType) keys.add(state.listType)
    return keys
  }, [state.listType])

  const formatDisabled = disabled || sourceMode || !editor

  const handleSourceModeChange = useCallback(
    (nextSourceMode: boolean) => {
      if (!nextSourceMode) {
        const currentDraft = valueRef.current
        if (
          currentDraft !== richTextSyncedMarkdownRef.current &&
          editor &&
          !editor.isDestroyed
        ) {
          const parsed = parseMarkdownToTipTapDoc(currentDraft, editor.schema)
          docContextRef.current = parsed.context
          richTextSyncedMarkdownRef.current = currentDraft
          applyingProgrammaticSyncRef.current = true
          try {
            replaceEditorDocWithResetHistory(editor, parsed.doc)
          } finally {
            applyingProgrammaticSyncRef.current = false
          }
        }
      }
      sourceModeRef.current = nextSourceMode
      setSourceMode(nextSourceMode)
      onSourceModeChange?.(nextSourceMode)
    },
    [editor, onSourceModeChange],
  )

  const handleInlineSelectionChange = (nextKeys: Set<Key>) => {
    if (formatDisabled) return
    const order: readonly MessageInlineMarkKey[] = ['bold', 'italic']
    for (const key of order) {
      if (nextKeys.has(key) === inlineKeys.has(key)) continue
      if (key === 'bold') editor.chain().focus().toggleBold().run()
      else editor.chain().focus().toggleItalic().run()
    }
  }

  const handleListSelectionChange = (nextKeys: Set<Key>) => {
    if (formatDisabled) return
    const currentKey = state.listType ?? undefined
    const targetKey = Array.from(nextKeys).find((key) => key !== currentKey) as
      | MessageListTypeKey
      | undefined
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
      data-drive-tiptap-message-editor="true"
      className="rounded-md border border-border"
    >
      <div
        data-drive-tiptap-toolbar="true"
        data-drive-markdown-comment-excluded="true"
        className="flex flex-wrap items-center justify-between gap-2 rounded-t-md border-b border-border bg-surface px-2 py-1.5"
      >
        <Toolbar
          aria-label="留言格式工具栏"
          className="flex flex-wrap items-center gap-1"
        >
          <ButtonGroup size="sm" variant="tertiary" isDisabled={formatDisabled}>
            <Button
              type="button"
              isIconOnly
              aria-label="撤销"
              isDisabled={formatDisabled || !state.canUndo}
              onPress={() => editor?.chain().focus().undo().run()}
            >
              <Undo2 aria-hidden="true" />
            </Button>
            <Button
              type="button"
              isIconOnly
              aria-label="重做"
              isDisabled={formatDisabled || !state.canRedo}
              onPress={() => editor?.chain().focus().redo().run()}
            >
              <ButtonGroup.Separator />
              <Redo2 aria-hidden="true" />
            </Button>
          </ButtonGroup>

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
              <Bold aria-hidden="true" />
            </ToggleButton>
            <ToggleButton isIconOnly id="italic" aria-label="斜体">
              <ToggleButtonGroup.Separator />
              <Italic aria-hidden="true" />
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
            <ToggleButton
              isIconOnly
              id="bulletList"
              aria-label="无序列表"
            >
              <List aria-hidden="true" />
            </ToggleButton>
            <ToggleButton
              isIconOnly
              id="orderedList"
              aria-label="有序列表"
            >
              <ToggleButtonGroup.Separator />
              <ListOrdered aria-hidden="true" />
            </ToggleButton>
            <ToggleButton
              isIconOnly
              id="taskList"
              aria-label="任务列表"
            >
              <ToggleButtonGroup.Separator />
              <ListTodo aria-hidden="true" />
            </ToggleButton>
          </ToggleButtonGroup>

          <Separator orientation="vertical" className="h-5" />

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
          <ToggleButton
            size="sm"
            variant="ghost"
            isIconOnly
            aria-label="代码块"
            isSelected={state.isCodeBlock}
            isDisabled={formatDisabled}
            onPress={() => editor?.chain().focus().toggleCodeBlock().run()}
          >
            <Code2 aria-hidden="true" />
          </ToggleButton>
        </Toolbar>

        <ButtonGroup size="sm" aria-label="编辑模式切换">
          <Button
            type="button"
            variant={!sourceMode ? 'secondary' : 'tertiary'}
            aria-pressed={!sourceMode}
            isDisabled={disabled}
            onPress={() => {
              if (sourceMode) handleSourceModeChange(false)
            }}
          >
            富文本
          </Button>
          <Button
            type="button"
            variant={sourceMode ? 'secondary' : 'tertiary'}
            aria-label="源码模式"
            aria-pressed={sourceMode}
            isDisabled={disabled}
            onPress={() => {
              if (!sourceMode) handleSourceModeChange(true)
            }}
          >
            <ButtonGroup.Separator />
            源码
          </Button>
        </ButtonGroup>
      </div>

      {sourceMode ? (
        <div className="p-2">
          <TextArea
            fullWidth
            autoFocus
            variant={fieldVariant}
            aria-label={label}
            placeholder={placeholder}
            rows={4}
            value={value}
            disabled={disabled}
            className="min-h-24 max-h-72 overflow-y-auto font-mono text-sm"
            onChange={(event) => onChange(event.currentTarget.value)}
          />
        </div>
      ) : (
        <div>
          <DriveTipTapEditorContextProvider readOnly={disabled}>
            <EditorContent editor={editor} className="min-h-24" />
          </DriveTipTapEditorContextProvider>
        </div>
      )}

      {linkModalOpen ? (
        <Modal.Backdrop isOpen={linkModalOpen} onOpenChange={setLinkModalOpen}>
          <Modal.Container size="md">
            <Modal.Dialog data-drive-markdown-comment-excluded="true">
              <Modal.CloseTrigger />
              <form
                className="flex min-h-0 flex-1 flex-col"
                onSubmit={handleLinkSubmit}
              >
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
      ) : null}
    </div>
  )
}
