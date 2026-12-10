import { runAppNavigation } from "@/app-shell/navigation-guard"
import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { requestOpenSettingsDock } from "@/app-shell/navigation"
import { requireSynapseBridge } from "@/lib/electron-bridge"
import { useDockPreferences } from "@/modules/apps/hooks/use-dock-preferences"
import { AppLauncherList } from "./components/app-launcher-list"
import { AppSwitchTransition } from "./components/app-switch-transition"
import { EmbeddedSystemAppShell } from "./components/embedded-system-app-shell"
import { SystemAppContent } from "./components/system-app-content"
import { getSystemAppManifest, listLaunchableSystemApps } from "./registry"
import { isSystemAppId } from "./types"
import type { SynapseSystemAppId, SynapseSystemAppOpenOptions } from "./types"

type AppsBridge = {
  readonly openSystemApp: (appId: SynapseSystemAppId, options?: SynapseSystemAppOpenOptions) => Promise<void>
}

function requireAppsBridge(): AppsBridge {
  return (requireSynapseBridge() as ReturnType<typeof requireSynapseBridge> & { readonly apps: AppsBridge }).apps
}

type AppsModuleProps = {
  readonly resetKey?: number
  readonly workflowEntryVisible?: boolean
}

export function AppsModule({
  resetKey = 0,
  workflowEntryVisible = false,
}: AppsModuleProps = {}) {
  const [activeAppId, setActiveAppId] = useState<SynapseSystemAppId | null>(null)
  const [launcherFocusAppId, setLauncherFocusAppId] =
    useState<SynapseSystemAppId | null>(null)
  const resetKeyRef = useRef(resetKey)
  const dock = useDockPreferences({ workflowEntryVisible })

  useEffect(() => {
    if (resetKeyRef.current === resetKey) return
    resetKeyRef.current = resetKey
    void runAppNavigation(() => { setActiveAppId(null) })
  }, [resetKey])

  const openApp = useCallback((appId: SynapseSystemAppId) => {
    void runAppNavigation(() => {
      setLauncherFocusAppId(null)
      if (appId === "launcher") {
        setActiveAppId(null)
        return
      }
      setActiveAppId(appId)
    })
  }, [])

  const openAppWindow = (appId: SynapseSystemAppId) => runAppNavigation(async () => {
    try {
      await requireAppsBridge().openSystemApp(appId)
      await runAppNavigation(() => {
        setLauncherFocusAppId(appId)
        setActiveAppId(null)
      })
    } catch {
      toast.error("打开应用失败")
    }
  })

  const activeApp = activeAppId ? getSystemAppManifest(activeAppId) : null

  if (activeApp) {
    return (
      <AppSwitchTransition transitionKey={activeApp.id} animateOnMount>
        <EmbeddedSystemAppShell
          appName={activeApp.name}
          onBack={() => { void runAppNavigation(() => {
            setLauncherFocusAppId(activeApp.id)
            setActiveAppId(null)
          }) }}
          onOpenWindow={activeApp.window.openable
            ? () => void openAppWindow(activeApp.id)
            : undefined}
        >
          <SystemAppContent
            appId={activeApp.id}
            workflowEntryVisible={workflowEntryVisible}
          />
        </EmbeddedSystemAppShell>
      </AppSwitchTransition>
    )
  }

  return (
    <AppLauncherList
      key={resetKey}
      apps={listLaunchableSystemApps({ workflowEntryVisible })}
      focusAppId={launcherFocusAppId}
      pinnedAppIds={dock.dockAppIds}
      disabled={dock.saving}
      onOpenApp={openApp}
      onPinApp={(appId) => { if (isSystemAppId(appId)) void dock.addDockApp(appId) }}
      onUnpinApp={(appId) => { if (isSystemAppId(appId)) void dock.removeDockApp(appId) }}
      onManageDock={requestOpenSettingsDock}
    />
  )
}
