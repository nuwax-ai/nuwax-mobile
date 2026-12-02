# 鸿蒙崩溃与卡死诊断

鸿蒙首期通过华为 APMS 核对闪退及故障堆栈，卡死通过真机的 HiLog 和 AppFreeze 文件排查。Android 使用 [Bugly 经典版](./bugly-mobile.md)。

当前复现包使用 uni-app x VDOM。DCloud 的免费 uni统计 2.0 公有版在鸿蒙仅支持蒸汽模式。首期沿用 VDOM，用同一次采集中的 `uniapp-hilog.txt` 保留应用运行日志，线上闪退仍在 APMS 核对。[DCloud 公有版兼容性](https://uniapp.dcloud.net.cn/uni-stat-public.html) · [鸿蒙应用日志](https://uniapp.dcloud.net.cn/tutorial/run/run-app-harmony.html)

## 核对 APMS 闪退

1. 在华为开发者中心选择「女娲伙伴」，核对包名 `com.nuwax.apphm`，进入「质量和运维 → APMS → 故障分析」。使用 HarmonyOS 5.0.0 Release 或以上的真机，以及与控制台包名一致的签名包。已开通服务的受支持版本由系统采集。[开通与上报说明](https://developer.huawei.com/consumer/cn/doc/best-practices/bpta-crash-monitor-practice/) · [APMS FAQ](https://developer.huawei.com/consumer/cn/doc/app/agc-help-apms-faq-0000002271373129/)
2. 记录一次真实闪退的日期和时间、设备型号、系统版本、应用版本及复现步骤。按这些信息在 APMS 中查找 `JS_ERROR` 或 `CPP_CRASH` 的对应个例，核对异常类型和故障堆栈。需要还原源码或符号时，用同次构建的 ArkTS 或原生符号文件。[崩溃故障分析](https://developer.huawei.com/consumer/cn/doc/app/agc-help-apms-crash-fault-analysis-0000002577659252/) · [符号表](https://developer.huawei.com/consumer/cn/doc/app/agc-help-apms-symbol-table-0000002605577915/)
3. 控制台还没有个例时，查看采集目录中的 `apms-report.txt`。`report success` 和 `report error` 分别是设备上的上报结果，需要对照包名、时间和可用的 `reqId`。验收以控制台能打开同一次故障的个例和堆栈为准。[APMS FAQ](https://developer.huawei.com/consumer/cn/doc/app/agc-help-apms-faq-0000002271373129/)

## 采集真机卡死资料

打开真机的开发者选项并连接 DevEco Studio 的 `hdc`。复现后尽快在仓库根目录执行，避免日志缓冲区被后续记录覆盖。多台设备在线时，从 `hdc list targets` 选择真机。[HDC 使用说明](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/hdc/) · [AppFreeze 定位指南](https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/appfreeze-guidelines/)

```sh
python3 scripts/capture-harmony-apms.py
python3 scripts/capture-harmony-apms.py --device '<设备连接标识>' --lines 20000
```

采集结果保存在 `unpackage/diagnostics/harmony-apms/` 下的独立目录。命令也支持 `--hdc` 指定工具路径。

- `summary.json` 记录包名、真机型号、系统和应用版本、采集时间、条数及读取失败原因。
- `app-hilog.txt` 保留带应用包名的近期系统日志。`apms-report.txt` 保留设备上 APMS 的上报状态候选行。
- `uniapp-hilog.txt` 按应用进程号筛选 `JSAPP` 日志。应用启动后、复现前可用 `hdc -t '<设备连接标识>' shell pidof -s com.nuwax.apphm` 记录进程号。应用退出或重启后，用 `--app-pid <复现时的进程号>` 读取同一进程仍留在缓冲区的日志。
- `appfreeze-*.log` 保存当前包最近三条可读取的系统冻屏报告。报告可能来自更早的事件，按正文的包名、时间、版本和进程对照本次复现。
- 如果过滤后的日志缺少上下文，可加 `--full-hilog` 保存尾部原始日志。分享采集文件前先检查并移除敏感内容。

首期卡死验收以本地 AppFreeze 报告和相邻 HiLog 能对应同一次复现为准。若卡死随后退出，核对同一时间的退出原因。空的 APMS 或 AppFreeze 文件只说明本次采集中没有读到对应记录。华为文档将 APMS 崩溃及性能管理列为当前免费，实际可见范围以当前应用的控制台和真机验证为准。[华为免费能力说明](https://developer.huawei.com/consumer/cn/doc/harmonyOS-faqs/faqs-appgallery-48/) · [退出原因排查](https://developer.huawei.com/consumer/cn/doc/harmonyos-faqs/stability-kit-troubleshooting-0007/)
