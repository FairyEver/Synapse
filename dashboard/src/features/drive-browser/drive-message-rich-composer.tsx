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
  removePlaceholderTokenFromMarkdown,
  type DriveTipTapPastePlaceholderSettlement,
} from './renderers/tiptap/tiptap-paste-handler'

function extractClipboardImages(
  clipboardData: DataTransfer,
): readonly (File | null)[] {
  const imageItems = Array.from(clipboardData.items ?? []).filter((item) =>
    item.type.startsWith('image/'),
  )
  if (imageItems.length > 0) {
    return imageItems.map((item) => item.getAsFile())
  }
  return Array.from(clipboardData.files ?? []).filter((file) =>
    file.type.startsWith('image/'),
  )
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
  const pendingRef = useRef(false)
  const sourceModeRef = useRef(false)
  const uploadSessionRef = useRef(0)
  const valueRef = useRef(value)
  valueRef.current = value

  const [error, setError] = useState<string | null>(null)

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
    invalidatePendingUploads()
  }, [invalidatePendingUploads])

  useEffect(() => {
    activeRef.current = true
    return () => {
      activeRef.current = false
      uploadSessionRef.current += 1
    }
  }, [])

  useEffect(() => {
    uploadSessionRef.current += 1
  }, [
    imageUploadContext?.itemId,
    imageUploadContext?.kind,
    imageUploadContext?.purpose,
    imageUploadContext?.kind === 'share' ? imageUploadContext.shareId : null,
  ])

  const insertImages = useCallback(
    async (files: readonly (File | null)[]) => {
      if (
        busy ||
        pendingRef.current ||
        !imageUploadContext ||
        files.length === 0
      )
        return
      const validationError = files
        .map(driveDocumentImageValidationError)
        .find(Boolean)
      if (validationError) {
        setError(validationError)
        return
      }
      pendingRef.current = true
      const sessionAtStart = uploadSessionRef.current
      try {
        for (const file of files) {
          if (!file) continue
          const url = await uploadDocumentImage(file)
          if (!activeRef.current || uploadSessionRef.current !== sessionAtStart)
            return
          const alt = driveDocumentImageAltText(file.name).replace(
            /[\\[\]]/gu,
            '\\$&',
          )
          const inserted = editorHandleRef.current?.insertImage(url, alt) ?? false
          if (!inserted) {
            const markdown = `![${alt}](${url})`
            const next = `${valueRef.current}\n\n${markdown}`.trim()
            valueRef.current = next
            onChange(next)
          }
        }
      } catch (cause) {
        if (activeRef.current && uploadSessionRef.current === sessionAtStart)
          setError(cause instanceof Error ? cause.message : '图片上传失败。')
      } finally {
        pendingRef.current = false
      }
    },
    [busy, imageUploadContext, onChange, uploadDocumentImage],
  )

  const consumedImagesRef = useRef<readonly File[] | null>(null)
  useEffect(() => {
    if (expanded) editorHandleRef.current?.focus()
    else sourceModeRef.current = false
  }, [expanded])

  useEffect(() => {
    if (!pendingImages.length || consumedImagesRef.current === pendingImages)
      return
    consumedImagesRef.current = pendingImages
    onPendingImagesConsumed?.()
    void insertImages([...pendingImages])
  }, [insertImages, onPendingImagesConsumed, pendingImages])

  const handlePlaceholderImageSettled = useCallback(
    (settlement: DriveTipTapPastePlaceholderSettlement) => {
      if (!sourceModeRef.current) return
      const currentValue = valueRef.current
      if (!currentValue.includes(settlement.placeholderSrc)) return
      const nextValue =
        settlement.kind === 'resolved'
          ? currentValue.split(settlement.placeholderSrc).join(settlement.url)
          : removePlaceholderTokenFromMarkdown(
              currentValue,
              settlement.placeholderSrc,
            )
      if (nextValue !== currentValue) {
        valueRef.current = nextValue
        onChange(nextValue)
      }
    },
    [onChange],
  )

  const handleSourceModeChange = useCallback((nextSourceMode: boolean) => {
    sourceModeRef.current = nextSourceMode
  }, [])

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (
      expanded &&
      !sourceModeRef.current &&
      event.target instanceof Element &&
      event.target.closest('.drive-tiptap-content')
    ) {
      return
    }
    const images = extractClipboardImages(event.clipboardData)
    if (!images.length) return
    event.preventDefault()
    event.stopPropagation()
    if (!expanded) onExpand?.()
    void insertImages(images)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (
      expanded &&
      !sourceModeRef.current &&
      event.target instanceof Element &&
      event.target.closest('.drive-tiptap-content')
    ) {
      return
    }
    const files = Array.from(event.dataTransfer.files ?? [])
    if (!files.length) return
    event.preventDefault()
    event.stopPropagation()
    if (!expanded) onExpand?.()
    void insertImages(files)
  }

  const tooLong = value.trim().length > DRIVE_MESSAGE_BODY_MAX_LENGTH
  const hasPendingUploadToken = value.includes(DRIVE_PENDING_IMAGE_UPLOAD_PREFIX)

  return (
    <div
      className='w-full min-w-0 space-y-3'
      onPasteCapture={handlePaste}
      onDropCapture={handleDrop}
      onDragOverCapture={(event) => {
        if (Array.from(event.dataTransfer.types ?? []).includes('Files'))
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
          onChange={(event) => onChange(event.target.value)}
          onFocus={onExpand}
        />
      ) : (
        <>
          <TipTapMessageEditor
            editorRef={editorHandleRef}
            value={value}
            onChange={onChange}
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
          />
          <input
            ref={fileInputRef}
            type='file'
            multiple
            accept={DRIVE_DOCUMENT_IMAGE_ACCEPT}
            className='hidden'
            disabled={busy || uploadingImage}
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? [])
              event.currentTarget.value = ''
              void insertImages(files)
            }}
          />
        </>
      )}
      <div className='flex flex-wrap items-center gap-2'>
        <Button
          type='button'
          isDisabled={
            busy ||
            uploadingImage ||
            hasPendingUploadToken ||
            !value.trim() ||
            tooLong
          }
          onPress={() => {
            if (
              !pendingRef.current &&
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
            isDisabled={busy || uploadingImage || !imageUploadContext}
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
        {uploadingImage ? (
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
