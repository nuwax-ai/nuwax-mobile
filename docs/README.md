# 移动端文档索引

按任务选择一项，先核对当前代码。命令以 `package.json` 和 `Makefile` 为准。历史草案、阶段报告与一次性排查记录放在 `archive/`，日常检索跳过。需要追溯时用 `rg --no-ignore '关键词' docs/archive`。

| 任务 | 入口 |
| --- | --- |
| 开发与测试 | [分支规范](engineering/mobile-branch-policy.md) · [定向验证](engineering/targeted-validation.md) · [本地打包、真机与模拟器调试](engineering/hbuilderx-build-and-debug.md) · [三星安全文件夹](engineering/hbuilderx-secure-folder-launcher-patch.md) |
| 性能与排障 | [诊断日志](engineering/local-diagnostics.md) · [响应耗时](engineering/performance-acceptance.md) · [长列表内存](engineering/im-performance-acceptance.md) · [语音诊断](engineering/asr-voice-diagnostics-runbook.md) |
| IM | [消息加载与缓存](engineering/chat-loading-cache-flow.md) · [源码职责](engineering/chat-message-loading.md) · [虚拟列表](../uni_modules/nuwax-virtual-list/README.md) · [缓存调度](../uni_modules/nuwax-data-cache/README.md) · [媒体组件](../uni_modules/nuwax-media-view/README.md) · [鸿蒙输入框](engineering/harmony-chat-editor.md) · [离线推送](engineering/im-offline-push.md) · [位置地图](engineering/im-location-webview.md) |
| 会议与通话 | [权限与兼容](engineering/im-meeting-permissions-and-compat.md) · [整屏共享](engineering/meeting-whole-screen-sharing.md) · [邀请响铃](engineering/meeting-invite-offline-ring.md) · [VoIP 生命周期](engineering/voip-call-lifecycle.md) · [真机记录](engineering/voip-acceptance.md) |
| 智能体会话 | [Agent 组件](integration/agent_integration_guide.md) · [离线 H5](engineering/offline-h5-container.md) · [流式请求](integration/SSE-Implementation-Guide.md) · [OpenUI](integration/openui-mobile-integration.md) · [Markdown 验收](integration/markdown-acceptance.md) |
| 登录与支付 | [图形验证码](mobile-image-captcha.md) · [H5 统一登录](integration/mobile-h5-idp-login.md) · [原生支付](integration/app-native-pay-integration.md) |
| 打包发布 | [本地打包](engineering/local-packaging-flow.md) · [基座分发](engineering/custom-base-distribution-s3.md) · [离线 SDK](engineering/offline-sdk-distribution-s3.md) · [APK 发布](engineering/android-apk-distribution-s3.md) · [发版清单](engineering/pre-release-checklist.md) |
| 桌搭配网 | [基座](engineering/esp-provisioning-local-base.md) · [BLE 固件](ble/esp32s3-ble-firmware-handoff.md) · [云端绑定](ble/esp32s3-ble-vox-config-handoff.md) |

`legal/` 含构建输入。`i18n-platform-default-import.csv` 和 `.json` 是 `scripts/i18n-export-defaults.mjs` 的固定导出路径。请保留这些文件的位置。
