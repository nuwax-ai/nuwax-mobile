# 本地离线自定义基座 · 维护规范

> 目标：用**可重建**方式维护 iOS / Android（及未来鸿蒙）自定义调试基座，避免云打包费用，并与业务仓解耦。  
> 总览：[esp-provisioning-local-base.md](./esp-provisioning-local-base.md)

## 1. 两仓分工

| 项目 | 路径 | 进 Git？ | 职责 |
|------|------|----------|------|
| 业务仓 | `nuwax-mobile` | ✅ | 插件、脚本、文档、契约、`Makefile` |
| 离线 SDK 仓（本机） | `nuwax-mobile-offline-sdk` | ❌（建议不进业务仓） | 官方 SDK + 可重建工作副本 + zip 归档 |

## 2. 四层模型

| 层 | 位置 | 说明 |
|----|------|------|
| 业务仓 | `nuwax-mobile` | 源码真相 |
| 官方 SDK | `$NUWAX_OFFLINE_SDK_HOME/sdk/{ios,android,harmony}/<ver>/` | 只读解压包，跟 HX 同版本 |
| 工作副本 | `$NUWAX_OFFLINE_SDK_HOME/work/{ios,android,harmony}/` | 可删可重建；禁止当源码仓 |
| 基座产物 | `nuwax-mobile/unpackage/debug/` | gitignore（仅 README 入库）；**S3 分发**见 [custom-base-distribution-s3.md](./custom-base-distribution-s3.md) |

```text
nuwax-mobile/                          # Git
├── docs/engineering/local-custom-base-maintenance.md
├── scripts/local-base-env.sh
├── scripts/packaging/{android,ios}/        # 调试基座、测试包、正式包
├── scripts/{ios,harmony}-esp/              # 模拟器基座、ESP 配网链路
└── Makefile

nuwax-mobile-offline-sdk/              # 本机统一入口
├── README.md
├── sdk/ios/<版本>/…  sdk/android/<版本>/…
├── work/ios/  work/android/  work/harmony/
└── archives/*.zip
```

历史路径（`UniAppX-*-5.15`、`nuwax-*-esp`）通过软链指向本目录，可逐步废弃。

## 3. 环境变量

本地打包脚本使用 PATH 中的 `python3`，兼容 Python 3.9.6，仅使用标准库。可运行 `python3 --version` 确认当前解释器。

统一入口：`source scripts/local-base-env.sh`。

| 变量 | 默认 | 含义 |
|------|------|------|
| `NUWAX_OFFLINE_SDK_HOME` | `…/nuwax-mobile-offline-sdk` | 离线目录根 |
| `NUWAX_SDK_ROOT` | `$HOME/…/sdk` | 官方 SDK |
| `NUWAX_LOCAL_BASE_ROOT` | `$HOME/…/work` | 工作副本 |
| `NUWAX_HX_VERSION` | `custom-base.lock.json` 当前分支的 `sdkVersion`，当前 `5.34` | 与 HBuilderX 同版本；显式 export 可覆盖 |
| `NUWAX_MAIN_ROOT` | 业务仓根 | 同步 `unpackage/debug` |

兼容旧名：`UNIAPPX_SDK_ROOT`、`IOS_ESP_BUILD_ROOT`、`ANDROID_ESP_WORK` 等仍可覆盖。

## 3. 日常命令

### 3.1 维护者一键（推荐）

`base-ship` = 生成本地打包 App 资源 → 打三端基座 → 上传 S3：

```bash
cd <本仓根目录>  # nuwax-mobile
# 需先打开 HBuilderX，且项目已导入；发 S3 需 NUWAX_S3_* 或 ~/.aws
NUWAX_HX_VERSION=5.34 NUWAX_BASE_VERSION=2.1.0 NUWAX_BASE_NO_PROMOTE=1 make base-ship
# 也可将 make base-ship 换成 pnpm base:ship
```

| 开关 | 含义 |
|------|------|
| `SKIP_APP_RESOURCE=1` | 跳过 HX `publish app --type appResource`（资源已就绪时） |
| `SKIP_PUBLISH=1` | 跳过 S3，只本地出包 |
| `TARGETS=android` 等 | 只打部分平台（同 `package-custom-bases.sh`） |

实现：[`scripts/ship-custom-bases.sh`](../../scripts/ship-custom-bases.sh)。

### 3.2 仅出包（不上传）

先在 HBuilderX 生成本地打包 App 资源，或执行 `make app-resource`。`make android-tester` 自带资源导出。

```bash
make base-android          # → unpackage/debug/android_debug.apk
make android-tester        # → 发测试 Release：appResource + ENABLE_HX_DEBUG=0 + assembleRelease
make base-ios-device        # → unpackage/debug/iOS_debug.ipa
make base-ios-simulator    # → unpackage/debug/Pandora_simulator_debug.app
make base-all              # 三份一起打（不装设备、不上 S3）
```

| 文件 | 用途 |
|------|------|
| `android_debug.apk` | Android 真机 / 模拟器（同一包；默认含 HX `debug-server`，见 `ENABLE_HX_DEBUG`） |
| `android_release.apk` | `make android-tester` 生成的完整可安装测试 APK，使用团队 Android 签名 |
| `iOS_debug.ipa` | **iOS 真机** HX 自定义基座，含 VoIP 和其他原生插件。见 [iOS 本地调试与测试包](voip-ios-qa-package.md) |
| `Pandora_simulator_debug.app` | **iOS 模拟器**（官方命名；**Release + 默认 x86_64/Rosetta**，对齐 ExtAPI 仅有的 x86_64-sim；与真机包勿混用） |

一键出包（不含资源/S3）：`./scripts/package-custom-bases.sh`（`TARGETS=android,ios-device,ios-simulator`）。

Android 调试基座：`configure_app.py` 默认 `ENABLE_HX_DEBUG=1`（`app/libs/debug-server` + `DCLOUD_DEBUG`），否则 HX 控制台无 `console.log`。正式向 / 发测试包用 `ENABLE_HX_DEBUG=0`，并建议 `ANDROID_BUILD_TYPE=release`（`assembleRelease`，debuggable=false）。`configure_app.py` 会把官方示例的 LeakCanary 改为 `debugImplementation`，避免 Release 启动闪退。

Android 基座和测试 APK 共用标准打包入口。脚本根据 HBuilderX 导出资源选择同版本的离线 SDK，首次使用 5.34 时会自动从 S3 拉取。标准本地包读取应用级的 [`config/android/unipush-client.json`](../../config/android/unipush-client.json)，复用已发布 APK 中的个推、华为、荣耀、vivo、小米和 OPPO 客户端配置。签名及 DCloud 离线 AppKey 复用 `scripts/local-secrets.env` 或团队的 `nuwax-signing/local-secrets.env`。Android 测试包使用测试环境，调试基座在测试环境下同样启用 VoIP。

iOS 模拟器注意：官方 5.15 `DCloudUTSExtAPI` 无 arm64-simulator slice。Apple Silicon 上若出现「UTS-Storage / uni-getSystemInfo 模块不存在」，请用脚本默认的 `SIM_FORCE_X86_64=1` 重打，并安装/选用 **支持 Rosetta** 的 iOS Simulator runtime（见 DCloud 模拟器文档）。

## 4. S3 分发（同事免打包）

每次出新包使用独立基座 ID。同一 App 版本可对应多个基座。维护者按通道切换当前版本，同事也可固定基座 ID。

```bash
NUWAX_BASE_VERSION=2.1.0 NUWAX_BASE_NO_PROMOTE=1 make base-publish
make base-info
make base-fetch   # 按 App 版本系列匹配并下载
```

详见 [custom-base-distribution-s3.md](./custom-base-distribution-s3.md)。仅用自定义基座的同事不需要 iOS 开发证书。

## 5. 升级清单（换 HX / SDK）

1. 下载同版本官方 zip → `nuwax-mobile-offline-sdk/archives/`，解压到 `sdk/<platform>/<ver>/`。  
2. `export NUWAX_HX_VERSION=<新版本>`。  
3. 删 `work/<platform>/` 或 `FORCE_BOOTSTRAP=1` 后重建。  
4. 跑通 `make base-ios` / `base-android` 并验收。  
5. 更新平台文档版本表。

## 6. 禁止项

- 禁止把 `sdk/`、`work/` 提交进 `nuwax-mobile`。  
- 禁止手改 `sdk/` 当补丁源；补丁写进业务仓 `scripts/`。  
- 禁止只改 `work/` 里的插件拷贝而不改 `uni_modules/`。  
- iOS 须匹配 `DCloudUniappRuntime` 的 Xcode/Swift 版本。

## 7. 脏工程自愈

```bash
rm -rf "$NUWAX_OFFLINE_SDK_HOME/work/android"
FORCE_BOOTSTRAP=1 ./scripts/packaging/android/official/setup_sdk.sh
make base-android

rm -rf "$NUWAX_OFFLINE_SDK_HOME/work/ios"
# 再按 iOS 文档跑 A→D
```

## 8. 鸿蒙预留

`sdk/harmony/`、`work/harmony/`、`scripts/harmony-esp/`、`docs/engineering/harmony-esp-provisioning-local-base.md` 已占位；官方 SDK 就绪后按 Android/iOS 同构补齐。
