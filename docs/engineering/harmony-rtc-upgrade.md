# 鸿蒙 RTC 原生库升级

## 为什么需要原生库

鸿蒙会议在前台由 ArkWeb/LiveKit 处理媒体；退到后台时，系统可能静音 Web 麦克风，App 需要原生音频采集、播放和 RTC 传输接力。语音通话也通过同一库读取远端参与者状态；鸿蒙后台屏幕共享还使用该库的采集与传输接口。源码在 `scripts/voip-native/harmony-voice-qa/transport/`，构建脚本使用 OpenHarmony Go 和 DevEco NDK 生成 arm64 动态库。

编译出的 `.so` 不是 UTS 或 ArkTS 源码，不会随普通 App 编译自动生成。仓库中的 `native-libs/harmony/arm64-v8a/libnuwax_harmony_rtc.so` 供同事直接打包；`harmony-rtc.lock.json` 将它的版本、哈希、字节数与原生源码指纹绑定。构建时有任何不匹配都停止，避免把新宿主和旧库混装。对象存储提供相同版本的备用下载。

## 什么时候需要重建

修改 `scripts/voip-native/harmony-voice-qa/build-library.sh`、`transport/` 下参与编译的 Go/C/C++/汇编源码、`go.mod` 或 `go.sum` 后需要重建和同步。新增加的同类源码自动加入指纹；仅修改其他 App 页面、ArkTS 宿主或文档时通常不需要重建。若 Go 构建输入新增嵌入资源、子目录或其他文件类型，维护者也必须先把它们加入 `rtc-integrity.mjs` 的指纹范围，再重建。修改工具链或编译依赖时也应重建并使用新版本。

## 升级步骤

这些命令不会自动提交、推送、发布到对象存储或证明真机能力。运行平台编译、真机或打包前，遵循项目授权规则。

1. 选择尚未使用的新版本，例如 `1.0.3`。检查本地工作区和两个远端，保留其他人的改动。确认构建所用的 OpenHarmony SIG Go 支持 `openharmony/arm64`，当前构建脚本记录的工具链提交为 `302a5306b6fad2f47196360b82561d1db1f954cf`；准备 DevEco NDK、CMake、Node.js 和 pnpm。必要时用 `NUWAX_OHOS_GO` 指向 Go 可执行文件。
2. 一条命令重编并同步库与锁：

   ```bash
   pnpm meeting:harmony:audio:refresh 1.0.3
   ```

   脚本先编译 `out/harmony-native-audio-rtc/development/` 下的候选库及 `.build.json`，确保编译前后源码指纹一致，再校验候选库及其清单，更新仓库 `.so` 和锁文件并重新检查。新版本号不能复用当前版本。默认不动旧版对象存储，不产生提交。可用 `NUWAX_HARMONY_RTC_BUILD_OUTPUT` 指定构建输出；不要将其指向仓库正式库文件。
3. 检查版本、源码和二进制一致性：

   ```bash
   pnpm meeting:harmony:audio:check
   git diff --stat
   git diff -- harmony-rtc.lock.json
   ```

   检查通过只说明文件和接口标记一致，不能代替设备功能验证。若只想生成候选库，运行 `pnpm meeting:harmony:audio:build`；确认候选及其 `.build.json` 后，可单独运行 `pnpm meeting:harmony:audio:sync 1.0.3` 和 `pnpm meeting:harmony:audio:check`。不要手动改源码指纹以绕过校验。
4. 按 [VoIP 开发手册](voip-development.md#鸿蒙会议后台原生音频)进行对应的真机验收，记录实际设备、包、场景与结果。至少覆盖前后台双向音频、静音、切换、重连、退会及麦克风/摄像头状态；涉及共享时验证后台共享和结束共享。长时、系统回收及锁屏要求见该手册。验收未完成要如实记录，不能宣称该版本已通过正式后台会议验收。
5. 需要兼容对象存储下载时，验收后上传锁定的仓库库并回读：

   ```bash
   pnpm meeting:harmony:audio:publish --version 1.0.3 --no-promote
   pnpm meeting:harmony:audio:fetch --version 1.0.3
   pnpm meeting:harmony:audio:check
   ```

   发布命令先校验仓库库、锁、指定库和版本一致，并拒绝覆盖已有版本目录；`--no-promote` 不改变 `latest.json`。已有版本或部分上传残留时应先调查，不要复用版本覆盖。版本存在性检查与上传不是跨进程原子操作，应避免多人同时发布同一版本。fetch 会替换 `out/harmony-native-audio-rtc/` 的缓存，不覆盖仓库库。需要检查下载库时，可将 `NUWAX_HARMONY_RTC_LIBRARY` 指向该下载路径并再次执行构建准备。
6. 运行项目要求的 `git diff --check`、国际化检查和相关 Vitest；提交 RTC 源码、仓库 `.so`、锁文件、必要的脚本与文档。按仓库分支规则 fetch 两端、合入双方新增提交，推送两端并回读 HEAD。勿提交 `out/`、签名材料或日志。

## 常见失败

- **源码与锁不一致**：先确认是否有原生源码改动，按上面的 refresh 重新生成；不要只改 `sourceSha256`。
- **库与锁不一致 / 字节数不符**：重新执行 refresh，或检查 `NUWAX_HARMONY_RTC_LIBRARY` 是否指向旧文件；不要用旧缓存覆盖仓库库。
- **构建清单不一致 / 编译期间源码变化**：保持源码稳定，重新执行 refresh。指定 `NUWAX_HARMONY_RTC_BUILD_OUTPUT` 时，候选库和相邻的 `.build.json` 必须来自同一次构建。
- **自动选中的本地调试库过期**：标准调试工程会回退仓库锁定库；显式指定的库校验失败时会报错，不会静默替换。
- **版本已存在**：选新版本，避免覆盖已经被同事锁定的文件；部分上传失败须先检查对象存储状态，再用新版本重试。

当前 1.0.2 已通过构建、完整性检查及 release 包安装；会议真机功能验收尚未完成，见交付记录。不要把安装成功当作音视频验收通过。
