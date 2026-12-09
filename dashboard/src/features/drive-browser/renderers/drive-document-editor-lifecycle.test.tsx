// @vitest-environment jsdom

import { act, useImperativeHandle, type Ref } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DriveBrowserSnapshotDto } from '@synapse/shared'
import { ApiError } from '@/lib/api'
import { useDriveDocumentEditorLifecycle } from './drive-document-editor-lifecycle'
import type { DriveRendererEditContext } from './drive-renderer-shell'
;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const telemetry = vi.hoisted(() => ({ finish: vi.fn(), start: vi.fn() }))

vi.mock('../shared/drive-telemetry', () => ({
  startDriveOperation: (...args: unknown[]) => {
    telemetry.start(...args)
    return telemetry.finish
  },
}))

type HarnessApi = {
  readonly updateValue: (value: string) => void
  readonly setDirtyState: (dirty: boolean) => void
  readonly save: () => Promise<void>
  readonly reload: () => Promise<void>
  readonly requestReload: () => void
}

type HarnessProps = {
  readonly itemId?: string
  readonly initialText: string
  readonly currentVersionId?: string
  readonly editContext: DriveRendererEditContext
  readonly onReplaceValue?: (value: string) => string | void
  readonly getLiveValue?: () => string
  readonly apiRef: Ref<HarnessApi>
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  telemetry.finish.mockReset()
  telemetry.start.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('useDriveDocumentEditorLifecycle', () => {
  it('keeps edits made while a save is pending dirty after the saved version is acknowledged', async () => {
    const pendingSave = deferred<void>()
    const saveText = vi.fn(async () => {
      await pendingSave.promise
      return {} as never
    })
    const apiRef = { current: null } as { current: HarnessApi | null }
    const props = harnessProps(apiRef, saveText)
    renderHarness(props)

    act(() => apiRef.current?.updateValue('# Submitted'))
    let savePromise: Promise<void> | undefined
    act(() => {
      savePromise = apiRef.current?.save()
    })
    await act(async () => apiRef.current?.reload())
    act(() => apiRef.current?.updateValue('# Newer draft'))
    renderHarness({
      ...props,
      initialText: '# Submitted',
      currentVersionId: 'version-2',
    })

    expect(status()).toEqual({
      value: '# Newer draft',
      dirty: 'true',
      conflict: 'false',
      reloadConfirm: 'false',
    })
    expect(saveAcknowledged()).toBe(true)
    expect(saveText).toHaveBeenCalledWith({
      text: '# Submitted',
      baseVersionId: 'version-1',
    })
    expect(props.editContext.reload).not.toHaveBeenCalled()

    await act(async () => {
      pendingSave.resolve()
      await savePromise
    })
    renderHarness({
      ...props,
      initialText: '# Submitted',
      currentVersionId: 'version-2',
    })

    expect(status()).toEqual({
      value: '# Newer draft',
      dirty: 'true',
      conflict: 'false',
      reloadConfirm: 'false',
    })
    expect(saveAcknowledged()).toBe(false)
    expect(telemetry.finish).toHaveBeenCalledWith('success')
  })

  it('preserves the local draft and opens recovery when the current version conflicts', async () => {
    const saveText = vi.fn(async () => {
      throw new ApiError('文件已有新内容。', 409)
    })
    const apiRef = { current: null } as { current: HarnessApi | null }
    renderHarness(harnessProps(apiRef, saveText))

    act(() => apiRef.current?.updateValue('# Local draft'))
    await act(async () => apiRef.current?.save())

    expect(status()).toEqual({
      value: '# Local draft',
      dirty: 'true',
      conflict: 'true',
      reloadConfirm: 'false',
    })
    expect(telemetry.finish).toHaveBeenCalledWith('failure')
  })

  it('confirms a dirty reload, replaces the draft, and excludes a concurrent save', async () => {
    const pendingReload = deferred<DriveBrowserSnapshotDto>()
    const saveText = vi.fn(async () => ({}) as never)
    const reload = vi.fn(() => pendingReload.promise)
    const onReplaceValue = vi.fn((value: string) => value)
    const apiRef = { current: null } as { current: HarnessApi | null }
    renderHarness(harnessProps(apiRef, saveText, { reload, onReplaceValue }))

    act(() => apiRef.current?.updateValue('# Local draft'))
    act(() => apiRef.current?.requestReload())
    expect(status().reloadConfirm).toBe('true')

    let reloadPromise: Promise<void> | undefined
    act(() => {
      reloadPromise = apiRef.current?.reload()
    })
    await act(async () => apiRef.current?.save())
    expect(saveText).not.toHaveBeenCalled()

    await act(async () => {
      pendingReload.resolve({
        preview: { text: '# Server' },
      } as DriveBrowserSnapshotDto)
      await reloadPromise
    })

    expect(onReplaceValue).toHaveBeenLastCalledWith('# Server', 'reload')
    expect(status()).toEqual({
      value: '# Server',
      dirty: 'false',
      conflict: 'false',
      reloadConfirm: 'false',
    })
    expect(telemetry.finish).toHaveBeenCalledWith('success')
  })

  it('ignores stale in-flight save settlements (success, error, 409) after switching itemId', async () => {
    const file1Save = deferred<void>()
    const file2Save = deferred<void>()
    const file3Save = deferred<void>()
    const onReplaceValue = vi.fn((value: string) => value)
    const apiRef = { current: null } as { current: HarnessApi | null }

    // 1. In-flight 409 from file-1 must not open conflict dialog or overwrite file-2
    const file1Props = harnessProps(
      apiRef,
      vi.fn(async () => {
        await file1Save.promise
        return {} as never
      }),
      { itemId: 'file-1', onReplaceValue },
    )
    renderHarness(file1Props)
    act(() => apiRef.current?.updateValue('# File 1 conflict'))
    let file1Promise: Promise<void> | undefined
    act(() => {
      file1Promise = apiRef.current?.save()
    })

    const file2Props = harnessProps(
      apiRef,
      vi.fn(async () => {
        await file2Save.promise
        return {} as never
      }),
      { itemId: 'file-2', onReplaceValue },
    )
    renderHarness({
      ...file2Props,
      initialText: '# File 2',
      currentVersionId: 'version-2',
    })

    await act(async () => {
      file1Save.reject(new ApiError('文件已有新内容。', 409))
      await file1Promise
    })

    expect(status()).toEqual({
      value: '# File 2',
      dirty: 'false',
      conflict: 'false',
      reloadConfirm: 'false',
    })
    expect(errorText()).toBe('')

    // 2. file-2 is NOT blocked by file-1's still-settling operation, and file-2 error does not leak to file-3
    act(() => apiRef.current?.updateValue('# File 2 error draft'))
    let file2Promise: Promise<void> | undefined
    act(() => {
      file2Promise = apiRef.current?.save()
    })

    const file3Props = harnessProps(
      apiRef,
      vi.fn(async () => {
        await file3Save.promise
        return {} as never
      }),
      { itemId: 'file-3', onReplaceValue },
    )
    renderHarness({
      ...file3Props,
      initialText: '# File 3',
      currentVersionId: 'version-3',
    })

    await act(async () => {
      file2Save.reject(new Error('网络失败'))
      await file2Promise
    })

    expect(status()).toEqual({
      value: '# File 3',
      dirty: 'false',
      conflict: 'false',
      reloadConfirm: 'false',
    })
    expect(errorText()).toBe('')

    // 3. In-flight save success from file-3 must not clear dirty or replace draft on file-4
    act(() => apiRef.current?.updateValue('# File 3 saved'))
    let file3Promise: Promise<void> | undefined
    act(() => {
      file3Promise = apiRef.current?.save()
    })

    onReplaceValue.mockClear()
    const file4Props = harnessProps(
      apiRef,
      vi.fn(async () => ({}) as never),
      { itemId: 'file-4', onReplaceValue },
    )
    renderHarness({
      ...file4Props,
      initialText: '# File 4',
      currentVersionId: 'version-4',
    })
    expect(onReplaceValue).toHaveBeenCalledTimes(1)
    expect(onReplaceValue).toHaveBeenLastCalledWith('# File 4', 'external')
    onReplaceValue.mockClear()

    act(() => apiRef.current?.updateValue('# File 4 local draft'))

    await act(async () => {
      file3Save.resolve()
      await file3Promise
    })

    expect(status()).toEqual({
      value: '# File 4 local draft',
      dirty: 'true',
      conflict: 'false',
      reloadConfirm: 'false',
    })
    expect(errorText()).toBe('')
    expect(onReplaceValue).not.toHaveBeenCalled()
  })

  it('ignores stale in-flight reload settlements (success and error) after switching itemId', async () => {
    const file1Reload = deferred<DriveBrowserSnapshotDto>()
    const file2Reload = deferred<DriveBrowserSnapshotDto>()
    const onReplaceValue = vi.fn((value: string) => value)
    const apiRef = { current: null } as { current: HarnessApi | null }

    const file1Props = harnessProps(apiRef, vi.fn(async () => ({}) as never), {
      itemId: 'file-1',
      onReplaceValue,
      editContext: {
        reload: vi.fn(() => file1Reload.promise),
        reloading: false,
        saveText: vi.fn(async () => ({}) as never),
        savingText: false,
      },
    })
    renderHarness(file1Props)

    let reload1Promise: Promise<void> | undefined
    act(() => {
      reload1Promise = apiRef.current?.reload()
    })

    const file2Props = harnessProps(apiRef, vi.fn(async () => ({}) as never), {
      itemId: 'file-2',
      onReplaceValue,
      editContext: {
        reload: vi.fn(() => file2Reload.promise),
        reloading: false,
        saveText: vi.fn(async () => ({}) as never),
        savingText: false,
      },
    })
    renderHarness({
      ...file2Props,
      initialText: '# File 2',
      currentVersionId: 'version-2',
    })
    onReplaceValue.mockClear()
    act(() => apiRef.current?.updateValue('# File 2 draft'))

    await act(async () => {
      file1Reload.resolve({
        preview: { text: '# Stale File 1 Server' },
      } as DriveBrowserSnapshotDto)
      await reload1Promise
    })

    expect(status()).toEqual({
      value: '# File 2 draft',
      dirty: 'true',
      conflict: 'false',
      reloadConfirm: 'false',
    })
    expect(onReplaceValue).not.toHaveBeenCalled()

    // file-2 reload fails after switching to file-3 -> error must not leak to file-3
    let reload2Promise: Promise<void> | undefined
    act(() => {
      reload2Promise = apiRef.current?.reload()
    })

    renderHarness({
      ...harnessProps(apiRef, vi.fn(async () => ({}) as never), {
        itemId: 'file-3',
        onReplaceValue,
      }),
      initialText: '# File 3',
      currentVersionId: 'version-3',
    })

    await act(async () => {
      file2Reload.reject(new Error('文件读取失败'))
      await reload2Promise
    })

    expect(status()).toEqual({
      value: '# File 3',
      dirty: 'false',
      conflict: 'false',
      reloadConfirm: 'false',
    })
    expect(errorText()).toBe('')
  })

  it('retains acknowledged save until matching initialText arrives so post-save edits are not wiped', async () => {
    const saveText = vi.fn(async () => ({}) as never)
    const onReplaceValue = vi.fn((value: string) => value)
    const apiRef = { current: null } as { current: HarnessApi | null }
    const props = harnessProps(apiRef, saveText, { onReplaceValue })
    renderHarness(props)

    act(() => apiRef.current?.updateValue('# Submitted'))
    await act(async () => {
      await apiRef.current?.save()
    })

    // Save settled BEFORE parent snapshot updated initialText/currentVersionId
    expect(status()).toEqual({
      value: '# Submitted',
      dirty: 'false',
      conflict: 'false',
      reloadConfirm: 'false',
    })

    // User types more while waiting for parent snapshot refresh
    act(() => apiRef.current?.updateValue('# Post-save draft'))
    onReplaceValue.mockClear()

    // Parent async snapshot refresh now arrives
    renderHarness({
      ...props,
      initialText: '# Submitted',
      currentVersionId: 'version-2',
    })

    expect(status()).toEqual({
      value: '# Post-save draft',
      dirty: 'true',
      conflict: 'false',
      reloadConfirm: 'false',
    })
    expect(saveAcknowledged()).toBe(true)
    expect(onReplaceValue).not.toHaveBeenCalled()

    // Consumed after matching initialText update
    renderHarness({
      ...props,
      initialText: '# Submitted',
      currentVersionId: 'version-2',
    })
    expect(saveAcknowledged()).toBe(false)
    expect(status().value).toBe('# Post-save draft')
    expect(status().dirty).toBe('true')
  })

  it('supports lazy getLiveValue and setDirtyState, syncs localValue on 409, and reconciles concurrent lazy edits', async () => {
    let liveDraft = '# Initial'
    const pendingSave = deferred<void>()
    const saveText = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('文件已有新内容。', 409))
      .mockImplementationOnce(async () => {
        await pendingSave.promise
        return {} as never
      })
    const apiRef = { current: null } as { current: HarnessApi | null }
    const props: HarnessProps = {
      ...harnessProps(apiRef, saveText),
      getLiveValue: () => liveDraft,
    }
    renderHarness(props)

    liveDraft = '# Lazy Rich Draft'
    act(() => apiRef.current?.setDirtyState(true))
    expect(status()).toEqual({
      value: '# Initial',
      dirty: 'true',
      conflict: 'false',
      reloadConfirm: 'false',
    })

    // 409 conflict must read getLiveValue() and populate `value` for recovery download
    await act(async () => apiRef.current?.save())
    expect(saveText).toHaveBeenNthCalledWith(1, {
      text: '# Lazy Rich Draft',
      baseVersionId: 'version-1',
    })
    expect(status()).toEqual({
      value: '# Lazy Rich Draft',
      dirty: 'true',
      conflict: 'true',
      reloadConfirm: 'false',
    })

    // Retry save and make another lazy edit while save is in flight
    let secondSave: Promise<void> | undefined
    act(() => {
      secondSave = apiRef.current?.save()
    })
    liveDraft = '# Newer Lazy Draft'
    act(() => apiRef.current?.setDirtyState(true))

    await act(async () => {
      pendingSave.resolve()
      await secondSave
    })

    expect(status().dirty).toBe('true')
    expect(status().value).toBe('# Newer Lazy Draft')

    // Async parent snapshot refresh arrives with '# Lazy Rich Draft' -> keeps '# Newer Lazy Draft' dirty
    renderHarness({
      ...props,
      initialText: '# Lazy Rich Draft',
      currentVersionId: 'version-2',
    })
    expect(status().dirty).toBe('true')
    expect(status().value).toBe('# Newer Lazy Draft')
    expect(saveAcknowledged()).toBe(true)
  })
})

function LifecycleHarness({
  itemId = 'file-1',
  initialText,
  currentVersionId = 'version-1',
  editContext,
  onReplaceValue,
  getLiveValue,
  apiRef,
}: HarnessProps) {
  const lifecycle = useDriveDocumentEditorLifecycle({
    itemId,
    initialText,
    currentVersionId,
    editContext,
    canEdit: true,
    telemetryComponent: 'drive-test-editor',
    onReplaceValue,
    getLiveValue,
  })
  useImperativeHandle(
    apiRef,
    () => ({
      updateValue: lifecycle.updateValue,
      setDirtyState: lifecycle.setDirtyState,
      save: () => lifecycle.save(),
      reload: lifecycle.reload,
      requestReload: lifecycle.requestReload,
    }),
    [
      lifecycle.reload,
      lifecycle.requestReload,
      lifecycle.save,
      lifecycle.setDirtyState,
      lifecycle.updateValue,
    ]
  )
  return (
    <div
      data-value={lifecycle.value}
      data-dirty={lifecycle.dirty}
      data-conflict={lifecycle.conflictOpen}
      data-reload-confirm={lifecycle.reloadConfirmOpen}
      data-save-acknowledged={lifecycle.saveAcknowledged}
      data-error={lifecycle.error ?? ''}
    />
  )
}

function harnessProps(
  apiRef: Ref<HarnessApi>,
  saveText: DriveRendererEditContext['saveText'],
  overrides: Partial<
    Pick<HarnessProps, 'itemId' | 'editContext' | 'onReplaceValue'>
  > = {}
): HarnessProps {
  return {
    itemId: overrides.itemId,
    initialText: '# Initial',
    editContext: overrides.editContext ?? {
      reload: vi.fn(
        async () =>
          ({ preview: { text: '# Server' } }) as DriveBrowserSnapshotDto
      ),
      reloading: false,
      saveText,
      savingText: false,
    },
    onReplaceValue: overrides.onReplaceValue,
    apiRef,
  }
}

function renderHarness(props: HarnessProps) {
  act(() => root.render(<LifecycleHarness {...props} />))
}

function status() {
  const state = host.firstElementChild as HTMLDivElement
  return {
    value: state.dataset.value,
    dirty: state.dataset.dirty,
    conflict: state.dataset.conflict,
    reloadConfirm: state.dataset.reloadConfirm,
  }
}

function errorText() {
  return (host.firstElementChild as HTMLDivElement).dataset.error ?? ''
}

function saveAcknowledged() {
  return (
    (host.firstElementChild as HTMLDivElement).dataset.saveAcknowledged ===
    'true'
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}
