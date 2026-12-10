# 移动端定向验证入口

从仓库根目录执行。下表是选择测试的起点，不是固定测试包，也不代表对整个功能的覆盖。先根据改动文件、调用方和实际风险选择；同一个任务只运行相关文件，跨模块或修改共享逻辑时再扩大范围。不要为了让无匹配测试通过而使用 `--passWithNoTests`。

| 改动范围 | 可先检查的测试 | 说明 |
| --- | --- | --- |
| Agent 会话断流 / 恢复 | `pnpm exec vitest run tests/conversation/conversationStreamRecovery.test.ts` | 按实际改动检查续接、前后台和网络异常。 |
| Agent 会话电脑 / 容器选择 | `pnpm exec vitest run tests/conversation/conversationSandboxSelection.test.ts` | 修改首页选择、项目配置或请求参数时，还要搜索其各自的调用方与测试。 |
| Agent 消息 Markdown / 代码块 | `pnpm exec vitest run tests/conversation/markdownCodeBlock.test.ts` | 页面渲染与原生 WebView 效果仍需相应平台验证。 |
| IM 连接、同步、已读 | `pnpm exec vitest run tests/im/connectionRecovery.test.ts tests/im/syncBatch.test.ts tests/im/lifecycle.test.ts` | 只改其中一项时可只选对应文件。 |
| IM 相册暂存 / 本地视频 | `pnpm exec vitest run tests/im/chatStagedMedia.test.ts tests/im/localVideoPreview.test.ts` | 原生权限、媒体格式和设备表现不由 Node 测试证明。 |
| IM 推送偏好 / 账号切换 | `pnpm exec vitest run tests/im/pushPreference.test.ts tests/im/pushBindingSwitch.test.ts` | 修改厂商推送或通话推送时，还需检查各自链路。 |
| 语音 / 视频通话状态 | `pnpm exec vitest run tests/voip/callManager.test.ts tests/voip/callState.test.ts` | 媒体、系统音频路由和设备接听需独立验收。 |
| 鸿蒙会议桥接 | `pnpm exec vitest run tests/voip/harmonyMeetingStage.test.ts` | 涉及音视频或共享时检查对应媒体测试与设备结果。 |
| 鸿蒙来电 / 推送发送 | `pnpm exec vitest run tests/voip/harmonyPush.test.ts tests/voip/pushSend.test.ts` | 按厂商、发送与接收链路补充对应测试；这些测试不等于真机来电成功。 |
| IdP 登录 / 请求鉴权 | `pnpm exec vitest run tests/authIdp.test.ts tests/authIdpRequest.test.ts` | 登录跳转、二维码或邀请入口变化时，另选下方对应测试。 |
| 扫码登录 | `pnpm exec vitest run tests/qrLogin.test.ts tests/qrLoginPage.test.ts` | 涉及通用扫码路由时加 `tests/scanRouter.test.ts`。 |
| 空间 / IM 邀请入口 | `pnpm exec vitest run tests/spaceInvitePage.test.ts tests/imInviteEntry.test.ts` | 按实际修改补充导航、页面或权限测试。 |
| i18n 审计脚本和文案 | `pnpm test:i18n-audit`，`pnpm i18n:audit` | 两项都是仓库提交前质量门；失败要区分现存问题和本次改动。 |
| MCP Ask / OpenUI 契约 | `pnpm verify:mcp-ask` 或 `pnpm verify:openui` | 根据改动选择对应契约检查。 |

可用 `rg -n '相关模块名或函数名' tests scripts --glob '*test*'` 查找现有测试；文件名、直接导入、读取源码及测试夹具都可能建立关联。`vitest --changed` 等依赖图筛选可能漏掉条件编译、动态加载或读取源码的依赖，不能单独当作完整覆盖依据。

提交前按根目录 `AGENTS.md` 执行 `git diff --check`、两项 i18n 检查和与改动相关的 Vitest 用例。需要完整回归时才执行 `pnpm test`；CI 的全量任务按仓库现有配置运行。除非用户明确要求，不运行 HBuilderX 或平台编译。Vitest 在 Node 下的结果不等于原生编译、安装、真机或发布验收。
