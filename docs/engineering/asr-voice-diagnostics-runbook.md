# ASR 语音链路排查手册（本地诊断日志）

> 适用版本：`feat-2026.11` 及之后包含 ASR 诊断埋点的包。
> 埋点入口：[utils/voice/asrWebSocketClient.uts](../../utils/voice/asrWebSocketClient.uts)。
> 日志开关、导出方式与隐私边界见 [local-diagnostics.md](local-diagnostics.md)。

本文用于**拿到用户导出的本地诊断日志后**，按固定事件把 ASR 失败还原到具体阶段，判断是登录过期、网络/网关、上游识别失败还是本地根本没发起识别，再决定改哪里。日志只能记录**开启诊断之后**发生的事件；开启前的操作无法补录。

---

## 1. 前置：怎么拿到日志

1. 用户安装包含埋点的包，在「我的 → 设置 → 本地诊断日志」开启采集。
2. 复现一次语音输入失败（按住说话 → 松手 → 报错）。
3. 「查看与导出诊断日志」按日期导出运行日志（Android 单份 `.log`，多份为 ZIP；iOS/鸿蒙走系统分享）。
4. 用 UTF-8 打开，搜索 `custom.asr.`。

日志最长保留 7 天；Android 只对 `custom_error.*` 做约 10 秒去重，本文的 `custom.asr.*` 不参与该去重；但 `asr.ws.send.failed` 由代码在每个会话内只记一次，不能用它数失败帧数。

---

## 2. 事件契约

日志里的最终名称为 `custom.asr.*`。所有 `status` 都是数字枚举，**不要按 HTTP 码理解**，按下表读。

| 事件 | status | duration | 含义 |
| --- | --- | --- | --- |
| `asr.ws.no_token` | 1=预热 2=会话 | — | 本地取不到 token，**没有发起连接** |
| `asr.ws.connect.failed` | 1=预热 2=会话 | — | `uni.connectSocket` 直接失败 |
| `asr.ws.open` | 1=预热 2=会话 | 建连耗时 | TCP 已打开 |
| `asr.ws.error` | 1=预热 2=会话未 ready 3=会话已 ready | — | 原生 `onError` |
| `asr.ws.closed.before_ready` | 关闭码（1006/1008/…） | socket 存活时长 | 还没收到 `asr_ready` 就断开 |
| `asr.ws.closed.after_ready` | 关闭码 | socket 存活时长 | 推流/等结果期间断开 |
| `asr.ws.ready` | — | 建连→`asr_ready` 耗时 | 连接 + start 成功 |
| `asr.ws.ready.timeout` | — | 15000 | 15 秒没等到 `asr_ready` |
| `asr.ws.result` | 1=ok 2=失败 | stop→结果耗时 | 收到最终识别结果 |
| `asr.ws.result.timeout` | — | 60000 | 60 秒没等到结果 |
| `asr.ws.server.error` | 1=INVALID_JSON 2=UNKNOWN_TYPE 3=ASR_NOT_STARTED 4=ASR_FEED_FAILED 99=其它 | — | 服务端 `error` 帧 |
| `asr.ws.send.failed` | 1=socket 不可用 2=send 失败 | — | 推流发送失败（每会话只记一次） |
| `asr.ws.finish.no_socket` | — | — | 松手发 `stop` 时连接已不存在 |
| `asr.auth.probe` | 1=登录有效 **4010=登录失效** 0=探测失败 | 探测耗时 | 失败瞬间用 `getLoginInfo` 复核登录态 |

补充规则：

- 预热空闲连接被网关关闭**不记录**，避免每次按住刷一条；没有 `closed.*` 不代表连接没断。
- `asr.auth.probe` 只在**本地诊断开启**时发出，使用 `suppressAuthRedirect`，不会清 token、不会跳登录。
- H5 / 小程序不写入本地诊断日志；`custom.asr.*` 只在 App（Android/iOS/鸿蒙）可见。
- 事件名、状态码由 [asrWebSocketClient.uts](../../utils/voice/asrWebSocketClient.uts) 顶部注释维护；改枚举时同步改本表。

---

## 3. 先看整体时间线

一次正常语音输入大致是：

```text
custom.ui...                       (页面事件)
custom.asr.ws.open status=1        duration_ms=180     # 按下预热
custom.asr.ws.open status=2        duration_ms=120     # 会话建连（或复用预热，不重复 open）
custom.asr.ws.ready                duration_ms=260     # 连接+start 就绪
custom.asr.ws.result status=1      duration_ms=900     # 识别成功
```

失败时会落在下面某一段：

```text
[没发起]   asr.ws.no_token
[建连失败] asr.ws.connect.failed / asr.ws.error(1|2)
[握手被杀] asr.ws.open → asr.ws.closed.before_ready(status=1006/1008)
[就绪超时] asr.ws.open → asr.ws.ready.timeout
[推流中断] asr.ws.ready → asr.ws.closed.after_ready / asr.ws.send.failed / asr.ws.error(3)
[上游失败] asr.ws.server.error(status=4) 或 asr.ws.result(status=2)
[结果超时] asr.ws.result.timeout / asr.ws.finish.no_socket
```

---

## 4. 判定流程（先 probe，再看阶段）

### 4.1 先问：有没有 `custom.asr.*`

- **完全没有**：说明根本没走到 WebSocket。优先查本地录音/VAD/权限/token：
  - 本地 token 为空会记 `asr.ws.no_token`，没有它但仍无事件，说明根本没按住或被业务开关挡住；
  - VAD 未触发（轻声、远场、蓝牙麦）不会建立 ASR 会话，目前**没有**对应诊断事件（见第 7 节盲区）；
  - 录音权限/录音器错误看 `[VoiceRecord]` 日志或后续新增的录音器埋点。
- **有事件**：进入 4.2。

### 4.2 看 `asr.auth.probe`

失败事件之后通常紧跟一条 probe：

- `asr.auth.probe status=4010` → **登录态已失效**。ASR 报错只是第一个症状，随后任意 HTTP 请求会返回 `auth_request_4010` 并被踢回登录页。
- `asr.auth.probe status=1` → 登录有效，**不是掉登录**；问题在网络、网关、WAF、DNS 或 ASR 上游。
- `asr.auth.probe status=0` → 探测本身失败（通常是网络不通），先按网络问题查。

> 如果日志里只有 ASR 失败、没有 probe，检查是否开启了本地诊断（probe 仅在开启时发）。

### 4.3 再看失败阶段

| 日志特征 | 结论 |
| --- | --- |
| `connect.failed status=2` | 会话建连失败：鉴权（配合 probe=4010）、DNS、网络切换、网关拒绝 |
| `open` 后 `closed.before_ready status=1006` | 握手后异常断开：401/网关/WAF/网络 |
| `open` 后 `closed.before_ready status=1008` | 服务端按策略关闭：鉴权或限流 |
| `open` 后 `ready.timeout` | 连接成功但 `start`/`asr_ready` 无响应：服务端会话未建立、网关只转发不处理、上游卡住 |
| `closed.after_ready status=1006` | 推流中途断网/切网/服务端重启 |
| `send.failed status=1` | 发送时 socket 已经不可用（通常前面已有 close/error） |
| `send.failed status=2` | 原生 send 失败：网络断开或发送缓冲异常 |
| `server.error status=4` | `ASR_FEED_FAILED`：上游 ASR 喂音频失败，重点查服务端/音频格式 |
| `server.error status=3` | `ASR_NOT_STARTED`：客户端未 start 就推音频/stop，属客户端时序 bug |
| `server.error status=2` | `UNKNOWN_TYPE`：协议不匹配（排除 ping 后才会记录） |
| `server.error status=1` | `INVALID_JSON`：客户端文本帧非法，属客户端 bug |
| `result status=2` | 服务端返回 `ok=false`（常伴随 `error` 字段，日志只记状态码） |
| `result.timeout` | 已发 stop 但 60 秒无结果：服务端慢/会话已死 |
| `finish.no_socket` | 松手时连接已不存在：中途断连没有及时反馈 |

### 4.4 与登录/认证事件联合看

同一份日志里还可以搜：

- `custom.auth.session.established`：登录成功建立会话的时间；
- `custom.auth_request_4010` / `custom.auth_request_im_10401`：HTTP 侧确认 token 失效；
- `custom.auth_request_4011` / `custom.auth_request_im_10402`：平台要求重新登录/跳转；
- `app_foreground` / `page_show`：确认失败发生在回前台、进页还是操作中；
- `http_error` / `request_failed`：网络或网关错误。

典型「一两天失效一次」的日志形态：

```text
... custom.asr.ws.connect.failed status=2
... custom.asr.auth.probe status=4010 duration_ms=210
... custom.auth_request_4010
```

结论：token 在服务端已失效。需要继续确认是**到期**还是**被新会话顶掉**（见第 6 节）。

---

## 5. 常见场景 → 针对性修改

| 日志结论 | 优先修改 |
| --- | --- |
| probe=4010，且失败时间距上次登录约 1～2 天 | 服务端会话 TTL / 续期策略；客户端补 `expireDate` 记录；`useRequest` 清态前加会话戳校验，避免迟到 4010 清掉新 token |
| probe=4010，用户同时在 PC/另一台手机登录 | 平台单会话策略；客户端收到 `IM_10401` 时先 probe 再踢，并保留草稿/录音 |
| probe=1，`connect.failed`/`closed.before_ready` | 网络/DNS/网关/WAF；客户端 `onClose` 未 ready 时立即失败回调（现在要等 15 秒看门狗）；可加一次重连 |
| `closed.after_ready` + `send.failed` | liveAsr 中途断连无兜底：移植 agent-detail 的「松手后整文件重推」逻辑，并加 HTTP `/api/audio/stt` 二次兜底 |
| `server.error status=4` | 上游 ASR 失败：查服务端日志与音频参数（16k mono PCM16）；客户端按可重试处理并走文件/HTTP 兜底 |
| `server.error status=3/1/2` | 客户端协议/时序 bug：核对 `start` 发送时机、JSON 序列化、ping 处理 |
| `result.timeout` / `finish.no_socket` | 连接已死但 UI 仍在等：失败后走文件兜底/重试，不要直接丢录音 |
| 没有任何 `custom.asr.*` | 先加录音器/VAD 层埋点：`asr.recording.no_speech`、`asr.recording.error`，再定位 VAD 阈值/权限/机型 |
| `no_token` | 检查登录态同步/清理链路（`saveAccessToken`/`clearAccessToken`/4010 清态） |

修改点索引：

- WebSocket 生命周期与埋点：[utils/voice/asrWebSocketClient.uts](../../utils/voice/asrWebSocketClient.uts)
- liveAsr 录音/失败收口：[components/conversation-input/voice-recorder-button/voice-recorder-button.uvue](../../components/conversation-input/voice-recorder-button/voice-recorder-button.uvue)
- 已有正确兜底可参考：[subpackages/pages/agent-detail/agent-detail.uvue](../../subpackages/pages/agent-detail/agent-detail.uvue)（`nativeBeginAsrAndPushFileFrom` / `liveHealthy` 分支）
- HTTP 踢登录与认证事件：[servers/useRequest.uts](../../servers/useRequest.uts)
- PCM→WAV、HTTP 转写：[utils/voice/pcmToWav.uts](../../utils/voice/pcmToWav.uts)、[servers/audioUploader.uts](../../servers/audioUploader.uts)

---

## 6. 登录态失效（1～2 天）怎么定因

日志只能证明「失败时 token 已失效」，不能直接说明服务端为什么失效。按下面顺序确认：

1. **算时长**：`auth.session.established` 到 `auth.probe=4010` 的间隔是否稳定在 1～2 天；稳定 → 更像 TTL。
2. **看是否被顶掉**：同一账号是否在 PC/另一台手机/扫码登录；平台若单会话，旧 token 会被轮换淘汰。
3. **看是否只发生在 App**：H5 浏览器靠 Cookie 滑动续期，App 的 Bearer 不会自动续；若 H5 正常、App 定时失效，基本可判定为 TTL/轮换。
4. **要服务端日志**：按用户 + 时间查平台 `4010` 记录，区分「会话过期」「被新会话替换」「平台鉴权异常被 fail-closed」。
5. **还需要补的端上日志**（当前没有）：
   - 登录成功时记录 `expireDate`（登录响应已返回，客户端目前未保存）；
   - 4010 清态时记录处理原因与来源接口（`useRequest` 已有 `auth_request_*`，可再加 token 尾号/是否同一 token 的比对结果）。

结论对应的修改：

- **TTL/轮换**：优先服务端延长 TTL 或提供续期；客户端无法凭本地信息续期。
- **被顶掉**：产品上确认是否允许多端；客户端至少做到收到 `IM_10401`/ASR 失败时先 probe，确认后再踢，并保留用户草稿/已录音频。
- **误判**：`useRequest` 清态前比对「请求时 token == 当前 token」，不一致只 resolve，不清态、不跳登录。

---

## 7. 已知盲区

- **VAD 未触发没有 ASR 事件**：轻声/远场/蓝牙麦可能一直不满足阈值，松手直接提示「未识别到语音」，不会建立 WebSocket。需要补录音器层事件（建议 `asr.recording.no_speech status=1`、`asr.recording.error`）。
- **失败后丢弃录音没有事件**：liveAsr 失败时录音文件实际已落盘，但当前直接报错丢弃；日志能证明失败，不能证明文件是否可复用。
- **H5/小程序无日志**：本地诊断只在 App 写入；H5 的 ASR 问题需要浏览器控制台/网络面板。
- **Android 去重**：只对 `custom_error.*` 去重；`custom.asr.*` 不去重，但 `send.failed` 是代码内每会话一次。
- **日志保留 7 天**：超期或关闭诊断会清除，问题复现后尽快导出。
- **不记录异常原文**：为避免 token/URL/服务端 message 泄漏，ASR 事件不带 `error` 对象；需要堆栈时看原生崩溃文件或 logcat。

---

## 8. 一次复现需要提供的信息

让用户/测试同学按下面清单提供，才能把日志和现场对上：

- 机型、系统版本、App 版本与构建号；
- 复现时间（精确到分钟）与当时页面路由；
- 是否开启「本地诊断日志」，导出的日期文件；
- 发生次数、是否必现、是否切过网/前后台/蓝牙耳机；
- 是否同时在 PC/其他手机登录同一账号；
- 失败时的用户可见提示（「语音转换失败」「ASR WebSocket 错误」「未识别到语音」等）。

---

## 9. 验收清单

- [ ] 开启诊断后，成功说一句话：日志有 `asr.ws.open` / `asr.ws.ready` / `asr.ws.result status=1`。
- [ ] 飞行模式按住说话：日志有 `connect.failed`，随后 `asr.auth.probe` 有记录（probe=0 或 1）。
- [ ] 让 token 失效后复现：日志有 `asr.ws.*` 失败 + `asr.auth.probe status=4010`，随后出现 `auth_request_4010`。
- [ ] 中途断网：日志有 `closed.after_ready` 或 `send.failed`，能区分「断在推流期」。
- [ ] 导出文件能被 UTF-8 打开，事件名、状态码与本手册一致。
- [ ] 未开启诊断时，不产生 `custom.asr.*`，也不额外发 probe 请求。
