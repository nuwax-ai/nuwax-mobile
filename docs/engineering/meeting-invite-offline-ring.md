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
   - Android → 查个推设备档案的 `brand` 选厂商通道（华为透传），无厂商 token 时回退普通通知；
5. 无原生路由（未获批通话能力的厂商、查档失败）时仍发一条普通通知，点开直达会议，**不再静默丢弃**。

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
- Android **无厂商通道**设备（三星）登记后只做普通通知回退：个推自建通道在进程被杀后无法保证
  按时送达，响铃依赖端上 STICKY 保活（见 push-swipe-kill-sticky-keepalive.md）。
- iOS 用户从多任务上滑强杀 App 后，系统不投递 PushKit，直到用户重新打开 App；这是平台限制。
- 端上关闭 IM 通知开关时不再登记（iOS 同口径），恢复后回前台重新登记。
