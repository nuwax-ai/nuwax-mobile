# HBuilderX 构建、调试与基座

以下命令从仓库根目录执行。未经用户明确要求，不主动运行 HBuilderX 或平台编译。已有安装包看[真机调试](#真机调试)，需要出包或运行模拟器看[本地打包与模拟器调试](#本地打包与模拟器调试)。

## 构建工具链

本项目用 HBuilderX 编译 uni-app x 的 UTS / UVue 源码。已有安装包可直接用原生工具调试。

- 仓库脚本默认使用 `/Applications/HBuilderX.app/Contents/MacOS/cli`，可用 `HX_CLI` 指定其他安装路径。
- 使用 CLI 前先启动 HBuilderX 主程序，项目需已导入 HBuilderX（本项目导入名称为 `nuwax-mobile`，可用 `cli project list` 确认）

## 真机调试

从仓库根目录执行。先确认用户指定的平台、设备和验证范围，替换命令中的尖括号占位符。多台在线时按标识选机。只查已装应用时跳过安装和重启步骤，保留问题现场。日志只截取复现时段，分享前脱敏。

- **验证当前源码**时，先启动 HBuilderX 并导入主工作区，按下方对应平台的 [HBuilderX 命令](#同步当前源码)编译运行。修改了 Android 或 iOS 原生插件时需使用包含改动的自定义基座。
- **验证已有安装包**时，用对应平台的原生工具。调试基座可能仍需由 HBuilderX 下发业务资源。仅启动成功无法证明设备上运行的是当前提交。
- 默认包名见 [manifest.json](../../manifest.json)。标准基座、其他产品线和独立测试包可能不同，以实际产物为准。

### iPhone 真机 · xcrun devicectl

Mac 需安装完整 Xcode。首次用 USB 连接，解锁并信任电脑，在 Xcode 的 Devices and Simulators 中完成配对。运行开发签名包时按 [Apple 开发者模式说明](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)在「设置 → 隐私与安全」中启用开发者模式，重启后确认。

```bash
xcrun --find devicectl
xcrun devicectl list devices
IOS_DEVICE='<目标 iPhone 的 Identifier>'
IOS_BUNDLE=com.nuwax.app

# 可选。安装已签名的真机 IPA 或 .app，脚本会检查签名、包名并回读版本
bash scripts/packaging/ios/install-nuwax-ios.sh "$IOS_DEVICE" unpackage/debug/iOS_debug.ipa

# 核对已装版本。需要抓冷启动输出时才执行最后一条，它会结束已有进程
xcrun devicectl device info apps --device "$IOS_DEVICE" --include-default-apps --bundle-id "$IOS_BUNDLE"
xcrun devicectl device process launch --device "$IOS_DEVICE" --terminate-existing --console "$IOS_BUNDLE"
```

- [安装脚本](../../scripts/packaging/ios/install-nuwax-ios.sh)只接受 `com.nuwax.app`。其他包名的已签名真机 `.app` 用 `xcrun devicectl device install app --device "$IOS_DEVICE" "<路径.app>"`。安装被拒先核对签名、Profile 是否覆盖设备以及包类型，模拟器包无法装到 iPhone。
- `--console` 跟随新进程的标准输出和错误流。查看已有进程的系统日志用 macOS「控制台」选中 iPhone，按进程过滤。应用内 UTS 日志见下方 `logcat app-ios`。
- 原生断点需要允许调试的开发签名和匹配符号。用 `xcrun devicectl device info processes --device "$IOS_DEVICE"` 查目标 PID，运行 `xcrun lldb`，依次输入 `device select <Identifier>`、`device process attach -p <PID>`、`breakpoint set -n <函数名>`、`continue`。调启动阶段可将上面的 `--console` 换为 `--start-stopped` 再附加。

### Android 真机 · adb

开启 USB 调试并确认手机上的授权提示。优先沿用已连接的 [adb](https://developer.android.com/tools/adb)，避免不同版本反复重启服务。无线首次配对用 `"$ADB" pair '<IP:配对端口>'`，再用 `"$ADB" connect '<IP:连接端口>'`。两个端口分别从手机读取。

```bash
ADB=$(command -v adb || echo /Applications/HBuilderX.app/Contents/HBuilderX/plugins/launcher-tools/tools/adbs/adb)
"$ADB" devices -l
ANDROID_DEVICE='<状态为 device 的序列号或 IP:端口>'
ANDROID_PACKAGE=com.nuwax.app

# 可选。覆盖安装已签名 APK
"$ADB" -s "$ANDROID_DEVICE" install -r unpackage/debug/android_debug.apk
"$ADB" -s "$ANDROID_DEVICE" shell dumpsys package "$ANDROID_PACKAGE" | grep -E 'versionName=|versionCode='
"$ADB" -s "$ANDROID_DEVICE" shell am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -p "$ANDROID_PACKAGE"

# 进程重启后重新取 PID
APP_PID=$("$ADB" -s "$ANDROID_DEVICE" shell pidof -s "$ANDROID_PACKAGE")
[ -n "$APP_PID" ] && "$ADB" -s "$ANDROID_DEVICE" logcat --pid="$APP_PID" -T 100
```

若启动即退，查 `"$ADB" -s "$ANDROID_DEVICE" logcat -b crash -d -t 100`。遇到签名冲突先检查基座和签名，勿直接卸载清数据。三星设备编译成功后卡住可查[安全文件夹排障](hbuilderx-secure-folder-launcher-patch.md)。

### 鸿蒙真机 · hdc

开启开发者选项和 USB 或无线调试，确认电脑已获授权。使用 DevEco Studio SDK 的 [hdc](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/hdc)，无线调试可用 `"$HDC" tconn '<IP:端口>'` 连接，再查设备列表。

```bash
HDC=$(command -v hdc || echo /Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains/hdc)
"$HDC" list targets -v
HARMONY_DEVICE='<状态为 Connected 的第一列 connect key>'
HARMONY_BUNDLE=com.nuwax.apphm

# 可选。安装本次签名的真机 HAP，先确认调试 Profile 已包含该设备的 UDID
"$HDC" -t "$HARMONY_DEVICE" install -r "<实际路径/entry-default-signed.hap>"
"$HDC" -t "$HARMONY_DEVICE" shell bm dump -n "$HARMONY_BUNDLE" | grep -E 'versionName|versionCode|mainElement'
"$HDC" -t "$HARMONY_DEVICE" shell aa start -b "$HARMONY_BUNDLE" -a EntryAbility

# 取主进程 PID，再持续观察它的日志
"$HDC" -t "$HARMONY_DEVICE" shell ps -A | grep -F "$HARMONY_BUNDLE"
"$HDC" -t "$HARMONY_DEVICE" shell hilog -P '<主进程 PID>'
```

启动即退时可用 `"$HDC" -t "$HARMONY_DEVICE" shell hilog -x -z 300` 查最近日志。若找不到入口，核对生成工程的 `AppScope/app.json5` 中的 `bundleName` 和 `entry/src/main/module.json5` 中的 `mainElement`。签名使用的 UDID 与连接用的 connect key 用途不同。

### 同步当前源码

使用仓库封装的 [HBuilderX CLI](../../scripts/hx-cli.sh) 准备离线资源。按平台选一组执行，`--deviceId` 填 [HBuilderX 识别的设备序列号](https://hx.dcloud.net.cn/cli/launch-app)，iPhone 单独查，勿直接套用 CoreDevice Identifier。

```bash
# iPhone 自定义基座
pnpm hx:ios:devices
bash scripts/hx-cli.sh launch app-ios --iosTarget device --deviceId '<iPhone 序列号>' --playground custom
bash scripts/hx-cli.sh logcat app-ios --deviceId '<iPhone 序列号>'

# Android 自定义基座
pnpm hx:devices
bash scripts/hx-cli.sh launch app-android --deviceId '<Android 序列号>' --playground custom
bash scripts/hx-cli.sh logcat app-android --deviceId '<Android 序列号>'

# 鸿蒙，设备连接与原生日志见上方 hdc
bash scripts/hx-cli.sh launch app-harmony --deviceId '<鸿蒙设备序列号>'
```

编译结果与源码不一致时可加 `--cleanCache true`。需指定页面可加 `--pagePath pages/index/index --pageQuery "a=1&b=2"`。只验证 Android 编译可运行 `pnpm hx:android:compile`。iOS 模拟器单独用 `pnpm hx:ios:simulators` 查询 UDID，运行 `bash scripts/hx-cli.sh launch app-ios --iosTarget simulator --deviceId '<模拟器 UDID>'`。

## 本地打包与模拟器调试

在仓库根目录按目标选一条路径。只做本地验证时无需发布或上传。先确认 HBuilderX 已启动并导入本仓，记录当前提交、工作区改动、目标和本次输出路径。Android / iOS 需要匹配的[离线 SDK](#离线-sdk-同步)，首次缺少依赖可用 `make sdk-fetch`。真机签名材料按平台配置，详情见[本地打包脚本](../../scripts/packaging/README.md)。签名材料和日志留在本机。

| 目标 | 本地打包命令 | 默认产物 | 安装和调试 |
| --- | --- | --- | --- |
| iPhone 调试基座 | `make app-resource && make base-ios-device` | `unpackage/debug/iOS_debug.ipa` | 真机安装脚本、`devicectl` |
| iPhone 独立测试包 | `make ios-tester` | `out/ios-packages/Nuwax-iOS-Test-latest.ipa` | 同上，替换 IPA 路径 |
| iOS 模拟器 | `make app-resource && make base-ios-simulator` | `unpackage/debug/Pandora_simulator_debug.app` | `xcrun simctl` |
| Android 调试基座 | `make app-resource && make base-android` | `unpackage/debug/android_debug.apk` | `adb -s`，需支持 arm64-v8a |
| Android 独立测试包 | `make android-tester` | `unpackage/debug/android_release.apk` | 同上，替换 APK 路径 |
| 鸿蒙真机或模拟器 | 生成当前原生工程，执行下方 HAP 组装命令 | 工程内 `entry/build/default/outputs/default/` | `hdc -t` |

**如何选择** 业务页面改动可复用匹配的基座，[同步当前源码](#同步当前源码)即可。修改原生插件后重新导出资源并打基座。同一次导出的 `make app-resource` 可供多个 Android / iOS 基座目标共用。两个 `*-tester` 目标自带资源导出，适合脱离 HBuilderX 独立复现。iPhone 测试包还要确认分享扩展的开发描述文件覆盖目标设备。

**真机安装** 构建成功后核对本次输出的时间和路径，尤其是 `latest` 软链。按[真机调试](#真机调试)选设备，把示例的安装包换为本次产物，再回读版本、启动、看日志和复现。构建失败时不要沿用上次留下的同名包。

### iOS 模拟器

先按表格构建模拟器包。在 Xcode 中安装对应的 iOS Simulator runtime，选择明确的模拟器 UDID。[simctl](https://developer.apple.com/documentation/xcode/interacting-with-devices-using-the-command-line) 负责启动、安装和采集标准输出。

```bash
xcrun simctl list devices available
IOS_SIM='<iPhone 模拟器 UDID>'
SIM_APP=unpackage/debug/Pandora_simulator_debug.app
SIM_BUNDLE=$(plutil -extract CFBundleIdentifier raw -o - "$SIM_APP/Info.plist")
xcrun simctl bootstatus "$IOS_SIM" -b
xcrun simctl install "$IOS_SIM" "$SIM_APP"
xcrun simctl get_app_container "$IOS_SIM" "$SIM_BUNDLE" app
xcrun simctl launch --terminate-running-process --console "$IOS_SIM" "$SIM_BUNDLE"
```

需要看界面时打开 Xcode 的 Simulator，选同一个已启动设备。要查系统日志可另开终端，用 `xcrun simctl spawn '<模拟器 UDID>' log stream --level debug --predicate 'process == "UniAppX"'`，进程名以 `Info.plist` 的 `CFBundleExecutable` 为准。[打包脚本](../../scripts/ios-esp/package_simulator_base.sh) 默认 Release、x86_64。Apple Silicon 上需要支持 Rosetta 的 runtime。只有宿主及依赖都含 arm64 模拟器切片时才用 `SIM_FORCE_X86_64=0 make base-ios-simulator`。支付、推送等设备链路另做真机验证。

### Android 模拟器

在 Android Studio 的 Device Manager 创建支持 arm64-v8a 的 AVD。可直接从 Device Manager 启动，或用 [Android Emulator CLI](https://developer.android.com/studio/run/emulator-commandline)。若找不到 `emulator`，用 SDK Manager 安装 Android Emulator 并核对 SDK 路径。

```bash
ANDROID_SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
"$ANDROID_SDK/emulator/emulator" -list-avds
"$ANDROID_SDK/emulator/emulator" -avd '<AVD 名称>' &
ADB="$ANDROID_SDK/platform-tools/adb"
"$ADB" devices -l
ANDROID_DEVICE='<目标 emulator-序列号>'
"$ADB" -s "$ANDROID_DEVICE" shell getprop ro.product.cpu.abilist
APK=unpackage/debug/android_debug.apk
unzip -Z1 "$APK" | awk -F/ '/^lib\/.*\.so$/ {print $2}' | sort -u
```

等系统启动完成并确认 ABI 列表有交集，再用 `"$ADB" -s "$ANDROID_DEVICE" install -r "$APK"`。启动和按 PID 抓日志复用上方 Android 命令，保留模拟器序列号。当前 [Android 宿主配置](../../scripts/packaging/android/configure_app.py) 只打 arm64-v8a。出现 `INSTALL_FAILED_NO_MATCHING_ABIS` 时换兼容的 AVD 或真机。

### 鸿蒙真机与模拟器

本仓通过 HBuilderX 生成鸿蒙原生工程，再由 DevEco Studio 工具链本地组装 HAP。`make base-harmony` 仍为占位目标。先按[鸿蒙签名配置](voip-development.md#鸿蒙可重复生成)备好调试材料。HBuilderX 可在 `.hbuilderx/launch.json` 的 `distPathDev` 指向其他输出目录，以本次编译日志和该配置为准。脚本 `hx-cli.sh` 的离线资源校验目前只查默认目录，外置工程需另核对实际目录下的资源，不能用旧目录的校验结果代替。

```bash
# 只生成调试工程。确认以下目录是本次输出后再组装
bash scripts/hx-cli.sh launch app-harmony --compile true &&
HM_PROJECT=$(node -e '
  const fs = require("node:fs"), file = ".hbuilderx/launch.json"
  const cfg = fs.existsSync(file) ? require("json5").parse(fs.readFileSync(file, "utf8")) : {}
  const app = cfg.configurations?.find(c => c.type === "uni-app:app-harmony")
  console.log(require("node:path").resolve(app?.distPathDev || "unpackage/dist/dev/app-harmony"))
') &&
echo "$HM_PROJECT" &&
test -f "$HM_PROJECT/entry/src/main/module.json5" &&
  pnpm voip:harmony:assemble "$HM_PROJECT" &&
  find "$HM_PROJECT/entry/build" -name '*.hap' -print
```

- **真机**选本次 `*-signed.hap`。若只有 `*-unsigned.hap`，检查生成工程使用的调试签名及设备授权，重新生成并组装。不要把未签名文件改名当作已签名包。
- **模拟器**在 DevEco Studio 的 Device Manager 创建并启动与目标 API 和原生库架构匹配的设备。也可用[模拟器命令行](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-emulator-command-line/)启动已有实例。首次使用按 IDE 提示完成初始化。

```bash
DEVECO="${DEVECO_HOME:-/Applications/DevEco-Studio.app/Contents}"
"$DEVECO/tools/emulator/Emulator" -list
"$DEVECO/tools/emulator/Emulator" -hvd '<模拟器名称>' &
HDC="$DEVECO/sdk/default/openharmony/toolchains/hdc"
"$HDC" list targets -v
```

从列表中确认目标真机或模拟器的 connect key，按上方鸿蒙步骤安装匹配的 HAP、启动 `EntryAbility` 并看 `hilog`。若同时有无线真机和模拟器在线，不能仅凭 TCP 连接类型判断目标。也可显式指定目标走 HBuilderX 的 `launch app-harmony --deviceId` 一步编译运行。

## 自定义基座同步更新

含原生插件联调时，从 S3 拉取自定义基座。默认读取 `manifest.json` 的 App 版本系列和 `custom-base.lock.json` 的映射，保存到 `unpackage/debug/`。显式指定基座版本可临时覆盖映射并保存到版本目录。详情：[docs/engineering/custom-base-distribution-s3.md](../../docs/engineering/custom-base-distribution-s3.md)。

```bash
pnpm base:info     # 显示当前分支命中的映射、HX 及平台
pnpm base:list     # 列出可下载的版本
pnpm base:fetch    # 自动按映射下载
# 或：make base-fetch
# 自签证书：NUWAX_S3_INSECURE=1
# 固定版本：NUWAX_BASE_VERSION=1.3.7 pnpm base:fetch
# 跟随独立通道：NUWAX_BASE_CHANNEL=vapor pnpm base:fetch
```

HX：运行 → **使用自定义基座运行** → 选下载命令输出目录下的 apk / ipa / 模拟器 `.app`（真机与模拟器勿混用）。仅同步使用无需本机打基座。安装 iPhone 基座仍需签名有效且设备在授权范围内。

## 离线 SDK 同步

本地自定义基座需要 uni-app x 离线 SDK + 乐鑫配网依赖。从 S3 拉取到 `NUWAX_OFFLINE_SDK_HOME`（默认 `$HOME/workspace/nuwax-mobile-offline-sdk`）：**只含 `sdk/ + archives/`，不含 `work/`（跨机不可用，由构建脚本生成），也不含 iOS 证书**。详情：[docs/engineering/offline-sdk-distribution-s3.md](../../docs/engineering/offline-sdk-distribution-s3.md)。

```bash
make sdk-fetch
# 或：curl -fsSL https://s3.nuwax.com:9443/nuwax-packages/mobile-offline-sdk/fetch-offline-sdk-s3.sh | bash
# 自签证书：NUWAX_S3_INSECURE=1
# 固定版本：NUWAX_HX_VERSION=5.15 make sdk-fetch
# 维护者发布：make sdk-publish
```

拉取后用 `make base-env` 核对 SDK 路径，再按[目标表](#本地打包与模拟器调试)出包。**iOS 真机基座另需自备 Apple 证书 / Profile / AppKey**（不随 SDK 分发，各端通过受控渠道配置）。

## 其他可用脚本

```bash
pnpm i18n:audit            # i18n 文案审计
pnpm i18n:export-defaults  # 导出平台默认文案
pnpm verify:mcp-ask        # 校验 mcp-ask 契约
pnpm uni:build             # 编译 app-android 并提取关键错误
pnpm base:fetch            # 按当前 App 版本系列同步基座（S3）
pnpm app:version:check     # 参数传上次正式发布的 Git tag 或提交
pnpm base:publish          # 发布指定版本的自定义基座到 S3（维护者）
pnpm base:promote          # 将指定的已发布版本切换为通道当前版本（维护者）
pnpm base:ship             # 一键：appResource → 出包 → 上传 S3（维护者）
pnpm base:help             # 列出 make 基座相关目标
pnpm sdk:fetch             # 拉取离线 SDK（sdk/+archives/，首次/换机）
pnpm meeting:harmony:audio:fetch    # 拉取鸿蒙会议原生音频库（鸿蒙发行打包必需，按 harmony-rtc.lock.json）
pnpm meeting:harmony:audio:publish  # 维护者：发布已验证的鸿蒙 RTC 库到 S3（NUWAX_HARMONY_RTC_VERSION=x.y.z）
pnpm sdk:publish           # 发布离线 SDK 到 S3（维护者）

# HBuilderX CLI（需本机已开 HX；项目名默认 nuwax-mobile；可用 HX_CLI / HX_PROJECT 覆盖）
pnpm hx:devices            # 列出已连接设备
pnpm hx:android            # 运行到 Android（标准基座，默认第一台）
pnpm hx:android:custom     # 运行到 Android（自定义基座）
pnpm hx:android:compile    # 只编译不安装
pnpm hx:android:clean      # 清缓存后运行
pnpm hx:android:log        # Android 应用日志
pnpm hx:ios:devices        # iOS 真机列表
pnpm hx:ios:simulators     # iOS 模拟器列表
pnpm hx:ios:log            # iOS 应用日志
pnpm publish:h5            # 发行/打包 H5（Web 产物输出至 unpackage/dist/build/web/）
```
