import { useCallback, useEffect, useState } from "react"
import { formatBytes } from "@synapse/shared"
import { AlertCircle, File, FolderOpen, LoaderCircle, MoreHorizontal } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  Dialog,
  DialogContent,
  DialogFrame,
  DialogFrameBody,
  DialogFrameFooter,
  DialogFrameHeader,
} from "@/components/ui/dialog"
import { Menubar } from "@/components/ui/menubar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { MarkdownViewer } from "@/components/markdown-viewer"
import { createRendererLogger } from "@/app-shell/logging"
import { useAppNotifications } from "@/app-shell/notifications"
import { getSynapseBridge } from "@/lib/electron-bridge"
import { cn } from "@/lib/utils"
import type {
  EditorScanSkillFileEntry,
  ScanItemForDetail,
} from "@/types/editor-scan"
import { useScanItemContent, useSkillFiles } from "../hooks/use-scan-item-content"
import { EditorCopyDialog } from "./editor-copy-dialog"

const logger = createRendererLogger("editor-scan")

/** Extract the last path component for safe logging (never logs the full absolute path). */
function logSafeItemPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/")
  return normalized.split("/").pop() ?? filePath
}

type ScanItemDetailDialogProps = {
  item: ScanItemForDetail | null
  onChanged?: () => Promise<void> | void
  onRequestSkillUninstall?: (item: ScanItemForDetail) => void
  open: boolean
  onOpenChange: (open: boolean) => void
}

function ScanItemDetailDialog({
  item,
  onChanged,
  onRequestSkillUninstall,
  open,
  onOpenChange,
}: ScanItemDetailDialogProps) {
  const { content: loadedContent, loading, error } = useScanItemContent(
    open && item?.content == null ? item?.path ?? null : null,
  )
  const {
    files: skillFiles,
    loading: skillFilesLoading,
    error: skillFilesError,
  } = useSkillFiles(
    open && item?.type === "skill" ? item.path : null,
  )
  const { success, error: notifyError, warning } = useAppNotifications()
  const [viewMode, setViewMode] = useState<"rendered" | "source">("rendered")
  const [contentReady, setContentReady] = useState(false)
  const [isEditorCopyOpen, setIsEditorCopyOpen] = useState(false)
  const [trashError, setTrashError] = useState<string | null>(null)
  const [isTrashConfirmOpen, setIsTrashConfirmOpen] = useState(false)
  const [isTrashBusy, setIsTrashBusy] = useState(false)

  useEffect(() => {
    if (!open) {
      setViewMode("rendered")
      setContentReady(false)
      setIsEditorCopyOpen(false)
      setTrashError(null)
      setIsTrashConfirmOpen(false)
      setIsTrashBusy(false)
      return
    }
    const timer = setTimeout(() => setContentReady(true), 200)
    return () => clearTimeout(timer)
  }, [open])

  const handleCopy = useCallback(async () => {
    const content = item?.content ?? loadedContent
    if (!content) return
    try {
      await navigator.clipboard.writeText(content)
      success("已复制到剪贴板。")
      logger.info("Scan item content copied.", { pathBasename: item?.path ? logSafeItemPath(item.path) : undefined })
    } catch {
      notifyError("复制失败。")
    }
  }, [item?.content, loadedContent, item?.path, success, notifyError])

  const handleOpenInFinder = useCallback(() => {
    if (!item) return
    const bridge = getSynapseBridge()
    if (!bridge) {
      notifyError("无法在访达中打开文件。")
      return
    }

    void bridge.shell.showItemInFolder(item.path).catch(() => {
      notifyError("无法在访达中打开文件。")
    })
  }, [item, notifyError])

  const trashDisabledReason = item?.trash.mode === "unsupported"
    ? item.trash.disabledReason
    : null

  const handleTrashConfirm = useCallback(async () => {
    if (!item || item.type !== "rule" || trashDisabledReason) return
    setIsTrashBusy(true)
    setTrashError(null)

    try {
      const bridge = getSynapseBridge()
      if (!bridge) {
        throw new Error("当前窗口无法处理本机内容。")
      }

      await bridge.editorScan.trashItem({
        itemType: item.type,
        itemName: item.name,
        itemPath: item.path,
        editorId: item.editorId,
        scope: item.scope,
        source: item.source,
        trash: item.trash,
        synapseContentId: item.synapseContentId ?? null,
      })

      success("已移到废纸篓")
      logger.info("Scan item moved to trash.", {
        editorId: item.editorId,
        itemType: item.type,
        pathBasename: logSafeItemPath(item.path),
        scope: item.scope,
        trashMode: item.trash.mode,
      })
      setIsTrashConfirmOpen(false)
      onOpenChange(false)

      try {
        await onChanged?.()
      } catch (refreshError) {
        logger.warn("Scan list refresh failed after trash.", {
          pathBasename: logSafeItemPath(item.path),
          error: refreshError,
        })
        warning("已移到废纸篓，刷新失败")
      }
    } catch (error) {
      logger.error("Scan item trash failed.", { pathBasename: logSafeItemPath(item.path), error })
      setTrashError(error instanceof Error ? error.message : "移到废纸篓失败。")
    } finally {
      setIsTrashBusy(false)
    }
  }, [item, onChanged, onOpenChange, success, trashDisabledReason, warning])

  if (!item) return null

  const metaEntries = item.metadata
    ? Object.entries(item.metadata).filter(([, v]) => v)
    : []
  const content = item.content ?? loadedContent

  return (
    <>
      {item.type === "rule" ? (
        <AlertDialog
          open={isTrashConfirmOpen}
          onOpenChange={(nextOpen) => {
            if (!isTrashBusy) setIsTrashConfirmOpen(nextOpen)
          }}
          data-track="editor-scan-trash-confirm"
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>移到废纸篓？</AlertDialogTitle>
              <AlertDialogDescription>
                <span className="block">{item.name}</span>
                <span className="block break-all">{item.path}</span>
                <span className="block">可从系统废纸篓恢复。</span>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={isTrashBusy}>取消</AlertDialogCancel>
              <AlertDialogAction
                data-track="editor-scan-trash-confirm-submit"
                disabled={isTrashBusy}
                onClick={(event) => {
                  event.preventDefault()
                  void handleTrashConfirm()
                }}
              >
                {isTrashBusy ? <LoaderCircle className="animate-spin" data-icon="inline-start" /> : null}
                移到废纸篓
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}

      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="h-[calc(100vh-2rem)] max-h-[calc(100vh-2rem)] overflow-hidden p-0 sm:max-w-[600px]" showCloseButton={false}>
          <DialogFrame>
            <DialogFrameHeader
              bordered
              title={(
                <>
                  <span className="truncate text-sm font-medium">{item.name}</span>
                  <Badge
                    variant={item.source === "synapse" ? "default" : "secondary"}
                    className="shrink-0 text-xs px-1.5 py-0"
                  >
                    {item.source === "synapse" ? "Synapse" : "外部"}
                  </Badge>
                  <Badge variant="outline" className="shrink-0 text-xs px-1.5 py-0">
                    {item.type === "skill" ? "Skill" : "Rule"}
                  </Badge>
                </>
              )}
              titleClassName="flex min-w-0 items-center gap-2"
              description={[
                metaEntries.length > 0 ? metaEntries.map(([k, v]) => `${k}: ${v}`).join(" · ") : null,
              ].filter(Boolean).join(" · ")}
            >
              <div className="flex items-center gap-2">
                <Menubar className="w-fit">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="rounded-sm px-1.5"
                    disabled={!content}
                    onClick={() => void handleCopy()}
                  >
                    复制内容
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="rounded-sm px-1.5"
                    onClick={handleOpenInFinder}
                  >
                    在 Finder 中显示
                  </Button>
                </Menubar>
              </div>
              {trashError ? (
                <Alert variant="destructive">
                  <AlertDescription>{trashError}</AlertDescription>
                </Alert>
              ) : null}
            </DialogFrameHeader>

            <DialogFrameBody className={cn(
              "flex flex-col py-4 transition-opacity duration-200",
              contentReady ? "opacity-100" : "opacity-0",
            )}>
              {contentReady ? (
                <div className="flex min-h-0 flex-1 flex-col">
                  <div className="mx-5 flex items-center">
                    <Tabs
                      value={viewMode}
                      onValueChange={(v) => setViewMode(v === "source" ? "source" : "rendered")}
                      className="ml-auto shrink-0 gap-0"
                    >
                      <TabsList>
                        <TabsTrigger value="rendered">预览</TabsTrigger>
                        <TabsTrigger value="source">源码</TabsTrigger>
                      </TabsList>
                    </Tabs>
                  </div>

                  <ScrollArea className="mt-4 min-h-0 flex-1">
                    <div className="px-5">
                      <ScanItemContentArea
                        content={content}
                        error={error}
                        loading={loading}
                        viewMode={viewMode}
                        skillFiles={skillFiles}
                        skillFilesLoading={skillFilesLoading}
                        skillFilesError={skillFilesError}
                      />
                    </div>
                  </ScrollArea>
                </div>
              ) : null}
            </DialogFrameBody>

            <DialogFrameFooter className="flex-row items-center justify-between py-3">
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-1 text-xs text-muted-foreground/50 transition-colors hover:text-foreground"
                onClick={handleOpenInFinder}
              >
                <FolderOpen className="size-3 shrink-0" />
                <span className="truncate">{item.path}</span>
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="default">
                    <MoreHorizontal data-icon="inline-start" />
                    操作
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-56">
                  <DropdownMenuGroup>
                    <DropdownMenuItem
                      disabled={isTrashBusy || trashDisabledReason !== null}
                      onSelect={() => {
                        if (item.type === "skill") {
                          onRequestSkillUninstall?.(item)
                          return
                        }
                        setIsTrashConfirmOpen(true)
                      }}
                    >
                      移到废纸篓
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuItem
                      disabled={!content}
                      onSelect={() => setIsEditorCopyOpen(true)}
                    >
                      复制到其它编辑器
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </DialogFrameFooter>
          </DialogFrame>
        </DialogContent>
      </Dialog>

      <EditorCopyDialog
        content={content}
        item={item}
        onCopied={onChanged}
        open={isEditorCopyOpen}
        onOpenChange={setIsEditorCopyOpen}
      />
    </>
  )
}

type ScanItemContentAreaProps = {
  content: string | null
  error: string | null
  loading: boolean
  viewMode: "rendered" | "source"
  skillFiles: EditorScanSkillFileEntry[]
  skillFilesLoading: boolean
  skillFilesError: string | null
}

function ScanItemContentArea({
  content,
  error,
  loading,
  viewMode,
  skillFiles,
  skillFilesLoading,
  skillFilesError,
}: ScanItemContentAreaProps) {
  if (loading) {
    return (
      <Empty className="min-h-[360px] rounded-lg border border-border bg-muted/20">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LoaderCircle className="animate-spin" />
          </EmptyMedia>
          <EmptyTitle>正在加载内容</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }

  if (error) {
    return (
      <Empty className="min-h-[360px] rounded-lg border border-border bg-muted/20">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <AlertCircle />
          </EmptyMedia>
          <EmptyTitle>读取失败</EmptyTitle>
          <EmptyDescription>{error}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  if (!content) {
    return (
      <Empty className="min-h-[360px] rounded-lg border border-border bg-muted/20">
        <EmptyHeader>
          <EmptyTitle>暂无内容</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }

  return (
    <>
      <MarkdownViewer content={content} mode={viewMode} showTabs={false} surface="plain" />
      {skillFilesLoading ? (
        <p className="mt-4 text-xs text-muted-foreground">正在加载关联文件</p>
      ) : null}
      {skillFilesError ? (
        <p className="mt-4 text-xs text-destructive">{skillFilesError}</p>
      ) : null}
      {skillFiles.length > 0 ? (
        <SkillFilesSection files={skillFiles} />
      ) : null}
    </>
  )
}

function SkillFilesSection({ files }: { files: EditorScanSkillFileEntry[] }) {
  return (
    <div className="mt-4 border-t pt-4">
      <p className="mb-2 text-xs font-medium text-muted-foreground">
        关联文件
      </p>
      <div className="flex flex-col gap-1">
        {files.map((f) => (
          <div
            key={f.name}
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground"
          >
            <File className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{f.name}</span>
            <span className="ml-auto shrink-0 tabular-nums">{formatBytes(f.size)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export { ScanItemDetailDialog }
