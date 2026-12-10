# 桌搭 BLE 配网 · 本地离线自定义基座总览

双端（及未来鸿蒙）均按 [uni-app x 原生 SDK](https://doc.dcloud.net.cn/uni-app-x/native/) 做本地离线自定义基座，避免每次云打包。

| 平台 | 文档 | 脚本 |
|------|------|------|
| **维护规范** | [local-custom-base-maintenance.md](./local-custom-base-maintenance.md) | `scripts/local-base-env.sh` + 根目录 `Makefile` |
| **S3 分发** | [custom-base-distribution-s3.md](./custom-base-distribution-s3.md) | `make base-publish` / `make base-fetch` |
| iOS | [ios-esp-provisioning-local-base.md](./ios-esp-provisioning-local-base.md) | `scripts/ios-esp/`（模拟器基座、旧一代真机链路）；真机基座和测试包在 `scripts/packaging/ios/` |
| Android | [android-esp-provisioning-local-base.md](./android-esp-provisioning-local-base.md) | `scripts/packaging/android/` |
| 鸿蒙 | [harmony-esp-provisioning-local-base.md](./harmony-esp-provisioning-local-base.md) | `scripts/harmony-esp/`（预留） |

共性：

- appid `__UNI__8BF05E4`，包名 / bundle `com.nuwax.app`
- HX「生成本地打包 App 资源」→ 同步到离线宿主 → 打 debug 基座 → `unpackage/debug/`
- 插件：`uni_modules/nuwax-esp-provisioning`
- 云打包路径保留作兜底

快捷命令（**只出包、不装设备**）：

```bash
cd <本仓根目录>  # nuwax-mobile
make base-android          # android_debug.apk
make base-ios-device        # iOS_debug.ipa（真机）
make base-ios-simulator    # Pandora_simulator_debug.app（模拟器，与真机分离）
make base-all
NUWAX_BASE_VERSION=2.1.0 NUWAX_BASE_NO_PROMOTE=1 make base-publish
make base-fetch
```

`unpackage/debug/` 中 **iOS 真机与模拟器是两套包**，勿混用。S3 说明见 [custom-base-distribution-s3.md](./custom-base-distribution-s3.md)。

阅读顺序：本总览 → [维护规范](./local-custom-base-maintenance.md) → 对应平台方案文档 → 脚本 README。  
业务契约见 [esp32s3-ble-first-integration-handoff.md](../ble/esp32s3-ble-first-integration-handoff.md)。
