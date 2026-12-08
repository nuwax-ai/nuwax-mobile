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

## 产品线分支规范

仓库用两条长期 `release/*` 产品线区分「开源通用基座」与「桌搭自定义基座」。**日期月份只用于版本需求开发分支**，不得用在长期产品线上（禁止再用 `feat-app-zhuoda`、`feature/2026.07-zhuoda-dong` 这类名字当长期线）。

### 长期产品线

| 分支 | 产品 | 基座 | 合入 / 上线 |
|---|---|---|---|
| `release/nuwa-basic` | 开源 Nuwax App（可合 `main`） | uni-app x **官方通用基座** | → `main`；也可被桌搭线合入 |
| `release/nuwa-zhuoda` | 桌搭 App（终端 Tab 等） | **自定义基座**（`pnpm base:fetch` / 本地打基座） | **当前生产上线线**；不反向合入 basic |

### 版本需求开发分支（须带产品线 + 年月）

格式：`feat/nuwa-<line>-<YYYY.MM>`（月度合集）或 `feat/nuwa-<line>-<YYYY.MM>-<slug>`（单需求）。`YYYY.MM` 为需求启动月（两位月份），合入对应产品线后可删分支。

| 用途 | 命名格式 | 从哪拉 | 合回哪 |
|---|---|---|---|
| 开源月度迭代 | `feat/nuwa-basic-<YYYY.MM>` | `release/nuwa-basic` | `release/nuwa-basic` → 再择机合 `main` |
| 开源单需求 | `feat/nuwa-basic-<YYYY.MM>-<slug>` | `release/nuwa-basic` | 同上 |
| 桌搭月度迭代 | `feat/nuwa-zhuoda-<YYYY.MM>` | `release/nuwa-zhuoda` | `release/nuwa-zhuoda` |
| 桌搭单需求 | `feat/nuwa-zhuoda-<YYYY.MM>-<slug>` | `release/nuwa-zhuoda` | 同上 |
| 开源线紧急修复 | `fix/nuwa-basic-<YYYY.MM>-<slug>` | `release/nuwa-basic` | `release/nuwa-basic` |
| 桌搭线紧急修复 | `fix/nuwa-zhuoda-<YYYY.MM>-<slug>` | `release/nuwa-zhuoda` | `release/nuwa-zhuoda` |

示例：

- `feat/nuwa-basic-2026.07` / `feat/nuwa-zhuoda-2026.07` —— 当月版本开发合集分支
- `feat/nuwa-basic-2026.07-provision-wifi` —— 开源线单需求
- `feat/nuwa-zhuoda-2026.07-terminal-meeting` —— 桌搭单需求
- `fix/nuwa-zhuoda-2026.07-ble-scan` —— 桌搭 BLE 扫描热修

`slug` 用小写英文短横线，**只概括需求主题**（如 `terminal-meeting`、`provision-wifi`）；**禁止**人名、花名、个人后缀（如 `-dong`）。同一版本迭代可多个单需求分支并行。

### 流向（单向）

```text
feat/nuwa-basic-<YYYY.MM>[-<slug>]    →  release/nuwa-basic  →  main
                                               ↓ 定期 merge
feat/nuwa-zhuoda-<YYYY.MM>[-<slug>]   →  release/nuwa-zhuoda  →  生产发版
```

### 派生与合入规则

- **禁止**桌搭专属提交直接合入 `release/nuwa-basic` / `main`
- **推荐**定期把 `release/nuwa-basic` merge 进 `release/nuwa-zhuoda`
- 当前跨端需求线按当期约定命名（形如 `feat-YYYY.MM` 或 `feat-YYYY.MM.DD`，以最近合并的 PR `gh pr list --state merged --limit 5` 为准，不在文档硬编码月份）；其它产品专属分支仍按上表命名。`dev` 与既有旧分支保留；除当前跨端需求线外，**不要**再写 `feat/2026.07`、`feat/zhuoda/2026.07`、`feat-2026.7.18`、`feature/2026.07-zhuoda-dong` 这类旧格式

旧名对照（已删除远程旧分支）：`feat-app-zhuoda` → `release/nuwa-basic`；`feature/2026.07-zhuoda-dong` → `release/nuwa-zhuoda`。本地若仍停在旧名，执行 `git fetch --prune` 后切到对应 `release/*`。

## Git 远程约定

仓库有两个托管端，交付以两端都推到为准。本机 remote 别名不在此写死，同事的 `origin` 指向哪一端都可以。

- 公开端：GitHub `nuwax-ai/nuwax-mobile`
- 内网端：`git.yichamao.com` 上的 `agent-platform/agent-platform-front-weapp`

操作前先看当前仓库的 `git remote -v`，按 URL 认出这两端，再对实际别名 fetch / push。不要改写别人的 remote 配置，也不要假设 `remote.pushDefault` 或某个固定别名（`origin` / `gitlab` / `github` 都只是本机名字）。

- 每次合并与提交完成后，对应分支必须推到上述两端。构建产物提交同样遵守。只推一端不得报告完成。
- push 前先 fetch 两端，保留双方已有提交；共享分支不强推、不改写同事历史。任一端失败就保留现场、补齐另一端，并回读核对两端该分支 HEAD 一致。
- 当前跨端需求联调分支与 PC Web 同步推进，以最近合并的 PR 为准（`gh pr list --state merged --limit 5`），不硬编码月份。[docs/archive/switch-git-remote.md](docs/archive/switch-git-remote.md) 只记录当时某台机器的 remote 名称，不能当作当前本机的别名。

## 提交与合并规则（PR 必经，三仓库统一）

适用于所有人和所有 agent（Codex / Claude Code / ZCode / Cursor）。`nuwax-mobile`、`nuwax`、`nuwax-client` 三仓同一份，只有「受保护分支 / 目标分支 / 质量门」按仓库不同；分支命名见上文「产品线分支规范」。

### 受保护分支：禁止直接提交

- **禁止直接 commit / merge / push** 到 `main`、`master`、`dev`、`release/*` 和当前跨端需求分支（匹配 `feat-YYYY.MM` / `feat-YYYY.MM.DD`，策略见 `.codex/protected-branches.json`）。
- 硬护栏已接入：`.codex/hooks.json` 与 `.claude/settings.json` 会在执行前拦截对受保护分支的直接 `commit / merge / cherry-pick / push`；首次检出后运行 `pnpm hooks:install` 启用本机 `.git/hooks/pre-push` 硬拦截。
- 一切改动先落到工作分支，再通过 PR 合入。agent 自建分支统一用 `codex/<type>-<slug>`（如 `codex/fix-voip-audio-route`）；人工分支按「产品线分支规范」命名，合入路径相同。
- 不允许「先合进需求分支再补 PR」「先直接提交再说」。仅人可执行的例外：提测 / 发版脚本产生的级联 merge 与 tag、经用户当场明确授权的回滚热修（人工在宿主终端设置 `NUWAX_ALLOW_PROTECTED_PUSH=1` / `NUWAX_ALLOW_PROTECTED_GIT=1` 放行）。agent 不得自行执行这些例外。

### Worktree 与 HBuilderX 纪律

- 本仓默认在主工作区切工作分支开发，**禁止**把 `/tmp` 或临时 worktree 导入 HBuilderX，避免污染 `HBuilder X.ini` 项目列表和基座路径。
- 如确需隔离只允许最多 1 个临时 worktree（且不导入 HBuilderX），PR 推送完成后立刻 `git worktree remove` 清理；合入后删除本地工作分支。

### PR 规则

- PR 开在 GitHub，目标分支 = 当前跨端需求分支，以最近合并的 PR 为准（`gh pr list --state merged --limit 5`）。拿不准先问用户，不要猜，也不要默认 `main`。
- 标题用 conventional commits：`type(scope): 中文描述`，type 取 `feat|fix|perf|refactor|docs|test|build|chore|revert`；修 bug 带问题或需求编号（如 `NW-572`、`BUG-2783`）。
- 描述必须写全四项，缺一项不算开完：① 改了什么、为什么；② 怎么验证的（命令 + 结果；真机、云打包或安装包验收记录的路径）；③ 没验证的部分与风险（「真机未验」「仅静态检查」要明写）；④ 关联的 issue / 需求 / 资料库文档。
- 一个 PR 只做一件事；修复附复现步骤或验收记录，文档与验收记录随同一个 PR 提交，不另开线程。
- PR 开出来后把链接发给用户。**agent 不自行合并**，除非用户明确说「合并」；CI 未绿、冲突未解时不得报告「已完成」。
- 分支推送遵守上文「Git 远程约定」：两端都推、不强推、核对两端 HEAD 一致。

### 提交前自查

- 只提交源码与文档。构建产物、日志、`.env*`、证书一律不提交（本仓仅 `unpackage/dist/build/web/` 允许提交）。
- 跑覆盖改动的最小质量门，并把结果写进 PR 描述：`pnpm test:i18n-audit`、`pnpm i18n:audit` 与改动相关 vitest 用例。默认不跑 HBuilderX 与平台编译（见「鸿蒙会话输入框踩坑记录」末条）；真机 / 云打包验证在用户要求时做，并记录路径。
- commit message 同 conventional 格式。
- 已经误提交到受保护分支：不要自行 reset 或 force push，停下来告诉用户，由用户决定回退还是补 PR。

## 构建工具链（重要）

**本项目没有 `uni` CLI / vite 的 npm scripts，所有平台的编译、运行、打包都必须通过 HBuilderX 完成**（本机安装版本 5.15，路径 `/Applications/HBuilderX.app`）。uni-app x 的 uts/uvue 编译依赖 HBuilderX 内置的编译器，不要尝试 `npx vite build` 或 `npm run dev` 来跑 App 端。

- HBuilderX CLI：`/Applications/HBuilderX.app/Contents/MacOS/cli`（建议软链或加入 PATH：`ln -sf /Applications/HBuilderX.app/Contents/MacOS/cli /usr/local/bin/hx-cli`）
- 内置 node：`/Applications/HBuilderX.app/Contents/HBuilderX/plugins/node/node`（v22.22.2）与 `plugins/node18/node`（v18.20.0）
- 内置 adb：`/Applications/HBuilderX.app/Contents/HBuilderX/plugins/launcher-tools/tools/adbs/adb`（35.0.2），系统未单独安装 adb 时用它
- 使用 CLI 前先启动 HBuilderX 主程序，项目需已导入 HBuilderX（本项目导入名称为 `nuwax-mobile`，可用 `cli project list` 确认）

## Android 调试（HBuilderX CLI）

日常 Android 调试优先使用 HBuilderX CLI 完成，无需打开 HBuilderX 界面点按钮。

```bash
CLI=/Applications/HBuilderX.app/Contents/MacOS/cli

# 1. 查看已连接设备（模拟器或真机）
$CLI devices list
# 输出示例：Pixel_10_Pro_XL【emulator-5554】
# 真机需开启 USB 调试；也可用内置 adb 检查：
# .../launcher-tools/tools/adbs/adb devices

# 2. 编译并运行到 Android（默认第一台设备，标准基座）
$CLI launch app-android --project nuwax-mobile

# 常用选项：
#   --deviceId emulator-5554     指定设备
#   --cleanCache true            清理 uni-app x 构建缓存（编译异常/缓存不一致时用）
#   --compile true               只编译不安装运行（快速验证编译是否通过）
#   --continue-on-error true     编译出错后继续运行
#   --pagePath pages/index/index --pageQuery "a=1&b=2"   指定启动页与参数
#   --playground custom          自定义基座（需云打包基座）

# 3. 查看运行日志（uni-app x 应用日志）
$CLI logcat app-android --project nuwax-mobile
#   --mode lastBuild   最近一次运行的日志（默认 prevBuild）
#   --deviceId ...     指定设备

# 4. 更底层的原生日志可用内置 adb：
ADB=/Applications/HBuilderX.app/Contents/HBuilderX/plugins/launcher-tools/tools/adbs/adb
$ADB -s emulator-5554 logcat | grep -iE "uts|uniapp|console"
```

## iOS 调试（HBuilderX CLI）

```bash
CLI=/Applications/HBuilderX.app/Contents/MacOS/cli

# 查看设备（真机 + 模拟器）
$CLI devices list --platform ios-iPhone
$CLI devices list --platform ios-simulator

# 跑模拟器（无需签名，先验证编译/UI 用这条）
$CLI launch app-ios --project nuwax-mobile --iosTarget simulator --deviceId <UDID>

# 跑真机
$CLI launch app-ios --project nuwax-mobile --iosTarget device --deviceId <设备序列号>

# 看日志
$CLI logcat app-ios --project nuwax-mobile
```

**iOS 真机签名（重要）**：iOS 真机无法运行未签名的标准基座，三条路：

1. **模拟器** —— 无需签名，但不能装微信/支付宝，支付链路只能验证到 `app-native` 请求
2. **重签名标准基座** —— 用自己的 Apple 证书签 `plugins/uniappx-launcher/base/iPhone_base.ipa`（bundle id `io.dcloud.uniappx`），替换后跑真机。iPhone 需开启开发者模式
3. **自定义基座** —— 调试支付/推送/ESP 配网等原生插件时必需（标准基座不含这些 UTS 原生模块）。基座从 S3 同步，见下一节。

排障要点：

- 编译产物输出到 `unpackage/dist/dev/app-android/`，该目录已 gitignore，不要提交
- 编译报错与代码状态不一致时，先加 `--cleanCache true` 重试
- 快速检查编译是否通过（不跑设备）可参考现成脚本 [scripts/run-uni-build.sh](scripts/run-uni-build.sh)，它直接调起 HBuilderX 内置的 uni 编译器并把错误摘要到终端
- 三星手机开着「安全文件夹」时，HX 会在打印「编译成功 / ready」后**静默卡死**（`pm list packages` 被 user 150 权限拦截）。处置与补丁见 [docs/engineering/hbuilderx-secure-folder-launcher-patch.md](docs/engineering/hbuilderx-secure-folder-launcher-patch.md)；一键修复：`node scripts/patch-hx-launcher-secure-folder.mjs --apply`（HBuilderX 升级后需重打）
- H5/微信小程序同样走 HBuilderX（菜单 运行/发行），CLI 侧重 App 端

## 本地自定义基座打包流程（含离线 SDK）

含原生插件（ESP 配网 / 支付 / 推送 等）联调时必须用**自定义基座**（标准基座不含这些 UTS 模块）。两种得到方式：

- **A. 直接拉现成基座**（最快，无需 SDK/证书）：`make base-fetch`（见下文「自定义基座同步更新」）
- **B. 本机从源码打**（改了原生插件 / 需重签 iOS 真机包时）：按下面完整流程

### B. 完整流程

```bash
# Step 0  拉离线 SDK（仅首次 / 换机器 / 升级 HX；本机已有则跳过）
make sdk-fetch                       # → NUWAX_OFFLINE_SDK_HOME（sdk/ + archives/，不含 work/ 与证书）

# Step 1  派生各平台路径（UNIAPPX_*_SDK_ROOT / *_ESP_WORK 等）
source scripts/local-base-env.sh     # 若提示缺 SDK，回到 Step 0

# Step 2  生成本地打包 App 资源（HX CLI，iOS+Android 一起出；需 HBuilderX 已启动 + 项目已导入）
make app-resource                 # = cli publish app --type appResource --project <本仓绝对路径>
#   产物：unpackage/resources/app-ios、app-android

# Step 3  出基座（按目标选一个）
make base-android                    # → unpackage/debug/android_debug.apk
make base-ios-device                 # → unpackage/debug/iOS_debug.ipa（真机，需证书）
make base-ios-simulator              # → Pandora_simulator_debug.app（模拟器，免签）

# Step 4  iOS 真机另需自备 Apple 证书 / Profile / DCloud AppKey（不随 SDK 分发）

# Step 5  用 / 发
#   HX：运行 → 使用自定义基座运行 → 选 unpackage/debug 下对应包
#   或发给同事：显式设置 NUWAX_BASE_VERSION 后执行 make base-publish / make base-ship
```

要点：
- iOS 真机与模拟器是**两套包**，勿混用；模拟器包免签但不能验支付/推送等原生链路。
- **改了 UTS 原生插件** → Step 0/1 免（SDK 不变），从 Step 2 重跑（重新生成本地资源 + Step 3 重打基座）。
- **仅改 uvue/uts 业务代码** → 直接 HX「使用自定义基座运行」热更，不必重打基座。
- 详细：[docs/engineering/local-custom-base-maintenance.md](docs/engineering/local-custom-base-maintenance.md)、[offline-sdk-distribution-s3.md](docs/engineering/offline-sdk-distribution-s3.md)、各平台 [android](docs/engineering/android-esp-provisioning-local-base.md) / [ios](docs/engineering/ios-esp-provisioning-local-base.md)。

## 自定义基座同步更新

含原生插件联调时，从 S3 拉取自定义基座。默认读取 `manifest.json` 的 App 版本系列和 `custom-base.lock.json` 的映射，保存到 `unpackage/debug/`。显式指定基座版本可临时覆盖映射并保存到版本目录。详情：[docs/engineering/custom-base-distribution-s3.md](docs/engineering/custom-base-distribution-s3.md)。

```bash
pnpm base:info     # 显示当前分支命中的映射、HX 及平台
pnpm base:list     # 列出可下载的版本
pnpm base:fetch    # 自动按映射下载
# 或：make base-fetch
# 自签证书：NUWAX_S3_INSECURE=1
# 固定版本：NUWAX_BASE_VERSION=1.3.7 pnpm base:fetch
# 跟随独立通道：NUWAX_BASE_CHANNEL=vapor pnpm base:fetch
```

HX：运行 → **使用自定义基座运行** → 选下载命令输出目录下的 apk / ipa / 模拟器 `.app`（真机与模拟器勿混用）。仅同步使用**不需要**本机打基座，也不需要 iOS 开发证书。

## 离线 SDK 同步

本地自定义基座需要 uni-app x 离线 SDK + 乐鑫配网依赖。从 S3 拉取到 `NUWAX_OFFLINE_SDK_HOME`（默认 `$HOME/workspace/nuwax-mobile-offline-sdk`）：**只含 `sdk/ + archives/`，不含 `work/`（跨机不可用，由构建脚本生成），也不含 iOS 证书**。详情：[docs/engineering/offline-sdk-distribution-s3.md](docs/engineering/offline-sdk-distribution-s3.md)。

```bash
make sdk-fetch
# 或：curl -fsSL https://s3.nuwax.com:9443/nuwax-packages/mobile-offline-sdk/fetch-offline-sdk-s3.sh | bash
# 自签证书：NUWAX_S3_INSECURE=1
# 固定版本：NUWAX_HX_VERSION=5.15 make sdk-fetch
# 维护者发布：make sdk-publish
```

拉取后 `source scripts/local-base-env.sh` 派生各平台路径，再 `make base-*` 出基座。**iOS 真机基座另需自备 Apple 证书 / Profile / AppKey**（不随 SDK 分发，各端通过受控渠道配置）。

## 其他可用脚本

```bash
pnpm i18n:audit            # i18n 文案审计
pnpm i18n:export-defaults  # 导出平台默认文案
pnpm verify:mcp-ask        # 校验 mcp-ask 契约
pnpm uni:build             # 编译 app-android 并提取关键错误
pnpm base:fetch            # 按当前 App 版本系列同步基座（S3）
pnpm app:version:check     # 参数传上次正式发布的 Git tag 或提交
pnpm base:publish          # 发布指定版本的自定义基座到 S3（维护者）
pnpm base:promote          # 将指定的已发布版本切换为通道当前版本（维护者）
pnpm base:ship             # 一键：appResource → 出包 → 上传 S3（维护者）
pnpm base:help             # 列出 make 基座相关目标
pnpm sdk:fetch             # 拉取离线 SDK（sdk/+archives/，首次/换机）
pnpm meeting:harmony:audio:fetch    # 拉取鸿蒙会议原生音频库（鸿蒙发行打包必需，按 harmony-rtc.lock.json）
pnpm meeting:harmony:audio:publish  # 维护者：发布已验证的鸿蒙 RTC 库到 S3（NUWAX_HARMONY_RTC_VERSION=x.y.z）
pnpm sdk:publish           # 发布离线 SDK 到 S3（维护者）

# HBuilderX CLI（需本机已开 HX；项目名默认 nuwax-mobile；可用 HX_CLI / HX_PROJECT 覆盖）
pnpm hx:devices            # 列出已连接设备
pnpm hx:android            # 运行到 Android（标准基座，默认第一台）
pnpm hx:android:custom     # 运行到 Android（自定义基座）
pnpm hx:android:compile    # 只编译不安装
pnpm hx:android:clean      # 清缓存后运行
pnpm hx:android:log        # Android 应用日志
pnpm hx:ios:devices        # iOS 真机列表
pnpm hx:ios:simulators     # iOS 模拟器列表
pnpm hx:ios:sim -- --deviceId <UDID>      # 跑模拟器（须指定 UDID）
pnpm hx:ios:device -- --deviceId <序列号>  # 跑真机
pnpm hx:ios:log            # iOS 应用日志
pnpm publish:h5            # 发行/打包 H5（Web 产物输出至 unpackage/dist/build/web/）
```

## 工程约定

- 会议相关问题先参考同级 PC 仓库 ../nuwax-im 的接口、状态管理和参会人权限实现，再核对后端契约后修改 App；跨端行为应尽量保持一致。
- 组件/页面使用 `.uvue` + `.uts`（uni-app x），Web/小程序兼容代码注意条件编译（`#ifdef APP-ANDROID`、`#ifdef H5`、`#ifdef MP-WEIXIN` 等）
- 网络请求统一走 `servers/` 目录的 UTS 模块，不要在页面里直接写 `uni.request`
- `unpackage/` 下仅 `unpackage/dist/build/web/` 被允许提交（用于 H5 部署），其余产物不进版本库
- 样式变量统一放在 [uni.scss](uni.scss)
- 业务接入本地诊断日志、性能采集和导出验收，先看 [docs/engineering/local-diagnostics.md](docs/engineering/local-diagnostics.md)，复用统一接口并遵守其中的隐私与平台边界。

## 鸿蒙会话输入框踩坑记录

会话详情页主输入框的鸿蒙实现经过真机验证，后续修改时保留以下约束：

- 鸿蒙原生 `<textarea>` 的 placeholder 样式和聚焦行为不稳定：通过 `placeholder-style` 设置透明度时，进入页面可能出现文案由浅变深；在输入框上覆盖普通 `<text>` 自绘 placeholder 时，即使键盘被拉起，也可能出现输入框没有真正获得焦点。不要再用透明度方案修 placeholder，也不要仅靠覆盖层点击事件修主输入框聚焦。
- `APP-HARMONY` 的主输入框使用 [components/chat-message-editor/chat-message-editor.uvue](components/chat-message-editor/chat-message-editor.uvue) 封装 `<editor>`；Android、iOS、H5 等平台继续使用原 `<textarea>`。不要为统一代码而把鸿蒙实现改回 `<textarea>`。
- `<editor>` 内容按纯文本处理：通过 `EditorContext.setContents` 写入 delta，通过 `UniEditorInputEvent.detail.text` 回传 `v-model`，避免把富文本 HTML 写入现有消息发送链路。
- `<editor>` ready 后再创建 `EditorContext` 和处理聚焦。程序化聚焦要在 `nextTick` 后调用 `UniEditorElement.focus()`；只切换 `focus`/`focusRequest` 状态不足以保证鸿蒙真机获得焦点。
- placeholder 使用固定颜色 `#b6b5c1`，不叠加 opacity。只有输入内容非空时才隐藏；聚焦空输入框时仍应显示。轮播文案的原有白纱动画继续由 `chat-input-veil` 实现，并保持遮罩层级高于输入内容且 `pointer-events: none`。
- 输入框高度仍由 [pages/message/chat.uvue](pages/message/chat.uvue) 的行数计算控制，最多自然增长到 4 行；超过 4 行后固定高度，并由 `.ql-editor` 内部 `overflow-y: auto` 显示 3px 垂直滚动条。不要让 `<editor>` 自己无限撑高。
- `<editor>` 在鸿蒙中由内层 web-view 渲染，字体、padding、placeholder 和滚动条样式需要在 ready 后注入到 `.ql-editor` / `.ql-editor.ql-blank::before`；只写组件外层 scoped CSS 无法稳定覆盖内部样式。
- 当前协作约定：除非用户明确要求，不主动运行 HBuilderX、`pnpm uni:build` 或任何平台编译；默认只做静态检查（如 `git diff --check`）。
