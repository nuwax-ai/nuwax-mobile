# Android 本地打包脚本

本地打包脚本的总览和 iOS 部分见 [../README.md](../README.md)。

配合 [docs/engineering/android-esp-provisioning-local-base.md](../../../docs/engineering/android-esp-provisioning-local-base.md)  
维护规范：[docs/engineering/local-custom-base-maintenance.md](../../../docs/engineering/local-custom-base-maintenance.md)

## 脚本

| 脚本 | 阶段 | 作用 |
|------|------|------|
| `../../local-base-env.sh` | * | 统一 `NUWAX_*` / 兼容旧变量 |
| `official/setup_sdk.sh` | A | 下载/校验 SDK，同步工作副本 + gradle-wrapper + local.properties |
| `ensure_env.sh` | * | JAVA_HOME / ANDROID_HOME |
| `configure_app.py` | A | 包名 / appid / AppKey / 精简示例与可选远程依赖；默认打入 HX `debug-server`（`ENABLE_HX_DEBUG`） |
| `inject_all_uts_modules.py` | B | 注入 HX 导出的全部 UTS 插件 |
| `sync_local_pack_resources.sh` | B | 同步 HX www + **整目录替换** kt + 注入插件 |
| `setup_as.sh` | C | 打开 Android Studio / 打印联调路径 |
| `build_device_base.sh` | D | `assembleDebug`/`assembleRelease` → `android_debug.apk` / `android_release.apk` |
| `build_store_release.sh` | Release | 生产资源 + 正式签名 → 应用市场 APK/AAB |

## 一键构建

```bash
cd <本仓根目录>  # nuwax-mobile
source scripts/local-base-env.sh
# 先 HX 生成本地打包 App 资源
make base-android
```

### 发给测试同学（推荐 · 流程化）

```bash
make android-tester
# 或：pnpm android:tester
# 跳过资源导出：SKIP_APP_RESOURCE=1 make android-tester
```

流水线脚本：[`build_tester_release_apk.sh`](./build_tester_release_apk.sh)  
步骤：环境预检 → appResource → 显式切换测试 API → Release 出包（`ENABLE_HX_DEBUG=0`）→ 复制 `nuwa-zhuoda-release-YYYYMMDD-HHMM.apk` → 验收摘要。

环境约定：`android:tester` 使用 `https://testagent.xspaceagi.com`；
`android:release` 使用 `https://agent.nuwax.com`。两条流水线都会在同步到原生宿主前
重写并校验 Android appResource，因此使用 `SKIP_APP_RESOURCE=1` 也不会串环境。

### 应用市场正式包

先复制 `scripts/local-secrets.env.example` 为 `scripts/local-secrets.env`，填写
`ANDROID_RELEASE_STORE_FILE`、`ANDROID_RELEASE_STORE_PASSWORD`、
`ANDROID_RELEASE_KEY_ALIAS`、`ANDROID_RELEASE_KEY_PASSWORD`，再执行：

```bash
pnpm android:release
# 默认同时生成 APK+AAB；只生成一种：
ANDROID_RELEASE_FORMATS=apk pnpm android:release
ANDROID_RELEASE_FORMATS=aab pnpm android:release
```

正式命令在非 `release/nuwa-zhuoda` 分支或脏工作区运行时会警告并继续，产物
只能用于验包；上线流水线应设置 `STRICT_RELEASE_GIT=1`，强制要求生产分支和
干净工作区。产物写到 `unpackage/release/`，脚本会拒绝测试接口、Debug 证书、
错误包名/版本以及 `debuggable` APK。

## 环境变量

优先使用 `scripts/local-base-env.sh`（`NUWAX_SDK_ROOT` / `NUWAX_LOCAL_BASE_ROOT` / `NUWAX_HX_VERSION`）。  
仍可用旧名覆盖：`UNIAPPX_ANDROID_SDK_ROOT`、`ANDROID_ESP_WORK`、`ANDROID_BUNDLE_ID`、`DCLOUD_APPKEY`。

| 变量 | 默认 | 说明 |
|------|------|------|
| `ANDROID_BUILD_TYPE` | `debug` | `debug` 联调基座；`release` 接近发行性能；两者默认使用同一正式签名。 |
| `ANDROID_SIGNING_MODE` | `release` | `release` 统一使用 `ANDROID_RELEASE_*` 证书；仅临时排障时可覆盖为 `debug`。 |
| `ENABLE_HX_DEBUG` | `1` | `0` 去掉 debug-server / DCLOUD_DEBUG |
| `NUWAX_ANDROID_TRUST_USER_CA` | `auto` | 网络安全配置信任哪些 CA。`auto`：只信系统 CA，debuggable 包（调试基座 / debug 变体）信任用户 CA；`1`：内测 Release 包也信任用户 CA，便于抓包（`android-tester` 默认）；`0`：只信系统 CA（`android-release` 固定，并校验产物） |

Debug 包保留 LeakCanary 内存泄漏检测，但构建脚本会关闭其名为 `Leaks` 的桌面图标与动态快捷方式。

注意：官方示例把 LeakCanary 写成 `implementation`，Release 会闪退（`LeakCanary in non-debuggable build`）。`configure_app.py` 会自动改成 `debugImplementation`。

## 抓包（Charles / ProxyPin）

App 的 HTTPS 请求默认只信系统 CA，抓包工具的中间人证书会被拒绝（表现为接口全部失败，抓包工具里一条请求都没有）。
要抓 HTTPS，需要一份信任用户 CA 的包：

| 包 | 是否信任用户 CA | 说明 |
|------|------|------|
| 本地调试基座 `make base-android` | 是 | debuggable，`<debug-overrides>` 生效 |
| 内测包 `make android-tester` | 是（默认） | Release 变体不是 debuggable，由 `NUWAX_ANDROID_TRUST_USER_CA=1` 显式打开；设 `0` 关闭 |
| 云打包的自定义调试基座 | 是 | 根 `AndroidManifest.xml` 引用 `nativeResources/android/res/xml/network_security_config.xml` |
| 正式包 `make android-release` / 云打包正式包 | 否 | 只信系统 CA；脚本会校验 APK 与 AAB，出现用户 CA 锚点即拒绝交付 |

使用步骤：把抓包工具的根证书装到手机的「用户」凭据（系统设置 → 加密与凭据 → 安装证书 → CA 证书），
手机 Wi-Fi 代理指向电脑上的抓包工具，再装上表中的包。

配置源是 `nativeResources/android/res/xml/network_security_config.xml`，云打包自动合并；离线打包由
`configure_app.py` 按开关改写后写进离线宿主。`cleartextTrafficPermitted` 必须保持 `true`，与基座的
`usesCleartextTraffic="true"` 一致，否则 App 打不开 `http://` 链接。单独验包：

```bash
python3 scripts/packaging/android/check_apk_network_security.py <apk|aab> --forbid-user-ca   # 正式包
python3 scripts/packaging/android/check_apk_network_security.py <apk> --expect-user-ca       # 内测包
```

## 注意

位置选点需要粗略和精确定位权限。云打包和离线打包完成后，必须检查**实际交付的 APK**，不能仅凭源码清单或调试基座判断：

```bash
"$ANDROID_HOME/build-tools/<版本>/aapt" dump permissions <APK路径> | grep -E 'ACCESS_(FINE|COARSE)_LOCATION'
```

两项均须存在，且不能带 `maxSdkVersion`。例如精确定位带 `maxSdkVersion='30'` 时，Android 12 及以上无法授予精确定位。原生清单变更需要重新打包；旧 APK 不会自动修复。

- 官方 SDK zip 常缺 `gradle-wrapper.jar`，`ensure_env.sh` 会自动补齐。
- 个推 / 广告 AAR 等非配网必需依赖会在 `configure_app.py` 中排除。
- Debug 产物：`unpackage/debug/android_debug.apk` → HX「使用自定义基座运行」。
- Release 产物：`unpackage/debug/android_release.apk` → 发给测试安装（非上架证书）。
