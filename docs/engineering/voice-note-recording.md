# 录音面板方案

本文按平台分开描述录音面板从开始录音到上传的实现，以及系统电话、飞书语音、微信语音的处理。依据是现在仓库里的代码，不是目标稿。面板、分段时长和补传队列三端共用，原生采集各写各的。

# iOS

主要代码：

- 面板：`pages/message/components/voice-record-panel/voice-record-panel.uvue`
- 业务状态、分段、补传：`utils/voice-note/voiceNoteEngine.uts`
- 原生录音器：`uni_modules/nuwax-stream-pcm-player/utssdk/app-ios/VoiceNoteM4aBridge.swift`
- 强杀后补 moov：`uni_modules/nuwax-stream-pcm-player/utssdk/app-ios/VoiceNoteM4aSeal.swift`
- 退后台时保住音频会话：`uni_modules/nuwax-stream-pcm-player/utssdk/app-ios/VoiceNoteBackgroundBridge.swift`
- 前后台标记：`utils/appLifecycle.uts`，由 `App.uvue` 的 `onShow` / `onHide` / `onExit` 驱动

原生改动要重新打进 iOS 安装包才在手机上生效。只同步页面资源不会更新 Swift。

## 预期目标

下面是飞书语音、微信语音在 iOS 上要达到的结果。系统电话已经按「接通暂停、挂断后续录」在工作。这一节是目标，后面的章节写的是现在的实现。

在录音面板开始录音之后，无论女娲当时在前台还是后台：

- 飞书、微信等语音打进来，或在对方接通之后，录音停下，计数器停下，波浪不再往前加。来电和接通这两处都可以作为暂停点，但暂停之后要一直停到挂断，不能在对方还没挂断时自己又开始计时和画波浪。
- 用户挂断飞书或微信后，马上恢复录音，并让计数器、波浪从停下的位置继续。恢复发生在挂断当时，不要求用户先回到女娲或打开录音面板。人稍后回到面板时，看到的应是已经在录的状态，而不是挂断后一直停着、直到进入页面才开始的那一段。
- 这次录音最终完成时，接通前的内容和挂断后的内容都在，文件已封口，能正常上传并转写。不能只有回到前台之后的声音，也不能留下没有 `moov`、播放不了的文件。

用户自己点的暂停仍然不自动恢复。

## 文件怎么写

iOS 用 `AVAudioRecorder` 直接写 m4a，参数是 AAC-LC、16000 Hz、单声道、64000 bps。不用 `AVAudioEngine` 或 `AVAudioFile` 建 AAC：开始前采样率经常是 0，文件会建失败，开始录音立刻得到空路径。

文件在 App 的 Documents 目录：`voice-notes/{localId}/{index}.m4a`。`localId` 是这一次录音的本地会话，`index` 是段序号。挂断后续上的新文件会在段名后加时间戳，避免和已封口的文件重名。

m4a 的可播放索引 `moov` 只在 `stop()` 时写入。录音过程中文件只有 `ftyp` 和不断变大的 `mdat`。体积大于 0 不代表能播放。`pause()` 不写 `moov`。

对已经 `stop()` 过的同一个 `AVAudioRecorder` 再调用 `record()`，会从文件头重写，接通前的内容被清掉。所以电话或飞书一旦真正占住麦克风并执行了 `stop()`，挂断后必须新开文件，不能在原文件上接着写。响铃阶段如果录音器对象还在、还没有 `stop()`，才允许对同一个录音器 `record()` 把原文件续上。

## 开始录音

用户在录音面板点开始后，业务层先把会话记为 `recording`，再让原生 `startSegment`。原生只在主线程创建并 `record()`，从后台线程调用会直接失败。会话使用 `playAndRecord`，不和别的 App 混音。混音会让系统不把飞书、微信占用当成打断。

麦克风权限被拒绝时开始失败，不留下空会话。

采集已经写上文件之后，才向服务端创建笔记。创建、上传、转写失败不反过来停录音。没有 `noteId` 时只是暂不上传，计时和文件照常走。

开始成功后申请后台音频会话（`VoiceNoteBackgroundBridge.begin`），并打开页面计时。输入音量来自 `AVAudioRecorder` 的平均功率，映射成 0 到 100，面板用它画波浪。录音器没在录时音量为 0，波浪不再往前加柱。

## 计时和波浪

面板每 80 毫秒读一次会话。阶段是 `recording` 且本段起点还在时，计数器是「已封口各段时长 + 本段已冻结时长 + 从本段起点到现在」。阶段变成 `paused` 时本段起点被清成 0，计数器停在接通那一刻，不再往上加。波浪只在阶段仍是 `recording` 时按音量往左追加柱子；阶段是 `paused` 时不再采样，已有柱子留在原地。

App 在后台时，面板不再刷新数字和波浪。引擎里的阶段和时长仍会变。回到前台后下一拍再画出来，所以后台里的停表和续走，要回到页面才看得到。

用户自己点暂停：计数器停住，波浪停住，按钮变为继续。再点继续后计数器从停下的数字接着走，波浪重新按音量追加。这种暂停不会在通话挂断后自动恢复。

系统电话、飞书、微信在面板上的变化如下。响铃和接通不是同一步。

响铃，还没接通：

- 阶段保持 `recording`，计数器继续走。
- 录音器还在写时，波浪继续按音量追加。
- 录音器被系统短暂停住、还没有判定为接通时，音量读数是 `-1`。这时不追加柱子，避免滑出一截没有声音的 6px 细条。计数器仍按墙上时钟走。

判定麦克风已被占住、进入暂停：

- 阶段改为 `paused`，本段时长冻在打断发生的时刻，计数器停住，通话时间不加进去。
- 波浪停止追加。
- 按钮变为继续录音。这一步是通话暂停，不是用户点的暂停，挂断后会自动回到录音。

挂断并新开文件之后：

- 阶段回到 `recording`。
- 计数器从「接通前已封口的时长 + 新文件里已经录进的时长」接着走，中间挂断前的等待和通话本身不补进数字。
- 波浪从停住的位置继续按新一段的音量往左追加。

若挂断通知没送到、要等回到前台才开下一段，这段等待里计数器和波浪一直停在暂停时的样子。回到前台并且新文件开始写之后，才按上面的挂断规则重新走。

## 前后台

`manifest.json` 里 iOS 的 `UIBackgroundModes` 包含 `audio`。退后台时业务层不调用停止录音。`voiceNoteOnAppHide` 只给鸿蒙申请保活，iOS 不在这里停采集。

后台能继续录，是因为音频会话仍是 `playAndRecord` 且录音器还在写。`VoiceNoteBackgroundBridge.end()` 是空的，切段空隙也不会主动 `setActive(false)`，避免会话被系统收回。

回到前台时 `voiceNoteOnAppShow`：

- 进程还在、采集还活着：继续计时，并恢复打断轮询。满 1 小时的切段如果拖到了回前台，这里补一次。
- 进程还在、只是被电话或飞书暂停：继续轮询挂断，不把这次当成异常结束。
- 采集标记已经没了，本地还有未完成的录音：按进程被杀掉处理，走下面的补封口。

## 退后台的系统提示

iOS 的本地通知不支持「原地改内容」：对已投递的通知用同一个 identifier 再次 `add`，系统会重新提醒并把新通知置顶（见 `UNNotificationRequest.identifier`）。原来每秒刷新时长，就是每秒从顶部滑出一条横幅，已经废弃。现在拆成两层：

- **Live Activity**：锁屏卡片和灵动岛显示「正在录音 / 录音已暂停」和计时。计时用 `Text(startedAt, style: .timer)` 交给系统自己走字，App 只在本段开始、暂停、继续、结束时各推一次，不按秒更新。实现在 [VoiceNoteLiveActivityBridge.swift](../../uni_modules/nuwax-stream-pcm-player/utssdk/app-ios/VoiceNoteLiveActivityBridge.swift)，Widget 在 [nativeResources/ios/voice-note-live-activity](../../nativeResources/ios/voice-note-live-activity)。
- **后台通知**：只在前台以外、且录音/暂停切换时投递，用于暂停 / 继续 / 结束的快捷按钮。前台不再投递系统通知；正文也不再写随时会过期的时长。会话结束调 `hide` 时一并收起。

限制：

- Live Activity 需要 iOS 16.2 及以上，只能在 App 前台创建；App 被挂起期间（例如第三方语音占着麦克风）无法推工作，锁屏计时会继续走，回到前台后下一拍才按引擎状态纠正。
- iOS 15 及以下没有 Live Activity，只有一条不刷新时长的后台通知。
- Widget Extension 是独立 App ID（`com.nuwax.app.voicenote`），重新打 iOS 基座需要为它准备描述文件，并在本地签名配置里填 `IOS_WIDGET_PROVISIONING_PROFILE_UUID` 或 `IOS_WIDGET_PROVISIONING_PROFILE_PATH`（见 [local-secrets.env.example](../../scripts/local-secrets.env.example)）。基座生成脚本 [prepare-ios.py](../../scripts/packaging/ios/prepare-ios.py) 会自动加入这个 Extension 并给 App 的 `Info.plist` 打开 `NSSupportsLiveActivities`。
- HBuilderX 云打包不编译 Widget 源码：App 侧的 `NSSupportsLiveActivities` 由 [manifest.json](../../manifest.json) 的 `app-ios.distribute.plistcmds` 注入；扩展按 DCloud iOS Extension 机制单独接入，需要已编译签名的 `VoiceNoteLiveActivity.appex`、扩展自己的描述文件，以及 `nativeResources/ios/ios-extension.json` 登记。

云打包材料位置（appex 与描述文件都不入库，换打包机时从本地基座产物重新 stage）：

- `uni_modules/nuwax-stream-pcm-player/utssdk/app-ios/Plugins/VoiceNoteLiveActivity.appex`：由本地基座产物 `out/ios-host-derived/Build/Products/Debug-iphoneos/UniAppX.app/PlugIns/` 导出；`CFBundleShortVersionString` / `CFBundleVersion` 必须与当前 `manifest.json` 一致，改版本后要重新导出再云打包。
- `nativeResources/ios/NuwaxVoiceNoteWidget.mobileprovision`：**固定文件名**，`ios-extension.json` 只认这一个名字，开发/发行切的是文件内容，JSON 不用改。权威副本在签名目录 `~/workspace/nuwax-signing/ios-app/`：
  - 开发/自定义基座用 `NuwaxVoiceNoteWidgetDevelopment.mobileprovision`；
  - 上架用 `NuwaxVoiceNoteWidgetDistribution.mobileprovision`（App Store 类型，无设备列表、`get-task-allow=false`）。

  `pnpm voice-note:cloud:dev`（开发/自定义基座）或 `pnpm voice-note:cloud:dist`（上架）会校验、必要时对齐版本并重签，然后把它复制成上面那个固定文件名；`--clean` 用于清理。本地打包完全不读它，只读签名目录里的那份。
- [nativeResources/ios/ios-extension.json](../../nativeResources/ios/ios-extension.json) 的 `VoiceNoteLiveActivity.appex` 节点：`identifier` 为 `com.nuwax.app.voicenote`，`profile` 指向上面的描述文件；不需要 `plists` / `entitlements`。
- HBuilderX 云打包时证书与主 App 描述文件仍选主 App 那套（`NuwaxAppProfile`），扩展描述文件由 `ios-extension.json` 提供。

云打包前后用三条命令，避免把签名材料留在项目里：

```bash
# 开发件（自定义基座 / 联调）：Debug appex + Development 描述文件
pnpm voice-note:cloud:check            # 只校验
pnpm voice-note:cloud:dev              # 校验 + 版本自动对齐 + stage

# 上架件：Release appex + App Store Distribution 描述文件
pnpm voice-note:cloud:check:dist       # 只校验
pnpm voice-note:cloud:dist             # 校验 + 版本自动对齐 + stage

# HBuilderX 云打包 iOS（证书与描述文件选主 App 那套）...

# 打包完成后清理项目里的签名材料
pnpm voice-note:cloud:clean
```

两种模式都写入同一个固定文件名 `NuwaxVoiceNoteWidget.mobileprovision`，`ios-extension.json` 不需要跟着切换；脚本会校验描述文件类型（开发 / App Store）以及 appex 是否为对应构建产物。

如果希望"每次直接点云打包"，按常驻方式准备一次即可：

```bash
# 一次性：准备上架材料（Release appex + 发行描述文件），之后不要执行 clean
pnpm voice-note:cloud:dist

# 日常：HBuilderX 云打包直接点，无需任何命令

# 只有 manifest.json 版本号变化时，跑同样的命令即可（自动对齐版本并重签，不重新编译）
pnpm voice-note:cloud:dist
```

材料留在工作区，`.gitignore` 已覆盖，不进 Git；换打包机时从签名目录同步一次描述文件、从本地 Release 产物重新导出 appex 即可。

想彻底免掉"先 prepare 再打包"这一步，用一条命令走 HBuilderX CLI 云打包：

```bash
IOS_DIST_CERT_PASSWORD='<p12 口令>' pnpm ios:cloud:pack
```

脚本 `scripts/voice-note/cloud-pack.py` 会先自动同步扩展版本、stage 上架材料（Release appex + 发行描述文件），再调用 `cli pack --platform ios` 云打包；加 `-- --clean` 可在打包后清理。前提是 HBuilderX 已启动、项目已导入、DCloud 账号已登录。GUI 里手动点打包时，仍需保证材料已 stage（脚本最后一次执行会留下材料）。

## 分段

一段最长 1 小时（`segmentMs = 3600000`）。计时达到后结束当前文件并立刻打开下一段。iOS 切段会 `stop()` 当前文件，所以这一段是完整可播放的 m4a，然后上传。鸿蒙在后台不允许重新 `start`，所以鸿蒙退后台时不切段；iOS 没有这条限制。

点完成才会把尚未封口的当前段收尾并上传。用户暂停不会上传。

## 强杀之后的补封口和补传

从最近任务划掉时，页面的 `onExit` 经常来不及把 `stop()` 跑完。原生另外监听 `UIApplication.willTerminateNotification`，在主线程同步 `stop()`，尽量把 `moov` 写进正在录的文件。系统不保证挂起状态下一定投递这个通知，所以杀进程后仍会留下没有 `moov` 的 m4a。

下次进入 App，采集已经不在了，但本地还有这次录音：

1. 对当前未收尾的路径做封口检查。已经有 `moov` 的文件原样当作成功，不重写。
2. 没有 `moov` 时，按固定的 AAC-LC 参数把 `mdat` 补成可播放文件。解不开就不改原文件。
3. 封口成功就收成一段，把这次标成上传中，交给补传队列。补传不占用正在进行的新录音。
4. 文件里还有数据但暂时封不上：保留本地记录，记成「录音文件未封口」，不删除。
5. 同一路径最多再补 3 次。仍失败就删掉这个文件。若一条笔记已经没有任何分段，再放弃本地记录并安静删除服务端那条还在「上传中」的笔记。

空文件不上传。补传只上传已经确认有 `moov` 的 m4a。

## 系统电话

系统电话和 FaceTime 走 `CXCallObserver`。必须设置 delegate，否则 `calls` 一直是空的，手机会被误当成已经挂断。

电话接通有两种入口，效果相同：

- 收到音频打断 `began`，并且通话列表里还有未结束的通话。
- 没收到打断通知，但录音器已经被系统停掉，同时通话列表非空。页面这时可能还在计时，所以轮询里也会查录音器是不是停了。

确认是系统电话后立刻 `stop()` 当前文件并封口，页面进入暂停：计时停、波浪停。只 `pause()` 的话，通话期间文件时间轴还在长，中间会变成无法播放的一段。通话占用的时间不计入已录时长，时长用录音器停下来时的 `currentTime`。

挂断后继续，不要求用户先回到页面：

- 通话列表变空，并且距离接通至少 0.8 秒，就新开一段。0.8 秒用来避开接通瞬间列表抖动。
- 若系统送来了打断 `ended`，同样新开一段，最多再试约 20 秒。
- 后台没收到 `ended` 时，回到前台且大约 2 秒没有别的 App 出声，再按挂断补一次。这只用于系统电话。

用户自己点的暂停会忽略这些打断，挂断后不自动录。

## 飞书语音、微信语音

飞书和微信不在 `CXCallObserver` 里，没有「已接通」「已挂断」的通话对象。只能看音频会话：打断通知、录音器是否还在写、是不是还有别的 App 在出声。

### 来电和接通

收到打断 `began` 时，如果还不是系统电话，不立刻暂停，也不在这次回调里封口或新开文件。原因有两条：

- 没接听时通常只是铃声。铃声也会发 `began`，但麦克风多半还在女娲这边。这时就暂停，计时和波浪会先停住，铃声间隙又自己恢复，页面像闪了一下暂停。
- `began` 回调里会话已经被系统打断。此刻去激活麦克风几乎总会失败。把这次失败当成「已经接通」会在响铃时就暂停。回调返回后再看原录音器还能不能写。

之后每 0.4 秒看一次，前 0.8 秒不抢会话，留给系统电话进入通话列表。若这期间变成了系统电话，改走上面的电话逻辑。

观察结果：

- 原录音器还在写，或重新 `record()` 能接着写：麦克风没被拿走，页面保持录音，文件还是原来那一段。
- 过了 0.8 秒仍然写不回去：认为麦克风被占住。立刻 `stop()` 封口，页面暂停，计时和波浪停止。接通前的内容留在已封口的那段里。

这里不再提前 `prepareToRecord` 下一段。那一步会在磁盘上留下还没写音频的 m4a，之后容易被收成空段。

### 挂断后续录

现在的实现分成两条，结果不一样。

收到打断 `ended` 时，无论 App 在前台还是后台，都在这次回调里新开一段。开不成就大约每秒再试，最多约 20 次。别的 App 还在出声时不建文件。

没有 `ended` 时，后台不开下一段。代码在 `watchThirdPartyAudio` 和 `resumeRecordingAfterInterrupt` 里写明：没收到挂断通知，并且 App 不在前台，就直接返回。人回到前台后，麦克风已经空出来、并且安静大约 1.2 秒，才新开文件。所以真机上的现象是：飞书或微信挂断后，要回到女娲才又开始录音。

页面侧不在暂停期间自己重试开文件。原生已经开好的新文件，轮询读到路径后直接接上。上一段路径和新路径不同时，先把已封口的上一段收进列表，再改记新文件。

静音循环（音量 1、听不到的短波形）只在暂停之后播放，用来争取进程多留一会儿，以便接到 `ended`。它不写入 m4a，也不上传。飞书独占麦克风后，这段播放会被系统停掉，撑不过整通通话。

### 为什么系统电话能马上续，飞书和微信不行

系统电话能在后台挂断后马上续，是因为有 CallKit。`CXCallObserver` 的通话列表在进程还活着时会更新，列表变空就是挂断，不必等音频打断 `ended`。录音的后台音频模式让进程在系统电话期间仍有机会处理这个列表变化，所以前台和后台都能新开文件。

飞书和微信不在这个通话列表里。挂断只能指望 `AVAudioSession` 的打断 `ended`。它们接通后会独占麦克风，女娲的录音器和那段静音播放都会被停掉。iOS 只在本 App 正在播放或正在录音时才把进程留在后台，会话被拿走之后进程可以被挂起。挂起期间定时器不跑，也读不到麦克风是否已经还回来。系统不保证把第三方语音的 `ended` 送到已经挂起的进程，这条通知常常要等 App 再次进入前台才送到。

没有 `ended` 时不能用「麦克风看起来空了」在后台续录。飞书静音、说话停顿都会让 `isOtherAudioPlaying` 变成假。若这时就开录，通话还没挂断，计时和波浪会自己走起来。因此现在的方案是：有 `ended` 就前台后台都续；没有 `ended` 就只在回到前台后续。这是当前实现，不是系统电话那条路径。

响铃不暂停，是为了避免没接听就进入暂停，过一两秒又自己变回录音。占住麦克风才 `stop()`，是因为 `moov` 只有这时能写上，也能避免把无法播放的空隙留在文件里。挂断后新开文件，是因为原录音器再 `record()` 会从文件头覆盖已经封口的内容。

# Android

主要代码：

- 原生采集：`uni_modules/nuwax-stream-pcm-player/utssdk/app-android/src/com/nuwax/voicenote/VoiceNoteM4aBridge.kt`
- 后台前台服务：同目录 `VoiceNoteForegroundService.kt`
- 业务状态仍在 `utils/voice-note/voiceNoteEngine.uts`

原生改动要重新打进 Android 安装包才在手机上生效。

## 文件怎么写

一次录音只用一个 `AudioRecord`。分段只换 AAC 编码器和 m4a，采集器不释放。不用 `MediaRecorder`，也不走聊天页那路 PCM 流。

参数与 iOS 相同：AAC-LC、16000 Hz、单声道、64000 bps。文件在应用私有目录 `voice-notes/{localId}/{index}.m4a`。`MediaMuxer.stop()` 时才写 `moov`。通话暂停只停 `AudioRecord`，编码器和封装器保持打开，所以挂断后可以接着写同一个文件，不必新开一段。

## 开始、暂停、前后台

开始时打开麦克风并申请音频焦点。用户点暂停只把 `paused` 设上并停采集，不再往文件里写，不封口、不上传。再点继续就在同一个 `AudioRecord` 上重新 `startRecording`。用户暂停不会在通话结束后自动恢复。

Android 9 起，后台麦克风必须挂麦克风类型的前台服务，否则系统会停掉录音。开始录音后拉起 `VoiceNoteForegroundService`，通知栏用自定义布局展示控制条（头像、标题、计时、圆形暂停/继续、「结束」），交互对齐飞书类录音条。计时与标题同色、常规字重。不用 `DecoratedCustomViewStyle` / `MediaStyle`，避免部分三星 One UI 退化成系统双图标。服务类型在 Android 14 及以上是 `microphone`。退到后台采集继续，面板同样不刷新波浪和数字。自定义布局在 `utssdk/app-android/res/layout/nuwax_voice_note_notify.xml`，改原生资源后需重打自定义基座。

鸿蒙后台通知见 `VoiceNoteNotify.ets`：WantAgent 缓存复用，同通知 id 按秒更新计时文案（`updateOnly`），暂停/继续/结束按钮保持可点；不要整卡重建。每次 `publish` 必须带 `isAlertOnce: true`：`SERVICE_INFORMATION` 渠道默认 `LEVEL_HIGH`，不带时退后台后每更新一次就响一声提示音。渠道级别公开接口改不了，首次发布仍会按系统渠道提醒一次。

满 1 小时切段时只 `closeEncoder` 再 `openEncoder`，`AudioRecord` 不停。

## 从最近任务划掉

划掉任务时，服务的 `onTaskRemoved` 和 `onDestroy` 都会调用 `VoiceNoteM4aBridge.stopActive()`。这一步在进程还在时执行 `MediaMuxer.stop()`，当前文件带上 `moov`。同时写一个本地标记。

回到前台若读到这个标记，并且采集标记还在，就按完成结束这次录音，不再自动接着录。补传在下次开始录音或进入页面时把已封口的分段传上去。

若进程死得太快、文件仍没有 `moov`，下次进入走补封口。Android 补封口之后以磁盘上是否真有 `moov` 为准，没有写出 `moov` 的文件不上传。同一段最多再补 3 次，仍失败就删掉该段。

## 系统电话、飞书、微信

系统电话、飞书、微信在 Android 上是同一套实现，挂断后都不必先打开页面。

### 现在怎么做

响铃不算接通。来电铃声是 `MODE_RINGTONE`，不暂停，计时和波浪继续。

只有音频模式已经是下面两种才暂停：

- `MODE_IN_CALL`：系统电话已接起。
- `MODE_IN_COMMUNICATION`：微信、飞书等语音已经建立。

接通后音频焦点变为丢失，只停 `AudioRecord`，页面进入暂停。编码器和 m4a 不关，通话期间没有采样写入，文件里不会留下无法播放的空隙，通话时间也不算进已录时长。

挂断后在原采集器上继续写同一个文件，前台和后台相同：

- 焦点回到 `AUDIOFOCUS_GAIN`，并且距离接通至少 0.8 秒。
- 微信、飞书结束后系统经常不再回调焦点恢复。轮询发现音频模式已经离开通话和响铃，并且能重新要到焦点，就补一次结束。

0.8 秒用来避开接通瞬间模式来回变。用户自己点的暂停不走这条自动恢复。

### 计数器和波浪

开始录音后阶段是 `recording`，计数器按墙上时钟增加，波浪按采集音量往左追加。

响铃（`MODE_RINGTONE`）不改变阶段。计数器继续走，采集还在写，波浪继续追加。

接通（`MODE_IN_CALL` 或 `MODE_IN_COMMUNICATION`）后阶段改为 `paused`，本段时长冻在这一刻。计数器停住，波浪不再追加。通话期间没有采样写入，所以停表的这段不会在挂断后被补进数字。

挂断后阶段回到 `recording`，本段起点设为当前时刻，计数器从冻住的数字接着增加，波浪重新按音量追加。前台和后台都是这一套；人在后台时页面不刷新，回到前台才看到已经续上的数字和波浪。

### 为什么挂断后能马上续

录音挂着麦克风前台服务，切到电话、飞书或微信时进程不会被冻住。音频模式和焦点回调都打进这个还活着的服务，后台也能读到「已经不在通话、焦点可以要回来」。采集器一直没释放，续录只是重新 `startRecording`，不必在后台新建录音器。

iOS 没有这种在别的 App 独占麦克风时仍保持进程运行的服务。飞书挂断不会把已挂起的 iOS 进程叫醒，所以 iOS 在没收到 `ended` 时要等回到前台。Android 不依赖那条通知。

# 鸿蒙

主要代码：

- 原生采集：`uni_modules/nuwax-stream-pcm-player/utssdk/app-harmony/VoiceNoteM4aBridge.ets`
- 后台长时任务：同目录 `VoiceNoteRecordKeepAlive.ets`
- 业务状态仍在 `utils/voice-note/voiceNoteEngine.uts`

原生改动要重新打进鸿蒙安装包才在手机上生效。

## 文件怎么写

使用 `AVRecorder` 写 m4a，参数同样是 AAC-LC、16000 Hz、单声道、64000 bps。路径在应用文件目录 `voice-notes/{localId}/{index}.m4a`。正常 `stop` 会封口。进程被杀掉时经常来不及 `stop`，留下没有 `moov` 的文件。当前 SDK 不提供通用的 `AVMuxer` 去重封装，补封口是按固定帧长手写 `moov`。解不开就不改原文件。

## 开始、暂停、前后台

`AVRecorder.start` 成功之后才申请 `AUDIO_RECORDING` 长时任务。一个 Ability 同时只能有一个长时任务，开录前先让出播报占用的播放任务。系统会核对当前确实在录音，所以不能在开始之前申请。用户暂停、完成、放弃时结束长时任务。

退到后台不切段。满 1 小时的切段若发生在后台，文件继续写，回到前台再封口。这样封出来的文件可能远超过 1 小时，回前台按 1 小时拆成多份，AAC 帧原样拷贝。只超出几秒的正常一段不拆。

用户点暂停走 `AVRecorder.pause()`，不封口。再点继续对同一个录音器 `resume()`。用户暂停不会在通话结束后自动恢复。

`onHide` 时如果正在录音或正被通话打断，再申请一次短时延迟，给挂断后续录留窗口。接通之后再申请已经过了系统允许的时机，所以要在退后台当时就申请。

## 从最近任务划掉

划掉时 `onExit` 经常跑不完。下次进入发现采集已不在、本地还有未完成录音，就对未封口文件补 `moov`，收成一段后补传。

补封口返回裸 `"0"` 时，按原文件上传。这是旧基座没有补封口方法时的返回值，而划掉任务时若 `stop()` 已经写过 `moov`，原文件可以直接传。返回 `"0:nomdat"` 这类带原因的失败不算成功，计入最多 3 次，仍失败就删掉该段。

## 系统电话、飞书、微信

系统电话、飞书、微信在鸿蒙上是同一套实现，挂断后都不必先打开页面。

### 现在怎么做

用音频场景区分，不按来电就暂停：

- `AUDIO_SCENE_RINGING`：只是响铃。系统可能把录音器按住，立刻 `resume()` 拉回来继续写，页面不进入暂停。
- `AUDIO_SCENE_PHONE_CALL`：系统电话已接通。
- `AUDIO_SCENE_VOICE_CHAT`：微信、飞书等语音已建立。

接通后优先 `setWillMuteWhenInterrupted(true)`。采集器保持录音，不被打成错误态。接通期间写入静音，记下一对起止时间，封口时从 m4a 里剪掉。面板计时读原生可听毫秒：正在写静音时计时和波浪停住，挂断后从可听时长继续，仍是同一个文件。

不在接通时先 `pause()` 再 `resume()`。那样要重新启动麦克风，后台会被拒绝，挂断后就续不上。

若系统仍把录音器打成 `paused` 或 `error`，只有已接通才通知页面暂停。响铃继续尝试拉回。挂断后对同一个 `AVRecorder` `resume()`。距离接通不足 0.8 秒不恢复。`pause()` 失败且状态已经不是暂停时，才会封口并返回 `"2"`，业务层再新开一段。这是采集器保不住时的退路。后台尽量不新建录音器。

### 计数器和波浪

开始录音后阶段是 `recording`。计数器优先用原生给出的可听时长（已去掉尚未封口、但已标记的通话静音），读不到时才用墙上时钟。波浪按音量追加。

响铃不进入暂停。录音器若被按住，会马上拉回继续写。阶段仍是 `recording`，计数器继续走。拉回之前若暂时没有音量，波浪可能短暂停住，拉回后继续追加。

接通后有两条显示，看采集器是否还能保持录音：

- 采集器还在写，只是通话被记成静音：阶段仍是 `recording`。原生时钟第一段为「正在通话静音」，可听毫秒不再增加。计数器停在接通前的可听时长。波浪看到这个静音标记后不再追加柱子，避免留下一长条 6px。挂断后静音标记结束，可听时长重新增加，计数器从停下的数字接着走，波浪恢复追加。封口时再把静音从文件里剪掉，所以数字和最终文件一致。
- 采集器被打成暂停或错误：阶段改为 `paused`，本段时长冻住。计数器和波浪都停。挂断后对同一录音器 `resume()` 成功，阶段回到 `recording`，计数器从冻住的数字接着走，波浪恢复追加。

人在后台时页面不刷新。回到前台后按当时的阶段和可听时长把数字、波浪画出来。

### 为什么挂断后能马上续

`AUDIO_RECORDING` 长时任务让进程在电话、飞书、微信期间继续跑，音频场景能在后台读到。场景从通话或语音聊天离开，就是挂断，不依赖 iOS 那种会把进程挂起后才补送的打断结束通知。

采集器在通话期间没有被丢掉。正常路径甚至一直在写，只是把通话标成静音；另一条路径也只是对同一个 `AVRecorder` `resume()`。所以前台和后台挂断都能马上接着录。

iOS 上飞书一旦独占麦克风，录音会话被停掉，进程可以被挂起，挂断通知到不了。鸿蒙这条长时任务和「打断时改为静音、录音器仍在」避免了那个结果。

# 三端对照

|  | iOS | Android | 鸿蒙 |
| --- | --- | --- | --- |
| 后台继续录 | 音频后台模式，会话保持 `playAndRecord` | 麦克风前台服务 | `AUDIO_RECORDING` 长时任务 |
| 满 1 小时 | 当场 `stop` 再开下一段 | 只换封装器，采集器不停 | 后台先不切，回前台再按 1 小时拆开 |
| 划掉任务 | 尽量同步 `stop`；否则下次补 `moov`，最多 3 次 | 服务销毁时 `stop` 写 `moov`，并记下划掉标记 | 经常来不及 `stop`，下次补 `moov`，最多 3 次 |
| 响铃 | 不暂停，原文件继续 | 不暂停 | 不暂停，录音器被按住就拉回来 |
| 系统电话接通 | 立刻封口并暂停，挂断后新文件 | 停采集，文件不关，挂断后同一文件 | 采集继续，静音留在文件里，封口时剪掉；计时先停 |
| 系统电话挂断 | 通话列表变空即可在后台新开文件 | 焦点恢复或音频模式离开通话，后台接着写同一文件 | 场景离开通话后，同一录音器继续，后台不必新建 |
| 飞书、微信挂断 | 有 `ended` 则前台后台都新开文件；没有 `ended` 时进程常已挂起，回到前台才续 | 与系统电话相同，进程被前台服务留住 | 与系统电话相同，长时任务留住进程，场景变为语音聊天 |
