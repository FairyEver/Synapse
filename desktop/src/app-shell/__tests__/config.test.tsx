/**
 * @vitest-environment jsdom
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createDefaultConfig } from "@/lib/config"

const mocks = vi.hoisted(() => ({
  configGet: vi.fn(),
  configUpdate: vi.fn(),
  terminalThemeListener: null as null | ((event: { theme: string }) => void),
  logger: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}))

vi.mock("@/app-shell/logging", () => ({
  createRendererLogger: () => mocks.logger,
}))

vi.mock("@/lib/electron-bridge", () => ({
  getSynapseBridge: () => ({
    config: {
      onTerminalThemeChanged: (listener: (event: { theme: string }) => void) => {
        mocks.terminalThemeListener = listener
        return () => { mocks.terminalThemeListener = null }
      },
    },
  }),
  requireSynapseBridge: () => ({
    config: {
      get: mocks.configGet,
      update: mocks.configUpdate,
    },
  }),
}))

import { AppConfigProvider, useAppConfig } from "../config"

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let roots: Root[] = []

beforeEach(() => {
  mocks.configGet.mockReset()
  mocks.configUpdate.mockReset()
  mocks.terminalThemeListener = null
  for (const fn of Object.values(mocks.logger)) fn.mockClear()
})

afterEach(() => {
  for (const root of roots) {
    act(() => {
      root.unmount()
    })
  }
  roots = []
  document.body.innerHTML = ""
})

describe("AppConfigProvider", () => {
  it("updates the global terminal theme after another window saves it", async () => {
    mocks.configGet.mockResolvedValue(createDefaultConfig())
    const container = document.body.appendChild(document.createElement("div"))
    const root = createRoot(container)
    roots.push(root)
    function ThemeProbe() {
      return <div data-testid="theme-probe">{useAppConfig().config.global.terminalTheme ?? "default"}</div>
    }
    await act(async () => {
      root.render(<AppConfigProvider><ThemeProbe /></AppConfigProvider>)
      await Promise.resolve()
    })
    expect(container.textContent).toBe("default")
    await act(async () => {
      mocks.terminalThemeListener?.({ theme: "nord" })
      await Promise.resolve()
    })
    expect(container.textContent).toBe("nord")
  })

  it("blocks children and retries when the initial config load fails", async () => {
    const loadedConfig = {
      ...createDefaultConfig(),
      global: {
        ...createDefaultConfig().global,
        projects: [{
          id: "proj-1",
          name: "Project",
          path: "/proj",
        }],
      },
    }
    mocks.configGet
      .mockRejectedValueOnce(new Error("disk busy"))
      .mockResolvedValueOnce(loadedConfig)

    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)

    await act(async () => {
      root.render(
        <AppConfigProvider>
          <ConfigProbe />
        </AppConfigProvider>,
      )
      await Promise.resolve()
    })

    expect(container.querySelector("[data-testid='config-probe']")).toBeNull()
    expect(container.textContent).toContain("无法读取配置")
    expect(container.textContent).toContain("disk busy")

    const retryButton = container.querySelector("button")
    expect(retryButton).not.toBeNull()

    await act(async () => {
      retryButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      await Promise.resolve()
    })

    const probe = container.querySelector("[data-testid='config-probe']")
    expect(probe?.textContent).toBe("proj-1:1:true")
  })
})

function ConfigProbe() {
  const { config, isReady } = useAppConfig()

  return (
    <div data-testid="config-probe">
      {config.global.projects[0]?.id ?? "none"}:{config.global.projects.length}:{String(isReady)}
    </div>
  )
}
