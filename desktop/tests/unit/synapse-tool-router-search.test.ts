import { describe, expect, it } from "vitest"

import { searchSynapseTools } from "../../electron/services/agent-runtime/synapse-tool-router"
import { EXEMPT_SEGMENTS, LEXICON } from "../../electron/services/agent-runtime/synapse-tool-router-lexicon"
import { buildAllMcpTools } from "../../synapse-capabilities/shared/registry"

it("does not discover retired Enterprise WeChat tools", async () => {
  for (const query of ["企业微信连接状态", "用企业微信发条消息", "app_wecom_cli_run"]) {
    const result = await searchSynapseTools({ query, limit: 5 })
    expect(result.domains).not.toContain("wecom")
    expect(result.tools.some((tool) => tool.name.startsWith("app_wecom_"))).toBe(false)
  }
  const scoped = await searchSynapseTools({ domain: "wecom", query: "消息", limit: 5 })
  expect(scoped.tools).toEqual([])
})

/**
 * 真实用户说法 → 期望工具。
 *
 * 语料集中在已知的相似工具互相挤占区：`drive`(64) 与 `app`(79) 这两个 domain
 * 各自塞了远超其他 domain 的工具数，`item_*` / `link_*` / `direct_link_*` / `site_*`
 * 这类同前缀家族最容易被 Fuse 检索串到一起；`app` 里的 terminal 49 个工具同理。
 * 其余 domain 各留 1-3 条，只为证明没有被完全挤出，不做深度覆盖。
 *
 * 每条都要求「有唯一可辩护的正确答案」，两可的说法不收，否则这条测试就只是把
 * 作者的偏好固化成断言。中英文混排，因为真实调用方两种都说。
 *
 * 断言的是 top-5 命中：`search` 的 search 模式单次最多返回 5 个工具的完整 schema，
 * 所以第 6 名和没返回等价。
 */
export const INTENT_CORPUS: readonly { readonly intent: string; readonly expect: string }[] = [
  // ---- drive (16)：同前缀家族互相挤占的重灾区 ----
  { intent: "云盘里有哪些文件", expect: "app_drive_item_list" },
  { intent: "看下这个文件夹的目录树", expect: "app_drive_item_tree_list" },
  { intent: "云盘用量还剩多少", expect: "app_drive_usage_get" },
  { intent: "把这个本地文件夹同步到云盘", expect: "app_drive_sync_binding_create" },
  { intent: "暂停云盘同步", expect: "app_drive_sync_binding_pause" },
  { intent: "改一下云盘同步的排除规则", expect: "app_drive_sync_binding_exclude_rules_update" },
  { intent: "同步冲突了怎么处理", expect: "app_drive_sync_conflict_resolve" },
  { intent: "回收站里有什么", expect: "app_drive_trash_list" },
  { intent: "把回收站清空", expect: "app_drive_trash_delete" },
  { intent: "把一个文件夹发布成网页", expect: "app_drive_site_create" },
  { intent: "把发布的网站重新发布一次", expect: "app_drive_site_republish" },
  { intent: "这个文件的历史版本有哪些", expect: "app_drive_file_version_list" },
  { intent: "看看这篇云盘文档的变更历史和最近改动差异", expect: "app_drive_file_change_diff_get" },
  { intent: "对比这个文档两个版本改了什么", expect: "app_drive_file_change_diff_get" },
  // 与下一条是一对易混：版本回滚 vs 回收站还原
  { intent: "回滚到上一个版本", expect: "app_drive_file_version_restore" },
  { intent: "从回收站还原这个文件", expect: "app_drive_item_restore" },
  { intent: "分享链接的评论线程有哪些", expect: "app_drive_link_annotation_thread_list" },
  { intent: "把正文评论标记为已解决", expect: "app_drive_link_annotation_thread_status_update" },
  { intent: "重新打开正文评论", expect: "app_drive_link_annotation_thread_status_update" },
  { intent: "把我分享出去的链接列出来", expect: "app_drive_share_list" },

  // ---- app (18)：terminal 49 个工具分 session/workspace/group/group_command 四组 ----
  { intent: "终端现在开了哪些会话", expect: "app_terminal_session_list" },
  { intent: "新建一个终端会话", expect: "app_terminal_session_create" },
  { intent: "看下这个终端会话的最新输出", expect: "app_terminal_session_output_observe" },
  { intent: "往终端里输入 ls 并回车", expect: "app_terminal_session_input_command" },
  { intent: "停掉这个终端会话", expect: "app_terminal_session_stop" },
  { intent: "终端标签有哪些", expect: "app_terminal_workspace_list" },
  { intent: "终端分个屏", expect: "app_terminal_workspace_pane_create" },
  { intent: "给这个终端标签改个名", expect: "app_terminal_workspace_rename" },
  { intent: "终端分组列表", expect: "app_terminal_group_list" },
  { intent: "给这个分组加个快捷命令", expect: "app_terminal_group_command_create" },
  { intent: "跑一下这个分组的快捷命令", expect: "app_terminal_group_command_launch" },
  { intent: "我保存的密钥有哪些", expect: "app_secrets_item_list" },
  { intent: "新增一个密钥", expect: "app_secrets_item_create" },
  { intent: "当前登录的是哪个账号", expect: "app_account_state_get" },
  { intent: "帮我登录一下 Synapse", expect: "app_account_login_start" },
  { intent: "查看我的通知清单", expect: "app_account_notification_list" },
  { intent: "通知未读数", expect: "app_account_notification_count" },
  { intent: "清空全部通知", expect: "app_account_notification_delete_all" },
  { intent: "新建一个 Agent 对话", expect: "app_agent_conversation_create" },
  { intent: "Agent 对话能用哪些供应商和模型", expect: "app_agent_provider_list" },
  { intent: "让 Agent 把当前这一轮停下", expect: "app_agent_turn_stop" },
  { intent: "活干完了通知我一声", expect: "app_system_notifier_notification_trigger" },
  // 同一件事的口语说法：不写「通知」两个字，也得落到同一条能力上。
  // 「什么时候」这类时间状语不进词表，正是它们最容易把整句带空的地方。
  // 两条腿各管一段：工具描述里的中文触发短语会被 Fuse 直接模糊命中
  // （「推到我手机上」在描述里就有原话）；描述里没有的说法靠词表锚定
  // （「提醒」「推送」「叫我一声」）。任一条腿丢了，下面都会变红。
  { intent: "半小时后提醒我", expect: "app_system_notifier_notification_trigger" },
  { intent: "你什么时候提醒我一下", expect: "app_system_notifier_notification_trigger" },
  { intent: "干完给我手机发条消息", expect: "app_system_notifier_notification_trigger" },
  { intent: "完事给我推送一下", expect: "app_system_notifier_notification_trigger" },
  { intent: "构建完叫我一声", expect: "app_system_notifier_notification_trigger" },
  { intent: "结果推到我手机上", expect: "app_system_notifier_notification_trigger" },
  { intent: "把链接发我手机上", expect: "app_system_notifier_notification_trigger" },
  // 「复制正文」那一层的口语说法。词表里没有「复制」，它只有描述里那句原话一条腿
  // （`Chinese intent: 复制给我, 写一段发我手机上`），所以这条钉住的是那句话本身还在不在：
  // 描述里删掉它，这里就红。
  { intent: "复制给我", expect: "app_system_notifier_notification_trigger" },

  // ---- 其余 domain (13)：只证明没被完全挤出 ----
  { intent: "数据库里有哪些表", expect: "app_database_table_list" },
  { intent: "描述这张表格的字段", expect: "app_database_table_describe" },
  { intent: "查一下这张表的数据", expect: "app_database_row_list" },
  { intent: "工作流列表", expect: "app_workflow_definition_list" },
  { intent: "新建一个工作流", expect: "app_workflow_definition_create" },
  { intent: "有哪些定时任务", expect: "app_automation_item_list" },
  { intent: "把这个定时任务停用", expect: "app_automation_item_disable" },
  { intent: "这个定时任务跑过几次", expect: "app_automation_run_list" },
  { intent: "资源仓库里有哪些规则", expect: "app_resource_repository_rule_list" },
  { intent: "在资源仓库新建一条 Prompt", expect: "app_resource_repository_prompt_create" },
  { intent: "模型价格规则有哪些", expect: "app_model_price_rule_list" },
  { intent: "设置仓库里有什么", expect: "app_settings_repository_item_list" },
  { intent: "站内信未读数", expect: "app_mail_internal_message_count" },
  { intent: "收件箱站内信全部设已读", expect: "app_mail_internal_message_read_all" },
  { intent: "站内信按 ID 批量删除", expect: "app_mail_internal_message_delete_batch" },
  { intent: "清空已发送站内信", expect: "app_mail_internal_message_delete_all" },
  { intent: "查看站内信可选组织", expect: "app_mail_internal_organization_list" },
  { intent: "查看站内信组织成员", expect: "app_mail_internal_organization_members_list" },
  { intent: "按昵称批量解析站内信收件人", expect: "app_mail_internal_recipient_resolve" },
  { intent: "我的待办事项有哪些", expect: "app_todos_item_list" },
  { intent: "查询这个待办事项", expect: "app_todos_item_get" },
  { intent: "新增一个待办事项", expect: "app_todos_item_create" },
  { intent: "修改待办事项标题", expect: "app_todos_item_update" },
  { intent: "把这条待办事项标记完成", expect: "app_todos_item_set_completed" },
  { intent: "删除这条待办事项", expect: "app_todos_item_delete" },
  { intent: "Portal Link 凭证", expect: "app_connectors_portal_link_credential_get" },
  { intent: "Portal Link Test 凭证", expect: "app_connectors_portal_link_test_credential_get" },
  { intent: "我的 Portal 信息", expect: "app_connectors_portal_link_credential_get" },
  { intent: "Portal 测试环境凭证", expect: "app_connectors_portal_link_test_credential_get" },
]

/**
 * 英文对照组。英文检索当前是好的，这里把它固定成断言：任何破坏英文检索的改动
 * 都会让这条测试变红。token 集合形态刻意贴近中文查询修好后应当展开成的样子。
 */
export const ENGLISH_CORPUS: readonly { readonly intent: string; readonly expect: string }[] = [
  // 20 组 token 集合（形态 = 中文查询展平后的样子）
  { intent: "drive sync binding pause", expect: "app_drive_sync_binding_pause" },
  { intent: "drive sync binding exclude rules update", expect: "app_drive_sync_binding_exclude_rules_update" },
  { intent: "drive trash delete", expect: "app_drive_trash_delete" },
  { intent: "drive site republish", expect: "app_drive_site_republish" },
  { intent: "drive file version restore", expect: "app_drive_file_version_restore" },
  { intent: "drive item restore", expect: "app_drive_item_restore" },
  { intent: "terminal workspace pane create", expect: "app_terminal_workspace_pane_create" },
  { intent: "terminal group command launch", expect: "app_terminal_group_command_launch" },
  { intent: "terminal session output observe", expect: "app_terminal_session_output_observe" },
  { intent: "terminal session input command", expect: "app_terminal_session_input_command" },
  { intent: "secret item list", expect: "app_secrets_item_list" },
  { intent: "account state get", expect: "app_account_state_get" },
  { intent: "automation item disable", expect: "app_automation_item_disable" },
  { intent: "automation run list", expect: "app_automation_run_list" },
  { intent: "resource repository rule list", expect: "app_resource_repository_rule_list" },
  { intent: "drive link annotation thread list", expect: "app_drive_link_annotation_thread_list" },
  { intent: "drive item tree list", expect: "app_drive_item_tree_list" },
  { intent: "drive usage get", expect: "app_drive_usage_get" },
  { intent: "database table describe", expect: "app_database_table_describe" },
  // 9 组英文自然语言说法
  { intent: "list terminal sessions", expect: "app_terminal_session_list" },
  { intent: "create a terminal session", expect: "app_terminal_session_create" },
  { intent: "list drive files", expect: "app_drive_item_list" },
  { intent: "drive usage", expect: "app_drive_usage_get" },
  { intent: "list trash", expect: "app_drive_trash_list" },
  { intent: "list secrets", expect: "app_secrets_item_list" },
  { intent: "list workflows", expect: "app_workflow_definition_list" },
  { intent: "list scheduled automation items", expect: "app_automation_item_list" },
  { intent: "list workspace tabs", expect: "app_terminal_workspace_list" },
  // 英文只有这种最短形式能过：Fuse 把整句当一个串比，描述字段权重 0.15，
  // 句子一长就整体跌出 0.42 阈值。英文长句（"notify me when the build finishes"）
  // 当前返回空集，是检索机制的既有边界，不是这条能力的触发问题。
  { intent: "notify me", expect: "app_system_notifier_notification_trigger" },
]

async function topToolNames(intent: string): Promise<readonly string[]> {
  const result = await searchSynapseTools({ query: intent, limit: 5 })
  return result.tools.map((tool) => tool.name)
}

describe("synapse tool router search", () => {
  it("prioritizes filename search for Chinese and English file-finding requests", async () => {
    const cases = [
      "帮我在云盘里找一下云盘搜索设计文件", "搜索云盘里的合同", "帮我找云盘里的文件", "查找云空间里的 PDF",
      "找找最近一周分享过的文档", "在项目资料文件夹里找设计方案", "在云盘中搜索文件名包含合同的文件",
      "帮我找云盘同步重设计.html", "搜索云盘里的历史版本设计文档", "帮我找云盘分享链接设计文档", "搜索云盘里的文档历史版本设计.md", "找找我分享出去的文件",
      "find a file in my drive", "search Drive filenames", "look up a document in my cloud drive",
    ]
    for (const query of cases) {
      const result = await searchSynapseTools({ query, limit: 3 })
      expect(result.tools[0]?.name, query).toBe("app_drive_item_tree_list")
    }
  }, 30_000)

  it("keeps browsing and other Drive operations distinct from filename search", async () => {
    const cases = [
      ["查看云盘文件列表", "app_drive_item_list"], ["云盘里有哪些文件", "app_drive_item_list"],
      ["查找云盘分享列表", "app_drive_share_list"], ["查找云盘文档分享列表", "app_drive_share_list"], ["查找云盘文档的分享链接", "app_drive_share_list"],
      ["帮我找云盘的文档版本列表", "app_drive_file_version_list"],
      ["把我分享出去的链接列出来", "app_drive_share_list"], ["搜索云盘分享链接", "app_drive_share_list"],
      ["查找回收站里的文件", "app_drive_trash_list"], ["查找这个文件的历史版本", "app_drive_file_version_list"],
    ] as const
    for (const [query, expected] of cases) {
      const result = await searchSynapseTools({ query, limit: 5 })
      expect(result.tools.map(tool => tool.name), query).toContain(expected)
      expect(result.tools[0]?.name, query).not.toBe("app_drive_item_tree_list")
    }
    for (const query of ["搜索数据库表", "查找本地文件", "在工作区里搜索文件"]) {
      const other = await searchSynapseTools({ query, limit: 5 })
      expect(other.tools.map(tool => tool.name), query).not.toContain("app_drive_item_tree_list")
    }
    const scoped = await searchSynapseTools({ query: "搜索云盘里的合同", domain: "database", limit: 3 })
    expect(scoped.tools.every(tool => tool.domain === "database")).toBe(true)
    const exact = await searchSynapseTools({ query: "app_drive_item_get", limit: 1 })
    expect(exact.tools[0]?.name).toBe("app_drive_item_get")
  }, 30_000)

  it("excludes Synapse Drive when the user explicitly searches another platform or local files", async () => {
    const queries = ["搜索 Google Drive 里的文件", "搜索飞书云盘里的合同文档", "搜索本地云盘同步重设计.html", "search local files", "find files in Dropbox", "find files in OneDrive"]
    for (const query of queries) {
      for (const domain of [undefined, "drive"]) {
        const result = await searchSynapseTools({ query, domain, limit: 5 })
        expect(result.tools.some(tool => tool.domain === "drive"), query).toBe(false)
      }
    }
    const owned = await searchSynapseTools({ query: "在 Synapse 云盘里找 Google Drive迁移.md", limit: 3 })
    expect(owned.tools[0]?.name).toBe("app_drive_item_tree_list")
  }, 30_000)

  it("distinguishes document messages from anchored comment creation", async () => {
    const cases = [
      { query: "在这个文档下随便加一些留言", expected: "app_drive_message_create" },
      { query: "给这个文档留个言", expected: "app_drive_message_create" },
      { query: "在这段正文上加评论", expected: "app_drive_link_annotation_thread_create" },
      { query: "在这段原文上评论", expected: "app_drive_link_annotation_thread_create" },
      { query: "给这段正文添加评论", expected: "app_drive_link_annotation_thread_create" },
      { query: "对这段原文发表评论", expected: "app_drive_link_annotation_thread_create" },
      { query: "我的文档有哪些批注", expected: "app_drive_annotation_thread_list" },
      { query: "在我自己的文档上加批注", expected: "app_drive_annotation_thread_create" },
    ] as const

    for (const { query, expected } of cases) {
      const result = await searchSynapseTools({ query, domain: "drive", limit: 5 })
      expect(result.tools[0]?.name, query).toBe(expected)
    }
  })

  it("keeps every curated intent within the top-5 results", async () => {
    const misses: string[] = []

    for (const { intent, expect: expected } of INTENT_CORPUS) {
      const names = await topToolNames(intent)
      if (!names.includes(expected)) {
        misses.push(`「${intent}」期望 ${expected}，实际 top-5：${names.join("、") || "(空)"}`)
      }
    }

    // 用拼接字符串断言：数组 diff 会被 vitest 截断成 [ …(N) ]，看不到具体是哪几条。
    expect(misses.join("\n")).toBe("")
    // 这条跑在最前面，整个 Fuse 索引的构建成本都记在它头上：本机约 3 秒，CI 上会顶穿
    // vitest 默认的 5 秒。和下面那条同理，给足余量。
  }, 60_000)

  it("keeps the english control group within the top-5 results", async () => {
    const misses: string[] = []

    for (const { intent, expect: expected } of ENGLISH_CORPUS) {
      const names = await topToolNames(intent)
      if (!names.includes(expected)) {
        misses.push(`「${intent}」期望 ${expected}，实际 top-5：${names.join("、") || "(空)"}`)
      }
    }

    // 用拼接字符串断言：数组 diff 会被 vitest 截断成 [ …(N) ]，看不到具体是哪几条。
    expect(misses.join("\n")).toBe("")
  }, 60_000)

  it("covers every tool-name segment that appears in more than one tool", () => {
    const frequency = new Map<string, number>()
    for (const tool of buildAllMcpTools()) {
      for (const segment of tool.name.replace(/^app_/, "").split("_")) {
        frequency.set(segment, (frequency.get(segment) ?? 0) + 1)
      }
    }

    const covered = new Set(LEXICON.map(([, token]) => token))
    const missing = [...frequency]
      .filter(([segment, count]) => count >= 2 && !covered.has(segment) && !(segment in EXEMPT_SEGMENTS))
      .map(([segment, count]) => `${segment}(${count} 个工具)`)
      .sort()

    expect(missing.join("\n")).toBe("")
  })

  it("discovers a cloud form and its in-place update from plain-language requests", async () => {
    const create = ["做个活动报名表，发给大家填", "收集大家的意见，给我分享链接", "做个网页让大家填写午餐建议，只有我能看原始回答", "Create a public registration form"]
    for (const query of create) {
      const result = await searchSynapseTools({ query })
      expect(result.tools.map(tool => tool.name), query).toEqual([
        "app_cloud_tables_publish_preflight_get", "app_cloud_tables_table_create", "app_cloud_tables_permissions_update", "app_drive_file_upload", "app_drive_share_create",
      ])
    }
    const query = "在原链接加一个报名人数，别公开名单"
    const update = await searchSynapseTools({ query })
    expect(update.tools.map(tool => tool.name)).toEqual([
      "app_cloud_tables_publish_preflight_get", "app_cloud_tables_table_get", "app_cloud_tables_permissions_update", "app_drive_link_resolve", "app_drive_file_upload",
    ])
    expect(update.mode === "search" && update.guidance).toContain("名单仍关闭匿名读取")
    const scoped = await searchSynapseTools({ query, domain: "cloud_tables" })
    expect(scoped.tools).toHaveLength(3)
    expect(scoped.tools.every(tool => tool.domain === "cloud_tables")).toBe(true)
    for (const query of ["用飞书做个活动报名表", "查询本地数据库的报名人数"]) {
      expect((await searchSynapseTools({ query })).tools[0]?.name).not.toBe("app_cloud_tables_publish_preflight_get")
    }
  })

  it.each([
    "做个网站，用户填写后保存数据，给别人用",
    "做一个网页，填完能保存数据，并分享给别人",
    "Build a website that stores form submissions in a database",
  ])("discovers the cloud backend for %s", async query => {
    const result = await searchSynapseTools({ query })
    expect(result.tools[0]?.name).toBe("app_cloud_tables_publish_preflight_get")
    expect(result.tools.some(tool => tool.domain === "database")).toBe(false)
  })

  it.each([
    "帮我做一个表单校验组件，不需要云存储",
    "写一个报名表单校验函数",
    "只做表单校验组件，不要发布网站",
    "Build a form validation component without a backend",
  ])("does not propose remote writes for %s", async query => {
    const result = await searchSynapseTools({ query })
    expect(result.tools).toEqual([])
    expect(result.mode === "search" && result.guidance).toContain("组件")
  })

  it.each([
    "不要做报名页，帮我发布已有静态网站",
    "发布一个表单演示网页，不需要云存储",
    "做一个只在本地保存数据的网页并分享",
  ])("keeps static or local-only websites out of cloud tables: %s", async query => {
    const result = await searchSynapseTools({ query })
    expect(result.tools.some(tool => tool.domain === "cloud_tables" || tool.domain === "database")).toBe(false)
    expect(result.tools.some(tool => tool.name === "app_drive_share_create")).toBe(true)
    expect(result.tools.some(tool => tool.name === "app_drive_site_create")).toBe(true)
  })

  it.each([
    "做一个有本地图片和独立脚本的报名页，发布给别人",
    "做一个有多个文件和多个资源的报名网站，让大家填写并保存数据",
  ])("discovers folder publication for %s", async query => {
    const result = await searchSynapseTools({ query })
    expect(result.tools.map(tool => tool.name)).toEqual([
      "app_cloud_tables_publish_preflight_get", "app_cloud_tables_table_create", "app_cloud_tables_permissions_update",
      "app_drive_folder_upload", "app_drive_site_create",
    ])
  })

  it("discovers explicit image hosting before either publication route", async () => {
    const result = await searchSynapseTools({ query: "上传这个网站，先把图片传到图床，改写链接后发布" })
    expect(result.tools.map(tool => tool.name)).toEqual([
      "app_drive_direct_link_upload", "app_drive_file_upload", "app_drive_share_create",
      "app_drive_folder_upload", "app_drive_site_create",
    ])
    expect(result.mode === "search" && result.guidance).toContain("改写")
    const ordinary = await searchSynapseTools({ query: "上传这个多文件站点，里面有图片和脚本" })
    expect(ordinary.tools.map(tool => tool.name)).toEqual(["app_drive_folder_upload", "app_drive_site_create"])
    const single = await searchSynapseTools({ query: "发布这个独立单文件网页" })
    expect(single.tools.map(tool => tool.name)).toEqual(["app_drive_file_upload", "app_drive_share_create"])
  })

  it("does not mistake image-reference rewriting for updating an existing form", async () => {
    const result = await searchSynapseTools({ query: "做一个报名页，支持选择人数，图片上传图床后改写链接" })
    expect(result.tools.map(tool => tool.name)).toEqual([
      "app_cloud_tables_publish_preflight_get", "app_cloud_tables_table_create", "app_cloud_tables_permissions_update",
      "app_drive_direct_link_upload", "app_drive_file_upload",
    ])
    const noHosting = await searchSynapseTools({ query: "发布这个网站，不要把图片传到图床" })
    expect(noHosting.tools.some(tool => tool.name === "app_drive_direct_link_upload")).toBe(false)
  })

  it("preserves explicit tool and domain searches and site republishing", async () => {
    const scoped = await searchSynapseTools({ query: "做个网站，用户填写后保存数据，给别人用", domain: "cloud_tables" })
    expect(scoped.tools.map(tool => tool.name)).toEqual([
      "app_cloud_tables_publish_preflight_get", "app_cloud_tables_table_create", "app_cloud_tables_permissions_update",
    ])
    const exact = await searchSynapseTools({ query: "app_drive_site_create" })
    expect(exact.tools[0]?.name).toBe("app_drive_site_create")
    const update = await searchSynapseTools({ query: "把发布的网站重新发布一次" })
    expect(update.tools.some(tool => tool.name === "app_drive_site_republish")).toBe(true)
  })

  it("reaches every tool through a chinese query built from its own name segments", async () => {
    // 段 -> 中文词的反查表，取表中第一条命中的
    const chineseFor = new Map<string, string>()
    for (const [term, token] of LEXICON) {
      if (!chineseFor.has(token)) chineseFor.set(token, term)
    }

    const misses: string[] = []
    for (const tool of buildAllMcpTools()) {
      const segments = tool.name
        .replace(/^app_/, "")
        .split("_")
        .filter((segment) => !(segment in EXEMPT_SEGMENTS))
      const uncovered = segments.filter((segment) => !chineseFor.has(segment))
      if (uncovered.length > 0) {
        misses.push(`${tool.name}：段 ${uncovered.join("、")} 缺中文词`)
        continue
      }

      const query = segments.map((segment) => chineseFor.get(segment)).join("")
      const names = await topToolNames(query)
      if (!names.includes(tool.name)) {
        misses.push(`${tool.name}：「${query}」实际 top-5：${names.join("、") || "(空)"}`)
      }
    }

    expect(misses.join("\n")).toBe("")
    // 完整目录的真实检索在本机约 35 秒，完整测试并行运行时更慢。
  }, 120_000)

  it("routes by domain when the caller already narrowed it", async () => {
    const result = await searchSynapseTools({ query: "列表", domain: "automation", limit: 5 })

    expect(result.tools.length).toBeGreaterThan(0)
    expect(result.tools.every((tool) => tool.domain === "automation")).toBe(true)
  })
})
