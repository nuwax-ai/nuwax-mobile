# 移动端本地诊断日志接入

在 Nuwax 移动端的页面、组件或业务模块里，从 `@/utils/diagnostics/index` 导入 `trackDiagnostic` 即可。Android、iOS 和鸿蒙使用同一套调用方式。用户开启本地诊断后，事件写入本机日志，由用户选择文件导出。

## 业务主动埋点

```uts
import { trackDiagnostic } from "@/utils/diagnostics/index";

trackDiagnostic("contacts.search.open");
trackDiagnostic("contacts.sync.result", { status: 200, durationMs: 240 });
```

需要记录真实耗时和异常时，在现有业务入口计时，并把日志调用放在已知成功或失败的位置。下面的例子接收一项失败时会抛出异常的列表加载操作。

```uts
async function refreshContacts(load: () => Promise<void>): Promise<void> {
  const startedAt = Date.now();
  try {
    await load();
    trackDiagnostic("contacts.list.refresh", { durationMs: Date.now() - startedAt });
  } catch (error) {
    trackDiagnostic("contacts.list.refresh", { durationMs: Date.now() - startedAt, error });
    throw error;
  }
}
```

如果现有函数用返回码表达失败，在原有成功或失败分支里记录 `status`。保留原来的异常处理、提示和返回值。

| 字段 | 用法 |
| --- | --- |
| 事件名 | 固定名称，例如 `contacts.list.refresh`。以英文字母开头，最多 64 个字符，可用字母、数字、点、下划线和短横线。 |
| `status` | 可选数字，使用已有 HTTP 或业务结果码。缺省或为 0 时省略。 |
| `durationMs` | 可选的非负耗时，以毫秒记录。例如点击开始到接口完成，或缓存读取开始到数据落表。选择一个固定起止点。 |
| `error` | 可选，传入实际捕获的异常。日志保存异常类型和平台可提取的代码栈。 |

普通事件在日志里用 `custom.` 前缀，带异常的事件用 `custom_error.`。日志会附上事件时间和当前页面路由。给异常加业务上下文时用固定事件名，账号、聊天内容、搜索词、令牌、完整 URL、请求体和响应体都应留在埋点之外。一个关键动作或一次异步操作通常记录一条，连续滚动交给下方的性能采样。

```text
2026-12-03T19:40:12.123+08:00 custom.contacts.sync.result status=200 route=pages/union-record/union-record duration_ms=240
```

## 复用页面性能采集

消息、智联录和底部导航已经接入。其他列表可以从同一模块创建采集器，传入该页面的实际路由。

```uts
import { createListDiagnosticPerformance } from "@/utils/diagnostics/index";

const listDiagnostics = createListDiagnosticPerformance("/pages/example/example");
```

| 加到已有回调的位置 | 调用 |
| --- | --- |
| 页面初始化，读取缓存和首个请求之前 | `listDiagnostics.start()` |
| 缓存赋给界面状态之后 | `listDiagnostics.dataReady("cache", cachedRows.length)` |
| 首次接口结果赋给界面状态之后 | `listDiagnostics.dataReady("network", rows.length)` |
| 可见列表的滚动回调 | `listDiagnostics.scroll(Date.now())` |
| 页面或页签隐藏 | `listDiagnostics.stopScroll()` |
| 页面卸载 | `listDiagnostics.dispose()` |

底栏内嵌页可沿用 [消息页的 `useMainTabLifecycle` 接法](../../pages/message/message-content.uvue)，普通页面使用自身的显隐和卸载回调。帧调度由应用入口统一配置。

| 日志事件 | 读取方式 |
| --- | --- |
| `custom.perf.list_initial_data` | `source=cache` 或 `source=network`，各记录首次数据更新。包含 `rows` 和从初始化到 Vue 更新提交的 `ui_commit_ms`。 |
| `custom.perf.list_scroll` | 一次采样输出一条汇总，包含平均、最大帧回调间隔以及达到 34 ms 的次数。用它排查可感知的停顿，实际渲染帧率需用设备工具测量。 |
| `custom.perf.tab_response` | 底栏已统一记录来源与目标路由、切换或重按、点击处理 `handler_ms` 和 Vue 更新提交 `ui_commit_ms`。 |

## 自动记录的内容

- 应用前后台、页面加载和显示、应用收到的运行时错误。需要注明业务步骤且已经在代码里捕获的异常，可主动调用 `trackDiagnostic`。
- 请求错误和部分重新登录原因。可结合前后路由、认证事件和数字状态码还原触发过程。
- 系统可交付的原生崩溃，随独立的崩溃文件保存。业务只处理正常流程，原生崩溃由诊断模块捕获或从系统读取。日志包含设备型号、系统版本、App 版本和构建号，能关联到的崩溃前事件会附在堆栈之后。

Android 的 Java/Kotlin 未捕获异常已验证可在重启后导出并读到文件和行号。iOS 使用 MetricKit，鸿蒙使用 HiAppEvent，本地运行日志与系统分享入口已在独立模拟器工程验证，两端的原生崩溃回调与堆栈仍需设备验收。强制结束进程等情况可能只有退出前已经写入的时间线。

## 验证与导出

1. 安装含本次源码的验证包。在「我的 → 设置 → 本地诊断日志」开启采集，再复现要观察的操作。
2. 到「查看与导出诊断日志」按手机本地日期选择文件。可以逐个、整天或多选导出。Android 多选导出为包含各个 `.log` 的 ZIP，iOS 和鸿蒙通过系统分享交付文件。
3. 打开 UTF-8 日志，核对机型、系统、版本和发生时间。搜索固定事件名，再核对它前后的页面、请求或登录事件。性能样本核对对应路由、数据来源和耗时。
4. 要验收崩溃，在验证包复现一次后重启 App，导出对应崩溃文件。采集和导出都在手机上完成。检查异常类型、可读堆栈、文件行号或待符号化帧，以及崩溃前的时间线。

日志最长保留 7 天。列表可以手动删除所选文件。关闭本地诊断后会停止采集，并清除 App 内保存的诊断日志。已经导出到系统文件目录的副本由用户在该目录管理。

## 后续接入日志平台

当前输出是本地文件。需要扩展日志平台时，由诊断模块维护者在事件分发入口增加适配，复用 `DiagnosticEventSink`，在适配层管理上传授权和失败处理。业务页沿用 `trackDiagnostic`。如果平台还需要接收原生崩溃，由各端的崩溃报告写入链路提供已落盘报告，在应用运行时处理。[事件分发源码](../../utils/diagnostics/events.uts)
