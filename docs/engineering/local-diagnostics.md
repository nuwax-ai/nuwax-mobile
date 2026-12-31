# 移动端本地诊断日志接入

在 Nuwax 移动端的页面、组件或业务模块里，从 `@/utils/diagnostics/index` 导入 `trackDiagnostic` 即可。Android、iOS 和鸿蒙使用同一套调用方式。用户开启本地诊断后，事件写入本机日志，由用户选择文件导出。

本文面向在 **nuwax-mobile** 中开发业务的同事和 Agent。包含该功能的代码已合入 `feat-2026.11`；开始前先确认自己的分支包含该分支的诊断代码，并按项目 Git 约定同步，避免覆盖已有工作。业务代码复用现有接口，不需要重新接入 Bugly、DCloud 统计或单独创建日志服务。现阶段也没有自动上传或远程查询日志的能力。

可以直接把下面的话交给同事的 Agent：

> 请先阅读 `docs/engineering/local-diagnostics.md`，在当前业务的关键操作和失败分支接入 `@/utils/diagnostics/index` 的 `trackDiagnostic`。先确认现有埋点，使用固定事件名、数字状态码和必要的耗时，不记录用户数据，保持原有业务行为。按文档检查日志开关和导出结果，并明确报告哪些平台完成了真机验证。

若只是排查已经发生的问题，请用户先按下方「验证与导出」操作；开启之前的业务事件无法补录。若希望新增业务过程日志，才需要改业务代码并安装包含改动的包。普通 `console.log` 不会因为开启本功能自动进入诊断文件。

语音 ASR 链路的固定事件与字段约定见 [asr-voice-diagnostics-runbook.md](asr-voice-diagnostics-runbook.md)；拿到日志后按该手册的事件表还原失败阶段。

## 业务主动埋点

```uts
import { trackDiagnostic } from "@/utils/diagnostics/index";

trackDiagnostic("contacts.search.open");
trackDiagnostic("contacts.sync.result", { status: 200, durationMs: 240 });
```

需要记录真实耗时和异常时，在现有业务入口计时，并把日志调用放在已知成功或失败的位置。下面的例子接收一项失败时会抛出异常的列表加载操作。

```uts
async function refreshContacts(load: () => Promise<void>): Promise<void> {
  const startedAt = Date.now();
  try {
    await load();
    trackDiagnostic("contacts.list.refresh", { durationMs: Date.now() - startedAt });
  } catch (error) {
    trackDiagnostic("contacts.list.refresh", { durationMs: Date.now() - startedAt, error });
    throw error;
  }
}
```

如果现有函数用返回码表达失败，在原有成功或失败分支里记录 `status`。保留原来的异常处理、提示和返回值。

| 字段 | 用法 |
| --- | --- |
| 事件名 | 固定名称，例如 `contacts.list.refresh`。以英文字母开头，最多 64 个字符，可用字母、数字、点、下划线和短横线。 |
| `status` | 可选数字，使用已有 HTTP 或业务结果码。缺省或为 0 时省略。 |
| `durationMs` | 可选的非负耗时，以毫秒记录。例如点击开始到接口完成，或缓存读取开始到数据落表。选择一个固定起止点。 |
| `error` | 可选，传入实际捕获的异常。日志保存异常类型和平台可提取的代码栈。 |

普通事件在日志里用 `custom.` 前缀，带异常的事件用 `custom_error.`。日志会附上事件时间和当前页面路由。给异常加业务上下文时用固定事件名，账号、聊天内容、搜索词、令牌、完整 URL、请求体和响应体都应留在埋点之外。一个关键动作或一次异步操作通常记录一条，连续滚动交给下方的性能采样。

- 不要把动态值拼进事件名，也不要传异常消息、用户输入、完整请求地址或其他敏感内容作为事件名；`status` 使用不含用户信息的数字码。检查异常栈可能包含的敏感信息后再分享导出文件。
- `error` 应传捕获到的异常对象，不要额外拼接业务数据。异常摘要及可提取的栈因平台和异常类型而异，并不保证包含异常消息或完整堆栈；原生崩溃另见下文。
- 路由在调用时获取；异步操作完成前如果页面发生切换，记录的可能是完成时的页面，而非操作开始的页面。
- 埋点需要先同意 App 隐私协议并在设置中开启本地诊断；未开启、不可用或不支持的平台不会写入。H5 和小程序调用为无记录行为。日志失败不会改变业务结果，不能依赖它实现业务逻辑。
- Android 对相同的 `custom_error` 事件、路由、状态码和异常摘要做约 10 秒去重；短时间内复现多次不能据日志行数推断发生次数。

```text
2026-12-03T19:40:12.123+08:00 custom.contacts.sync.result status=200 route=pages/union-record/union-record duration_ms=240
```

## 消息未读角标排查

按复现时间搜索导出日志中的 `custom.im.unread.`，对照下列事件。字段仅包含汇总数字和固定状态。

| 事件 | 排查字段 |
| --- | --- |
| `im.unread.total` | 总数请求结果、服务端总数 `total`、联系人申请数 `contacts`、消息角标 `badge`、降级标记 `degraded` 和能否参与对账 `comparable`。 |
| `im.unread.list_refresh` | 会话刷新结果、已加载页数、原始非免打扰未读合计 `raw_unread`（未知为 `-1`）及是否还有下一页。两个刷新事件的 `recheck=1` 表示由未读对账触发。 |
| `im.unread.list_display` | 消息页可见时的角标、原始未读和已加载的非免打扰会话展示未读 `shown_unread`。`mismatch=1` 表示展示值不同，结合 `has_more` 和 `list_ready` 判断列表是否完整。 |
| `im.unread.read_report` | 已读上报结果、发起时机（会话打开期间或离开时）、限流和降级标记。 |

若出现 `badge=1 raw_unread=1 shown_unread=0`，向前找已读上报事件，查看上报是否确认、失败或限流。若列表完整且 `badge` 与 `raw_unread` 不同，检查两次刷新是否有 `recheck=1`，以及补拉结果。日志不含账号、会话 ID、消息内容或已读序号。

## 复用页面性能采集

消息、智联录和底部导航已经接入。其他列表可以从同一模块创建采集器，传入该页面的实际路由。

```uts
import { createListDiagnosticPerformance } from "@/utils/diagnostics/index";

const listDiagnostics = createListDiagnosticPerformance("/pages/example/example");
```

| 加到已有回调的位置 | 调用 |
| --- | --- |
| 页面初始化，读取缓存和首个请求之前 | `listDiagnostics.start()` |
| 缓存赋给界面状态之后 | `listDiagnostics.dataReady("cache", cachedRows.length)` |
| 首次接口结果赋给界面状态之后 | `listDiagnostics.dataReady("network", rows.length)` |
| 可见列表的滚动回调 | `listDiagnostics.scroll(Date.now())` |
| 页面或页签隐藏 | `listDiagnostics.stopScroll()` |
| 页面卸载 | `listDiagnostics.dispose()` |

底栏内嵌页可沿用 [消息页的 `useMainTabLifecycle` 接法](../../pages/message/message-content.uvue)，普通页面使用自身的显隐和卸载回调。帧调度由应用入口统一配置。

| 日志事件 | 读取方式 |
| --- | --- |
| `custom.perf.list_initial_data` | 消息、智联录和聊天首屏分别记录缓存与接口的首次结果。`list_instance` 区分同路由的页面实例，`rows` 是数据总数，`rendered_rows` 是首批提交给列表的行数。`source_ms` 是读取缓存或等待接口的时间，`prepare_ms` 是收到数据后的本地处理时间，`flush_ms` 是提交到 Vue 更新的时间，`ui_commit_ms` 是页面初始化到这次更新的总时间。按 `foreground` 区分回前台轮次，聊天首屏的 `stage` 表示提交前是可见、预热还是隐藏。 |
| `custom.perf.chat_entry` | 每次进群一条，列表揭幕时写出；到页面卸载仍未揭幕的也在卸载时写出，`reason=none`。`list_instance` 对应 `chat_lifecycle` 和首屏记录。`trigger` 区分首次加载（`entry`）、手动重试（`manual`）和重连补拉（`reconnect`），`entry` 区分页面进入和预热（`pull`）。`source` 是首屏数据来源：内存 `memory`、磁盘快照 `disk`、网络 `network`。`target` 是进入目标：贴底 `bottom`、未读定位 `unread`、跳转定位 `jump`。`reveal_ms` 是页面显示到列表揭幕，`layout_ms` 是页面显示到列表首次量到尺寸，`indicator_ms` 是「加载中…」在页面显示之后的可见时长，三者都从页面 onShow 起算，`-1` 表示没有发生。可见空白是 `reveal_ms` 减去 `layout_ms`，不低于 0。`reason` 是揭幕路径：原生贴底 `native`、两次布局探测 `probe`、原生滚动通知 `scroll`、贴底确认 `confirm`、重设锚点 `anchor`、跟随补滚 `follow`、跳转兜底 `jump`、加载失败 `error`。`info_ms` 是等待用户资料的时间，`paint_ms` 是缓存落位或鸿蒙首帧放行的等待。不含会话 ID 和消息内容。 |
| `custom.perf.chat_flush_degraded` | 同一次前台会话中，15 秒内连续两次独立的聊天 Vue 更新超过 500 ms 时记录一次，覆盖首屏与历史窗口更新。可见会话触发时进入聊天渲染和媒体资源保护。默认智能体会话继续预热。用 `list_instance` 和 `foreground` 关联聊天首屏和窗口日志。 |
| `custom.perf.list_scroll` | 一次采样输出一条汇总。按 `list_instance` 对应到首屏，包含平均、最大帧回调间隔以及达到 34 ms 的次数。用它排查可感知的停顿，实际渲染帧率需用设备工具测量。 |
| `custom.perf.ios_gesture_resume` | iOS 同一场景从后台返回时，`pan` 记录尝试复位的 uni 列表拖动识别器数，`touch` 记录仍带旧触点的 uni 点击和长按识别器复位数，`remaining` 记录操作后立即检查仍符合条件的数量。只处理已启用且处于失败或取消状态的识别器。次数不代表故障或修复成功，需对照首个纵拖的 `events` 和原生偏移。 |
| `custom.perf.ios_scroll_gesture` | iOS 消息列表、聊天正文与智联录在纵拖或取消时记录。方向为手指移动方向，`locks` 为起止时页面是否禁止纵滚，`events` 是手势期间的滚动回调数。按下、约 120ms、结束时向主线程异步请求 `before`、`during`、`after`，各值按下划线分隔，依次为原生滚动开关、拖动识别器开关、识别器状态值、纵向偏移和最大纵向偏移（点）。短手势无中段为 `short`，非数字状态不可推断开关。每个列表记录后间隔 600ms，回前台重置。请在列表中间分别上下拖动，避免把边界、自动定位或取消当成滚动失效。无需记录触点坐标。 |
| `custom.perf.pull_gesture` | 消息列表下拉智能体。用 `interaction` 串联 `start`（开始时是否已挂载、已初始化）、`wait` / `ready`（等待和就绪）、`commit`（开始展开）和 `entered`（展开结束且列表仍在前台）。`generation` 对应 `chat_lifecycle` 的预热组件代数。`rejected` / `aborted` 的 `reason` 说明入口拒绝或退出原因。`fallback` 记录回退原因，`fallback_opened` / `fallback_failed` 记录独立页面的跳转回调。`short`、`retreat`、`cancel` 分别表示距离不足、越线回拉和手势取消。`preview` 表示开始时使用轻量预览，`missing_shell` / `missing_chat` 表示移动期间曾取不到外层或已经请求挂载的背层节点。移动期间只在内存汇总，`moves` 和 `peak_px` 分别为移动事件数和最大位移。节点和动画状态不能证明设备实际绘制了消息内容。 |
| `custom.perf.message_navigation` | 三端聊天返回、主页面加载、显示、隐藏和卸载。按 `owner` 识别同进程内的根页面，`depth` 是页面栈深度，`shells` 是栈中主页面数，`top` 只记页面类别。`stack` 按从下到上的顺序记录最后 8 层，s 为主页面，c 为聊天，o 为其他页面。例如 scs 表示聊天之上又出现主页面。 |
| `custom.perf.conversation_viewport` | 消息列表挂载、显隐、卸载、视口测量及 Android 下拉挂载结果。按 `owner`、`list_instance` 和 `foreground` 对照会话行数、渲染窗口、实测位置与裁剪情况。 |
| `custom.perf.conversation_avatars` | App 消息列表头像汇总，用 `list_instance` 与首屏、滚动事件对齐。`stage` 标记列表显示、隐藏、回前台或定时汇总。记录图片层数、待加载数和峰值，加载成功、失败、取消、最长耗时，以及页面级缓存和待重试数量。 |
| `custom.perf.im_work` | 采样预加载会话创建／重建／复用、消息列表刷新和头像地址解析／回填、聊天历史初始化／翻页／合并、已读回执、智能体标记重算和媒体刷新。每种工作每次回前台先记一笔，后续同一实例按 8 秒节流。 |
| `custom.perf.chat_memory` | 鸿蒙聊天活动触发的进程采样。首次触发时采一次，此后约每 5 秒采样，最后一次聊天生命周期、窗口或投票事件后继续约 60 秒。进入后台或关闭诊断即停止。`idle_ms` 表示距最近一次相关事件的时间。 |
| `custom.perf.request_volume` | Android、iOS 和鸿蒙按固定接口类别汇总统一请求层 `useRequest` 已完成的请求。`completed`、`failed` 为完成数和网络失败或 HTTP 400 以上的数量，`slow` 为耗时至少 2 秒的数量，`max_ms` 为最长耗时。每个类别首个完成事件立即记录，后续最多每 10 秒随完成事件汇总，不启动计时器；低频请求的待汇总数据要等下次同类别完成。直接调用 `uni.request` 的其他路径不在统计中，也不记录 URL、请求参数或内容。 |
| `custom.perf.chat_dom_release` | 鸿蒙聊天离屏节点释放队列的批次采样。`stage=queued` 的 `pending` 为排队节点数，`stage=flushed` 为本批处理前的节点数；`processed` 是释放回调正常返回的次数（包含重复节点的幂等跳过），`skipped` 是重新连接而跳过的节点数，`failed` 是释放回调抛异常数。`wait_ms` 是该批等待时长，`run_ms` 是本批处理时长。入队和成功处理各最多每 8 秒记录一次，失败批次立即记录；不新增定时器，不记录消息或节点内容。 |
| `custom.perf.pull_chat_target` | 鸿蒙下拉聊天的预热决策。`generation` 对应聊天预热代数。`action=create` 表示首次加载或恢复（`initial`、`restore`），`replace` 区分会话、类型或对端身份变化（`conversation`、`type`、`peer`），`reuse` 表示仅更新名称或头像（`presentation`）。不记录目标 ID、地址、名称或头像。 |
| `custom.perf.vote_chat_return` | 投票卡发送后回到群聊。`back` 和 `delta` 记录退栈层数，`blocked` 表示退栈失败，`open` 表示栈中未找到目标群。 |
| `custom.perf.chat_lifecycle` | 按 `list_instance` 关联会话初始化、显示、隐藏、回前台和销毁。预热入口用 `generation` 对应 `pull_chat_prepare` 或 `pull_chat_reuse` 的 `items`。可对照 `rows` 和 `live` 观察单实例的数据量与当前已初始化的实例数。 |
| `custom.perf.chat_window` | 按实例汇总消息行渲染窗口。记录当前行数和采样窗口峰值，以及行键新增、移除、复用换绑的次数。`retired_rows_total` 为实例累计释放的行绑定数，覆盖离窗和同一消息的数据对象替换。每 8 秒随列表更新汇总，隐藏或销毁时结算。 |
| `custom.perf.chat_history_anchor` | 长历史滚动停稳后记录首条可见消息索引，以及常驻、恢复、淘汰行数与历史原始记录体积。按 `list_instance` 和 `foreground` 与窗口采样对齐。 |
| `custom.perf.chat_history_page` | 历史翻页的请求等待 `source_ms`、本地插入与定位准备耗时 `apply_ms`，以及返回条数和结果。正常页每 8 秒抽样。失败或本地准备至少 500ms 时立即记录。 |
| `custom.perf.im_add_buddy` | 添加伙伴页记录搜索与提交，包含用户或智能体页签、结果类型、结果条数、耗时和回前台轮次。 |
| `app_memory_warning` | 系统交付的 App 内存告警。平台提供告警级别时用 `status` 记录。 |
| `custom.perf.app_memory` | 三端前台页面显示、回前台，以及 Android 与 iOS 聊天窗口活动共用 15 秒节流，内存告警可立即采样。按路由、`trigger` 和时间关联已有事件。Android 记录 Java 堆用量和上限、原生堆分配量及可用时的 PSS，iOS 记录 footprint 和 RSS，鸿蒙复用上述 VM、原生堆和进程指标。单位为 KiB，不同口径不能相加。 |
| `custom.perf.tab_response` | 记录已提交的底栏切换或双击定位未读。`from` 为来源路由，`queue_ms` 为合并密集点击时的等待，`handler_ms` 为切换处理时间，`ui_commit_ms` 为被采样输入到 Vue 更新提交的总时间，`coalesced` 为本次切换合并的其他待处理输入数。 |
| `custom.perf.conversation_list_tap` | 消息会话行的按下、抬手、取消、后备点击、激活与拦截。抬手的 `pressed=1` 表示已触发行点击态，`reason` 说明手势判定或拦截原因。用本地 `interaction` 序号关联后续跳转。`blocked` 和 `navigation_guard` 附带与 `message_navigation` 同口径的来源主页面和栈快照，后者结合 `visible`、`disposed`、`background`、`session_current`、`shell_visible` 和 `tab_active` 判断拦截时的页面状态。日志不包含会话 ID、触摸坐标或聊天内容。 |
| `custom.perf.conversation_navigation` | `entry` 区分会话、群组、联系人和团队。`stage` 区分发起跳转、拦截重复操作、重试、跳转成功、失败和取消。成功回调 `opened` 即释放请求锁，上屏另看聊天页显示记录。`chat_on_top` 表示聊天已在栈顶，拦截列表重复进页。`complete_without_result` 表示仅收到完成回调。活跃列表再次点按时，`stage=recovered` 记录被释放的超时操作，区分尚未发起跳转（`prepare_timeout`）与未收到任何回调（`route_timeout`）。旧版本还可能记录等待来源页隐藏超时（`hide_timeout`）。消息会话行通过 `interaction` 关联点击日志。`duration_ms` 从接收操作起算。日志不包含会话 ID 或目标 URL。 |
| `custom.diagnostics.export.finished` | `status=1` 保存成功，`2` 用户取消，`3` 保存失败。`files` 为选中的原日志数量。 |

头像汇总在显示或回前台时立即记录一次，约 750 ms 后再汇报首轮活动。后续头像活动按 4 秒合并，列表隐藏时结算，静置期间不持续写日志。`layers` 只统计已绑定头像地址的图片层，`load_max_ms` 从绑定图片到收到加载结果，包含网络、解码及派发等待。`image_max_px` 是期间加载事件上报的最大像素数，用于识别大图。进程 RSS/PSS 和 ArkTS 堆趋势需与同一时段的设备采样对齐。

`chat_window` 的计数来自模板的消息行键。原生节点释放以及堆和共享映射的内存使用量，以同一进程、同一时间段的设备采样为准。鸿蒙可记录 `hidumper --mem <PID>`，Android 可记录 `adb -s <设备> shell dumpsys meminfo <包名>`。复测时在进入会话、到最早消息、快速回到最新、退出后静置这四个时点记录采样时间和 PID，再按日志中的 `list_instance` 和 `foreground` 对齐。

`im_work` 的 `rows` 是操作开始时的列表行数，`peak_rows` 和 `calls` 是当前采样间隔内的峰值与调用次数。`items` 和 `queued` 按 `work` 表示相关输入或队列的大小。

| `work` | `items` | `queued` |
| --- | --- | --- |
| `pull_chat_prepare` / `pull_chat_reuse` | 预加载组件代数 | 0 |
| `conversation_refresh` | 头像地址缓存条数 | 待刷新行数 |
| `avatar_resolve` / `avatar_refresh` | 地址缓存条数／待刷新行数 | 待重试数 |
| `chat_history` / `chat_agent_marks` | 已读缓存行数 | 页面持有的 UI 定时器数 |
| `chat_prepend` / `chat_merge` | 本批输入消息条数 | 页面持有的 UI 定时器数 |
| `chat_read_status` | 本批回执条数 | 合并前已读缓存行数 |
| `chat_media_refresh` | 延后解析的媒体行数 | 页面持有的 UI 定时器数 |

## 消息标题和底栏可见，列表空白

1. 沿 `message_navigation` 查看返回动作和主页面交接。`close_back` 和 `close_to_tab` 是聊天组件请求关闭，`back_api` 和 `back_system` 区分返回回调来源，`back_handled` 表示本页消费返回。`relaunch` 是切换底栏时找不到主页面发起的重建请求。`load_tab` 表示根页带 tab 参数加载。无所属根页的事件用 `owner=0`，只根据实际的 load、show、hide、unload 和列表 mount、dispose 判断交叠。
2. 按 `list_instance` 对齐 `list_initial_data`、`conversation_avatars` 和 `conversation_viewport`。可见约 350ms 后采样，异常时隔 250ms 复核。三端 `w/h/y/visible/body_h` 依次为视口宽、高、顶边、与窗口纵向相交的高度、整表内容高度，单位为逻辑像素。`tracked` 是业务层位置，`offset` 根据视口与内容顶边算出，`scroll` 读取元素 scrollTop，鸿蒙用 -1 表示不读取。
3. `state=zero/offscreen/no_body` 指向布局。连续两次父区域可见高度 `parent_visible` 稳定、列表有数据且宽度正常但高度为零时，只切换一次 flex 布局，复核结果看 `after_fill`。`disagree` 表示两个实测位置不一致。`gap` 表示渲染范围 [start, end) 与视口完全错开，两次稳定确认后只更新窗口，再看 `after_restore` 是否回到 `ok`。隐藏、退后台、卸载会取消延时检查。即使关闭诊断，窗口纠正仍有效。
4. Android 额外对照 `before_attach`、`attached/attached_retry/attach_failed` 和稳定后的测量。`lp_h` 是列表布局参数，负值可能为自动尺寸。`native_h/parent_w/parent_h/clip_w/clip_h/native_y` 以物理像素记录列表高度、直接父层尺寸、原生可见矩形和滚动位置。挂载瞬间尺寸可能为零，重点看稍后是否仍有 `native=parent_zero/zero/clipped/hidden/detached`。逻辑窗口 `state=ok` 仍可能被原生层裁剪，矩形正常也不能排除遮挡或绘制异常。

## 普通 IM 离线推送注册排查

复现前开启本地诊断。导出后按时间对照下列事件和 IM 设备注册、云函数投递结果。

- `custom.im.push.cid.resolve` 记录 SDK 取号结果。状态 0 表示取到 CID，1 表示返回空值，2 表示失败回调，3 表示调用异常。`cached`、`changed`、`force` 分别表示已有缓存、CID 变化、强制重报。
- `custom.im.push.cid.report` 记录注册耗时和结果。`attempt=1` 是首次注册，`attempt=2` 是延迟补报。状态 0 表示 IM 接口确认成功，1 表示业务响应失败，2 表示请求异常。`background` 表示请求发起时 App 是否在后台。
- `custom.im.push.cid.retry` 的 `stage=scheduled` 表示已安排一次补报，`stage=skipped` 表示执行前会话、域名或 CID 已变化，或已有更新的上报。系统冻结或终止进程时，补报定时器可能无法执行。

这些事件只记录状态、耗时和标志位。核对具体投递目标时，从有权限的 IM 和云函数日志按同一条消息的时间关联。

## 消息与全屏通话排查

复现前开启本地诊断，在同一进程内退后台、同时发送普通消息和单人音视频邀请，再由拨打端结束；前台和后台分别复现并记录两端操作时间。导出接听端日志，按时间对照 `app_background`、`app_foreground` 和以下事件：

- `custom.im.socket.lifecycle`：普通 IM WebSocket 暂停／恢复时的状态和连接代次。退后台会主动关闭这条连接；代次仅在本进程内有意义。
- `custom.im.message.receive` 与 `custom.im.message.dispatched`：普通 WS 消息收到、尝试发送 ACK 和同步分发完成；`kind` 区分普通消息、单人通话和会议邀请，`ack=1` 仅表示适配器接受发送，不证明服务端收到或消息已落盘。分发完成也不代表每个订阅者或界面处理成功。日志没有消息标识，只能按时间和顺序观察，不能精确匹配并发消息。
- `custom.im.push.receive`：JS 收到的推送类别、点击／接收以及相邻重复事件是否被过滤。系统或原生层直接处理且未交付 JS 的推送不会出现在这里。
- `custom.voip.signal.ws`：普通 IM WS 收到的单人通话控制信号类型。原生通话使用独立连接，不能以此事件缺失判断服务端未发送。
- `custom.voip.native.drain`：JS 每次取出的原生事件数量；`scope_discard` 表示业务事件因会话范围不符而丢弃。`snapshot` 记录状态、是否被状态机接受、是否为首次通话、原生来电 UI 标志和收到时是否已过 `expiresAt`（`expired=1`）；`ended` 记录结束事件与当前通话是否匹配。事件时间为 JS 取出时间，并非原生接收时间。

补充的媒体时间线（`custom.media.*`）使用 `kind=call/meeting` 区分单人通话和会议。`attempt` 是该类型在当前进程中的临时序号，`0` 表示无法关联；重启后会重置，不能跨设备关联。`dial` 是一次拨号操作的进程内序号，用于关联拨号开始与结果。

- `session.start` / `session.start_result`：本机拨打或会议入会开始，及拨打请求的派发结果。`dispatched` 不是对方已收到；`pending`、`busy`、`stale` 和 `snapshot_rejected` 分别表示已有拨号进行中、已有通话、异步结果过期和状态快照未被接受。
- `signal`：本机接听或结束操作，以及 JS 收到的会议邀请／已处理信号和原生会议邀请操作。`connection` 记录单人通话媒体连接、远端媒体准备和重连事件。`session.state` 记录应用层前后状态与耗时；会议的 `connecting` 和 `connected` 分别代表入会中和原生媒体已连上。会议错误 `reason` 只输出固定类别，`native_error` 不包含原始错误内容。
- `presentation`：应用页面显示或隐藏，不等于系统全屏界面已关闭。`session.end` 记录原生本地结束或会议断开请求；会议断开可能由业务主动退出或连接校准触发。
- `native`：独立原生诊断缓冲记录的信令匹配、控制连接生命周期、来电入口、过期观测、业务队列溢出／清空以及部分平台界面事件；`action` 为已知通话控制类型，`background` 是原生观测时的状态（`-1` 为未知），`duration_ms` 是原生观测到 JS 取出的延迟，`value` 是按阶段解释的数字值（毫秒、重试间隔或状态码）。`stage=diagnostic_queue result=overflow` 的 `count` 表示诊断缓冲自身丢弃的记录数；`stage=queue result=overflow` 的 `category` 是被丢弃原生事件的白名单类别，`other` 表示不在白名单。`reset_requested` 表示应用请求重置，并不证明原生队列已清空；`reset` 表示原生层观察到非空队列被重置。Android 的 `presentation visible/hidden` 是原生 Activity 显隐，鸿蒙的 `requested/failed` 是拉起原生界面的请求／失败，不代表页面已显示或关闭。

鸿蒙会议后台单向无声时，按 `attempt` 查找 `custom.media.meeting.audio`，对照切后台时间和对端实际听感。原生接管且开麦时，采集状态变化和约每分钟的采样会留下记录。日志不含音频。

- 刚退后台就失声时，先查 `handoff_request`。其中 `owner` 为当前音频归属或切换阶段，`native` 表示原生接口可用，`mic` 表示开麦状态，`allowed` 表示最近一次网页上报的麦克风发布权限。正常从网页转到后台时，`web_left` 表示网页已离开，`native_ready` 表示原生已连上。开麦时还要查后续 `flow`。切回前台打断原生启动可见 `handoff_cancel`，切换异常查 `handoff_failed`。连续入会时也要检查上一场是否中途切回了前台。
- `task_cancel`、`task_suspend`、`task_active` 记录系统长时任务变化。`av_failed` 和 `av_reactivated` 分别表示系统通话会话操作失败和重新激活成功。
- `interrupted` 表示系统中断、任务不可用或录音受限，`stream_muted` 表示采集流静音。`capture_stalled` 表示连续多个采样窗口没有回调，`missing` 为窗口数。`capture_rebind` 和 `capture_resume` 记录恢复尝试，后续应核对 `flow` 和计数变化。`mic_failed` 时保留收听。
- 比较同一次原生连接内的累计帧数。`tx` 是本地写入成功的帧数，`signal` 是其中超过幅度阈值的帧数，`rx` 是接收帧数。`tx_stalled` 表示有采集回调但写入计数停滞。`quiet` 表示信号计数持续不增长，正常安静也会出现。本地写入成功无法证明对端收到了声音。

鸿蒙一对一语音通话查找 `custom.media.native stage=microphone`。用 `native_attempt` 区分本进程内各次原生通话，`background=1` 表示采样时主窗口和通话窗口都在后台。`result` 与上面的会议采集状态同义，`tx`、`signal`、`rx` 仅在采样事件中出现。首次 `capture_stalled` 后检查 `capture_rebind` 或 `capture_resume`，再确认 `flow` 和讲话期间的计数。连续两次尝试仍无回调会出现 `mic_failed` 和本机麦克风提示，收听保持。回前台或再次手动开麦可重新尝试。系统打断和主动静音期间不主动恢复采集。

Android 单人通话单向无声时，按时间查找 `custom.media.native stage=microphone`，再用 `native_attempt` 聚合同一次原生通话。该序号在进程内递增，独立于 JS 的 `attempt`，仅供本机排查。开麦、掉轨和重连会各自记录触发原因。按 `try=1/2/3` 依次核对。

- `permission_denied` 表示应用无录音权限。 `foreground_ready/timeout/denied/failed` 分别对应麦克风前台服务就绪、超时、被系统拒绝和其他失败。
- `sdk_enabled/denied/device_missing/failed` 表示调用 LiveKit 开麦的结果。 `track_published` 或 `track_present` 表示本机观察到未静音的发布轨道，实际对端收声仍需结合媒体统计核对。
- `track_lost` 表示此前就绪的本地麦克风轨道被撤下。 `ready/unavailable` 表示本轮恢复成功或失败。导出包含固定状态和数字。

单人通话跨端停铃排查新增以下 `custom.media.native` 观测（当前 Android 原生会记录；其他平台的已有阶段见上文）：

- `stage=control`：原生独立控制连接的生命周期。`opened` 已建立 WebSocket、`authenticated` 已通过 1001 鉴权、`rejected` 被 1002/9000 拒连（`value` 为 opcode）、`failed`/`closed` 连接失败或关闭（`closed` 的 `value` 为关闭码）、`heartbeat_timeout` 心跳超时主动断开、`retry` 即将按 `value` 毫秒退避重连。对照 `app_background`/`app_foreground`、`presentation` 可判断 PC 接听前后原生控制连接是否在线或正在重连；控制日志缺失或断连不代表服务端一定发送过 `voip:answered`，仍需结合后端日志。
- `stage=incoming`：单人邀请进入原生响铃的来源与结果。`ws` 表示来自在线控制连接、`push` 表示离线推送验证后进入（可对应服务端短时路由缓存/离线投递窗口），`busy` 表示已有其他通话，`ignored` 表示重复、过期或已记录终态而被忽略。
- `stage=signal`：除既有 `matched`/`unmatched`/`missing_conv` 外，新增 `answered_elsewhere`（匹配到 `voip:answered` 且按异地接听收尾）、`answered_ignored`（收到 answered 但当前状态/角色不处理或 `userId` 不匹配）、`caller_connecting`（主叫侧进入连接中）、`early_terminal`（终态信令先于当前通话到达并记入终态）和 `conv_mismatch`（`callId` 与本机当前通话相同但会话坐标不同而忽略）。
- `custom.media.native.signal_match`：紧随 `stage=signal` 的 `matched`、`unmatched` 或 `missing_conv` 记录，包含对应的 `result`、`action`、`background`，以及 `local_state`（`none` 表示当时没有当前通话）以及 `conv_id_match`、`call_id_match`、`msg_id_match`。各 ID 独立比较，仅输出 `same`、`different`、`missing_signal`（信令缺少）、`missing_local`（本机缺少）或 `missing_both`（两边都缺少）。信令带有 `callId` 时，`msgId` 一致也不会覆盖 `callId` 不一致的结果。
- `custom.media.native.signal_ids`：本地诊断开启且信令属于当前登录会话时，记录可直接用于后端查询的 `conv_id`、`call_id`、`msg_id`。`side=signal` 是收到的信令，`side=local` 是当时 App 的当前通话。仅输出存在且符合 ID 格式的字段，值保持原样。可与相邻的 `signal_match` 对照判断哪一项不匹配。
- `stage=expiry`：本地响铃计时观测。`scheduled` 已安排过期计时（`value` 为计划剩余毫秒）；`timer` 计时触发结束（`value` 为触发时超时毫秒）；`overdue_ui`、`overdue_resume`、`overdue_foreground`、`overdue_control` 分别表示持有当前响铃快照的 UI 轮询、原生页恢复、应用回前台、控制连接重新鉴权时发现墙钟已超过 `expiresAt`（`value` 为已超时毫秒）；`paused` 表示本次通话从 adopt 至今的墙钟增量比 `uptimeMillis` 增量多出至少 1 秒（`value` 为差值毫秒，用于识别息屏/深睡/冻结造成的定时器暂停）。当前这些 `overdue_*`/`paused` 仅记录观测，不额外改变既有收尾行为。
- `stage=presentation result=notification_only`：后台来电未显示原生接听 Activity，仅发布通知/横幅作为兜底（如悬浮窗或全屏限制）。

若响铃结束前没有任何 `stage=signal` 的 answered 记录，而 `stage=expiry result=timer` 或 `overdue_*` 出现，说明 App 未收到停铃事件并靠本地兜底收尾：先看 `control` 是否断线、`incoming` 是否为 `push`（路由缓存窗口），再核对后端 `[IM-CALL] 接听通知` 与 `[IM-CUSTOMEVENT]` 的在线设备/发出帧数和 PC 端 `/calls/answered` 结果。`stage=signal result=unmatched` 与后端目标设备包含本机并存时，优先检查 `conv_mismatch`、`early_terminal` 等子类以及本机的 `voip.native.snapshot` 时间线。

原生诊断缓冲不占用业务事件队列；应用刷新本地诊断状态或修改开关时同步原生采集，关闭后清除缓冲。其记录需要 JS 运行后取出并写入文件；`custom.media.native` 的 `scope=current` 表示与当前原生会话范围一致，`scope=previous` 表示初始化前或其他范围的脱敏事件，不能认定属于当前通话；不输出实际范围标识。旧范围业务事件仍会被隔离。Android 推送冷启动时，原生通话在后台读取本地诊断授权文件。确认已开启后，JS 尚未运行期间的原生阶段会进入独立缓冲（最多保留最近 128 条，超出丢弃最旧记录）。JS 确认采集状态后再取出诊断缓冲，不延迟业务事件分发。授权读取完成前的部分原生阶段和业务埋点可能缺失。关闭本地诊断会清空缓冲并停止后续记录。`custom.media.native.status` 的 `requested` 只表示启用调用已提交，`unavailable` 表示调用失败，不能用缺少原生事件推断信令未到。重置产生的脱敏事件可以在后续初始化时取出；如果退出后没有重新初始化、进程结束或诊断开关关闭，仍可能无法保存。进程被杀、JS 未恢复、队列重置或旧基座不支持时可能没有记录，不能将缺失视为未收到信号或未发生溢出。原生信令日志还不包含通话关联序号，多个并发会话需谨慎按时间分析。设备间时钟可能不一致，不能用跨设备时间差直接计算信令耗时。

这些埋点不含账号、消息内容、会话或通话标识，适合对照单次复现，无法精确关联高度并发的多个通话。JS 取出数量不包含此前已溢出或重置的业务事件；日志缺失也可能是后台调度、进程终止、系统推送未交付或日志未及时落盘，不能据此单独断定丢包或队列被冲掉。信令匹配不等于完成状态变更；部分平台的原生 UI 实际关闭仍需平台日志或设备抓取辅助确认。

Android 日志写入由后台队列按提交顺序处理，时间仍为事件发生时的本机时间。队列最多等待 512 条，满时丢弃新日志并在后续写入 `custom.diagnostics.queue_overflow` 的 `count`；该数量只表示诊断日志丢弃，不表示业务消息丢失。回前台刷新、切换开关、列表、删除和导出文件操作都在后台执行。列表、删除和导出只在后台等待此前排队的记录，超时可能返回空列表或操作失败，可稍后重试。首次读取开关期间仅暂存应用就绪、前后台切换的事件名和发生时间，确认已开启才提交写入。关闭采集会使此前尚未写入的记录失效，进程异常退出时未落盘的记录也可能丢失。

iOS 和鸿蒙共用异步文件队列。运行日志按约 4 KiB 或 750 ms 合批，跨日、退后台或收到 `app_error`、`page_error` 时也会提交当前批次。写入、轮转、读取、删除和导出前的文件检查按顺序执行，消息和通话无需等待文件操作。最多保留 32 个待处理的运行日志批次，队列满时丢弃新批次，单条超过 28 KiB 也会丢弃。后续写入的 `custom.diagnostics.queue_overflow` 用 `batches` 记录丢弃批次数，超长单条按一批计。关闭采集时跳过未开始的旧批次，正在写入的操作完成后再清目录。首次确认开关前只暂存应用就绪和前后台切换时间，早期业务日志可能缺失。系统立即挂起或终止进程时，已提交的日志也可能来不及写入。系统后续交付崩溃报告时先保存正文，再尝试追加已落盘的最近 40 条事件。缺少这些事件不代表没有发生崩溃。

## 鸿蒙聊天内存对照

开启诊断后先在消息页记录起点，固定一组会话反复进出，退出后停留在前台至少一分钟。再分开测试只改票和进群改票后返回。用同一进程的退出样本、静置样本与峰值比较，覆盖安装、重启和手动垃圾回收要分别标注。诊断关闭时不采集，不主动触发垃圾回收。

`vm_used_kb` 和 `vm_total_kb` 是调用线程所在 Ark 虚拟机的已用和总堆大小，`vm_limit_kb` 是首次采样时查询到的该虚拟机堆上限，进程内缓存一次；`native_alloc_kb` 是分配器报告的进程原生已分配量。API 20 及以上异步读取 `rss_kb`、`pss_kb`，不支持或读取失败的字段省略。这些数值有重叠，不相加。对齐 `chat_lifecycle` 的初始化和销毁、`pull_chat_target` 的代数及原因、`request_volume` 与 `chat_dom_release` 批次和投票事件。组件卸载、RSS 升高或某一次回落均不足以独立判定是否泄漏。

## 聊天投票卡片闪退排查

复现前开启本地诊断，直接在群消息的同一张投票卡片上反复改选。记录操作时刻、单选或多选、是否从创建页自动进入群聊。闪退后重启，保持采集开启，导出对应时段的运行日志和崩溃日志。演示页只更新本地样例，不走下面的请求和事件。

搜索 `custom.im.vote_card`，按进程内的 `instance` 和 `step` 串起同一投票的操作。`cards` 为当前共用状态的挂载数量，包含后台页面，`pending=1` 表示有待发送的最新选择。最后一张卡片卸载后释放状态，重新挂载会分配新序号。日志不记录投票 ID、会话 ID、标题、选项、选择内容或服务端错误原文。

| stage | 观察点 |
| --- | --- |
| `mount`、`unmount` | 首张卡片开始订阅，后续卡片复用，最后一张卸载时取消订阅。 |
| `tap` | `accepted` 开始改票，`queued` 替换待提交的选择，`unchanged` 不重复提交，也可能是多选试图取消最后一项。 |
| `submit`、`detail` | `start` 发起请求，`ok` 成功，`rejected` 表示业务失败或详情无效，`error` 表示捕获异常，`stale` 表示响应已过期。完成时的 `duration_ms` 为本次调用耗时。请求失败可对照 `request_failed` 的 `group=im_vote_submit` 或 `group=im_vote_detail`。 |
| `push`、`retry` | 观察变更推送触发刷新、合并或被抑制，以及用户重试。 |
| `flush` | 详情写入后执行到 Vue 的下一次更新回调，耗时从回写开始计算。不能据此确认原生绘制完成。 |

对照同一时刻的 `app_memory_warning`、`page_error`、`native_crash` 和系统退出原因。鸿蒙文件队列异步写入，闪退前最后几条可能尚未落盘。不能以缺少完成事件认定接口失败或定位崩溃行。

## 聊天异常定位

- 三端的 `request_failed` 在失败回调中记录发起时的页面、固定接口分类 `group`、错误类别 `kind`、平台错误码 `err_code` 和 `duration_ms`。无法归类时使用 `other`。该事件不含请求地址、错误原文或消息内容。错误码与 HTTP 响应码分开记录。
- 用 `list_instance` 关联 `custom.perf.chat_entry` 和 `custom.perf.list_initial_data`。前者区分首次加载、手动重试和重连补拉，记录用户资料等待 `info_ms` 以及鸿蒙首帧放行等待 `paint_ms`；它在列表揭幕时写出，`source` 分内存、磁盘和网络，`reveal_ms`、`layout_ms`、`indicator_ms` 用来判定命中缓存的重进有没有露出加载过程，判定门槛见[响应性能验收标准](performance-acceptance.md)。后者的总耗时从本次页面初始化开始，可能包含此前失败的尝试。
- `custom.perf.chat_video` 记录播放、暂停、结束、出错和释放视频服务。对照 `custom.perf.local_media_cache` 的媒体文件写入量、包含待保存视频块的索引提交次数 `video_commits`、最长耗时 `index_max_ms` 和主动保存失败次数 `index_failures`。缓存按时间窗口汇总，多种媒体共用，不能由此推算堆内存。新视频分块最多按 8 块或 8 秒合并保存索引，暂停或关闭时提前保存。进程异常退出可能需要重新拉取最后未提交的块。
- 原生通话结束可区分正常结束、断开、媒体或系统错误等白名单原因。未知值仍归为 `other`。
- 鸿蒙崩溃报告订阅 `APP_CRASH`、`APP_FREEZE` 以及 API 20 及以上的 `APP_KILLED`（过滤 `UserRequest`、`Normal`、`AppExit`、`Upgrade`、`Uninstall`、`UserExit` 等正常退出；低版本系统按三级降级回退）。原生侧在 `onReceive` 同步阶段通过临时文件 + `renameSync` 原子落盘核心内容，再异步读取 `external_log` 补全栈帧并覆盖更新。`stack_files`、`stack_read`、`stack_failed` 分别是系统附带的文件数、成功读取数、读取失败数；仅检查 `hiappevent`（`APP_CRASH_`、`APP_FREEZE_`、`APP_KILLED_`）与 `watchdog` 允许目录内最多 4 个文件，每个读取前 128 KiB。对照 `stack_candidates` 和 `stack_frames` 查看候选和最终保留帧数，能识别时记录信号名；系统上报目录满时记录 `log_over_limit=1`，落盘确认成功后主动删除已消费的 `external_log` 防止触及 5 MB 上限。若报告因时间、删除记录、格式异常或写盘失败被丢弃，会记录脱敏的 `custom.diagnostics.crash_drop`（仅含 `reason` 和 `event_type`）。导出仍依赖系统提供有效内容。

## 自动记录的内容

- 应用前后台、页面加载和显示、应用收到的运行时错误。需要注明业务步骤且已经在代码里捕获的异常，可主动调用 `trackDiagnostic`。
- 请求错误和部分重新登录原因。可结合前后路由、认证事件和数字状态码还原触发过程。
- 系统可交付的原生崩溃，随独立的崩溃文件保存。业务只处理正常流程，原生崩溃由诊断模块捕获或从系统读取。日志包含设备型号、系统版本、App 版本和构建号，能关联到的崩溃前事件会附在堆栈之后。

Android 的 Java/Kotlin 未捕获异常可在重启后导出，报告包含栈帧、线程类别、Java 堆用量、上限和剩余空间。系统异常说明包含申请字节数时，`OutOfMemoryError` 还会记录 `oom_requested_bytes`。iOS 使用 MetricKit 读取系统后续交付的报告，保留异常类型、异常码和栈帧；定位源码行需要同一次构建中 UUID 匹配的 dSYM。鸿蒙使用 HiAppEvent（`APP_CRASH`、`APP_FREEZE` 和 API 20+ 的 `APP_KILLED` 异常退出），保留系统提供的进程内存、系统可用内存、进程存活时长、前后台、构建类型及退出原因，并在原生侧先行原子落盘后再合并异常摘要与经过筛选的栈帧；落盘完成后自动清理已消费的外部日志并通知诊断页刷新。无线覆盖安装的时间需对照安装工具日志。强制结束进程等情况可能只有退出前已经写入的时间线。

Android 本地崩溃采集针对已安装处理器后发生的 Java/Kotlin 未捕获异常；C/C++ 原生崩溃、ANR、被系统杀进程和开启采集之前的崩溃不能按这条链路保证捕获。iOS/鸿蒙的系统崩溃报告是否交付及交付时间由系统决定，不能把空列表当作没有崩溃的证明。

## 验证与导出

1. 安装含本次源码的验证包。在「我的 → 设置 → 本地诊断日志」开启采集，再复现要观察的操作。
2. 到「查看与导出诊断日志」选择文件。列表按手机本地时间分组，并按最后写入时间由近到远排序。单选、整天或多选都保存为一个 `nuwax-diagnostics-*.zip`，每次可选的原日志总大小上限为 8 MiB。需要分享时，从系统文件管理选择已保存的 ZIP。
3. 解压后打开 UTF-8 的 `nuwax-diagnostics.log`。每段以原文件名作为标题，保留完整原文和崩溃前事件。核对机型、版本及发生时间，再按事件名或 `list_instance` 查找对应的操作和耗时。
4. 要验收崩溃，在验证包复现一次后重启 App，导出对应崩溃文件。采集和导出都在手机上完成。检查异常类型、可读堆栈、文件行号或待符号化帧，以及崩溃前的时间线。

日志最长保留 7 天。Android 同一天同一构建的运行日志写满 1 MiB 后在下一条记录时轮转，仅保留当前和上一段，所有日期及构建合计最多保留 14 段运行日志。密集操作仍可能提前覆盖，复现后请及时导出当天两段。列表可以手动删除所选文件。关闭本地诊断后会停止采集，并清除 App 内保存的诊断日志。已经导出到系统文件目录的副本由用户在该目录管理。

切 tab、滚动和进群首屏的响应速度按 [响应性能验收标准](performance-acceptance.md) 判定：`pnpm perf:accept <导出的 zip 或 log>` 直接读日志并逐项给出通过与否，`--baseline` 指定上一个包的日志做同机型对比。

### IM 组合压测

Android、鸿蒙和 iOS 的日常执行按 [IM 三端性能与崩溃回归标准](im-performance-acceptance.md)，使用测试环境已有数据和「测试专用空间」群。下面的 500 项组合用于对照此前的模拟数据压测。

在同一登录会话和同一进程里连续操作，测试中间保持应用进程存活。每轮使用 500 个会话、500 位智联录联系人和一个含 500 条混合类型历史消息的群聊。

1. 从消息页打开添加伙伴，搜索测试用户，选择结果并提交，返回智联录确认结果。模拟器使用本地测试响应。验收正式包时向专用测试账号发起添加，另外核对服务端返回和智联录是否更新。
2. 在消息列表和智联录分别滚到底，再快速回到第 1 项。观察快速回滑期间有无误弹全屏会话。回到消息列表顶端后，另起一次下拉验证正常入口。
3. 打开群聊，从最新消息逐页翻到第 1 条，再快速回到最新并退出。往返切换前后台两次，最后静置 15 秒。
4. 在每段结束及历史翻页期间采集同一 PID 的内存，记录峰值、静置值和系统退出原因。对齐 `im_add_buddy`、`chat_history_page`、`chat_window`、首屏提交和应用前后台事件。从搜人到静置的任一阶段发生崩溃、端点缺失或手势误弹，全程验收失败。内存仍在逐段攀升或静置后残留明显时，保留采样继续定位。
5. 鸿蒙发行验收用候选 release 包在原故障机型上重复组合操作，覆盖原日志约 4 小时 14 分的观察窗口，并做约 17 小时的长驻对照。记录包版本、构建号和签名包校验和。

### 没找到日志时

1. 核对安装包是否包含接入代码、App 隐私协议是否已同意，以及「本地诊断日志」是否在复现前开启；开启后重新复现一次。
2. 搜索 `custom.事件名` 或 `custom_error.事件名`，确认导出的是对应日期和设备的**运行日志**；原生崩溃查看**崩溃日志**。检查调用点是否执行、事件名是否符合上面的规则。
3. 检查日志是否已过保留期限、被手动删除，或因关闭诊断被清除。高频场景还可能受文件轮转和 Android 错误去重影响。
4. 导出失败时先确认系统文件选择器或分享目标实际完成保存，再检查存储空间和目标权限；记录设备、系统、App 版本、复现时间及现象交给维护者。不要为了调试绕过用户授权。

## 后续接入日志平台

当前输出是本地文件。需要扩展日志平台时，由诊断模块维护者在事件分发入口增加适配，复用 `DiagnosticEventSink`，在适配层管理上传授权和失败处理。业务页沿用 `trackDiagnostic`。如果平台还需要接收原生崩溃，由各端的崩溃报告写入链路提供已落盘报告，在应用运行时处理。[事件分发源码](../../utils/diagnostics/events.uts)
