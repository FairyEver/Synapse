/**
 * App before-quit lifecycle handler.
 *
 * Preserves update install handoff verification, Knowledge Base storage
 * migration quit blocking, log flushing, and ServiceRegistry teardown.
 */

import { app } from "electron"
import { createMainLogger, logStore } from "../services/log-store"
import { updateService } from "../services/update-service"
import type { ServiceRegistryImpl } from "../runtime/service-registry"
import type { MainWindowState } from "./main-window"

const logger = createMainLogger("bootstrap.before-quit")
const QUIT_FLOW_TIMEOUT_MS = 15_000
let quitFlowRunning = false

export interface BeforeQuitDeps {
  readonly state: MainWindowState
  readonly registry: ServiceRegistryImpl
  readonly knowledgeBaseStorageMigration?: {
    isActive: () => boolean
    requiresRestartForRecovery?: () => boolean
    focusDialog: () => void
  }
  /** Mutable flag; set to true to allow app.quit() without re-entering this flow. */
  readonly setAllowQuit: (value: boolean) => void
  readonly isAllowedToQuit: () => boolean
}

export function attachBeforeQuitHandler(deps: BeforeQuitDeps): { requestRemoteRestart: () => void } {
  updateService.setInstallQuitHandlers({
    canQuit: () => {
      if (shouldBlockKnowledgeBaseStorageMigrationQuit(deps.knowledgeBaseStorageMigration)) {
        deps.knowledgeBaseStorageMigration.focusDialog()
        logger.info("Update install blocked by active Knowledge Base storage migration.")
        return false
      }
      return true
    },
    allowQuit: () => {
      logger.info("Native update handoff is ready. Allowing app to quit.")
      deps.setAllowQuit(true)
    },
  })

  app.on("before-quit", async (event) => {
    if (updateService.isInstallHandoffPending()) {
      event.preventDefault()
      logger.info("App quit held while ShipIt startup is being verified.")
      return
    }

    if (!deps.isAllowedToQuit()) {
      event.preventDefault()
    }

    // Cancel any in-flight update download. Best-effort, never blocks.
    try {
      await updateService.cancelDownload()
    } catch (error) {
      logger.warn("Failed to cancel in-flight update download.", { error })
    }

    if (deps.isAllowedToQuit()) {
      // We're already past the user prompt — let the registry tear down.
      try {
        await deps.registry.stopAll(15_000)
      } catch (error) {
        logger.error("Service registry stopAll() reported an error.", { error })
      }
      try {
        await logStore.dispose()
      } catch (error) {
        logger.error("logStore dispose failed.", { error })
      }
      return
    }

    if (deps.knowledgeBaseStorageMigration?.isActive()) {
      if (deps.knowledgeBaseStorageMigration.requiresRestartForRecovery?.()) {
        logger.info("App quit allowed to recover failed Knowledge Base storage migration on restart.")
        deps.setAllowQuit(true)
        app.quit()
        return
      }
      deps.knowledgeBaseStorageMigration.focusDialog()
      logger.info("App quit blocked by active Knowledge Base storage migration.")
      return
    }

    if (quitFlowRunning) {
      return
    }

    quitFlowRunning = true
    void runBeforeQuitFlush(deps).finally(() => {
      quitFlowRunning = false
    })
  })

  return {
    requestRemoteRestart: () => {
      if (updateService.isInstallHandoffPending()) {
        throw new Error("正在交接更新安装，暂时无法重启。")
      }
      if (shouldBlockKnowledgeBaseStorageMigrationQuit(deps.knowledgeBaseStorageMigration)) {
        deps.knowledgeBaseStorageMigration.focusDialog()
        throw new Error("知识库存储迁移正在进行，暂时无法重启。")
      }
      app.relaunch()
      deps.setAllowQuit(true)
      app.quit()
    },
  }
}

function shouldBlockKnowledgeBaseStorageMigrationQuit(
  migration: BeforeQuitDeps["knowledgeBaseStorageMigration"],
): migration is NonNullable<BeforeQuitDeps["knowledgeBaseStorageMigration"]> {
  return !!migration?.isActive() && !migration.requiresRestartForRecovery?.()
}

async function runBeforeQuitFlush(deps: BeforeQuitDeps): Promise<void> {
  let quitRequested = false
  let quitTimeout: ReturnType<typeof setTimeout> | null = null

  const clearQuitTimeout = () => {
    if (!quitTimeout) return
    clearTimeout(quitTimeout)
    quitTimeout = null
  }

  const requestQuit = () => {
    if (quitRequested) return
    quitRequested = true
    clearQuitTimeout()
    deps.setAllowQuit(true)
    app.quit()
  }

  try {
    quitTimeout = setTimeout(() => {
      logger.warn("Before-quit flow timed out after 15s. Force quitting.")
      requestQuit()
    }, QUIT_FLOW_TIMEOUT_MS)

    await logStore.flush()
    requestQuit()
  } catch (error) {
    logger.error("Failed to flush logs during before-quit flow.", error)
    requestQuit()
  }
}
