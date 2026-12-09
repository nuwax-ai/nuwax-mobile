# 本地打包脚本

这里放打**完整 App** 的通用本地打包脚本，不绑定任何业务功能。整条链路怎么跑、哪些环节经过 HBuilderX，见 [local-packaging-flow.md](../../docs/engineering/local-packaging-flow.md)。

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
  - `register-ios-host-cache.mjs`：`NUWAX_IOS_HX_DEV_NATIVE=1` 流程里登记原生宿主缓存。
  - `install-nuwax-ios.sh`：用 devicectl 安装并回读版本。

## 相关脚本还在别处

- `scripts/local-base-env.sh`：统一的 `NUWAX_*` 环境变量。`android/` 下用到这些变量的 shell 脚本都 source 它（测试包、正式包两条流水线经 `package_custom_base.sh`、`setup_sdk.sh` 间接用到）；Python 脚本通过 `scripts/local_base_paths.py` 取同一套默认值。
- `scripts/hx-cli.sh`：HBuilderX CLI 的薄封装，`make app-resource` 用它导出本地打包 App 资源。
- `scripts/package-custom-bases.sh`、`scripts/ship-custom-bases.sh`：`make base-all` 和 `make base-ship`。
- `scripts/ios-esp/`：iOS 模拟器基座（`make base-ios-simulator`）和旧一代真机基座链路。
- `scripts/ios-broadcast/`：会议屏幕共享扩展的签名准备与验包，`make ios-cloud-release-prepare`。
- `scripts/voip-native/`：VoIP、会议专用脚本。其中 `device/configure-android.py`、`device/configure_unipush.py`、`device/android_resources.py` 是 Android 打包每次都会调用的宿主配置钩子，由 VoIP 功能维护。

## 名字还没改的地方

iOS 的产物目录（`out/voip-business-*`）、宿主工程名 `VoipBusiness` 和两个环境变量（`NUWAX_VOIP_BUSINESS_HOST`、`NUWAX_IOS_VOIP_PUSH_PROVIDER`）还带着历史叫法。它们打的是完整 App，和 VoIP 无关，改名另行处理。
