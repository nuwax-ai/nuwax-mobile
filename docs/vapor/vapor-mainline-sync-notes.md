# vapor 线同步主线：注意事项与回归清单

> 更新时间：2026-08-19 · vapor 线：`feat/nuwa-zhuoda-2026.07-vapor`（HEAD `a57e2e96`）
> 主线：`origin/feat/nuwa-zhuoda-2026.07`（已前进至 `fc5ce807`）
> 2026-12-08：已合入 feat-2026.12.10 主线，本次记录见 [§六](#六2026-12-08-合入-feat-20261210-主线)；§二 的差异清单以 §六 为准

## 一、为什么要继续同步主分支

vapor 线从主线（`36603849` / 合入点 `b327d594`）分叉后已独立演进了大量改动（会话详情 H5 内嵌重构、vapor 规约修复、uts 插件适配）。主线在同期继续迭代，**分叉越久，一次性合并的冲突面和语义冲突越大**。按仓库分支规范（主线定期 merge 进 vapor 线），当前是合适的同步窗口——主线新增量还小（6 个提交），越早合代价越低。

另：**DCloud 官方亦推荐使用 vapor**（蒸汽模式为其主推的 App 端渲染方向），本线投入与平台演进方向一致，值得持续维护而非临时分支。

主线本次新增（`36603849..fc5ce807`）：

| 提交 | 内容 |
|---|---|
| `5d7b8e91` | ai-msg 工具卡 name 属性值内换行清洗 |
| `35b4e416` | voice TTS 连接错误处理与停滞检测 |
| `f9315816` | voice TTS 尾部容错与超长句处理 |
| `fc5ce807` | 构建文件引用更新 + 新增组件 |

## 二、两线逻辑差异现状（2026-08-19 已核实）

**会话详情方案本体（`agent-detail.uvue`）无逻辑分叉**：与主线（`1ff8cda8` 引入）同源；vapor 侧仅多一处**附加性**增强——evalJS 失败时兜底走元素级 `UniWebViewElement.evalJS`（非 vapor 运行时主路成功、兜底永不触发，行为与主线完全一致），另加 1 行 `[AgentDetailWebView]` 地址诊断日志。

**真实行为差异清单**：

| 差异 | 方向 | 影响 |
|---|---|---|
| mermaid 预览关闭只展示源码（`8ead8824`） | vapor 独有 | App 会话内 mermaid 不出图（vapor evalJS 限制）；H5/小程序端不受影响 |
| ai-msg 工具卡 name 换行清洗（`5d7b8e91`） | 主线未合入 | 合并后生效，回归重点 |
| voice TTS 连接错误/停滞检测、尾部容错（`35b4e416` / `f9315816`） | 主线未合入 | 合并后经 vapor 壳层语音桥透传生效，需回归 |
| 样式规约改造：反嵌套 BEM 等（`b9270ca7`） | vapor 独有 | 视觉等价的等价改写，无行为差异 |

聊天链路共 31 文件 ±3980 行差异，均为上述双向提交叠加；渲染层改动（ScrollManager 重构、scroll-view 全量渲染）来自 native-math→vapor 合并系列，主线侧无对应冲突提交。

## 三、合并时的注意点

**文件级冲突面（已核实，仅 1 个文件双边都改过）：**

- `subpackages/components/ai-msg/ai-msg.uvue` —— vapor 线做过反嵌套/styleIsolation 适配，主线加了工具卡清洗。手工合并时遵守 vapor 样式规约：**后代（`.a .b`）、复合（`.a.b`）、伪类选择器在 styleIsolation 2.0 下运行时整条丢弃**，主线新样式若含此类写法需同步反嵌套。

**语义级注意（无文本冲突但行为耦合，重点看）：**

1. **voice / TTS 模块**（主线两项增强的主战场）：vapor 线 `agent-detail.uvue` 壳层直接桥接了 `voiceStreamSpeaker` / `ttsWebSocketPlayer` / `audioPlayerManager` / `asrWebSocketClient`（内嵌 H5 的原生语音桥）。合并后确认：
   - 桥接处调用签名未变（UTS 回调 arity 必须精确匹配，改签名会 error17）；
   - TTS 新增的错误处理/停滞检测在内嵌页场景下行为正常（桥是"透传"不是"重实现"，主线改动应自动受益，但需回归）。
2. **会话详情双轨架构**：vapor 线 App 端 = web-view 内嵌 H5 同页，H5/小程序端 = 原生组件（`#ifndef APP` 分支）。主线对 `chat-conversation-component` / 聊天逻辑的改动合并后：
   - App 端**不走**原生聊天链路（由内嵌 H5 渲染），改动只影响 H5/小程序端；
   - 若改动涉及「H5 端也会跑的公共逻辑」（services/utils/hooks），内嵌页同样受益，无需额外移植；
   - 若改动只对原生渲染有意义（模板/样式类），注意它不会体现在 App 端——评审时别误判为"丢改动"。
3. **公式渲染**：vapor 线会话渲染走 H5 后，App 端不再依赖公式原生链路；主线对 mathRendererCore/ratex 的改动合并进来不冲突，但 App 端收益仅限非会话场景。
4. **vapor 专属修复单向保留**：合并方向为主线 → vapor。vapor 专属提交（swiper 门控、evalJS 兜底、HX5.24 NSNumber 适配等）**禁止反向流入 basic/main**（仓库流向规则）；合并产生冲突时以 vapor 侧结构为准、主线侧功能为准。
5. **uts 插件（uni_modules）**：ratex iOS 已按 HX5.24 适配（NSNumber 桥参数）。主线若在不同 HX 版本下工作，合并后以 vapor 侧写法为准，勿回退。

## 四、合并后回归关键点

**App · Android（vapor 基座，本次合并的验收主体）**

- [ ] 冷启动日志无 `swiperItem.value.itemId` / `wrapperEl.offsetWidth` NPE（tabBar 预挂载门控有效）
- [ ] 智能体 tab 首次切换：列表正常挂载加载
- [ ] 会话详情（H5 内嵌）：历史/任务消息渲染、发送、流式输出、工具卡显示（`5d7b8e91` 正改此处，**重点**）
- [ ] 内嵌页语音：TTS 播报（连接错误/停滞场景各试一次，`35b4e416` 正改此处，**重点**）、录音 ASR 转写
- [ ] 键盘弹起顶起输入区、返回键正常退出（webViewAlive 先卸载再退栈路径）
- [ ] 长会话来回进出 ≥5 次无异常

**App · iOS**

- [ ] 需先重打自定义基座（ratex Swift 签名已变更，旧基座公式走 proxy 兜底不崩，但新插件不生效）
- [ ] iOS 26 真机：会话页来回进出 ≥5 次不崩（WKWebView 释放竞态缓解有效性）

**H5 / 小程序（原生聊天路径，主线改动的直接落点）**

- [ ] 会话详情消息/工具卡/公式渲染
- [ ] 语音播报基础链路

**基座配套**

- [ ] HX 5.24 生成的 wgt 必须配同版本基座 SDK（版本错配 = 部分模块热推不生效，表现为"代码没更新"）

## 五、遗留清理项（合并时顺手处理）

- `pages/test-webview-crash/`（iOS26 崩溃最小复现页，未注册 pages.json，验证通过后删除）
- `agent-detail` 内 `[AgentDetailWebView]` / webview 页 `[WebViewDiag]` 诊断日志（问题稳定后可降噪）

## 六、2026-12-08 合入 feat-2026.12.10 主线

**范围**：源分支 `fix/nuwa-zhuoda-2026.12-im-scroll-memory`，分叉点 `5796d9a85`（12-03 的 feat-2026.11）。源分支当天被并行会话持续推进，蒸汽线跟了六次（都不强推）：

| 合并提交 | 合入的当前分支 tip | 内容 |
|---|---|---|
| `55d59880d` | `5c69baaf2`（基于 `feat-2026.12.10@3ac1978f1`） | 源文件 280 个（101 个新增）；带来三端原生插件 `nuwax-diagnostic-logs`，以及 `nuwax-push-keepalive`（Android JobService）、`nuwax-livekit`（鸿蒙音频）、`nuwax-voip`（iOS 去个推）的原生改动——都只在自定义基座里生效 |
| `82dad152e` | `63b89e7ad` | 聊天与添加伙伴的性能诊断，8 个文件，无冲突 |
| `6d47cdc8c` | `f03df4293` | IM 长列表渲染窗口、群聊历史到顶翻页；2 个文件冲突 |
| `5030f6102` | `774647421` | 当前分支把 `feat-2026.12.10@52746124f` 合了进来：会话详情抽屉左滑跟手 + 首开后常驻缓存、输入坞语音/键盘切换图标、资料库弹窗首开掉帧治理、版本号 1.4.6、鸿蒙 VoIP 后台接听与 rtc 返回类型；19 个文件，1 个文件 2 处冲突 |
| `3111ae7b4` | `14ab37ad7` | 当前分支把 `feat-2026.12.10@298b65319` 合了进来：PR #48 把 `chat-view.uvue` 拆成门面 + 16 个 runtime 模块 + 9 个 model 模块 + 4 个 scss，PR #49 / #50 的工作流与钩子脚本；另有会议音频输出选择（弹层 + 播放静音 + 选中图标）、鸿蒙 VoIP WebRTC 音频路由。70 个文件，2 个文件冲突 |
| `f47fcb538` | `81252fbc6` | 历史消息窗口的 flush 观测（纯诊断逻辑 + 两份单测）。4 个文件，无冲突、无需适配 |

**`feat-2026.12.10` 已跟平**：`52746124f` 之后的 4 个提交（`b49cdaa0e`…`f83c2b348`）随 `14ab37ad7` 进来了。12-08 晚核对两端：`feat-2026.12.10` 在 origin（GitHub）与 gitlab 都是 `298b65319`，当前分支 `fix/nuwa-zhuoda-2026.12-im-scroll-memory` 两端都是 `81252fbc6`，蒸汽线都已包含。

**冲突**：第一轮 18 个文件 30 处，按「蒸汽侧结构、主线侧功能」解决，明细见合并提交说明。后两轮的冲突都是 `defineOptions({ styleIsolation: 'app' })` 与主线新增 import 相邻（保留两者）和 `knowledge-select-sheet` 的页签挂载策略（主线把「打开即挂相邻页」改成「只挂当前页、滑动预览时再挂」，取主线结构，`visited` 的写入保留蒸汽侧的替换数组项写法）。

**第五次的冲突只有 2 个文件，但真正的工作量不在冲突上**：`chat-view.uvue` 主线把脚本和样式整体搬走，冲突块取主线结构（模板里自动合并进来的蒸汽 hunk 保留），脚本 / 样式里的 39 处蒸汽适配逐条搬进新模块（见下「蒸汽对齐」第 4 轮）；`tests/im/runtimeHarness.ts` 两边都给 `loadUtsClass` 加了第 4 个参数（蒸汽是 deps、主线是 platform），合成 `platform?` + `deps`，`tests/im/prependAnchor.test.ts` 的调用跟着改。

**自动合并但语义会坏的一处（下次合并照这个查）**：蒸汽侧 12 月把 `.mr-more-row` 当死规则删了，主线这次新做的会议「更多」弹窗又用上了它，git 不报冲突、规则静默消失。查法：把合并结果与主线做「模板在用、主线有规则、合并结果没规则」的类名对账。

**蒸汽对齐**分三轮，各自单独提交：

1. `9f49bfe42`（审计业务 16 处 → 0）
   - V10：`utils/im/foregroundCallAlert.uts`（铃声模式、来电波形振动）下沉 `nuwax-android-device-env`；`openVendorStartupSettings`（小米自启动页）下沉 `nuwax-android-permissions`
   - V03：`permission-guide.uvue` 紧凑行的后代选择器 → `--compact` 变体单类
   - V06：`contact-row-item`、`todo-create-sheet`、`todo-submission-sheet` 补 `defineOptions`
   - V07：`todo-assignees` 已选头像横滑去掉 `scroll-x/y`
   - V32：`system-messages.uvue` 的 `JSON.parse` 补 try/catch
   - 审计脚本：`utssdk/` 目录一律按 uts 插件源码看待
2. `2d970c37a`（审计 0 之后按 V01–V33 逐条独立复核，规约见 `vapor-rules.md` 各条的「2026-12-08」增补）
   - V07：5 处 `<slider>` 的 `block-size` / `activeColor` / `backgroundColor` 蒸汽不支持 → `thumb-class` / `track-class` / `track-active-class`（会议回放、语音播放器两个、终端设备设置两个）
   - V25：行字段原位写后补整表换引用 6 处（`connector-list-view`、`model-select-sheet`、`team-list` 两处、`system-messages`、`todo-assignees`），全是头像 / 图标的失败回退与异步换链
   - V08：从 5.34 蒸汽运行时读到 JS 定义组件的布尔默认值仍是 true，不批量补绑定
   - V21：嵌套 `<text v-for>` 无等价改写，登记 V21F（info）5 处
   - 工具：`check-compiled-css.mjs`、`find-row-writes.mjs`、`vitest-diff.mjs`
3. 第三轮（本次）：审计 0、逐条也过了之后，拿官方兼容表和类型注解做全量对账（`node scripts/vapor/doc-vapor-x.mjs --usage`，新增规约 V34 / V35），补出三处真问题：
   - **`main.uts` 的全局混入**：主线用 `defineMixin` + `app.mixin` 给所有页面挂 `onShow` 诊断打点，蒸汽里 `app.mixin` 是空操作（iOS 5.34 运行时实证），打点静默失效。改成蒸汽下挂 `uni.onAppRoute`（三端蒸汽 5.25+），非蒸汽保留 mixin。审计 V02 只认组件 `mixins:`，这次漏过，已扩到 `defineMixin` / `app.mixin` / `app.use` / `globalProperties` / `$forceUpdate`。
   - **`flatten` 元素用了不支持的样式**：`chat-conversation-component` 附件卡片文件信息块（8 月旧蒸汽线加的 `flatten`）靠 `lines: 1` 做单行省略，拍平元素不支持 `lines`，长文件名会折行顶破卡片。去掉 3 个 `flatten`（回到主线写法）。新增审计 V34。
   - **鸿蒙蒸汽 `onResize` 不带 `size` 字段**：`login-form` 读 `res.size.windowWidth`，取不到就回读 `uni.getWindowInfo()`。
   - 顺手：`WebviewContext` 的 `reload` / `back` / `forward` / `stop`（Android 蒸汽 x）由 `webviewContextShim.uts` 一并转发到元素（webview 页、文件预览页的「刷新」用到）；`knowledge-select-sheet` 主线新写的 `refreshVersion += 1` 改回替换数组项（V25）；`find-row-writes.mjs` 之前漏了 `+=` / `++` 形态的行字段写。
4. `741523b0f`（第五次合并后：`chat-view` 拆分搬移 + 新增规约 V36）
   - **旧适配搬进新模块**（蒸汽侧在旧 `chat-view.uvue` 上的 39 处适配 hunk，逐条搬）：
     - V10：`chat-keyboard.uts`（行数 / 滚动条 / IME insets / 贴合高度 / gravity → `nuwax-android-permissions`、`nuwax-android-view`）、`chat-delivery.uts`（content:// 探测 → `nuwax-android-downloads`）、`media-permissions.uts`（权限桥；targetSdk 分流维持「本线固定 36、恒取新权限」）
     - V21：`editedTagOf`（`chat-presentation.uts` + 门面代理）
     - V25：`markRowSending` / `markRowFailed` 两个收口各补一次整表刷新；卡片动作、视频出错回填、撤回、编辑 4 处行字段写补 `scheduleChatMediaRefresh`。剩下 5 处 `row.status = 0` 都是新行入表前的构造写，不用刷新
     - V03 / V05：`--first` / `--sendslot` / `--fontbar` / `--paneled` 四条变体单类（`composer.scss`、`messages.scss`），都排在基础规则之后
     - V06：门面保留 `defineOptions({ styleIsolation: 'app' })`
   - **搬移完整性用三种互不依赖的口径证明「当前 = 旧蒸汽 + （主线新 − 上次合并点）」**：① 样式声明三方对账——上次合并点 / 合并前蒸汽 / 主线 / 当前各 1530 条声明，主线拆分是纯搬移（增 0 删 0），蒸汽样式适配只有那 4 条改名，当前与期望零偏差；② 旧适配 patch 逐行核对（已固化成 `scripts/vapor/port-check.mjs`）：39 个 hunk、+118 / −103 行，缺失 0 / 复活 0，反向验证只看门面时报 74 行缺失；③ 标识符计数差——蒸汽模块相对主线模块只多出适配本身（`scheduleChatMediaRefresh` +6、`markRowSending` +6、`editedTagOf` +1，原生 API 全部归零）
   - `im-meeting-room.uvue` 新增的音频输出面板：`:last-child` → `--last`、`.mr-audio-option--selected .mr-audio-option__label` → `.mr-audio-option__label--selected`（模板同步；后者必须挪到 `.mr-audio-option__label` 之后，否则被基础色盖掉——这一处直接催生了 V36）
   - **新增规约 V36**（变体 / 状态规则必须排在基础规则之后）：`check-compiled-css.mjs` 加源序复核（命名关联 + 模板同元素关联），全仓 331 个页面清出 16 条从未生效的状态声明，分 7 个文件，全部把变体规则挪到基础规则之后。其中蒸汽线自己造成的 9 条（回到底部浮钮、最后一条消息下间距、权限卡选中态、语音播报开关、转写当前段文字），主线同源的 7 条（静音角标、本地视频小卡、空间选择文案宽度；这四条主线自己也是失效的），明细见 `vapor-rules.md` V36
   - **主线自己的冲突解决也是新代码**：PR #48 合回修复分支时（`0d1ec31e1`）在模块里写了一批两边历史版本都没有的函数（`chat-timeline` 的 `watchChatWindow` / `setChatVideoPinned` / `shouldPullHistoryFromTop`、`chat-gestures` 的到顶下拉翻页、视频预载按 msgId 重取行），单独过了一遍：纯 JS 逻辑，行字段写后有刷新，`chatPlayingVideos` 整表换引用，无新增适配
   - 其余增量：`livekit` / `voip` 原生改动都在 `utssdk/` 里（V10 豁免，业务插件没有 `VUE3-VAPOR` 分支要同步）；`meetingMedia.uts` 新增 `meetingMediaSetRemoteAudioMuted` 三端都有导出；`.codex/hooks*`、`.claude/settings.json`、`.sdlc.json` 只对 Codex / Claude Code 生效，ZCode 不读
   - 测试：`chatStagedMedia` 的 view 替身补 `scheduleChatMediaRefresh`（蒸汽模块的失败 / 发送中收口会调，否则对主线新增 2 个失败）

**教训**：

- 审计为 0 不等于适配完，逐条过完规约也不等于完。12-02 的 33 条是从蒸汽总览页和旧线实践整理的，官方对每个属性 / API 另有兼容性标注，总览页不列。`app.mixin` 那处在第一轮合入时就进来了，两轮审计 0、一轮逐条复核都没碰到，直到对着官方标注全量清点才出来。以后同步主线把 `doc-vapor-x.mjs --usage` 当固定步骤。
- 官方文档标 x 不等于运行时没有，反过来「非拍平元素不支持」的表也很容易被读成「蒸汽全面不支持」。`z-index` / `pointer-events` / `transition` 的蒸汽不支持说的是**拍平元素**；`createEditorContextAsync` 文档写 Android / iOS 蒸汽 x，iOS 运行时却有完整实现。拿得到运行时就拿运行时核实，再下结论。
- 主线改动把「靠卸载保证不挡点击」换成「常驻 + `pointer-events: none`」这类写法（`chat-more-drawer`），VDOM 上没问题，蒸汽里要单独确认 `pointer-events` 生效——确认前不要把它当已适配。
- **重构类合并的冲突数会骗人**：`chat-view` 拆分只报 2 个冲突文件，风险在「没冲突、但被搬走的是主线版本」——旧适配全在冲突块之外的新文件里。这类合并的完成口径不是「冲突解完 + 审计 0」，而是「旧适配逐条在新结构里找到落点」，并且要用与审计无关的口径证明没丢（`port-check.mjs` 逐行、样式声明三方对账、标识符计数差）。
- **主线自己的冲突解决也是「新代码」**：PR 合回目标分支时写出的新函数不在任何一边的历史版本里，patch 对账对不上，要单独列出来过规则（`git diff <PR 合并后> <目标分支 tip> -- 新目录`）。
- **拍平后的源序（V36）**：旧蒸汽线 hoist `&--x` 时把子规则放在父规则前面，R3 原位拍平时保留了「基础规则在后」的老位置——16 条状态声明从上线起就没生效过，「回到底部」浮钮因此一直不显示。审计 V03 / V04 / V05 只看选择器形态，看不出这种失效；现在 `check-compiled-css.mjs` 比对源序，命中即失败。以后拍平 / hoist 出一条变体就问一句：基础规则里有没有同名声明，有就排到它后面。
- 主线同源的同类问题蒸汽线修了但不回流（默认约定），记在 `vapor-rules.md` V36 的表里供主线自己决定。

**单测**（最终 1505 个用例，本机依赖已齐）：合并结果失败 76 个；对主线 `81252fbc6`（79 个）、合并前蒸汽 tip `aae7abab3`（1498 例、99 个）两个基线**新增失败都是 0**。剩余 76 个在主线上同样失败（`vendorCallPermissionPolicy`、`pushSend`、`qaBuild` 等，主线改了实现没更新测试）。做差用 `scripts/vapor/vitest-diff.mjs`；基线快照用 `git archive` 导出到临时目录跑，不另建 worktree（AGENTS.md：最多 1 个临时 worktree）。`pnpm i18n:audit`、`pnpm test:i18n-audit` 通过；审计业务 error=0 / warn=0；`check-compiled-css.mjs` 编译失败 0、非单类选择器 0、源序倒置 0；`doc-vapor-x.mjs --usage` 命中 101 与上一轮相同；227 个蒸汽适配页面对主线做类名对账 9 处命中，逐条看过都是 hoist / R3 搬移后的空壳类或 `#ifndef APP` 的 `:deep`。

**编译 / 模拟器（2026-12-09 补做，`e69b27835`，HBuilderX 5.34 标准蒸汽基座 5.34.101387，AVD `vapor_37` / Android 17）**：

- 编译：**通过**。日志出现「蒸汽模式 / 视图层编译目标：字节码」，109 个页面，全量 5 分 25 秒，第二次 28 秒；worktree 的 `unpackage/dist/dev/app-android`（38M）。
- 运行：**启动 → 隐私弹窗 → 登录页 通过**。入口 `io.dcloud.uniappxv.UniAppActivity`，进程 5 分钟以上无异常；弹窗三段说明、协议链接行、「同意 / 不同意」、登录页两个页签、两个输入框占位、「登录」「企业版登录」「Powered by nuwax」全部读得到（uiautomator 在蒸汽下不带文案，用本机 OCR 核的）。
- 运行：**登录后链路 阻塞**。设备上留着登录态时，启动 1.5 秒就走到 `VoipBridge.initialize`，标准基座没有 `androidx.core:core-telecom`，抛 `NoClassDefFoundError`，3 秒后进程 `SIG: 9`。下面整张清单都在登录后，**全部未执行**，要自定义蒸汽基座（V29）。
- 编译日志里的非阻塞问题（都不挡编译，先不在蒸汽侧改）：15 条 `[plugin:uni:app-uvue-css] ERROR` 取值不支持——`max-width` / `max-height` / `min-width` 的百分比、`height: 50vh`、`align-items: baseline`、`word-break: break-word`、`max-height: none`，分布在 `todo.uvue`、`todo-detail.uvue`、`uni-modal-popup`、`im-meeting-detail`、`im-meeting-room`、chat-view 样式（3 处）、`plan-trace-row`、`file-tree`、`chat-voice-mask`，主工作区 VDOM 编译报的是同一批，声明在两代渲染器都被丢弃，属于主线同源；`aapt2Link 编译失败: <manifest> must have a 'package' attribute`（`nuwax-voip` 的 AndroidManifest，主线同文件同内容）。

下面这张清单出自定义蒸汽基座后按风险排序看：

- [ ] **Android 蒸汽会话输入框**：`uni.createEditorContextAsync` 拿上下文（文档与类型注解标 Android / iOS 蒸汽 x；iOS 5.34 运行时有实现，Android 是 V8 snapshot 读不到）。拿不到就改走元素级 `UniEditorElement`
- [ ] **Android 蒸汽 `main.uts` 启动**：`uni.onAppRoute` 注册后路由 / tab 切换有 `page_show` 诊断事件；从后台回前台不记（与 VDOM 的差别）
- [ ] **鸿蒙蒸汽是否在范围内**：tabBar 角标 / 藏底栏 / 切语言文案、程序化聚焦（`UniElement.focus()`）、CSS `animation*` / `transition*` 在鸿蒙蒸汽都不支持，需要产品决策
- [ ] V08：`scroll-view` 不写 `bounces` / `show-scrollbar` 时是否回弹、是否显示滚动条
- [ ] slider 改 class 定制后的滑块尺寸（12 / 14 / 16px）
- [ ] Android 蒸汽底栏：pages.json 的 `spacing` 不支持，无图标时文字位置
- [ ] webview 页 / 文件预览页「刷新」：`ctx.reload()` 经 shim 转发到元素
- [ ] `chat-more-drawer`（会话详情抽屉）：inline `transform` / `transitionDuration` / `pointer-events` 在蒸汽包是否生效——首次打开后常驻不卸载，关闭态靠 `pointer-events: none` 放行消息区点击，不生效就是消息区被挡
- [ ] 嵌套 `<text v-for>` 5 处（V21F，分段富文本）
- [ ] 会议「更多」弹窗的按压态（touchstart/touchend 驱动 `--pressed`），三端表现
- [ ] `utils/diagnostics/*` 的帧调度 / 性能采集在蒸汽包的可用性
- [ ] `custom-nav-bar` 的 `centerTitle`：`pointer-events: none` 与 `z-index` 在蒸汽包是否生效
- [ ] **V36 修复的 7 处状态样式**（此前在蒸汽包上从未生效）：AI 会话「回到底部」浮钮的显隐与点击、权限卡选中态、终端设备设置的语音播报开关、转写当前段文字颜色、会中静音角标配色、发送中视频小卡尺寸、最后一条消息的下间距
- [ ] **`chat-view` 门面在蒸汽下的响应式**：门面用 `const titleName = chat.session.titleName` 这类「从类实例取出的 ref」喂模板，5.34 蒸汽编译器里走 `_ctx.titleName`（proxyRefs 解包），按源码判断可用；首屏、输入框双向绑定、列表滚动要实机确认
- [ ] **会议音频输出选择**：`livekit` / `voip` 的原生改动（Android `MeetingRoomBridge.kt`、iOS `.swift`、鸿蒙 `.ets`）要重打自定义蒸汽基座才生效；弹层的选中态 / 末项分隔线 / 播放静音三端各验一遍
- [ ] **合入的 agent 钩子**：`.codex/hooks.json`、`.claude/settings.json`（`guard-paths` 拦 `.env` / `credential` 等路径、`deploy-gate` 拦部署命令）在蒸汽分支上也会生效（Codex / Claude Code），ZCode 不读
- [ ] §四 的回归清单仍然适用

## 七、2026-12-09 合入 fix 分支 `26f682661`（团队 / 群组 / 日程增量）

**范围**：`fix/nuwa-zhuoda-2026.12-im-scroll-memory@26f682661`（它合了 `feat-2026.12.10@8a1a3ac0b`）。相对蒸汽线已含的 `81252fbc6` 是 6 个非合并提交、35 个文件（+3013 / −590）：

- 新增页面：`subpackages/pages/group-list/group-list.uvue`（我的群组）、`subpackages/pages/team-detail/team-detail.uvue`（团队详情）；`team-list.uvue` 改写（点团队进详情、建团弹层）
- 日程：`schedule` / `schedule-create` / `schedule-contact-day` / `schedule-agenda`——头像改成「渐变字母底常驻、失败只标记 + 延时整表刷新」，重复规则走接口的 `repeat` 字段，提醒支持任意分钟数，保存按钮按「主题非空且至少一位参与者」置灰，编辑只认服务端详情
- `custom-nav-bar` 新增 `titleInset`（`centerTitle` 模式下标题层左右安全区，默认 60px）
- `contact-list-pane` / `union-record-content`：「我的群组」「我的团队」入口改跳独立页
- 鸿蒙会议媒体恢复（`MeetingStage.ets`、`VoipBridge.ets`、`im-meeting-room` 的 `#ifdef APP-HARMONY` 段）

合并提交 `a74184142`（只含冲突解决）。

**冲突 4 个文件**（蒸汽侧结构、主线侧功能）：

- `custom-nav-bar`：模板保留蒸汽侧的 `:class` 数组（`logo-wrap-center-title` 变体单类），并入主线的 `:style="logoWrapStyle"`；`.logo-wrap-center-title` 补上主线的 `padding-left / padding-right: 60px` 和 `box-sizing`
- `schedule` / `schedule-create`：头像结构取主线新版。蒸汽侧原先为 V25 改写的 `clearContactAvatar(index, person)` / `clearPeopleAvatar(person)` 随之作废——主线改成「`@error` 只收集 userId / key，延时一拍统一标记 `avatarFailed` 再整表换引用」，本身满足 V25
- `team-list`：取主线新加的 `scheduleRowsRefresh`，删掉蒸汽侧同作用的 `scheduleTeamsRefresh`；主线新版不再用 `conversationNavigation`，`onUnload` 里的 `cancel()` 一并去掉

**逐条规则**：这一轮增量不需要适配改动（两个新页面在主线上就是顶层单类 + BEM 变体的写法）。证据：

| 规则 | 复核方式 | 结果 |
|---|---|---|
| V03 / V04 / V05 / V19 / V36 | `check-compiled-css.mjs` 全量 333 个文件（dart-sass 实编 + 源序） | 编译失败 0、非单类选择器 0、源序倒置 0 |
| 类名 ↔ 规则 | 增量 11 个 uvue 对账 + 对主线做 lostcss | 模板用到但无规则的只有动态拼接的类名片段和空壳类（`td-notice`、`mr-audio-option--selected`、`mr-grid--topThumbs` / `--sideThumbs`，主线同样没有规则）；lostcss 1 处命中 `custom-nav-bar` 的 `layout`（主线是 `.layout { .nav-bar {…} }` 嵌套，蒸汽 hoist 成 `.nav-bar`，声明都在） |
| V25 | `find-row-writes.mjs --since ff2fdf282` | 26 条候选逐个判定：2 处直接下标写（`schedule-create:1667`、`schedule:460`）后接整表重建；`group-list` / `team-detail` 的别名写后接 `scheduleRowsRefresh` / `scheduleMembersRefresh`；其余是刚构造的局部对象、DTO 字段和 ref 本身 |
| V35 | `doc-vapor-x.mjs --usage` | 命中 101，与上一轮相同；增量文件 0 命中 |
| V06 | 独立脚本 | 增量没有新组件；`custom-nav-bar` 已是 `app`；`schedule-contact-day` 的 4 个无规则变体类是旧的 |
| V08 | 独立脚本 | 新页面 `team-detail` 的 `scroll-view` 与既有页面一样不写 `bounces`，待验证项不变 |
| V20 | 独立脚本 | 跨多行的属性都是 `:class`，没有跨行的 `v-if` |
| V31 | 独立脚本 | `:style` 对象字面量 6 处，`avatarGradient()` 恒返回字符串；`logoWrapStyle` 只在 `titleInset > 0` 时写入三个有值的键 |
| V32 | 人工 | 新增的 `JSON.parse`（`scheduleRemote.asRecordList`）在 try/catch 里 |
| V13 / V18 / V22 / V23 / V26 / V27 / V30 / V33 / V34 | 人工 | 增量没有触碰：鸿蒙 `#ifdef APP-HARMONY` 段配平；新页面根节点显式背景、`height: 100%` + 内层 `scroll-view`；图标用 `svg-icon`；没有 `flatten` / `web-view` / `swiper` |
| 审计（V01 / V02 / V07 / V09–V12 / V17 / V21 / V24–V28） | `audit-vapor-rules.mjs` | 业务 error=0 / warn=0 / 接受丢弃 5 |

**单测**（1514 个用例）：合并结果失败 77 个；对主线 `26f682661`（80 个）**新增失败 0**（消失 3 个：`expertPaymentKeyboard` 的 3 个 iOS 用例，蒸汽侧适配后通过）；对合并前蒸汽 tip `ff2fdf282`（76 个）多 1 个——`tests/voip/harmonyBuild.test.ts` 对生成的鸿蒙宿主脚本片段的断言，主线这次改了 `scripts/meeting-harmony/room.mjs`，主线自己也失败，属于主线同源。`pnpm i18n:audit`、`pnpm test:i18n-audit` 通过。

**编译 / 运行（HBuilderX 5.34 标准蒸汽基座，AVD `vapor_37` = Android 17 / API 37）**：合并结果编译通过（111 个页面；增量 32 秒，清空产物后的全量 197 秒），编译日志的 15 条取值 ERROR 与 §六 相同（新页面没有新增）；应用启动到登录页，回桌面 / 回应用 / 熄屏亮屏三轮后进程不变（12:34，pid 9697）。

**标准基座上会崩的三处（同一次运行里修的；原因与清点办法见 `vapor-known-issues.md` G1 / G2）**。§六 记的「3 秒被杀」在 12-09 登录时实际发生了。标准基座只加载各插件自己的 `classes.dex`，用 `scripts/vapor/standard-base-missing-classes.mjs` 按「插件 dex 引用了、但基座 APK + 框架里没有的类」清点：`nuwax-voip` 缺 `androidx.core.telecom` 6 个、`io.livekit` 43 个、`okhttp3` 的 3 个 Kotlin Companion；`nuwax-uni-math` 缺 QuickJS 4 个、MathView 3 个；`nuwax-android-pull-action` 缺 SmartRefreshLayout 8 个；esp / image-viewer / livekit 插件各缺自己那套。改动都只在「类不在」时生效，自定义基座行为不变：

- **voip**（登录后 `adopt` / `reset → finish` / `initialize` 都会碰到 Telecom 类）：`telecomAvailable`（`Class.forName` 惰性探测）为 false 时 `initialize` 不注册 Telecom、`adopt` 在碰 Telecom 类之前按 `CALL_SYSTEM_UNAVAILABLE` 失败、`finish` 不起 Telecom 清理协程——那条协程里的 `check-cast CallControlScope` 在 ART 上先解析类再看空值，**值是 null 也抛 `NoClassDefFoundError`**（Android 17 模拟器实测）。协程作用域另加只收 `LinkageError` 的 `CoroutineExceptionHandler`（回 `CALL_SYSTEM_UNAVAILABLE` 事件），兜住其余后台协程。
- **公式渲染**：标准基座没有 ratex 的 `.so`，按设计回退 QuickJS 后端，而 `MathSvgEngine` 的 `catch (e: Exception)` 接不住 `NoClassDefFoundError`，会冲出 executor 线程。四处改成不带类型的 `catch (e)`（UTS 编出来是 `catch (e: Throwable)`），按原设计回 `{ error }` 再兜底 proxy。下拉刷新、图片预览两个插件本来就为标准基座做了 `catch Throwable` + 回退，没动。
- **Activity 生命周期回调**（与缺类无关，Android 17 的新问题，主线同样存在）：`VoipBridge.appActivityLifecycle` 和 `MeetingFloatingWindow.lifecycle` 没有覆写 API 29 的 14 个 `onActivityPre*` / `onActivityPost*` 默认方法，kotlinc 生成的桥接会去调 `Application$ActivityLifecycleCallbacks$-CC`（D8 脱糖伴生类），而 Android 17 的启动类路径里已经没有 `-CC` / `-EL` 类。voip 的回调在第一次 `executeVoip` 时就注册，之后任意 Activity 一停（跳系统页面、回桌面、HBuilderX 同步后重启应用）必崩——12:22 带着前两处修复的包就是这样启动即崩的。两处补上空覆写后，上面三轮 Activity 停止实测不崩。标准基座自身还引用着 250 个 `-CC` / `-EL` 类型（androidx.camera 等），要等 DCloud 换新编译器重出基座。

标准基座上通话、会议、ESP 配网仍然不可用，其余功能应照常。

这一轮新增的待验证项（接 §六 的清单）：

- [x] 标准基座上登录后不再被杀（12-09 真登录复验通过，见 §八；原记录：voip 的三个 Telecom 入口和生命周期回调都已保护并编进当前调试包，启动到登录页、三轮 Activity 停止已实测；但登录那一刻的链路（`adopt` / `initialize` 带有效 token）还没复验——模拟器停在登录页，需要真登录一次（阿里云滑块验证代替不了）。登录后若再缺别的原生库，按 `vapor-known-issues.md` G1 清点处理或出自定义基座）
- [ ] 新页面目检：群组列表 / 团队列表 / 团队详情（12-09 打开与滚动已看；创建弹层、`hover-class` 按压态没专门看）——头像兜底层与真图叠放、创建弹层、`hover-class` 按压态、`text-ellipsis`
- [ ] `custom-nav-bar` 的 `titleInset`：日程页 `centerTitle` + `titleInset=150`，长标题不压右侧按钮，标题仍居中
- [ ] 日程页头像「失败只标记 + 延时整表刷新」在蒸汽下确实重渲（渐变字母底露出）

---

## 八、2026-12-09 登录后回归（标准蒸汽基座，emulator-5556 / Android 17）

**范围**：用户在 emulator-5556 上登录测试账号后，对蒸汽线 `1c861c659` 的调试包做回归，发现问题直接修。只做了 Android 模拟器；真机、iOS、鸿蒙没做。

| 项 | 结果 |
|---|---|
| 登录那一刻不再被杀（§七 待验证第 1 条） | 通过 |
| 底栏文字垂直居中（`vapor-rules.md` ④ 第 13 条） | 通过 |
| 主线增量页面：日程、新建日程、团队列表、团队详情 | 通过（打开与滚动）；团队创建弹层、`titleInset` 长标题、日程头像兜底层没有专门看 |
| IM 会话页、通讯录、应用、系统消息、待办、设置、通话设置、资料库 web-view、连接器页 | 通过 |
| AI 会话（Android 上是离线 H5 容器） | 通过（远程回退）；离线包本地模式 未执行 |
| 会话输入框链路（④ 第 11 条） | 通过 |
| 登录态下 Activity 销毁重建 / 回桌面拉起 / 熄屏亮屏 / 冷启动 | 通过 |
| 首页右滑抽屉手势、消息列表滚动 | 通过 |
| 抽屉内项目 / 任务列表滑不动 | 失败 → 已修（`vapor-known-issues.md` H1 / V37） |
| 消息列表 / 发现页的下拉入口 | **阻塞**：标准基座缺 `SmartRefreshLayout`，`NuwaxPullAction: attach failed`，要自定义基座 |
| 弹层（技能 / 专家 / 连接器 / 资料库 / 模型 / 「+」菜单） | 失败 → 已修（H2、H3 / V38、V39）；最终版在首页的复验 未执行，见下 |
| 系统消息页滚动条与回弹 | 通过（目检） |
| V36 修复的状态样式（④ 第 15 条）、滑块尺寸（第 12 条）、V20 / V21 运行时复验、发行包、鸿蒙 / iOS 蒸汽、自定义基座 | 未执行 |

**改动**（都不回流主线）：

- `components/project-task-drawer`：Android 蒸汽上抽屉列表关掉原生下拉刷新，用列表已有的 touch 事件自己做「顶部下拉、松手刷新」（H1）。
- `components/uni-modal-popup`：Android 蒸汽分支换成自绘覆盖层——常驻挂载的 fixed 全屏层、只切显隐，内容首次打开、层显示出来后再建；只有蒙层淡入淡出，面板不做动画；不放 tap-mask；下滑关闭只做判定、不跟手（H2、H3）。其余平台不变。
- 文档：`vapor-known-issues.md` 新增 H1–H3、I；`vapor-rules.md` 新增 V37–V39，④ 清单更新；审计脚本登记 V37–V39。

**质量门**：`pnpm i18n:audit`、`pnpm test:i18n-audit` 通过；抽屉相关 vitest 5 个文件 67 个用例通过（弹层组件没有单测）；`audit-vapor-rules.mjs --worktree` 业务 error=0 / warn=0；`check-compiled-css.mjs` 编译失败 0 / 非单类选择器 0 / 源序倒置 0；`git diff --check` 干净。编译：HBuilderX 5.34 标准基座蒸汽编译通过并装到 emulator-5556。

**没验完的**：最终版（面板不做动画）的调试包装上后，应用被同账号在别处登录踢下线（20:19，事件轮询 `code=4010`），首页各弹层 ×10、下滑关闭、居中弹窗、左右抽屉都没来得及在最终版上复验。中间版本（面板带关键帧动画，后来因为 H3 的症状 2 去掉）上：「+」菜单、技能、专家、连接器、资料库弹层各开关 10 次全过，蒙层点击、面板内点击不误关、弹层里列表滚动正常；模型弹层 10 次里后 5 次面板不绘制（即 H3 的症状 2）。最终版只在登录页的语言选择弹层上验了首次打开 / 再打开可点、蒙层可关、连续打开 15 次可见。重新登录后按 ④ 第 18 条补。

**测试数据**：回归时用这个账号建了一个测试会话（conversationId=1696977），没有发消息。

**看到但不像是蒸汽特有的现象**（要回主线核对，没改）：`[ProtectedFile] downloadFile fail`（ENOENT / connection closed）偶发一次；内嵌 H5 的界面语言跟随系统而不是 App 语言；H5 会话内容不满一屏时也有「回到底部」按钮；模拟器网络不稳时 `[ImWs] onError` 和 `ApiReq … 602`。

---

## 九、2026-12-10 合入 feat-2026.12.10 主线增量（`728f405a0`）

**范围**：源分支 `origin/feat-2026.12.10`（GitHub 与 gitlab 两端一致），合并基 `8a1a3ac0b`（§七 那次随修复分支带进来的位置）。合到 `728f405a0`：81 个提交（60 个非合并），源文件 185 个（+5703 / −2749），另有 410 个是 H5 构建产物。主线在合并期间一直在进提交，所以是三个合并提交：`8dcf3e69e`（合 `6a722fd0e`，10 个文件冲突）、`3f39bd852`（补合 `c69c2aec3`，无冲突）、`0d71aface`（推送前复核发现又进了 11 个提交、23 个文件，补合，无冲突）。适配提交 `f4349af07`；第三个合并提交之后复核了一遍，不需要新的适配。

**主线这一轮带了什么**：发现页 / 首页抽屉侧边栏的快捷入口（新建任务 / 专家 / 技能，抽屉组件因此改成单根）；会议首页的录音入口；日程重复规则（保存 / 删除范围、任意分钟提醒、编辑权限）；IM 全局搜索补齐团队空间 / 会话 / 会议三栏；新伙伴副标题「展开」；输入框技能提及样式与组件卸载处理；连接器连接设置弹窗的 iOS 键盘避让（`uni-modal-popup` 新增 `host-bottom-inset`）；小米厂商开关读系统状态；登录态丢失 / 退出链路的诊断埋点（`utils/diagnostics/authTrace.uts`）；团队详情页删除；打包脚本整理（`scripts/android-esp/` → `scripts/packaging/android/`，`scripts/voip-native/` → `scripts/packaging/ios/`）；CI 加 vitest 工作流；版本 1.4.6 (146) → 1.4.7 (147)；AGENTS.md 取消 PR 必经。最后 11 个提交（`fc2a03fe1..728f405a0`）是：会话页合规提示首帧修正（不再闪一行）、消息列表与联系人行 0.5px 分割线并去掉「没有更多了」、聊天页去掉群聊人数副标题、选人页拼音搜索（新增 `utils/cn-pinyin.uts`）、资料库选中文档改为往输入框插文档地址、日程头像加载态、群组 / 团队创建弹层下线。

**冲突 10 个文件**（蒸汽侧结构、主线侧功能）：

- `chat-upload-image` / `conversation-input` / `skill-tags-bar`：保留 `defineOptions({ styleIsolation: 'app' })` 和拍平后的顶层单类规则，并入主线新增的技能 mention 样式（14px，放在 `#ifdef H5 || WEB` 里，与资料 mention 的区分只在 H5 生效）
- `union-record-content`：头像尺寸取 `CONTACT_AVATAR_DISPLAY_PX`（主线已删 `contactRenderLimit`）
- `im-new-partner`：保留蒸汽侧「动作有变化的行换新实例」（V25），并入主线的副标题展开逻辑；主线的 `scheduleRowsRefresh` 本身满足 V25
- `configure_app.py`：随主线挪到 `scripts/packaging/android/`，保留 `hx_version` 导入，路径层数按主线
- `vendorCallPermissionPolicy.test.ts`：桩补 `getBuildBrand` / `openMiuiAutoStartSettings`（`permissionSettings.uts` 是蒸汽侧下沉后的写法）
- `skillQuickPayment.test.ts` 取主线（两边已一致）；两份 engineering 文档取主线（没有蒸汽专属内容）

**逐条规则**（下表是合到 `fc2a03fe1` 时的证据；`0d71aface` 那 11 个提交之后把自动项重跑了一遍：审计业务 0/0、编译产物 0/0/0、引用对账 0/0、V35 命中 101、V25 两条链路扫描 0、fixed 元素仍是 65 处；人工项里只有日程页两处 `row.avatarFailed = true`，后面都接着 `rebuildPeopleRows()` / `copyContacts`）：

| 规则 | 复核方式 | 结果 |
|---|---|---|
| V03 / V04 / V05 / V19 / V36 | `check-compiled-css.mjs` 全量 332 个文件（dart-sass 实编 + 源序） | 编译失败 0、非单类选择器 0、源序倒置 0 |
| V01 / V02 / V09 / V11 / V12 / V17 / V20 / V21 / V27 / V34 | 审计 + 主线新增行扫描（`export default {`、`mixins` / `defineMixin` / `app.mixin`、`flatten`、lime） | 业务 0；manifest 三件套在；`main.uts` 的混入仍在 `#ifndef VUE3-VAPOR` 里 |
| V06 | 独立脚本：组件里「模板在用、本文件没有规则」的类名，对合并前做差 | 新增 0 |
| 类名 ↔ 规则 | 增量 uvue 对账，并与主线比 | 合并结果与主线逐个一致（`schedule-create`、`my-orders`、`system-messages`、`im-search` 里对不上的类名主线同样对不上，不是合并造成的） |
| 引用对账 | `merge-ref-check.mjs`（本轮新增，见「教训」） | 新增断引用 script 0 / template 0 |
| V07 / V08 | 主线新增行扫描 | 没有 `scroll-x/y`；新增 2 个 scroll-view 都显式写了 `show-scrollbar` |
| V10 / V24 / V28 | 审计 + 主线新增行扫描 | 业务 0；`uni.createWebviewContext(` 10 处都经 shim；新增的原生代码只在 `utssdk/` 与鸿蒙分支里 |
| V13 | 审计配平（业务 0）+ 本轮自己加的条件编译块逐个看 | 配平 |
| V14 / V15 / V16 / V29 | 人工 | 没有触碰；搬移后的打包脚本 `bash -n` / `ast.parse` / `node --check` 32 个全过，`local_base_paths` 的导出齐全 |
| V18 / V22 / V23 | 脚本比对合并前后 113 → 112 个页面的根节点与背景 | 0 变化（少了团队详情页，没有新页面） |
| V25 | `find-row-writes.mjs --since c8a412c35`（22 条候选逐个判）+ 按「图片事件 → 行标记」「异步换链回填」两条链路全仓扫（已固化成 `scripts/vapor/find-image-row-writes.mjs`，全仓 `@error` 处理函数 40 个、换链回调 51 个，命中 0；拿掉 `im-forward` 的刷新做过反向验证，能报出来） | 新代码 1 个文件、既有漏网 6 个文件，都已补整表刷新 |
| V26 | 审计 warn 0 | 图标都走 `svg-icon` |
| V30 / V31 / V32 / V33 | 主线新增行扫描 | 没有本地 web-view src；`:style` 对象两处的值恒为字符串；新增的 `JSON.parse` 在 try/catch 里；没有元素级 `message` 监听 |
| V35 | `doc-vapor-x.mjs --usage` | 891 个业务文件命中 101，与 12-09 的结果去掉行号后逐条相同 |
| V37 | 主线新增行没有 `refresher-enabled`；全仓 fixed 元素清点 63 → 65 | 无新增命中 |
| V38 | 主线新增 1 处自绘 fixed 浮层 | 会议首页录音层已改常驻层 |
| V39 | 新增 fixed 元素的规则里没有 `transition` / `animation`；纠正规约里「自绘浮层只有抽屉一处」的错记 | 通过 |
| V40（本轮新增） | 人工 | 抽屉里两个弹层显式传 z-index |
| 审计 | `audit-vapor-rules.mjs --worktree --summary` | 业务 error=0 / warn=0 / 接受丢弃 5；第三方 919 处 / 31 文件 |

**蒸汽适配**（`f4349af07`，都不回流主线）：

- **V38 会议首页录音层**：主线用 `v-if` 在打开那一刻创建 fixed 全屏层，里面是整块 `voice-record-panel`。蒸汽 Android 分支改成常驻层 `v-show`，面板等层显示出来后的下一帧再建（`nextTick` + `requestAnimationFrame`，同 `uni-modal-popup` 的顺序），关闭即销毁面板、清掉待建帧。其它平台保持主线的 `v-if`。
- **V40（新规约）弹层层级**：抽屉侧边栏的「专家 / 技能」弹层开在抽屉打开期间。主线靠 `page-container` 是原生层盖在最上；蒸汽 Android 换成自绘覆盖层后，弹层和抽屉（`z-index: 999`）在同一个层叠上下文里，默认同为 999。`expert-select-sheet` / `skill-select-sheet` 加 `zIndex` prop（默认 999，其它平台行为不变），抽屉里在蒸汽 Android 分支传 1000。
- **V25 整表刷新 7 个文件**：`im-search`（主线这次新写的：三个 `@error` 处理 + 四处异步回填）、`im-forward`、`im-add-buddy`、`im-create-group`、`add-buddy-sheet`、`im-new-partner`（记录行）、`quote-detail`（图片附件换链）。后 6 个是既有漏网，修法同 `todo-assignees`。
- `uni-modal-popup` 蒸汽分支的 host 补上主线的 `:style="hostInlineStyle"`（键盘避让预留，非 iOS 恒为空串）。
- 蒸汽文档里指向 `scripts/android-esp/` 的路径跟着主线改到 `scripts/packaging/android/`。

**单测**（最终合并结果 1566 个用例，失败 2）：对主线 `728f405a0`（1541 个、失败 10）新增失败 0、消失 8；对合并前蒸汽 tip `c8a412c35`（1514 个、失败 78）消失 78、多 2 个——`tests/navigation/chatResourceLifecycle.test.ts` 的两个用例，主线在 `chat.uvue` 里新调了 `clearAiContentHint`，测试夹具没有跟上，主线 `728f405a0` 自己同样失败（合到 `fc2a03fe1` 时是 1560 个全过）。属于主线同源，蒸汽侧不改测试。主线这次自己修了 `tests/voip` 之外的 35 个既有失败用例。注意 vitest 按条件编译的 H5 语义求值，`VUE3-VAPOR` 分支里的适配（录音层、z-index）单测覆盖不到。`pnpm i18n:audit`、`pnpm test:i18n-audit` 通过；`git diff --check` 干净（合并提交里带进来的 2 处行尾空格是主线 markdown 的硬换行，未动）。

**编译 / 运行**：这一轮按要求**没有编译、没有上模拟器和真机**，所有适配都只是静态处理。上一轮的待验证项（④ 第 18、19 条）照旧，这一轮新增第 20–23 条。

**教训**：

- **按链路扫，别只按候选判**。12-08 那轮 V25 是拿 `find-row-writes.mjs` 的候选逐条判「是不是 reactive 行」，判漏了 6 个文件——它们和修过的 6 处是同一种写法（`@error` 里给行参数标失败、`resolveImAvatarDisplay(...).then` 里回填行字段）。这次反过来从链路扫：「模板里 `<image @error="fn(row)">` → `fn` 里写了行字段 → 后面有没有整表换引用」「`.then` 里给非 `.value` 的成员赋值 → 有没有刷新」，全仓一次清干净，并固化成 `scripts/vapor/find-image-row-writes.mjs`（有命中退出码 1；写完先全仓跑到 0，再拿掉一处刷新确认它报）。
- **弹层换了实现，主线的默认假设就不成立了**。V38 把 `page-container` 换成自绘层之后，「弹层天然盖住一切」这条不再成立，主线不加 z-index 的写法在蒸汽上变成了不确定。规约补了 V40；以后 `uni-modal-popup` 的实现再动，要把依赖它旧行为的主线写法列一遍。
- **合并、适配、推送前各核一次两端 tip**。这次主线一直在进提交：合并做到一半多了一个（补了第二个合并提交），适配和文档都提交完、准备推送时又多了 11 个（补了第三个合并提交 `0d71aface`，重跑质量门）。每次核两端 tip 既防主线漏合，也防蒸汽分支被别人动过；「最新」以推送那一刻为准，推完还要回读。
- **主线挪目录时，冲突数说明不了适配有没有跟过去**。8 对脚本里只有 `configure_app.py` 报了冲突，其余 7 对是「主线重命名 + 两边各改几行」的自动合并，靠逐对核对新增 / 删除行确认缺失 0 / 复活 0。`port-check.mjs` 只认 `.uts/.uvue/.scss/.ts`，shell / python 要另做，已写进规约 ③ 第 14 步。
- **复核工具先拿自己验一遍**。`merge-ref-check.mjs` 第一次跑就抓到了本轮自己的两处改动（帧回调全局名没进白名单、`defineProps` 写在变量初始化里没收集到），修完归零；提交前又人为植入了「引用不存在的名字」「模板用没定义的绑定」，两条都能抓到。
