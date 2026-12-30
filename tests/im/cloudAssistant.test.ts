import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ apiPersonalAgentList: vi.fn() }));
vi.mock("@/servers/personalAgent", () => ({
  apiPersonalAgentList: mocks.apiPersonalAgentList,
  PA_TYPE_ASSISTANT: "assistant",
}));
vi.mock("@/servers/account", () => ({ apiTenantConfig: vi.fn() }));
vi.mock("@/servers/agentDev", () => ({ apiPublishedAgentInfo: vi.fn() }));

import { ensureCloudAssistantCache, readCloudAssistantInfo, readQuickCreateAgent } from "@/utils/im/cloudAssistant.uts";
import { PERSONAL_ASSISTANT_LIST, TENANT_CONFIG_INFO } from "@/constants/home.constants.uts";

afterEach(() => {
  uni.removeStorageSync(PERSONAL_ASSISTANT_LIST);
  uni.removeStorageSync(TENANT_CONFIG_INFO);
  uni.removeStorageSync("IM_DEFAULT_AGENT_NAME_33");
  mocks.apiPersonalAgentList.mockReset();
});

it("从本地个人智能体列表取出 paType=assistant 的云助理", () => {
  uni.setStorageSync(PERSONAL_ASSISTANT_LIST, JSON.stringify([
    { id: 11, uid: "bot-1", name: "我的 Bot", paType: "bot" },
    { id: 22, uid: "assistant-1", name: "小云", paType: "assistant" },
  ]));
  expect(readCloudAssistantInfo()).toMatchObject({ id: 22, uid: "assistant-1", name: "小云" });
});

it("列表缺失、损坏或没有 assistant 条目时返回空", () => {
  expect(readCloudAssistantInfo()).toBeNull();
  uni.setStorageSync(PERSONAL_ASSISTANT_LIST, "not-json");
  expect(readCloudAssistantInfo()).toBeNull();
  uni.setStorageSync(PERSONAL_ASSISTANT_LIST, JSON.stringify([{ id: 11, name: "Bot", paType: "bot" }]));
  expect(readCloudAssistantInfo()).toBeNull();
});

it("缓存中的助理缺少 uid 时仍可识别，无须再请求", async () => {
  uni.setStorageSync(PERSONAL_ASSISTANT_LIST, JSON.stringify([
    { id: 22, name: "小云", paType: "assistant" },
  ]));
  expect(readCloudAssistantInfo()).toMatchObject({ id: 22, uid: "" });
  await ensureCloudAssistantCache();
  expect(mocks.apiPersonalAgentList).not.toHaveBeenCalled();
});

it("本地缓存没有云助理时兜底请求一次并回写缓存", async () => {
  uni.setStorageSync(PERSONAL_ASSISTANT_LIST, JSON.stringify([{ id: 11, name: "Bot", paType: "bot" }]));
  mocks.apiPersonalAgentList.mockResolvedValue({
    code: "0000",
    data: [{ id: 22, uid: "assistant-1", name: "小云", paType: "assistant" }],
  });
  await ensureCloudAssistantCache();
  expect(mocks.apiPersonalAgentList).toHaveBeenCalledTimes(1);
  expect(mocks.apiPersonalAgentList).toHaveBeenCalledWith("assistant");
  expect(readCloudAssistantInfo()?.id).toBe(22);
});


it("快速创建优先使用云助理，不受默认智能体配置影响", () => {
  uni.setStorageSync(PERSONAL_ASSISTANT_LIST, JSON.stringify([
    { id: 22, uid: "assistant-1", name: "小云", paType: "assistant" },
  ]));
  uni.setStorageSync(TENANT_CONFIG_INFO, JSON.stringify({
    defaultIMAgentConfig: [{ agentId: 33, userId: 303 }],
  }));
  expect(readQuickCreateAgent()).toMatchObject({
    id: 22, uid: "assistant-1", name: "小云", fromDefaultConfig: false,
  });
});

it("没有云助理时使用租户 defaultIMAgentConfig 中带 agentId 的智能体兜底", () => {
  uni.setStorageSync(PERSONAL_ASSISTANT_LIST, JSON.stringify([{ id: 11, name: "Bot", paType: "bot" }]));
  uni.setStorageSync("IM_DEFAULT_AGENT_NAME_33", "小夏");
  uni.setStorageSync(TENANT_CONFIG_INFO, JSON.stringify({
    defaultIMAgentConfig: JSON.stringify([{ agentId: 33, userId: 303 }]),
  }));
  expect(readQuickCreateAgent()).toMatchObject({
    id: 33, uid: "303", name: "小夏", fromDefaultConfig: true,
  });
});

it("云助理与 defaultIMAgentConfig 都无效时没有快速创建目标", () => {
  expect(readQuickCreateAgent()).toBeNull();
  uni.setStorageSync(TENANT_CONFIG_INFO, JSON.stringify({ defaultIMAgentConfig: [] }));
  expect(readQuickCreateAgent()).toBeNull();
  uni.setStorageSync(TENANT_CONFIG_INFO, JSON.stringify({ defaultIMAgentConfig: [{ agentId: 0 }] }));
  expect(readQuickCreateAgent()).toBeNull();
});
