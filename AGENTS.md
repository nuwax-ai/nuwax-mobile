# AGENTS.md

本文档为 AI 助手提供本项目的开发指引。  
`CLAUDE.md` 为指向本文件的软链（社区常见做法，正文只维护此处）。

## 项目概述

女娲智能体移动端（nuwax-mobile），基于 **uni-app x**（Vue 3 + UTS）的跨平台 AI 智能体应用。

- 目标平台：Android / iOS / 鸿蒙 / H5（WEB，部署在 `{domain}/m/` 路径）/ 微信小程序（见 [platformConfig.json](platformConfig.json)）
- DCloud appid：`__UNI__8BF05E4`，微信小程序 appid：`wxbdaaa9ecab166aee`（见 [manifest.json](manifest.json)）
- 入口：[main.uts](main.uts)、[App.uvue](App.uvue)、[pages.json](pages.json)
- 主要目录：`pages/`（主包页面）、`subpackages/`（分包页面）、`components/`（可复用组件）、`servers/`（API 请求层，UTS）、`hooks/`、`utils/`、`constants/`、`types/`、`scripts/`（工程脚本）、`docs/`（设计与对接文档）
- 包管理：仓库同时存在 `pnpm-lock.yaml` 与 `yarn.lock`，根目录依赖主要是 Web 端渲染相关库（markdown-it、katex、文件预览等），不用于 App 端编译

## 产品线与分支

- `release/nuwa-basic` 是开源通用基座，可合 `main`；`release/nuwa-zhuoda` 是桌搭自定义基座和当前生产线。桌搭专属提交禁止直接合入 basic / main；推荐定期将 basic 合入 zhuoda。
- 产品专属版本分支从对应 release 派生并合回：`feat/nuwa-<basic|zhuoda>-<YYYY.MM>[-<slug>]`；紧急修复用 `fix/nuwa-<basic|zhuoda>-<YYYY.MM>-<slug>`。`slug` 小写短横线，只概括需求，不含人名；日期不用作长期产品线名称。
- 当前跨端需求线按当期约定使用 `feat-YYYY.MM` 或 `feat-YYYY.MM.DD`，以两端仓库当前最新 `feat*` 分支为准；保留 `dev` 和既有旧分支。临时排查分支可用 `codex/<type>-<slug>`，用完删除。
- 完整派生规则、旧分支对照及示例见 [产品线与分支规范](docs/engineering/mobile-branch-policy.md)。

## Git 远程约定

仓库有两个托管端，交付以两端都推到为准。本机 remote 别名不在此写死，同事的 `origin` 指向哪一端都可以。

- 公开端：GitHub `nuwax-ai/nuwax-mobile`
- 内网端：`git.yichamao.com` 上的 `agent-platform/agent-platform-front-weapp`

操作前先看当前仓库的 `git remote -v`，按 URL 认出这两端，再对实际别名 fetch / push。不要改写别人的 remote 配置，也不要假设 `remote.pushDefault` 或某个固定别名（`origin` / `gitlab` / `github` 都只是本机名字）。

- 每次合并与提交完成后，对应分支必须推到上述两端。构建产物提交同样遵守。只推一端不得报告完成。
- push 前先 fetch 两端，保留双方已有提交；共享分支不强推、不改写同事历史。任一端失败就保留现场、补齐另一端，并回读核对两端该分支 HEAD 一致。
- 当前跨端需求联调分支与 PC Web 同步推进，以两端仓库当前最新的 `feat*` 分支为准，不硬编码月份。[docs/archive/switch-git-remote.md](docs/archive/switch-git-remote.md) 只记录当时某台机器的 remote 名称，不能当作当前本机的别名。

## 提交与推送约定

- 可以直接在当前 `feat` 需求分支上改代码、提交并推送，不需要先切单独的工作分支，也不强制走 PR。
- 提交完成后按「Git 远程约定」推到两端，不推单端；共享分支不强推、不改写同事历史。
- `main` / `master` / `dev` / `release/*` 属发布线，agent 不在其上直接提交；确需改动先向用户确认。
- 分支命名见上文「产品线与分支」；临时排查分支可按 `codex/<type>-<slug>` 起名，用完即删。

### Worktree 与 HBuilderX 纪律

- 本仓默认在主工作区开发，**禁止**把 `/tmp` 或临时 worktree 导入 HBuilderX，避免污染 `HBuilder X.ini` 项目列表和基座路径。
- 如确需隔离只允许最多 1 个临时 worktree（且不导入 HBuilderX），用完立刻 `git worktree remove` 清理。

### 提交前自查

- 只提交源码与文档。构建产物、日志、`.env*`、证书一律不提交（本仓仅 `unpackage/dist/build/web/` 允许提交）。
- commit message 用 conventional commits：`type(scope): 中文描述`，type 取 `feat|fix|perf|refactor|docs|test|build|chore|revert`；修 bug 尽量带问题或需求编号（如 `NW-572`、`BUG-2783`）。
- 跑覆盖改动的最小质量门：`pnpm test:i18n-audit`、`pnpm i18n:audit` 与改动相关 vitest 用例；默认不跑 HBuilderX 与平台编译，真机 / 云打包验证在用户要求时做。
- 日常可用 `pnpm test:related` 按当前 Git 变更选测，或显式指定相关文件，例如 `pnpm exec vitest run tests/im/connectionRecovery.test.ts`；动态读取无法确定时会保守扩大范围。仅在用户要求完整回归、变更测试基础设施或确需评估全局影响时运行全量，避免同一轮反复全量。涉及共享逻辑时按实际调用关系扩大范围。
- 新增测试聚焦关键业务行为、安全与数据边界；同一行为优先保留代表性场景，避免为样式、源码字符串、等价参数或每个实现细节重复添加用例。发现现有用例重复或价值低时随改动精简。
- 各模块相关测试及验证边界见 [定向验证入口](docs/engineering/targeted-validation.md)，按实际改动选择，不把示例当成全部覆盖。
- 已经误提交/误推到不该动的分支：不要自行 reset 或 force push，停下来告诉用户，由用户决定回退方式。

## 构建、调试与基座

- 本项目的 uni-app x 编译、运行和打包通过 HBuilderX 完成，不用 `npx vite build` 或 `npm run dev` 运行 App；H5 / 微信小程序也通过 HBuilderX。CLI 为 `/Applications/HBuilderX.app/Contents/MacOS/cli`。
- **除非用户明确要求，不主动运行 HBuilderX、`pnpm uni:build` 或任何平台编译**。默认做静态检查；提交前仍执行上面的最小质量门，真机和云打包按用户要求验证。
- 含 ESP 配网、支付或推送等原生插件时使用自定义基座；先用 `pnpm base:info` / `pnpm base:fetch` 查找和拉取。iOS 真机与模拟器基座不同；真机签名需证书和 profile。
- Android / iOS CLI、设备日志、本地基座与离线 SDK 的完整操作及脚本索引见 [HBuilderX 构建与调试](docs/engineering/hbuilderx-build-and-debug.md)。三星安全文件夹问题见 [专项补丁说明](docs/engineering/hbuilderx-secure-folder-launcher-patch.md)。

## 工程约定

- 会议相关问题先参考同级 PC 仓库 ../nuwax-im 的接口、状态管理和参会人权限实现，再核对后端契约后修改 App；跨端行为应尽量保持一致。
- 组件/页面使用 `.uvue` + `.uts`（uni-app x），Web/小程序兼容代码注意条件编译（`#ifdef APP-ANDROID`、`#ifdef H5`、`#ifdef MP-WEIXIN` 等）
- 网络请求统一走 `servers/` 目录的 UTS 模块，不要在页面里直接写 `uni.request`
- `unpackage/` 下仅 `unpackage/dist/build/web/` 被允许提交（用于 H5 部署），其余产物不进版本库
- 样式变量统一放在 [uni.scss](uni.scss)
- 统一主色（品牌蓝）为 `#1457F0`（SCSS：`$nuwax-selection-color`，UTS：`NUWAX_SELECTION_COLOR`，见 [constants/ui-colors.uts](constants/ui-colors.uts)）。后续需求中凡提到「蓝色」「淡蓝色」或「项目中统一的蓝色」，一律使用该色值，不要另起新的蓝色；淡色需求用该色的透明/浅色衍生值，不更换色相。
- 业务接入本地诊断日志、性能采集和导出验收，先看 [docs/engineering/local-diagnostics.md](docs/engineering/local-diagnostics.md)，复用统一接口并遵守其中的隐私与平台边界。
- 切 tab、滚动、进群首屏这类响应性能的分析与验收，按 [响应性能验收标准](docs/engineering/performance-acceptance.md) 执行：先对导出的诊断日志跑 `pnpm perf:accept` 再下结论；版本对比只在同机型同操作之间进行。

## 鸿蒙聊天输入框

修改 [聊天页](pages/message/chat.uvue) 主输入框或 [编辑器组件](components/chat-message-editor/chat-message-editor.uvue) 前，必须阅读并遵守 [鸿蒙会话输入框约束](docs/engineering/harmony-chat-editor.md)。鸿蒙使用 `<editor>`，不得改回 `<textarea>`；其他平台继续使用原有实现。
