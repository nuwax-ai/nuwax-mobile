# 本地脚本打包运行流程

> 本文回答一个问题：`make` 的本地打包是怎么跑起来的，哪些环节经过 HBuilderX。
>
> **整条链路只有「生成本地打包 App 资源」这一步经过 HBuilderX CLI。** 其余环节都是仓库脚本做加工，再由 Gradle（Android）或 Xcode 工具链（iOS）出安装包。`make android-tester`、`make ios-tester`、`make android-release`、`make base-ship` 会自己调这一步；`make base-android`、`make base-ios-device`、`make base-ios-simulator` 不调，要先 `make app-resource`。
>
> 依据是 `Makefile` 和 `scripts/` 的现状，当前分支使用 HBuilderX 5.34。各目标的操作步骤与前置条件见 [local-custom-base-maintenance.md](local-custom-base-maintenance.md)、[voip-android-qa-package.md](voip-android-qa-package.md)、[voip-ios-qa-package.md](voip-ios-qa-package.md)，本文不重复。

## 1. 一条命令里有三种角色

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 260}}}%%
flowchart TD
    classDef hx fill:#cce3fd,stroke:#257de0,stroke-width:2px,color:#191919
    classDef sh fill:#fde4d8,stroke:#f47230,color:#191919
    classDef nat fill:#ccf0e9,stroke:#00b894,color:#191919
    classDef io fill:#f2f2f2,stroke:#9c9c9c,color:#191919

    src["业务源码<br/>.uvue · .uts<br/>uni_modules · manifest.json"]:::io
    hx["① HBuilderX CLI<br/>cli publish app<br/>--type appResource<br/>由 HBuilderX 内置的 uni 编译器<br/>完成编译"]:::hx
    res["unpackage/resources/<br/>app-android · app-ios"]:::io
    prep["② 仓库脚本<br/>选同版本离线 SDK<br/>把资源装进原生宿主工程<br/>改包名、版本、签名<br/>图标、调试开关"]:::sh
    gr["③ 原生构建工具：Android<br/>./gradlew assembleDebug<br/>./gradlew assembleRelease"]:::nat
    xb["③ 原生构建工具：iOS<br/>xcodegen → pod install<br/>→ xcodebuild"]:::nat
    out["安装包<br/>APK · IPA"]:::io

    src --> hx
    hx --> res
    res --> prep
    prep --> gr
    prep --> xb
    gr --> out
    xb --> out
```

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 260}}}%%
flowchart LR
    classDef hx fill:#cce3fd,stroke:#257de0,stroke-width:2px,color:#191919
    classDef sh fill:#fde4d8,stroke:#f47230,color:#191919
    classDef nat fill:#ccf0e9,stroke:#00b894,color:#191919
    classDef io fill:#f2f2f2,stroke:#9c9c9c,color:#191919

    l1["HBuilderX CLI"]:::hx
    l2["仓库脚本"]:::sh
    l3["原生构建工具"]:::nat
    l4["输入、产物、判断"]:::io
    l1 ~~~ l2 ~~~ l3 ~~~ l4
```

HBuilderX CLI 相当于 HBuilderX 主程序的遥控器：主程序要先启动，Makefile 的说明还要求项目已导入；编译由它内置的 uni 编译器完成。CLI 只做一件事，把 `.uvue`、`.uts` 和 `uni_modules` 编译成「本地打包 App 资源」，写到 `unpackage/resources/app-android/` 和 `unpackage/resources/app-ios/`。

从这里往后 HBuilderX 不再参与。仓库脚本按资源的版本挑一份离线 SDK，把资源装进 SDK 自带的原生宿主工程，再调用 Gradle 或 xcodebuild 编出 APK、IPA。

## 2. 哪些 make 目标会调 HBuilderX CLI

| `make` 目标 | 入口脚本 | 调 CLI 导出资源 | 原生出包 | 产物 |
|---|---|---|---|---|
| `app-resource` | `scripts/hx-cli.sh` | 调，`publish app --type appResource`，iOS 和 Android 一起 | 不出包 | `unpackage/resources/app-android`、`app-ios` |
| `android-tester` | `scripts/packaging/android/build_tester_release_apk.sh` | 调，`publish app-android --type appResource`，只有 Android | `package_custom_base.sh` → `./gradlew :app:assembleRelease` | `unpackage/debug/android_release.apk`、`nuwa-zhuoda-release-<时间>.apk` |
| `android-release` | `scripts/packaging/android/build_store_release.sh` | 调，`publish app --platform APP --type appResource` | `./gradlew :app:assembleRelease`、`:app:bundleRelease` | `unpackage/release/nuwax-<版本>-<构建号>-release-<时间>.apk`、`.aab` |
| `ios-tester` | `scripts/packaging/ios/package-ios-tester.sh` | 调，`publish app-ios --type appResource`，只有 iOS | `package-ios.sh` → `xcodebuild` | `out/ios-packages/Nuwax-iOS-Test-<时间>.ipa` |
| `base-android` | `scripts/packaging/android/package_custom_base.sh` | 不调，要求资源已导出 | `./gradlew :app:assembleDebug` | `unpackage/debug/android_debug.apk` |
| `base-ios-device` | `scripts/packaging/ios/package-ios.sh` | 不调，要求资源已导出 | `xcodebuild` | `unpackage/debug/iOS_debug.ipa` |
| `base-ios-simulator` | `scripts/ios-esp/package_simulator_base.sh` | 不调，要求资源已导出 | `xcodebuild`，Release，x86_64 模拟器 | `unpackage/debug/Pandora_simulator_debug.app` |
| `base-all` | `scripts/package-custom-bases.sh` | 不调，依次跑上面三个 | 同上 | 上面三份 |
| `base-ship` | `scripts/ship-custom-bases.sh` | 调，`publish app --platform APP --type appResource` | 同 `base-all`，再上传 S3 | `unpackage/debug/` 三份，以及 S3 |
| `base-fetch`、`sdk-fetch` | `scripts/fetch-*-s3.sh` | 不调，只下载 | 不出包 | 下载好的基座、离线 SDK |

仓库里对 CLI 的调用，除了下面最后一行的 `run-hx-local-build.py`，都经过 `scripts/hx-cli.sh` 这层薄封装：

| CLI 子命令 | 谁在调 | 作用 |
|---|---|---|
| `publish app`、`publish app-android`、`publish app-ios`，带 `--type appResource` | `app-resource`、`android-tester`、`android-release`、`ios-tester`、`base-ship` | 导出本地打包 App 资源 |
| `launch app-android`、`launch app-ios` | `pnpm hx:android`、`hx:android:custom`、`hx:ios:sim`、`hx:ios:device` 等 | 编译并运行到设备或模拟器，不产生安装包 |
| `logcat app-*`、`devices list` | `pnpm hx:android:log`、`hx:ios:log`、`hx:devices`、`hx:ios:devices`、`hx:ios:simulators` | 看日志、列设备 |
| `publish web` | `pnpm publish:h5` | H5 发行，产物在 `unpackage/dist/build/web/` |
| `config get`、`config set` | 只有 `scripts/ios-tester/run-hx-local-build.py` | 直接调 CLI，不经过 `hx-cli.sh`：把 HBuilderX 编译器内存临时调到 8192，跑完还原。调用方只有 `scripts/ios-tester/build.sh`，本分支的 `make ios-tester` 不经过它 |

`hx-cli.sh` 和直接敲 `cli` 的区别是它在前后各补了一步。执行前，只要子命令是 `launch app-*`、`publish app`、`publish app-android`、`publish app-ios` 或 `pack app*`，就先用 HBuilderX 自带的 node 跑三个准备脚本：生成隐私协议、安装离线 H5 资源、生成音视频媒体页。执行成功后，再校验产物里的离线 H5 清单，缺文件按失败处理。

## 3. make android-tester：发给测试的 Android 完整包

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 260}}}%%
flowchart TD
    classDef hx fill:#cce3fd,stroke:#257de0,stroke-width:2px,color:#191919
    classDef sh fill:#fde4d8,stroke:#f47230,color:#191919
    classDef nat fill:#ccf0e9,stroke:#00b894,color:#191919
    classDef io fill:#f2f2f2,stroke:#9c9c9c,color:#191919

    A["make android-tester<br/>scripts/packaging/android/<br/>build_tester_release_apk.sh"]:::sh
    A --> B["0/4 预检<br/>HBuilderX CLI 可执行<br/>ANDROID_HOME 就绪，否则退出<br/>HBuilderX 进程未运行只提示<br/>JDK 17 自动探测"]:::sh
    B --> C{"SKIP_APP_RESOURCE=1 ?"}:::io
    C -->|是，复用已有资源| R
    C -->|否| D["1/4 scripts/hx-cli.sh<br/>先用 HBuilderX 自带的 node<br/>跑三个准备脚本<br/>隐私协议、离线 H5、媒体页"]:::sh
    D --> E["cli publish app-android<br/>--type appResource<br/>导出到 unpackage/resources/<br/>app-android"]:::hx
    E --> R["校验导出资源的离线 H5 清单<br/>把资源复制到临时目录<br/>把默认 API 地址改写为测试环境<br/>原始导出目录不动"]:::sh
    R --> G["默认 ENABLE_HX_DEBUG=0<br/>release 变体、release 签名<br/>转入 make base-android<br/>用的同一个脚本<br/>package_custom_base.sh"]:::sh
    G --> V["SDK 工作副本缺失或版本不符时<br/>先自动拉离线 SDK 并建好"]:::sh
    V --> J["2/4 同步资源<br/>注入全部 UTS 插件<br/>configure_app.py<br/>configure-android.py"]:::sh
    J --> K["./gradlew<br/>:app:assembleRelease<br/>页面 Kotlin 和原生依赖<br/>一起编进 dex"]:::nat
    K --> L["unpackage/debug/<br/>android_release.apk"]:::io
    L --> M["3/4 另存交付文件<br/>4/4 打印验收摘要<br/>包名、体积、安装说明"]:::sh
```

- 测试包和调试基座共用 `package_custom_base.sh`，区别只在环境变量。tester 默认 `ENABLE_HX_DEBUG=0`、`ANDROID_BUILD_TYPE=release`、`ANDROID_SIGNING_MODE=release`，所以包里没有 HBuilderX 调试通道，装上后独立运行；它与正式包同包名、同签名证书。这三个值可以用环境变量覆盖，覆盖后就不是独立运行包了。Makefile 里这条目标的注释还写着「非上架证书」，是旧说法。
- 预检只对两件事硬性要求：HBuilderX CLI 可执行、`ANDROID_HOME` 有效。HBuilderX 进程没开只提示一句，JDK 17 是自动探测，这两项不满足要到后面才报错。
- 环境切换发生在导出之后。资源先被复制到临时目录，脚本再把 `uniappx/app-android/src/index.kt` 里的 `DEFAULT_API_BASE_URL` 改成测试地址，原始导出目录保持不动。
- tester 脚本只确认 APK 已生成并打印摘要。签名、包名、版本的验收只在 `make android-release` 里做。

## 4. make ios-tester：发给测试的 iOS 完整包

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 260}}}%%
flowchart TD
    classDef hx fill:#cce3fd,stroke:#257de0,stroke-width:2px,color:#191919
    classDef sh fill:#fde4d8,stroke:#f47230,color:#191919
    classDef nat fill:#ccf0e9,stroke:#00b894,color:#191919
    classDef io fill:#f2f2f2,stroke:#9c9c9c,color:#191919

    A["make ios-tester<br/>scripts/packaging/ios/<br/>package-ios-tester.sh"]:::sh
    A --> D["scripts/hx-cli.sh<br/>先用 HBuilderX 自带的 node<br/>跑三个准备脚本"]:::sh
    D --> E["cli publish app-ios<br/>--type appResource<br/>只导出 iOS 资源"]:::hx
    E --> F["校验离线 H5 清单，确认已生成<br/>unpackage/resources/app-ios/<br/>__UNI__8BF05E4/www/<br/>app-service.js"]:::sh
    F --> G["package-ios.sh<br/>NUWAX_IOS_STANDALONE=1<br/>读取签名配置<br/>Debug · Apple Development"]:::sh
    G --> H["首次运行先执行<br/>fetch-ios-sdk.sh<br/>从 DCloud 官方地址下载<br/>UniAppX-iOS@5.34 离线 SDK"]:::sh
    H --> I["prepare-ios.py<br/>以 SDK 自带的 Demo 工程为模板<br/>生成隔离宿主工程<br/>装入 www 资源<br/>每个 UTS 插件做成<br/>一个 framework target<br/>写 Info.plist 和 entitlements"]:::sh
    I --> J["prepare-ios.py 的最后两步<br/>xcodegen generate<br/>pod install<br/>得到 NuwaxApp.xcworkspace"]:::nat
    J --> K["xcodebuild build<br/>Debug · generic/platform=iOS<br/>手动签名"]:::nat
    K --> N["嵌入屏幕共享扩展并重签<br/>verify-ios-tester.py<br/>逐文件比对内置资源<br/>核对原生源码、验签"]:::sh
    N --> L["out/ios-packages/<br/>Nuwax-iOS-Test-时间.ipa<br/>附 .sha256"]:::io
    L --> M["安装需要另起命令<br/>scripts/packaging/ios/<br/>install-nuwax-ios.sh<br/>xcrun devicectl 安装<br/>并回读版本"]:::sh
```

- 前半段和 Android tester 一样：先用 HBuilderX CLI 导出资源，再用原生工具链出包。
- 环境策略和 Android 不同。iOS tester 不改写服务地址，包内资源就是当前项目按现状导出的结果，服务地址由当前分支代码和设备上保存的配置决定。
- `ipatype=2` 表示独立运行包，不链接 HBuilderX 的 DebugServe，安装后不需要 HBuilderX。构建配置是 Debug、证书是 Apple Development，所以只能装进描述文件登记过的设备。
- `prepare-ios.py` 只读取 SDK，宿主工程每次在 `out/ios-host-tester/` 下重新生成。
- `ios-tester` 只出包，不安装。安装另起一条命令：`bash scripts/packaging/ios/install-nuwax-ios.sh <CoreDevice 设备 ID> <IPA 路径>`，`scripts/ios-tester/` 下还有一份内容相同的拷贝。步骤见 [voip-ios-qa-package.md](voip-ios-qa-package.md)。

## 5. 调试基座与分发

下图只有顶上导出资源这一个蓝色节点：三个基座目标本身都不经过 HBuilderX CLI，只消费 `app-resource` 导出的资源。

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 260}}}%%
flowchart TD
    classDef hx fill:#cce3fd,stroke:#257de0,stroke-width:2px,color:#191919
    classDef sh fill:#fde4d8,stroke:#f47230,color:#191919
    classDef nat fill:#ccf0e9,stroke:#00b894,color:#191919
    classDef io fill:#f2f2f2,stroke:#9c9c9c,color:#191919

    AR["make app-resource<br/>scripts/hx-cli.sh<br/>publish app<br/>--type appResource"]:::hx
    RES["unpackage/resources/<br/>app-android · app-ios"]:::io
    AR --> RES

    BA["make base-android<br/>package_custom_base.sh"]:::sh
    BAg["./gradlew<br/>:app:assembleDebug"]:::nat
    BD["make base-ios-device<br/>package-ios.sh<br/>prepare-ios.py 生成宿主工程"]:::sh
    BDx["xcodegen、pod install<br/>xcodebuild"]:::nat
    BS["make base-ios-simulator<br/>scripts/ios-esp 旧一代脚本<br/>原地修改 SDK 自带的 Demo 工程"]:::sh
    BSx["xcodebuild<br/>Release · x86_64"]:::nat

    O1["unpackage/debug/<br/>android_debug.apk"]:::io
    O2["unpackage/debug/<br/>iOS_debug.ipa"]:::io
    O3["unpackage/debug/<br/>Pandora_simulator_debug.app"]:::io

    RES --> BA
    BA --> BAg --> O1
    RES --> BD
    BD --> BDx --> O2
    RES --> BS
    BS --> BSx --> O3
```

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 260}}}%%
flowchart TD
    classDef hx fill:#cce3fd,stroke:#257de0,stroke-width:2px,color:#191919
    classDef sh fill:#fde4d8,stroke:#f47230,color:#191919
    classDef io fill:#f2f2f2,stroke:#9c9c9c,color:#191919

    S["make base-ship<br/>scripts/ship-custom-bases.sh"]:::sh
    S --> S1["1/3 scripts/hx-cli.sh<br/>publish app --platform APP<br/>--type appResource"]:::hx
    S1 --> S2["2/3 package-custom-bases.sh<br/>TARGETS=all 时等于 base-all"]:::sh
    S2 --> S3["3/3 publish-custom-base-s3.sh<br/>上传 unpackage/debug<br/>并切换通道"]:::sh
    S3 --> S3B[("S3<br/>nuwax-packages/<br/>mobile-custom-bases")]:::io
    S3B --> F["make base-fetch<br/>scripts/<br/>fetch-custom-base-s3.sh<br/>按 custom-base.lock.json<br/>选版本，校验 SHA-256"]:::sh
    F --> F2["unpackage/debug/"]:::io
```

调试基座和测试包的区别在调试通道。基座带 HBuilderX 调试通道：Android 默认 `ENABLE_HX_DEBUG=1`，包里有 debug-server 和 `DCLOUD_DEBUG` 标记；iOS 是 `ipatype=1` 并链接 DebugServe。只改业务代码时复用基座，改原生插件才需要重打。

iOS 三种包的宿主工程都生成在仓库的 `out/` 下：调试基座 `out/ios-host/`、测试包 `out/ios-host-tester/`、正式包 `out/ios-host-production/`，编译中间产物在同名加 `-derived` 的目录里；IPA 都放进 `out/ios-packages/`。离线 SDK 默认下载到 `out/ios-sdk/`。

把基座跑起来同样走 CLI 的 `launch`，或在 HBuilderX 菜单里选「运行 → 使用自定义基座运行」：

```bash
pnpm hx:android:custom
pnpm hx:ios:device -- --playground custom --customType device --deviceId <序列号> --ipaPath "$PWD/unpackage/debug/iOS_debug.ipa"
```

`make base-ship` 是维护者用的三步流水线：导出资源、打三端基座、上传 S3。`make base-fetch` 让同事不用打包，直接下载校验过的基座；`make sdk-fetch` 同理，下载离线 SDK。

### 正式包

- `make android-release`（`build_store_release.sh`）的前置检查最严：正式签名证书、JDK 17、包名与版本号、生产 API 配置、Git 分支与工作区状态。导出资源后它会把默认地址改回生产环境，改的是 `unpackage/resources/app-android` 本身，不像 tester 那样用临时副本。接着必要时重新初始化工作副本，执行 `assembleRelease` 和 `bundleRelease`，最后用 `aapt`、`apksigner`、`jarsigner` 验收包名、版本、签名，并拒绝 debuggable 的包。
- iOS 正式包没有 make 目标，直接执行 `NUWAX_IOS_FORMAL=1 bash scripts/packaging/ios/package-ios.sh`。它不导出资源，要先 `make app-resource`。它和 tester 走同一个脚本，切到 Release 与 Apple Distribution，产物名是 `Nuwax-iOS-AppStore-<时间>.ipa`。
- 云打包不经过本地脚本。`make ios-cloud-release-prepare` 只为云打包准备并校验广播扩展的签名输入。

## 6. 导出资源里有什么，版本怎么对齐

两端导出物的形态不同，这是原生出包方式不同的直接原因：

| | Android，`app-android/` | iOS，`app-ios/` |
|---|---|---|
| 业务代码的形态 | `uniappx/app-android/src/**/*.kt`，页面和逻辑已编译成 Kotlin 源码 | `__UNI__8BF05E4/www/app-service.js` |
| 静态资源 | `__UNI__8BF05E4/www/` | `__UNI__8BF05E4/www/` |
| UTS 插件 | `uni_modules/*/utssdk/app-android/`，Kotlin 源码、`config.json`、`libs` | `uni_modules/*/utssdk/app-ios/`，Swift 源码、`config.json`，部分带 `Frameworks` |
| 进宿主工程的方式 | Kotlin 整目录替换进 `src/main/java`，每个插件做成一个 Gradle Library 模块，一起编进 dex | `www` 原样放进 `uni-app-x/apps/<appid>/`，每个插件做成一个 framework target |

所以无论哪一端，业务代码都打在安装包里面。改了业务代码，测试包要重新导出资源并重跑原生构建，不能靠替换包内文件更新。

### 云包与本地包的 SDK 对齐

`custom-base.lock.json` 的分支配置决定 `sdkVersion`，未列出的分支使用 `default`。升级时同步更新 HBuilderX、离线 SDK 和 `androidSdkBuilds` 中的 Android 构建号，重新导出。环境变量不能绕过版本检查。

- HBuilderX 图形界面和原 CLI 入口沿用需求分支的运行、基座与云打包流程。独立 Runner 导出资源时校验编译器锁，云包下载后用 `pnpm package:sdk` 校验实际运行库。
- 两端都核对资源的应用 ID 和 `uni-app-x.compilerVersion`。Android 还会读取离线 AAR 和成品中的 `assets/uni-app-x/version.json`，检查运行时版本、构建号及 `devVersion`。
- iOS 根据锁定版本下载 SDK，读取 SDK Demo 和成品主应用的 `Info.plist` 检查 `uniRuntimeVersion`。云端实际版本以下载的成品为准。

### 本地性能包

Android 单端可直接在独立 worktree 执行，使用 HBuilderX 自带编译器，资源和 Gradle 工程写进当前目录的 `out/perf-packages/work/`。不导入项目，不停止其他编译进程。签名可通过 `NUWAX_SIGNING_ENV` 指向本机已有配置，`UNIAPPX_ANDROID_SDK_ROOT` 可指向同版本的官方 SDK 原件，勿指向正在调试的 Gradle 工程。

iOS 和双端构建仍需在已导入 HBuilderX 的主工程执行，先准备签名、推送配置和分享扩展。它们会刷新 `unpackage/resources`，避开正在进行的调试和其他打包任务。临时 worktree 上这两种模式仅支持 `--plan`。

```sh
pnpm perf:package both --plan
pnpm perf:package both                 # 只导出一次，随后并行构建。内存紧张时加 --serial
pnpm perf:package android              # 可在独立 worktree 执行，无需打开 HBuilderX
pnpm perf:package ios                  # 只导出和构建 iOS
pnpm package:sdk --compare "$CLOUD_APK" "$LOCAL_APK"
pnpm package:sdk --compare "$CLOUD_IPA" "$LOCAL_IPA"
pnpm perf:accept "$LOCAL_LOG" --baseline "$CLOUD_LOG"
```

- 每次独立输出到 `out/perf-packages/<本次目录>/`。`timings.json` 记录源码提交、SDK、导出和各端耗时、成功状态与总墙钟时间。比较冷、热构建时分开统计，双端并行耗时看 `totalSeconds`。
- Android 走正式签名 Release APK，检查默认生产接口，复用独立 Gradle 工程。5.34 性能包排除示例自带的七牛直播组件、Compose UI 依赖、未使用的广告 SDK、人脸识别配套库和一键认证示例，保留 Canvas、Media3 与业务支付模块。导出的 Kotlin 如开始引用这些已裁剪模块，构建会中止，需先核对依赖。iOS 用独立 Release 宿主与 Apple Development 签名，设备须在开发描述文件内。两者都不会安装、上传或替换调试基座。先在目标系统验证冷启动，尤其注意 iOS 27 的 Release 启动风险。
- 5.34 独立性能宿主按 1.5.0 (150) 云包设置 `targetSdk 32`、`largeHeap=true`、`extractNativeLibs=true`（原生库压缩后安装解压），保持 `compileSdk` 不变。仅此本地对照 APK 将 `ExpiredTargetSdkVersion` 降为警告，不能用于上架。普通发行包和基座保留原配置。更换云包后先用下方命令复核。
- Android 5.34 性能包使用云包同版的 ML Kit 扫码 17.3.0 和卓信 ID 个推渠道 3.3.7.58976。`--compare` 从 `aapt2` 读取宿主配置，逐个比较同路径原生库的 SHA-256，输出一致数量、内容变化及双方独有的库。Android arm64 核心库或 iOS arm64 框架 UUID 不一致会失败，其他差异供排查。只检查版本时可用 `pnpm package:sdk <APK/AAB/IPA> ...`。
- 三星对照要固定源码、手机、系统、账号、接口和会话，按[响应性能验收标准](performance-acceptance.md)采集切换、重进和滚动日志。逐项验证 targetSdk、largeHeap、原生依赖等差异。打包耗时和包体大小都不能证明运行流畅度。

### Gitea 手动打包

在私有仓库 `ci/nuwax-mobile` 打开「Actions → 移动端手动打包 → 运行工作流」，选择已同步、已审查的源码分支。工作流 `mobile.yml` 只接受手动触发。推送、创建 Tag 都不会触发构建。

**先同步代码。** `ci/nuwax-mobile` 不是镜像，源码远端上新推的提交不会自己过去。在仓库检出里运行：

```bash
python3 scripts/packaging/gitea_sync.py
```

脚本只读环境变量，缺的从 `scripts/local-gitea.env` 补（不进仓库，模板是 [`local-gitea.env.example`](../../scripts/local-gitea.env.example)）。它按地址特征认出各源远端并取分支头，各远端不一致时拒绝；再经打包机上的部署密钥，以 Gitea 分支当前的头为父节点造一个同步提交并普通推送，回读分支头和树哈希后打印下一个可用的 Build 号。只快进，不强推、不建分支。所选提交没有推送，或比 Gitea 上现有的代码旧时会停下。同步提交的信息是 `chore(sync): 同步 <分支> (<源提交>)`，`build.json` 里的提交对应的就是它。

| 变量 | 作用 |
|---|---|
| `NUWAX_GITEA_SOURCES` | 各源远端的地址特征，空格分隔；它们的分支头必须一致 |
| `NUWAX_GITEA_BRANCH` | 默认同步的分支，`--branch` 可换 |
| `NUWAX_GITEA_HOST`、`NUWAX_GITEA_SERVE` | 打包机的 ssh 目标，和同步脚本在打包机上的启动包装路径 |
| `NUWAX_GITEA_WEB` | 「移动端手动打包」的网页地址，用来提示下一步 |

首次使用先加 `--install`，把打包机一端装到 `NUWAX_GITEA_SERVE`，这需要打包机的 `ssh` 权限。打包机的配置放启动包装同目录的 `gitea-sync.env`：`NUWAX_GITEA_URL`（没有时用流水线的 `CI_TAG_URL`）和带 Tag 部署密钥的 `GIT_SSH_COMMAND`。本机脚本更新后重跑 `--install`，两端版本不一致时同步会先停下。`--dry-run` 走到试推为止；`--commit` 指定较早的提交，比 Gitea 现有代码旧时要加 `--allow-diverged`。

| 输入 | 用法 |
|---|---|
| 平台 | `android` 出 APK，`ios` 出真机 IPA，`harmony` 出指定设备 HAP |
| 打包类型 | `release` 为独立运行的验包，`base` 为 HBuilderX 调试基座，`appstore` 仅用于 iOS 分发签名，`select` 仅指定已归档的鸿蒙版本 |
| 证书 | `auto` 按平台和用途选择 `android-release`、`ios-development`、`ios-distribution` 或 `harmony-internaltesting`。仅 Android 基座可另选 `android-debug`，签名不同无法覆盖安装 |
| 版本号与 Build 号 | 分别填 `1.5.0` 与 `150`，成功后登记 `v1.5.0+150`。Build 是正整数，同版本重打换新 Build，同步脚本会打印下一个可用值 |

**等上一项完成再触发下一项。** 当前 Gitea 1.23.8 会取消同分支、同工作流中未完成的手动任务。即使平台、类型、Build 不同也要依次触发，已上传成功的文件不受影响。

同一份 Gitea 提交可以共用一个 Tag，分别打各端支持的包。Tag 指向不同提交或同一产物已经归档时会中止。要补打同一批次的其他包，先确认选中分支仍指向该提交。工作流按指定版本临时生成应用资源，不回写源码。

在「发行版 / Releases」打开对应 Tag，点击 **APK 直接下载** 或 **IPA 直接下载**。附件沿用产物文件名，带版本号和 Build 号，形如 `nuwax-v1.5.0+153-android-release.apk`：验包为 `…-android-release.apk` 和 `…-ios-release.ipa`，基座为 `…-android-base.apk`、`…-android-base-debug-key.apk` 或 `…-ios-base.ipa`。Build 157 及之前的附件仍是固定名（`APK.apk`、`IPA.ipa` 等）。iOS 验包和基座使用开发签名，限描述文件内的真机使用。同名附件不覆盖。

**上架包**单独选择 `ios`、`appstore` 和 `auto`。按 [Apple 的 SDK 最低要求](https://developer.apple.com/support/upcoming-requirements/requirement-20260428a)，Runner 会校验 Xcode 和 iOS SDK 均至少为 26。分发环境使用独立的 `ios/distribution/`，需准备私有钥匙串、`distribution.cer`、`local-secrets.env`、主应用和三个扩展的分发描述文件、匹配的广播扩展。校验主应用和各扩展的证书、App ID 与调试权限，要求主应用使用生产推送。输出 `…-ios-appstore.ipa`，不会调用 App Store Connect。

Actions 同时保留 ZIP，解压后执行 `shasum -a 256 -c SHA256SUMS`。用 `build.json` 核对源码树、提交、分支、SDK、证书指纹和耗时。上传成功后，部署密钥登记 Tag，受限发布账号通过仓外 `keys/release-token` 向本仓库的 Release 添加包。若仅附件同步失败，在打包机加载对应平台的 `environment.sh`，在 `source/` 执行 `python3 scripts/packaging/release.py "$NUWAX_CI_HOME/artifacts/<Tag>/<产物目录>"`，从已核验归档补传。不会自动安装、上架或向其他仓库发布附件。Release 说明里的下载和构建记录链接使用 `NUWAX_GITEA_PUBLIC_URL`（在打包机 `environment.sh` 配置为对用户可达的 Gitea 实例基地址，如 `http://192.168.1.24:3301`，脚本自动拼接仓库路径）；未配置时沿用 Gitea API 返回的 `html_url`，因此 Gitea 的 `ROOT_URL` 与实际入口不一致时不会出现在新生成的说明里。

专用 macOS Runner 使用标签 `nuwax-mobile-macos`，并发数为 1。`~/nuwax-mobile-ci/environment.sh` 按平台选择 `android/`、`ios/` 或 `harmony/`。各端都要准备分支锁定版本的 HX 编译器和离线 SDK。Android 需要 JDK 17 和 Android SDK，iOS 需要完整 Xcode、iOS 平台、XcodeGen、CocoaPods 和临时解锁专用开发钥匙串的 `with-identity.sh`。各平台的 `source/` 会被清理，勿在其中开发。签名仅放仓外 `signing/`，日志在 `logs/build-<run_id>.log`，归档在 `artifacts/<Tag>/`。有签名权限的宿主只接受可信代码。

#### 鸿蒙指定设备发布和选版

在「移动端手动打包」选 `harmony`，证书保持 `auto`。保持运行分支为最新的可信打包分支，版本号和 Build 分开填。两步分别运行。

1. 选 `release`，例如填写 `1.5.0` 和 `153`。成功后在 `v1.5.0+153` 的 Release 下载 `nuwax-v1.5.0+153-harmony-release.hap`，Actions 另存校验清单和构建记录。新包不会改变当前分发目标。
2. 选 `select`，填要分发的已有版本号和 Build。允许选择较早提交打出的版本。任务校验 Tag、签名、有效期、当前指定设备 Profile、原生版本、资源版本及 Release 下载内容与归档的 SHA-256。通过后原子替换构建机 `~/nuwax-mobile-ci/harmony/distribution/current.json`，失败保留原选择。日志输出目标版本、来源提交和摘要。选版不构建、不创建 Tag、不改动 Release。

**启用固定下载页**

首次启用需准备可用的 HTTPS 入口。源站只监听构建机本机的 `127.0.0.1:18753`。例如给 `https://download.example.com/harmony/` 配置受信任证书和以下反向代理。代理在其他机器时，用内网隧道转发至构建机回环端口。请勿将 Gitea、构建机主目录或整个 `distribution/` 暴露出去。

```nginx
location /harmony/ {
    proxy_pass http://127.0.0.1:18753/harmony/;
    proxy_cache off;
    proxy_set_header Range $http_range;
    proxy_set_header If-Range $http_if_range;
}
```

1. 在私有仓库的「设置 → Actions → 变量」新增 `HARMONY_DOWNLOAD_URL`，填完整基地址，如 `https://download.example.com/harmony/`。仅接受标准 HTTPS 域名，路径可选，支持字母、数字、下划线和连字符。自定义路径也要转到源站的 `/harmony/`。手机和构建机都要能访问该地址。保留 HEAD、Range 和 no-store 响应头，不加登录、重定向或改写响应内容。持链接者能下载 HAP，仅登记设备可安装。
2. 在默认打包分支重新运行 `harmony / select / auto`，填写已有版本号及 Build。无需重打。流水线从已验签的 HAP 读取应用和 SDK 信息，用同一发布密钥生成并复验清单，生成和回读二维码，切换站点后从源站和 HTTPS 地址回读所有文件、完整 HAP 摘要和分片。探测失败会恢复原站和原选择。
3. 从成功日志复制 `index.html` 的地址或 `qr.png`。只要基地址不变，后续选版继续使用这两个链接。用户用华为浏览器打开页面并确认安装。换域名后先更新变量、重新选版，再分发新二维码。

没有配置变量时，首次选版仅在 `~/nuwax-mobile-ci/harmony/distribution/current.json` 保存目标。已有在线版本时缺失变量会中止选版，防止记录和网页不一致。公开的 `current.json` 只含版本、Build 和摘要。切换时正在下载旧包的设备可能需要刷新页面重试。覆盖更新需保持包名和签名一致、递增 Build，重新选择旧版本不会让手机降级。

**构建机准备**

- 在鸿蒙构建目录的 `manifest-tool/` 放置华为 `manifest-sign-tool-1.0.0.jar` 和配套 `lib/`。安装 macOS Command Line Tools，确保有 clang、系统 Apache 和 DevEco JBR。切换到 Runner 的登录用户，加载鸿蒙环境后，在可信的打包分支 checkout 运行一次 `bash scripts/packaging/harmony/install-origin.sh`。该命令安装用户级 LaunchAgent，需保持该用户会话在线。源站只读 `distribution/www/`，未发布时返回 404。错误日志在 `distribution/httpd-error.log`，停止命令为 `launchctl bootout "gui/$(id -u)/com.nuwax.harmony-download"`。
- 在 `environment.sh` 添加 `harmony` 分支。独立目录 `NUWAX_CI_HOME=~/nuwax-mobile-ci/harmony`，设置 `HX_APP_ROOT`、`DEVECO_HOME`、`DEVECO_SDK_HOME`、`OHOS_SDK_HOME`、`JAVA_HOME`、`NUWAX_HARMONY_RTC_LIBRARY` 和小写无冒号的发布证书指纹 `CI_RELEASE_CERT_SHA256`。准备与锁文件一致的 RTC、HBuilderX 编译器及鸿蒙插件、DevEco 的 Hvigor、ohpm、JBR、SDK 和 pnpm。
- 仅向仓外私有 `signing/` 配置 `local-signing/harmony-app/` 中的 `nuwax-signing-harmony.cer`、`nuwax-signing-harmony.p12`、`nuwax-signing-harmonyInternalTesting.p7b` 和 `material/`，不使用调试或商店 Profile。更新设备清单后需要重新打包，旧 Profile 的归档无法再次选中。
- `host/` 取自同版本 HBuilderX 生成并完成 ohpm 安装的本项目鸿蒙原生工程。保留依赖相对链接，去掉构建缓存和应用 `www/`。根 `uni_modules/` 仅保留各插件的 `oh-package.json5`、`oh-package-lock.json5` 和 `oh_modules/` 相对依赖链接，根 `build-profile.json5` 转为 JSON 并清空 `app.signingConfigs`。核对原生配置、图标和插件后，在对应干净源码中执行 `PYTHONPATH=scripts/packaging python3 -c 'import harmony_ci as h; print(h.host_inputs())' > "$NUWAX_CI_HOME/host-inputs"`。变更原生输入、插件清单或升级 SDK 时重新生成宿主。任务每次重新导出应用资源和 UTS，临时工程签名，不向仓库写入凭据。

## 7. 容易混淆的地方

1. **`make base-*` 不会自己导出资源。** 三个基座目标只消费 `unpackage/resources` 里已有的资源：Android 一开头就检查 `manifest.json`，iOS 在读完签名配置之后检查。资源不存在就报错退出，不会替你调 CLI。tester、release、base-ship 自带导出。
2. **`SKIP_APP_RESOURCE=1` 复用的是上一次导出的资源。** 资源是否对应当前代码由使用者保证。
3. **两端 tester 的环境策略不同。** Android 把默认服务地址改写为测试地址；iOS 不改。`package-ios.sh` 里那些 `NUWAX_IOS_QA_PROJECT` 分支属于另一套做法：把源码复制到 `out/` 再改地址。仓库里没有入口会打开它，`make ios-tester` 还会先把这个变量 `unset`。
4. **`scripts/ios-tester/` 不是本分支 `make ios-tester` 的入口。** 它是 `feat-2026.11.24` 在缺少 iOS tester 打包脚本时的兜底实现，那条分支线上没有 `scripts/voip-native/`。它用 XcodeGen 另建 `NuwaxIOSTester` 工程，产物在 `out/ios-tester/packages/`。本分支固定走 `scripts/packaging/ios/package-ios-tester.sh`，产物在 `out/ios-packages/`。
5. **iOS 有两代宿主工程生成方式。** 真机基座和 tester 用 `scripts/packaging/ios/prepare-ios.py`，在 `out/` 下新建隔离工程；模拟器基座用 `scripts/ios-esp/` 的旧脚本，直接修改 SDK 自带的 Demo 工程。真机包和模拟器包本来就是两个东西，不能混用。
6. **有两个脚本已经不在入口上。** `scripts/packaging/android/build_device_base.sh`（出包并 adb 安装的早期版本）和 `scripts/ios-esp/package_device_base.sh`（旧一代真机基座）没有被 Makefile 或 `package.json` 引用。
7. **`pnpm uni:build` 不经过 CLI，也不出安装包。** `scripts/run-uni-build.sh` 直接用 HBuilderX 自带的 node 启动内置的 vite 编译器，只做编译检查，日志在 `/tmp/uni-app-build.log`。脚本开头和结尾都会执行 `pkill -f "uni.js -p app"`，HBuilderX 正在运行调试时不要跑它。
8. **离线 SDK 分两处放。** Android 和 iOS 模拟器用的 SDK 在仓外，每个分支、每个 checkout 有自己的根目录，路径是 `nuwax-mobile-offline-sdk/projects/<分支>-<哈希>/<版本>/`。首次运行按需下载：Android 的 5.34 先从 S3 拉取；SDK 未解压时由 `setup_sdk.sh` 解压归档，没有归档就从 DCloud 官方地址下载。iOS 真机基座和 tester 不用这份，`fetch-ios-sdk.sh` 把 5.34 SDK 下载到仓库的 `out/ios-sdk/`。
9. **打完整 App 的本地打包脚本在 `scripts/packaging/` 下，和 VoIP 专用脚本是两拨。** `make ios-tester` 和 `make base-ios-device` 用的 `package-ios.sh`、`prepare-ios.py` 会把 `uni_modules` 下所有 iOS 插件都做成 framework 打进去；索引见 [scripts/packaging/README.md](../../scripts/packaging/README.md)。`scripts/voip-native/` 里只剩 VoIP、会议专用的脚本，外加 Android 打包会调用的宿主配置钩子。iOS 的产物目录是 `out/ios-host*`、`out/ios-packages/` 和 `out/ios-sdk/`，宿主工程名是 `NuwaxApp`，两个环境变量是 `NUWAX_IOS_FULL_APP_HOST` 和 `NUWAX_IOS_PUSH_PROVIDER`；改名前的 `NUWAX_VOIP_BUSINESS_HOST`、`NUWAX_IOS_VOIP_PUSH_PROVIDER` 仍然可用。
10. **iOS 真机宿主踩过两个启动崩溃，修复都在 `prepare-ios.py` 里。** ① xcodegen 不会套用 Xcode 工程模板的 `@rpath`，模块 framework 的安装名会变成 `/Library/Frameworks/<name>.framework/<name>`，真机 dyld 找不到模块直接崩（signal 6）；现在给模块 target 设了 `DYLIB_INSTALL_NAME_BASE=@rpath`。② SDK 示例 `main.m` 把 `NSStringFromClass(...)` 放在 `@autoreleasepool` 内、`UIApplicationMain` 放在 pool 外，iOS 27 上字符串已释放，`UIApplicationMain` retain 时 SIGSEGV（zombie 日志：`-[CFString retain]: message sent to deallocated instance`）；现在由脚本重写 `main.m`，把调用放进同一个 pool。另外 KSCrash（DCloudUTSExtAPI 的弱依赖崩溃上报库）不再随本地宿主嵌入，与官方基座一致。

## 8. 开关速查

| 开关 | 作用 | 默认值 |
|---|---|---|
| `SKIP_APP_RESOURCE=1` | 跳过 CLI 导出，复用已有资源；用于 `android-tester`、`android-release`、`base-ship`，`ios-tester` 不支持 | 关 |
| `SKIP_DELIVER_COPY=1`、`DELIVER_NAME` | `android-tester` 是否另存交付文件，以及文件名 | 另存为 `nuwa-zhuoda-release-<时间>.apk` |
| `ENABLE_HX_DEBUG` | Android 是否带 HBuilderX 调试通道 | 基座默认 1；tester 默认 0，release 固定 0 |
| `ANDROID_BUILD_TYPE` | Android 变体，`debug` 或 `release` | 基座默认 debug；tester 默认 release，release 固定 release |
| `ANDROID_SIGNING_MODE` | Android 签名，`release` 用正式证书 | 三条链都默认 release；tester 可覆盖，release 固定 release |
| `NUWAX_ENABLE_R8=1` | Android 开启 R8 裁剪，风险高，需真机全量回归 | 关 |
| `NUWAX_ANDROID_TRUST_USER_CA` | Android 网络安全配置是否信任用户安装的 CA（抓包）；`auto` 仅 debuggable 包信任，`1` Release 变体也信任，`0` 只信系统 CA 并校验产物 | 基座 auto；tester 默认 1；release 固定 0 |
| `NUWAX_IOS_STANDALONE=1` | iOS 出独立运行包，`ipatype=2`，无 DebugServe | `ios-tester` 固定 1 |
| `NUWAX_IOS_FORMAL=1` | iOS 出 App Store 正式包 | 关，没有 make 目标 |
| `NUWAX_IOS_PUSH_PROVIDER` | iOS 推送通道，`apns` 或 `unipush`；旧名 `NUWAX_IOS_VOIP_PUSH_PROVIDER` 仍可用 | `package-ios.sh` 里是 `unipush`，直接调 `ios_push_config.py` 时是 `apns` |
| `NUWAX_IOS_HX_DEV_NATIVE=1` | iOS 调试基座改用 HBuilderX 开发编译产物做宿主，见 [voip-business-integration.md](voip-business-integration.md) | 关 |
| `TARGETS=android,ios-device,ios-simulator` | `base-all`、`base-ship` 只打部分平台 | all |
| `SKIP_PUBLISH=1`、`NUWAX_BASE_VERSION` | `base-ship` 是否上传 S3，以及基座版本 | 未命中分支映射时必须显式给版本 |
| `STRICT_RELEASE_GIT=1`、`ANDROID_RELEASE_FORMATS` | `android-release` 是否强制生产分支与干净工作区，产出 apk、aab 或两者 | 只警告；`apk,aab` |
