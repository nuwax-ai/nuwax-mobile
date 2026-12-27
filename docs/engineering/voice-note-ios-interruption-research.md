# 伙伴页录音被来电中断（iOS）方案调研

调研日期为 2026-11-27。以下复核以 `feat-2026.11.24` 为准。第 0～10 节保留 zcode 原始调研记录。

## feat-2026.11.24 复核与建议

内网远端为 `34ce7d2f9`，GitHub 远端为 `bcda41acd`。两端的录音 Swift、UTS、面板及上传实现一致。以下只评估 iOS，场景是伙伴页录音时接起飞书或微信语音，挂断后仍停在对方 App。

**当前版本不能承诺「接听飞书或微信，挂断后停在对方 App，女娲自动续录」。** 同事记录的真机结果是返回女娲后才续录。当前分支有两道门槛：后台进程需要有执行机会，原生还需要拿到恢复信号并成功重新启用录音。第一段落盘、第一段服务端入库、后台续录应各自验收。

### 当前真机及安装包

| 项目 | 已核对结果 |
| --- | --- |
| iPhone 16 | iOS 27.3，USB 可用，已装女娲 `1.4.1 (141)`。用于确认旧通知行为，并验证 iOS 27 新通知。 |
| iPhone 13 | iOS 17.1.1，网络可用，已装女娲 `1.4.1 (141)`。用于验证旧通知、首段上传和回前台行为。 |
| 安装包来源 | 本机的 `Nuwax-iOS-Test-20261127-151845.ipa` 和 `…-160058.ipa` 带有 `11.24` 第三方中断逻辑的 Swift 日志特征。同为 `1.4.1 (141)` 的 `ios-cloud-145055.ipa` 未检出该特征。设备读回的版本号不足以确认安装包来自哪个提交。 |
| iOS 实测证据 | 同事文档记录了第三方通话挂断后返回女娲才续录。本轮完成代码、设备和包的只读检查，未编译、安装或重打通话。第一段在中断时是否封口、挂断前后是否已入库，以及恢复信号的到达时间，仍缺同一次通话的对应记录。 |

### 当前代码在什么位置停住

| 环节 | 分支上的实现与限制 |
| --- | --- |
| 识别接通并封口 | `watchThirdPartyAudio` 在响铃后给出至少 0.8 秒观察窗口。原录音器仍未恢复写入时，原生调用 `stop()`，随后把 `began` 交给 UTS 消费。若进程执行到这一步前被挂起，处理会延后。若进程随后被杀，则依赖下次启动时补封口。 |
| 数据保全 | `closeRecorder` 对已经被系统打断的录音器读取 `currentTime`，然后封口。文件非空但时长为 0 时也会被删除。Apple 说明已停止的录音器读数为 0，这个读数在当前来电场景的结果待复现。UTS 的 `sealInterruptedIosSegment` 和 `closeSegment` 也有读取时长后删除的分支，因此原生和 UTS 都需要统一判定。 |
| 第一段上传 | UTS 大约每 500 毫秒轮询，消费 `began` 后登记分段、调用 `pumpQueue`，取得 `noteId` 后才由 `uni.uploadFile` 提交。文件封口、触发请求、服务端返回成功属于三个时间点。缺少其中任一步时目前依赖补传。 |
| 挂断后续录 | 现有 `ended` 会直接触发原生续录，UTS 随后接管新文件。没收到 `ended` 时，即使原生定时器还在执行，`watchThirdPartyAudio` 和 `resumeRecordingAfterInterrupt` 都会拦住后台新开文件。系统电话另走 `CXCallObserver.calls`，同事测试中的飞书和微信没有进入该列表。 |

[Swift 中断处理](https://github.com/nuwax-ai/nuwax-mobile/blob/bcda41acd36fa4fd0f21546f97cb3af4fd14783b/uni_modules/nuwax-stream-pcm-player/utssdk/app-ios/VoiceNoteM4aBridge.swift#L871) · [Swift 封口](https://github.com/nuwax-ai/nuwax-mobile/blob/bcda41acd36fa4fd0f21546f97cb3af4fd14783b/uni_modules/nuwax-stream-pcm-player/utssdk/app-ios/VoiceNoteM4aBridge.swift#L1163) · [UTS 分段与排队](https://github.com/nuwax-ai/nuwax-mobile/blob/bcda41acd36fa4fd0f21546f97cb3af4fd14783b/utils/voice-note/voiceNoteEngine.uts#L2374) · [上传请求](https://github.com/nuwax-ai/nuwax-mobile/blob/bcda41acd36fa4fd0f21546f97cb3af4fd14783b/servers/voiceNote.uts#L358) · [同事方案与真机观察](https://git.yichamao.com/agent-platform/agent-platform-front-weapp/-/blob/34ce7d2f94951611e3f90671527b9c1f970334b0/docs/engineering/voice-note-recording.md#L139) · [Apple currentTime](https://developer.apple.com/documentation/avfaudio/avaudiorecorder/currenttime) · [Apple CXCallObserver](https://developer.apple.com/documentation/callkit/cxcallobserver)

```mermaid
flowchart TD
    A[用户开始录音] --> B[接听飞书或微信，女娲退后台]
    B --> C[原生封口第一段并保留文件]
    C --> D[登记分段并提交上传]
    C --> E{后台收到恢复信号且录音能启动}
    E -->|是| F[原生开新段，界面回读状态]
    E -->|否| G[继续等待，返回女娲后重新检查]
```

### 调整顺序

1. **锁定基线，复现一通完整电话。** 用匹配 `11.24` 的 iOS 自定义包，记录 Git 提交、原生代码或构建指纹及 IPA SHA-256。两台设备先跑相同脚本，断开调试器。用同一条时间线记录 `began`、原生封口及文件时长、UTS 收事件、`noteId` 是否就绪、上传发起与服务端确认、`ended`、启动录音和首个有效采样。两个设备都先做短通话，再做超过 3 分钟的通话。以下判定用于选下一项改动。

   | 观测结果 | 后续处理 |
   | --- | --- |
   | 封口没发生，或文件有内容但时长读成 0 | 修封口和文件保留路径，先让第一段可恢复。 |
   | 第一段有效，但挂起前未发出请求 | 看 UTS 交接和 `noteId`，验证从原生直接把有效文件交给系统。 |
   | 请求已发出，但服务端无首段 | 用上传响应和服务端笔记详情区分排队、网络、鉴权及接口失败。 |
   | 挂断后未收到恢复信号，或只在回前台收到 | iOS 27 试验单独记录系统恢复建议的时机，保留前台恢复路径。 |
   | 后台收到信号，仍无新采样 | 记录原生返回点和 `setActive` 的错误域及代码，确认是会话状态、麦克风占用还是重启录音失败。 |

2. **修第一段保全。** Swift 在中断封口后保存可重放的分段记录，至少含录音会话标识、原段序号、文件路径、采集时长或待确认状态。UTS 消费同一条记录并去重。时长取可信的采集读数或文件音轨，确认损坏前保留非空待修复文件。保留既有 m4a 补封口和回前台对账，避免用墙钟把通话时长写入录音。此阶段通过标准是接通前口令始终可恢复播放，包括来电后切后台及冷启动恢复。 [Apple 录音时长](https://developer.apple.com/documentation/avfaudio/avaudiorecorder/currenttime)
3. **独立验证首段后台入库。** 现有创建流程在开始采集后尽早获取 `noteId`。在 `noteId`、鉴权和有效文件齐备时，原生提交文件形式的 multipart 任务给后台 `URLSession`，让系统承接已提交任务。保留任务和原段序号的映射，业务成功后才标记已上传，未交接、无 `noteId`、失败或强退后回到现有队列补传。客户端注释说相同段号重传会覆盖，试验要验证服务端只有一份。先用一条现有上传接口验证挂起、回调和补传，随后再把它接进录音状态机。本机 HBuilderX 的 `UTSiOSHookProxy` 无后台 URLSession 完成回调，需验证可控的 iOS 宿主 `AppDelegate` 接续；如目标发包方式无法提供这个入口，该方式的冷启动对账仍待解决。后台发起的任务由系统调度，不能承诺挂断前一定完成。 [上传接口实现](https://github.com/nuwax-ai/nuwax-mobile/blob/bcda41acd36fa4fd0f21546f97cb3af4fd14783b/servers/voiceNote.uts#L349) · [Apple 后台文件传输](https://developer.apple.com/documentation/foundation/downloading-files-in-the-background) · [Apple 宿主回调](https://developer.apple.com/documentation/uikit/uiapplicationdelegate/application(_:handleeventsforbackgroundurlsession:completionhandler:)) · [DCloud UTSiOSHookProxy](https://doc.dcloud.net.cn/uni-app-x/uts/utsioshookproxy.html)
4. **单独验证 iOS 27 后台续录。** 第一轮在 `VoiceNoteM4aBridge` 中旁听 `didBecomeInactiveNotification` 与 `resumptionRecommendationNotification` 并记时间，保留原有录音动作，先确定 `.shouldResume` 是在挂断前、挂断后后台、还是回前台才送达。新通知的恢复建议独立于打断方是否发旧的结束信号，Apple 对它的公开描述面向音频播放，未承诺唤醒已挂起的录音进程。如果新信号在测试场景中可信，第二轮才接入现有 Swift 恢复入口，和旧 `ended` 去重。确认录音会话仍有效、重新激活成功且新文件实际取得采样后，由 UTS 接管。旧系统沿用旧通知和系统电话路径。 [Apple 音频中断与恢复建议](https://developer.apple.com/documentation/avfaudio/handling-audio-interruptions) · [Apple 后台执行限制](https://developer.apple.com/forums/thread/685525)

在同一基线上把 `mixWithOthers` 作为独立实验项，分别观察它对中断、恢复信号和重新激活的影响。若日志已明确是非混音会话无法在后台激活，可额外对照只在恢复时启用混音。遇到 `insufficientPriority` 保持暂停。当前的静音循环撑不过同事记录的长通话，`isOtherAudioPlaying` 和录音电平也无法确认挂断。 [Apple 音频会话激活](https://developer.apple.com/documentation/avfaudio/avaudiosession/setactive(_:options:)) · [Apple 音频会话错误](https://developer.apple.com/documentation/coreaudiotypes/avaudiosession/errorcode/insufficientpriority)

如果长通话试验仍收不到可用恢复信号，上线时提示「录音因通话暂停，返回女娲后继续」。用户手动暂停或结束后取消自动恢复意图。进程被杀或用户划掉时沿用补封口和补传。首段后台入库通过后可以单独交付，跨 App 后台续录按真机通过的系统和场景开放。 [Apple 后台执行限制](https://developer.apple.com/forums/thread/685525)

### 真机如何判定

使用匹配该分支的自定义包，脱离调试器，覆盖一台 iOS 27+ 和一台仍受支持的旧系统。以飞书和微信的已接听语音为主，分别跑短通话和 3 分钟以上通话，挂断后先留在对方 App，说一段独有的测试口令，再回女娲。另测通话期间切回女娲、拒接、蜂窝或 FaceTime、用户手动暂停。测试只用约定的测试音频。

- **录音数据。** 接通前口令在第一段中可播放。通话时间不计入录音，通话中口令未被采集。只有挂断后、回女娲前说出的口令进入新段，才算后台续录成功。
- **上传。** 回女娲前，从服务端确认第一段已入库，按 `noteId` 和段序号对账。断网再恢复时应最终可上传且服务端只有一份。测试同时记录第一段封口结果和任务交接时间。
- **诊断。** 记录 App 前后台时间、原生观察中断与恢复的时间、后台任务过期、录音器最后可用时长、封口后文件时长、`setActive` 错误域及代码、新段首个有效采样、服务端确认时间。若无恢复事件，通过 App 生命周期及原生日志间隔区分「仍有执行机会但没收到通知」和「长通话期间没有可观察到的执行」。若有事件却没录上，继续检查代码门槛和音频会话错误。

旧记录中「用 `feat-2026.11` 的包验证混音」「按电平剪掉通话时间」和「用定时后台下载唤醒」的建议，以本节方案为准。

## iOS 同类产品调研

调研于 2026-11-27。以下是厂商文档、App Store 开发者发布说明及公开实现给出的行为。尚未对竞品做真机拨测。同类产品有自动续录案例，第三方 VoIP 挂断后保持在对方界面的结果仍需按具体场景验证。

| 场景与产品 | 已公开的做法 | 对伙伴页录音的参考 |
| --- | --- | --- |
| 本机环境录音 · Apple 语音备忘录 | 可边录边切应用，另一 App 播放声音时会停录。运行中的录音可显示在灵动岛。 [Apple 使用手册](https://support.apple.com/guide/iphone/make-a-recording-iph4d2a39a3b/ios) | 普通切后台和音频会话被抢占应分别验收。活跃提示可以帮助用户识别录音状态。 |
| 本机转写 · Otter、Notta | Otter 说明来电期间现场录音暂停，网络断开时本地采集可继续，恢复网络后续传。未传完时可回到原设备打开 App。Notta 明确语音、视频通话可能抢占麦克风并停止手机端录音。 [Otter 通话行为](https://help.otter.ai/hc/en-us/articles/37814850589975-Record-and-transcribe-a-phone-call) · [Otter 上传说明](https://help.otter.ai/hc/en-us/articles/40917035359255-Otter-Recording-Best-Practices-Pause-Resume-and-Upload) · [Notta 中断说明](https://support.notta.ai/hc/en-us/articles/37998470145691-Why-does-recording-stop-midway-on-the-Notta-mobile-app) | 将采集、文件保全和上传状态各自记录。未完成网络传输时通过原设备补传。 |
| 本机录音恢复 · VAYS、RXNT Ambient IQ、微软 DAXKit | VAYS 发布说明描述了电话中断后新开一段、结束时归并、恢复失败时保留已录内容。RXNT 的 iOS 指南提到系统及消息 App 通话后可续录，也建议进入录音页确认会议打断场景。DAXKit 提供自动恢复、手动恢复和中断提示的策略，并说明表现受 iOS 版本影响。 [VAYS 版本历史](https://apps.apple.com/us/app/vays-voice-recorder-notes/id6763947081?platform=iphone) · [RXNT iOS 使用指南](https://5095448.fs1.hubspotusercontent-na1.net/hubfs/5095448/Ambient%20IQ-Best%20Practices.pdf) · [微软 DAXKit](https://learn.microsoft.com/en-us/industry/healthcare/dragon-copilot/sdk/daxkit/implement/microphone-interruptions) | 优先复测 VAYS 这类同为本机录音的产品。厂商未写明长通话结束后留在飞书或微信时的采样表现。 |
| 工程实现 · RisingStack iOS 录音项目 | 用 `AVAudioRecorder` 和 `playAndRecord + mixWithOthers`，从 `ended` 回调尝试续录。工程团队报告部分通话场景可在后台恢复，公开文章未给出目标第三方通话、系统版本和长通话矩阵。 [工程文章](https://blog.risingstack.com/reliable-background-recording-on-ios-watchos/) | 混音可能影响其他音频是否造成中断，以及后台重新激活是否成功。文章中的恢复仍依赖触发信号。 |
| 自有会议 · Zoom、飞书、Teams | Zoom iOS 的会议录制走云端。飞书会议可云录音频、参会人视频和共享画面，生成妙记。Teams 明确录制发起人退出后，会议录制仍可继续。 [Zoom 移动端云录制](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0066238) · [飞书云录制](https://www.feishu.cn/hc/zh-CN/articles/360043230014) · [Teams 会议录制](https://support.microsoft.com/en-gb/teams/meetings/start-stop-and-find-meeting-recordings-in-microsoft-teams) | 女娲自有会议可以在 RTC 房间录已经发布的媒体轨。本机采集断开期间未送入房间的声音和画面，云端无从补采。 |
| 跨平台会议 · Notta Bot、Otter Notetaker | 机器人以参会者身份加入支持的会议，按等候室和主持人权限取得会内媒体。 [Notta Bot](https://support.notta.ai/hc/en-us/articles/20903974921243-Record-and-transcribe-online-meetings) · [Otter Notetaker](https://help.otter.ai/hc/en-us/articles/4425393298327-Otter-Notetaker-Overview) | 适合已接入的线上会议。女娲的线下环境录音仍取自本机麦克风。 |
| 独立硬件 · Plaud Note | 可由设备自行录制环境声音。电话录制模式使用贴在手机背部的振动传感器采集听筒声音。 [Plaud 录制模式说明](https://support.plaud.ai/hc/en-us/articles/50837232018585-What-is-the-difference-between-Note-Recording-and-Phone-Call-Recording) | 通过独立采集设备获得声音。对现有纯 App 方案没有直接依赖价值。 |

### 女娲自己的音视频通话

LiveKit Swift 的 CallKit 集成示例在 `didActivate` 到 `didDeactivate` 之间启用 RTC 音频引擎，并让 SDK 放弃自动管理同一个音频会话。女娲自有通话、会议和伙伴页采集值得明确谁拥有 `AVAudioSession`。iOS 的视频通话画中画可维持自有会议画面，摄像头继续工作取决于系统版本与多任务相机配置。服务端录制可以用房间整体或各已发布轨道作为输入。 [LiveKit Swift CallKit 集成](https://github.com/livekit/client-sdk-swift#integration-with-callkit) · [Apple 视频通话画中画](https://developer.apple.com/documentation/avkit/adopting-picture-in-picture-for-video-calls) · [LiveKit 房间录制](https://docs.livekit.io/transport/media/ingress-egress/egress/autoegress/)

### 调研后如何调整验证

1. **先按同一真机脚本对照女娲和一款本机录音产品。** 使用相同 iPhone、系统版本、飞书或微信版本，接起语音通话，挂断后继续停留在对方 App。分别在通话前、通话中、挂断后说不同的测试口令。前后两段可播放且中间无通话期采样，才表示后台续录符合需求。系统电话单独作为对照，短通话和长通话各记录。
2. **首段可恢复和补传优先交付。** 沿用 `11.24` 的分段，实现非空异常音频保留、封口结果持久化和重启对账。系统后台上传单独验收，用户停留对方 App 时从服务端确认首段入库。页面应准确显示采集中断及上传状态。
3. **做两项小范围对照。** 第一项观测 iOS 27 新通知与旧 `ended` 的到达时机。第二项在同一 `11.24` 基线上只改变录音会话 `mixWithOthers`，核对是否收到信号、`setActive` 结果和文件有效采样。如果后台依然没有可执行的恢复入口，以返回女娲后续录为交付兜底。Apple 对录音会话激活的文档说明，其他 App 持有通话时可能返回优先级不足，混音也没有提供跨 App 通话采集能力。 [Apple 音频中断](https://developer.apple.com/documentation/avfaudio/handling-audio-interruptions) · [Apple 音频会话激活](https://developer.apple.com/documentation/avfaudio/avaudiosession/setactive(_:options:))

## zcode 原始调研

第 0～8 节来自 `feat-2026.11` 当时的代码（`5d2a4d987`）。第 9 节是对 `gitlab/feat-2026.11.24` 当时实现（`8860ef0bb`）和同事方案的初步核对。

涉及代码：

- 引擎：[utils/voice-note/voiceNoteEngine.uts](../../utils/voice-note/voiceNoteEngine.uts)、[voiceNoteStore.uts](../../utils/voice-note/voiceNoteStore.uts)
- iOS 原生桥：[VoiceNoteM4aBridge.swift](../../uni_modules/nuwax-stream-pcm-player/utssdk/app-ios/VoiceNoteM4aBridge.swift)、[VoiceNoteBackgroundBridge.swift](../../uni_modules/nuwax-stream-pcm-player/utssdk/app-ios/VoiceNoteBackgroundBridge.swift)
- 面板：[voice-record-panel.uvue](../../pages/message/components/voice-record-panel/voice-record-panel.uvue)
- 生命周期钩子：[App.uvue](../../App.uvue)

## 0. 结论

1. **`feat-2026.11` 上的现有实现有问题，而且不是边界问题。** 伙伴页录音这条链路完全没有监听 iOS 音频中断，被打断后引擎仍认为自己在录，开放的那一段既不落盘也不上传。同事说「系统电话已经处理好」，是靠 2 分钟轮转碰巧续上的，时长是错的；分段一旦改成注释里写的 1 小时，这个场景也会坏。同事分支已经解决了其中大部分，见第 9 节。
2. **「被打断时保住已录内容并上传第一段」可以做实。** 做法是在原生收到中断通知的那一刻直接把当前段 `stop()` 封口，不依赖 JS。
3. **「接听后、停在飞书界面时自动恢复」在 iOS 上目前不成立。** 接听后飞书在前台并独占麦克风，我方退到后台且没有活动音频，进程会被挂起，收不到「通话结束」。同事分支试过静音保活，同事文档记录的真机现象仍是「要回到女娲才又开始录音」。Android 和鸿蒙不受此限，三端里只有 iOS 有这个问题。
4. **「用户回到 App 时自动恢复」可以做实**，这是保证路径。未接、秒挂这类中断发生时进程还活着，能在后台自动续上。
5. 推荐方案是「原生中断守护 + 分段续录」：原生负责封口和探测，JS 保持唯一的状态所有者。同事分支已经实现了封口、续录和回前台恢复。

## 1. 场景与时间线

用户在录音，飞书语音来电，用户接听，通话结束后手机停留在飞书界面。

下表「当前实现」一列是按代码推演的结果，未经真机复现。

| 阶段 | iOS 行为 | 当前实现 | 期望行为 |
| --- | --- | --- | --- |
| 来电响铃 | 系统停掉我方音频会话并发 `began`；`AVAudioRecorder` 被系统暂停 | 没人监听；`captureAlive` 仍为 true；计时器继续走 | 原生立即 `stop()` 封口当前段并上传；状态置「被中断」；计时停止 |
| 用户接听 | 飞书切到前台并占用麦克风；我方退后台，没有活动音频 | 没有任何处理 | 数据已在响铃时保住，状态已持久化 |
| 通话中 | 我方进程被挂起 | 没有代码运行 | 平台约束，无能为力 |
| 挂断 | 飞书释放麦克风；我方进程如果还活着才会收到 `ended` | 没有任何处理 | 进程活着就探测并续录新段；已挂起就等用户回来 |
| 用户回到 App | 进程恢复；补送一条带「曾挂起」标记的 `began` | 误判为仍在录；计时把通话时长算进去；实际要等下一次轮转才恢复 | 立即对账、上传、续录，并提示用户 |

和系统电话的差别：蜂窝电话在解锁状态下来电界面通常是横幅（系统设置里可改成全屏，锁屏时一定是全屏），我方往往还留在前台、进程不被挂起，所以挂断后回到 App 或下一次轮转时能续上。这和同事反馈的「系统电话已经处理好」对得上。飞书这类第三方 App 接听后会整体切到前台，我方变成后台且没有活动音频，于是被挂起。两种来电打断在 iOS 上走的是同一套中断机制，区别只在进程还活不活着。这一条是按平台规则推的，没有查飞书的实现，飞书官方文档也不会写这些。

## 2. iOS 平台事实

置信度：A 为 Apple 文档原文；B 为 Apple 文档加社区实测互相印证；C 为社区经验，需真机复验。

| # | 事实 | 用途 | 置信度 | 来源 |
| --- | --- | --- | --- | --- |
| F1 | 中断开始时系统自动暂停 AVFoundation 的录音或播放，恢复录音时会话会被重新激活 | 中断后录音器是「停了」而不是「还在录」 | A | [S1] 表 3-2 |
| F2 | 用户接听电话后 App 可能被挂起；忽略或拒接则系统发「中断结束」消息，App 继续运行 | 决定后台能否自动恢复 | A | [S1] |
| F3 | 不保证 `began` 一定有对应的 `ended`，App 要自己感知回到前台 | 恢复不能只依赖 `ended` | A | [S1]、[S3] |
| F4 | 进程被挂起时会话被停用；App 恢复运行后才收到通知，且带「曾挂起」标记 | 回前台时的识别信号 | A | [S2] |
| F5 | 录音器因中断停止时，系统不调用 `audioRecorderDidFinishRecording` | 不能靠 delegate 感知 | A | [S4] |
| F6 | 别的 App 正在通话时，`record` / `playAndRecord` 会话 `setActive` 失败，错误 `AVAudioSessionErrorInsufficientPriority` | 「麦克风是否已释放」的确定性探测 | A | [S5] |
| F7 | 不可混音的会话在后台激活会失败，错误 `CannotInterruptOthers`（`!int`）；只有 NowPlaying App 例外 | 我方已带 `mixWithOthers`，不受此限 | B | [S11]、[S12] |
| F8 | iOS 27 新增 `didBecomeInactive` / `didBecomeActive` / `resumptionRecommendation` 通知，旧 `interruptionNotification` 废弃；官方说明新通知不依赖对方的结束信号 | 需同时适配新旧系统 | A | [S3] |
| F9 | 任何 App 都可以创建 `CXCallObserver`，接收系统上所有通话活动的通知 | 第二条「通话结束」信号 | A | [S6] |
| F10 | 退后台时 `beginBackgroundTask` 只给有限时间；社区实测 iOS 13 起约 30 秒 | 上传窗口的上限 | B | [S7]、[S13]、[S14] |
| F11 | 带 `mixWithOthers` 时，接听电话后收不到 `ended`；去掉后能收到（2017 年，蜂窝电话） | 影响会话选项的选择 | C | [S11] |
| F12 | 中断后对同一个录音器继续 `record()`，可能丢掉中断前的音频（iOS 7 及更早实锤，2011 年 Apple 确认为 API 问题） | 续录应新开文件 | C | [S10]、[S15] |
| F13 | 没有 `stop()` 的 m4a 缺少索引，进程被杀后文件不可播放 | 开放段的风险来源 | C | 通用结论，需在本项目验证 |
| F14 | `CXCallObserver` / 通话结束回调早于对方真正释放会话，约需延迟 1 秒 | 探测要带退避 | C | [S11] |
| F15 | 专业录音 App DropVox 的 FAQ 写明：中断结束后只有在前台才可能恢复录音 | 旁证后台恢复不可靠 | C | [S16] 中引用，未读原文 |

F8 的原文：`resumptionRecommendationNotification`「不与打断方发出的中断结束信号绑定，因此该信号不到达时 App 不会停在被打断的状态」。这句话反过来说明旧通知确实会卡住。

## 3. 现有实现的问题

| # | 问题 | 位置 |
| --- | --- | --- |
| P1 | iOS 录音桥没有监听音频中断，也没有暴露 `isRecording` / `currentTime`，JS 无法知道录音器的真实状态 | `VoiceNoteM4aBridge.swift` 全文 |
| P2 | 回前台只处理「进程重启」（`!captureAlive`），进程还活着时直接重启计时器，默认录音器还在采 | `voiceNoteEngine.uts:1154-1175` |
| P3 | 时长按墙钟算。中断期间的通话时长会被计入所在分段的 `durationMs` 和总时长，传给后端和播放时间轴都是错的 | `voiceNoteEngine.uts:243-250`、`:277-305` |
| P4 | 开放段只在轮转、点完成、用户暂停时才 `stop()`。被中断后进程一旦被杀，这段没有封口（F13）；冷启动恢复又会把这个路径当有效分段登记并上传，坏文件进入转写 | `voiceNoteEngine.uts:1107-1141` |
| P5 | 没有自动恢复路径。唯一的续录入口是用户点「继续录音」 | `voiceNoteEngine.uts:932-982` |
| P6 | 启动失败一律判死。麦克风仍被占用时续录失败，会把整条笔记置为 `failed` 并弹「录音失败」 | `voiceNoteEngine.uts:148-176`、`:314-330` |
| P7 | `startSegment` 只在「类别不是 playAndRecord 或没有输入」时才激活会话。会话被中断后这两个条件都不变，于是跳过 `setActive(true)` 直接 `record()` | `VoiceNoteM4aBridge.swift:24-37` |
| P8 | 每段最多上传 3 次。若失败发生在退后台被挂起时，会白白消耗次数（按代码推断，未验证 `uni.uploadFile` 在挂起时的行为） | `voiceNoteEngine.uts:533-545` |
| P9 | 被中断期间界面仍显示「录音中，退到后台会继续」，计时还在走 | `voice-record-panel.uvue:183-208` |
| P10 | `segmentMs` 当前是 2 分钟，注释写上线改成 1 小时。开放段的丢失窗口和单段体积（约 29 MB）都会放大 30 倍，蜂窝电话场景靠轮转的「碰巧恢复」也会失效 | `voiceNoteEngine.uts:40` |

P2 的具体表现：用户回到 App 时，如果距本段开始已超过 2 分钟，`voiceNoteOnAppShow` 会触发一次轮转，顺带把录音续上；如果没超过，录音器保持暂停，界面显示录音中，要等到本段满 2 分钟才恢复。

## 4. 候选方案对比

| 方案 | 做法 | 能保证什么 | 做不到什么 | 结论 |
| --- | --- | --- | --- | --- |
| A 仅前台恢复 | 只改 UTS：`voiceNoteOnAppShow` 对「录音中」的会话强制走一遍停、封段、重开 | 回到 App 后能续录 | 响铃那一刻不落盘，进程被杀则当前段损坏；时长不准；JS 在后台不可靠 | 改动最小，但没解决数据丢失 |
| B 原生中断守护 + 分段续录 | 原生监听中断并在 `began` 时封口、持久化；JS 状态机增加「被中断」子状态，事件驱动恢复 | 已录内容不丢、第一段先上传、回前台必恢复、未接或秒挂可在后台恢复 | 接听后的长通话期间无法在后台恢复（平台约束） | **推荐** |
| C 在 B 上加静音保活 | 录音期间循环播放一段几乎无声的音频，让系统把 App 当成正在播放，争取进程活到中断结束 | 理论上能在接听通话、停在飞书界面时恢复 | 依赖没有写进文档的系统行为；有审核指南 2.5.4 的风险；对方独占麦克风后这段播放也会被系统停掉 | 同事分支试过，实测撑不过整通通话，无效。见第 9 节 |
| D 换录音实现 | 改用 `AVAudioEngine` + `AVAssetWriter`，输出可分片的容器 | 理论上进程被杀时损失更小 | 工程量大；`AVAudioEngine` 在后台被中断后重启有已知问题（[S17] 仍未关闭，本项目的 `StreamPcmRecorderBridge` 注释也记录过） | 不为本需求切换 |

VoIP 推送、定位这类保活方式不在表内：对方通话期间我方会话无法激活，它们和录音也没有关系，不适用。

## 5. 推荐设计（方案 B）

### 5.1 状态机

`phase` 仍是 `recording` 表示「用户没有结束会话」，新增子状态 `captureState`，取值 `active` 或 `interrupted`。这样 `findOpenVoiceNote`、`activeRecord` 和面板的 phase 判断都不用大改。

```text
          用户点开始
               │ startRecorder
               ▼
   ┌──► recording(active) ────────────────┐
   │           │                          │
   │           │ began 且录音器确实在录，  │ 探测成功，startRecorder 成功
   │           │ 或看门狗发现进度停滞      │
   │           ▼                          │
   │   原生 stop() 封口当前段             │
   │   JS closeSegment(真实时长) → 上传   │
   │           │                          │
   │           ▼                          │
   │   recording(interrupted) ── ended / callEnded / onShow
   │           │                     │    │
   │           │                     └─ 退避探测 ──► 忙则保持 interrupted
   │           │ 用户点停止
   │           ▼
   │         paused
   └──── 用户点完成（任一状态）→ finishVoiceNote
```

### 5.2 原生层（`VoiceNoteM4aBridge.swift`）

沿用本项目「纯拉取式」的约定，不引入 Swift 调 UTS 的回调闭包。

- **监听**：iOS 26 及以下用 `interruptionNotification`；iOS 27 起加 `didBecomeInactiveNotification` 和 `resumptionRecommendationNotification`，用 `#available` 隔开。
- **`began` 处理，纯原生完成，不依赖 JS**：
  1. 先看 `recorder?.isRecording`。false 就当作自惹中断忽略。本项目的 `StreamPcmRecorderBridge` 记录过自己激活会话也会收到 `began` 的情况，必须用真值过滤。
  2. 记下 `recorder.currentTime`（[S9]，录音开始以来的秒数）作为真实时长，`stop()` 封口。
  3. 把 `{path, durationMs, finalizedAt, reason}` 写入 `UserDefaults`。进程随后被杀也能对账。
  4. 调 `beginBackgroundTask`，给 JS 留一小段上传时间（F10，约 30 秒）。
  5. 往内存事件队列放一条 `interrupted`。
- **恢复触发只发事件，不自己开录**：`ended` 带 `shouldResume`（[S8]，Apple 称之为「不等待用户输入即可恢复」的提示）、iOS 27 的恢复建议、`CXCallObserver` 的 `hasEnded`，都在延迟约 1 秒后（F14）探测一次 `setActive(true)`，把结果放进事件队列。
- **新增给 JS 拉取的接口**：

  | 接口 | 返回 | 用途 |
  | --- | --- | --- |
  | `takeEvents()` | JSON 数组：`interrupted` / `ended` / `callEnded` | ticker 拉取 |
  | `captureState()` | `{isRecording, currentTimeMs}` | 每秒看门狗，兜住漏掉的通知 |
  | `probeMic()` | `ok` / `busy` / `error:<code>` | `setActive(true)`，`InsufficientPriority` 即 `busy`（F6） |
  | `startSegment` | 路径 / `""` 致命 / `busy` | 中断后续录时显式 `setActive(true)`，修掉 P7 |
  | `finalizedInfo(path)` | `{durationMs, finalizedAt}` 或空 | 冷启动对账 |

### 5.3 引擎层（`voiceNoteEngine.uts`）

- `VoiceNoteRecord` 增加 `captureState` 和 `interruptedAt`，随会话一起写入缓存。
- ticker 每秒：
  1. 拉事件。收到 `interrupted` 就用事件里的真实时长调 `closeSegment`（给它加一个可选的时长参数，修掉 P3），然后 `pumpQueue` 上传，置 `captureState = "interrupted"`、`segmentStartedAt = 0`。
  2. 看门狗：`captureState()` 的 `currentTimeMs` 不再增长，而会话是 `recording` 且不在轮转中，按被中断处理。
  3. 处于 `interrupted` 且收到过「可能已释放」的事件时，按 1、2、4、8 秒退避探测。`ok` 就 `startRecorder()` 开新段，成功后回 `active` 并弹提示；`busy` 保持 `interrupted`，不再往下探测，等下一个事件。
- `voiceNoteOnAppShow` 进入时先对账（拉事件、查真值），不再只看 `captureAlive`。
- 冷启动恢复：先查 `finalizedInfo`。已封口的用真实时长入段；没封口的标记为损坏，不上传给转写（修掉 P4）。之后进入 `interrupted` 并尝试恢复。
- 启动结果区分「致命」和「忙」：只有致命才走 `onNativeError`（修掉 P6）。
- 用户操作：`interrupted` 下点停止进 `paused`，点完成走 `finishVoiceNote`，此时没有开放段，不需要 `stop()`。
- 上传：因为退后台被挂起而失败的，不消耗重试次数（修掉 P8）。

### 5.4 面板（`voice-record-panel.uvue`）

- `statusOf`：`interrupted` 时显示「录音被来电中断，回到 App 后自动继续」。
- 续录成功时弹提示「已继续录音」，让用户知道麦克风又开了。
- 主按钮在 `interrupted` 下仍是「停止录音」。

### 5.5 体验补充：本地通知召回

在 `began` 处理里登记一条约 1～2 分钟后触发的本地通知，例如「录音被来电中断，返回女娲继续录音」。用户挂断后看到通知，点回来就走保证路径。这只是召回，不是保活，不涉及后台音频资格。

### 5.6 分段时长

建议维持 2～5 分钟，不要改成 1 小时。开放段永远是风险点（中断、崩溃、被杀、强制退出），分段越短损失越小，单次上传也能在响铃到接听的几秒内完成。1 小时的单段约 29 MB，上传会被挂起打断。

### 5.7 其他平台

这套状态机与平台无关，可以复用。各平台的「被中断」探测要在各自的原生桥里另做，不在本次范围内。

## 6. 真机验证清单

原生改动需要重打自定义基座。以下几项决定设计细节，建议先验证前四项再动手。

| # | 验证项 | 影响 |
| --- | --- | --- |
| V1 | 飞书来电响铃时，前台录音和后台录音两种情况下，我方是否都收到 `began` | 决定封口时机是否足够早 |
| V2 | 飞书来电是否走 CallKit，`CXCallObserver` 能否观测到 | 决定是否值得接第二条信号 |
| V3 | 接听后我方进程多久被挂起（原生和 JS 各打时间戳） | 决定上传窗口，以及后台恢复的适用范围 |
| V4 | 挂断并停留在飞书时，`ended` 是否送达、是否带 `shouldResume`；`mixWithOthers` 有无差别 | 验证 F11 |
| V5 | 进程存活时，挂断后在后台 `setActive(true)` 并新开录音器能否成功 | 后台恢复的上限 |
| V6 | 录音中杀进程，未封口的 m4a 是否不可播放 | 验证 F13 |
| V7 | `uni.uploadFile` 在进程被挂起时如何失败，是否消耗次数 | 验证 P8 |
| V8 | 同 App 内播放语音消息、会话录音、接听本 App 的通话时，`began` 是否会误伤伙伴页录音 | 真值过滤是否足够 |
| V9 | iOS 27 上新旧通知的实际触发顺序；iOS 15～26 的旧通知 | 兼容性 |
| V10 | 蜂窝电话横幅场景回归 | 不能把同事说「已处理好」的场景改坏 |

## 7. 风险与合规

- **审核**：用户主动开始的录音在中断后自动续上，属于 `audio` 后台模式的正当用途。不要引入静音保活，本 App 已有 2.5.4 被拒记录。
- **麦克风用途文案**：`manifest.json` 的 `NSMicrophoneUsageDescription` 只写了语音输入、通话和会议发言，没有提录音笔记，建议一并补上。
- **后端**：每次中断会多出一个分段边界，需要确认后端对分段数量没有上限。
- **隐私**：自动续录会让麦克风在用户没有点击的情况下重新打开，所以必须有可见提示（5.4）。

## 8. 待拍板

1. 进程在通话期间被杀，用户再打开 App：自动续录，还是提示后手动续录？建议自动续录并弹提示，和「会话未结束」的语义一致；更保守的做法是只提示。
2. 分段时长：维持 2 分钟，还是调成 5 分钟？
3. 是否接 `CXCallObserver`：等 V2 结果，可以放二期。
4. 是否调整 `mixWithOthers`：它会同时影响「是否打断用户正在听的音乐」，等 V4 数据再定。同事分支已经把它去掉了，见第 9 节。
5. iOS 上「接听飞书、微信后停在对方界面也能恢复」目前做不到。是接受「回到 App 后恢复」，还是先做 9.5 的混音实验。

## 9. 同事分支评估：接听并通话结束后恢复

评估日期：2026-11-27 晚。分支 `gitlab/feat-2026.11.24`，tip `8860ef0bb`。这些改动还没有合进 `feat-2026.11`，录音相关有 86 个提交不在当前分支上，两个分支互有 301 和 132 个提交不在对方分支上。本节读了代码和同事写的方案说明《录音面板方案》，我自己没有真机复现。行号都指同事分支上的文件。

### 9.1 结论

1. 第 3 节列的问题，在同事分支上大部分已经解决。
2. iOS 上的卡点还在：接听飞书或微信后，挂断时停留在对方界面，录音不会自己恢复，要回到女娲才续录。同事的方案说明里写真机现象就是这样，和第 0 节第 3 条、第 2 节 F2 一致。
3. 同事试过静音保活，想争取进程活到挂断，收到中断结束通知后在原生回调里开下一段。实测无效：飞书独占麦克风后，这段播放也会被系统停掉。
4. 系统电话在 iOS 上能在挂断后马上续，是因为 CallKit 的通话列表能告诉进程「已经挂断」，不必等中断结束通知。Android 用麦克风前台服务留住进程，鸿蒙用录音长时任务，同事文档写明这两个平台三类通话都能在后台续录。
5. 混音会话是一条还没试过的路，见 9.5。

### 9.2 第 3 节的问题在同事分支上的状态

| 问题 | 状态 | 位置 |
| --- | --- | --- |
| P1 无中断监听 | 已解决。原生同步处理中断通知，JS 每 500 毫秒拉事件，另用 `CXCallObserver` 识别系统电话 | `VoiceNoteM4aBridge.swift:94-100`、`voiceNoteEngine.uts:2716` |
| P2 回前台只认进程重启 | 已解决 | `voiceNoteEngine.uts:3113-3161` |
| P3 时长按墙钟 | 已解决，用录音器停住时的 `currentTime` | `VoiceNoteM4aBridge.swift:1167` |
| P4 开放段不落盘 | 已解决。打断时原生同步 `stop()`，进程被杀后给没有索引的 m4a 补写索引 | `VoiceNoteM4aBridge.swift:946`、`VoiceNoteM4aSeal.swift` |
| P5 无自动恢复 | 已解决，但 iOS 上有前提。收到中断结束通知时，原生在回调里直接开下一段，JS 恢复运行后认领这个文件。接听飞书、微信后这条通知常常收不到，见 9.1 | `VoiceNoteM4aBridge.swift:976`、`voiceNoteEngine.uts:2527` |
| P6 启动失败一律判死 | 已解决，麦克风被占用时返回「音频仍被占用」，自动续录失败不报错 | `VoiceNoteM4aBridge.swift:209` |
| P7 跳过会话激活 | 已解决，每次都显式激活 | `VoiceNoteM4aBridge.swift:732` |
| P10 分段时长 | 当前是 1 小时。有同步封口和补封口兜底，丢失风险比以前小，但单段约 29 MB | `voiceNoteEngine.uts:55` |

### 9.3 场景在同事代码里的走法

```text
 接通，飞书抢走音频会话，系统发 began
 │
 ▼
 原生先不动文件，观察 0.8 秒，确认麦克风真的被占住
 │
 ▼
 原生 stop() 封口当前段，记下真实时长      ← 不依赖 JS
 │
 ├─ JS 还在跑：登记这一段并开始上传，会话标成「被通话暂停」
 │
 │   通话期间：女娲在后台，音频会话已被飞书拿走
 │   循环播放的静音也被系统停掉，进程随后被挂起
 ▼
 中断结束通知 ended
 │
 ├─ 收到（进程碰巧还活着时才会有）
 │     原生在回调里激活会话、新开一段开始录      ← 不依赖 JS
 │     JS 恢复运行后认领这个文件，计时从录音器实际时长接着走
 │
 └─ 没收到（同事记录的真机现象）
       进程挂起，什么都不发生
       等用户回到女娲，约 1～2 秒内原生续录
```

对应代码：

| 步骤 | 位置 |
| --- | --- |
| 收到 `began` 先观察 | `VoiceNoteM4aBridge.swift:604-606`、`:870-944` |
| 确认占住后封口 | `VoiceNoteM4aBridge.swift:946-974` |
| JS 登记并上传 | `voiceNoteEngine.uts:2374-2442` |
| 静音循环 | `VoiceNoteM4aBridge.swift:769-787`、`:1086-1121`，开录成功即启动 `:235`。同事文档记录它撑不过整通通话 |
| `ended` 回调里续录 | `VoiceNoteM4aBridge.swift:629-637`、`:976-1030` |
| JS 认领 | `voiceNoteEngine.uts:2527-2552` |
| 没收到 `ended` 时只在回前台续 | `VoiceNoteM4aBridge.swift:932-936`、`:981-985`、`:483-499` |

### 9.4 风险与缺口

| # | 问题 | 说明 |
| --- | --- | --- |
| 1 | iOS 卡点 | 接听飞书、微信后进程被挂起，挂断通知到不了，回到女娲才续录。同事方案说明「飞书语音、微信语音 › 挂断后续录」一节记录的真机现象就是这样。 |
| 2 | 静音循环没有起作用 | 同事方案说明原话：飞书独占麦克风后，这段播放会被系统停掉，撑不过整通通话。既然没有作用，它只剩下审核风险（指南 2.5.4，本 App 已有被拒记录）和耗电，可以拿掉，需要同事确认。 |
| 3 | 去掉了 `mixWithOthers` | `VoiceNoteM4aBridge.swift:738`。同事给的理由是：混音时系统不把飞书、微信的占用当成打断。副作用是开录会打断用户正在听的音乐，用户在别的 App 放音乐时录音会暂停。混音时录音器实际怎样，没有人测过，见 9.5。 |
| 4 | 系统播放界面 | 静音循环期间，加上 `:108` 的 `beginReceivingRemoteControlEvents`，控制中心和锁屏会把女娲显示成正在播放。拿掉静音循环后这项随之消失。 |
| 5 | 进程被杀后不恢复 | `voiceNoteEngine.uts:2959-3013` 把这次录音按完成结束并上传。通话期间系统回收了进程，或用户划掉了女娲，录音就到此为止。 |
| 6 | 没收到 `ended` 就不续 | `VoiceNoteM4aBridge.swift:932-936`、`:981-985`。这是同事有意为之，防止把通话中的安静间隙误判成挂断。 |
| 7 | 还没合入当前分支 | 评估和验证都应基于同事分支，而不是 `feat-2026.11`。 |
| 8 | 同 App 内的通话和会议没有验证 | 录音时接听女娲自己的通话或进入会议，音频会话配置可能互相影响。 |
| 9 | Android 和鸿蒙 | 同事方案说明写明两个平台三类通话都能在后台续录，理由分别是麦克风前台服务和录音长时任务。我没有读这两个平台的代码核实。 |
| 10 | 方案说明与代码不一致：静音循环何时播放 | 方案说明写「只在暂停之后播放」。分支上从 11-26 16:24 的 `61e55b095` 起，开录成功就启动（`VoiceNoteM4aBridge.swift:235`、`:248`、`:1054`），整个录音期间都在放。 |
| 11 | 方案说明与代码不一致：回前台后的切段 | 方案说明写「满 1 小时的切段如果拖到了回前台，这里补一次」。代码是把切段推迟（`voiceNoteEngine.uts:3158` 的 `deferRotate = true`），要等下一次点开始或继续才会恢复切段，期间这一段会一直超长。需要同事确认哪边是本意。 |
| 12 | 方案说明与代码不一致：没在录时的音量 | 方案说明前面写音量为 0，后面写 -1。代码返回 -1（`VoiceNoteM4aBridge.swift:433`），以后一处为准。 |

### 9.5 混音实验：决定卡点能不能解

同事的方案说明里有一句：「混音会让系统不把飞书、微信占用当成打断」。这反过来可能是一条出路。如果会话保持混音，飞书接通时我方会话不被打断，录音器不被系统停掉，进程就能以「正在录音」的身份留在后台。飞书挂断、麦克风还回来之后，录音自己接上，不需要恢复逻辑。

这目前只是推测，没有人测过。已知的三条依据：

- Apple 对 `playAndRecord` 的说明：默认不混音，激活会话会打断其他不混音的会话，加上 `mixWithOthers` 才允许混音（[S18]）。
- 同事方案说明里的上述观察。
- 一个线上会议录音项目的公开文章（[S19]）写的是：带 `mixWithOthers` 时，通话结束后即使 App 在后台也能可靠续录。它说的是系统电话，不是飞书。

有三个未知数，一次实验可以全部回答：录音器在飞书通话期间是否还在写；挂断后留在飞书界面时声音是否自动回来；通话期间录到的是静音还是飞书通话的内容。

实验用当前分支 `feat-2026.11` 的包即可。那边的会话还是混音的，不需要重新打基座。

1. 开始录音，说话 10 秒。
2. 接听飞书语音通话，通话 3 分钟，通话中正常说几句话。
3. 挂断，不要回女娲，留在飞书界面，对着手机说话 20 秒。
4. 等 1 分钟后回到女娲，再说话 10 秒，点完成。
5. 播放生成的各段录音。当前分支每 2 分钟切一段。

| 看什么 | 说明什么 |
| --- | --- |
| 各段时长加起来是否接近全程的墙上时间 | 接近，说明录音器全程没有被停 |
| 第 3 步说的 20 秒有没有被录进去 | 有，说明挂断后在后台自动继续了，卡点可以解。没有，说明混音也撑不过通话 |
| 通话那 3 分钟是纯静音，还是录到了飞书通话的内容 | 必须是纯静音。录到通话内容是隐私问题，混音这条路就不能走 |
| 回到女娲时计时是否把通话时长算了进去 | 预计会算进去，这是混音方案要另外处理的 |

如果第二项和第三项都通过，iOS 的做法要换成「全程混音、不依赖中断通知」：用录音器的输入电平识别麦克风被拿走的时间段（没有采样时电平是 -160），界面上把计时停住，封口时把这一段剪掉。封口和补封口用的 AAC 帧工具同事已经写了，可以复用。

同事分支本身的回归项，基于同事分支打自定义基座后测：

| # | 场景 | 通过标准 |
| --- | --- | --- |
| 1 | 通话中切回女娲，不挂断 | 界面显示被中断，不计时；挂断后 2 秒内续录 |
| 2 | 通话中划掉女娲，再重新打开 | 这次录音按完成结束并上传，分段完整可播 |
| 3 | 录音时在别的 App 放音乐 | 记录实际表现，决定是否保留非混音会话 |
| 4 | 接听女娲自己的通话，或进会议时正在录笔记 | 通话和会议的音频不受影响 |
| 5 | 被打断的那一段上传后 | 文件可播，转写成功 |
| 6 | 系统电话：后台接听，挂断后停留在别的界面 | 续录。这是同事说已经处理好的场景，改 iOS 方案时不能改坏 |

### 9.6 混音也不成立的话

| 做法 | 评价 |
| --- | --- |
| 接受现状：回到女娲后自动恢复 | 同事代码已经做到，回到 App 约 1～2 秒续录。可以加一条本地通知召回用户（5.5）。 |
| 用后台下载任务定时唤醒进程 | 后台 `URLSession` 的任务完成时，系统会唤醒已挂起的 App，每次约几十秒。可以让服务端把响应拖住几十秒，每次唤醒探一次麦克风。属于灰色做法，需要服务端配合，网络受限时不保证，不建议先做。 |
| 静默推送定时唤醒 | 团队之前已排除。系统会限流，用户关掉后台刷新后收不到。 |

iOS 上没有 Android 前台服务、鸿蒙长时任务的对应物。混音实验不通过的话，「接听飞书后停在飞书界面也能恢复」在 iOS 上做不到。

## 10. 资料来源

- [S1] Apple 归档指南，[Responding to Interruptions](https://developer.apple.com/library/archive/documentation/Audio/Conceptual/AudioSessionProgrammingGuide/HandlingAudioInterruptions/HandlingAudioInterruptions.html)
- [S2] Apple 文档，[interruptionNotification](https://developer.apple.com/documentation/avfaudio/avaudiosession/interruptionnotification)
- [S3] Apple 文档，[Handling audio interruptions](https://developer.apple.com/documentation/avfaudio/handling-audio-interruptions)
- [S4] Apple 文档，[audioRecorderDidFinishRecording(_:successfully:)](https://developer.apple.com/documentation/avfaudio/avaudiorecorderdelegate/audiorecorderdidfinishrecording(_:successfully:))
- [S5] Apple 文档，[setActive(_:options:)](https://developer.apple.com/documentation/avfaudio/avaudiosession/setactive(_:options:))
- [S6] Apple 文档，[CXCallObserver](https://developer.apple.com/documentation/callkit/cxcallobserver)
- [S7] Apple 文档，[Choosing Background Strategies for Your App](https://developer.apple.com/documentation/backgroundtasks/choosing-background-strategies-for-your-app)
- [S8] Apple 文档，[shouldResume](https://developer.apple.com/documentation/avfaudio/avaudiosession/interruptionoptions/shouldresume)
- [S9] Apple 文档，[AVAudioRecorder](https://developer.apple.com/documentation/avfaudio/avaudiorecorder)
- [S10] Stack Overflow，[Audio interruption when iOS application is recording in background](https://stackoverflow.com/questions/23586056/audio-interruption-when-ios-application-is-recording-in-background)
- [S11] Stack Overflow，[Unable to restart recording after answering incoming phone call](https://stackoverflow.com/questions/46039081/unable-to-restart-recording-after-answering-incoming-phone-call)
- [S12] Stack Overflow，[AVAudioRecorder not recording in background after audio session interruption ended](https://stackoverflow.com/questions/29036294/avaudiorecorder-not-recording-in-background-after-audio-session-interruption-ended)
- [S13] Stack Overflow，[How to keep my audio app active in background when interruptions occur?](https://stackoverflow.com/questions/8138279/how-to-keep-my-audio-app-active-in-background-when-interruptions-occur)
- [S14] Stack Overflow，[iOS app get killed in background if spend more than 30 seconds](https://stackoverflow.com/questions/60704085/ios-app-get-killed-in-background-if-spend-more-than-30-seconds-ios-13-mostly)
- [S15] Stack Overflow，[AVAudioRecorder records only the audio after interruption](https://stackoverflow.com/questions/8939866/avaudiorecorder-records-only-the-audio-after-interruption)
- [S16] Stack Overflow，[Handling interruptions during a phone call - the "begin" works but the "end" doesn't](https://stackoverflow.com/questions/34752843/handling-interruptions-during-a-phone-call-the-begin-works-but-the-end-doe)
- [S17] livekit/client-sdk-swift，[issue #886](https://github.com/livekit/client-sdk-swift/issues/886)
- [S18] Apple 文档，[playAndRecord](https://developer.apple.com/documentation/avfaudio/avaudiosession/category-swift.struct/playandrecord)
- [S19] RisingStack，[Reliable Background Recording on iOS & watchOS](https://blog.risingstack.com/reliable-background-recording-on-ios-watchos)
