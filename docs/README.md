# docs 文档索引

> 2026-08-19 梳理，目录结构与 vapor 线（`feat/nuwa-zhuoda-2026.07-vapor`）对齐，避免两线合并冲突。分类：`engineering/`（工程手册）、`vapor/`（vapor 相关）、`integration/`（业务对接）、`ble/`（BLE/固件契约）；**过时文档在 [archive/](archive/)**（仅历史参考，勿作现行依据）。

## engineering/ —— 工程手册 / 工具链（长期有效）

| 文档 | 说明 |
|---|---|
| [local-custom-base-maintenance.md](engineering/local-custom-base-maintenance.md) | 本地离线自定义基座维护规范 |
| [local-packaging-flow.md](engineering/local-packaging-flow.md) | 本地脚本打包运行流程：哪些 make 目标经过 HBuilderX CLI，tester / 调试基座 / 正式包的流程图与开关速查 |
| [custom-base-distribution-s3.md](engineering/custom-base-distribution-s3.md) | 自定义基座 S3 分发（拉取/发布） |
| [android-apk-distribution-s3.md](engineering/android-apk-distribution-s3.md) | 正式 APK 上传 S3：首次配置、本地文件/下载链接、latest.json 与故障处理 |
| [offline-sdk-distribution-s3.md](engineering/offline-sdk-distribution-s3.md) | 离线 SDK S3 分发 |
| [esp-provisioning-local-base.md](engineering/esp-provisioning-local-base.md) | 桌搭 BLE 配网本地基座总览 |
| [android-esp-provisioning-local-base.md](engineering/android-esp-provisioning-local-base.md) | Android 端配网本地基座 |
| [ios-esp-provisioning-local-base.md](engineering/ios-esp-provisioning-local-base.md) | iOS 端配网本地基座 |
| [harmony-esp-provisioning-local-base.md](engineering/harmony-esp-provisioning-local-base.md) | 鸿蒙端（预留） |
| [pre-release-checklist.md](engineering/pre-release-checklist.md) | 发版前清理检查单 |
| [local-diagnostics.md](engineering/local-diagnostics.md) | 三端本地诊断日志、业务埋点、性能采集和导出验收 |
| [asr-voice-diagnostics-runbook.md](engineering/asr-voice-diagnostics-runbook.md) | ASR 语音链路日志排查手册：事件契约、失败阶段判定、针对性修改清单 |
| [im-longlist-performance-stages.md](engineering/im-longlist-performance-stages.md) | IM 长列表性能治理分阶段方案（会话详情 → 会话列表 → 智联录，含进度表与验收标准） |
| [im-meeting-permissions-and-compat.md](engineering/im-meeting-permissions-and-compat.md) | IM 实时会议三端权限清单、申请时序、性能预算与兼容性差距 |
| [ios-app-store-submission-audit.md](engineering/ios-app-store-submission-audit.md) | iOS 提审就绪审计（2026-08-17） |

## vapor/ —— vapor 相关

| 文档 | 说明 |
|---|---|
| [dcloud-ios26-webview-crash-report.md](vapor/dcloud-ios26-webview-crash-report.md) | DCloud 工单材料（#32215，官方已回复：建议切换 vapor） |

> vapor 线专属文档（上线交接手册、踩坑归档、SCSS 规约、主线同步说明、崩溃解决报告等）在 vapor 分支 `feat/nuwa-zhuoda-2026.07-vapor` 的 `docs/vapor/` 下维护，不进主线（分支流向规则）。

## integration/ —— 业务对接 / 集成指南

| 文档 | 说明 |
|---|---|
| [agent_integration_guide.md](integration/agent_integration_guide.md) | Agent 组件（文件树等）接入 |
| [app-asr-tts.md](integration/app-asr-tts.md) | Vox ASR / TTS 对接 |
| [im-meeting-app-plan.md](integration/im-meeting-app-plan.md) | App 实时会议方案：对齐 PC、飞书式移动交互、原生 LiveKit 接入与分期验收（待评审） |
| [app-native-pay-integration.md](integration/app-native-pay-integration.md) | App 原生支付（现行；webview 支付已废弃归档） |
| [mobile-h5-idp-login.md](integration/mobile-h5-idp-login.md) | 移动 H5 CAS/OAuth2 Cookie 登录、配置与回跳约束 |
| [mobile-idp-native-plan.md](integration/mobile-idp-native-plan.md) | 联合登录总方案：原生复用边界、会话交接、平台配置、分期验收与后端待确认项 |
| [SSE-Implementation-Guide.md](integration/SSE-Implementation-Guide.md) | SSE 流式请求实现 |
| [Markdown-Custom-Renderer-Guide.md](integration/Markdown-Custom-Renderer-Guide.md) | Markdown 自定义渲染元素 |
| [openui-mobile-integration.md](integration/openui-mobile-integration.md) | OpenUI 移动端接入 |
| [auto-scroll-rules.md](integration/auto-scroll-rules.md) | 会话组件自动滚动规则 |
| [markdown-acceptance.md](integration/markdown-acceptance.md) | Markdown 渲染验收样本 |
| [markdown-capability-checklist.md](integration/markdown-capability-checklist.md) | Markdown 能力清单（对齐 PC Web） |

## ble/ —— BLE / 固件契约（硬件联调现行链）

| 文档 | 说明 |
|---|---|
| [ble-hardware-integration-alignment.md](ble/ble-hardware-integration-alignment.md) | 配网接入方案对齐（参数冻结） |
| [esp32s3-ble-firmware-handoff.md](ble/esp32s3-ble-firmware-handoff.md) | 固件文档入口（联调进行中） |
| [esp32s3-ble-app-firmware-handoff.md](ble/esp32s3-ble-app-firmware-handoff.md) | APP/固件对接基线（已并入 vox-config 要点） |
| [esp32s3-ble-vox-config-handoff.md](ble/esp32s3-ble-vox-config-handoff.md) | 动态云端绑定契约 `1.3-dynamic-vox-config`（现行权威） |
| [esp32s3-ble-first-integration-handoff.md](ble/esp32s3-ble-first-integration-handoff.md) | 首轮联调基线（历史单据，被引用保留） |
| [esp32s3-idf6-provisioning-code-plan.md](ble/esp32s3-idf6-provisioning-code-plan.md) | 固件代码方案基线 |
| `esp32s3-idf6-provisioning-contract.json` | APP/固件机器可读契约（同目录） |

## 根目录数据文件（勿移动）

`i18n-platform-default-import.csv / .json` —— i18n 平台默认文案，路径被 `scripts/i18n-export-defaults.mjs` 写死引用。

## archive/ —— 已归档（仅历史参考）

归档原因：**已自我标注废弃**（webview 支付 ×2）、**perf 线一次性记录**（HANDOFF-phase4、webview 泄漏交接、perf-conversation-stream-render、perf-mermaid-render-fix、perf-verification-plan、perf-baseline 快照）、**一次性修复/执行记录**（ask-question 渲染、taskStatus 卡死、退出登录死锁、openui-h5 提交、轮询竞态、i18n 日志与进度快照、git remote 切换、uni-modules 清理、主包优化）。
