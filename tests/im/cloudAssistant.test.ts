import { afterEach, expect, it } from "vitest";
import { readCloudAssistantInfo } from "@/utils/im/cloudAssistant.uts";
import { PERSONAL_ASSISTANT_LIST } from "@/constants/home.constants.uts";

afterEach(() => {
  uni.removeStorageSync(PERSONAL_ASSISTANT_LIST);
});

it("从本地个人智能体列表取出 paType=assistant 的云助理", () => {
  uni.setStorageSync(PERSONAL_ASSISTANT_LIST, JSON.stringify([
    { id: 11, uid: "bot-1", name: "我的 Bot", paType: "bot" },
    { id: 22, uid: "assistant-1", name: "小云", paType: "assistant" },
  ]));
  const assistant = readCloudAssistantInfo();
  expect(assistant).not.toBeNull();
  expect(assistant!.id).toBe(22);
  expect(assistant!.uid).toBe("assistant-1");
  expect(assistant!.name).toBe("小云");
});

it("列表缺失、损坏或没有 assistant 条目时返回空", () => {
  expect(readCloudAssistantInfo()).toBeNull();
  uni.setStorageSync(PERSONAL_ASSISTANT_LIST, "not-json");
  expect(readCloudAssistantInfo()).toBeNull();
  uni.setStorageSync(PERSONAL_ASSISTANT_LIST, JSON.stringify([{ id: 11, name: "Bot", paType: "bot" }]));
  expect(readCloudAssistantInfo()).toBeNull();
});

it("只要存在 paType=assistant 的条目即视为云助理（用于展示快速创建入口）", () => {
  uni.setStorageSync(PERSONAL_ASSISTANT_LIST, JSON.stringify([
    { id: 22, name: "小云", paType: "assistant" },
  ]));
  const assistant = readCloudAssistantInfo();
  expect(assistant).not.toBeNull();
  expect(assistant!.id).toBe(22);
  expect(assistant!.uid).toBe("");
});
