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

**范围**：`fix/nuwa-zhuoda-2026.12-im-scroll-memory@5c69baaf2`（基于 `feat-2026.12.10@3ac1978f1`），分叉点 `5796d9a85`（12-03 的 feat-2026.11）。源文件 280 个（101 个新增），合并提交 `55d59880d`。主线这次带来新的三端原生插件 `nuwax-diagnostic-logs`，以及 `nuwax-push-keepalive`（Android JobService）、`nuwax-livekit`（鸿蒙音频）、`nuwax-voip`（iOS 去个推）的原生改动——都只在自定义基座里生效。

**增量**：合并期间当前分支又前进一个提交 `63b89e7ad`（补齐聊天与添加伙伴的性能诊断，8 个文件），已一并合入：无冲突，审计仍为 0，单测 1485 个、失败数不变。当前分支仍在被并行会话推进，这之后的提交需要再同步。

**冲突**：18 个文件 30 处，按「蒸汽侧结构、主线侧功能」解决，明细见合并提交说明。

**自动合并但语义会坏的一处（下次合并照这个查）**：蒸汽侧 12 月把 `.mr-more-row` 当死规则删了，主线这次新做的会议「更多」弹窗又用上了它，git 不报冲突、规则静默消失。查法：把合并结果与主线做「模板在用、主线有规则、合并结果没规则」的类名对账。

**蒸汽对齐**（审计业务 16 处 → 0）：

- V10：`utils/im/foregroundCallAlert.uts`（铃声模式、来电波形振动）下沉 `nuwax-android-device-env`；`openVendorStartupSettings`（小米自启动页）下沉 `nuwax-android-permissions`
- V03：`permission-guide.uvue` 紧凑行的后代选择器 → `--compact` 变体单类
- V06：`contact-row-item`、`todo-create-sheet`、`todo-submission-sheet` 补 `defineOptions`
- V07：`todo-assignees` 已选头像横滑去掉 `scroll-x/y`
- V32：`system-messages.uvue` 的 `JSON.parse` 补 try/catch
- 审计脚本：`utssdk/` 目录一律按 uts 插件源码看待（打包脚本里暂存的云插件源码不再误报 V10）

**单测**（1482 个用例，本机依赖已齐）：合并结果失败 99 个，主线基线 102 个、合并前蒸汽 tip 97 个（共 1422）；**合并新增失败 0**。剩余 99 个在主线上同样失败（`vendorCallPermissionPolicy`、`pushSend`、`qaBuild` 等，主线改了实现没更新测试）。顺手修了蒸汽线自己原有的 17 个（`voxAudioAvailability` 缺 `defineOptions` 桩、`conversationTitleBootstrap` 缺 `streamDisplayPacing` / `streamBurstDetector` 桩）。

**本次没做**：未编译、未上模拟器 / 真机（按约定只做静态检查）。下次编译 / 冒烟时重点看：

- [ ] V08：`scroll-view` / `swiper` 布尔属性默认值是否翻转（看编译警告）
- [ ] `chat-more-drawer`（主线新「会话右侧抽屉」）靠 inline `transform: translateX(...)` 做拖拽位移，蒸汽包是否生效
- [ ] 会议「更多」弹窗的按压态改成 touchstart/touchend 驱动 `--pressed`（原后代选择器），三端表现
- [ ] `utils/diagnostics/*` 的帧调度 / 性能采集在蒸汽包的可用性
- [ ] `custom-nav-bar` 的 `centerTitle`：`pointer-events: none` 与 `z-index` 在蒸汽包是否生效
- [ ] §四 的回归清单仍然适用
