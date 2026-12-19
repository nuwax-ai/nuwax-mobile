# VoIP 开发与原生构建

当前实现处于三端接入验证阶段。`isVoipPlatformAccepted()` 为 false；正式接口未实现时生产入口隐藏。只能在 development 构建中主动配置独立开发身份。不要通过把此函数改为 true 来跳过验收。

Android / iPhone 专门测试页与签名安装包见 [真机测试包说明](voip-device-testing.md)。它通过原生 Debug 和显式包标记允许独立开发身份，启动直接进入测试页，仍不打开生产入口。

## 本地联调

```bash
pnpm install --frozen-lockfile
pnpm voip:dev
```

需要 Docker。固定 `livekit/livekit-server:v1.13.11`，本地信令默认 7890；LiveKit 7880/TCP、7881/TCP、7882/UDP。随机开发密钥仅写入忽略的 `out/voip-dev/`，权限 0600；进程退出时关闭其 compose 项目。不会连接平台账号或正式后端。

用 ego-browser 打开 localhost:7890，两页分别选 alice/bob 并登录，选择 alice↔bob；发起、接听、挂断。第三种身份 agent 会自动接听并发布合成音轨；它是明确的媒体替身，不验证 ASR、模型、TTS、上下文或真人音色。勾选“合成测试音频”可在不申请麦克风时检验真实 WebRTC；真人麦克风需由用户在浏览器授权。`nuwaxVoipDevStats()` 只返回状态和 RTP 统计，不返回 JWT。

手机联调需指定电脑 LAN IPv4，并让手机可访问对应端口：

```bash
VOIP_ADVERTISE_IP=192.168.1.100 VOIP_DEV_HOST=0.0.0.0 pnpm voip:dev
```

手机 development 构建进入 `subpackages/pages/voip-dev/voip-dev`，输入 `http://192.168.1.100:7890`，选择 Alice/Bob。开发身份与平台身份独立；退出开发身份会清理原生呼叫。发行构建不读取这个开关。真实环境必须 HTTPS/WSS；iOS LAN HTTP 仅可在隔离调试包中加 ATS 例外，不把例外合入正式 manifest。

```bash
pnpm voip:test
pnpm voip:prepare
pnpm voip:ios:check  # Xcode 原生桥编译；不安装、不签名
```

`voip:prepare` 从锁定的 JS SDK 重建 `static/app/voip/{media.html,media.js,versions.json}`，输出忽略。`hx-cli.sh` 每次 App 编译前都会执行。`offline-h5:clean` 只删 offline-h5 资源，保留其他 App 静态资源。

## HBuilderX 与隔离

本次本机 HX 为 **5.34.2026102909**。`scripts/local-base-env.sh` 没有显式设置时取 `custom-base.lock.json` 的 `sdkVersion`（当前 5.34），不再是旧的固定默认值。所有 SDK 工作副本、资源、DerivedData、调试包放当前 worktree 的 `out/` 或 `unpackage/`；不能修改主 checkout 的 `unpackage/debug` 或共享 SDK 的 work 工程。

```bash
export NUWAX_HX_VERSION=5.34
export NUWAX_LOCAL_BASE_ROOT="$PWD/out/voip-native-work"
export ANDROID_ESP_WORK="$NUWAX_LOCAL_BASE_ROOT/android"
export IOS_ESP_BUILD_ROOT="$NUWAX_LOCAL_BASE_ROOT/ios"
export NUWAX_MAIN_ROOT="$PWD"
source scripts/local-base-env.sh
```

只把与 5.34 对应的只读 SDK 源复制进这些工作目录。Android Kotlin 2.2 / LiveKit 2.30.0、Core-Telecom 1.0.0；iOS LiveKit 2.19.0 exactVersion SPM，安装下限 15.0。依赖更新必须同步 native config、锁文件与本文件，再重新出自定义基座。标准基座不含新插件；UTS 转译成功不能证明 SDK、manifest、SPM、前台服务或推送已进入安装包。

## 鸿蒙可重复生成

Harmony 的媒体宿主为原生 `NuwaxVoipMediaAbility`，媒体与通话控制不依赖 UTS 聊天页。Ability 内 ArkWeb 使用打包资源，不远程加载可变 JS。跨桥只传本次短期媒体凭据；平台登录 token 只留原生控制层。返回键把主 Ability 提到前台，保留媒体 Ability 与 VoIP 长时任务；挂断必须销毁资源。

把 [local-secrets.env.example](../../scripts/local-secrets.env.example) 的鸿蒙配置块复制到本机的 `scripts/local-secrets.env`，将 `NUWAX_HARMONY_SIGNING_DIR` 改成组内签名材料在本机的目录。同步材料时保留 `material` 目录及其中的加密口令文件。示例已预填 macOS 标准工具安装路径，外置盘输出目录可选。

在 HBuilderX 运行或发行时，构建会读取本机材料，自动生成包含 Debug 和 Release 的 `harmony-configs/build-profile.json5`，并清理 `manifest.json` 中优先级更高的旧签名条目。更换材料或目录后，修改本机配置再正常构建。Git 忽略本机的 `scripts/local-secrets.env` 和生成的 `harmony-configs/build-profile.json5`。

| 用途 | HBuilderX 操作 | 证书 | 描述文件 |
| --- | --- | --- | --- |
| Debug 真机开发 | 运行 → 运行到鸿蒙 | `nuwax-signing-harmony-debug.cer` | `nuwax-signing-harmony-debug.p7b` |
| Release 应用市场 | 发行 → App-Harmony-本地打包 → 生成安装包 | `nuwax-signing-harmony.cer` | `nuwax-signing-harmonyRelease.p7b` |

两套签名使用 `nuwax-signing-harmony.p12`，别名为 `nuwax-harmony`。Debug 描述文件须包含目标真机的 UDID。运行到鸿蒙即使选择了 release 构建模式，也使用 Debug 签名。发布签名私钥由组内获授权的发布人员管理。

HBuilderX 会把 `harmony-configs` 中的来电监听和媒体 Ability 声明复制到原生工程，再由 `hvigorfile.ts` 准备路由、权限、媒体 JS、铃声和图标。在 `.hbuilderx/launch.json` 中通过 `distPathDev` 或 `distPathBuild` 指定外置盘或其他独立输出目录时，编译器会随 VoIP 原生模块传递源码位置。更新后清理项目编译缓存，再运行或发行一次，让 HBuilderX 重新生成工程。

需要用终端重复组装已生成的调试工程时，可继续使用同一套准备逻辑。

```bash
pnpm voip:harmony:assemble "$PWD/unpackage/dist/dev/app-harmony"
```

assemble 入口先执行准备，再用 DevEco 自带的工具编译 HAP。准备脚本只写当前 worktree 的忽略目录或 HBuilderX 已配置的鸿蒙输出目录，重复运行时复用已注册的入口。若其他 Ability 已注册 `action.ohos.push.listener`，构建会明确报错。模板源位于 `scripts/voip-native/harmony/`。

### 鸿蒙会议后台原生音频

鸿蒙会议前台仍由 ArkWeb LiveKit 承载视频、共享、数据消息和音频；应用进入系统后台时，ArkWeb 麦克风会被系统静音，因此会议采用同一参会 identity 的串行接力：ArkWeb 确认离开席位后，`HarmonyMeetingAudio` 使用原生 `AudioCapturer` / `AudioRenderer` 和 Pion/LiveKit 音频传输接管；回前台则等原生席位与音频资源释放后再重连 ArkWeb。两端不得同时连接同一个 token，否则会互相顶替。

在 HBuilderX 选择 **发行 → App-Harmony → 本地打包 → 生成安装包**。发行脚本根据默认发行目录或 `distPathBuild` 自动启用会议音频，从源码仓库的 `out/harmony-native-audio-rtc/libnuwax_harmony_rtc.so` 取库，并在首次打包时安装本地类型依赖。构建日志中可查看 `[meeting] 已装入鸿蒙会议原生音频库`。

新打包机先拉取已验证的库（不再是手工拷贝）：

```bash
pnpm meeting:harmony:audio:fetch   # = make meeting-rtc-fetch
```

脚本按 [harmony-rtc.lock.json](../../harmony-rtc.lock.json) 记录的版本与 sha256，从 `s3://nuwax-packages/mobile-harmony-rtc/versions/<版本>/` 下载 `libnuwax_harmony_rtc.so.gz`，校验后解压到 `out/harmony-native-audio-rtc/libnuwax_harmony_rtc.so`。`out/` 不入库，所以缺库时发行会终止——这是预期行为，避免打出没有后台原生音频的发行包。

语音通话使用的 RTC 库必须支持远端参与者状态（导出 `NwRemotePresenceContractV1`）。原生库和 `HarmonyNativeVoice.ets` 需要一起更新；旧库只提供本机发送帧数，不能据此判断对方接听。鸿蒙打包会校验库文件哈希及原生库源码指纹，不匹配时中止。更新原生库时须重新构建和验证，发布新版本并同步锁文件的版本、文件哈希、字节数及源码指纹，供各机器按锁定版本获取。

只有需要重建库本身时才运行 `pnpm meeting:harmony:audio:build`（需要 OpenHarmony SIG Go 1.24 工具链与 DevEco NDK）。维护者重建并验证真机后：

```bash
NUWAX_HARMONY_RTC_VERSION=1.0.0 pnpm meeting:harmony:audio:publish   # = make meeting-rtc-publish
# 然后把 harmony-rtc.lock.json 的 version / sha256 更新为该版本并提交
```

开发调试包如需启用相同通道，可在终端执行：

```bash
NUWAX_HARMONY_NATIVE_MEETING_AUDIO=1 \
  pnpm voip:harmony:assemble "$PWD/unpackage/dist/dev/app-harmony"
```

从源码构建原生库需要支持 `openharmony/arm64` 的 OpenHarmony SIG Go 1.24 工具链，可用 `NUWAX_OHOS_GO` 指定。构建进程可用 `NUWAX_HARMONY_RTC_LIBRARY` 覆盖默认库路径。会议凭证仅保存在进程内存中并作为 N-API 启动参数传递。

真机验收必须覆盖：开麦退后台双向通话、静音退后台仍能听到对端、快速前后台切换、后台网络重连、后台直接退会，以及前台恢复后的麦克风/摄像头状态。30 分钟、系统任务回收或锁屏任一未通过时，不得把该构建作为正式后台会议能力交付。

### 鸿蒙业务测试包与挂断日志

带原生锁屏语音能力的测试包使用隔离项目。先运行 `node scripts/voip-native/prepare-business-qa.mjs`，再在 HBuilderX 为生成的 `out/voip-business-qa-project` 导出鸿蒙工程。准备好 OpenHarmony Go 本地工具链后，在原 worktree 执行：

```bash
bash scripts/voip-native/harmony-voice-qa/build-library.sh
NUWAX_HARMONY_VOICE_LIBRARY="$PWD/out/harmony-native-audio-rtc/libnuwax_harmony_rtc.so" \
  pnpm voip:harmony:assemble "$PWD/out/voip-business-qa-project/unpackage/dist/dev/app-harmony"
```

使用测试签名出包，记录 HAP 的 SHA-256。原生语音库只允许装入指向测试环境的业务测试工程，系统接听语音时才使用。视频继续由 ArkWeb 承载。

鸿蒙业务测试包组装前会核对当前工作树与 QA 源码快照，并检查 HBuilderX 导出时间。源码有更新时，重新生成 QA 工程并导出鸿蒙工程后再组装。这个检查也覆盖随测试包交付的会议媒体资源。

真机上分别由本端和对端挂断，按同一 `callId` 检查日志，并在进程仍存活时采集系统音频和后台任务状态：

- 原生语音核对 `nativeVoiceResourceReleased` 的 `capturer`、`renderer`、`backgroundTask` 三项和最终的 `nativeVoiceReleased`。资源调用报错时会记录 `nativeVoiceResourceReleaseFailed`。
- ArkWeb 核对 `mediaWebReleased` 和 `mediaBackgroundReleased`，再确认系统音频列表中该进程的采集和播放流已停止、VoIP 后台任务已结束。
- 冷启动回归单独记录发起时的锁屏及进程状态、华为专用推送回调、系统接听和实际双向媒体。挂断后先留取证据，再为下一通清理或退出进程。

## 集成边界

客户端应用层集中在 `features/voip`，目录和对外入口见 [模块说明](../../features/voip/README.md)。正式接口切换、三端差异和对接批次见 [后端交接](voip-backend-integration.md)。


- `features/voip/callManager.uts`：账号隔离、单呼叫占用、原生事件收敛、权限、页面入口。
- `uni_modules/nuwax-voip`：三端原生媒体、系统来电与独立控制连接；UTS polling 只用于界面投影，后台不靠它运行。
- `features/voip/audioFocus.uts`：通话占用期间阻止录音/播报；释放后不自动恢复旧录音。消息音视频与通话互斥。
- Android 国内厂商 / FCM 接收器必须把通话邀请交给原生 `incoming()` hook；供应商具体分发配置和真机送达仍是验收项。不要把普通 IM 推送当作通话邀请。
- 后端按 [客户端契约](voip-client-contract.md) 实现；正式智能体由后端接入，开发合成音轨不能替代。

验收事实与未完成项见 [voip-acceptance.md](voip-acceptance.md)。
