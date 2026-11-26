/**
 * MCP `search` 的中文词表与文件查找意图。
 *
 * `search` 的索引是工具名与英文描述，中文查询与它没有词面交集，所以必须有一层
 * 「中文词 -> 工具名里真实出现的英文段」的桥；文件查找还需区分查询范围和操作目标。
 * 本模块把词语或明确的中英文查找意图展开成 token，交给既有的 Fuse + lexicalRelevance 排序管线。
 *
 * 两条硬约束（由 `tests/unit/synapse-tool-router-search.test.ts` 的门禁强制）：
 * 1. `term` 长度 >= 2 字。单字条目（如「表」）会命中「报表」这类复合词引入假阳性。
 * 2. `token` 必须是工具名里真实出现的段。发出的 token 若不在任何 `name` 里，
 *    就匹配不到 `name` 字段，展开等于无效。
 */

/** 出现在多个工具名里、但没有语义、不值得配中文词的粘合段。每条必须给理由。 */
export const EXEMPT_SEGMENTS: Readonly<Record<string, string>> = {
  to: "extract_to_file 的结构助词，语义由 extract 与 file 承载",
  set: "set_visibility 的动词，语义由 visibility 承载",
  used: "使用过的修饰词，按上下文匹配相关工具",
  file: "「文件」在中文里同时指 item 与 file 两个段。映射给 item 是既有产品语义"
    + "（app_drive_item_list 必须压过 app_drive_file_version_list，由既有测试锁定），"
    + "再映射给 file 会把常见说法「云盘文件列表」带到版本列表上去。file 段由"
    + "content / version / upload / download 等更具体的名词承载。",
}

/**
 * 中文词 -> 工具名段。同义词各占一行；同一个中文词映射到两个 token 是有意的，
 * 需要时把它列两遍（如「文件」同时给 item 与 file）。
 *
 * 条目顺序决定 `lexiconTokens` 的输出顺序，而输出顺序会影响
 * `mergeFuseResults` 的输入次序与 `uniqueQueryTokens` 的首次出现次序，
 * 所以排定后不要随手重排。
 */
export const LEXICON: readonly (readonly [term: string, token: string])[] = [
  ["房间", "room"], ["动作", "action"], ["机器人", "bot"], ["添加", "add"],
  ["选择", "choose"], ["准备", "ready"], ["保存", "save"], ["事件", "events"],
  ["版本历史", "versions"],

  // ---------------- 名词：domain 与实体 ----------------
  ["云盘", "drive"],
  ["网盘", "drive"],
  ["终端", "terminal"],
  ["桌面端", "desktop"],
  ["桌面", "desktop"],
  ["数据库", "database"],
  ["表格", "table"],
  ["云端", "cloud"],
  ["云表", "tables"],
  ["云表发布", "publish"],
  ["发布前检查", "preflight"],
  ["频道", "channels"],
  ["频道", "channel"],
  ["频道凭证", "token"],
  ["撤销", "revoke"],
  ["频道事件", "event"],
  ["保留状态", "retained"],
  ["同步空间", "space"],
  ["状态房间", "doc"],
  ["状态写入", "mutate"],
  ["空间凭证", "token"],
  ["云表记录", "record"],
  ["表权限", "permissions"],
  ["协作者", "collaborator"],
  ["是否存在", "exists"],
  ["工作流", "workflow"],
  ["定时任务", "automation"],
  ["自动化", "automation"],
  ["定时", "automation"],
  ["仓库", "repository"],
  ["技能", "skill"],
  ["技能中心", "hub"],
  ["技能包", "package"],
  ["团队", "team"],
  ["资源", "resource"],
  ["规则", "rule"],
  ["模型", "model"],
  ["价格", "price"],
  ["账号", "account"],
  ["登录", "login"],
  ["对话", "conversation"],
  ["助手", "agent"],
  ["供应商", "provider"],
  ["设置", "settings"],
  ["待办", "todos"],
  ["映射", "mapping"],
  ["启停", "enabled"],

  // ---------------- 名词：drive ----------------
  ["文件", "item"],
  ["条目", "item"],
  ["事项", "item"],
  ["文件夹", "folder"],
  ["目录树", "tree"],
  ["版本", "version"],
  ["历史版本", "version"],
  ["变更", "change"],
  ["变动", "change"],
  ["改动", "change"],
  ["变更历史", "change"],
  ["修改记录", "change"],
  ["差异", "diff"],
  ["对比", "diff"],
  ["改了什么", "diff"],
  ["分享", "share"],
  ["链接", "link"],
  ["直链", "direct"],
  ["站点", "site"],
  ["网站", "site"],
  ["网页", "html"],
  ["网页", "site"],
  ["评论", "comment"],
  ["批注", "annotation"],
  ["留言", "message"],
  ["留个言", "message"],
  ["正文上加评论", "thread"],
  ["原文上评论", "thread"],
  ["线程", "thread"],
  ["状态", "status"],
  ["已解决", "status"],
  ["已解决", "update"],
  ["重新打开", "status"],
  ["重新打开", "update"],
  ["回收站", "trash"],
  ["同步", "sync"],
  ["绑定", "binding"],
  ["排除", "exclude"],
  ["多条规则", "rules"],
  ["冲突", "conflict"],
  ["快照", "snapshot"],
  ["用量", "usage"],
  ["统计", "stats"],
  ["整理", "reorganization"],
  ["落地", "materialize"],
  ["路径", "path"],
  ["打包", "zip"],
  ["分块", "chunk"],
  ["补丁", "patch"],

  // ---------------- 名词：mail ----------------
  // 普通邮件默认外部邮箱；只有明确站内信才展开 internal。具体场景由 mailSearchIntent 分流。
  ["邮件", "mail"],
  ["邮箱", "mail"],
  ["站内信", "internal"],
  ["站内信", "mail"],
  ["信箱", "mail"],
  ["收件箱", "mail"],
  ["邮件", "mail"],
  ["信件", "mail"],
  ["草稿", "draft"],
  ["正文", "body"],
  ["缓存", "cache"],
  ["检索", "search"],
  ["取消", "cancel"],
  ["预约", "scheduled"],
  ["定时发送", "scheduled"],
  ["预约发送", "scheduled"],
  ["附件", "attachment"],
  ["收件人", "recipient"],
  ["收信人", "recipient"],
  ["组织", "organization"],
  ["成员", "members"],
  ["往来", "context"],
  ["联系人", "contact"],

  // ---------------- 名词：terminal ----------------
  ["会话", "session"],
  ["连接", "connection"],
  ["标签", "workspace"],
  ["工作区", "workspace"],
  ["分组", "group"],
  ["分屏", "pane"],
  ["分个屏", "pane"],
  ["命令", "command"],
  ["快捷", "command"],
  ["能力", "capabilities"],
  ["诊断", "diagnostics"],
  ["操作", "operation"],
  ["视图", "view"],
  ["元数据", "metadata"],
  ["全局", "global"],
  ["命令行", "cli"],

  // ---------------- 名词：database ----------------
  ["字段", "column"],
  ["记录", "row"],
  ["数据", "row"],
  ["批量", "rows"],
  ["批量", "batch"],
  ["状态", "state"],
  ["选项", "choice"],
  ["概览", "overview"],
  ["数量", "count"],
  ["未读数", "count"],
  ["全部", "all"],
  ["日志", "log"],
  ["摘要", "summary"],
  ["SQL", "sql"],

  // ---------------- 名词：其他 ----------------
  ["密钥", "secrets"],
  ["节点", "node"],
  ["连线", "edge"],
  ["定义", "definition"],
  ["类型", "type"],
  ["提示词", "prompt"],
  ["文档", "document"],
  ["模板", "template"],
  ["EJS", "ejs"],
  ["docx", "docx"],
  ["JSON", "json"],
  ["文本", "text"],
  ["提取器", "extractor"],
  ["生成器", "generator"],
  ["打开器", "opener"],
  ["写入器", "writer"],
  ["执行器", "executor"],
  ["触发器", "trigger"],
  ["回调", "webhook"],
  ["投递", "delivery"],
  ["运行时", "runtime"],
  ["预设", "preset"],
  ["配置项", "param"],
  ["参数", "param"],
  ["布局", "layout"],
  ["消息", "message"],
  ["历史消息", "messages"],
  ["轮次", "turn"],
  ["权限", "permission"],
  ["通知", "notifier"],
  ["通知", "notification"],
  ["消息中心", "notification"],
  // 口语里「找我」的说法不止「通知」一种。「提醒」「推送」都指同一条能力。
  // 排在「通知」之后，「通知」仍是这两个 token 的反查首选词。
  ["提醒", "notifier"],
  ["提醒", "notification"],
  ["推送", "notification"],
  ["推送", "notifier"],
  // 「叫我一声」是同类说法里唯一不含「提醒 / 通知 / 推送」的，index.md 一直拿它举例，
  // 但检索层不认，那句话就只是写给 AI 看的空话。
  ["叫我一声", "notifier"],
  ["叫我一声", "notification"],
  // 「给我手机发条消息」这类说法也指通知能力：只有它能把事情发到用户手机上，而整句里
  // 唯一能当锚点的就是「手机」。
  //
  // 这里不给「消息」再补一个 `notification` 读法，虽然单看那句也说得通：站内信上线后
  // `message` 段有 9 个工具顶着，补了会把「我的消息」这类查询从站内信带到通知上去。
  // 「手机」只在"发到我手机上"这类说法里出现，误伤面小得多。
  ["手机", "notification"],
  ["手机", "notifier"],
  ["系统", "system"],
  ["问题", "problem"],
  ["反馈", "feedback"],
  ["回执", "receipt"],
  ["报告", "report"],
  ["可见性", "visibility"],
  ["访问", "access"],
  ["本地", "local"],
  ["内容", "content"],
  ["原始", "raw"],
  ["门户", "portal"],
  ["连接器", "connectors"],
  ["测试", "test"],
  ["凭证", "credential"],
  ["凭据", "credential"],

  // ---------------- 动词 ----------------
  ["列表", "list"],
  ["列出", "list"],
  ["清单", "list"],
  // 中文的疑问式列举是最常见的「list」表达，不映射就等于返回空集
  ["有哪些", "list"],
  ["哪些", "list"],
  ["几次", "list"],
  ["查询", "get"],
  ["读取", "get"],
  ["读取", "read"],
  ["最新输出", "output"],
  ["新建", "create"],
  ["创建", "create"],
  ["新增", "create"],
  ["加评论", "create"],
  ["上评论", "create"],
  ["更新", "update"],
  ["修改", "update"],
  ["插入", "upsert"],
  ["删除", "delete"],
  ["清空", "clear"],
  ["清除", "clear"],
  ["准备", "prepare"],
  ["清空已发送", "delete"],
  ["清空已发送", "all"],
  ["移除", "remove"],
  ["解除", "removal"],
  ["替换", "replace"],
  ["改名", "rename"],
  ["重命名", "rename"],
  ["移动", "move"],
  ["还原", "restore"],
  ["回滚", "restore"],
  ["预览", "preview"],
  ["观察", "observe"],
  ["监看", "observe"],
  ["检查", "inspect"],
  ["检查更新", "check"],
  ["重启", "restart"],
  ["描述", "describe"],
  ["解决", "resolve"],
  ["应用", "apply"],
  ["确保", "ensure"],
  ["打开", "open"],
  ["启动", "launch"],
  ["开始", "start"],
  ["跑一下", "launch"],
  ["执行", "execute"],
  ["运行", "run"],
  ["跑过", "run"],
  ["几次", "run"],
  ["生成", "generate"],
  ["提取", "extract"],
  ["写入", "write"],
  ["输入", "input"],
  ["输出", "output"],
  ["发送", "send"],
  ["提交", "submit"],
  ["提交", "commit"],
  ["应答", "respond"],
  ["引导", "steer"],
  ["停止", "stop"],
  ["停下", "stop"],
  ["停用", "disable"],
  ["启用", "enable"],
  ["完成", "completed"],
  ["暂停", "pause"],
  ["恢复", "resume"],
  ["重新扫描", "rescan"],
  ["上传", "upload"],
  ["下载", "download"],
  ["导入", "import"],
  ["安装", "install"],
  ["分叉", "fork"],
  ["重新发布", "republish"],
  ["公开", "public"],
  ["固定", "pin"],
  ["调整", "resize"],
  ["播放", "play"],
  ["粘贴", "paste"],
  ["覆盖", "override"],
  ["申请", "acquire"],
  ["续期", "renew"],
  ["释放", "release"],
  ["强制", "force"],
  ["控制", "control"],
  ["排序", "reorder"],
  ["修复", "repair"],
]

const FILE_LOOKUP_ACTION = /找|搜|检索|\b(?:find|search|locate|lookup)\b|\blook\s+up\b/u

/** 明确请求其它存储范围时，连原始 Fuse 候选也不能回退到本人 Synapse 云盘。 */
export function excludedSearchDomains(query: string): readonly string[] {
  const text = query.normalize("NFKC").toLowerCase()
  if (!FILE_LOOKUP_ACTION.test(text)) return []
  const synapseScope = /\bsynapse\s*(?:drive|云盘|云空间|云存储)|(?:在|从)\s*synapse\b|\b(?:in|from)\s+synapse\b|\bsynapse(?:里|中|内)/u.test(text)
  if (synapseScope) return []
  const otherCloud = /\b(?:google\s+drive|dropbox|onedrive)\b|飞书(?:云盘|云空间|文档|里|中)|\b(?:lark|feishu)\s+(?:cloud|drive)\b/u.test(text)
  const localScope = /(?:找|搜|查找|搜索|在|从)(?:一下)?(?:我的)?(?:本地|工作区|仓库|数据库|终端)|\b(?:local\s+(?:cloud\s+)?(?:files?|documents?|folders?|drive)|(?:in|from)\s+(?:the\s+)?(?:workspace|repository|database|terminal))\b/u.test(text)
  return otherCloud || localScope ? ["drive"] : []
}

// 复合查找意图先区分目标；“已分享”是文件条件，“分享链接”才是链接管理。
// 只展开到真实工具名段，仍由通用检索器排序，不执行工具或解析业务参数。
function driveLookupTokens(query: string): string[] | null {
  const text = query.normalize("NFKC").toLowerCase()
  if (!FILE_LOOKUP_ACTION.test(text) || excludedSearchDomains(text).includes("drive")) return null
  if (/删除|清空|移动|重命名|改名|上传|下载|取消分享|\b(?:delete|remove|rename|move|upload|download|disable)\b/u.test(text)) return null
  const drive = /云盘|网盘|云空间|云存储|云文档|\bdrive\b/u.test(text)
  const file = /文件|文档|\b(?:files?|filenames?|documents?|folders?)\b/u.test(text)
  if (!drive && (!file || /本地|工作区|仓库|数据库|终端|飞书|\b(?:local|workspace|repository|database|terminal|dropbox)\b/u.test(text))) return null
  if (/回收站(?:里|中|内)|\b(?:in|from)\s+(?:the\s+)?trash\b/u.test(text)) return ["drive", "trash", "list"]
  if (/(?:文件|文档|\.[a-z0-9]{1,10})(?:的)?(?:历史版本|版本历史|旧版本)(?:列表)?[\s?？!！。]*$|\bversions?\s+(?:of|for)\b/u.test(text)) return ["drive", "file", "version", "list"]
  if (/(?:分享|共享|公开)(?:链接|列表|记录)[\s?？!！。]*$/u.test(text)) return ["drive", "share", "list"]
  if (/(?:文件|文档|\.[a-z0-9]{1,10})(?:的)?版本(?:列表|历史)[\s?？!！。]*$/u.test(text)) return ["drive", "file", "version", "list"]
  // 文件名里的“同步 / 分享链接 / 历史版本”不是操作目标。
  if (/文档|文件名|\.[a-z0-9]{1,10}\b|\b(?:file|document)\s+(?:named|called)\b/u.test(text)) return ["drive", "item", "tree", "list"]
  if (/回收站|\btrash\b/u.test(text)) return ["drive", "trash", "list"]
  if (/历史版本|版本历史|旧版本|\bversions?\b/u.test(text)) return ["drive", "file", "version", "list"]
  if (/分享链接|分享出去的链接|公开链接|\bshare\s+links?\b/u.test(text)) return ["drive", "share", "list"]
  if (/公开素材|外链|直链|同步|站点|\b(?:assets?|sync|sites?)\b/u.test(text)) return null
  return ["drive", "item", "tree", "list"]
}

export function lexiconTokens(query: string): string[] {
  const lookup = driveLookupTokens(query)
  if (lookup) return lookup
  const normalized = query.toLowerCase()
  const tokens: string[] = []
  for (const [term, token] of LEXICON) {
    // 两边都小写化：查询被 toLowerCase 过，含大写字母的词条（如「SQL」）否则永不命中。
    if (normalized.includes(term.toLowerCase()) && !tokens.includes(token)) tokens.push(token)
  }
  return tokens
}
