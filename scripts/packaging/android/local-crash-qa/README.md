# Android 本地崩溃验证包

## 三星联网验证包

在业务仓准备与当前版本匹配的离线 H5、VoIP 资源，然后生成独立 HBuilderX 工程。命令最后输出可导入的目录。目标目录须为仓库外的新目录。

```sh
pnpm offline-h5:prepare
node scripts/prepare-voip-media.mjs
python3 scripts/packaging/android/local-crash-qa/prepare-cloud-project.py ../Nuwax-Samsung-QA
```

在 HBuilderX 中导入生成的工程，选择「发行 → App-Android/iOS-云打包」，仅选 Android 普通发行 APK。核对测试 AppID `__UNI__D0EE411` 和独立包名 `com.nuwax.qa.samsungcrash`，使用该包的测试签名。云端若提示包名、证书或服务未绑定，应先核对测试应用的配置。后续更新沿用同一签名，保留设备上的崩溃记录。

验证包默认连接测试业务站点。采集器在 Android 主进程启动时安装，将未捕获的 Java/Kotlin 异常写入应用私有目录。日志包含异常时间、机型、应用版本、线程和堆栈。同一台设备保留最近 20 条，每条最多约 64 Ki 个字符。复现后，在桌面打开「Nuwax 验证日志」，或在应用的「关于」页打开「本地崩溃日志」，选中一条并导出 TXT。桌面日志入口在单独进程中运行，适合业务首页启动时闪退的情况。崩溃采集和导出均可在 ADB 断开时使用。

C/C++ 信号崩溃、系统杀进程和 ANR 需要另取系统诊断。若云构建启用混淆，应保留同次构建的映射文件以还原堆栈。

## vivo 离线断连测试包

`build.sh <Android appResource 目录> <产物目录>` 使用本机离线 SDK 生成 `com.nuwax.qa.localcrash`，保留断开 USB 后触发测试异常的入口。三星工程只复用本地采集和查看代码，支持正常访问业务网络。
