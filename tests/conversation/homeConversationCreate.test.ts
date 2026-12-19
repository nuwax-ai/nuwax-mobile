import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import {
  PinnedProjectInfo,
  resolvePersonalWorkspacePath,
  resolvePinnedConversationSandboxId,
  showSpaceSelectorForFunctionType,
} from "@/types/interfaces/displayRecommend.uts";

// 执行首页真实发送入口，仅隔离登录、网络、草稿存储与导航等运行时依赖。
const homeSource = readFileSync(
  new URL("../../pages/index/index-content.uvue", import.meta.url),
  "utf8",
);
const start = homeSource.indexOf("  async function handleSendMessage(");
const end = homeSource.indexOf("  // ── 5.9 抽屉 / 登录 ──", start);
if (start < 0 || end <= start) throw new Error("首页发送入口未找到");
const computedCode = ["showHomeComputerSelector", "effectiveHomeComputerId", "showSpaceSelector"].map(name => {
  const computedStart = homeSource.indexOf(`  const ${name} = computed(`);
  const computedEnd = homeSource.indexOf("\n  });", computedStart);
  if (computedStart < 0 || computedEnd <= computedStart) throw new Error(`首页状态未找到：${name}`);
  return homeSource.slice(computedStart, computedEnd + 7);
}).join("\n");
const handlerCode = transformSync(
  `${computedCode}\n${homeSource.slice(start, end)}\n({ send: handleSendMessage, showSpaceSelector });`,
  { loader: "ts" },
).code;

function setup(computerId = "403", path = "/tmp/mobile-project", project: PinnedProjectInfo | null = null, boundComputerId = "") {
  const context = {
    sending: { value: false },
    projectCreating: { value: false },
    normalizeSendPayload: (value: unknown) => value,
    strOf: (value: unknown) => value == null ? "" : String(value),
    collectAttachments: (value: unknown) => value ?? [],
    ensureLoggedIn: vi.fn().mockResolvedValue(true),
    activeAgentId: { value: 1596 },
    activeAgentName: { value: "任务智能体" },
    activeAgentType: { value: "TaskAgent" },
    effectiveTaskAgent: { value: false },
    activeAllowPrivateSandbox: { value: true },
    pinnedNormalProject: { value: project?.projectType === "NormalProject" },
    computed: (getter: () => unknown) => ({ get value() { return getter(); } }),
    activeAgentDetailLoading: { value: false },
    pinnedProjectConfigLoading: { value: false },
    isAgentComputerBound: { value: boundComputerId.length > 0 },
    activeAgentSandboxId: { value: boundComputerId },
    pinnedProject: { value: project },
    selectedRecommend: { value: null as { functionType: string } | null },
    selectedSpaceId: { value: 0 },
    currentComputerId: { value: computerId },
    workspacePath: { value: path },
    tryCreateProjectFlow: vi.fn().mockResolvedValue(false),
    resolvePinnedConversationSandboxId,
    resolvePersonalWorkspacePath,
    showSpaceSelectorForFunctionType,
    apiAgentConversationCreate: vi.fn().mockResolvedValue({ code: "0000", data: { id: 9527 } }),
    apiResCode: (res: { code: string }) => res.code,
    apiResData: (res: { data: unknown }) => res.data,
    apiResMessage: (res: { message?: string }) => res.message ?? "",
    SUCCESS_CODE: "0000",
    parseConversationId: (data: { id: number }) => data.id,
    saveDraft: vi.fn(),
    jumpToAgentDetailPage: vi.fn().mockResolvedValue(undefined),
    resolveAgentType: () => "TaskAgent",
    t: (key: string) => key,
    uni: { showToast: vi.fn() },
    console,
  };
  const handlers = runInNewContext(handlerCode, context) as {
    send: (payload: Record<string, unknown>) => Promise<void>;
    showSpaceSelector: { value: boolean };
  };
  return { ...context, ...handlers };
}

describe("首页选择个人电脑与工作目录后创建会话", () => {
  it.each(["", "366"])("项目外选择个人目录时可选团队空间，绑定电脑为 '%s'", async (boundComputerId) => {
    const page = setup("403", "", null, boundComputerId);
    expect(page.showSpaceSelector.value).toBe(false);
    page.workspacePath.value = "/tmp/team-project";
    expect(page.showSpaceSelector.value).toBe(true);
    page.selectedSpaceId.value = 28;
    await page.send({ messageInfo: "团队目录任务" });
    expect(page.apiAgentConversationCreate).toHaveBeenCalledWith({
      agentId: 1596, devMode: false, sandboxId: boundComputerId.length > 0 ? 366 : 403,
      workspacePath: "/tmp/team-project", spaceId: 28,
    });

    page.workspacePath.value = "";
    expect(page.showSpaceSelector.value).toBe(false);
    await page.send({ messageInfo: "默认目录任务" });
    expect(page.apiAgentConversationCreate.mock.lastCall?.[0]).not.toHaveProperty("spaceId");
  });

  it("切回云电脑后隐藏空间且不发送残留目录和空间", async () => {
    const page = setup("-1", "/tmp/stale");
    page.selectedSpaceId.value = 28;
    expect(page.showSpaceSelector.value).toBe(false);
    await page.send({ messageInfo: "云电脑任务" });
    expect(page.apiAgentConversationCreate).toHaveBeenCalledWith({ agentId: 1596, devMode: false, sandboxId: -1 });
  });

});
