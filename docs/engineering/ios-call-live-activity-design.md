# iOS 通话与会议邀请：上架改造工作记录

状态：**实施中，不可用于提审**。本方案保留一对一通话和会议；灵动岛承载邀请及进行中的状态。此文不代表推送、打包或真机验收已完成。

## 2026-12-07 测试断点

- 已用开发签名测试包在 iPhone 16 验证 ActivityKit 令牌登记。直接从 APNs 沙盒发送测试卡片得到 HTTP 200，手机在主屏幕显示「会议邀请」，点击可以打开 App。该测试卡片没有对应的业务会议记录。
- 从 vivo 和 PC Web 发出的真实点名邀请到达了 `push-send-test`，尚未验收上岛和点回后恢复邀请。PC Web 的测试日志显示走 IM 后端签名回调，现有 ActivityKit 选路只接在 App 调用的会议接口上。签名回调改造保留了查询设备登记的草稿，回调入口还需接线，避免 App 发起和后端补推导致重复活动。
- 刘海屏与系统兼容分别验收。支持远程启动但没有灵动岛的设备检查锁屏实时活动；系统低于 iOS 17.2、没有可用启动令牌或关闭实时活动时检查普通 UniPush 通知。iPhone 13 记录为 iOS 17.1.1，适合验证普通通知。当前保存的是本地降级改动，尚未部署或真机验证。
- 正式提审与此分支独立。提审分支从 `feat-2026.11` 派生，按 App Store 审核反馈处理系统来电及 VoIP 后台模式，保留 App 内通话和会议。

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
| 邀请到达时在后台或无进程 | iOS 17.2+ 可由服务端推送启动实时活动；用户点击后打开 App，并重新校验邀请 | 测试包将活动启动令牌登记到测试云函数，由 APNs 沙盒发送，依赖 Widget 扩展和点击路由 |
| 低版本、活动关闭或推送不可用 | 普通通知作为降级；送达和点击恢复需要端到端验证 | 服务端实际通知路由、用户权限、设备状态 |

上述不是系统来电界面，不保证持续响铃、锁屏全屏或实时活动一定送达。无论通过哪种入口，都要验证邀请归属、有效期和当前业务状态，避免旧邀请或其他账号的邀请触发接听。

## UniPush 云函数对接

现有云函数源码在 `uniCloud-alipay/cloudfunctions/push-send` 和 `push-send-test`。当前代码里的 iOS 来电仍使用 `voip` 推送和 PushKit 登记，尚未看到 ActivityKit 登记或 `liveactivity` 路由。个推文档支持活动推送，但当前测试基座缺少启动令牌登记接口。按用户确认，先在 `push-send-test` 增加仅供测试账号和 APNs 沙盒使用的直连；普通推送继续走 UniPush。生产接口及功能开关未改。当前检出的 IM 服务端工作区包含未提交改动，且不是已验证的线上版本；不能据此声称线上有或没有对应能力。

1. 测试包在隐私授权及测试账号登录后采集 ActivityKit 的 push-to-start token（iOS 17.2+）和每个活动的 update token，并经认证和 CID 挑战绑定到 `push-send-test`。令牌使用 AES-256-GCM 加密保存，密钥、APNs p8 和令牌均不得写入仓库或日志。接口返回值只是入参检查，不代表服务端登记成功。不要把令牌写日志。本机既有 `Nuwax-iOS-1.4.2-142-f8a5c619e.ipa`、HBuilderX 5.34 标准基座及官网下载的 5.38 离线 SDK 中，`DCloudUTSExtAPI` 二进制均有 `registerLiveActivity:activityToken:sequenceNum:`，没有搜到 `registerLiveActivity:pushToStartToken:sequenceNum:`；静态检查表明现有基座不能按该方法向个推上报启动令牌。个推 API 页面称后一入口需 3.1.7.0+，但官网下载的 3.1.2.0 SDK 头文件已声明该方法，更新日志对更早版本又有不同的方法签名；应以实际二进制、回调和真机结果确认，不以文档中的单一版本号作判断。个推类被打进 DCloud 动态框架内，不能简单另行加载一份同名 SDK 当作安全升级方案。
2. 云函数需沿用已认证用户和物理设备/CID 绑定、环境隔离与权限校验，按真实被叫、有效期和静默标记路由。个推 `type=liveactivity` 的 start 不用 `laId`，update/end 要传与客户端登记一致的 `laId`。不能把 PushKit token 当成活动 token，也不能盲信客户端提交的目标 CID。
3. 更新和结束必须覆盖取消、超时、其他设备接听/忽略和账号切换；设备不支持、登记失败或服务端推送失败时走普通通知降级，避免重复提醒。实时活动送达/结束并非可靠业务状态来源，用户打开 App 后仍需向业务服务校验。
4. 个推文档说明 `liveactivity` 不支持 p12 APNs 证书，需核对实际推送服务的 p8 配置；测试和生产云函数及版本必须分别核实。修改本仓源码不等于已发布云端。

`NuwaxCallActivityAttributes` 是当前客户端草稿，必须在主 App 与 Widget 中使用同一份定义，服务端 JSON 字段与 Swift `Codable` 命名完全一致后才能联调。展示字段不得包含密码、访问令牌或会议密钥。

`push-send-test` 的 `activityVersion=2` 是测试沙盒直连路径：只有配置 `NUWAX_IOS_LIVE_ACTIVITY_ENABLED=1`、设备完成 CID 证明且开发签名包登录测试环境时才可发送。云函数还需配置 `NUWAX_ACTIVITY_TOKEN_KEY`（64 位十六进制随机密钥）、`NUWAX_APNS_TEAM_ID`、`NUWAX_APNS_KEY_ID`、`NUWAX_APNS_PRIVATE_KEY`、`NUWAX_APNS_BUNDLE_ID`；各值由测试环境的安全配置注入。`activityVersion=1` 保留个推方案草稿。APNs 立即拒绝时才走普通通知，成功仅表示 APNs 受理。会议已处理时尽力发送结束，过期显示由 stale-date 提示；取消和过期自动结束、一对一通话活动及完整设备验收仍未完成。不得将本地实现或 APNs 受理等同于真机送达。

## 打包和验证

- 新增独立 Widget 扩展，与现有 `MeetingBroadcast.appex` 共存；分别准备 App ID、签名描述文件并在 DCloud 云打包输入中验证。主 App 需声明 `NSSupportsLiveActivities`。
- 审核实际 IPA 的主包和每个扩展的 plist、架构、签名与版本；对 PushKit、系统来电提供者和 `voip` 后台模式逐项检查，同时单独记录保留的语音笔记观察器。
- 当前仓库默认不运行 HBuilderX 或平台编译；需要用户明确要求后再构建。真正验收仍需有签名的真机包和服务端：前台、后台活进程、系统挂起、无进程、锁屏、取消/超时、跨设备处理、无权限和低版本降级均应实测。

参考：[Apple ActivityKit 推送启动与更新](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications)、[个推灵动岛推送](https://docs.getui.com/getui/scene/la/)、[个推 iOS 参数](https://docs.getui.com/getui/server/rest_v2/common_args/)。
