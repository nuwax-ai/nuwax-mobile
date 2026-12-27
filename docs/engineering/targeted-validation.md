# 移动端定向验证

从仓库根目录执行。已知目标时直接跑测试文件，改动分散时按路径选测。

```sh
pnpm exec vitest run tests/im/connectionRecovery.test.ts
pnpm test:related
pnpm test:related -- pages/message/components/chat-view-runtime/chat-attachments.uts
pnpm test:related -- --plan utils/im/imChatCache.uts
```

- 不传路径时读取相对 HEAD 的暂存、未暂存和未跟踪文件。多人共用工作区时显式传本次路径。
- `--plan` 展示动态引用与保守纳入的测试，实际运行还会检查 Vitest 静态依赖。只改独立测试文件时可直接运行（`direct: true`）。普通文档跳过，`docs/legal/` 属于构建输入。无匹配返回非零，需人工补选。
- 读取源码时首参优先写完整的仓库相对路径。动态读取和子进程可在调用处列出所有实际输入，包括间接依赖，如 `execFileSync(/* @test-inputs scripts/packaging/android manifest.json */ cmd, args)`。目录含子目录，路径用空格分隔。只读测试自己生成的临时文件可用 `readFileSync(/* @fixture */ tmpFile)`。声明仅作用于本次调用，未知或路径失效时保守纳入。变更脚本依赖时同步核对声明。
- 提交前的质量门和全量回归条件见 [AGENTS.md](../../AGENTS.md#验证)。修改选测或 CI 分流时加跑 `node --test scripts/test-related.test.mjs scripts/ci-change-scope.test.cjs`。Node 测试只覆盖模拟环境，设备和发布另行验收。

## 常用测试入口

下表列的是 `tests/` 下的示例，文件后缀均为 `.test.ts`。按改动选择，避免整组重复运行。

| 范围 | 目录 | 示例 |
| --- | --- | --- |
| 智能体会话 | conversation/ | conversationStreamRecovery、conversationSandboxSelection、markdownCodeBlock |
| IM 同步、推送 | im/ | connectionRecovery、syncBatch、lifecycle、pushPreference、pushBindingSwitch |
| IM 媒体 | im/ | chatStagedMedia、localVideoPreview、chatImagePreview、chatVideoCoverLayout |
| 通话和会议 | voip/ | callManager、callState、harmonyMeetingStage、harmonyPush、pushSend |
| 登录和邀请 | 根目录 | authIdp、authIdpRequest、qrLogin、qrLoginPage、scanRouter、spaceInvitePage、imInviteEntry |
| Android 构建配置 | packaging/、voip/ | androidNetworkSecurityConfig、unipushBuild |

MCP Ask 和 OpenUI 契约分别用 `pnpm verify:mcp-ask` 和 `pnpm verify:openui`。
