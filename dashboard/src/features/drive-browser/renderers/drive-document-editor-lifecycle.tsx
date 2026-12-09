import { AlertDialog, Button } from '@heroui/react'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { Download } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { buildDashboardSignInUrl } from '@/lib/dashboard-redirect'
import { startDriveOperation } from '../shared/drive-telemetry'
import type { DriveRendererEditContext } from './drive-renderer-shell'
export type DriveDocumentSaveAttempt = {
  readonly itemId: string
  readonly initialText: string
}
type DriveDocumentEditorReplaceReason = 'external' | 'reload' | 'save'
type DriveDocumentPreparedSave = {
  readonly text: string
  readonly savedValue?: string
  readonly acknowledgedText?: string
}
type DriveDocumentEditorSaveOptions = {
  readonly blocked?: boolean
  readonly prepare?: (submittedValue: string) => DriveDocumentPreparedSave
  readonly onSaved?: () => void | Promise<void>
}
export function useDriveDocumentEditorLifecycle({
  itemId,
  initialText,
  currentVersionId,
  editContext,
  canEdit,
  telemetryComponent,
  onReplaceValue,
  replaceInitialValue = false,
  getLiveValue,
}: {
  readonly itemId: string
  readonly initialText: string
  readonly currentVersionId?: string | null
  readonly editContext?: DriveRendererEditContext
  readonly canEdit: boolean
  readonly telemetryComponent: string
  readonly onReplaceValue?: (
    value: string,
    reason: DriveDocumentEditorReplaceReason
  ) => string | void
  readonly replaceInitialValue?: boolean
  readonly getLiveValue?: () => string
}) {
  const savedValueRef = useRef(initialText)
  const valueRef = useRef(initialText)
  const pendingSaveRef = useRef<DriveDocumentSaveAttempt | null>(null)
  const operationInFlightRef = useRef<'save' | 'reload' | null>(null)
  const activeItemSessionRef = useRef(0)
  const externalSourceRef = useRef({ itemId, currentVersionId, initialText })
  const onReplaceValueRef = useRef(onReplaceValue)
  onReplaceValueRef.current = onReplaceValue
  const getLiveValueRef = useRef(getLiveValue)
  getLiveValueRef.current = getLiveValue
  const [value, setValue] = useState(initialText)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflictOpen, setConflictOpen] = useState(false)
  const [reloadConfirmOpen, setReloadConfirmOpen] = useState(false)
  const canSave =
    canEdit && dirty && !editContext?.savingText && !editContext?.reloading
  const saveAcknowledged = isDriveDocumentSaveAcknowledged(
    pendingSaveRef.current,
    itemId,
    initialText
  )
  useEffect(() => {
    activeItemSessionRef.current += 1
    operationInFlightRef.current = null
    return () => {
      activeItemSessionRef.current += 1
      operationInFlightRef.current = null
    }
  }, [itemId])
  const readLiveValue = useCallback(() => {
    if (getLiveValueRef.current) {
      const liveValue = getLiveValueRef.current()
      valueRef.current = liveValue
      return liveValue
    }
    return valueRef.current
  }, [])
  const applyReplacement = useCallback(
    (nextValue: string, reason: DriveDocumentEditorReplaceReason) => {
      pendingSaveRef.current = null
      valueRef.current = nextValue
      savedValueRef.current = nextValue
      const appliedValue =
        onReplaceValueRef.current?.(nextValue, reason) ?? nextValue
      valueRef.current = appliedValue
      savedValueRef.current = appliedValue
      setValue(appliedValue)
      setDirty(false)
      return appliedValue
    },
    []
  )
  useEffect(() => {
    const previousSource = externalSourceRef.current
    const sourceChanged =
      previousSource.itemId !== itemId ||
      previousSource.currentVersionId !== currentVersionId ||
      previousSource.initialText !== initialText
    externalSourceRef.current = { itemId, currentVersionId, initialText }
    if (previousSource.itemId !== itemId) {
      pendingSaveRef.current = null
    }
    if (!sourceChanged && !replaceInitialValue) return
    savedValueRef.current = initialText
    if (
      isDriveDocumentSaveAcknowledged(
        pendingSaveRef.current,
        itemId,
        initialText
      )
    ) {
      pendingSaveRef.current = null
      const liveValue = readLiveValue()
      setDirty(liveValue !== initialText)
      return
    }
    applyReplacement(initialText, 'external')
    setError(null)
    setConflictOpen(false)
    setReloadConfirmOpen(false)
  }, [
    applyReplacement,
    currentVersionId,
    initialText,
    itemId,
    readLiveValue,
    replaceInitialValue,
  ])
  const updateValue = useCallback((nextValue: string) => {
    valueRef.current = nextValue
    setValue(nextValue)
    setDirty(nextValue !== savedValueRef.current)
  }, [])
  const setDirtyState = useCallback((nextDirty: boolean) => {
    setDirty((current) => (current === nextDirty ? current : nextDirty))
  }, [])
  const acceptValue = useCallback((nextValue: string) => {
    valueRef.current = nextValue
    savedValueRef.current = nextValue
    setValue(nextValue)
    setDirty(false)
  }, [])
  const replaceValueWithoutDirtyChange = useCallback((nextValue: string) => {
    valueRef.current = nextValue
    setValue(nextValue)
  }, [])
  const save = useCallback(
    async ({
      blocked,
      prepare,
      onSaved,
    }: DriveDocumentEditorSaveOptions = {}) => {
      if (
        !canSave ||
        blocked ||
        operationInFlightRef.current ||
        !currentVersionId ||
        !editContext
      )
        return
      const sessionAtStart = activeItemSessionRef.current
      const finishTracking = startDriveOperation(
        'web.drive.editor.save',
        telemetryComponent
      )
      operationInFlightRef.current = 'save'
      setError(null)
      const submittedValue = readLiveValue()
      const prepared = prepare?.(submittedValue) ?? { text: submittedValue }
      const savedValue = prepared.savedValue ?? prepared.text
      const saveAttempt = {
        itemId,
        initialText: prepared.acknowledgedText ?? savedValue,
      }
      pendingSaveRef.current = saveAttempt
      let savedOnServer = false
      try {
        const result = await saveDriveDocumentText(
          editContext,
          prepared.text,
          currentVersionId
        )
        if (activeItemSessionRef.current !== sessionAtStart) {
          finishTracking('cancelled')
          return
        }
        if (result === 'conflict') {
          if (pendingSaveRef.current === saveAttempt) {
            pendingSaveRef.current = null
          }
          finishTracking('failure')
          setValue(readLiveValue())
          setConflictOpen(true)
          return
        }
        savedOnServer = true
        const liveValue = readLiveValue()
        if (
          savedValue !== submittedValue &&
          liveValue === submittedValue
        ) {
          const appliedSavedValue =
            onReplaceValueRef.current?.(savedValue, 'save') ?? savedValue
          valueRef.current = appliedSavedValue
          setValue(appliedSavedValue)
        } else if (getLiveValueRef.current) {
          setValue(liveValue)
        }
        savedValueRef.current = savedValue
        setDirty(valueRef.current !== savedValue)
        await onSaved?.()
        if (activeItemSessionRef.current !== sessionAtStart) {
          finishTracking('cancelled')
          return
        }
        finishTracking('success')
      } catch (saveError) {
        if (activeItemSessionRef.current !== sessionAtStart) {
          finishTracking('cancelled')
          return
        }
        finishTracking('failure')
        setError(driveDocumentEditorErrorMessage(saveError, '保存失败。'))
      } finally {
        if (!savedOnServer || activeItemSessionRef.current !== sessionAtStart) {
          if (pendingSaveRef.current === saveAttempt) {
            pendingSaveRef.current = null
          }
        }
        if (activeItemSessionRef.current === sessionAtStart) {
          operationInFlightRef.current = null
        }
      }
    },
    [
      canSave,
      currentVersionId,
      editContext,
      itemId,
      readLiveValue,
      telemetryComponent,
    ]
  )
  const reload = useCallback(async () => {
    if (
      !editContext ||
      editContext.savingText ||
      editContext.reloading ||
      operationInFlightRef.current
    )
      return
    const sessionAtStart = activeItemSessionRef.current
    const finishTracking = startDriveOperation(
      'web.drive.editor.reload',
      telemetryComponent
    )
    operationInFlightRef.current = 'reload'
    setError(null)
    try {
      const nextText = await reloadDriveDocumentText(editContext)
      if (activeItemSessionRef.current !== sessionAtStart) {
        finishTracking('cancelled')
        return
      }
      applyReplacement(nextText, 'reload')
      setConflictOpen(false)
      setReloadConfirmOpen(false)
      finishTracking('success')
    } catch (reloadError) {
      if (activeItemSessionRef.current !== sessionAtStart) {
        finishTracking('cancelled')
        return
      }
      finishTracking('failure')
      setError(driveDocumentEditorErrorMessage(reloadError, '重新加载失败。'))
    } finally {
      if (activeItemSessionRef.current === sessionAtStart) {
        operationInFlightRef.current = null
      }
    }
  }, [applyReplacement, editContext, telemetryComponent])
  const requestReload = useCallback(() => {
    if (dirty) {
      if (getLiveValueRef.current) {
        setValue(readLiveValue())
      }
      setReloadConfirmOpen(true)
      return
    }
    void reload()
  }, [dirty, readLiveValue, reload])
  return {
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
    canSave,
    updateValue,
    setDirtyState,
    acceptValue,
    replaceValueWithoutDirtyChange,
    save,
    reload,
    requestReload,
  }
}
export async function saveDriveDocumentText(
  editContext: DriveRendererEditContext,
  text: string,
  baseVersionId: string
): Promise<'saved' | 'conflict'> {
  try {
    await editContext.saveText({ text, baseVersionId })
    return 'saved'
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) return 'conflict'
    throw error
  }
}
export async function reloadDriveDocumentText(
  editContext: DriveRendererEditContext
): Promise<string> {
  const snapshot = await editContext.reload()
  return snapshot.preview?.text ?? ''
}
export function isDriveDocumentSaveAcknowledged(
  attempt: DriveDocumentSaveAttempt | null,
  itemId: string,
  initialText: string
): boolean {
  return attempt?.itemId === itemId && attempt.initialText === initialText
}
export function isDriveDocumentSaveShortcut(
  event: ReactKeyboardEvent<HTMLElement>
): boolean {
  return (
    event.key.toLowerCase() === 's' &&
    (event.metaKey || event.ctrlKey) &&
    !event.shiftKey &&
    !event.altKey
  )
}
export function driveDocumentEditorErrorMessage(
  error: unknown,
  fallback: string
): string {
  return error instanceof Error ? error.message : fallback
}
export function buildDriveDocumentEditorLoginUrl(): string {
  if (typeof window === 'undefined') return buildDashboardSignInUrl(undefined)
  return buildDashboardSignInUrl(window.location)
}
export function downloadDriveDocumentLocalVersion(
  name: string,
  value: string
): void {
  const url = URL.createObjectURL(
    new Blob([value], { type: 'text/plain;charset=utf-8' })
  )
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  URL.revokeObjectURL(url)
}
export function DriveDocumentEditorRecoveryDialogs({
  conflictOpen,
  fileName,
  localValue,
  onConflictOpenChange,
  onReload,
  onReloadConfirmOpenChange,
  reloadConfirmOpen,
}: {
  readonly conflictOpen: boolean
  readonly fileName: string
  readonly localValue: string
  readonly onConflictOpenChange: (open: boolean) => void
  readonly onReload: () => void
  readonly onReloadConfirmOpenChange: (open: boolean) => void
  readonly reloadConfirmOpen: boolean
}) {
  return (
    <>
      <AlertDialog.Backdrop
        isOpen={reloadConfirmOpen}
        onOpenChange={onReloadConfirmOpenChange}
      >
        <AlertDialog.Container>
          <AlertDialog.Dialog data-drive-telemetry-scope='portal'>
            <AlertDialog.CloseTrigger />
            <AlertDialog.Header>
              <AlertDialog.Heading>放弃本地修改？</AlertDialog.Heading>
              <p>重新加载会用服务器内容覆盖当前未保存编辑。</p>
            </AlertDialog.Header>
            <AlertDialog.Footer className='flex-wrap'>
              <Button slot='close' variant='tertiary'>
                取消
              </Button>
              <Button
                data-drive-telemetry-event='web.drive.editor.download-local'
                type='button'
                variant='outline'
                onPress={() =>
                  downloadDriveDocumentLocalVersion(fileName, localValue)
                }
              >
                <Download data-icon='inline-start' />
                下载本地版本
              </Button>
              <Button
                data-drive-telemetry-event='web.drive.editor.conflict-reload'
                onPress={onReload}
                slot='close'
              >
                放弃并重新加载
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
      <AlertDialog.Backdrop
        isOpen={conflictOpen}
        onOpenChange={onConflictOpenChange}
      >
        <AlertDialog.Container>
          <AlertDialog.Dialog data-drive-telemetry-scope='portal'>
            <AlertDialog.CloseTrigger />
            <AlertDialog.Header>
              <AlertDialog.Heading>文件已有新内容</AlertDialog.Heading>
              <p>你的编辑仍保留，可以下载到本地或重新加载。</p>
            </AlertDialog.Header>
            <AlertDialog.Footer className='flex-wrap'>
              <Button slot='close' variant='tertiary'>
                取消
              </Button>
              <Button
                data-drive-telemetry-event='web.drive.editor.download-local'
                type='button'
                variant='outline'
                onPress={() =>
                  downloadDriveDocumentLocalVersion(fileName, localValue)
                }
              >
                <Download data-icon='inline-start' />
                下载本地版本
              </Button>
              <Button
                data-drive-telemetry-event='web.drive.editor.reload'
                onPress={onReload}
                slot='close'
              >
                重新加载
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </>
  )
}
