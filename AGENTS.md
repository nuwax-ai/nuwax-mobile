# Nuwax Mobile

uni-app x（Vue 3 + UTS），入口为 `main.uts`、`App.uvue`、`pages.json`。平台和应用 ID 查 `platformConfig.json`、`manifest.json`。`CLAUDE.md` 是本文件的软链。

只读当前任务相关代码、测试和[文档索引](docs/README.md)中对应的手册。默认跳过 `docs/archive/`、历史计划和生成物，明确追溯历史时再读。旧方案不能作为现行约束。

## 分支与交付

- 先看 `git status -sb` 和 `git remote -v`，保留他人改动。按 URL 识别 GitHub `nuwax-ai/nuwax-mobile` 和内网 `git.yichamao.com/agent-platform/agent-platform-front-weapp`，不假设别名、不改 remote。
- 跨端与 PC Web 同步，以两端最新 `feat-YYYY.MM[.DD]` 需求线为准。可在当前 feat 分支直接提交，无需另开分支或 PR。保留 dev 和旧分支。未经确认不得直接提交到 main、master、dev、release/*。
- 产品分支按[分支规范](docs/engineering/mobile-branch-policy.md)从对应 release 派生、合回。开源 nuwa-basic 可合 main 和生产线 nuwa-zhuoda，桌搭专属提交禁止进入 basic / main。临时排查用 `codex/<type>-<slug>`，用完删除。
- 默认在主工作区开发。确需隔离时最多建 1 个临时 worktree，用完立即 `git worktree remove`。禁止将 /tmp 或临时 worktree 导入 HBuilderX。
- 禁止在 `out/` 滞留临时验证、抓包或源码副本目录，用完立即删除；`pnpm out:clean` 可回收过期产物和旧包（自动保护活跃进程、离线 SDK 和音频库缓存）。
- 只提交源码和文档，构建产物仅允许 `unpackage/dist/build/web/`。勿提交日志、.env*、证书。提交用 `type(scope): 中文描述`，type 取 feat、fix、perf、refactor、docs、test、build、chore、revert，修复尽量带编号。
- 每次提交或合并后都要先 fetch 两端，保留双方提交，推送对应分支到两端并回读核对 HEAD。单端失败保留现场并补齐，未同步不得报完成。共享分支禁止强推或改写历史。误提交或误推到错误分支立即告知用户，勿自行 reset 或强推。

## 验证

- 提交前跑 `git diff --check`、`pnpm test:i18n-audit`、`pnpm i18n:audit` 和相关 Vitest。已知文件用 `pnpm exec vitest run tests/…test.ts`，按 Git 变更用 `pnpm test:related`。共享逻辑和动态依赖按调用方补测，见[定向验证](docs/engineering/targeted-validation.md)。
- 仅在用户要求完整回归、修改测试基础设施或确需评估全局影响时跑全量，避免重复。保留关键业务、安全和数据边界场景，合并等价用例，避免对样式、源码字符串和实现细节重复断言。
- **未经用户明确要求，不运行 HBuilderX、`pnpm uni:build`、平台编译、真机或云打包。** App、H5 和微信小程序都用 [HBuilderX](docs/engineering/hbuilderx-build-and-debug.md)，勿用 Vite 或 npm run dev。含原生插件时先查自定义基座，区分 iOS 真机和模拟器。
- [真机调试](docs/engineering/hbuilderx-build-and-debug.md#真机调试)先按平台查设备。iPhone 用 `xcrun devicectl list devices`，Android 用 `adb devices -l`，鸿蒙用 `hdc list targets -v`。指定目标设备，区分已装包和当前源码。[本地打包与模拟器](docs/engineering/hbuilderx-build-and-debug.md#本地打包与模拟器调试)按目标选包，iOS 模拟器用 `xcrun simctl`。

## 按改动范围执行

- 页面和组件使用 `.uvue` + `.uts`，平台差异用条件编译。请求统一走 `servers/`，页面禁止直接 `uni.request`。
- 样式变量放 [uni.scss](uni.scss)。蓝色统一 `#1457F0`（`$nuwax-selection-color` / [NUWAX_SELECTION_COLOR](constants/ui-colors.uts)），淡蓝用同色浅色或透明衍生值。
- 改 `pages/message/chat.uvue` 主输入框或 `components/chat-message-editor/chat-message-editor.uvue` 前必读[鸿蒙输入框约束](docs/engineering/harmony-chat-editor.md)。鸿蒙保留 `<editor>`，禁止改回 `<textarea>`，其他平台保持原实现。
- 会议先只读对照 `../nuwax-im` 的接口、状态和参会权限，核对后端契约再改 App。
- 诊断、性能采集与导出先读[本地诊断](docs/engineering/local-diagnostics.md)，复用统一接口并遵守隐私和平台边界。切 tab、滚动、进群首屏按[响应性能验收标准](docs/engineering/performance-acceptance.md)对导出日志先跑 `pnpm perf:accept`，只比较同机型同操作。
