import './tiptap-editor.css'
import { TextArea } from '@heroui/react'
import { EditorContent, getSchema, useEditor, type Editor } from '@tiptap/react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
} from 'react'
import {
  isDriveCommentableMarkdownItem,
  type DriveBrowserEditDto,
  type DriveBrowserItemDto,
  type DriveBrowserPreviewDto,
} from '@synapse/shared'
import {
  ListTree,
  LogIn,
  MessageSquare,
  MessageSquarePlus,
  RefreshCw,
  Save,
} from 'lucide-react'
import type { DriveDocumentImageUploadContext } from '@/lib/api'
import { startDriveOperation, trackDriveEvent } from '../../shared/drive-telemetry'
import type { DriveAnnotationContext } from '../../use-drive-annotations'
import { useDriveMessages } from '../../use-drive-messages'
import { DriveMessagesSection } from '../../drive-messages-section'
import {
  DRIVE_HIERARCHICAL_LIST_MARKER_CLASSNAME,
  observeDriveHierarchicalListMarkers,
} from '../drive-hierarchical-list-markers'
import {
  DRIVE_DOCUMENT_IMAGE_ACCEPT,
  driveDocumentImageAltText,
  driveDocumentImageValidationError,
  useDriveDocumentImageUpload,
} from '../drive-document-image-upload'
import {
  DriveDocumentEditorRecoveryDialogs,
  buildDriveDocumentEditorLoginUrl,
  isDriveDocumentSaveShortcut,
  useDriveDocumentEditorLifecycle,
} from '../drive-document-editor-lifecycle'
import {
  DriveDocumentEditorCommentsFrame,
  useDriveDocumentEditorComments,
  type DriveDocumentEditorCommentsDataAttributes,
} from '../drive-document-editor-comments'
import type { DriveRendererEditContext } from '../drive-renderer-shell'
import {
  useRegisterDriveRendererToolbarItems,
  useRegisterDriveRendererUnsavedState,
  type DriveRendererToolbarItem,
} from '../drive-renderer-toolbar-context'
import {
  createDriveTipTapNodeViews,
  DriveTipTapEditorContextProvider,
} from './tiptap-editor-context'
import {
  parseMarkdownToTipTapDoc,
  serializeTipTapDocToMarkdown,
  type TipTapDocumentContext,
} from './tiptap-markdown-codec'
import { useDriveTipTapOutline } from './tiptap-outline'
import {
  DRIVE_PENDING_IMAGE_UPLOAD_PREFIX,
  createDriveTipTapDropHandler,
  createDriveTipTapPasteHandler,
  removePlaceholderTokenFromMarkdown,
  type DriveTipTapPastePlaceholderSettlement,
} from './tiptap-paste-handler'
import { createDriveTipTapExtensions } from './tiptap-schema-extensions'
import { DriveTipTapToolbar } from './tiptap-toolbar'

export const TIPTAP_CONTENT_ROOT_SELECTOR = '.drive-tiptap-content'

export const TIPTAP_COMMENTS_DATA_ATTRIBUTES = {
  layout: 'data-drive-tiptap-layout',
  scroll: 'data-drive-tiptap-scroll',
  contentHost: 'data-drive-tiptap-content-host',
  overlay: 'data-drive-tiptap-comment-overlay',
  overlayThreadId: 'data-drive-tiptap-comment-thread-id',
  bottomCompensation: 'data-drive-tiptap-comment-bottom-compensation',
  editorPanel: 'data-tiptap-resizable-panel',
  commentsPanel: 'data-tiptap-resizable-panel',
  sheet: 'data-tiptap-sheet',
  outlinePanel: 'data-tiptap-resizable-panel',
  outlineSheet: 'data-tiptap-sheet',
} satisfies DriveDocumentEditorCommentsDataAttributes

export type DriveTipTapRendererProps = {
  readonly current: DriveBrowserItemDto
  readonly preview: DriveBrowserPreviewDto
  readonly edit?: DriveBrowserEditDto | null
  readonly editContext?: DriveRendererEditContext
  readonly annotationContext?: DriveAnnotationContext
  readonly imageUploadContext?: DriveDocumentImageUploadContext
}

/**
 * Independent TipTap WYSIWYG Markdown editor for Drive documents.
 * Integrates lossless remark round-trip serialization, smart clipboard arbitration,
 * HeroUI formatting toolbar, outline navigation, and comment geometry measurement.
 */
export function DriveTipTapRenderer({
  current,
  preview,
  edit,
  editContext,
  annotationContext,
  imageUploadContext,
}: DriveTipTapRendererProps): ReactElement {
  const initialText = preview.text ?? ''
  const canEdit = Boolean(edit?.canEdit && edit.currentVersionId && editContext)
  const loginRequired = edit?.reason === 'login_required'
  const loginUrl = buildDriveDocumentEditorLoginUrl()

  const listMarkerObserverCleanupRef = useRef<(() => void) | null>(null)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const messagesSectionRef = useRef<HTMLElement | null>(null)
  const invalidateImageUploadsRef = useRef<() => void>(() => undefined)
  const uploadSessionRef = useRef(0)
  const applyingProgrammaticSyncRef = useRef(false)
  const mermaidPreviewMapRef = useRef(new Map<HTMLElement, () => string>())
  const editorRef = useRef<Editor | null>(null)

  const [sourceMode, setSourceMode] = useState(false)
  const sourceModeRef = useRef(sourceMode)
  sourceModeRef.current = sourceMode

  const canEditRef = useRef(canEdit)
  canEditRef.current = canEdit

  const nodeViews = useMemo(() => createDriveTipTapNodeViews(), [])
  const extensions = useMemo(
    () => createDriveTipTapExtensions({ mode: 'document', nodeViews }),
    [nodeViews],
  )
  const schema = useMemo(() => getSchema(extensions), [extensions])

  const [initialParsed] = useState(() =>
    parseMarkdownToTipTapDoc(initialText, schema),
  )
  const initialEditorContent = useMemo(
    () => initialParsed.doc.toJSON(),
    [initialParsed],
  )
  const docContextRef = useRef<TipTapDocumentContext>(initialParsed.context)
  const richTextSyncedMarkdownRef = useRef<string>(initialText)

  const commentsNotifyRef = useRef<() => void>(() => undefined)
  const commentsCancelRef = useRef<(() => void) | undefined>(undefined)
  const outlineNotifyRef = useRef<() => void>(() => undefined)
  const updateValueRef = useRef<(value: string) => void>(() => undefined)
  const setErrorRef = useRef<(message: string | null) => void>(() => undefined)
  const uploadImageRef = useRef<(file: File) => Promise<string>>(async () => {
    throw new Error('图片上传不可用。')
  })
  const onPlaceholderSettledRef = useRef<
    (settlement: DriveTipTapPastePlaceholderSettlement) => void
  >(() => undefined)

  const handleReplaceValue = useCallback(
    (markdown: string, reason: 'external' | 'reload' | 'save') => {
      uploadSessionRef.current += 1
      invalidateImageUploadsRef.current()
      if (reason !== 'save') setSourceMode(false)
      const parsed = parseMarkdownToTipTapDoc(markdown, schema)
      docContextRef.current = parsed.context
      richTextSyncedMarkdownRef.current = markdown
      const activeEditor = editorRef.current
      if (activeEditor && !activeEditor.isDestroyed) {
        applyingProgrammaticSyncRef.current = true
        try {
          activeEditor.commands.setContent(parsed.doc.toJSON(), {
            emitUpdate: false,
          })
        } finally {
          applyingProgrammaticSyncRef.current = false
        }
      }
      commentsNotifyRef.current()
      outlineNotifyRef.current()
      return markdown
    },
    [schema],
  )

  const lifecycle = useDriveDocumentEditorLifecycle({
    itemId: current.id,
    initialText,
    currentVersionId: edit?.currentVersionId,
    editContext,
    canEdit,
    telemetryComponent: 'drive-tiptap-editor',
    onReplaceValue: handleReplaceValue,
    replaceInitialValue: false,
  })

  const {
    value,
    valueRef,
    saveAcknowledged,
    dirty,
    error,
    setError,
    conflictOpen,
    setConflictOpen,
    reloadConfirmOpen,
    setReloadConfirmOpen,
    updateValue,
    reload: handleReload,
    requestReload,
  } = lifecycle

  updateValueRef.current = updateValue
  setErrorRef.current = setError

  const {
    invalidatePendingUploads,
    uploadingImage,
    uploadDocumentImage,
  } = useDriveDocumentImageUpload({
    canEdit,
    itemId: current.id,
    currentVersionId: edit?.currentVersionId,
    imageUploadContext,
    telemetryComponent: 'drive-tiptap-editor',
    onError: setError,
  })

  invalidateImageUploadsRef.current = invalidatePendingUploads
  uploadImageRef.current = uploadDocumentImage

  useEffect(() => {
    uploadSessionRef.current += 1
    return () => {
      uploadSessionRef.current += 1
    }
  }, [
    current.id,
    edit?.currentVersionId,
    imageUploadContext?.itemId,
    imageUploadContext?.kind,
    imageUploadContext?.purpose,
    imageUploadContext?.kind === 'share' ? imageUploadContext.shareId : null,
  ])

  onPlaceholderSettledRef.current = (settlement) => {
    const currentValue = valueRef.current
    if (!currentValue.includes(settlement.placeholderSrc)) return
    const nextValue =
      settlement.kind === 'resolved'
        ? currentValue.split(settlement.placeholderSrc).join(settlement.url)
        : removePlaceholderTokenFromMarkdown(currentValue, settlement.placeholderSrc)
    if (nextValue !== currentValue) {
      updateValueRef.current(nextValue)
    }
  }

  const canSave = lifecycle.canSave && !uploadingImage

  useEffect(() => {
    trackDriveEvent({
      eventKey: 'web.drive.editor.open',
      component: 'drive-tiptap-editor',
      action: 'open',
    })
    const finishDuration = startDriveOperation(
      'web.drive.editor.duration',
      'drive-tiptap-editor',
    )
    return () => finishDuration('success')
  }, [current.id])

  const relativeImagePreviewUrls = useMemo(
    () =>
      new Map(
        (preview.relativeImages ?? []).map(({ src, resolvedUrl }) => [
          src,
          resolvedUrl,
        ]),
      ),
    [preview.relativeImages],
  )

  const comments = useDriveDocumentEditorComments({
    current,
    currentVersionId: edit?.currentVersionId,
    annotationContext,
    projection: preview.markdownProjection,
    imagePreviewUrls: relativeImagePreviewUrls,
    sourceMode,
    isClean: !dirty,
    stateResetKey: initialText,
    preserveStateOnReset: saveAcknowledged,
    contentRootSelector: TIPTAP_CONTENT_ROOT_SELECTOR,
  })

  commentsNotifyRef.current = comments.notifyEditorUpdate
  commentsCancelRef.current = comments.cancelPendingLocation

  const messages = useDriveMessages(
    isDriveCommentableMarkdownItem(current) ? annotationContext : undefined,
  )

  const outline = useDriveTipTapOutline({
    enabled: !sourceMode,
    isCompact: comments.isCompact,
    scrollRef: comments.editorContainerRef,
    stateResetKey: current.id,
  })

  outlineNotifyRef.current = outline.notifyEditorUpdate

  const pasteHandler = useMemo(
    () =>
      createDriveTipTapPasteHandler({
        canEdit: () => canEditRef.current,
        uploadImage: (file) => uploadImageRef.current(file),
        onError: (message) => setErrorRef.current(message),
        getUploadSession: () => uploadSessionRef.current,
        onPlaceholderImageSettled: (settlement) =>
          onPlaceholderSettledRef.current(settlement),
      }),
    [],
  )

  const dropHandler = useMemo(
    () =>
      createDriveTipTapDropHandler({
        canEdit: () => canEditRef.current,
        uploadImage: (file) => uploadImageRef.current(file),
        onError: (message) => setErrorRef.current(message),
        getUploadSession: () => uploadSessionRef.current,
      }),
    [],
  )

  const editorProps = useMemo(
    () => ({
      attributes: {
        class: `drive-tiptap-content mx-auto min-h-full max-w-4xl px-4 pt-6 pb-12 md:px-6 ${DRIVE_HIERARCHICAL_LIST_MARKER_CLASSNAME}`,
      },
      handlePaste: pasteHandler,
      handleDrop: dropHandler,
    }),
    [dropHandler, pasteHandler],
  )

  const editor = useEditor(
    {
      extensions,
      content: initialEditorContent,
      editable: canEdit,
      editorProps,
      onUpdate: ({ editor: activeEditor, transaction }) => {
        if (applyingProgrammaticSyncRef.current) return
        if (!transaction.docChanged) return
        if (!canEditRef.current) return

        const serialized = serializeTipTapDocToMarkdown(
          activeEditor.state.doc,
          docContextRef.current,
          { docChanged: true },
        )
        if (sourceModeRef.current) {
          // Keep richTextSyncedMarkdownRef synced to activeEditor's doc; if user has not
          // manually edited source text, also keep source textarea synced.
          if (valueRef.current === richTextSyncedMarkdownRef.current) {
            richTextSyncedMarkdownRef.current = serialized
            updateValueRef.current(serialized)
          } else {
            richTextSyncedMarkdownRef.current = serialized
          }
          return
        }

        commentsCancelRef.current?.()
        richTextSyncedMarkdownRef.current = serialized
        updateValueRef.current(serialized)
        commentsNotifyRef.current()
        outlineNotifyRef.current()
      },
    },
    [extensions],
  )

  editorRef.current = editor

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (editor.isEditable !== canEdit) {
      editor.setEditable(canEdit, false)
    }
  }, [canEdit, editor])

  const registerMermaidPreviewElement = useCallback(
    (element: HTMLElement, getSource: () => string) => {
      mermaidPreviewMapRef.current.set(element, getSource)
      return () => {
        mermaidPreviewMapRef.current.delete(element)
      }
    },
    [],
  )

  const readMermaidPreviewTexts = useCallback((): ReadonlyMap<
    HTMLElement,
    string
  > => {
    const entries = new Map<HTMLElement, string>()
    for (const [element, getSource] of mermaidPreviewMapRef.current.entries()) {
      if (!element.isConnected) continue
      entries.set(element, getSource())
    }
    return entries
  }, [])

  useLayoutEffect(() => {
    comments.setCodeBlockTextReader(readMermaidPreviewTexts)
    return () => {
      comments.setCodeBlockTextReader(null)
    }
  }, [comments.setCodeBlockTextReader, readMermaidPreviewTexts])

  const notifyEditorUpdate = useCallback(() => {
    comments.notifyEditorUpdate()
    outline.notifyEditorUpdate()
  }, [comments.notifyEditorUpdate, outline.notifyEditorUpdate])

  const handleEditorContainerChange = useCallback(
    (root: HTMLDivElement | null) => {
      listMarkerObserverCleanupRef.current?.()
      listMarkerObserverCleanupRef.current = null
      if (root) {
        listMarkerObserverCleanupRef.current =
          observeDriveHierarchicalListMarkers(root)
      }
      outline.notifyEditorUpdate()
    },
    [outline.notifyEditorUpdate],
  )

  useEffect(
    () => () => {
      listMarkerObserverCleanupRef.current?.()
      listMarkerObserverCleanupRef.current = null
    },
    [],
  )

  const handleSourceModeChange = useCallback(
    (nextSourceMode: boolean) => {
      comments.cancelPendingLocation?.()
      if (!nextSourceMode) {
        const currentDraft = valueRef.current
        const activeEditor = editorRef.current
        if (
          currentDraft !== richTextSyncedMarkdownRef.current &&
          activeEditor &&
          !activeEditor.isDestroyed
        ) {
          const parsed = parseMarkdownToTipTapDoc(currentDraft, activeEditor.schema)
          docContextRef.current = parsed.context
          richTextSyncedMarkdownRef.current = currentDraft
          applyingProgrammaticSyncRef.current = true
          try {
            activeEditor.commands.setContent(parsed.doc.toJSON(), {
              emitUpdate: false,
            })
          } finally {
            applyingProgrammaticSyncRef.current = false
          }
        }
      }
      setSourceMode(nextSourceMode)
      comments.scheduleGeometry()
      outline.notifyEditorUpdate()
    },
    [
      comments.cancelPendingLocation,
      comments.scheduleGeometry,
      outline.notifyEditorUpdate,
      valueRef,
    ],
  )

  const insertDocumentImage = useCallback((file: File, url: string) => {
    const activeEditor = editorRef.current
    if (!activeEditor || activeEditor.isDestroyed) return
    activeEditor
      .chain()
      .focus()
      .setImage({
        src: url,
        alt: driveDocumentImageAltText(file.name),
      })
      .run()
  }, [])

  const handleImageSelected = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (!file || !canEdit || !imageUploadContext) return
      const validationError = driveDocumentImageValidationError(file)
      if (validationError) {
        setError(validationError)
        return
      }
      setError(null)
      void uploadDocumentImage(file).then(
        (url) => {
          insertDocumentImage(file, url)
        },
        () => undefined,
      )
    },
    [
      canEdit,
      imageUploadContext,
      insertDocumentImage,
      setError,
      uploadDocumentImage,
    ],
  )

  const refreshSourceMetaAfterSave = useCallback(
    (submittedMarkdown: string) => {
      const activeEditor = editorRef.current
      if (!activeEditor || activeEditor.isDestroyed) return
      if (valueRef.current !== submittedMarkdown) return
      const freshParsed = parseMarkdownToTipTapDoc(
        submittedMarkdown,
        activeEditor.schema,
      )
      docContextRef.current = freshParsed.context
      const needsContentSync =
        sourceModeRef.current ||
        richTextSyncedMarkdownRef.current !== submittedMarkdown ||
        activeEditor.state.doc.childCount !== freshParsed.doc.childCount
      richTextSyncedMarkdownRef.current = submittedMarkdown
      if (needsContentSync) {
        applyingProgrammaticSyncRef.current = true
        try {
          activeEditor.commands.setContent(freshParsed.doc.toJSON(), {
            emitUpdate: false,
          })
        } finally {
          applyingProgrammaticSyncRef.current = false
        }
        return
      }
      applyingProgrammaticSyncRef.current = true
      try {
        const tr = activeEditor.state.tr.setMeta('addToHistory', false)
        let pos = 0
        for (let i = 0; i < freshParsed.doc.childCount; i++) {
          const currentNode = activeEditor.state.doc.child(i)
          const freshNode = freshParsed.doc.child(i)
          if ('__sourceMeta' in currentNode.attrs) {
            tr.setNodeMarkup(pos, undefined, {
              ...currentNode.attrs,
              __sourceMeta: freshNode.attrs.__sourceMeta ?? null,
            })
          }
          pos += currentNode.nodeSize
        }
        activeEditor.view.dispatch(tr)
      } finally {
        applyingProgrammaticSyncRef.current = false
      }
    },
    [valueRef],
  )

  const handleSave = useCallback(async () => {
    const submittedSnapshot = valueRef.current
    if (submittedSnapshot.includes(DRIVE_PENDING_IMAGE_UPLOAD_PREFIX)) {
      setError('图片仍在上传中，请稍后再保存。')
      return
    }
    await lifecycle.save({
      blocked: uploadingImage,
      prepare: (submittedValue) => ({
        text: submittedValue,
        savedValue: submittedValue,
        acknowledgedText: submittedValue,
      }),
      onSaved: async () => {
        refreshSourceMetaAfterSave(submittedSnapshot)
        await comments.refreshAfterSave()
      },
    })
  }, [
    comments.refreshAfterSave,
    lifecycle.save,
    refreshSourceMetaAfterSave,
    setError,
    uploadingImage,
    valueRef,
  ])

  const handleSaveShortcut = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!isDriveDocumentSaveShortcut(event)) return
      event.preventDefault()
      if (canSave) void handleSave()
    },
    [canSave, handleSave],
  )

  const setOutlinePanelOpen = useCallback(
    (open: boolean) => {
      if (open && comments.isCompact) comments.setCommentPanelOpen(false)
      outline.setPanelOpen(open)
    },
    [comments.isCompact, comments.setCommentPanelOpen, outline.setPanelOpen],
  )

  const setCommentPanelOpen = useCallback(
    (open: boolean) => {
      if (open && comments.isCompact) outline.setPanelOpen(false)
      comments.setCommentPanelOpen(open)
    },
    [comments.isCompact, comments.setCommentPanelOpen, outline.setPanelOpen],
  )

  const toolbarItems = useMemo<readonly DriveRendererToolbarItem[]>(() => {
    const items: DriveRendererToolbarItem[] = [
      {
        kind: 'status',
        id: 'tiptap-edit-status',
        label: dirty ? '未保存' : canEdit ? '已同步' : '只读',
      },
    ]
    if (outline.enabled) {
      items.push({
        kind: 'toggle',
        id: 'tiptap-outline',
        group: '文档导航',
        label: '目录',
        icon: ListTree,
        compactPlacement: 'primary',
        pressed: comments.isCompact ? outline.compactOpen : outline.open,
        onPressedChange: setOutlinePanelOpen,
      })
    }
    if (comments.annotationsEnabled) {
      items.push(
        {
          kind: 'toggle',
          id: 'tiptap-comments',
          group: '文档导航',
          label: `批注 ${comments.railThreads.length}`,
          icon: MessageSquare,
          compactPlacement: 'primary',
          pressed: comments.isCompact
            ? comments.compactCommentsOpen
            : comments.commentsOpen,
          onPressedChange: setCommentPanelOpen,
        },
        {
          kind: 'button',
          id: 'tiptap-messages',
          group: '文档导航',
          label: `留言 ${messages.messages.length}`,
          icon: MessageSquarePlus,
          compactPlacement: 'primary',
          variant: 'tertiary',
          onClick: () => {
            const section = messagesSectionRef.current
            if (!section) return
            section.scrollIntoView({ block: 'start', behavior: 'instant' })
            section.focus({ preventScroll: true })
          },
        },
      )
    }
    if (loginRequired) {
      items.push({
        kind: 'button',
        id: 'tiptap-login',
        label: '登录后编辑',
        icon: LogIn,
        variant: 'outline',
        href: loginUrl,
      })
    }
    if (canEdit) {
      items.push(
        {
          kind: 'button',
          id: 'tiptap-reload',
          label: '重新加载',
          icon: RefreshCw,
          loading: editContext?.reloading,
          variant: 'ghost',
          disabled: editContext?.reloading || editContext?.savingText,
          onClick: requestReload,
        },
        {
          kind: 'button',
          id: 'tiptap-save',
          label: '保存',
          icon: Save,
          variant: 'primary',
          ariaKeyShortcuts: 'Meta+S Control+S',
          compactPlacement: 'primary',
          loading: editContext?.savingText,
          disabled: !canSave,
          onClick: () => {
            void handleSave()
          },
        },
      )
    }
    return items
  }, [
    canEdit,
    canSave,
    comments.annotationsEnabled,
    comments.commentsOpen,
    comments.compactCommentsOpen,
    comments.isCompact,
    comments.railThreads.length,
    dirty,
    editContext?.reloading,
    editContext?.savingText,
    handleSave,
    loginRequired,
    loginUrl,
    messages.messages.length,
    outline.compactOpen,
    outline.enabled,
    outline.open,
    requestReload,
    setCommentPanelOpen,
    setOutlinePanelOpen,
  ])

  useRegisterDriveRendererToolbarItems('tiptap', toolbarItems)
  useRegisterDriveRendererUnsavedState('tiptap-unsaved', canEdit && dirty)

  const editorView = sourceMode ? (
    <div className="mx-auto flex min-h-full max-w-4xl flex-col gap-3 px-4 py-6 md:px-6">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">源码</span>
      </div>
      <TextArea
        aria-label="Markdown 源码"
        variant="secondary"
        fullWidth
        value={value}
        readOnly={!canEdit}
        className="min-h-96 flex-1 font-mono text-sm"
        onChange={(event) => {
          if (!canEdit) return
          comments.cancelPendingLocation?.()
          updateValue(event.currentTarget.value)
        }}
      />
    </div>
  ) : (
    <DriveTipTapEditorContextProvider
      readOnly={!canEdit}
      relativeImagePreviewUrls={relativeImagePreviewUrls}
      registerMermaidPreviewElement={registerMermaidPreviewElement}
      notifyEditorUpdate={notifyEditorUpdate}
    >
      <EditorContent editor={editor} className="min-h-full" />
    </DriveTipTapEditorContextProvider>
  )

  return (
    <div
      data-drive-tiptap-renderer="true"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
      onKeyDown={handleSaveShortcut}
    >
      <input
        ref={imageInputRef}
        type="file"
        className="hidden"
        accept={DRIVE_DOCUMENT_IMAGE_ACCEPT}
        disabled={!canEdit || uploadingImage}
        onChange={handleImageSelected}
      />

      <DriveTipTapToolbar
        editor={editor}
        canEdit={canEdit}
        sourceMode={sourceMode}
        uploadingImage={uploadingImage}
        canInsertImage={Boolean(imageUploadContext)}
        onSourceModeChange={handleSourceModeChange}
        onInsertImageClick={() => imageInputRef.current?.click()}
      />

      <DriveDocumentEditorCommentsFrame
        comments={comments}
        dataAttributes={TIPTAP_COMMENTS_DATA_ATTRIBUTES}
        editorView={editorView}
        afterEditorView={
          comments.annotationsEnabled ? (
            <DriveMessagesSection
              key={current.id}
              messages={messages}
              sectionRef={messagesSectionRef}
              fieldVariant="secondary"
            />
          ) : null
        }
        onEditorContentHostChange={outline.handleContentHostChange}
        onEditorContainerChange={handleEditorContainerChange}
        outline={{ ...outline, setPanelOpen: setOutlinePanelOpen }}
        outlineDividerAlwaysVisible
      />

      {comments.annotationError ? (
        <div className="border-t px-3 py-2 text-xs text-muted">
          {comments.annotationError}
        </div>
      ) : null}
      {error ? (
        <div role="alert" className="border-t px-3 py-2 text-xs text-danger">
          {error}
        </div>
      ) : null}
      {uploadingImage ? (
        <div className="border-t px-3 py-2 text-xs text-muted">上传中</div>
      ) : null}
      {preview.truncated ? (
        <div className="border-t px-3 py-2 text-xs text-muted">内容已截断</div>
      ) : null}

      <DriveDocumentEditorRecoveryDialogs
        conflictOpen={conflictOpen}
        fileName={current.name}
        localValue={value}
        onConflictOpenChange={setConflictOpen}
        onReload={() => {
          void handleReload()
        }}
        onReloadConfirmOpenChange={setReloadConfirmOpen}
        reloadConfirmOpen={reloadConfirmOpen}
      />
    </div>
  )
}
