# iOS 通话与会议邀请：上架改造工作记录

状态：**实施中，不可用于提审**。本方案保留一对一通话和会议；灵动岛承载邀请及进行中的状态。此文不代表推送、打包或真机验收已完成。

## 现状和边界

- 当前 iOS 通话模块 `nuwax-voip` 在启动时恢复 PushKit 注册，并使用 CallKit 或 LiveCommunicationKit 展示系统来电；只关 UTS 开关不能移除原生注册或打包依赖。
- 会议媒体走 `nuwax-livekit`，会议邀请有 IM 消息及推送链路；不得把移除系统来电等同于移除会议媒体。
- 语音笔记 `VoiceNoteM4aBridge.swift` 的 `CXCallObserver` 按已确认的决定保留。它仍会引入 CallKit 符号；审核是否接受需以 Apple 回复为准，不能宣称 IPA 完全不含 CallKit。
- `scripts/check-app-no-voip.py` 同时匹配 LiveKit；该脚本服务于不带通话和会议媒体的旧包，不能作为本方案通过与否的唯一判据。
- 新的 iOS 原生通话实现需保留前台媒体和邀请状态机，但不可再创建系统来电提供者或注册 PushKit。Android、鸿蒙行为不应改变。

## 生命周期与协作

| 状态 | 一对一通话 / 会议邀请 | 依赖 |
| --- | --- | --- |
| App 前台 | 应用内提示和接听；前台可启动实时活动 | App 自身状态机、媒体权限、Widget 扩展 |
| 已有活动、App 转后台 | 更新或结束已有活动，实际执行时机受系统调度影响 | ActivityKit、本地或服务端活动更新 |
| 邀请到达时在后台或无进程 | iOS 17.2+ 可由服务端推送启动实时活动；用户点击后打开 App，并重新校验邀请 | 活动启动令牌向个推登记、UniPush/个推 APNs 推送、Widget 扩展、点击路由 |
| 低版本、活动关闭或推送不可用 | 普通通知作为降级；送达和点击恢复需要端到端验证 | 服务端实际通知路由、用户权限、设备状态 |

上述不是系统来电界面，不保证持续响铃、锁屏全屏或实时活动一定送达。无论通过哪种入口，都要验证邀请归属、有效期和当前业务状态，避免旧邀请或其他账号的邀请触发接听。

## UniPush 云函数对接

现有云函数源码在 `uniCloud-alipay/cloudfunctions/push-send` 和 `push-send-test`。当前代码里的 iOS 来电仍使用 `voip` 推送和 PushKit 登记，尚未看到 ActivityKit 登记或 `liveactivity` 路由。个推文档支持客户端通过 SDK 登记活动令牌，并按 CID 发送 `type=liveactivity`；因此可沿用现有云函数，**不必预设另建 APNs 直连服务**。具体 SDK 版本、个推 APNs 凭据类型、线上云函数和设备实测仍待核对。当前检出的 IM 服务端工作区包含未提交改动，且不是已验证的线上版本；不能据此声称线上有或没有对应能力。

1. 前台完成隐私授权与登录后，将 ActivityKit 的 push-to-start token（iOS 17.2+）和每个活动的 update token 分别交给现有个推 SDK；处理 token、CID 轮换和注册结果。个推文档对启动令牌要求 SDK 3.1.7.0+；接口返回值只是入参检查，不代表服务端登记成功。不要把令牌写日志。本机既有 `Nuwax-iOS-1.4.2-142-f8a5c619e.ipa` 的 `DCloudUTSExtAPI` 二进制有 `registerLiveActivity:activityToken:sequenceNum:`，没有搜到 `registerLiveActivity:pushToStartToken:sequenceNum:`；仅说明该历史包不具备已发现的启动令牌入口，当前及新版基座需分别核查，可能需要升级个推 SDK。
2. 云函数需沿用已认证用户和物理设备/CID 绑定、环境隔离与权限校验，按真实被叫、有效期和静默标记路由。个推 `type=liveactivity` 的 start 不用 `laId`，update/end 要传与客户端登记一致的 `laId`。不能把 PushKit token 当成活动 token，也不能盲信客户端提交的目标 CID。
3. 更新和结束必须覆盖取消、超时、其他设备接听/忽略和账号切换；设备不支持、登记失败或服务端推送失败时走普通通知降级，避免重复提醒。实时活动送达/结束并非可靠业务状态来源，用户打开 App 后仍需向业务服务校验。
4. 个推文档说明 `liveactivity` 不支持 p12 APNs 证书，需核对实际推送服务的 p8 配置；测试和生产云函数及版本必须分别核实。修改本仓源码不等于已发布云端。

`NuwaxCallActivityAttributes` 是当前客户端草稿，必须在主 App 与 Widget 中使用同一份定义，服务端 JSON 字段与 Swift `Codable` 命名完全一致后才能联调。展示字段不得包含密码、访问令牌或会议密钥。

当前草稿将 `laId` 定义为 `la-` 加 `SHA256(kind + ":" + identifier)` 的小写十六进制；Swift 与云函数使用同一规则。`identifier` 是校验后的业务邀请 ID，`kind` 只能是 `call` 或 `meeting`。当前的云函数辅助模块只构造候选载荷，尚未接入线上分发或处理回执；不能据此认定推送可用。

## 打包和验证

- 新增独立 Widget 扩展，与现有 `MeetingBroadcast.appex` 共存；分别准备 App ID、签名描述文件并在 DCloud 云打包输入中验证。主 App 需声明 `NSSupportsLiveActivities`。
- 审核实际 IPA 的主包和每个扩展的 plist、架构、签名与版本；对 PushKit、系统来电提供者和 `voip` 后台模式逐项检查，同时单独记录保留的语音笔记观察器。
- 当前仓库默认不运行 HBuilderX 或平台编译；需要用户明确要求后再构建。真正验收仍需有签名的真机包和服务端：前台、后台活进程、系统挂起、无进程、锁屏、取消/超时、跨设备处理、无权限和低版本降级均应实测。

参考：[Apple ActivityKit 推送启动与更新](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications)、[个推灵动岛推送](https://docs.getui.com/getui/scene/la/)、[个推 iOS 参数](https://docs.getui.com/getui/server/rest_v2/common_args/)。
