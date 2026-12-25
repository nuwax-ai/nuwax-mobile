# HBuilderX 构建、调试与基座

以下命令从仓库根目录执行。未经用户明确要求，不主动运行 HBuilderX 或平台编译。

## 构建工具链（重要）

**本项目没有 `uni` CLI / vite 的 npm scripts，所有平台的编译、运行、打包都必须通过 HBuilderX 完成**（本机安装版本 5.34，路径 `/Applications/HBuilderX.app`）。uni-app x 的 uts/uvue 编译依赖 HBuilderX 内置的编译器，不要尝试 `npx vite build` 或 `npm run dev` 来跑 App 端。

- HBuilderX CLI：`/Applications/HBuilderX.app/Contents/MacOS/cli`（建议软链或加入 PATH：`ln -sf /Applications/HBuilderX.app/Contents/MacOS/cli /usr/local/bin/hx-cli`）
- 内置 node：`/Applications/HBuilderX.app/Contents/HBuilderX/plugins/node/node`（v22.22.2）与 `plugins/node18/node`（v18.20.0）
- 内置 adb：`/Applications/HBuilderX.app/Contents/HBuilderX/plugins/launcher-tools/tools/adbs/adb`（35.0.2），系统未单独安装 adb 时用它
- 使用 CLI 前先启动 HBuilderX 主程序，项目需已导入 HBuilderX（本项目导入名称为 `nuwax-mobile`，可用 `cli project list` 确认）

## Android 调试（HBuilderX CLI）

日常 Android 调试优先使用 HBuilderX CLI 完成，无需打开 HBuilderX 界面点按钮。

```bash
CLI=/Applications/HBuilderX.app/Contents/MacOS/cli

# 1. 查看已连接设备（模拟器或真机）
$CLI devices list
# 输出示例：Pixel_10_Pro_XL【emulator-5554】
# 真机需开启 USB 调试；也可用内置 adb 检查：
# .../launcher-tools/tools/adbs/adb devices

# 2. 编译并运行到 Android（默认第一台设备，标准基座）
$CLI launch app-android --project nuwax-mobile

# 常用选项：
#   --deviceId emulator-5554     指定设备
#   --cleanCache true            清理 uni-app x 构建缓存（编译异常/缓存不一致时用）
#   --compile true               只编译不安装运行（快速验证编译是否通过）
#   --continue-on-error true     编译出错后继续运行
#   --pagePath pages/index/index --pageQuery "a=1&b=2"   指定启动页与参数
#   --playground custom          自定义基座（需云打包基座）

# 3. 查看运行日志（uni-app x 应用日志）
$CLI logcat app-android --project nuwax-mobile
#   --mode lastBuild   最近一次运行的日志（默认 prevBuild）
#   --deviceId ...     指定设备

# 4. 更底层的原生日志可用内置 adb：
ADB=/Applications/HBuilderX.app/Contents/HBuilderX/plugins/launcher-tools/tools/adbs/adb
$ADB -s emulator-5554 logcat | grep -iE "uts|uniapp|console"
```

## iOS 调试（HBuilderX CLI）

```bash
CLI=/Applications/HBuilderX.app/Contents/MacOS/cli

# 查看设备（真机 + 模拟器）
$CLI devices list --platform ios-iPhone
$CLI devices list --platform ios-simulator

# 跑模拟器（无需签名，先验证编译/UI 用这条）
$CLI launch app-ios --project nuwax-mobile --iosTarget simulator --deviceId <UDID>

# 跑真机
$CLI launch app-ios --project nuwax-mobile --iosTarget device --deviceId <设备序列号>

# 看日志
$CLI logcat app-ios --project nuwax-mobile
```

**iOS 真机签名（重要）**：iOS 真机无法运行未签名的标准基座，三条路：

1. **模拟器** —— 无需签名，但不能装微信/支付宝，支付链路只能验证到 `app-native` 请求
2. **重签名标准基座** —— 用自己的 Apple 证书签 `plugins/uniappx-launcher/base/iPhone_base.ipa`（bundle id `io.dcloud.uniappx`），替换后跑真机。iPhone 需开启开发者模式
3. **自定义基座** —— 调试支付/推送/ESP 配网等原生插件时必需（标准基座不含这些 UTS 原生模块）。基座从 S3 同步，见下一节。

排障要点：

- 编译产物输出到 `unpackage/dist/dev/app-android/`，该目录已 gitignore，不要提交
- 编译报错与代码状态不一致时，先加 `--cleanCache true` 重试
- 快速检查编译是否通过（不跑设备）可参考现成脚本 [scripts/run-uni-build.sh](../../scripts/run-uni-build.sh)，它直接调起 HBuilderX 内置的 uni 编译器并把错误摘要到终端
- 三星手机开着「安全文件夹」时，HX 会在打印「编译成功 / ready」后**静默卡死**（`pm list packages` 被 user 150 权限拦截）。处置与补丁见 [docs/engineering/hbuilderx-secure-folder-launcher-patch.md](../../docs/engineering/hbuilderx-secure-folder-launcher-patch.md)；一键修复：`node scripts/patch-hx-launcher-secure-folder.mjs --apply`（HBuilderX 升级后需重打）
- H5/微信小程序同样走 HBuilderX（菜单 运行/发行），CLI 侧重 App 端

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
pnpm hx:ios:sim -- --deviceId <UDID>      # 跑模拟器（须指定 UDID）
pnpm hx:ios:device -- --deviceId <序列号>  # 跑真机
pnpm hx:ios:log            # iOS 应用日志
pnpm publish:h5            # 发行/打包 H5（Web 产物输出至 unpackage/dist/build/web/）
```
