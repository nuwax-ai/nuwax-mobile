# 会议邀请离线响铃（退后台 / 划掉进程）

日期：2026-11-30。范围：测试空间 `nuwax-push-test` 的 `push-send-test` + App（Android / 鸿蒙 / iOS）。
前置阅读：[voip-ios-im-cloud-handoff.md](voip-ios-im-cloud-handoff.md)、[voip-acceptance.md](voip-acceptance.md)。

## 1. 问题

App 的会议邀请自 2026-11-28 起走**事件版**（`POST /api/instant-message/calls/meeting-invite` → 3007 `meeting:invite`）：
不建会话、不落消息。IM 的 3007 只在**在线设备**上送达且不补发（`CustomEventBroadcaster`），
而云函数原来的 `publishInvites` 只遍历 iOS 的 PushKit 登记行。结果：

| 端 | 退后台（进程活） | 划掉（无进程） |
|---|---|---|
| iOS 已登记 | PushKit 振铃 | PushKit 振铃（用户上滑强杀除外，系统不唤醒） |
| Android 华为/荣耀 | 只能靠 3007 + 原生控制连接，无振铃 | 收不到任何东西 |
| Android 其他厂商 | 同上 | 同上 |
| 鸿蒙 | 同上 | 同上 |

## 2. 方案：设备自登记 + 逐设备原生投递

云函数只认识两个来源的设备：IM 在推送信封里给的 CID（只有消息类才会带），以及它自己
`nuwax-meeting-push` 集合里的登记行。事件版没有消息，因此让**每台设备自己登记**：

1. 端上拿到推送 cid 后调 `meetingAction=bind`（仅测试空间，`getMeetingInviteCloudUrl` 非空）；
2. 云函数按 CID 发一条 `type=meeting-push-bind` 的**透传**挑战，端上收到后 `meetingAction=confirm`
   回执 nonce，证明持有该 CID；
3. 云函数把 `{kind:'route', tenant, actor, cid, platform}` 写入 `nuwax-meeting-push`（TTL 30 天）；
4. 邀请时 `publishInvites` 遍历所有登记行，按平台选路：
   - iOS → `ios-voip`（PushKit，仍要求 `registrationId` 与 APNs 环境一致）；
   - 鸿蒙 → `harmony-huawei`（Push Kit `voip_call`）；
   - Android → 查个推设备档案的 `brand` 选厂商通道（华为透传）；
   - Android **无厂商通道**（国行三星等）且登记行带 `nativeRing` 能力位 → `android-getui`
     个推透传原生来电（靠 `push-swipe-kill-sticky-keepalive.md` 的 STICKY 锚点把进程拉回来）；
     没带能力位 → 普通通知；
5. 无原生路由（未获批通话能力的厂商、查档失败、老客户端未声明能力）时仍发一条普通通知，
   点开直达会议，**不再静默丢弃**。

Android 的挑战透传只在 App 在线时可送达；鸿蒙没有等价的「数据消息必达」保证，因此鸿蒙登记
**不做挑战**（`bind` 直接写入）。补偿约束：响铃载荷必须点名本机用户（`calleeId`），且邀请只有
通过 IM 发送闸门的人才能发起 —— 知道别人的 CID 不足以让那台设备响铃；已有登记行不会被另一个
账号覆盖。

## 3. 事件版响铃载荷（`inviteSource=signal`）

无 `convId/msgId`，全部字段由推送自带：

```json
{
  "type": "voip", "scene": "meeting", "inviteSource": "signal",
  "calleeId": "3001", "callerId": "3000", "callId": "mc-…", "inviteId": "mc-…",
  "roomName": "room-demo", "title": "周会", "mediaType": "audio", "groupCall": false,
  "displayName": "张三", "passcode": "1234",
  "sendTime": 1795161600000, "expiresAt": 1795161660000,
  "pushEnvironment": "test", "delivery": "android-native"
}
```

- iOS 的 PushKit 载荷**不带** `roomName/passcode`（唤醒后经云函数 `lookup` 鉴权获取），其余字段照带；
- 鸿蒙保留 `roomName/passcode`（事件版没有消息可查）；
- Android 透传载荷带 `delivery=android-native`，`VoipPushPayload` 按 signal 分支校验并在
  `VoipBridge.receiveSignalMeetingInvitation` 直接进 Telecom/来电通知。

## 4. 端上改动

- Android：`VoipPushPayload` 接受无消息坐标的 signal 会议邀请；`VoipBridge.incoming` 对 signal
  跳过消息拉取，后台直接响铃（前台仍交给应用内邀请条）。
- 鸿蒙：`pushInvitation` / `resolvePushInvitation` 接受 signal，不再要求 `convId/msgId`；
  `markMeetingInviteHandled` 不再缓存空 `msgId`（否则后续邀请全被拦）。
- JS（`utils/im/imPushClient.uts`）：`meeting-push-bind` 回执对 Android/鸿蒙新增；拿到 cid 后
  （`applyPushCid`）登记本机设备。iOS 仍由原生 PushKit 登记。

## 5. 环境与配置

**按部署空间自动判定，不需要新增环境变量。** 测试函数验证通过后整包拷到生产函数即可：

| 行为 | 测试空间（`TEST_SPACE`） | 其它空间（生产） |
|---|---|---|
| 原生响铃载荷 `pushEnvironment` | `test` | `production` |
| 鸿蒙 `voip_call` 的 `/pushOptions/testMessage` | 带 | 不带 |
| 会议邀请端点（`bind`/`send`/`lookup`…） | 开放 | `503`（复制过去默认关闭） |

既有变量保持原样：

| 变量 | 默认 | 说明 |
|---|---|---|
| `NUWAX_VOIP_HARMONY_MEETING_RING` | 开 | 设 `0` 关闭鸿蒙会议响铃 |
| `NUWAX_VOIP_IOS_APNS_ENVIRONMENT` | `development` | iOS 登记环境，必须与设备 PushKit 登记一致 |

## 6. 边界与后续

- **生产**：App 的会议邀请只在测试环境经云函数（`getMeetingInviteCloudUrl` 为空即直连 IM），
  生产要响铃需要 IM 侧对事件版邀请补离线推送，或给云函数开通同一套设备登记。届时建议直接
  复用本函数的逐设备选路，不必再写一遍。
- **PC 发起的会议目前没有任何离线投递**：PC 直接 `POST /calls/meeting-invite`，IM 只广播
  3007 给在线设备，不经过本云函数 ⇒ 划掉 / 离线的设备收不到（与品牌无关）。这需要 IM 侧
  在 `sendMeetingInvite` 里补离线推送，端上无法补救。
- Android **无厂商通道**设备（三星）登记后默认仍是普通通知回退：个推自建通道在进程被杀后
  无法保证按时送达，送达与响铃都依赖端上 STICKY 保活（见 push-swipe-kill-sticky-keepalive.md）。
  端上声明 `nativeRing` 能力后改走 `android-getui` 透传原生来电，见下节。
- iOS 用户从多任务上滑强杀 App 后，系统不投递 PushKit，直到用户重新打开 App；这是平台限制。
- 端上关闭 IM 通知开关时不再登记（iOS 同口径），恢复后回前台重新登记。

## 7. Android 无厂商通道的原生来电（`nativeRing` 能力位）

三星这类设备没有 `device_token`，厂商通话路由为空。升级路径：

1. 端上 `bind` / `confirm` 带 `nativeRing: true`（`utils/im/imPushClient.uts`
   `meetingNativeRingCapable()`），云函数把它写进 `nuwax-meeting-push` 的路线行；
2. 邀请时 `routeForBinding` 对「无厂商 token / 品牌不在通话能力表里」的 Android 返回
   `{platform:'android', transport:'android-getui'}`，`prepareNativeVoip` 产出的 signal
   载荷带 `delivery=android-native`，经个推透传下发；
3. 划掉后 STICKY 锚点把进程拉回，`PushRuntime` → `VoipBridge.receiveUniPush` →
   `receiveSignalMeetingInvitation` 直接进 `VoipIncomingActivity` 全屏来电。

★★**能力位必须和基座一致**：`VoipPushPayload` 的 signal 分支与
`VoipBridge.receiveSignalMeetingInvitation` 是原生代码（2026-11-30 起），老基座收到 signal
透传时 `VoipPushPayload.invitation()` 解析不出邀请 ⇒ `ImHeadlessPush` 又把它当 `type=voip`
一票否决 ⇒ **整条推送被吞掉，连普通通知都没有**。所以老包/老基座绝不能声明 `nativeRing`，
必须重打 Android 自定义基座（含 `nuwax-voip` 与 `nuwax-push-keepalive` 的原生类）后才生效。

验证口径：划掉 App → **由 App 发起**会议邀请（PC 发起不经过本云函数，见 §6）→ 三星应出现
全屏来电而不是通知；若没有，先看 `adb shell dumpsys activity services com.nuwax.app` 里保活
服务是否还在，再查 `VoipBridge` 的 `native push routed to call` 调试日志与全屏通知权限。

### 7.1 后端离线推送的事件版信封（2026-11-30 新增）

IM 后端会给会议邀请补离线推送，信封形如
`{ type:"voip", payload:{ scene:"meeting", convId, convType, inviteId, callId, calleeId,
roomName, title, senderName, mediaType, silent, groupCall, sendTime, expiresAt } }`，
**没有 `msgId`**。旧实现把它当「消息版会议」校验（必须 convId+msgId），直接
`400 invalid meeting invitation locator` 整条丢弃（真机日志 22:09:41，`ms=1`）。

现在 `prepareVoipScene` 按「有 msgId = 消息版 / 无 msgId = 事件版」分流，事件版走
`prepareMeetingSignal` 的响铃口径 + 逐设备选路；后端在 `payload.androidGetui` 里点名的
CID 走个推透传（三星即此路），其余设备回退一条 `meeting_invite` 普通通知。
`[push-send] meeting decision` 日志里的 `event` 字段可区分两种信封。

## 8. 原生响铃期间的收铃与发起人头像（2026-11-30）

进程被划掉后应用内邀请条（JS）不运行，原生 `VoipBridge` 必须自己兜住两件事：

- **收铃**：邀请响铃期间每 20 秒查一次
  `GET /api/instant-message/meetings/public/rooms/{room}`（与应用内邀请条
  `ROOM_POLL_INTERVAL_MS` 同口径），`status=2`（已结束）/`3`（已取消）时走与 60 秒
  自然过期相同的收尾（`meetingInvite` action=timeout + 停铃 + 关原生页）。
  查询失败 / `status` 缺失一律保持响铃，不凭一次网络抖动误收。此前 IM 的
  `meeting:invite-handled` 只发给在线设备，挂断帧漏收就会一直响到 60 秒过期。
- **发起人头像**：1:1 通话的振铃头像是原生用推送里的 `convId` 拉
  `/conversations/{convId}` 的 `peerAvatar` 得到的；事件版会议/群通话邀请没有会话坐标，
  只能靠推送自带的 `senderAvatar`。现在补三级兜底，均按 `callerId` 精确匹配**发起人**
  本人（绝不拿群头像顶替）：会话对端（有 convId 时；群会话取成员列表里 callerId 那一行）
  → 通讯录 → `search/contacts`（用推送里的发起人昵称搜人，按 userId 命中）。
  推送地址不可读时同样会回退重解析，原生页对头像加载也做了 3 次重试，避免冷启动
  首次请求超时把真实头像永久钉成首字圆。

## 9. 通话中的会议邀请轻提示（Android 原生通话页）

被叫方如果由系统来电页（`VoipIncomingActivity`）接管，整个通话期间 uvue 页面都在它下面，
应用内邀请条（JS）被遮住，只能由原生 `VoipNativeCallView` 投影一条轻提示。原实现只有
两行纯文本：

- 卡片挂在页头下方，视频通话时为了让开右上角本地画面被设成 `marginEnd=126dp`，
  实测（小米）整条卡片偏左、与其它元素对不齐；
- 没有忽略/加入入口，用户无法收起或意识到可以稍后入会。

现在：

- 卡片固定在**页头下方（屏幕顶部）**、整行宽度，仍与页面左右 16dp 边距对齐；
- 视频通话时不再用 `marginEnd` 给小窗让位，而是**把右上角本地小窗整体下移**到横幅以下
  （横幅高度按实际内容测量）；极矮屏幕放不下时临时收起小窗，横幅消失后自动恢复；
- 会议邀请（`mediaHintInviteId` 非空）带「忽略 / 加入」按钮，普通消息提示保持纯文本；
- 「加入」在通话中**置灰**（与应用内邀请条的忙线态同色），点击只提示「请先结束当前通话或
  会议，再加入新会议」（与 PC 同口径，绝不自动挂断）；通话结束后原生页收起，原邀请条仍在
  有效期内可加入。
- 「忽略」只收起提示并走 `meetingInvite(action=reject)` 回写 handled，**不影响当前通话**；
- Android 端 `meetingInvite` 的 reject/timeout 也会收起应用内邀请条（原先只在 iOS/鸿蒙做），
  避免原生页关闭后看到一条已经被拒绝的横幅。
