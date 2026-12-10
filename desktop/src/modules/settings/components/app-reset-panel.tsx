import { useRef, useState } from "react"
import { createRendererLogger } from "@/app-shell/logging"
import { Button } from "@/components/ui/button"
import { DelayedConfirmAlertDialog } from "@/components/delayed-confirm-alert-dialog"
import { SettingsFieldRow } from "@/modules/settings/components/settings-field-row"
import { SettingsGroup } from "@/modules/settings/components/settings-group"

const logger = createRendererLogger("settings.reset")

function AppResetPanel() {
  const [isOpen, setIsOpen] = useState(false)
  const resetButtonRef = useRef<HTMLButtonElement>(null)

  return (
    <>
      <SettingsGroup>
        <SettingsFieldRow
          label="重置应用"
          description="清除所有本地数据，恢复到初始状态。"
          controlClassName="flex w-full justify-end"
        >
          <Button
            ref={resetButtonRef}
            type="button"
            variant="destructive"
            onClick={() => {
              logger.info("App reset dialog opened.")
              setIsOpen(true)
            }}
          >
            重置
          </Button>
        </SettingsFieldRow>
      </SettingsGroup>

      <DelayedConfirmAlertDialog
        open={isOpen}
        onOpenChange={setIsOpen}
        title="重置应用"
        description={
          <div className="flex flex-col gap-2 text-sm text-muted-foreground">
            <div>
              <p className="mb-1 text-foreground">会清空：</p>
              <ol className="list-decimal pl-5 space-y-1">
                <li>应用配置与偏好设置</li>
                <li>已添加的项目配置列表</li>
                <li>应用日志与浏览器缓存</li>
              </ol>
            </div>
            <div>
              <p className="mb-1 text-foreground">不会清空：</p>
              <ol className="list-decimal pl-5 space-y-1">
                <li>数据库中的表结构与数据</li>
                <li>本地项目目录中的实际文件</li>
              </ol>
            </div>
            <p className="font-medium text-destructive">
              此操作不可撤销，应用将自动重启。
            </p>
          </div>
        }
        confirmLabel="确认重置"
        delaySeconds={3}
        returnFocusRef={resetButtonRef}
        onConfirm={() => {
          logger.info("App reset confirmed. Initiating full reset.")
          void window.synapse?.config.resetApp()
        }}
      />
    </>
  )
}

export { AppResetPanel }
