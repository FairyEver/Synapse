import { readFile } from "node:fs/promises"
import { describe, expect, it } from "vitest"

describe("scan item detail dialog layout", () => {
  it("keeps the preview/source switch outside the dialog header", async () => {
    const source = await readFile(
      new URL("../components/scan-item-detail-dialog.tsx", import.meta.url),
      "utf8",
    )
    const headerStart = source.indexOf("<DialogFrameHeader")
    const headerEnd = source.indexOf("</DialogFrameHeader>", headerStart)
    const headerContent = source.slice(headerStart, headerEnd)

    expect(headerContent).not.toContain("<Tabs")
  })

  it("uses a fixed viewport-height frame for scrollable detail content", async () => {
    const source = await readFile(
      new URL("../components/scan-item-detail-dialog.tsx", import.meta.url),
      "utf8",
    )
    const dialogStart = source.indexOf("<DialogContent")
    const dialogEnd = source.indexOf(">", dialogStart)
    const dialogOpeningTag = source.slice(dialogStart, dialogEnd)

    expect(dialogOpeningTag).toContain("h-[calc(100vh-2rem)]")
    expect(dialogOpeningTag).toContain("overflow-hidden")
    expect(source).toContain("<DialogFrame>")
    expect(source).toContain('<ScrollArea className="mt-4 min-h-0 flex-1">')
  })

  it("offers editor copy from scan item details", async () => {
    const source = await readFile(
      new URL("../components/scan-item-detail-dialog.tsx", import.meta.url),
      "utf8",
    )

    expect(source).toContain("复制到其它编辑器")
    expect(source).toContain("<EditorCopyDialog")
  })

  it("groups detail menu actions by destination and risk", async () => {
    const source = await readFile(
      new URL("../components/scan-item-detail-dialog.tsx", import.meta.url),
      "utf8",
    )
    const menuStart = source.indexOf('<DropdownMenuContent align="end" className="min-w-56">')
    const menuEnd = source.indexOf("</DropdownMenuContent>", menuStart)
    const menuSource = source.slice(menuStart, menuEnd)

    expect(menuSource.match(/<DropdownMenuGroup>/g)).toHaveLength(2)
    expect(menuSource.match(/<DropdownMenuSeparator \/>/g)).toHaveLength(1)
    expect(menuSource).toMatch(
      /<DropdownMenuGroup>[\s\S]*移到废纸篓[\s\S]*<\/DropdownMenuGroup>[\s\S]*<DropdownMenuSeparator \/>[\s\S]*<DropdownMenuGroup>[\s\S]*复制到其它编辑器[\s\S]*<\/DropdownMenuGroup>/,
    )
    expect(menuSource).not.toContain("发布到仓库")
    expect(menuSource).not.toContain("导入到仓库")
    expect(menuSource).not.toContain("重新安装")
  })

  it("uses copy wording for editor copy", async () => {
    const source = await readFile(
      new URL("../components/editor-copy-dialog.tsx", import.meta.url),
      "utf8",
    )

    expect(source).toContain("EditorWriteTargetSelector")
    expect(source).toContain("copyToEditor")
    expect(source).toContain("复制到")
    expect(source).toContain("复制失败。")
    expect(source).toContain("复制后会被替换")
    expect(source).toContain("await onCopied?.()")
    expect(source).not.toContain("正在安装到")
    expect(source).not.toContain("安装失败。")
  })

  it("keeps shared editor write target copy wording neutral", async () => {
    const source = await readFile(
      new URL("../../installers/shared/editor-write-target-selector.tsx", import.meta.url),
      "utf8",
    )

    expect(source).toContain("解析全局复制位置失败。")
    expect(source).toContain("解析项目复制位置失败。")
    expect(source).toContain("复制后会替换旧 Skill")
    expect(source).toContain("不能复制到这个位置")
  })

  it("offers trash only from scan item details", async () => {
    const detailSource = await readFile(
      new URL("../components/scan-item-detail-dialog.tsx", import.meta.url),
      "utf8",
    )
    const cardSource = await readFile(
      new URL("../components/scan-item-card.tsx", import.meta.url),
      "utf8",
    )

    expect(detailSource).toContain("移到废纸篓")
    expect(detailSource).toContain("editor-scan-trash-confirm")
    expect(detailSource).toContain("已移到废纸篓")
    expect(cardSource).not.toContain("移到废纸篓")
    expect(cardSource).not.toContain("Trash2")
  })

  it("warns when trash succeeds but list refresh fails", async () => {
    const detailSource = await readFile(
      new URL("../components/scan-item-detail-dialog.tsx", import.meta.url),
      "utf8",
    )

    expect(detailSource).toContain("Scan list refresh failed after trash.")
    expect(detailSource).toContain("warning(\"已移到废纸篓，刷新失败\")")
  })

  it("uses the scan trash bridge from the detail dialog", async () => {
    const source = await readFile(
      new URL("../components/scan-item-detail-dialog.tsx", import.meta.url),
      "utf8",
    )

    expect(source).toContain("bridge.editorScan.trashItem")
    expect(source).toContain("item?.trash.mode === \"unsupported\"")
    expect(source).toContain("item.trash.disabledReason")
  })

  it("delegates Skill uninstall while keeping Rule trash local", async () => {
    const source = await readFile(
      new URL("../components/scan-item-detail-dialog.tsx", import.meta.url),
      "utf8",
    )

    expect(source).toContain("onRequestSkillUninstall?.(item)")
    expect(source).toMatch(/if \(item\.type === "skill"\) \{[\s\S]*onRequestSkillUninstall\?\.\(item\)[\s\S]*return[\s\S]*\}[\s\S]*setIsTrashConfirmOpen\(true\)/)
    expect(source).toContain('if (!item || item.type !== "rule" || trashDisabledReason) return')
    expect(source).toContain('{item.type === "rule" ? (')
  })

  it("does not call catch on an optional showItemInFolder result", async () => {
    const source = await readFile(
      new URL("../components/scan-item-detail-dialog.tsx", import.meta.url),
      "utf8",
    )

    expect(source).not.toContain("getSynapseBridge()?.shell.showItemInFolder")
    expect(source).not.toMatch(/bridge\?\.shell\.showItemInFolder\([^)]*\)\.catch/)
  })
})
