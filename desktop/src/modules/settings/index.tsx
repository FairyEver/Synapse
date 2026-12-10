import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { LoaderCircle } from "lucide-react"
import { isAccountUiVisible } from "@/app-shell/account-ui-visibility"
import { useAppConfig } from "@/app-shell/config"
import { useProjectActions } from "@/app-shell/use-project-actions"
import { createRendererLogger } from "@/app-shell/logging"
import {
  acknowledgeRequestedSettingsCategory,
  readRequestedSettingsCategory,
  subscribeOpenSettingsAccount,
  subscribeOpenSettingsAbout,
  subscribeOpenSettingsDock,
  type RequestedSettingsCategory,
} from "@/app-shell/navigation"
import { useAppNotifications } from "@/app-shell/notifications"
import { SidebarContentLayout } from "@/components/sidebar-content-layout"
import { Button } from "@/components/ui/button"
import { Card, CardHeader } from "@/components/ui/card"
import { settingsCategories, settingsItems } from "@/modules/settings/data"
import { AboutPanel } from "@/modules/settings/components/about-panel"
import { AccountPanel } from "@/modules/settings/components/account-panel"
import type { SettingsCategory } from "@/modules/settings/types"
import { ConfigBackupPanel } from "@/modules/settings/components/config-backup-panel"
import { AppResetPanel } from "@/modules/settings/components/app-reset-panel"
import { ClaudeCodePanel } from "@/modules/settings/components/claude-code-panel"
import { DeviceNamePanel } from "@/modules/settings/components/device-name-panel"
import { SettingItemRow } from "@/modules/settings/components/setting-item-row"
import { SettingsGroup } from "@/modules/settings/components/settings-group"
import { SettingsCategorySidebar } from "@/modules/settings/components/settings-category-sidebar"
import { ProjectListEditor } from "@/modules/settings/components/project-list-editor"
import { KnowledgeBaseStoragePanel } from "@/modules/settings/components/knowledge-base-storage-panel"
import { TroubleshootingPanel } from "@/modules/settings/components/troubleshooting-panel"
import { DockPanel } from "@/modules/settings/components/dock-panel"
import { McpSettingsPanel } from "@/modules/settings/components/mcp-settings-panel"
import { AgentMcpSettingsPanel } from "@/modules/settings/components/agent-mcp-settings-panel"
import type { SettingItem, SettingsCategoryId } from "@/modules/settings/types"
import { createSettingPatch, getSettingValue } from "@/modules/settings/utils"

const logger = createRendererLogger("settings")
const DEFAULT_SETTINGS_CATEGORY: SettingsCategoryId = "account"
const ACCOUNT_HIDDEN_FALLBACK_CATEGORY: SettingsCategoryId = "general"

function resolveSettingsCategory(
  category: SettingsCategoryId | null,
  accountUiVisible: boolean,
): SettingsCategoryId {
  const nextCategory = category ?? DEFAULT_SETTINGS_CATEGORY
  if (!accountUiVisible && nextCategory === "account") {
    return ACCOUNT_HIDDEN_FALLBACK_CATEGORY
  }
  return nextCategory
}

type SettingsModuleProps = {
  readonly workflowEntryVisible?: boolean
}

function SettingsModule({ workflowEntryVisible = false }: SettingsModuleProps) {
  const { config, error, isReady, refreshConfig, updateConfig } = useAppConfig()
  const projectActions = useProjectActions()
  const { promise, warning } = useAppNotifications()
  const accountUiVisible = isAccountUiVisible()
  const [activeCategory, setActiveCategoryRaw] = useState<SettingsCategoryId>(
    () => resolveSettingsCategory(readRequestedSettingsCategory(), accountUiVisible),
  )
  const activeCategoryRef = useRef(activeCategory)
  activeCategoryRef.current = activeCategory

  const setActiveCategory = useCallback((nextCategory: SettingsCategoryId) => {
    const normalizedCategory = resolveSettingsCategory(nextCategory, accountUiVisible)
    const prev = activeCategoryRef.current
    if (prev !== normalizedCategory) {
      logger.info("Settings category switched.", { from: prev, to: normalizedCategory })
    }
    setActiveCategoryRaw(normalizedCategory)
  }, [accountUiVisible])

  useEffect(() => {
    const handleRequestedCategory = (category: RequestedSettingsCategory) => {
      setActiveCategory(category)
      acknowledgeRequestedSettingsCategory(category)
    }
    const unsubscribers = [
      subscribeOpenSettingsAbout(() => handleRequestedCategory("about")),
      subscribeOpenSettingsAccount(() => handleRequestedCategory("account")),
      subscribeOpenSettingsDock(() => handleRequestedCategory("dock")),
    ]
    const requestedCategory = readRequestedSettingsCategory()
    if (requestedCategory) {
      handleRequestedCategory(requestedCategory)
    }

    return () => {
      for (const unsubscribe of unsubscribers) {
        unsubscribe()
      }
    }
  }, [setActiveCategory])

  const context = useMemo(
    () => ({
      config,
    }),
    [config],
  )
  const visibleCategories = useMemo<SettingsCategory[]>(
    () =>
      settingsCategories.filter((category) => {
        if (category.id === "account") {
          return accountUiVisible
        }
        return true
      }),
    [accountUiVisible],
  )

  const categoryItems = useMemo(
    () =>
      settingsItems.filter(
        (item) => item.category === activeCategory && (item.visible ? item.visible(context) : true),
      ),
    [activeCategory, context],
  )

  const regularItems = categoryItems.filter((item) => item.type !== "list" && activeCategory !== "about")

  const applyPatch = useCallback(
    async (patch: Parameters<typeof updateConfig>[0], reset = false) => {
      try {
        logger.info("Applying settings patch.", {
          patch,
          reset,
        })
        await promise(
          () => updateConfig(patch, reset),
          {
            trackingName: reset ? "settings.config.save-reset" : "settings.config.save",
            loading: reset ? "正在保存并重置..." : "正在保存设置...",
            success: () => "设置已保存。",
            error: (updateError) => updateError instanceof Error ? updateError.message : "保存设置失败。",
          },
        )

        return true
      } catch (updateError) {
        logger.error("Failed to apply settings patch.", updateError)
        return false
      }
    },
    [promise, warning, updateConfig],
  )

  const handleSaveItem = useCallback(
    async (item: SettingItem, nextValue: unknown) => {
      const patch = createSettingPatch(item, nextValue, context)

      if (!patch) {
        warning("无法保存设置：不支持的设置项。")
        return false
      }

      logger.info("Saving settings item.", {
        itemKey: item.key,
      })
      return applyPatch(patch)
    },
    [applyPatch, context, warning],
  )

  const handleSaveProjects = useCallback(
    async (projects: typeof config.global.projects) => {
      logger.info("Saving project list from settings.", {
        projectCount: projects.length,
      })
      const saved = await applyPatch({
        global: {
          projects,
        },
      })
      if (!saved) {
        throw new Error("保存项目列表失败，请重试。")
      }
    },
    [applyPatch],
  )

  return (
    <SidebarContentLayout
      contentClassName="bg-surface"
      sidebar={
        <SettingsCategorySidebar
          categories={visibleCategories}
          activeCategory={activeCategory}
          onCategoryChange={(nextCategory) => {
            setActiveCategory(nextCategory)
          }}
        />
      }
    >
      <div className="flex min-w-0 max-w-full flex-col gap-2 overflow-hidden p-2">
        {error ? (
          <div className="flex items-center gap-2">
            <p className="text-sm text-destructive">{error}</p>
            <Button
              variant="outline"
              size="default"
              onClick={() => void refreshConfig()}
            >
              重试
            </Button>
          </div>
        ) : null}

        {!isReady && !error ? (
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" />
                正在读取设置
              </div>
            </CardHeader>
          </Card>
        ) : null}

        {isReady && regularItems.length > 0 ? (
          <SettingsGroup>
            {regularItems.map((item) => (
              <SettingItemRow
                key={item.key}
                item={item}
                value={getSettingValue(item, context)}
                context={context}
                onSave={handleSaveItem}
              />
            ))}
          </SettingsGroup>
        ) : null}

        {isReady && activeCategory === "account" && accountUiVisible ? <AccountPanel /> : null}

        {isReady && activeCategory === "general" ? <DeviceNamePanel /> : null}
        {isReady && activeCategory === "general" ? <ConfigBackupPanel /> : null}
        {isReady && activeCategory === "general" ? <AppResetPanel /> : null}

        {isReady && activeCategory === "dock" ? (
          <DockPanel workflowEntryVisible={workflowEntryVisible} />
        ) : null}

        {isReady && activeCategory === "mcp" ? <><AgentMcpSettingsPanel /><McpSettingsPanel /></> : null}

        {isReady && activeCategory === "projects" ? (
          <>
            <KnowledgeBaseStoragePanel />
            <ProjectListEditor
              projects={config.global.projects}
              onSave={handleSaveProjects}
              onAddProject={projectActions.addProject}
              onRefresh={async () => { await refreshConfig() }}
            />
          </>
        ) : null}

        {isReady && activeCategory === "claude-code" ? <ClaudeCodePanel /> : null}
        {isReady && activeCategory === "troubleshooting" ? <TroubleshootingPanel /> : null}

        {isReady && activeCategory === "about" ? <AboutPanel /> : null}
      </div>
    </SidebarContentLayout>
  )
}

export { SettingsModule }
