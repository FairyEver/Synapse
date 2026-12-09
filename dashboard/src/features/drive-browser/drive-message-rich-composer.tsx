import { Button, TextArea } from '@heroui/react'
import { DRIVE_MESSAGE_BODY_MAX_LENGTH } from '@synapse/shared'
import { ImagePlus } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from 'react'
import type { DriveDocumentImageUploadContext } from '@/lib/api'
import {
  DRIVE_DOCUMENT_IMAGE_ACCEPT,
  driveDocumentImageAltText,
  driveDocumentImageValidationError,
  useDriveDocumentImageUpload,
} from './renderers/drive-document-image-upload'
import {
  TipTapMessageEditor,
  type TipTapMessageEditorHandle,
} from './renderers/tiptap/tiptap-message-editor'
import {
  DRIVE_PENDING_IMAGE_UPLOAD_PREFIX,
  appendMarkdownImage,
  extractClipboardImageFiles,
  removePlaceholderTokenFromMarkdown,
  type DriveTipTapPastePlaceholderSettlement,
} from './renderers/tiptap/tiptap-paste-handler'

function isInsideRichEditable(target: EventTarget | null): boolean {
  const element =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null
  return Boolean(element?.closest('.drive-tiptap-content'))
}

export function DriveMessageRichComposer({
  value,
  onChange,
  onSubmit,
  onCancel,
  busy,
  label,
  submitLabel,
  imageUploadContext,
  expanded = true,
  onExpand,
  fieldVariant = 'primary',
  pendingImages = [],
  onPendingImagesConsumed,
}: {
  readonly pendingImages?: readonly File[]
  readonly onPendingImagesConsumed?: () => void
  readonly value: string
  readonly onChange: (value: string) => void
  readonly onSubmit: () => void
  readonly onCancel?: () => void
  readonly busy: boolean
  readonly label: string
  readonly submitLabel: string
  readonly imageUploadContext?: DriveDocumentImageUploadContext
  readonly expanded?: boolean
  readonly onExpand?: () => void
  readonly fieldVariant?: 'primary' | 'secondary'
}) {
  const editorHandleRef = useRef<TipTapMessageEditorHandle | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const activeRef = useRef(true)
  const drainingRef = useRef(false)
  const activeDrainIdRef = useRef(0)
  const uploadQueueRef = useRef<File[]>([])
  const sourceModeRef = useRef(false)
  const uploadSessionRef = useRef(0)
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const busyRef = useRef(busy)
  busyRef.current = busy
  const imageUploadContextRef = useRef(imageUploadContext)
  imageUploadContextRef.current = imageUploadContext
  const valueRef = useRef(value)
  valueRef.current = value
  const onPendingImagesConsumedRef = useRef(onPendingImagesConsumed)
  onPendingImagesConsumedRef.current = onPendingImagesConsumed

  const [error, setError] = useState<string | null>(null)
  const [queueBusy, setQueueBusy] = useState(false)

  const emitChange = useCallback(
    (nextValue: string) => {
      valueRef.current = nextValue
      onChange(nextValue)
    },
    [onChange],
  )

  const { uploadDocumentImage, uploadingImage, invalidatePendingUploads } =
    useDriveDocumentImageUpload({
      canEdit: !busy,
      itemId: imageUploadContext?.itemId ?? '',
      imageUploadContext,
      telemetryComponent: 'drive-message-editor',
      onError: setError,
    })

  const invalidateAllUploads = useCallback(() => {
    uploadSessionRef.current += 1
    activeDrainIdRef.current += 1
    uploadQueueRef.current = []
    drainingRef.current = false
    setQueueBusy(false)
    invalidatePendingUploads()
  }, [invalidatePendingUploads])

  const uploadScopeKey = imageUploadContext
    ? `${imageUploadContext.kind}:${imageUploadContext.itemId}:${imageUploadContext.purpose}:${imageUploadContext.kind === 'share' ? imageUploadContext.shareId : ''}`
    : ''
  const prevUploadScopeKeyRef = useRef(uploadScopeKey)

  useEffect(() => {
    if (prevUploadScopeKeyRef.current === uploadScopeKey) return
    prevUploadScopeKeyRef.current = uploadScopeKey
    invalidateAllUploads()
  }, [invalidateAllUploads, uploadScopeKey])

  const drainUploadQueue = useCallback(
    async (sessionAtStart: number) => {
      if (drainingRef.current) return
      if (!activeRef.current || uploadSessionRef.current !== sessionAtStart) {
        return
      }
      if (uploadQueueRef.current.length === 0) {
        setQueueBusy(false)
        return
      }
      drainingRef.current = true
      const drainId = ++activeDrainIdRef.current
      setQueueBusy(true)
      try {
        while (uploadQueueRef.current.length > 0) {
          if (
            !activeRef.current ||
            uploadSessionRef.current !== sessionAtStart ||
            busyRef.current ||
            !imageUploadContextRef.current
          ) {
            return
          }
          const file = uploadQueueRef.current[0]
          const url = await uploadDocumentImage(file)
          if (
            !activeRef.current ||
            uploadSessionRef.current !== sessionAtStart
          ) {
            return
          }
          uploadQueueRef.current.shift()
          const alt = driveDocumentImageAltText(file.name)
          const inserted =
            editorHandleRef.current?.insertImage(url, alt) ?? false
          if (!inserted) {
            emitChange(appendMarkdownImage(valueRef.current, alt, url))
          }
        }
      } catch (cause) {
        if (activeRef.current && uploadSessionRef.current === sessionAtStart) {
          uploadQueueRef.current = []
          setError(cause instanceof Error ? cause.message : '图片上传失败。')
        }
      } finally {
        if (activeDrainIdRef.current === drainId) {
          drainingRef.current = false
          if (
            activeRef.current &&
            uploadSessionRef.current === sessionAtStart
          ) {
            setQueueBusy(uploadQueueRef.current.length > 0)
          }
        }
      }
    },
    [emitChange, uploadDocumentImage],
  )

  const drainUploadQueueRef = useRef(drainUploadQueue)
  drainUploadQueueRef.current = drainUploadQueue

  useEffect(() => {
    activeRef.current = true
    if (uploadQueueRef.current.length > 0 && !drainingRef.current) {
      const sessionAtMount = uploadSessionRef.current
      queueMicrotask(() => {
        if (activeRef.current && uploadSessionRef.current === sessionAtMount) {
          void drainUploadQueueRef.current(sessionAtMount)
        }
      })
    }
    return () => {
      activeRef.current = false
      uploadSessionRef.current += 1
      activeDrainIdRef.current += 1
      drainingRef.current = false
    }
  }, [])

  useEffect(() => {
    if (
      !busy &&
      activeRef.current &&
      imageUploadContextRef.current &&
      uploadQueueRef.current.length > 0 &&
      !drainingRef.current
    ) {
      void drainUploadQueueRef.current(uploadSessionRef.current)
    }
  }, [busy, imageUploadContext])

  const enqueueImages = useCallback(
    (
      files: readonly (File | null)[],
      options?: { readonly deferStart?: boolean },
    ) => {
      if (files.length === 0 || busyRef.current) return
      if (!imageUploadContextRef.current) {
        setError('当前暂不支持上传图片。')
        return
      }
      const validationError = files
        .map(driveDocumentImageValidationError)
        .find(Boolean)
      if (validationError) {
        setError(validationError)
        return
      }
      const validFiles = files.filter((file): file is File => file !== null)
      if (validFiles.length === 0) return

      uploadQueueRef.current.push(...validFiles)
      setQueueBusy(true)

      const sessionAtEnqueue = uploadSessionRef.current
      if (options?.deferStart) {
        queueMicrotask(() => {
          if (
            activeRef.current &&
            uploadSessionRef.current === sessionAtEnqueue
          ) {
            void drainUploadQueueRef.current(sessionAtEnqueue)
          }
        })
        return
      }
      void drainUploadQueueRef.current(sessionAtEnqueue)
    },
    [],
  )

  const consumedImagesRef = useRef<readonly File[] | null>(null)
  useEffect(() => {
    if (expanded) editorHandleRef.current?.focus()
    else sourceModeRef.current = false
  }, [expanded])

  useEffect(() => {
    if (!pendingImages.length) {
      consumedImagesRef.current = null
      return
    }
    if (consumedImagesRef.current === pendingImages) return
    consumedImagesRef.current = pendingImages
    onPendingImagesConsumedRef.current?.()
    enqueueImages([...pendingImages], { deferStart: true })
  }, [enqueueImages, pendingImages])

  const handlePlaceholderImageSettled = useCallback(
    (settlement: DriveTipTapPastePlaceholderSettlement) => {
      const currentValue = valueRef.current
      if (
        !expandedRef.current ||
        sourceModeRef.current ||
        currentValue.includes(settlement.placeholderSrc)
      ) {
        if (!currentValue.includes(settlement.placeholderSrc)) return
        const nextValue =
          settlement.kind === 'resolved'
            ? currentValue
                .split(settlement.placeholderSrc)
                .join(settlement.url)
            : removePlaceholderTokenFromMarkdown(
                currentValue,
                settlement.placeholderSrc,
              )
        if (nextValue !== currentValue) {
          emitChange(nextValue)
        }
      }
    },
    [emitChange],
  )

  const handleSourceModeChange = useCallback((nextSourceMode: boolean) => {
    sourceModeRef.current = nextSourceMode
  }, [])

  const handleSourceModeImageUploaded = useCallback(
    ({ alt, url }: { readonly alt: string; readonly url: string }) => {
      if (!activeRef.current) return
      emitChange(appendMarkdownImage(valueRef.current, alt, url))
    },
    [emitChange],
  )

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (
      expanded &&
      !sourceModeRef.current &&
      isInsideRichEditable(event.target)
    ) {
      return
    }
    const images = extractClipboardImageFiles(event.clipboardData)
    if (!images.length) return
    event.preventDefault()
    event.stopPropagation()
    if (!expanded) onExpand?.()
    enqueueImages(images)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (
      expanded &&
      !sourceModeRef.current &&
      isInsideRichEditable(event.target)
    ) {
      return
    }
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (!files.length) return
    event.preventDefault()
    event.stopPropagation()
    if (!expanded) onExpand?.()
    enqueueImages(files)
  }

  const tooLong = value.trim().length > DRIVE_MESSAGE_BODY_MAX_LENGTH
  const hasPendingUploadToken = value.includes(DRIVE_PENDING_IMAGE_UPLOAD_PREFIX)
  const uploading = uploadingImage || queueBusy

  return (
    <div
      className='w-full min-w-0 space-y-3'
      onPasteCapture={handlePaste}
      onDropCapture={handleDrop}
      onDragOverCapture={(event) => {
        if (Array.from(event.dataTransfer?.types ?? []).includes('Files'))
          event.preventDefault()
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's')
          event.preventDefault()
      }}
    >
      {!expanded ? (
        <TextArea
          fullWidth
          variant={fieldVariant}
          aria-label={label}
          placeholder='写下留言…'
          rows={3}
          value={value}
          disabled={busy}
          onChange={(event) => emitChange(event.target.value)}
          onFocus={onExpand}
        />
      ) : (
        <>
          <TipTapMessageEditor
            editorRef={editorHandleRef}
            value={value}
            onChange={emitChange}
            label={label}
            placeholder='写下留言…'
            disabled={busy}
            autoFocus={expanded}
            fieldVariant={fieldVariant}
            onUploadImage={uploadDocumentImage}
            onError={setError}
            getUploadSession={() => uploadSessionRef.current}
            onPlaceholderImageSettled={handlePlaceholderImageSettled}
            onSourceModeChange={handleSourceModeChange}
            onSourceModeImageUploaded={handleSourceModeImageUploaded}
            getMarkdownDraft={() => valueRef.current}
          />
          <input
            ref={fileInputRef}
            type='file'
            multiple
            accept={DRIVE_DOCUMENT_IMAGE_ACCEPT}
            className='hidden'
            disabled={busy || uploading}
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? [])
              event.currentTarget.value = ''
              enqueueImages(files)
            }}
          />
        </>
      )}
      <div className='flex flex-wrap items-center gap-2'>
        <Button
          type='button'
          isDisabled={
            busy ||
            uploading ||
            hasPendingUploadToken ||
            !value.trim() ||
            tooLong
          }
          onPress={() => {
            if (
              !drainingRef.current &&
              uploadQueueRef.current.length === 0 &&
              !uploadingImage &&
              !valueRef.current.includes(DRIVE_PENDING_IMAGE_UPLOAD_PREFIX)
            ) {
              onSubmit()
            }
          }}
        >
          {busy ? '提交中' : submitLabel}
        </Button>
        {expanded ? (
          <Button
            type='button'
            variant='ghost'
            isDisabled={busy || uploading || !imageUploadContext}
            onPress={() => fileInputRef.current?.click()}
          >
            <ImagePlus data-icon='inline-start' />
            插入图片
          </Button>
        ) : null}
        {onCancel ? (
          <Button
            type='button'
            variant='ghost'
            isDisabled={busy}
            onPress={() => {
              invalidateAllUploads()
              onCancel()
            }}
          >
            取消
          </Button>
        ) : null}
        {uploading ? (
          <span role='status' className='text-sm text-muted'>
            上传中
          </span>
        ) : null}
      </div>
      {tooLong ? (
        <p role='alert' className='text-sm text-danger'>
          留言内容不能超过 4000 字符。
        </p>
      ) : null}
      {error ? (
        <p role='alert' className='text-sm text-danger'>
          {error}
        </p>
      ) : null}
    </div>
  )
}
