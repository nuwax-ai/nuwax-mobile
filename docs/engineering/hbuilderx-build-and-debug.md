# HBuilderX 构建、调试与基座

以下命令从仓库根目录执行。未经用户明确要求，不主动运行 HBuilderX 或平台编译。

## 构建工具链（重要）

本项目用 HBuilderX 编译 uni-app x 的 UTS / UVue 源码。已有安装包可直接用原生工具调试。

- HBuilderX CLI：`/Applications/HBuilderX.app/Contents/MacOS/cli`（建议软链或加入 PATH：`ln -sf /Applications/HBuilderX.app/Contents/MacOS/cli /usr/local/bin/hx-cli`）
- 内置 node：`/Applications/HBuilderX.app/Contents/HBuilderX/plugins/node/node`与 `plugins/node18/node`（v18.20.0）
- 内置 adb：`/Applications/HBuilderX.app/Contents/HBuilderX/plugins/launcher-tools/tools/adbs/adb`，系统未单独安装 adb 时用它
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

## 本地自定义基座打包流程（含离线 SDK）

含原生插件（ESP 配网 / 支付 / 推送 等）联调时必须用**自定义基座**（标准基座不含这些 UTS 模块）。两种得到方式：

- **A. 直接拉现成基座**（最快，无需 SDK/证书）：`make base-fetch`（见下文「自定义基座同步更新」）
- **B. 本机从源码打**（改了原生插件 / 需重签 iOS 真机包时）：按下面完整流程

### B. 完整流程

```bash
# Step 0  拉离线 SDK（仅首次 / 换机器 / 升级 HX；本机已有则跳过）
make sdk-fetch                       # → NUWAX_OFFLINE_SDK_HOME（sdk/ + archives/，不含 work/ 与证书）

# Step 1  派生各平台路径（UNIAPPX_*_SDK_ROOT / *_ESP_WORK 等）
source scripts/local-base-env.sh     # 若提示缺 SDK，回到 Step 0

# Step 2  生成本地打包 App 资源（HX CLI，iOS+Android 一起出；需 HBuilderX 已启动 + 项目已导入）
make app-resource                 # = cli publish app --type appResource --project <本仓绝对路径>
#   产物：unpackage/resources/app-ios、app-android

# Step 3  出基座（按目标选一个）
make base-android                    # → unpackage/debug/android_debug.apk
make base-ios-device                 # → unpackage/debug/iOS_debug.ipa（真机，需证书）
make base-ios-simulator              # → Pandora_simulator_debug.app（模拟器，免签）

# Step 4  iOS 真机另需自备 Apple 证书 / Profile / DCloud AppKey（不随 SDK 分发）

# Step 5  用 / 发
#   HX：运行 → 使用自定义基座运行 → 选 unpackage/debug 下对应包
#   或发给同事：显式设置 NUWAX_BASE_VERSION 后执行 make base-publish / make base-ship
```

要点：
- iOS 真机与模拟器是**两套包**，勿混用；模拟器包免签但不能验支付/推送等原生链路。
- **改了 UTS 原生插件** → Step 0/1 免（SDK 不变），从 Step 2 重跑（重新生成本地资源 + Step 3 重打基座）。
- **仅改 uvue/uts 业务代码** → 直接 HX「使用自定义基座运行」热更，不必重打基座。
- 详细：[docs/engineering/local-custom-base-maintenance.md](../../docs/engineering/local-custom-base-maintenance.md)、[offline-sdk-distribution-s3.md](../../docs/engineering/offline-sdk-distribution-s3.md)、各平台 [android](../../docs/engineering/android-esp-provisioning-local-base.md) / [ios](../../docs/engineering/ios-esp-provisioning-local-base.md)。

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

HX：运行 → **使用自定义基座运行** → 选下载命令输出目录下的 apk / ipa / 模拟器 `.app`（真机与模拟器勿混用）。仅同步使用**不需要**本机打基座，也不需要 iOS 开发证书。

## 离线 SDK 同步

本地自定义基座需要 uni-app x 离线 SDK + 乐鑫配网依赖。从 S3 拉取到 `NUWAX_OFFLINE_SDK_HOME`（默认 `$HOME/workspace/nuwax-mobile-offline-sdk`）：**只含 `sdk/ + archives/`，不含 `work/`（跨机不可用，由构建脚本生成），也不含 iOS 证书**。详情：[docs/engineering/offline-sdk-distribution-s3.md](../../docs/engineering/offline-sdk-distribution-s3.md)。

```bash
make sdk-fetch
# 或：curl -fsSL https://s3.nuwax.com:9443/nuwax-packages/mobile-offline-sdk/fetch-offline-sdk-s3.sh | bash
# 自签证书：NUWAX_S3_INSECURE=1
# 固定版本：NUWAX_HX_VERSION=5.15 make sdk-fetch
# 维护者发布：make sdk-publish
```

拉取后 `source scripts/local-base-env.sh` 派生各平台路径，再 `make base-*` 出基座。**iOS 真机基座另需自备 Apple 证书 / Profile / AppKey**（不随 SDK 分发，各端通过受控渠道配置）。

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
