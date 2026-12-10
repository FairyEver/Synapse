# 模块长期边界

## 自动化执行器边界

- Agent自动化的项目运行时不可用时提示重新选择项目；供应商不存在的抛异常与运行时失败返回两条路径使用同一中文重新配置提示。只统一错误显示，不改变权限、状态、超时或错误脱敏边界。
- Webhook 变量列表只显示 `trigger.request.body/query/headers`，旧 `trigger.payload.request.*` 通过 descriptor aliases 显式兼容。引用字段从原始数据按需读取，不受旧展平 200 键/8 层预算影响；其他事件的叶子展平仍保留该预算。点路径表示嵌套，`#/` JSON Pointer 表示精确键（~0/~1 转义，花括号/空格使用 URI 编码）；仅访问自有属性，路径最多 64 段/2048 字符，超限/缺失明确失败，null/空文本为空，0/false 保留。Webhook 无事件上下文时 UI/main/MCP 禁止手动运行；本地 JSON 样本仅预览变量，不执行、不持久化、不上传。
- 所有内置自动化共用变量校验与时间语义：保存/更新/启用/自动执行前校验 canonical key 和 aliases，拼写错误、退役 messageId 和非法路径不得静默通过；保留无描述契约的自定义 trigger。旧配置诊断为待修复，不能删除或静默改写提示词。triggeredAt 为来源事件发生/调度触发时间，executedAt 为 run.startedAt，runId 关联当前运行；定时 scheduledAt 保留原计划。date 为有效时区的计划/事件日期，手动运行取执行日期；Cron 时区缺省及其他触发器使用系统实际时区。
- Webhook 的本机内存待执行事件按任务串行；成功停用、切换触发配置或服务停止使原队列失效，重新启用不能恢复旧事件。保留已开始运行，保留新启用期间事件在原活动运行之后的串行顺序；仅改名或停用持久化失败不得丢弃队列。不新增持久队列、服务端重试或自动回放。
- 自动化注册 `builtin.agent`、`builtin.claude-code` 和 `builtin.terminal`；旧 `builtin.command`、`builtin.script`、`builtin.http-request`、`builtin.workflow`、`builtin.javascript-run`、`builtin.nodejs-run` 仍退休，不恢复旧 ID 或专用入口。Claude Code 配置项目、提示词和默认不勾选的「单次模式」（`singleRun` 可选布尔）；不勾选或旧配置保持交互式，勾选则以原生 `--print` 单次执行，进程退出后按终端既有规则清理本次会话、分屏及空标签。复用 Command 点击项目加号的内置启动入口，在触发时读取默认供应商、模型和权限，以原生 argv 携带首条提示词；后台创建，不导航、不切换用户当前终端或焦点。
- `builtin.terminal` 接受任意用户命令，不设命令白名单；`command` 按字面执行，不展开触发变量。不自动注入触发事件；参数和文件重定向由用户在命令中配置。可选 `projectId` 从 Synapse 已有项目选择：使用对应终端项目分组的当前启动设置（含目录、Shell 和环境），等效于该分组点加号；项目目录优先于自动化 `cwd`。未选时保留默认非项目分组及原自动化工作目录规则，不自动继承项目作用域的分组。所选项目分组不可用时明确失败，不退回其他分组执行。需 `shell.exec` 权限与审计；后台创建，不导航或抢焦点。`autoClose` 默认 true，`timeoutMins` 默认 30、范围 1–1440，null 表示不限制超时。
- 终端执行器与手动创建共用交互式 Shell argv、启动配置、环境和 PTY 输入。zsh/bash 的私有 prompt 回执确认主 Shell 命令完成及退出码；exit/exec 使用真实 PTY 退出，不使用 -c/eval/source 包装命令。回执绑定随机 token、PTY PID 和递增序号，进入输出缓冲/日志前剥离；不支持的 Shell 或缺少可靠回执明确失败。输入前等待主 Shell 和桌面实测网格就绪（优先该分组的完整单 pane 网格，再用最近完整网格；无网格最多等60秒后失败），不能用固定80列或事后重排假装等效。运行历史最多保存64 KiB真实合并转录（含原生提示符/输入回显），显式截断、脱敏，不伪造 stdout/stderr 分流。先保存命令结果，再按 autoClose 正常关闭本终端；false 保留可继续输入的交互式 Shell并占运行名额，命令自己退出时才为结束画面。持久化失败保留证据并报告失败。取消/超时先 Ctrl+C，再经权限/审计查询本 PTY 作业并有界停止，根进程被 exec 替换也可停止；未确认则保留证据，不波及其他会话。重启不重放，命令与输出不进入全局诊断。刻意脱离终端或忽略挂断的后台程序遵循手动终端关闭语义，prompt完成不代表这些作业全部退出。
- Claude Code 收到匹配首条 `UserPromptSubmit` 回执即完成自动化，不等待任务结束；回执独立于通知开关，确认预算 60 秒，超时/取消不自动重发。启动前持久化终端关联，异常和应用重启恢复也保留入口；后续 CLI 不受已完成自动化的停止/停用控制。单次模式只改变 CLI 生命周期，不改变触发频率或首条提交即成功的语义；不以 Stop 事件、后台任务计数或固定延迟强制关闭，CLI 退出不保证业务成功或其后台任务全部完成。运行记录按运行保存的执行器类型渲染，关联会话不可用时不自动重建。
- 提交回执的 `SYNAPSE_` 进程变量由主进程通过 TerminalService 的专用 `internalEnvironment` 层在用户环境校验后注入，不得混入用户环境、Provider settings、持久化 launch facts 或公开 UI/MCP 参数。该层只接收主进程构造的内部值，禁止转发用户环境映射；用户层保留变量保护不得放宽。
- 退役类型的配置由主窗口后的后台 Worker 分批筛选，通过仓库写队列复验类型并删除；恢复/写入旧配置会再次清理。Worker、监听和队列复验共用受支持类型清单，受支持类型的配置（包括待修复配置）与运行历史原样保留，不自动转换；未知类型不当作退役类型删除，清理失败可重试。
- 工作流 HTTP/Shell 共用表单、schema、执行工具、JS/Node 的 capability、节点和 runtime 必须保留；移除自动化入口不得删掉这些共用文件。


## 自动化页面内编辑（2026-11-05）

- 附加条件新增后焦点进入新条件控件；删除或清除条件后回到“添加条件”。星期未选时摘要明确显示未选择，不以空白条件误导；保存校验和执行条件语义不变。

- 自动化启停失败展示脱敏后的具体原因，去除IPC包装前缀；空或非错误响应使用通用提示，失败不得改变启停状态或丢失键盘焦点。

- 只读详情沿用白色标题区和浅灰工作区；触发条件、执行操作在宽容器并列，窄容器纵向排列，运行策略独立分组。运行历史使用单一白色列表，统一展示开始、结束、状态与耗时，结果中不重复耗时；保留错误、诊断、停止、重试及原执行器的终端入口。

- 新建和编辑是同一应用框架内子页面，通过共享壳层 `headerMode="replace"` 保留唯一顶栏，顶栏仅保留返回列表按钮。列表行继续进入独立只读详情，行内编辑直接进入配置，详情分段修改定位相应节点。
- 配置复用注册表表单，同时展示触发与执行节点；浅灰工作区内使用左右白色配置面板，宽容器双栏，窄容器纵向排列，不显示中间连接箭头。空白态先选触发类型；节点标题菜单可更换类型，确认后仅重置本侧配置，保留另一侧。折叠不卸载表单。仍是一条触发对应一个执行器，不增加分支、额外邮件筛选或多步骤。
- Cron 常用/高级配置直接在节点内展示；未来运行时间及 Agent 会话/超时折叠收纳。生效日期/时段作为独立 Automation 附加条件显示在触发卡下方，不再属于 Cron/固定间隔配置。左侧可查看复制触发变量，提示词旁可搜索、在选区插入变量及动态路径。更换类型后校验失效的已声明引用，保留未声明的历史运行时变量。
- 名称与配置/运行记录标签收拢到顶部白色标题区，流程摘要随配置更新。摘要与保存按钮集中在内容下方的白色操作区并随页面滚动，不设置固定或 sticky 底栏。保存成功进入真实响应对应的只读详情；仅保存不覆盖已有启停状态，新任务默认停用。
- 已有任务可在编辑页切换真实运行记录，切换不提交草稿，返回保留配置；新任务保存前不开放历史。未保存时返回、切换应用或关闭统一弹出「继续编辑 / 放弃 / 保存」确认对话框，不使用顶部提示条，不提供会话草稿暂存或恢复。保存通过完整校验并成功后才完成原离开动作，失败保留对话框和输入；Esc 取消离开，保存中禁止重复提交和离开。列表筛选保持。
- 不新建编辑窗口或页面级 Dialog/Sheet；除附加条件与旧版隔离规格明确要求外，不改权限、存储、Webhook 或运行结果协议，不新增依赖、IPC 或 MCP 工具。注册数量以当前能力清单为准。
- 当前编辑规格：`docs/superpowers/specs/2026-11-05-automation-inline-editor-design.md`；附加条件与旧版隔离以 `docs/superpowers/specs/2026-11-05-automation-run-conditions-legacy-isolation-design.md` 为准。

## 资源仓库已移除（2026-12-10）

- 桌面端旧 Git 资源仓库（`resource-repository` System App、`content` 与 `repository` MCP domain、`core.identity` 本地身份、按仓库署名、规则安装器 `rule-installer`、IDE 管理快捷发布/回看仓库内容/重装，以及旧 `<repo>/workflows/` 工作流自动找回）已全部下线；团队 Skill 管理统一使用 SkillHub。
- 历史 `core.config.json` 与旧配置备份中的 `repositories` / `activeRepoUuid` / `favorites` / `recentlyViewed` / `contentSortOrder` / `identity` 读取时静默兼容忽略，绝不触碰用户本地 Git 仓库目录；`userData/` 内残留索引与身份记录由后台维护清理。

## 云端 Skills 已移除（2026-11-02）

- “我的 Skills / 探索 Skills”及管理、公开浏览、上传、Fork、安装和九项 MCP 能力已删除；没有兼容路由。重新设计前不得恢复旧入口或引导调用旧工具。
- 保留本地编辑器 Skills、系统 Synapse Skill、SkillHub 与账号用户名；旧云身份文件仅作本地读取排除，不再写入或恢复关联。
- 历史六表和独立 COS `skill-repositories/` 前缀由下次正式部署退役；当前任务不操作线上。普通启动与预演不删除 COS，详见仓库指南。

## 云端数据表

- 网页交付按静态展示、服务端表单存储、组件开发和仅本地保存分流；后两者不得因出现“表单”而自动建表。云表仅提供字段类型、必填、默认值与选项校验，不承诺数值范围、库存、支付、每人一次或匿名附件上传。系统 Skill 的 `web-publishing/index.md` 串联现有云表与 Drive，不增加通用后端运行时。

- 服务端逻辑表/JSONB域，区别于桌面 Database / Data Store。桌面 MCP 通过独立 `cloud_tables` domain 以当前登录账号调用既有认证接口，与 Console 和开放 REST API 共享云表业务规则。使用现有 Synapse 系统 Skill 的云表指南，不增加独立 Skill 或桌面页面。
- MCP 只允许调用固定云表操作，认证凭据留在主进程 AccountService。使用当前账号和认证版本固定请求，退出或切换时取消在途请求并丢弃迟到结果；不接受 API 地址、登录凭据或账号覆盖参数。沿用 PermissionGuard 与 AuditSink，审计仅记录操作及结果元数据。
- `/api/open/v1/tables`只接受个人API密钥或匿名，忽略Cookie和普通登录Token；无效密钥不降级。仅该开放路由支持无凭据CORS，旧开放接口不变。官方 Console 与桌面 MCP 使用已登录的账号身份。分享页登录接入暂缓；不宣称修复既有同源用户HTML与Console的通用隔离风险，分享内容仍按可信团队程序使用。
- 云表路径分类必须与Express默认大小写匹配一致，大小写变体仍执行同一开放身份、准入、JSON校验及应用/代理日志保护，不得落入Console身份分支。协作目录在分页前检查有效ACL与scope交集；匿名开放不变成公开目录。
- scope、密钥表范围、表ACL和记录归属共同约束操作。selected默认无资源；只有all_owned加tables.manage可API建表，受限key不能自行扩权。协作者用本人身份，禁止向网页注入表主key。
- 密钥资源选择与表目录沿用相同的有效协作权限（包括既有成员的匿名操作回退），匿名公开不允许无成员身份者登记协作资源。Console显式列出所有已选ID供移除，不能因删除、撤权或分页隐藏不可取消的选择，也不能静默丢弃其他页选择。
- Console 协作者选择支持按账号邮箱、用户名或昵称搜索，仅登录后的表主可用；只返回活跃账号的 ID、用户名和昵称，每次最多20名，不返回账号邮箱。开放 API 保持按完整 handle 解析，不提供用户搜索。权限弹窗按“无需登录的访问权限”和“协作者”分组，新开放匿名修改/删除在保存时明确确认，不再追加确认勾选项。
- 建表、表名/字段/授权设置、回收站与日志均面向Agent提供API，不要求先在Console手工建表。管理已有表须表主身份；tables.manage不能让协作者管理别人的表，也不隐含记录读写scope。OpenAPI须逐操作说明授权及副作用，仅对实际支持的写入声明幂等键；开放 API 文档的 Markdown 与 OpenAPI 供独立脚本和外部集成使用。
- 独立连接池、有界队列覆盖认证/数据/管理/维护：先按表 owner 分配总预算，再在 owner 内按表 + 读写 lane 分配子预算；不能通过多个key、匿名或协作者绕过。单表/单 lane 繁忙时返回可区分的503和Retry-After，不能耗尽同owner其他表的槽。v1单服务实例，多副本前需全局协调。无账号容量/表数/行数/总字节配额或低固定RPM。
- 数据库侧筛选排序；查询有复杂度/响应预算，SQL超时实际取消回滚。版本及schema在事务中校验；幂等凭据与写入原子提交、保留24小时。写响应不泄漏不可读数据。
- 业务字段非空 `eq` 使用 JSONB 包含谓词；不含 null 的业务 `in` 用一个内部严格 JSONPath 等值搜索复用 GIN，避免多个独立索引扫描累积成本后退化为全表扫描。路径和值均由校验后的标量进行 JSON 编码并整体参数绑定，不开放用户 JSONPath；禁止宽松数组解包。混合空值继续沿用缺失/显式 null 比较，系统字段保持原类型比较。不承诺任意筛选都命中索引，不得在应用层下载全表代替筛选或放宽 SQL 超时。
- 读取API支持fields投影（省略为全部活动字段，空数组为空values）、filterMode同级all/any（默认all，空条件均不过滤业务记录）、独立精确count与短路exists。共用read scope、表资源、实时ACL及own范围；OR只组合业务条件，不突破表/软删除/归属/游标边界。投影在SQL执行，不是字段级权限；游标绑定显式投影及any模式并兼容默认旧游标。count/exists只接受filters/filterMode、不返回正文、不分页、不承诺跨请求快照或并发去重，受既有公平预算和SQL超时约束；count超安全整数显式拒绝。
- 表主可单独公开今日汇总。固定日期和计数逻辑只读取同表主且公开读的独立目录名称。未知引用合并计数，原始记录、任意筛选和跨日查询仍不开放。撤掉目录公开读、归档依赖字段或删除表时停止读取；整表恢复清除汇总。现有权限更新未传汇总配置时保留。
- 表主可单独公开未删除记录的总数，计数无查询参数，独立于匿名记录读权限，关闭或整表恢复后不可读。发布前检查仅登录入口，使用部署配置标识本机或待验收的 HTTPS 地址，不能把配置为 HTTPS 当作外网已验证。
- 表列表只加载轻量摘要；鉴权后按需加载字段。定义含归档合计最多1MiB、单字段64KiB、活动默认值合计64KiB；JSON请求32层/50000节点。归档必填字段恢复必须重验缺值，JSON表单保持字符串类型，最大合法记录的排序游标必须可继续翻页。
- 表目录和表回收站的 `recordCount` 只批量读取本页 `CloudTableStats` 元数据，禁止逐表 COUNT、扫描记录或后台反复全表刷新；仅有效 read=all 返回数字，其余为 null。独立统计行由触发器与记录新增/删除/恢复同事务维护，普通内容修改不写统计；批量新增按语句合并增量，维护清理不得重复扣减。建表初始化统计行，改变计数的业务事务必须先锁统计行再修改记录，避免批次与单条写入锁顺序反转。历史记录只在迁移中一次回填，不把计数写回业务事务共享锁定的 CloudTable 行。详见 [列表计数设计](../superpowers/specs/2026-11-14-cloud-table-list-counts-design.md)。
- 维护使用有界批次及时间片，有积压时续跑；不能用固定每分钟删除少量日志作为保留期实现。维护定时器随服务销毁，日志/回执清理与表数据清理独立事务。
- 记录、整表、归档字段30天回收，仅表主恢复；整表恢复关闭匿名权限。清理分块执行。操作日志仅固定诊断元数据30天，不含values或凭据。无附件/公式/关联/SQL/实时订阅。
- 记录恢复使用版本条件原子提交，成功回执必须对应实际提交版本；活动表恢复返回NOT_DELETED，不改变匿名权限。系统时间筛选校验有效ISO时区及最多毫秒精度并统一UTC，显式$id排序保持请求位置。NUL和未配对Unicode代理码点（含路径ID）在数据库IO前明确拒绝；缺失字段只读自有属性，不读取原型。执行中的请求在事务提交前再次检查取消状态并回滚，网络失败仍不代表写入必然失败。
- 开放密钥验证与Console登录验证复用既有验证逻辑但显式传入云表事务client，认证查询、会话使用记录和失败审计受专用池及SQL超时约束；认证拒绝的审计先提交再返回401。其他模块的默认认证入口不改变。
- Console权限、字段和表名草稿固定打开时的schemaVersion，不得借后台刷新后的版本覆盖并发修改；记录编辑仅提交变化值，保留未修改空字符串/空值及空字符串默认值。内部选项和系统列标识必须与合法业务key隔离。
- Console结构版本变化后重置记录查询、排序和游标，筛选控件只列当前字段类型支持的操作；选项编辑使用无损JSON保留冒号、空白和换行。Pino请求序列化对云表仅保留方法和固定入口，不含路径参数、query、任意header或body；禁用访问日志不能代替显式错误日志脱敏。

本文件只记录跨入口、跨存储或容易被后续改动破坏的稳定边界。修改某个模块前还必须在 `docs/` 中搜索其设计规格和 ADR。

## 待办事项

- 待办属于当前登录账号，由服务端 PostgreSQL 保存；桌面、iOS 与 AI 共用六条账号 API。客户端只保存内存视图，不得将正文、草稿或离线写入队列持久化到本机。退出或切换账号必须清空视图并使迟到请求失效。
- 标题按 Unicode 码点计数，时间使用带偏移的分钟精度瞬时值；字段缺省表示保留，null 清除可选值。版本比较与幂等收据同事务提交；创建请求键长期随条目保留，删除墓碑保留 90 天。不存在、已删除与非本人目标统一返回不可用。
- 日志只包含请求、事项 ID、版本等元数据，不记录标题、备注、查询内容或完整请求。提醒、通知定位与跨端行为见 [云端待办事项设计](../superpowers/specs/2026-10-11-cloud-todos-design.md)。
- 云端提醒每 30 秒扫描最多 100 项，与完成、删除共享行锁；仅补偿 24 小时内仍待触发的提醒。账号通知、已触发代际与投递 outbox 同事务提交，网络只在提交后投递；重试复用通知 ID，已读、删除或超过原提醒时间 24 小时后停止外部投递。来源 `todo-reminder` 归服务端，桌面发送 API 不得冒充；生产 APNs 网关保持不变。
- outbox 每项投递前复验并续期仍属于本 worker 的有效租约，投递期间每 20 秒续租；租约失效、续租失败或到达 24 小时截止时取消在途请求并停止后续设备投递。批次内的过期判定与失败退避使用实际经过时间，且在数据库等待结束后复验，不能沿用批次开始时刻。APNs 单次连接最多等待 10 秒，超时销毁连接并保留 token，允许 outbox 后续重试。
- 桌面默认未完成，未完成 / 全部共用一张 `Card`；iOS 从主页进入现有导航栈的原生单列列表，四个底栏不变。账号状态、网络请求和导航目标分别由既有认证客户端、Todo store / hooks 和目标处理器持有，界面不能另建持久化或鉴权逻辑。
- 桌面使用列表顶部两行快建。优先级允许 P0、P1、P2、P3 或未设置。数据库迁移把旧 high/medium/low 自动映射为 P0/P1/P2；旧客户端仍可读写 high/medium/low 别名，P3 对旧协议显示为 low。筛选与排序先于服务端分页。按优先级时未完成先按 P0、P1、P2、P3、未设置，再沿用截止时间次序，已完成仍按完成时间倒序。
- HTTP 响应仅向带 `X-Synapse-Todo-Priority: 1` 的客户端返回优先级字段，兼容旧版桌面的严格 DTO 解码；新客户端同时发送 `X-Synapse-Todo-Priority-V2: 1` 以获得 P0–P3。缺少优先级请求头时继续省略该字段。未设置优先级的创建保留旧版幂等哈希。
- 待办图片原图和缩略图走私有 Platform Media `todo-images/`，不占个人云盘配额。读取复验当前账号、待办及图片的绑定，草稿只保存在内存中。临时对象有效期 24 小时，保存待办和绑定图片同事务。移除、软删除待办或硬删除所有者后失去读取权限，后台回收脱离待办的对象，失败保留记录重试。
- `synapse://todos/<id>` 仅以严格单一 ID 只读定位，不接受 query / fragment / 编码分隔符。目标不在第一页时按 ID 读取，已完成切全部；未登录目标等登录，新导航或身份变化取消旧目标。通知先读取本人可见记录并标记已读，再依据服务器来源与目标打开；桌面原生横幅没有新增点击回调。
- 写入失败保留草稿、原版本和重试 UUID；冲突重读后不得自动覆盖或重放。完成撤销使用成功回执版本；恢复不重发已经发送或已经过期的提醒；删除不支持恢复。
- 写入回执只用于确认结果及撤销版本，列表由成功的服务器读取更新；刷新失败保留已有视图，不把旧回执插回已完成、删除或不在当前页的条目。桌面更多菜单与完成控件共用完成／恢复操作。

## 站内信

- 管理员会话可通过后台只读接口查看所有已发送 `MailMessage`，包括平台公告、回复、转发和用户已软删除的历史消息；管理员读取正文与会话必须写入审计日志。该入口只返回发送时地址快照和附件元数据，不展开组织成员、不提供附件下载，也不改变普通用户站内信的读取、已读和删除边界。
- 一封信只在发件人所属的一个团队中投递；To/Cc 可混选具体用户与该团队组织。组织含下级成员，实际收件人在发送事务中按最新成员关系展开并去重，To 优先于 Cc，排除发件人；人数不设 50 人上限。组织失效则拒绝发送。历史信件保存所选地址快照，只展示组织名和单独选取的个人；实际收件记录只用于投递与访问控制。信件正文与每人的已读、删除状态归站内信存储，通知只包含发件人等安全摘要。
- 平台公告是唯一跨团队例外：仅管理员会话可通过 `/api/admin/mail-internal/broadcasts` 发送，发送时固定全站活跃账号，系统发件人显示「Synapse」，收件地址只显示「所有用户」而不泄露名单。每人可独立设已读和软删除，不可回复或转发；同一请求标识必须去重且内容不一致时拒绝。发信与审计在同一事务写入，仍经站内信通知 outbox 提醒。普通用户站内信的团队边界不变。
- 回复与转发在预览和发送时再次校验原信读取权及原团队；回复继承往来，转发开启新往来。不提供回复全部。引用由服务端保存直接来源信的不可变快照；新收件人不会因此得到原信的读取权限。关联往来只列出当前账号仍可见的信件。
- 附件只由非空本机文件直接上传到站内信专属存储，单个最多20MiB、每封最多10个；空文件明确拒绝，不从云盘选择或复制。分享云盘文件时将分享链接放入正文。未被信件占用、且不再被有效预览引用的附件满七天后进入持久删除队列；删除对象失败须保留队列以便重试。新信提醒记录与信件在同一事务写入待投递表；投递失败由定时任务重试，通知的 `sourceKey` 保证重复尝试不会生成第二条提醒。
- AI 发送走 Skill → MCP → 服务端，不唤起写信页面。用户已授权发送，且收件人、内容和附件都明确、没有疑惑或确需用户检查的内容时，检查服务端预览后直接发送；存在歧义、不确定、超出授权范围或用户要求先审阅时，才取得用户明确答复。起草或查看不构成发送授权；回复、转发、内容改动和预览过期后同样按此规则判断，不因生成内容或重新预览本身强制确认。`confirmed: true` 是调用者已核对发送授权与预览、无待解决问题的声明，不能证明用户在对话中确认了对应预览，不得描述为服务端强制验证的用户确认。
- 发布组织收件人功能时，先应用组织关系和地址快照数据库迁移，再发布新版服务端，最后发布桌面与 iOS 客户端。旧版个人收件请求继续由服务端接受。
- 站内信计数、未读筛选、全部已读和按 ID 批量删除均以当前登录用户的可见副本为边界，删除仍为软删除。桌面列表不提供清空整个信箱的入口；服务端和既有 MCP 清空契约保留给显式跨端或自动化调用，不在常规列表工具栏暴露。AI 对信件内容作筛选判断，MCP 不内置“无用信件”规则。
- 桌面信箱侧栏按完整可见历史汇总人员：收件箱按发件人聚合并显示各自未读数，平台公告独立显示 Synapse；已发送按发送时 To/Cc 中明确选择的个人与组织聚合，组织不展开成员，仅没有地址快照的旧信回退到个人投递记录。按账号或组织 ID 去重，按最近相关信件时间倒序、同时间按稳定 key 排序；已读变化不影响顺序。查找人员不受正文搜索、未读或已加载页影响。
- `GET /api/mail-internal/contacts` 与 `app.mail_internal.contact.list` 返回指定信箱的历史人员；`message.list` 的可选 `contactKey` 与正文搜索、未读及可见副本条件在分页前取交集，换筛选必须重置 cursor。选中人员后桌面隐藏全部已读，仍可按明确 ID 批量删除；桌面列表不提供清空信箱入口。删除最后一封保留人员筛选与空态。切换人员清除详情和批选，保留搜索与未读；切换信箱及通知/深链定位清除筛选。窄窗口使用可搜索选择器。MCP 全箱操作始终作用于完整信箱，不自动继承人员条件。
- 人员筛选需要先部署支持 contacts 与 `contactKey` 的服务端，再更新桌面客户端；无需数据库迁移。服务端在筛选列表响应中回传 `contactKey`，桌面拒绝未回传匹配值的响应，避免旧服务端忽略条件后误展示全箱。旧客户端不传该字段时行为不变；iOS 本次不增加人员筛选入口。
- 桌面站内信复制 `synapse://mail-internal/<id>`，通知复制 `synapse:notification:<id>`；前者复用既有站内信路由，后者只是带类型的 MCP 定位 ID，不注册桌面 Deep Link。两类 `get` MCP 工具接收原始 ID 或完整复制标识，必须二选一；服务端仍按当前账号校验读取权，复制标识不构成授权。

## App 能力包

### Connectors

- 内置连接器由静态 `BuiltinConnectorDefinition` 注册，类型差异只通过 `integration.kind` 对应的 Driver 实现；Service、IPC、Renderer 和 Agent Runtime 不得按连接器 ID 增加业务分支。
- MCP Driver 支持无认证的本机 IPv4 回环 Streamable HTTP MCP。启用前必须经过权限与审计，并完成 initialize、initialized、`tools/list` 和必需工具校验；定义、协议版本、超时和用户状态不得混存。
- `app.connectors.state` 的 singleton 保存 MCP 启用标志和探测状态；Portal 的独立 collection 记录按 owner/environment/connector 保存凭据引用与白名单身份摘要。Portal token 仅在 `app.connectors.credentials` 的 encrypted-json 中成对绑定 tenantId；不得使用通用 Secrets 工具可读条目。
- Portal 连接器仅由用户在现有 UI 授权，`portal-session` Driver 在主进程验证真实身份和企业成员关系；state 一次性、五分钟、绑定 SY 登录用户与环境。开关打开不等于已连接；账号切换、断开和重新连接必须使旧结果失效，重启重新验证。网络失败不视为凭据失效；没有自动刷新或 Portal token 吊销承诺。
- Portal Link Test（`portal-headless-test`）与 Portal Link（`portal-headless`）分别连接测试和正式环境，地址来自可信定义，凭据按 owner/environment/connector 隔离。Portal 不进入 Agent 连接器快照；两个纯凭据工具 `app_connectors_portal_link_credential_get`、`app_connectors_portal_link_test_credential_get` 分别固定读取正式、测试连接器，只允许 MCP 来源，并经过 secret.read 权限与审计；不接受环境、账号、地址覆盖，不跨环境回退。返回 Portal API 地址、会话 token、租户和已验证身份摘要；不申请 SY 扩展授权，不调用网络或业务 SDK。内部凭据接口不直接暴露给 Renderer 或通用 HTTP。读取期间账号、连接代次变化时拒绝旧结果。连接器内部 ID、回调、存储键保持兼容，系统 Skill 不包含 Portal 使用指引。授权契约见 `docs/integrations/portal-headless-test.md` 与 `docs/integrations/portal-headless.md`。
- 企业微信连接器、`core.wecom`、内置 `@wecom/cli`、`wecom` MCP domain 和系统 Skill 企业微信目录已退役，不保留旧工具、action 或连接器兼容入口，依赖升级与 Skill 同步不得恢复。旧 `userData/connectors/wecom-mail` 凭据和工作目录，以及 `app.wecom.connection`、`app.connectors.wecom-mail` 状态文件仅保留在磁盘，不注册 namespace、不读取、不迁移或自动删除。通用连接器状态中的旧条目不参与列表或启用结果。系统 Skill 的后续安装/更新不再包含企业微信；不扫描或改写用户已安装副本。打包必须排除旧企业微信编译路径，并拒绝 CLI 和 Skill 残留，包括未列入 ASAR 索引的旧解包 CLI 文件。独立 Webhook 通知与第三方平台防误路由判断不属于此次退役范围。
- 新 Agent 对话仅保存有 Agent contribution 的连接器 ID 快照，运行时再从当前内置定义生成 MCP 与 Skill contribution；之后启停不得改变已有对话。
- 会话启动时连接器 MCP 不可用只记录诊断并降级该工具，不得阻断用户 Prompt 或普通对话。
- 内置 Skill 只保存使用说明，开发和正式包路径由 Agent Runtime 按 `skillPackageId` 统一解析；不得从网络下载 Skill 或让 Skill 建立 MCP 连接。

### Text Extractor

- app id `text-extractor`，namespace `text_extractor`。
- 只读：`app.text_extractor.document.extract` / `app_text_extractor_document_extract` / Workflow `text_extract`。
- 直接保存：`app.text_extractor.document.extract_to_file` / `app_text_extractor_document_extract_to_file`。必须在主进程组合提取与 Text File Writer，正文不得经过 MCP 响应或第二次请求。
- PDF、DOCX、App、MCP、Workflow 复用同一格式中立服务、限制和错误契约。主进程完成权限、审计、安全打开和身份校验；Worker 只接收已验证字节，不重新打开路径。正文、片段和未脱敏完整路径不进入日志/审计。

### Text File Writer

- app id `text-file-writer`，namespace `text_file_writer`，capability `app.text_file_writer.file.write`，tool/node `app_text_file_writer_file_write`，无 Deep Link。
- 所有入口复用能力包 `main/service.ts`：绝对真实目标、默认拒绝覆盖、原子写入、`fs.write.outside-userdata` 权限与审计。
- Writer 不限制扩展名，支持 `utf8/utf16le`；`format` 返回小写末尾扩展名或空字符串。组合调用方仍保留自身扩展名契约：Text Extractor `.txt/.md/.csv`，HTML Generator `.html/.htm`。
- 不设正文长度上限，不记录正文，不在入口复制校验/写入逻辑。

### HTML Generator

- app id `html-generator`，namespace `html_generator`。
- 字符串能力 `app.html_generator.ejs.generate`，文件能力 `app.html_generator.ejs_file.generate`，对应 tool/node 使用下划线形式。
- EJS 模板是受信任可执行配置；Workflow 只允许上游绑定严格 JSON 对象数据，不动态替换模板。
- 所有入口复用单例渲染核心，在一次性 Worker 固定 EJS 版本/options、禁用 include，并执行输入输出限制、超时、终止、调度、`shell.exec` 权限、脱敏错误和审计。
- Worker 不是安全沙箱。生成器不预览、打开、清洗或验证 HTML；文件能力组合 Text File Writer 以 UTF-8 写入绝对 `.html/.htm` 路径。

### File Opener

- app id `file-opener`，namespace `file_opener`，capability `app.file_opener.file.open`，tool/node `app_file_opener_file_open`，Deep Link action `open`。
- 所有入口复用 `FileOpenerService.open()`，参数统一为 `path`；只接受一个已有绝对本地普通文件，拒绝 URL、目录和符号链接。
- 成功只表示操作系统接受请求，不承诺外部应用启动、聚焦或完成加载。

### Terminal

- app id `terminal`，capability 使用 `app.terminal.<subdomain>.<action>`，tool 名严格点转下划线。
- 普通终端会话仍在进程自然退出后清理。自动化内部创建时可延后清理以先保存命令结果；autoClose=false 的活 Shell 交还普通终端管理（后续退出按普通规则清理），命令本身 exit/exec 的结束画面可保留。不得借此新增公开创建参数、MCP 专属终端或跨重启会话恢复。运行记录入口只定位仍存在的精确 session，不自动重建。
- 自动化不生成替代 Shell 的目录/命令展示头，显示原生提示符、输入回显和程序输出，与手动共用启动集成。普通及自动化新终端优先采用最近确认的完整桌面网格；实际 pane 后续 resize 仍走原有尺寸屏障及手机所有权规则。已结束/失败/丢失画面只在本窗口调整显示网格，不调用 PTY resize、不改历史尺寸及版本；首次打开只读快照从头浏览，历史仍受既有保留额度限制。
- 启动/尺寸就绪失败也先保存现有转录与未知命令退出码，再关闭终端；保存失败保留终端（可能仍运行）并明确报告，不重放。日志按 UTF-8 完整字符截断。含 ESC 的命令数据改用原生 quoted-insert，不能让数据中的粘贴结束符改变命令内容；旧 Bash 的 PROMPT_COMMAND 数组保持原生仅执行首项的行为，不混用新版的逐项执行协议。
- 桌面终端的普通网页链接与 OSC 8 超链接均通过既有 Shell bridge 使用系统默认浏览器打开，不创建 Electron 网页窗口；OSC 8 保留打开前确认及 xterm 默认的 HTTP/HTTPS 协议限制，取消不打开，失败显示错误提示。
- 桌面终端的全局主题通过现有 `config.update` 保存到 `core.config` 的 `global.terminalTheme`，未配置或无效值使用当前默认配色。外观页用草稿实时预览，取消／放弃恢复已保存主题；保存后由 EventBus 的 `system` 域 `config.terminal-theme.changed` 事件同步所有桌面窗口。预览组件仅绘制本地样例，不创建 PTY。切换主题不得重建会话、写入终端或触发网格 resize。手机端配色与帧协议不受影响。
- 分屏顶栏与底部命令条的背景以当前终端主题的 background 为基底叠加 5% 黑色，普通文字和图标复用 foreground；语音与待执行条共享相同局部 token，随主题草稿预览、保存、取消和跨窗口同步更新，不改变应用侧栏、Dock 或弹层的主题。
- 分层叫法固定为：应用是「终端」，文件夹是「终端分组」，文件夹下那一行是「终端标签」（代码里的 workspace），标签内部可分成最多 8 个「分屏」，每个分屏里的那一个才叫「终端会话」（代码里的 session，也就是 `sessionId` 寻址的对象）。界面文案与文档一律按这套叫法，不得再把标签叫成「终端」或把会话叫成「对话」。代码标识符（`TerminalGroup` / `TerminalWorkspace` / `TerminalPaneLeaf` / `TerminalSession`）保持不变。
- UI、IPC、MCP 复用 `desktop/app-capabilities/terminal/main/service.ts` 的分组、活动会话、命令、有界输出和不可变 `sessionId`。
- Terminal 原始输出同时受单会话 10 MiB、16,384 个块与全局 256 MiB 额度约束；块数包含空输出，保留现有序号、累计丢失及 gap 语义。全局淘汰只读队首，不复制历史。结构操作只提交元数据和未保存的运行时增量，不生成所有会话画面；清理即将删除的会话不得生成无用检查点。
- 桌面 Terminal 按最近使用缓存最多 2 个标签且合计最多 8 个分屏投影，当前标签始终保留；逐出仅释放 xterm、WebGL、监听和帧任务，重新访问从核心快照恢复，不停止会话。隐藏窗口/标签停止绘制和输出订阅；可见会话报告必须先于快照附着。私有输出 IPC 仅发送给订阅窗口，每批最多 64 KiB/64 块、16ms 定时冲刷，保留独立 seq 并在 resize 屏障前冲刷。单块超预算发送无正文重附着信号，不能截断 ANSI 后当成完整画面。
- 单分屏待绘制队列最多 512 KiB/256 块，待应用尺寸屏障最多 64 个，超限合并为一次核心快照重附着；核心解析队列（含在途写入/resize）最多 1 MiB/256 任务，在 512 KiB 或 128 任务时暂停原生读取，降到 128 KiB 且 32 任务以下后恢复。原始输出保留额度触顶仍滚动读取；解析背压不是存储额度限流。背压不可用或硬预算被突破时继续 raw 保留并明确返回 `emulator_queue_overflow` 降级，不再声称核心画面完整，不自动关闭/重启终端。
- Terminal 内部资源诊断仅聚合 raw 字节/块、解析 pending/peak/耗时/背压、尚未持久化字节与失败、主进程采样定时器延迟。单个 5 秒采样器只在存在会话时运行，压力日志至少间隔 30 秒，不记录输入/输出正文；渲染投影重附着日志同样限频。不得把这些跨会话计数添加到公开 MCP diagnostics；既有权限与 49 个 MCP 工具数量不变。
- Agent 档案只在所属 Terminal session 存活期间常驻内存；Agent 进程退出但终端仍在时继续提供 ended 投影。终端注销后移除活动档案，真实历史留在现有数据库且启动不全量加载；从未启动 Agent 的 launching 占位档案不写成历史。
- 终端输入及其注意状态、租约失效只通过已有 runtime 增量队列合并保存对应会话，不得在逐键路径触发全会话画面序列化或历史输出全量扫描；输入 revision、租约接管与状态事件仍同步生效，操作收据、幂等结果和结构变更保持完整持久化。
- UI 中一个侧边栏标签对应一个持久化 workspace；workspace 使用递归二叉布局树组织 pane，每个叶子 pane 独占一个 session。分屏不增加侧边栏行；拖动 pane 顶栏只能投放到另一 pane 的四个边缘并重组布局树，不合并 session、也不在 pane 内新增标签层。关闭侧边栏标签必须删除整个 workspace、全部叶子 session 及其数据；关闭单个 pane 只删除对应 session，最后一个 pane 等同关闭 workspace。
- session 进入 `ended`、`failed` 或 `lost` 后必须立即移除对应 pane，并删除会话标识、输出、检查点、操作和短期幂等数据；最后一个 pane 移除后 workspace 不得继续出现在侧边栏。终止态仅可用于唤醒已在等待的观察请求，之后按原 `sessionId` 查询必须返回 `not_found`。
- Synapse 退出时必须终止并销毁所有 Terminal session，只保留全局设置、分组、快捷命令和工具栏操作。启动时必须清理任何旧版或异常遗留的 session/workspace 及关联数据，不恢复 PTY，不将旧记录转成 `lost`，不重放生命周期操作。
- workspace 与 pane 是 UI/IPC 聚合。MCP 按不可变 `sessionId` 管理底层会话，并把标签（workspace）补成可寻址对象：只读的 `workspace.list` / `workspace.get`（各标签持有的 `sessionIds`，按布局先序给出读序），以及写入的 `workspace_pane.create` / `workspace.rename` / `workspace.delete`。此外 `session.list` / `session_summary.get` / `session_state.get` / `.list` 各带一个只读 `workspaceId` 报出会话归属。
- 标签寻址不引入第二套标识：pane 与 session 是 1:1，要切哪一格就用它承载的 `sessionId` 指明，`workspace_pane.create` 负责按当前布局把它解析成 pane。布局树与 pane id 一律不出现在任何请求或返回值里——调用方只能请求这三类改变，不能假定或直接改写 Renderer 的布局结构。
- `workspace.delete` 只走正常终止：它不提供 `force`，也不替调用方补一个（ADR 0049），会话仍在停止中时如实报告剩余项而不是等待。标签级写入与手机持格（ADR 0219）的关系同会话级：被手机持格的那个会话所在标签不得由 MCP 写入。
- pane 顶栏最大化只属于 Renderer 临时视图状态：沿目标 pane 的布局祖先路径将每个兄弟分支固定为 100px，进入前记录当前实时布局；切换到其它 pane、切换 workspace 或修改布局时必须还原。最大化状态和临时比例不得持久化，也不得新增 IPC/MCP 能力。
- pane 顶栏平分操作以目标 pane 的直接父级方向为准，向上合并连续同方向 split，并将该组中的并列区段等宽或等高分配；正交方向子树视为一个区段且保持内部比例。平分结果必须作为一次原子 workspace 布局修订持久化；最大化期间触发时先退出最大化。该操作只属于 UI IPC，不新增 MCP 工具。
- 分屏快捷键固定为：macOS `Cmd+D` 向右、`Cmd+Shift+D` 向下、`Option+Cmd+方向键` 切换、`Cmd+Shift+W` 关闭当前 pane、`Cmd+R` 重命名当前会话；Windows `Alt+Shift++` 向右、`Alt+Shift+-` 向下、`Alt+方向键` 切换、`Ctrl+Shift+W` 关闭当前 pane、`Ctrl+Shift+R` 重命名当前会话（`Ctrl+R` 归命令行的历史搜索）。`Cmd+W` 保持 macOS 标准窗口关闭语义，由应用菜单的 `close` role 负责；`Cmd+R` 可用是因为应用菜单里没有「重新加载」：整页重载会丢掉未持久化的活动应用，界面回落成默认应用。
- Terminal 粘贴必须保持文本优先；仅图片剪贴板通过 UI 私有 IPC 转为用户数据目录下的私有临时 PNG，再把 shell 转义后的路径交给 PTY。单张 PNG 上限 10 MB，超过 24 小时的同类临时文件在后续图片粘贴时清理；该链路不得注册 MCP 工具。
- Terminal pane 文件树允许按系统平台使用 `Cmd/Ctrl` 切换选择、`Shift` 连续选择，并把全部选中路径拖入当前 session；路径必须由文件树 scope 在主进程解析，按现有终端路径规则转义后写入，不得伪造成外部文件或新增 MCP 工具。
- Terminal pane 的 Git 状态与同步始终按该 session 的实时工作目录执行，不能借用「代码仓库」登记信息；状态只给界面分支、未提交文件数与增删行数及上游差异，同步沿用现有 Terminal Git 的快进规则，不在界面实现另一套 Git 命令。
- Terminal 底部内置快捷命令由代码定义且只读；用户快捷命令是独立的应用级数据，只允许名称、单行输入内容和是否回车，通过 UI 私有 IPC 管理并加密存入 `app.terminal.toolbar-actions`。两者不得混存，也不得注册 MCP 工具。
- 启动设置只属于 Terminal：全局入口位于 Terminal Header，分组和快捷命令入口位于对应对象；不得在系统设置中增加重复入口。解析顺序固定为安全系统环境、Synapse 内置、全局、分组、快捷命令、一次性覆盖，配置变化只影响新 PTY。
- Terminal 启动时会为 `zsh` / `bash` / `fish` 注入一段 shell 集成，让 shell 每次画提示符前上报当前目录（OSC 7），**这部分不受任何开关门控**；只影响新 PTY，用户自己的启动文件照旧被 source。Claude Code 原生通知的会话级 PATH shim 与官方 Hook 仍是默认关闭的设置，启用后才注入；用户别名或函数最终按 PATH 调用 `claude` 时必须继续生效，`codex` 不再注入 Hook 或通知，旧 Codex shim 启动时清理。Synapse 自己拉起的 Claude Code（新建对话、项目分组按住 ⌘ 点击、手机端）走的是内置 runtime 的绝对路径，不经 PATH shim，改由启动器把**同一份** hooks 写进它自己生成的 settings；两条路写出的 hooks 必须逐字一致，也同受总闸门控，拿不到通知服务时按不带 hooks 启动、不得因此起不来。该设置有两颗开关：总闸 `enabled` 是注入边界，`notify` 只决定弹不弹系统通知 —— 关掉后者时注入、会话档案与等待输入标记一律不变，注入边界不随它移动；拆分前落盘的记录按 `notify: true` 升级，与「开关打开就会弹」的既有行为一致。绝对路径、远程 Shell、主动重置 PATH 或 `SYNAPSE_AGENT_NOTIFICATIONS_DISABLED=1` 不承诺接入 shell 集成，这些情况由按需探测 PTY 前台进程 cwd 的兜底接住。
- Claude Code Hook 只能向随机会话 token 保护的 loopback 端口上报有限事件元数据与 `background_tasks` / `session_crons` 的数量，不得上报任务命令、描述、提示词、回答、终端输出或工具参数。只有两组字段都存在且为空时，`Stop` 才可通知“本轮回复结束”；任一非空时档案仍为工作中且抑制 `idle_prompt`，字段缺失时不推断结束。OSC 9/99/777 不再作为 Agent 通知兜底，因为它们无法识别 Agent 和后台任务。通知只显示 Agent 名、session 标题和状态；当前精确 session 聚焦时抑制，子 Agent 完成不得触发。同一批 Hook 事件同时驱动会话 `attention`：只在等待用户输入时写入 `waiting` 及 `approval` / `agent_question` 等 kind，用户提交提示、工具继续、中断、会话结束或用户在终端里手动输入后必须回到 `not_waiting`；该状态只含状态、kind、原因、置信度与水位，不得携带提示词、输出或工具参数。
- Agent 会话档案（`app.terminal.agent-sessions`）的读出口只有一份白名单投影：`state` / `agentKind` / `version` / `lastActivityAt` / `stateChangedAt`，由通知服务自己投影，原始档案类型不越过服务边界，好让泄露在类型层面就写不出来。`transcriptPath` 是指向用户整段对话的指针（提示词、回答、工具调用与被读进上下文的文件内容），交给外部等于把对话内容外包一次查询；`pid` 与 agent 自己的会话 id 是宿主进程细节。三者一律不出进程，审计与日志同样不记。投影块缺席（这里从来没有 agent）与 `state: "ended"`（跑过、已退出）是两件不同的事，不得合并；判变化用 `version`，不得把该块接进 `stateRevision` 或 observe 的唤醒条件。
- 可点击 Claude Code 通知由 Terminal 业务模块拥有，不得改造成 System Notifier 回调。账号消息中心只收纳安全的 session 标识、标题和状态，不保存提示词、输出或工具参数；终端业务仍决定是否需要操作。精确 session 位于当前焦点时抑制本机原生横幅。点击必须复用不可变 `sessionId` 的 System App 打开请求定位具体 workspace/pane。
- 终端字符宽度表以 Claude Code 的宽度库口径（`Bun.stringWidth`，等同 `string-width` / `emoji-regex`：`Emoji` 属性码点算 2 格）为准，渲染端与主进程 headless 仿真器必须共用同一张表；改装宽度表必须同时保证 MCP 读屏与序列化恢复的换行与渲染端一致。
- `TERM_PROGRAM=Synapse` 与 `TERM_PROGRAM_VERSION` 是受保护宿主身份。环境变量明文只进入加密 body；结构化元数据和 MCP 只能记录键、`set/unset`、来源及 revision。
- 终端会话定位是会话级纯导航，只接受不可变 `sessionId`，并复用仅含 `sessionId` 的 System App 打开请求定位 workspace/pane；会话不跨重启（ADR 0215），因此不提供任何 Deep Link，也不得扩展为命令执行或输出读取；标签级寻址由独立的 `workspace.*` 能力承担，不由这个导航入口派生。复制入口属于分屏：pane 顶栏右侧按钮组有一颗「复制引用」，整条顶栏的右键菜单（以及顶部标签菜单）里也有同一项；顶栏标题上右键不弹菜单——那条同时是拖动分屏的把手，菜单会跟拖拽抢同一个手势——双击标题重命名保持不变。产出的是五行纯文本 `key=value`：`workspace_id` 寻址它所在的标签（`workspace.*` 接受），`session_id` 寻址那个会话，两者的 `_title` 是给人认出「这是哪一格」用的（一个标签里分屏出来的几个会话，光看 id 谁也不知道读的是谁），`session_ref` 是由 `sessionId` 派生的本机短校验引用、不可反查、不被任何工具接受。复制入口的文案必须说明该引用只在本机本次运行期间有效。
- 手机端的 Git 操作只接受**枚举动作**（`status` / `branches` / `checkout` / `createBranch` / `commit` / `push` / `sync` / `merge`），不接受任意命令字符串，分支名与提交信息各走各的字段，因此不构成下一条所禁止的通用 `shell.exec` 旁路。命令在电脑后台按终端当前目录执行，**一个字都不写进终端**（终端前台可能是 Agent 的全屏界面），也**不接「代码仓库」注册表**：不调用 `app.git.repositories.add_local`、不产生 `repositories.json` 条目、不要求用户先添加仓库，复用 `git-client` 的只有命令封装与解析器（它们本来就只吃路径）。丢弃改动走 `checkout -f` 的语义，**不加 `clean`**，未跟踪的新文件必须留着；合并冲突一律在电脑侧自动 `merge --abort` 回退并回一段可复制的文本，手机端不得出现「继续合并」「标记已解决」「重试」这类入口；同步走快进式，永不为它写冲突处理。该链路不得注册 MCP capability/tool、System App、Dock、Workflow Node、Automation Action 或 Deep Link。
- 手机端复制引用分两种只读 intent（均走 `terminal.state.read` 权限与审计）：`sessionReference` 按具体会话，`workspaceReference` 按标签及可选的手机当前/最近查看会话，未选过时由电脑取标签布局首格。电脑校验会话仍属该标签，复用 PC 格式化函数生成五行文本，返回 `workspaceId`、`sessionId` 与 `referenceText`；手机只复制原文。标签标题与分屏会话行有各自系统长按菜单，终端更多菜单按目标区分两项。最近选择是手机本次运行的视图状态，移出/关闭分屏时清理，切换电脑时清空。复制不 attach、不取租约、不读输出、不改变 PTY；失败和过期结果不改剪贴板。无新增 IPC、MCP capability/tool 或 Deep Link，引用仍仅在目标电脑本次运行有效。设计见 `docs/superpowers/specs/2026-10-01-mobile-terminal-session-reference-design.md`。
- 不得新增通用 `shell.exec`、MCP 专属终端、静默输入抢占、隐式停止删除或自动强杀旁路。
- 终端标签（workspace）的置顶只通过 UI 私有 IPC 写入 workspace 记录既有字段：置顶只改变同分组内的排序，不得影响会话生命周期、布局或启动设置。它只活到本次运行结束——会话与 workspace 不跨重启（ADR 0215），刷新后的 workspace 是一张新面孔，因此不得承诺保留，也不得为此引入跨重启的 workspace 身份。侧栏标签列表与顶部标签不显示运行、停止、结束、失联、失败或等待输入等会话状态指示器，也不得引入由原始输出事件推断的未读标记；置顶图钉与关闭操作保留。会话生命周期与 attention 状态仍供通知和自动化使用，不因移除列表指示器而改变。
- 生命周期、注意三态、写入租约、输入/尺寸修订和输出水位相互正交。loopback MCP 不要求 Terminal 专属 token，但传输层必须提供稳定 `clientId` 与 `controllerInstanceId` 约束租约、幂等、配额和审计。
- 尺寸归属是独立于写入租约的运行时维度：只有手机自己的 resize 主张它，任何其它 resize（桌面 fit、自动化 resize、创建初始尺寸）都释放它，因此不需要额外的释放调用。归属变化即使格子数没变也必须广播，且不推进 `sizeRevision`。手机 detach 或超过更短的归属空闲阈值即释放；应用重启不恢复归属。同一会话只能有一个归属方，多端并发后写者胜，不做仲裁。完整规格见 `docs/adr/0216-coordinate-terminal-size-ownership-separately-from-leases.md`。
- 手机终端有两种显示模式，属于手机端的呈现选择：优先移动端（手机上报自己的格数，PTY 随之重排，手机 1:1 渲染）与优先还原（PTY 不变，手机按桌面网格整帧缩放，可双指放大）。桌面端在归属为手机时抑制自身 fit，该会话同时整块锁住：内容区、键盘输入、拖入路径、pane 顶栏的文件夹/平分/最大化/关闭按钮、以及底部命令条（含麦克风）全部不可用（只读的「复制引用」与「复制全文」不在其列，它们不改动任何东西），pane 内容区显示「正在被 X 使用」与「转移到电脑」按钮，pane 顶栏不盖蒙层但整体惰性。锁只针对该会话，同 workspace 的其它 pane、会话列表和应用顶栏不受影响。释放按钮只走 UI 私有 IPC，不新增 MCP 工具，也不改变 `app.terminal.session.resize` 的自动化契约。完整规格见 `docs/adr/0219-lock-the-terminal-while-a-phone-holds-the-grid.md`。
- 手机显示密度是设备级偏好，三档存「一个字符格子的宽×高」而不是行列数——行列数由单位尺寸与可用面积推导，所以换机型、换方向时观感密度不变。会话级覆盖只影响该会话且不落盘。密度属于手机设置，不在桌面设置中重复入口。
- 手机端不得从终端画面收集链接或推断其边界：终端程序自行插入的换行没有可靠的边界信息，「凑出来」的完整地址可能只对了一半。链接只以结构化字段到达手机——账号通知可携带一条可选 `https` `url`，手机按该字段打开，不猜测、不补全、不呈现候选。
- 手机端应用内反馈的落点是固定的，不得为同一类消息再开第二条通道：没有归属地且转瞬即逝的确认走底部通知条（`NoticeBar`）；有归属地的失败走引发它的位置——登录失败在表单内、终端操作失败在输入栏上方的常驻行（`TerminalMessageList`）、连接状态在设备行与空状态里。判断依据是该消息「有没有一个屏幕位置本来就在说这件事」。
- 手机端不得为「应用自己发的请求」报错。连接时自动发出的 `sync`、为保持所属终端的重新 `attach`、重申尺寸归属的 `resize` 都不是用户发起的，没有待答的用户操作，也没有哪一块屏幕以「这个请求失败了」为主题——列表与设备行描述的是随后的状态。这些结果只记日志（`quietIntents`），用户没做任何操作就弹一条失败提示，是让应用看起来在随机出错。
- 手机端不得自己编造失败原因：能显示的是桌面端给出的、指名了原因的那句话；桌面端给不出原因时也只说「哪个操作没有完成」，不得回落到一句适用于所有失败的通用文案。桌面端 `describeError` 只做翻译与说明操作，不得再用单一兜底句替代终端错误码自带的含义。
- 手机端通知条与连接状态都不得遮挡返回按钮、标题、输入栏或标签栏。终端页必须用不参与布局的 overlay 而不是 safe area inset：inset 会改变可见行数，而行数上报给桌面会触发 PTY 重排，一条 1 秒的提示会让远端重排两次。
- 手机端提示不使用 `Theme.attention`。按 `Theme` 自己的契约，那个颜色只表示「需要人」，成功与信息类提示用它会让用户以为出了错。
- 手机端连接状态由 `Connectivity` 一处派发。「连不上服务器」与「没有电脑在线」是两个不同的问题、需要用户做两件不同的事，不得合并成同一句话，也不得在 socket 断开时声称电脑离线——此时的电脑列表要么没取到、要么是断线前的旧值。**「正在看的那台电脑不在线」是第三种，同样不得与「没有电脑在线」合并**：前者要用户在屏上换一台，后者要用户去开一台机器；只有账号下确实还有别的电脑在线时才是前者，一台都没有时仍是后者。
- 手机停在哪台电脑上由用户决定并记住，**不得自动换台**。同一个账号可以有多台电脑在线，手机同一时刻只看其中一台；选中的那台掉线时保留选择、清掉它的会话列表、把屏幕说清，由用户从设备行（或设置页同一份列表）换台。`onlineDesktops.first` 一类的兜底只在「用户从未选过」时成立。切换必须对被离开的那台下发 `detach`（它代持着手机在这些终端上的写租约），且这些自发的意图不得弹失败提示。电脑列表的显示名走 `GET /api/mobile/desktops`；`mobile.presence` 只带 id 是既有事实（它广播给账号下所有手机且 payload 有字节预算），不得为显示名扩它。
- 手机端按会话 id 保存的客户端状态都只对签发它的那台电脑成立。切换电脑时必须清掉一切「按下一次解析到的当前电脑」重新生效的东西（待重放写入、待答 attach、待答 history、尺寸主张等），否则会打到一台没听说过这个终端的电脑上。给电脑传的文件同理：附件在创建时记下目标电脑，只投递给那一台。
- 手机端终端文件接力的待清理云端副本按账号隔离。退出登录时取消上传并清掉本地接力队列，在凭据失效前尝试删除尚未交付的云端副本；删除失败的新记录只在原账号重新登录后重试。旧版无账号归属的记录仍可尝试清理，服务端按文件所有者校验，不能跨账号删除。
- 手机端不处理 `mobile.detached`：服务端只把它发给桌面（只有桌面知道该释放哪些写租约），没有回传手机的通路。客户端不得再为它接回调。
- 手机工作区文件使用独立 `workspaceFiles` 只读 scope 服务，文件结果不得进入旧 executor 的通用结果缓存或触发常驻 Git 摘要。scope 绑定可信 account/desktop/mobile/session；Git 只通过严格隔离的低层命令适配器读取，不能复用写临时 index/对象的高层 diff。引用只插入手机草稿，不写 PTY；正文不进入 summary、云盘、数据库或日志。资源、取消、版本与权限边界见 `2026-10-03-mobile-workspace-files-and-changes-spec.md`。
- 手机Git内置转换只读取精确授权的桌面标准global/local配置，普通Git命令继续禁global/system隐式加载；配置路径不由手机提供，不跟随include或执行扩展。不能安全确定且会影响比较的系统语义返回受限，不以猜测规则产生差异；不得扩为全盘读权限。
- 手机端诊断日志是**纯本地产物**：落在 `Library/Caches/SynapseLogs/`，不进 Documents（那会跟着 iCloud 备份离开设备），不自动上传，不进 `ui.tracking` 遥测通道，也不与桌面日志通道合并。它唯一的出口是用户在「我的」→「诊断日志」里主动导出，走系统分享。终端正文默认**不记**，用户可以在「我的」→「诊断日志」里单独打开「记录终端屏幕内容」（默认开，见下）：打开后每秒至多记一条屏幕内容与发给电脑的命令，三重限长（12 行 × 每行 256 B × 总 2 KiB）并先跑脱敏，导出时二次确认并在包里写明本次是否包含。真实会话/电脑/项目 id 一律换成进程内的本地别名（`s1`/`d1`/`p1`，映射表不落盘、退出登录即清）；改用哈希或改为可跨文件对照的稳定标识都属于改变这条边界。完整规格见 `docs/adr/0220-keep-mobile-diagnostic-logs-on-device-and-de-identify-ids.md`。
- 结构元数据使用已注册 `app.terminal.*` DataRepository；原始输出/检查点只进入专属有界加密块存储，安全存储不可用时不得回退明文。
- 普通备份排除输出、检查点、命令正文、用户快捷命令正文、活动租约、删除意图和短期幂等记录；恢复时必须丢弃所有 Terminal session/workspace 和关联操作，不得重建 PTY 或重投生命周期操作。

### Notifier

- 账号消息中心的存储、投递、保留期和隐私边界见 `docs/superpowers/specs/2026-09-23-account-notification-center-design.md`。业务模块只提供安全摘要与目标 ID，消息中心负责历史与跨端状态。
- 账号通知的 MCP 只管理当前登录用户已有的通知，复用列表、详情、精确未读数、标记已读与软删除接口；待处理通知被删除不解除终端的待处理状态。发送新通知仍由 System Notifier 承担。
- 通知列表的可选 `source` 与 `all` / `unread` / `pending` 状态筛选取交集，服务端先筛选再分页，改变条件重置游标。来源分类只读既有 `source`；`terminal-attention` 解除待处理后仍保留该分类，`pending` 另要求 `resolvedAt` 为空，搭配其他来源返回空列表。来源筛选不改变当前账号的精确未读数、全部已读、清空全部或忽略全部待处理的范围。
- System Notifier 是「通知用户」的能力，一次触发只有一个动作：把消息写进账号消息中心（桌面端走 `POST /api/notifications/desktop`，它只吃桌面登录态与桌面自有 source，`/internal` 只为已发布构建保留），由服务端投递给该账号所有在线桌面（含发起的那台）与手机。它同时拥有这台电脑的原生呈现，是账号消息构造 Electron `Notification` 的唯一位置：实时连接不得自己 new，只把收到的标题与正文交给它。设置里 `sendEnabled` 是发送总闸，`localEnabled` / `silent` 描述本机呈现，两组互不门控；发不出去就什么都不发生，不得为未登录或离线补一条本机通知，但每一次没发出去都要留下固定诊断（`notification_sync`），否则「AI 说通知了我却没收到」无从查起。消息走桌面登录态，不得改用用户的开放 API 密钥，也不得为其新增开放接口。
- 可选单图只对桌面 MCP 触发开放：`imagePath` 由桌面读取并上传，服务端保存单张私有图片并随通知 90 天保留期清理；删除单条通知或清空通知会在软删除的同时删除对象与图片行，不留孤儿对象。开放 API 三个发送形状继续拒绝图片字段。
- System Notifier 的完整权威规格是 `docs/superpowers/specs/2026-07-23-system-notifier-v1-design.md`。修改前必须完整阅读，不得以本摘要代替。

## 用户自定义网页应用

- 自定义应用是账号级动态网页应用，不是 System App；它不注册 MCP capability/tool、Workflow Node、Automation Action 或 Deep Link，也不进入移动端。
- 应用定义、图标、删除墓碑、完整 Dock 布局和打开方式以服务端账号数据为准。`openMode` 为 `iframe` 时只在主窗口内嵌；为 `window` 时只能在专用窗口运行；缺失该字段的旧数据按 `window` 处理。
- `window` 模式共用本机 `persist:synapse-custom-web` session，网页 Cookie、缓存和登录状态不进入 DataRepository、云端或备份。`WebContentsView` 只用于该模式；renderer 负责顶栏和视口占位，不做原生视图遮挡协调。
- 独立自定义应用窗口是专用网页窗口，不参与主窗口的 Native Surface occlusion；工具栏纯图标操作只保留 aria-label，不渲染文字 Tooltip，避免隐藏、重排原生网页视图或闪白。
- `iframe` 模式尽量开启兼容能力：跨源页面可使用 `allow-same-origin`、表单、脚本、模态框和存储访问等 sandbox 能力，并委托自动播放、全屏、画中画、剪贴板写入、Web Share、WebAuthn 和 Storage Access 等 Permissions Policy；摄像头、麦克风、定位、屏幕捕获、剪贴板读取和设备权限继续拒绝。主进程必须阻止任何子框架导航到 Synapse renderer 自身 origin；与 renderer 同源的起始 URL 不得获得 `allow-same-origin`。父页面不读取 iframe 的 URL、DOM 或导航历史。
- 网站嵌入策略、登录、弹窗、下载和跨站 Cookie 限制必须在创建选项中提前说明。`X-Frame-Options`、CSP `frame-ancestors` 和站点主动 frame-busting 不得绕过，应引导用户改用独立窗口。
- 上述第三方嵌入限制只适用于目标网站。Synapse 自有 Web 页面，包括普通控制台、管理后台、文档分享、单 HTML 分享、兼容 reader、Drive Sites 和桌面更新页，不设置 `X-Frame-Options` 或 CSP `frame-ancestors`，允许任意来源通过 iframe 加载；鉴权、业务权限、CSP 资源限制和页面 sandbox 保持不变。
- 应用与 Dock 配置断线只读；远端删除、非法孤儿 ID、认证失效和旧服务端都不得抛未处理异常。删除优先于旧设备修改，墓碑防止已删除应用被重放创建。
- Dock 布局按同账号跨设备同步，首次登录只从旧本机 `core.config` 初始化一次；旧字段保作回退，新 Dock 编辑路径不得继续写入。

## MCP

- 系统设置的 MCP 分类是全局 MCP Server 状态、URL 和外部客户端注册信息的唯一 UI 入口；MCP 不注册为 System App，Database 不得重复承载该视图。
- Renderer 只通过顶层 `window.synapse.mcp` bridge 访问 MCP 专属 IPC；不得在 `database` bridge 中恢复兼容别名。
- MCP 设置分类只管理产品入口与客户端注册，不新增 MCP capability/tool，也不改变 loopback HTTP transport、端口、自动注册、ActionRouter 或运行生命周期。底层服务继续聚合全部已注册 capability domain。

## Console 用户 API 秘钥

- 用户 API 秘钥只通过受登录保护的 `/api/console/api-keys` 管理；创建响应只展示一次完整秘钥，数据库只保存 SHA-256 摘要和可识别前缀，列表不得返回摘要或明文。
- `notification.send` 是独立于 Drive 下载的权限，只允许通过 `/api/open/v1/notifications` 的三种请求形状向密钥所属账号发消息：`POST /notifications`（密钥在请求体 `key`）、`POST /notifications/{key}`（密钥在路径段，消息在 JSON 或表单请求体）、`GET /notifications/{key}/{title}/{body}`（密钥和标题正文都在路径段）。密钥随请求携带，三种形状都不接受 `Authorization` 头，也不读取 cookie。
- 三种形状共用同一份消息校验：标题 1–64 字符、正文 1–512 字符、分组 1–64 字符、`url` 仅 HTTPS 且不超过 2048 字符、`level` 只认 `active`/`passive`/`timeSensitive`，以及可选的 `copyOnTap`（传法与例外见下）。请求体 `.strict()`，出现未列出的字段返回 400；密钥格式与权限校验在 guard 里完成，401 与 403 先于 400 返回。
- 三种形状共用一个限流桶，每分钟 60 次。`ThrottlerGuard` 默认把 handler 名算进键里，会让三个路由各占一份额度，因此这三个路由显式传入去掉 handler 名的 `generateKey`；新增第四种形状时必须沿用同一个 `notificationThrottle`。
- 路径式只接受 `GET`。`@Get` 注册的路由会被 Express 用来处理 `HEAD`，而链接预览、爬虫和邮件安全网关正是用 `HEAD` 探测地址，所以这条形状显式拒绝 `HEAD` 并返回 405，避免探测动作真的发出一条推送。`server/nginx.conf` 的对应 location 保持原样放行，方法判断只在应用层做一处。
- 密钥和消息内容都不得进入访问日志，这需要两处同时生效：应用侧 `app.module.ts` 的 `autoLogging` 跳过该前缀，`server/nginx.conf` 对应 location 设置 `access_log off`。只改一处等于把密钥和正文写进磁盘。`deploy-config.spec.ts` 会锁住这两处。
- 访问日志之外还有兜底：`common/audit-error.ts` 的脱敏必须认得出 Synapse 密钥本身，因为路径式把密钥放进 URL 段，它会出现在 `req.url`、堆栈和错误消息里，且那个位置不符合 `Bearer …`、`key=…` 或带 scheme 的 URL 任何一种既有模式。密钥字符集复用 `api-key-token.ts` 的同一定义（`apiKeySecretInlinePatternSource`），`audit-error.spec.ts` 用真实生成的密钥做回归，格式一变就会失败。
- 该接口 2026-10-15 起支持「点按复制正文」这一项复制能力：两个请求体形状接受可选 `copyOnTap: boolean`，路径式用 `?copyOnTap=1`（只认字面量 `1`，缺省或任何其它值按关处理且不报错）。**这个开关只在 JSON 请求体里能表达**：表单编码下所有值都是字符串（`express.urlencoded` 在 `registerHttpBodyParsers` 里全局注册，两条 POST 都经它解析），`z.boolean()` 会因此 400 掉整条通知，所以 `application/x-www-form-urlencoded` 发不出这个开关——这是本轮有意留下的边界，仓库既有姿态就是严格布尔，不为它放宽类型校验。
- 除上面这一项外，该接口仍不支持图片、铃声、重要警告、持续响铃、自动复制、复制标题、复制到指定位置、推送加密、自定义 TTL、多服务器、逗号分隔的多密钥和通知更新。
- 查询、创建、重命名、权限更新和撤销必须绑定当前 `userId`；撤销保留记录并使其失效，审计不得包含完整秘钥、摘要或可还原材料。
- 密钥创建时必须显式选择非空开放 API scopes；已有未撤销密钥可以原地重命名、增删或清空 scopes，但不得通过该接口轮换密钥。首个 canonical scope `drive.public_link.download` 仅授权 `/api/open/v1/drive/public-links/downloads`，不能访问 Console、内部 Drive 或其它业务 API。旧 `drive.share_link.download` 与 `/api/open/v1/drive/share-links/downloads` 只作为已发布集成的兼容入口，不再用于新密钥或新文档。
- `drive.public_link.message.create` 只授权 `POST /api/open/v1/drive/public-links/messages` 新建 Markdown 文末留言，密钥所属用户是作者，不附带读取、下载、编辑或删除权限。`url` 与公开 `shareId` 至少传一个；都传时分别解析并核对分享与最终文件，不得忽略冲突字段。`shareId` 单独定位分享根目标，文件夹分享中的文章须使用具体文件链接。分享链接解析只接受根目标、`items/<itemId>` 以及可选的 `reader` / `render` / `download` 后缀；缺失目标、空路径段、点路径（含编码形式）、反斜杠和未知后缀必须在 URL 归一化前后拒绝，不能回退到根目标。query 和 fragment 不参与路径校验。留言接口将无效路径映射为 `422 UNSUPPORTED_LINK`。留言去重键的运行时校验与机器契约复用同一 schema。复用 Drive 分享访问和留言服务，不允许密钥进入内部 Drive 或 Console 接口。
- 开放 API 使用独立 `OpenApiKeyGuard`；临时下载地址使用十分钟数据库 grant 和仅存摘要的 bearer token。创建下载地址的请求体只接收完整分享 URL，受密码保护时密码保留在 URL query 中。grant 固定 POST 时的不可变文件版本或 Site deployment，源分享/API key/当前 scope/用户失效会阻止新的下载。
- `/api/open/openapi.json` 是开放 API 的权威 OpenAPI 3.1 机器契约发现入口。运行时路由和 strict 请求校验必须复用契约模块导出的路径与 Zod schema；新增、弃用或修改开放接口时必须同批更新契约和契约回归测试，不维护第二份静态 JSON。
- 开放 API 的应用地址使用 `APP_PUBLIC_URL`，文档地址使用 `DOCUMENT_PUBLIC_URL`；生产未配置文档地址时从应用根地址派生 `/document`，DEV 必须显式指向独立的本地文档服务。API capability 和 OpenAPI `externalDocs` 由服务端输出绝对文档地址，契约 `servers` 继续保持版本化相对路径。
- 开放 API 用量记录只写 `OpenApiUsageLog` 的固定列，禁止 URL、密码、token、留言内容、文件名、路径、storage key、manifest 和文件内容。下载与留言接口显式跳过全局 Throttler，不增加密钥、IP、次数或频率限制。

## 客户端埋点

- 桌面端埋点复用 `ui.tracking` renderer 日志与既有日志 IPC，不新增 renderer analytics client、preload API 或并行跨进程通道。
- 网页端只允许在普通用户 Drive 控制台、文件浏览器和分享页采集 `web.drive.*`；平台管理员后台及其它网页领域不得接入。网页 Drive 通过统一边界覆盖交互，通过受控 API 包装记录所有 Drive 请求的成功、失败和耗时。
- 远程事件只允许固定分类、稳定事件键、组件、动作、结果、耗时、内置模块、窗口类型、客户端实例、会话、版本、平台和时间。桌面系统信息按采集时事件保存在独立本地 sidecar，发送时通过固定请求头传递；失去事件引用的 sidecar 由后台 DataRepository 维护 Worker 分批清理。网页浏览器信息由服务端从请求头归一化。服务端只持久化规范化浏览器/操作系统字段，不保存原始请求头。输入内容、显示文案、URL、路径、文件名、错误文本、堆栈、仓库/资源 ID 与任意 metadata 不得进入远程事件。
- 请求体不得包含 `userId`。服务端只根据有效桌面 Bearer Token 或普通用户 Web 会话 Cookie 关联登录用户；无认证为匿名事件，有但无效的认证信息必须拒绝。登录事件不得降级为匿名发送。
- 埋点投递必须是不可感知的单向副作用：日志 IPC、队列和网络失败不得弹错、递归记录、阻断业务回调或无限等待身份切换。稳定事件键只能来自代码；异步操作必须使用显式稳定操作名并记录结果与耗时，处理器级静态检查负责阻止遗漏回归。
- 原始事件保留 180 天，只能通过平台管理员保护的聚合统计接口查看；统计可提供活跃身份、会话时长、功能采用率、固定顺序漏斗和 D1/D7/D30 cohort 留存，但不得提供普通用户读取、原始事件列表、明细导出、用户排行或单个用户行为轨迹。完整设计见 `docs/superpowers/specs/2026-09-01-client-telemetry-design.md`。

## Drive

- HTML 文件分享页的网页模式仅展示原网页，不显示悬浮操作按钮、菜单或替代工具栏；包括单文件分享与文件夹分享内的 HTML 文件。所有者预览与非 HTML 文件继续沿用原有操作入口。
- 文档分享、单 HTML `/render`、兼容 `/reader`、Drive Sites、公开素材和其它 Synapse Web 页面不得设置 `X-Frame-Options` 或 CSP `frame-ancestors`，任意来源均可嵌入。放开范围仅限 frame ancestor 限制，不改变分享访问、密码、有效期、sandbox、脚本和资源 CSP。

- 浏览历史属于访问时浏览器登录账号，每次成功访问独立保存，同一账号的同一访问事件 ID 重试幂等。列表按桌面时区将同日同链接合并，使用当日最后一次访问的标题、作者及时间，多次打开时显示当天次数，跨天各保留一条。不采集匿名、iframe、子资源、MCP、失败页或后台刷新。不补录旧访问，无自动保留期限。标题、链接及作者身份快照用于本人搜索，昵称和邮箱只进入私有索引，列表作者只返回公开 handle；历史不保存密码、认证参数或正文，也不授予原链接访问权。桌面统一搜索、类型筛选和游标分页，默认浏览器打开链接；关闭、搜索变化、账号切换和清空均隔离迟到响应。确认清空仅擦除本人全部访问快照，保留事件去重凭据，失败保留列表及条件。`app.drive.browsing_history.list/clear` 仅为 UI 私有 IPC，不新增 MCP capability 或工具。

- 文件搜索复用自有普通云盘的递归元数据接口；名称/扩展名做 NFKC、大小写归一化，多词共同匹配，不读正文、不匹配路径。范围为全盘或指定目录后代；回收站、公开素材及其上传中间态不可进入结果。类型、更新时间、有效分享筛选与排序必须先于统计和分页，无搜索字段时保留原树顺序。
- AI 查找将自然语言中的文件名线索与目录、类型、修改时间、当前有效分享条件分开；目录先解析到真实 ID。无结果只可有限尝试非精确名称的拆词/常用简称，必须保留用户明确条件并说明实际查询，不能遍历下载或读正文模拟全文/语义搜索。搜索结果编号只用于当前展示列表的 ID 映射，打开或修改前按 ID 复验；本人预览链接不创建分享，不新增持久检索会话或跨账号缓存。
- 搜索结果按服务端真实祖先计算同步关系，不能继承当前浏览目录。定位按 ID 重读当前父链，并加载到目标所在目录批次；返回搜索保留条件和已加载结果。迟到响应、退出搜索及账号切换必须隔离，搜索历史仅留在当前账号的内存会话。

- 同步后台批量读取自有条目、完整父链和独立增量页，不能跨账号或把缺失/异常响应当成删除。每个同步根保留独立游标、分页、过期恢复和错误；元数据快照仅限当前读取阶段，覆盖/删除前的新鲜检查、写入版本前置条件和逐文件哈希校验不得被批量快照替代。
- 启动时逐条隔离上传恢复失败，保留原上传快照并记录错误或重试，不阻断其他同步监听。文件根的重叠检查以实时父链判断：确认目标是文件且不在已有同步根内后，不查询其他根的后代关系；目录或本机路径关系不能确认时继续阻断。同步状态查询可跳过批量结果中明确的根条目 `404 NOT_FOUND`，不能把父链缺失、批量接口故障或其他错误当成无关系。

- 显式「上传新版本」允许将同扩展名的独立本地成品替换指定自有文件，必须经过目标身份、版本、本地哈希及本机有效同步关系的预览复验；不得伪造原文编辑的版本来源，也不得静默覆盖未同步本地修改。云端完成和各端同步完成分别报告。
- 同步暂停保留关系；解除默认保留两端，选择删除时先持久解除并停止工作，再可恢复清理纳入范围的内容。排除项、未管理内容和重试期间变化的内容不得连带删除；每端结果与失败重试状态必须保留。重新映射不承诺文件级回滚。
- Site 列表的 `needsRepublish` 为可空状态：真表示源文件变化，空表示无法确认，不能视为已发布；来源不可用不改变现有公开部署。普通目录上传保持合并，不隐式删除云端独有内容。

- Markdown 新评论、新留言及新回复由服务端自动生成 `drive-discussion` 账号通知；编辑、删除、解决、重新打开不生成，历史创建不补发。新讨论/留言通知所有者，回复通知所有者、发起人及直接被回复者，按账号去重并排除操作者与失效账号。
- 内容、通知、定位目标和 outbox 必须同事务提交；创建与删除共用 item 行锁，写入前复验当前账号、原分享、包含关系与密码，分享及祖先目录保持读取锁直到提交，已回滚的锁冲突最多重试三次；提交后复用 NotificationService 投递，30 秒扫描、100 条一批、60 秒租约每 20 秒续租、1–15 分钟重试，24 小时终止，已读/删除停止外部投递。通知保留 90 天。
- 非所有者的定位只使用其原参与记录保存的内部分享来源，复验原分享启停、期限、根与文件包含关系；没有来源的旧参与记录仍收到新回复通知，但链接不可用，不寻找替代分享。网页 `/notifications/<id>/open` 先验证本人通知，再走原 owner/share 阅读器及密码验证，不放宽业务权限。列表/系统提醒第一行摘要最多 120 个 Unicode code point，上下文第二行最多 60；通知目标保存当时的纯文本快照（本次内容 500、原文与被回复内容各 200），通知 DTO 只投影可选展示字段。图片只保存说明，不保存资源 URL。快照不随编辑、删除或改名更新，旧通知不补填；原分享来源上下文不进入公开 DTO 或日志。

- `公开素材`使用稳定、匿名、不过期 `/files/<assetId>`。允许 JPG/JPEG/PNG/WebP/GIF/AVIF/ICO 和 PDF/DOCX/XLSX/PPTX/TXT/MD/CSV；禁止 SVG、主动网页内容、压缩包、可执行、旧 Office 和宏格式。
- 图片 inline，文档 attachment；替换只允许同一大类。需要密码、有效期或敏感控制时使用普通 Drive 分享，不得绕过。
- 浏览器 Markdown/MDX 在线编辑中粘贴、拖入或选择的图片使用平台托管 `/object/<objectId>`，不属于任何用户、不进入用户公开素材列表且不计用户云盘配额。`/object` 不限定未来对象类型；当前仅允许 PNG/JPG/JPEG/GIF/WebP/AVIF/ICO，单图 20 MB。正文图片上传要求实时编辑权限；文末留言与回复的图片上传要求登录且具有同一文档的留言权限，不能用于写入正文。临时对象 24 小时未随原文档正文或留言/回复保存激活则清理，激活后不因移除引用、删除留言或删除文档自动删除。既有相对图片、`/files/` 与外部 URL 不迁移、不改写，也不提供迁移操作。
- 网页发布只有在用户明确要求图床、公开素材或图片直链时，才先上传各张引用图片，拿齐返回链接后改写 HTML、CSS 与脚本引用，再上传网页。失败时停止受影响的发布并保留回执；未要求时不创建公开素材。最终独立单文件 HTML 走文件分享，多文件或仍依赖本地资源的产物走站点分享；更新沿用原分享或原站点身份。
- 本地 Markdown/文件夹上传仍将引用图片作为普通用户 Drive 文件并保留相对路径；HTML 及其依赖仍走 Drive 文件或 Site；用户明确要求图床、直链或公开素材时仍创建计入其配额的 `/files/<assetId>`。平台托管文档图片不注册 MCP 上传、列表或管理工具。
- 独立 HTML 在用户未明确发布整个文件夹时默认 `/share/...`；多文件站点或明确发布文件夹时使用 `/sites/...`。文件夹即使只有 `index.html` 也可发布为 Site；仅指定上传目标文件夹或泛称网站不等于发布整个文件夹。
- 单文件 HTML 分享预览保留 `allow-same-origin`，允许分享页面使用 `localStorage` / `sessionStorage`；因此它与 Synapse 主站同源，不是账号会话隔离边界，只应分享可信 HTML。
- 纯 Markdown（非 `.mdx`）在保持「预览」为默认渲染器的同时并行提供「TipTap」与「MDXeditor」编辑器；`.mdx` 继续只提供「预览 / MDXeditor / 代码」，使用既有 JSX、表达式和 ESM 源码回退路径。TipTap 编辑器与 MDXEditor 零代码耦合，基于 `remark` 解析与序列化未建模语法透传节点（Frontmatter、未知 HTML、脚注、引用链接/定义及未知块级/行内节点），未修改顶层块按原始源码切片与分隔符无损回填，仅重序列化脏块；HTML 注释隐藏保留，比较符与泛型（如 `List<OrderDTO>`）不按 JSX 解析，未知 HTML 以不可执行的源码节点原样往返，不参与评论精确定位；普通图片、`imageReference` 与 `br` 保留编辑支持，保存不得再用 HTML 图片正则改写原文。MDXeditor 的普通 Markdown 模式仍保留既有 CommonMark 配置（`suppressHtmlProcessing`）与独立源码回退路径。
- Markdown 源文本是协同与版本历史的权威数据。Yjs 更新先进入协同日志，只有检查点进入 `DriveFileVersion`；上传覆盖、历史恢复与富文本编辑器（TipTap / MDXeditor）整文保存必须经过同一 item 级协调器并切换协同代际。
- 云盘历史版本不再自动清理：上传覆盖、在线编辑与历史恢复产生的 `DriveFileVersion` 全部长期保留，只有用户显式删除历史版本才会释放对象与配额；自动保存检查点同样计入版本与云盘配额。历史版本不再提供「保留 / 取消保留」（pin）功能，非当前历史版本（含早期遗留记录）均允许直接删除。文本类文档（Markdown、纯文本、HTML 源码）在历史版本弹窗顶部提供「变更历史」入口，新标签页打开 `/drive/items/:itemId/changes` 独立查看单次 Diff、任意版本范围对比、时间段累计变更与按次总览（服务端 `GET /api/drive/items/:id/versions/:versionId/content` 仅限文件所有者且限制单版本 1 MB 以内）；独立文档路由 `/drive/items/:itemId` 不再强制附加冗余的 `?surface=standalone` 查询参数。
- Markdown 评论讨论状态为 `open` / `resolved`，新旧评论默认未解决；只有讨论创建人可解决或重新打开，回复作者、文件所有者和正文编辑权限不能代替讨论创建人身份。已解决讨论保留原位和所有回复，回复、正文修改或锚点失效不改变状态，状态更新复用审计及评论变更事件。
- 分享性能优化保持现有 `/share/`、`/render`、`/reader` 与 `/sites/` 各自入口，不新增分享 HTML 或 SSR。纯解析缓存最多 16 项、32 MiB（含解析树），只保存权限无关结果；每次独立复验访问、版本和当前投影摘要，图片访问 URL 按请求解析；实时修订按代际和正文/投影内容失效，不落入历史版本。已有有效投影不重复写入，首次重建仍等待持久化完成。
- 分享首屏与可选登录态并行初始化，身份未确认前禁用编辑和讨论写入；控制台与所有者页保持原鉴权顺序。编辑器、富文本留言及版本弹窗按使用加载；加载失败允许重试并保留外层草稿。浏览器 Markdown 首图及时加载、后续图片懒加载，PDF 显式完整加载；不改写 HTML 文件和 Site 内容。
- 文本响应使用 Nginx gzip；仅 `/console/assets/` 中带内容哈希且成功返回的构建资源长期 immutable，入口 HTML 保持再验证，缺失资源 404。Site 的密码、发布与短缓存规则不受构建资源缓存策略影响。预览耗时日志只含固定阶段、耗时和缓存计数，不记录内容、身份或凭据。
- Markdown 评论锚点独立于讨论串、讨论解决状态和评论删除状态，服务端投影与解析结果是权威。证据不足只能进入未定位状态，不得由 Renderer 自行搜索并猜测重挂。
- 评论解析缓存仅复用权限无关的正文投影、差异映射及锚点计算；每次仍复验访问并读取当前讨论和权限。缓存按正文/投影内容、解析算法、版本、代际、selectors、当前 CRDT 区间和源码证据强度失效，不能仅用检查点版本判断实时正文未变化。非实时正文每次核对当前有效持久投影摘要，同版本重建块标识也必须失效，且结果只能按实际加载的摘要保存。实时未检查点的投影不得持久化到历史检查点版本；同修订并发任务可合并，失败必须释放并允许重试。
- Anchor V2 首次上线会一次性清理旧版评论，不转换 UTF-16 旧坐标；文档、分享标识和历史版本不得随评论清理发生变化。上线后的新评论同时保留 V2 权威锚点与回滚兼容投影。
- Markdown 实时协同仅属于浏览器 Monaco/阅读界面；Drive MCP 内容写入继续走版本化服务，不加入协同房间。分享评论支持文件名以 `.md` 结尾或 MIME 为 `text/markdown`、`text/x-markdown` 的 Markdown 文件，并只能通过 `app.drive.link.annotation.*` 能力读取和管理；不得扩展为 presence、协同房间控制或分享正文编辑旁路。
- Markdown 文末留言独立于正文锚点评论与文件版本，阅读器和富文本编辑器（TipTap / MDXeditor）在正文后展示。留言与回复的新旧正文统一按 Markdown 渲染，原始 `body` 限 4000 字符，DTO 的 `bodyHtml` 由服务端安全生成且不落库；划词评论仍为纯文本。浏览器端 `DriveMessageRichComposer` 已迁移至共享同一套 `remark` 编解码与粘贴仲裁逻辑的紧凑 TipTap 编辑器（与 MDXEditor 零耦合），支持粘贴、拖入和选择平台托管图片，图片激活与留言/回复新建或编辑处于同一权限复验事务。`app.drive.message.*` 可按自有 itemId 或当前 `/share/...` 链接访问；分享可读者能查看，已登录可读者能发布。作者可编辑和删除自己的留言或回复；文件所有者仅可额外删除他人的内容。删除目标时连同全部后代回复移除，MCP 不修改正文或协同状态。

## Agent 与 Knowledge Base

- Agent 对话图片分享作用于手动选择或宿主当前回合定位后冻结的用户消息与 AI 最终回复；分页读取完整历史和所选正文，包含消息中已显示图片（含纯图片用户消息），不包含过程、工具结果、费用或非图片附件原文件。预览中的 Generated UI 只能读取状态，不能保存、提交或打开外链；图片仅在本机生成，系统输出和公开远端图片读取通过窄类型化 IPC、PermissionGuard 和 AuditSink，Agent 通过 share.messages / share.generate / share.output 三个受控能力调用；独立 app.agent.share-images 元数据与 PNG 资产可供会话预览和两类邮件导入，不创建公开链接，也不扩大私有文本 artifact 读取范围。删除会话或项目清理图片，已导入邮件保留独立副本。高清尺寸、资源和失败处理约束见 `docs/agent-guides/agent-conversation-sharing.md`。

- Agent Conversation MCP 新建默认进入“本地对话”，也可指定项目 ID、唯一精确分组名称或已有对话所属分组；分组查询只返回可创建的项目标识和名称，不返回路径或归档分组。创建通过现有 Agent Runtime，未指定模型时复用快捷创建默认模型，也支持成对指定 providerId/modelTier；显式模型不可用时失败且不回退。供应商模型查询复用 ProviderService 与自定义创建选择规则，只返回未归档供应商名称、标识与可选档位模型，不返回密钥或连接配置。创建复用默认权限模式，固定普通智能体和本地来源；不复制旧对话内容/身份、不自动发送、不打开窗口，成功后通过 EventBus 刷新会话列表。

- Agent 会话基于内置“本地对话”工作区或已配置项目，新会话绑定 `agentType`；运行状态按 conversation 隔离，同项目多会话不得共享队列、busy 或 live session。
- Agent 大型文本工具结果属于会话私有 artifact：正文只写入主进程受控目录和 `agent.artifacts` 元数据，SDK 仅可读，Renderer、普通对话导出、MCP、Workflow 与公开 capability 均不得获得正文读取入口；删除会话时同步清理。
- Agent 未发送草稿按 `projectId + conversationId + sessionKey` 保存在本机 `agent.conversation-drafts`，只保存文字、`draftScopeId` 与附件 ID，不进入配置备份、云端或其它设备；发送成功后删除，恢复时丢弃已过期、缺失或不属于同一草稿的附件，删除会话时同步清理草稿行与暂存附件。
- Agent 对话深度链接只通过既有 Agent System App 的导航能力定位本机 DataRepository 中的对话，唯一格式为 `synapse://threads/<thread-id>`。路径只包含从项目与内部对话 ID 确定性派生的短校验定位符主体；主进程通过有界摘要扫描跨项目解析唯一目标。不得注册或解析旧 `synapse://app/agent/open?projectId=...&conversationId=...` 入口。链接不得包含标题、session key、消息正文、密钥或授权。MCP 首次调用必须允许把完整 `deepLink` 交给 Synapse 解析，后续使用返回的 `projectId + conversationRef`，不得要求 Agent 拆解或重写内部 ID。
- Agent Conversation MCP 的读取与协作控制集中在独立主进程服务，不得通过数据库旁路驱动 Agent Runtime。所有来源可读，只有 `local` / `local-renderer` 用户对话可控制；发送异步接纳，steer/停止/强停/权限响应使用精确回合与请求校验，且继续经过 `PermissionGuard` 与无正文审计。该能力不得新增第二个 System App、Dock、Workflow/Automation 节点或 Deep Link action。
- persona 是 conversation 级固定身份，只能在新建对话时选择，创建后不得在 composer、IPC 或 live session 切换。
- 普通/未绑定模型 persona 使用新建对话选择的模型；绑定模型 persona 固定使用其当前绑定并保存为基础模型。
- conversation 保存 persona ID 和创建时 snapshot，每轮使用当前可访问的最新配置；配置变化关闭并重建 live session。persona 不存在、无权访问或缓存缺失时不得降级普通对话：保留历史查看/复制/导出，禁用发送并引导新建。
- slash menu 只插入，不立即发送，也不是通用命令面板。
- Quick Input 是独立 System App。Agent 只消费其文本；composer 菜单固定向上展开，选择后追加到当前草稿末尾并保留输入焦点，不直接发送。不得恢复“直接发送”开关或塞回 slash menu。
- Agent 项目路径与 Git System App 已登记仓库根路径精确匹配时，可在 composer 复用窄类型化 Git IPC；该入口不得经过 Agent 消息、slash command、MCP 或任意 Git 命令，提交仍必须使用仓库绑定的选择令牌。
- Agent 已配置项目可通过窄类型化 Terminal IPC 以项目目录新建 UI 终端会话，再通过仅含 `sessionId` 的 System App 打开请求定位该会话；虚拟本地对话工作区不提供该入口，也不扩展为 MCP 或 Deep Link。
- Agent 的每个项目在终端里有一个同名分组（`TerminalGroup.projectId` 指向项目，名字为「项目:」+ 项目名）。这条同步是**单向的一次性对账**：项目列表变化时补齐、改名、删除对应分组，除此之外两边互不干涉。项目分组不得改名或删除（菜单不提供），因为名字与存亡都由项目决定；用户自己建的分组不受同步影响。项目来源的会话落进该项目分组，**没有指明归属的会话只落进用户自己的分组**（`ensureDefaultGroup` 跳过项目分组），不得再按「列表第一个分组」落位。项目分组的 `settings.defaultCwd` 与名字一样由项目决定：始终等于项目工作目录（托管知识库取运行目录，由调用方解析；解析不到就清空该槽位回落到全局），分组设置里只读，其余启动设置（shell、环境变量、命令）仍归用户。项目分组的加号在按住 ⌘（Windows/Linux 为 Ctrl）时启动内置 Claude Code：用「设置 → Agent 默认模型」的同一套解析结果，在该项目目录里起一条终端会话并落进这个分组，与 Agent 侧栏项目行上同一个手势是同一件事，共用同一份启动代码；解析不出可用模型时只说明缺什么，不建任何东西，也不退化成普通标签。普通分组的加号和普通点击不受影响。它不注册 MCP capability、tool、Workflow Node、Automation Action 或 Deep Link，Terminal MCP 工具数量不变；`TerminalGroup.projectId` 只是既有分组记录的字段。
- Agent 项目文件树拖入对话时只把主进程解析后的选中路径以空格连接并插入草稿当前光标，不创建附件、不立即发送，也不扩展为公开 Capability、MCP 或 Deep Link。
- 工作区辅助面板属于 Agent 工作区壳，不属于消息组件、全局 App shell 或 `SidebarContentLayout`。宽屏使用会话与辅助面板分栏，窄屏切换为详情视图；面板状态按会话隔离，文件 Diff 只是首个面板描述符。
- 共享只读 Diff renderer 位于 `desktop/src/components/diff/`，Git 通过模块内 adapter 消费，Agent 不得跨模块导入 Git 内部实现。patch 生成与解析复用 desktop 直接生产依赖 `diff`。
- Agent 文件检查点摘要是 turn postlude 与 append-only history 事件；完整 sidecar 存在项目级 `agent.file-checkpoints` DataRepository。四个详情/撤销 IPC 仅供 Agent UI 使用，不扩张公开 Capability、MCP、Workflow、Deep Link、File Opener 或 Git 边界。
- 文件撤销只面向 SDK 支持的当前会话最新检查点，并采用两阶段校验；不等同于 Git discard、Drive Checkpoint、对话回退或模型上下文回退。安全细则见 `docs/agents/agent-runtime-security.md`。
- 其它 Knowledge Base 规则见 `docs/agents/knowledge-base.md`。

## Workflow 与 Automation

- Cron 仅接受五段十进制整数、月份/星期别名、列表、范围与每段至多一个步长；不能忽略多余分隔符，不能把十六进制或指数形式转成计划数值。停用配置的创建和更新也必须验证语法、日历日期与时区；仅靠月份/日期不可能命中的表达式拒绝保存，闰日及日期/星期 OR 语义保留。
- Automation 的 `schemaVersion: 2` 使用顶层 `conditions` 保存“星期几”和“每天的时间段”；同一时间只能有一类条件，整组使用统一的 `and` 或 `or`。同一类条件最多一项，星期持久化前去重排序，时间段使用 `HH:mm`、结束允许 `24:00` 且开始早于结束；缺省表示不限制。Cron 沿用配置时区，其他触发器使用本机时区，时间开始包含、结束排除。所有自动触发入口统一复验条件；手动运行不受限，已开始运行不因越界中止。Cron/固定间隔保留原起算节奏，最多向后搜索五年，无匹配返回空计划。Webhook、邮件和站内信按接收时间判断并在执行前复验，窗口外事件丢弃且不补跑。
- Automation `schemaVersion: 1` 保持原 `trigger.config.activeDays/timeRange` 结构但不自动迁移。升级启动时先停用所有仍启用的 `v1` 并清空 `nextRunAt`，之后只读保留；所有自动/手动运行入口拒绝 `v1`，自动清理和退休执行器清理不得删除 `v1`。备份导入同样强制停用并保留。
- `builtin.manual` 是唯一只提供主动手动来源的内置触发器：严格空配置、不进入调度和事件候选路径；桌面与 Automation MCP 的手动运行入口都可调用，停用项拒绝运行。它使用公共运行变量但不提供 `trigger.scheduledAt`；顶层条件继续保存，手动运行不受条件限制。

- Workflow 保持外层 DAG；MCP/agent 写操作走 get → mutate → validate → save，校验失败不得保存，不得删除 end 节点。
- 文件/文件夹参数用 `allowMultiple` 明确单选/多选。多选是有序、非空、最多 100 项且不重复的资源引用数组；两者不得自动转换。子工作流直接绑定时资源类型与 `allowMultiple` 必须一致。
- loop 退出由子图真实节点和 Loop Output 的 continue/break 出口表达，不得退回隐藏配置表达式。
- Scheduler 子进程环境经过 allowlist；`PATH` 按用户配置和 login shell 合并；运行诊断必须保留并用于失败排查。

## Skill 与 Secrets

- 写入编辑器目录、覆盖、替换、备份失败等敏感路径必须确认、权限检查和审计；备份失败阻断替换。安装与复制文案不得混用。
- Skill 卸载统一使用 `skill-uninstaller`：无路径只扫已注册 Agent 全局 Skill 根，有路径则受限递归；单个 `SKILL.md` 最大 1 MiB，超限标记不完整并继续下级；执行前重验名称、真实路径和符号链接，确认后只移入系统废纸篓。IDE 管理不得另写删除逻辑。
- 可持续配置在根 `.env.example` 声明，安装器生成/合并本地 `.env`；每个 Skill 最多 100 个变量。不得把真实 `.env` 写入发布包，也不得把持续同步值替换进 `SKILL.md`。
- 密钥名称与 `.env` key 构成关联，创建后不可改名；Secrets update 至少包含 `value` 或 `description`。值变化只扫描可信编辑器 Skill 目录，经用户确认进入内存串行队列，不保存安装实例、不静默改写。
- Skill `.env` 扫描、重装合并和队列更新上限 1 MiB。macOS/Linux 新文件默认 owner-only；重装不放宽权限。Windows 可扫描但队列写入逐项失败并提示手动处理，不降级非原子写。
- 发布统一排除 `.env`、`.env.*`（根 `.env.example` 除外）、`.synapse.json`、`.synapse.repository.json`、其它隐藏项和符号链接。`.synapse.json` 保留给 SkillHub 与系统 Skill 本地安装身份读取与版本检查。
- 修改编辑器 Rule/Skill/Prompt 安装、扫描、复制或兼容策略前，阅读 `docs/reference/editor-integration-matrix.md`。

## Live 设备身份与名称

- macOS 使用 IOPlatformUUID、Windows 使用 SMBIOS UUID，经受控进程、权限和审计读取；仅保存和传输带 Synapse 域前缀的 SHA-256 摘要，不记录或上传原始硬件码。
- `core.live-client` 的随机设备 ID、机器绑定和设备名称通过同一进程内存储实例与写队列维护；迁移到不同机器时更换设备 ID，读取失败保留 ID 与已保存绑定，不把旧机器摘要冒充当前机器上报。
- 设备名称仅为显示元数据，设置入口位于基础设置；改名不得改变设备 ID、OS 主机名或本地用户身份。Live hello 与 mobile summary 使用同一名称。服务端只按不同机器摘要判定顶号，不再用名称推断机器身份。
- 设备设置只有两个 UI 私有 IPC，无公开 MCP/Workflow/Automation/Deep Link。硬件摘要不能作为认证凭证；缺少摘要或克隆硬件 UUID 相同时无法保证自动区分。协议与旧客户端升级边界见 Live Client Connections 设计。

2026-10-23：站内信桌面 App ID 为 `mail-internal`，公开 capability namespace 为 `mail_internal`，深链为 `synapse://mail-internal/<id>`；17 个工具整体改名且无别名，数量不变。旧 App 配置在校验前按一次性标记完成改名，改名本身保留取消固定状态和布局；随后独立的双邮件入口迁移将末尾排为「站内信 → 邮箱 → 应用」，此前移除过站内信也执行一次。两款应用均默认固定，迁移后用户的移除和排序不会被重置；历史 introduction 条目保留原样。服务端和手机入口必须同批完成切换后再发布。

## 外部邮箱（桌面）

- 账号数量以当前登录用户的 `app_mail_account_list` 结果为准；不能合并不同 ownerId 的本机记录。工具不可用时停止邮箱查询并报告，不把共享本机数据库或缓存当作当前账号的业务 API。2026-10-24 用户决定移除受管进程与工具参数的私有存储专用拦截；邮箱服务身份检查、操作权限和审计保留，执行边界见 `agent-runtime-security.md`。

- AI 的普通“邮件、邮箱、收件箱、给谁发邮件、看我的邮件”默认使用 mail；只有明确站内信/internal mail 或带类型的 mail-internal 引用才进入站内信。唯一已配置账号直接使用，不询问发件邮箱；回复/草稿继承所属账号，显式账号优先，真实多账号歧义才询问。
- message.list/count/search.start 支持 sender/recipient（实际地址精确或显示名子串）、subject、附件条件和 receivedAfter/receivedBefore，组合取交集；附件筛选只读已索引 MIME，不下载内容。from/to 仍是邮件头日期，不是邮箱地址。receivedAt 保存服务器 INTERNALDATE，缺失不猜测；旧索引在既有有界同步批次中补齐，保留邮件 ID、缓存和通知基线。排序优先收件时间，未知时退到邮件头日期；未知时间/附件结构必须在 coverage 说明。结构化计数的 serverReported 为 null。不新增通讯录同步、定时发送或撤回能力。
- `mail` 是桌面邮箱客户端，站内信 `mail-internal` / `mail_internal` 独立保留；两类 ID、payload、API 和深链不兼容。外部链接严格为 `synapse://mail/em_<uuid>`，不支持手机端外部邮箱。
- 账号、加密凭据、元数据索引、正文和附件仅归当前电脑，按已登录 SY 服务端用户 ID 分区，不进入云备份、移动端实时数据或账号消息中心。公开 MCP 不接受凭据，`account.open` 只打开本机配置界面，`account.configure` 仅私有 IPC。
- 主进程 `core.mail` 是 UI、MCP 和深链的共同能力边界；44 个公开动作必须使用共享 schema。后台初始化在主窗口建立后执行；账号切换、退出、暂停和移除取消旧上下文及连接。关闭邮箱面板继续收信，进程退出或休眠不收信。
- 邮箱同步状态读取既有 sync.get，jobId / accountId 必须二选一；按账号只读当前运行时任务，无任务为 null，读取不启动或恢复同步。界面只有 running 才转圈，暂停、认证失败、网络失败、取消和状态读取失败保持静态；同步完成后收起工具栏中的状态入口及数量，不保留占位，再次同步或异常时重新显示。message.count 的账号级 indexed / serverReported 展示进度，总数未知不推算百分比。失败保留已完成批次的 coverage，重试实际开始才回到 running；停止或旧进程留下的 running 记录不能充当活动任务。
- 同步进度使用 syncProgress.phase 区分 indexing（索引中）和 reconciling（校对状态中），completed / total 表示当前阶段已确认完成数与总数，未知总数为 null；按账号聚合全部可选文件夹，所有邮件头索引完成后才进入校对阶段。进度只在成功批次后推进，进行中的批次不提前计数；失败、取消时保留进度，后台校对仍不重新显示已完成任务。旧任务缺少 syncProgress 时兼容原索引计数。
- 同步只持久化元数据，正文和附件按需缓存；草稿和未知发送占用资产必须保留。删除本机账号不删除服务器邮件；本机未发草稿与 unknown 操作须明确确认影响后移除。
- 首次或手动同步完成后的周期校对和 IDLE 提示只在后台推进有界批次，保留已完成任务状态；手动刷新、真实失败及恢复重试仍显示状态。后台进行中的 coverage 由 message.count / message.list 如实报告，不用已完成任务推断当前校对范围。IDLE 等待不套用普通请求的 30 秒总超时；选箱、协议握手、真实断线和取消清理仍受控，休眠、身份切换和退出必须释放监听与锁。
- 邮件为不可信外部数据。MCP 成功结果在 `{externalData:true,value}` 中返回 DTO；读取不自动已读。HTML 完整拼接后先进入 inert template，再原位清洗，不能把带远程资源的原文直接交给 DOMParser；随后使用仅含 `allow-same-origin` 的 sandbox，禁止脚本、表单和顶层导航。2026-10-23 用户明确批准应用读取清洗后正文的高度与链接点击，以支持整页滚动；不得增加 `allow-scripts`。远程图片只由用户明确加载并经过主进程固定解析 IP 的网络限制。域名解析命中 IPv4 Fake-IP 池 `198.18.0.0/15` 时，经 network.connect 权限与审计访问固定公网 IP 的阿里 DNS HTTPS 接口，重新解析 A/AAAA 并检查全部地址；不得直接连接 Fake-IP、放行真实私网或回退到未校验的域名请求。逐跳执行同样校验，解析失败保持拒绝。图片逐张显示，单项失败不影响其他图片，切换邮件或身份后停止后续请求。
- 新信通知只在当前电脑呈现，不同步云端消息中心；历史 baseline 不提醒。发送固定预览、稳定请求 ID 和草稿修订，SMTP 接受不等于送达；unknown 只能核验，不得自动重发；阿里 Sent 由服务器保存。

- 外部邮箱原生通知、邮件链接和账号配置入口在主窗口打开邮箱，按账号与邮件 ID 定位；合并通知打开账号列表。
- 写信（新建/回复/全部回复/转发）使用独立窗口，按当前 owner/generation 与意图复用；首次保存后也按草稿 ID 复用。取消自动保存和导航隐式保存；首次显式保存或发送前才持久化。关闭时仅在内容相对打开或最近保存时确有变化，且仍有收件人、抄送、非空主题、正文、附件或内嵌图片时提供保存/放弃/取消；编辑器初始化、空白格式、清空全部内容或撤销还原不触发提示。保存失败保留窗口；放弃不改动已保存版本。准备未完成可关闭，迟到结果不得创建草稿或恢复窗口。
- 邮件地址弹层在地址右侧提供复制图标，底部「写邮件」以当前邮件所属账号打开独立新信并预填所选原始地址和名称，不继承原信主题、正文或回复关联。预填地址仅通过私有 ComposeIntent 传递；窗口按账号与收件地址区分，重复点击同一地址聚焦已有窗口，不覆盖编辑内容。
- 写信窗口仅提供收件人和抄送，不提供密送或重复的顶栏关闭按钮。已有草稿中的密送地址在窗口显式保存、另存或发送前清空，单纯打开或放弃编辑不改写已保存版本；共享邮箱协议和 MCP 的 Bcc 字段继续兼容。
- 草稿箱复用邮件列表的逐项选择、全选和计数，每次最多选择 100 封。确认删除后按所选草稿各自的 revision 调用既有 `draft.delete`，只删除明确关联副本；删除期间按钮加载并实时显示剩余待处理数量，每项成功或失败后递减，全部处理后显示刷新状态；逐项失败保留草稿并提示，不自动覆盖版本冲突。账号或 SY 身份变化使剩余删除失效。
- 未保存附件使用窗口生命周期内存租约保护，缓存清理和过期维护跳过正在编辑的资产，窗口销毁或身份变化释放；未保存导入沿既有过期回收，不新增持久草稿。首次保存不改变编辑会话身份，进行中的导入不得被静默丢弃。
- 隔离正文容器保留邮件内嵌样式表、样式属性和常见静态 HTML 结构，邮件样式优先于应用提供的基础排版。样式只在 iframe 内生效，脚本、表单及事件属性仍剥离。CSP 保持默认拒绝资源，仅允许投影生成的样式表、正文样式属性和已授权的 blob 图片，禁止加载外部样式表、字体和 CSS 网络资源。回复工具栏固定在阅读区顶部，其下邮件信息、附件和正文按自然顺序一起滚动，不再将邮件信息与正文分区滚动；应用测量正文实际高度并清理 observer 与监听。外链仅在原文位置显示，清洗后生成本地片段与受控索引，点击交给父页面的既有链接打开能力，不在头部重复列出，不允许 iframe 自行打开外部 URL。
- 永久删除逐项要求来源是已映射的回收站且服务端支持 UIDPLUS。正文扫描每批为下一封预留完整正文上限，不能把批次截断当成已完成。缓存附件的公开下载仍核对原邮件有效性；已固定的草稿和发送字节不因此清除。
- SMTP 适配器持有 Nodemailer 的实际连接，取消/超时关闭连接并禁止继续认证或 DATA；prepared 发送恢复以持久快照为唯一 MIME、Message-ID 与 Sent 对账依据。Sent指纹仅补齐服务器副本可能缺少的末尾传输CRLF，不trim正文空白、合并空行或忽略正文/附件变化；不据此推断未知收件人结果或重复SMTP。


## 个人联系邮箱

- `User.contactEmail` 是默认空、可清空的用户自填资料，非唯一，最多 320 字符；只校验单个地址格式，不做所有权验证。本人通过个人资料接口维护，不影响登录、密码找回、发件账号或会话。
- `GET /api/mail-internal/recipients` / `app_mail_internal_recipient_list` 仅向共享至少一个团队的用户返回活跃成员的联系邮箱；多团队按用户去重，不限定同部门。不新增团队通讯录管理或公共邮箱条目，不修改历史消息快照。
- 无人值守邮件按配置昵称解析时使用 `app_mail_internal_recipient_resolve`。以当前登录账号和共同团队为范围，按活跃用户的精确昵称判断唯一性。仅唯一命中才提供用户 ID 和可空联系邮箱。站内信整封的团队权限由现有预览与发送检查。
- 外部邮件允许借用上述只读查询解析姓名：明确地址或可靠本机记录优先，然后共同团队 contactEmail，再有界往来邮件头证据；缺失时不以登录邮箱兜底。AI 结合上下文决定模糊姓名是否需要澄清；发送继续走外部邮箱的授权、预览与发送流程。

2026-10-24 邮件地址展示：To/Cc 优先显示当前邮件头 name，点击查看并复制原始地址；人数仅为原始显示名称的一部分，不表示实时组织人数，不解析或维护部门成员。独立保留 Sender（message.get 的可选 headers.sender），与 From 地址不同时显示代发；不得替换原始 To/Cc/Reply-To 或改变回复、转发行为。旧索引在既有有界头同步中补齐 Sender，保留 ID、缓存、标志与历史通知基线；未采集为缺省、已采集无有效值为 []。

### 外部邮箱按组织选收件人（2026-10-24）

- 复用现有 Team / Organization / OrganizationMembership 与站内信只读组织查询；organization members 响应增加可空 contactEmail，不返回登录邮箱。权限仍限定用户所属团队、活跃成员，包含子部门，分页上限 50。组织管理继续使用已有后台入口；不新增通讯录、部门邮箱映射、企业微信同步或数据库表。
- 桌面 To/Cc 选择部门时读取所有分页，未完成/失败不应用部分结果。展示每人邮箱和缺失/无效项；用户明确勾选排除缺失者后才允许添加其余人。无有效地址和超限都阻止，不静默截断或以登录邮箱替代。
- 最终实际地址去重、To 优先 Cc，冻结到现有外部草稿；发送沿用本地外部邮件预览和 SMTP 流程，不能复用站内信发送/附件。草稿不保存动态部门引用，发送时不重新展开；更换账号/草稿或关闭选择器丢弃异步结果。
- AI 使用同一组织与成员查询，必须完整分页、明确缺失者、取得排除授权，最终只向外部草稿传入地址。旧邮件中的部门名称/中转地址不是当前组织成员依据。

## 云端 Webhook 调用地址

- 2026-11-06 用户批准新增正文读取：新投递在广播前保存完整脱敏正文快照（最大 1 MiB），复用每个 Webhook 最近 100 条的生命周期；不保存原始凭据或二进制文件。旧记录不回填伪造正文。历史列表和管理员页面继续只返回摘要。
- 仅新增本人认证的内部 GET `/api/console/webhook-deliveries/:id/body`（兼容 dashboard 前缀），无第三方 OpenAPI、匿名读取、接收密钥鉴权或重放。服务端验证归属及 SHA-256，旧正文缺失明确 410；返回脱敏策略、快照版本、UTF-8 字节数、摘要和保留策略，禁止截断冒充全文。
- 本机新增 `app.automation.webhook_delivery.get`，仅供 MCP，以独立 automation.webhook.body.read 权限和无正文审计读取。可选 runId 验证持久化的本机运行关联；该参数不证明调用者身份。运行启动前只保存投递 ID、Webhook 公开标识和发生时间，不保存 Body；换号/退出后拒绝旧请求响应。读取不确认消费、不启动或重放任务。

- 外部入口固定为 `/webhooks/<随机令牌>`，只按令牌的 SHA-256 哈希查找未删除且启用的 Webhook；哈希必须唯一。令牌使用 32 个随机字节生成的 Base64URL 值，不接受旧双段路径。
- 请求体仍限 256KB；JSON 对象与数组嵌套最多 100 层（根容器计一层），超限明确返回 400，不保存投递记录或广播。JSON、表单、Query 和请求头中的合法自有字段（包括 `__proto__` 等名称）必须按数据保留，不能读取或修改对象原型；敏感字段仍先脱敏。
- `UserWebhook.id` 与供桌面自动化匹配的稳定 `publicId` 属于内部关联标识，不拼入调用地址。重置调用地址只轮换 `secret` / `secretHash`，不改变标识、配置、调用历史或桌面自动化关联。管理接口沿用 `reset-secret` 命名。
- 完整令牌仅供所属用户在管理接口中复制；历史、Live 下行与应用日志中的路径统一为 `/webhooks/***`，Nginx Webhook location 关闭 access log。MCP Webhook 列表仍只返回稳定标识和状态，不返回令牌。
- `20261102120000_webhook_single_token` 是用户明确授权的唯一一次旧数据切换：按回执、投递历史、Webhook 的顺序清空所有用户的旧数据（包括软删除项），随后建立令牌哈希唯一索引。由 Prisma migration 在部署时执行，不在服务启动或每次重置时清理；日常删除仍保留历史，每个 Webhook 最近 100 条的策略不变。
- 部署须保留部署前数据库备份并完成既有迁移预演；风险扫描会识别本迁移的删除与唯一索引，按既有 `ALLOW_RISKY_MIGRATIONS=1` 流程审查放行，不修改风险检测策略。代码回退不能恢复已清空数据，恢复旧数据必须使用部署前备份。


## Synapse Skill Hub 团队归属

Skill Hub 的每个条目固定属于一个团队。团队是资产持有者；原贡献者和当前维护者分别记录，账号失效不删除团队资产。团队成员资格由现有 TeamMembership 与活跃账号状态共同决定，普通用户只可查询本人的团队。团队删除检查包含软删除的全部 Hub 条目，有资产时拒绝删除；团队删除、成员移除与 Hub 写入使用同一团队行锁。

普通 Hub 读写只使用当前登录账号；平台管理员可指派同团队活跃成员并恢复软删除，但治理会话不授予包读取权。首次发布和每次完整更新绑定一个团队与不可变包版本，只有最新版可读；商店资料独立编辑，不改包内调用名称和介绍。保留内部版本、软删除资产及回执；不支持个人 owner、公开目录、多团队共享、历史选装或旧云 Skill 仓库兼容。

桌面 Hub 复用 AccountService 的账号和认证代次，准备结果绑定账号、调用者、团队和进程，过期或换号不能发布。准备只处理用户指明的本机路径，文件字节由 ManagedAssetStore 管理，不进入工具参数或返回。操作通过既有 search/invoke 和权限审计，结果未知查原账号的 action/requestId；不得换键重复发布，不得读取账号存储或转交凭据。

网页目录和详情只在 Console 登录后提供。网页请求绑定已验证的 Console 会话；待确认写入只把 action、目标和请求标识保存到当前浏览器的账号范围，原账号重新登录可继续查验；普通会话和平台管理会话不互换。指派和恢复只在管理端团队详情处理。

桌面 SkillHub 只提供团队技能浏览与安装。界面按当前账号的访问权限加载技能，不显示团队筛选或归属标签。目录、当前版本的详情与正文、图标和打开安装器使用主窗口及 SkillHub 独立窗口专用 IPC；请求继续受 AccountService、PermissionGuard 和 AuditSink 约束。目录和正文只在当前在线账号的界面内存中保留。正文以纯文本显示，不加载外部资源。桌面目录与网页安装链接都只向现有安装器提供 Skill ID，由安装器用当前客户端账号重新读取并验证最新包，继续由用户确认安装位置；不做后台自动更新。发布、编辑与删除沿用网页和 MCP。

网页文件预览沿用当前团队成员权限，要求匹配最新版及其包清单中的文件路径。预览从已有包中读取并校验文件，仅在弹窗显示不超过 1 MiB 的 UTF-8 纯文本，支持已有版本。文件内容不得渲染为 Markdown 或 HTML、执行脚本或加载外部资源。


## 自动化新信事件（2026-11-05）

- 收信触发器缺少原信上下文时不能手动运行；Renderer注册声明相同限制，列表与卡片禁用入口并保留可通过鼠标和键盘查看的原因，不能让用户点击后才收到笼统失败。
- 站内信与外部邮件分别注册 builtin.mail-internal-received / builtin.mail-received，复用现有 Agent 执行通道。默认所有新信，外部邮件仅支持全部/指定一个本机账号；不新增其他筛选、执行器、App 或公共 MCP 动作。
- 启用、重新启用及已启用任务的来源变更必须在线确认权威水位。失败保留原状态和配置，首次失败保持未启用，不等待联网自动开启。起点保存为本机订阅，启用状态与引用一次提交；孤立准备记录不自动执行。站内信用发送事务锁保护的收件序号，不用 sentAt 推断提交顺序；外部邮箱用端点、文件夹、UIDVALIDITY、UIDNEXT 与只读索引，不以 Message-ID 充当唯一身份。
- 启用成功后的退出、休眠、断网不结束有效时间段，恢复后按分页补查并持久去重。同一自动化串行，不因执行槽忙丢信；原生通知开关和已读状态不影响接收。停用保留已入队信件，在线停用补取关闭水位；停用证明最多等待 5 秒，无法核实时仍停用并保留 STOP_BOUNDARY_UNCONFIRMED，不猜测离线关闭区间。重新启用可补收已证明的先前有效区间，排除停用期间信件。
- 运行结果元数据更新不重新走触发器启用流程，启动恢复可在收信生命周期挂载前记录失败、累计次数与最后状态；配置/启停写入仍须原启用确认，不能以元数据路径改变绑定或权限。不确定执行保持未知且不自动重跑，不回填历史缺失累计次数。
- 同一来源配置的多次启用共享配置世代，切换来源建立新世代；包括停用时修改来源，所有旧世代未开始的信件均跳过。执行资格以配置已提交的世代为准，不等待清理完成。来源水位、错误与关闭状态只做 revision CAS 字段更新，不用旧快照覆盖并发进度；发现世代失效时保留诊断并暂停该来源队列，其他健康来源继续。
- 自动化、订阅绑定服务端来源与 SY 用户；换号、退出或休眠取消旧准备上下文。指定账号暂停保留进度，删除/端点或世代不明不能切换到其他账号。全部账号模式下，后续账号单独在线确认后加入，确认前历史不补收。
- 两类触发器提供正文、主题、发件人、地址、收信时间、发送时间、附件元数据与既有深链，外部邮件额外提供所属账号及 senderAddresses/replyToAddresses JSON 地址数组（Reply-To 优先，无值用 From）；站内信提供 senderId/senderKind，平台公告的 senderId 为空。附件含 attachmentId，外部邮件另含 assetId。正文执行前按需获取，保留 5 MiB 上限，不截断冒充全文，不设已读、不下载附件文件、不加载远程图片。站内信地址只取可见快照，不泄露隐藏成员。
- 两类触发器各只保留 `trigger.payload.id` 作为信件 ID 变量，分别标为「站内信ID」「邮件ID」，值为 `synapse://mail-internal/<id>` / `synapse://mail/em_...`。旧 `trigger.payload.messageId` 不再发现或在运行时提供，不保留别名；内部收信准备与去重仍使用原始标识，不能将其透传给执行器。重复 url 从发现列表移除，仅作为 id 的显式兼容别名。trigger.receivedAt 使用待处理记录 createdAt，triggeredAt 使用信件来源时间，两者不可用当前执行时间回填。
- app.automation-mail.subscriptions / sources / deliveries 保存订阅、进度、待处理和终态去重，均为声明式 SQLite、local-only，不保存正文、不进入导出。JSON AutomationItem 的私有 mailSubscription 引用不进入公开 DTO；备份导入通过注入的通用 import transformation 清除引用并停用新信任务，保留同机去重。清理只响应明确删除，导入临时 remove 事件不能销毁去重；清理失败保留 DELETE_PENDING。
- 投递提交标记先于执行器调用；提交后的失败、取消、崩溃或结果不明均不自动重放。结果不明沿用 failed 运行状态并明确提示，不新增逐信重放入口。运行历史裁剪不清去重；普通手动运行不具备信件上下文时拒绝。正文为不可信数据，不授予权限，不进入诊断或审计。
- 提交投递预占后再次读取启用状态与订阅引用，阻止等待存储期间已经提交的停用或来源切换；只有明确尚未进入执行通道的过期配置预占可以原子释放回队列。无法证明是否开始、已经建立运行或调用执行器的记录不能释放和重放。永久不可访问或元数据错误产生终态失败；缺少收件时间不妨碍记录永久失败，站内信详情 HTTP 404 属于永久不可访问，认证/限流/服务端暂时故障保留退避。
- 站内信新增 deliverySequence 字段及索引迁移须随服务端升级应用；旧服务不能确认起点时拒绝启用该触发器。代码开发/提交不代表执行了生产迁移、部署或真实账号验收。

- 自动化界面抛光约定（2026-11-05）：启停在列表和详情统一使用状态文字与 Switch；窄容器列表保留名称、启停和操作，其余信息收纳到名称下。配置错误关联字段、展开并定位首错，离开确认提供可见的继续编辑。Cron 未来运行预览仅在展开时计算，复用 `automation-trigger-packages/` 的调度纯函数并包含时区、附加条件与夏令时边界。历史独立订阅当前任务运行事件，保留已有内容，停止反馈持续到终态；最多100条须明确范围，成功输出按需展开。Renderer 内部表单及变量分组按实际容器宽度布局，不使用整个窗口宽度替代。

### Automation V2 配置演进（2026-11-06）

- 继续使用 trigger/conditions/executor/policy；schemaVersion 是整体结构版本，formatRevision 是 V2 格式修订（缺省与当前均为 1），configVersion 仅为编辑计数。新增执行语义必须提高格式修订并实现历史 V2 转换，禁止仅修改常量或批量退役历史 V2；本次没有业务迁移。
- 业务语义在单任务兼容校验中判断，存储保留稳定外壳和未知字段。未来修订、未知触发器/执行器/条件/策略、会被 schema 丢弃的执行配置均只读且不运行；已知但不合法的配置仍可编辑修复。所有自动/手动、启用和更新入口复用校验；MCP/IPC 写入拒绝未知参数，不静默截断。
- readOnly 是派生读模型，不是可写配置。MCP 摘要仅返回已知安全 scope/conditions/policy，不透传未来字段。导入不支持格式时停用并清除 nextRunAt，原始配置保留；邮件本机订阅继续清除。后台清理只匹配明确退役清单，不删除未知执行器和未来格式，V1 保持原有隔离。
- 完全损坏的 JSON 或不符合稳定外壳的数据仍遵循 DataRepository 诊断；本机制不承诺读取任意结构的未来大版本，也不能追溯修复发布前的旧客户端。详见 docs/superpowers/specs/2026-11-06-automation-v2-compatibility-design.md。


## Webhook 实时原文与接口转发（2026-11-08）

- 原文只存在服务端接收与 Live 传输、桌面本次事件内存中。`rawRequest.version=1` 包含原始查询串、请求头对、正文 base64/长度/SHA256；新客户端 hello 声明 `webhookRawVersion:1`。旧客户端只收到原脱敏消息。
- 接收正文上限256 KiB（压缩正文按接收到的压缩字节计），捕获不解压、不重新序列化；任意内容可转发，无法安全解析的历史正文为 opaque/null。历史正文工具保持脱敏 v1 语义，不能用于恢复原文。
- 桌面通过事件对象 WeakMap 持有原文，不进入 payload、模板变量、DataRepository、日志或恢复文件。缺原文明确失败。内存事件排队不承诺离线或重启后补发。
- `builtin.webhook-forward` 只接受 URL 与 Webhook，网络访问经过现有权限和审计。目标路径与原始查询串拼接；业务头保留，逐跳头及 Connection 指定头剔除；Host/长度/分帧由新连接生成。无模板、无重定向。
- 总预算30秒，包括最多两次发送前连接失败重试（1秒、3秒）。连接/TLS建立前不提交 HTTP 请求；证书错误、HTTP错误、发送状态不确定、发送后断线与响应超时均不重发。响应必须完整结束且2xx才成功，正文/响应头不保存。
- 外部调用方获得 SY 接收202，本机响应不回传；接口转发成功不代表下游审核或合并完成。旧 HTTP action 保持退役。

## 已退役的内网穿透

- `tunnel` 的桌面应用、共享协议、服务端映射管理与传输、后台恢复、IPC、MCP 和系统 Skill 均退役；不保留兼容调用、部署开关或专用监听端口。既有 Dock 配置按有效 App ID 移除旧固定项。
- 已执行的 `20261111100000_user_tunnels` 迁移保留原样以维持迁移历史校验；删除业务表使用新的退役迁移，不能修改旧迁移伪装成从未创建。服务器与腾讯云清理须按实际结果核对，不以删除源码宣称完成。范围、历史材料和清理状态见[退役记录](../agent-guides/tunnel-retirement.md)。

## 平台网页会话安全

- 平台 Cookie 会话写操作、网页登录及退出始终精确校验 `APP_PUBLIC_URL` 的 Origin；不接受父域、其他同站点子域、缺失或 `null` Origin。桌面与 iOS 的 Bearer 认证语义不变，不依赖 CORS 或 SameSite 代替服务端校验。
- 生产网页用户/管理员会话使用 `__Host-synapse_user_session` / `__Host-synapse_admin_session`，固定 Secure、HttpOnly、Path=/，不设置 Domain，不接受旧未加前缀 Cookie 作为兼容认证。开发 HTTP 环境保留普通名称。
- 多个原始 Cookie 字段按分号合并，避免错误解析或重复值绕过。上述是通用认证安全边界，不随某个应用退役而撤销。

## 外部邮箱本机定时发送（2026-11-25）

- 外部邮箱定时发送属于本机调度能力，存储于 `app.mail.scheduled`（SQLite、`local-only`、按 `ownerId` 隔离），不托管 SMTP 凭据到云端，也不新增系统常驻守护进程或拦截应用正常退出。
- 定时创建（`scheduled.create`）必须基于有效 `send.preview` 与稳定 `clientRequestId`；在同一原子事务中锁定源草稿为 `state: "scheduled"` 并对正文与全部附件资产执行持久 pin，`MailAssets.rebuildPins` 必须包含 `scheduled`，确保缓存清理与 LRU 永不淘汰定时资产。
- 预约时间支持未来任意具体日期与时间（ISO 8601 带时区偏移或 UTC，至少提前 30 秒、最多 10 年）；主进程定时器按单次最多 1 小时分段推进（`MAIL_SCHEDULED_TIMER_MAX_MS`），避免超过 24.8 天触发 32-bit `setTimeout` 溢出。
- 实际到点发送时，以真实发送时刻重新编译 MIME（确保 `Date` 头为实际发出时间）并复用 `MailSend` 共享提交与 Sent 对账管线；休眠或离线延迟 30 分钟宽限期内恢复后自动补发（宽限期内确定未触网的网络错误每 60 秒重试），超时转为 `missed` 并发送本机通知待人工处理。账号暂停转 `missed`（`ACCOUNT_PAUSED`），SMTP/地址配置变更拦截为 `failed`（`ACCOUNT_CHANGED`）；触网后结果不明进入 `unknown`，崩溃恢复和 `scheduled.send` 均严禁自动或手动重发。
- 取消定时默认将源草稿恢复为 `editing` 回到草稿箱并释放定时资产 pin；`account.delete` 必须检查待发/已错过定时邮件并在未传 `discardScheduledSends: true` 时拒绝移除。
