# 本地打包脚本

这里放打**完整 App** 的通用本地打包脚本，不绑定任何业务功能。整条链路怎么跑、哪些环节经过 HBuilderX，见 [local-packaging-flow.md](../../docs/engineering/local-packaging-flow.md)。

联调前可用 `pnpm perf:package both --plan` 查看双端 Release 打包计划。构建、签名边界和 `pnpm package:sdk --compare` 见[本地性能包](../../docs/engineering/local-packaging-flow.md#本地性能包)。

## `make` 目标与入口脚本

| `make` 目标 | 入口脚本 | 产物 |
|---|---|---|
| `base-android` | [`android/package_custom_base.sh`](android/package_custom_base.sh) | `unpackage/debug/android_debug.apk`，调试基座 |
| `android-tester` | [`android/build_tester_release_apk.sh`](android/build_tester_release_apk.sh) | 发给测试的完整 Release APK |
| `android-release` | [`android/build_store_release.sh`](android/build_store_release.sh) | 应用市场 APK / AAB |
| `base-ios-device` | [`ios/package-ios.sh`](ios/package-ios.sh) | `unpackage/debug/iOS_debug.ipa`，调试基座 |
| `ios-tester` | [`ios/package-ios-tester.sh`](ios/package-ios-tester.sh) | 发给测试的独立安装 IPA |
| 没有 make 目标 | `NUWAX_IOS_FORMAL=1 bash scripts/packaging/ios/package-ios.sh` | App Store 正式包 |

对应的 pnpm 命令都转调 `make`：`pnpm android:tester`、`pnpm android:release`、`pnpm ios:tester`、`pnpm app:resource`。

## 各目录

- `android/`：调试基座、测试包、正式包三条链路，以及借用它们的本地崩溃验证包工具 `local-crash-qa/`。逐个脚本的说明见 [android/README.md](android/README.md)。
- `ios/`：
  - `package-ios.sh`、`package-ios-tester.sh`：两个入口，出包并签名。
  - `prepare-ios.py`：以离线 SDK 自带的 Demo 工程为模板生成宿主工程，每个 UTS 插件做成一个 framework target。
  - `fetch-ios-sdk.sh`：从 DCloud 官方地址下载 iOS 离线 SDK。
  - `embed-ios-broadcast.py`、`ios_push_config.py`：嵌入屏幕共享扩展并重签；签名与推送配置，以及上架前的审核校验。
  - `verify-ios-tester.py`：tester 出包后逐文件核对资源和原生源码。
  - `register-ios-host-cache.mjs`：`NUWAX_IOS_HX_DEV_NATIVE=1` 流程里登记原生宿主缓存；从宿主里提取的签名证书、并进宿主的原生补丁转存到 `out/ios-hx/`。
  - `install-nuwax-ios.sh`：用 devicectl 安装并回读版本。

## 相关脚本还在别处

- `scripts/local-base-env.sh`：统一的 `NUWAX_*` 环境变量。`android/` 下用到这些变量的 shell 脚本都 source 它（测试包、正式包两条流水线经 `package_custom_base.sh`、`setup_sdk.sh` 间接用到）；Python 脚本通过 `scripts/local_base_paths.py` 取同一套默认值。
- `scripts/hx-cli.sh`：HBuilderX CLI 的薄封装，`make app-resource` 用它导出本地打包 App 资源。
- `scripts/package-custom-bases.sh`、`scripts/ship-custom-bases.sh`：`make base-all` 和 `make base-ship`。
- `scripts/ios-esp/`：iOS 模拟器基座（`make base-ios-simulator`）和旧一代真机基座链路。
- `scripts/ios-broadcast/`：会议屏幕共享扩展的签名准备与验包，`make ios-cloud-release-prepare`。
- `scripts/voip-native/`：VoIP、会议专用脚本。其中 `device/configure-android.py`、`device/configure_unipush.py`、`device/android_resources.py` 是 Android 打包每次都会调用的宿主配置钩子，由 VoIP 功能维护。

## iOS 的产物目录和开关

`ios/` 下的脚本把宿主工程生成在仓库的 `out/` 下，三种包各用一个目录，编译中间产物在同名加 `-derived` 的目录里：

| | 调试基座（`make base-ios-device`） | 测试包（`make ios-tester`） | 正式包（`NUWAX_IOS_FORMAL=1`） |
|---|---|---|---|
| 宿主工程，`NuwaxApp.xcworkspace` | `out/ios-host/` | `out/ios-host-tester/` | `out/ios-host-production/` |
| 安装包 | `out/ios-packages/iOS_debug-<时间>.ipa`，并复制到 `unpackage/debug/iOS_debug.ipa` | `out/ios-packages/Nuwax-iOS-Test-<时间>.ipa` | `out/ios-packages/Nuwax-iOS-AppStore-<时间>.ipa` |

每种包在 `out/ios-packages/` 下另有一个 `-latest.ipa` 软链指向最新的一份。iOS 离线 SDK 默认下载到 `out/ios-sdk/`；已经设置 `UNIAPPX_SDK_ROOT` 时用它指向的目录。

测试包和正式包会自动编译、签名并嵌入 iOS 分享扩展。请将 `com.nuwax.app.share` 的描述文件放在 `local-signing/ios-app/`：测试包使用 `NuwaxShareDevelopment.mobileprovision`，正式包使用 `NuwaxShareDistribution.mobileprovision`；也可以通过 `NUWAX_IOS_SHARE_PROFILE` 指定路径。脚本还会查找 Xcode 已安装的匹配描述文件，并检查 App ID、App Group、有效期及签名模式。开发描述文件须包含目标设备；需要新增设备时，请在 Apple 开发者账号更新描述文件并重新下载。签名材料通过团队安全渠道获取，不要提交到仓库。测试包会在 HBuilderX 编译之前预检；明确设置 `NUWAX_IOS_SHARE_APPEX` 时使用指定的已签名扩展并验证版本和描述文件。

| 环境变量 | 作用 | 默认值 |
|---|---|---|
| `NUWAX_IOS_PUSH_PROVIDER` | 推送通道，`apns` 或 `unipush` | `package-ios.sh` 里是 `unipush`；绕过它直接调 `ios_push_config.py`（VoIP 设备测试包）时是 `apns` |
| `NUWAX_IOS_FULL_APP_HOST` | `package-ios.sh` 调 `prepare-ios.py` 之前设为 1，生成完整 App 的宿主。不设时生成 VoIP 设备测试宿主，调用方是 `scripts/voip-native/device/package-ios.sh`；它调 `prepare-ios.py` 之前会先清掉环境里残留的这个开关（含旧名）和 `NUWAX_IOS_QA_PROJECT` | 不设 |

这两个变量改名前分别叫 `NUWAX_IOS_VOIP_PUSH_PROVIDER`、`NUWAX_VOIP_BUSINESS_HOST`。旧名仍然可用，两个都设时以新名为准。

QA 变体标识仍然叫 `voip-business-qa`：`scripts/voip-native/prepare-business-qa.mjs` 把它写进 `nuwax-local-qa.json`，`prepare-ios.py` 再写进 Info.plist 的 `NuwaxBuildFlavor`。Android、鸿蒙的 VoIP 专用脚本也按这个值校验，要改得一起改。

## HBuilderX 手动选择证书

已有项目内 `.local-signing` 的同事执行一次 `pnpm signing:visible`，签名材料将迁到项目内可见的 `local-signing/`，原路径保留为兼容链接。HBuilderX 手动选择证书时直接进入项目下的 `local-signing/`。脚本不会覆盖已有目标目录，已有自定义签名路径保持不变；证书和密钥不得提交。
