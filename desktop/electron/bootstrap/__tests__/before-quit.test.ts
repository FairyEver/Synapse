import { beforeEach, describe, expect, it, vi } from "vitest"

const electronMock = vi.hoisted(() => {
  const app = {
    on: vi.fn(),
    quit: vi.fn(),
    relaunch: vi.fn(),
  }

  return {
    app,
    showMessageBox: vi.fn(),
  }
})

const updateServiceMock = vi.hoisted(() => {
  const mock = {
    installQuitHandlers: null as {
      allowQuit: () => void
      canQuit: () => boolean | void
    } | null,
    installHandoffPending: false,
    cancelDownload: vi.fn(async () => {}),
    isInstallHandoffPending: vi.fn(() => mock.installHandoffPending),
    setInstallQuitHandlers: vi.fn(),
  }

  mock.setInstallQuitHandlers.mockImplementation((handlers: typeof mock.installQuitHandlers) => {
    mock.installQuitHandlers = handlers
  })

  return mock
})

const logStoreMock = vi.hoisted(() => ({
  dispose: vi.fn(async () => {}),
  flush: vi.fn(async () => {}),
}))

vi.mock("electron", () => ({
  app: electronMock.app,
  dialog: {
    showMessageBox: electronMock.showMessageBox,
  },
}))

vi.mock("../../services/config-store", () => ({
  configStore: {
    load: vi.fn(async () => ({ global: { projects: [] } })),
  },
}))

vi.mock("../../services/log-store", () => ({
  createMainLogger: () => ({
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
  logStore: logStoreMock,
}))

vi.mock("../../services/update-service", () => ({
  updateService: updateServiceMock,
}))

describe("attachBeforeQuitHandler", () => {
  beforeEach(() => {
    updateServiceMock.installQuitHandlers = null
    updateServiceMock.installHandoffPending = false
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  it("allows the app to quit when installing an update", async () => {
    const { attachBeforeQuitHandler } = await import("../before-quit")
    let allowQuit = false
    const stopAll = vi.fn(async () => {})

    attachBeforeQuitHandler({
      state: { current: null },
      registry: { stopAll } as never,
      setAllowQuit: (value) => {
        allowQuit = value
      },
      isAllowedToQuit: () => allowQuit,
    })

    const canQuit = updateServiceMock.installQuitHandlers?.canQuit()

    expect(canQuit).toBe(true)
    expect(allowQuit).toBe(false)

    updateServiceMock.installQuitHandlers?.allowQuit()

    expect(allowQuit).toBe(true)
    expect(stopAll).not.toHaveBeenCalled()
    expect(logStoreMock.dispose).not.toHaveBeenCalled()
  })

  it("blocks update install quit while knowledge base storage migration is active", async () => {
    const { attachBeforeQuitHandler } = await import("../before-quit")
    const storageMigration = {
      isActive: vi.fn(() => true),
      focusDialog: vi.fn(),
    }
    let allowQuit = false

    attachBeforeQuitHandler({
      state: { current: null },
      registry: { stopAll: vi.fn(async () => {}) } as never,
      knowledgeBaseStorageMigration: storageMigration,
      setAllowQuit: (value) => {
        allowQuit = value
      },
      isAllowedToQuit: () => allowQuit,
    })

    const canQuit = updateServiceMock.installQuitHandlers?.canQuit()

    expect(canQuit).toBe(false)
    expect(allowQuit).toBe(false)
    expect(storageMigration.focusDialog).toHaveBeenCalled()
  })

  it("fully relaunches remotely without prompting for pending pushes", async () => {
    const { attachBeforeQuitHandler } = await import("../before-quit")
    let allowQuit = false
    const stopAll = vi.fn(async () => {})
    const controller = attachBeforeQuitHandler({
      state: { current: null },
      registry: { stopAll } as never,
      setAllowQuit: (value) => { allowQuit = value },
      isAllowedToQuit: () => allowQuit,
    })

    controller.requestRemoteRestart()
    expect(electronMock.app.relaunch).toHaveBeenCalledTimes(1)
    expect(electronMock.app.quit).toHaveBeenCalledTimes(1)
    expect(allowQuit).toBe(true)
    expect(electronMock.showMessageBox).not.toHaveBeenCalled()

    const beforeQuitHandler = electronMock.app.on.mock.calls.find(
      ([eventName]) => eventName === "before-quit",
    )?.[1] as (event: { preventDefault: () => void }) => Promise<void>
    await beforeQuitHandler({ preventDefault: vi.fn() })
    expect(stopAll).toHaveBeenCalledTimes(1)
    expect(electronMock.showMessageBox).not.toHaveBeenCalled()
  })

  it("blocks a remote restart during knowledge base storage migration", async () => {
    const { attachBeforeQuitHandler } = await import("../before-quit")
    const migration = { isActive: () => true, focusDialog: vi.fn() }
    const controller = attachBeforeQuitHandler({
      state: { current: null },
      registry: { stopAll: vi.fn() } as never,
      knowledgeBaseStorageMigration: migration,
      setAllowQuit: vi.fn(),
      isAllowedToQuit: () => false,
    })

    expect(() => controller.requestRemoteRestart()).toThrow("知识库存储迁移")
    expect(electronMock.app.relaunch).not.toHaveBeenCalled()
    expect(electronMock.app.quit).not.toHaveBeenCalled()
    expect(migration.focusDialog).toHaveBeenCalledTimes(1)
  })

  it("holds native app quit until ShipIt startup verification completes", async () => {
    const { attachBeforeQuitHandler } = await import("../before-quit")
    const event = { preventDefault: vi.fn() }
    const stopAll = vi.fn(async () => {})
    updateServiceMock.installHandoffPending = true

    attachBeforeQuitHandler({
      state: { current: null },
      registry: { stopAll } as never,
      setAllowQuit: vi.fn(),
      isAllowedToQuit: () => false,
    })
    const beforeQuitHandler = electronMock.app.on.mock.calls.find(
      ([eventName]) => eventName === "before-quit",
    )?.[1] as (event: { preventDefault: () => void }) => Promise<void>

    await beforeQuitHandler(event)

    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(updateServiceMock.cancelDownload).not.toHaveBeenCalled()
    expect(stopAll).not.toHaveBeenCalled()
    expect(electronMock.app.quit).not.toHaveBeenCalled()
  })

  it("allows update install quit when failed knowledge base migration requires restart recovery", async () => {
    const { attachBeforeQuitHandler } = await import("../before-quit")
    const storageMigration = {
      isActive: vi.fn(() => true),
      requiresRestartForRecovery: vi.fn(() => true),
      focusDialog: vi.fn(),
    }
    let allowQuit = false

    attachBeforeQuitHandler({
      state: { current: null },
      registry: { stopAll: vi.fn(async () => {}) } as never,
      knowledgeBaseStorageMigration: storageMigration,
      setAllowQuit: (value) => {
        allowQuit = value
      },
      isAllowedToQuit: () => allowQuit,
    })

    const canQuit = updateServiceMock.installQuitHandlers?.canQuit()

    expect(canQuit).toBe(true)
    expect(allowQuit).toBe(false)
    expect(storageMigration.focusDialog).not.toHaveBeenCalled()
  })

  it("blocks before-quit while knowledge base storage migration is active", async () => {
    const { attachBeforeQuitHandler } = await import("../before-quit")
    const storageMigration = {
      isActive: vi.fn(() => true),
      focusDialog: vi.fn(),
    }
    let allowQuit = false
    const event = { preventDefault: vi.fn() }

    attachBeforeQuitHandler({
      state: { current: null },
      registry: { stopAll: vi.fn(async () => {}) } as never,
      knowledgeBaseStorageMigration: storageMigration,
      setAllowQuit: (value) => {
        allowQuit = value
      },
      isAllowedToQuit: () => allowQuit,
    })
    const beforeQuitHandler = electronMock.app.on.mock.calls.find(
      ([eventName]) => eventName === "before-quit",
    )?.[1] as (event: { preventDefault: () => void }) => Promise<void>

    await beforeQuitHandler(event)

    expect(event.preventDefault).toHaveBeenCalled()
    expect(storageMigration.focusDialog).toHaveBeenCalled()
    expect(electronMock.app.quit).not.toHaveBeenCalled()
  })

  it("allows before-quit to restart when failed knowledge base migration requires restart recovery", async () => {
    const { attachBeforeQuitHandler } = await import("../before-quit")
    const storageMigration = {
      isActive: vi.fn(() => true),
      requiresRestartForRecovery: vi.fn(() => true),
      focusDialog: vi.fn(),
    }
    let allowQuit = false
    const event = { preventDefault: vi.fn() }

    attachBeforeQuitHandler({
      state: { current: null },
      registry: { stopAll: vi.fn(async () => {}) } as never,
      knowledgeBaseStorageMigration: storageMigration,
      setAllowQuit: (value) => {
        allowQuit = value
      },
      isAllowedToQuit: () => allowQuit,
    })
    const beforeQuitHandler = electronMock.app.on.mock.calls.find(
      ([eventName]) => eventName === "before-quit",
    )?.[1] as (event: { preventDefault: () => void }) => Promise<void>

    await beforeQuitHandler(event)

    expect(event.preventDefault).toHaveBeenCalled()
    expect(allowQuit).toBe(true)
    expect(electronMock.app.quit).toHaveBeenCalled()
    expect(storageMigration.focusDialog).not.toHaveBeenCalled()
  })

  it("does not call quit twice when the timeout fires before the flow settles", async () => {
    vi.useFakeTimers()
    const { attachBeforeQuitHandler } = await import("../before-quit")
    let allowQuit = false

    attachBeforeQuitHandler({
      state: { current: null },
      registry: {
        stopAll: vi.fn(async () => {}),
      } as never,
      setAllowQuit: (value) => {
        allowQuit = value
      },
      isAllowedToQuit: () => allowQuit,
    })
    const beforeQuitHandler = electronMock.app.on.mock.calls.find(
      ([eventName]) => eventName === "before-quit",
    )?.[1] as (event: { preventDefault: () => void }) => Promise<void>

    await beforeQuitHandler({ preventDefault: vi.fn() })
    vi.advanceTimersByTime(15_000)
    await vi.runAllTimersAsync()

    expect(electronMock.app.quit).toHaveBeenCalledTimes(1)
  })
})
