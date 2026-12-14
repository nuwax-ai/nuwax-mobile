import { beforeEach, describe, expect, it } from "vitest";
import { CHAT_TAB_TASK, TAB_PREF_KEY, chatTabDefOf, defaultChatTabKeys, isChatTabAllowedIn, readChatTabPrefs, saveChatTabPrefs } from "@/utils/im/chatSubpageTabs.uts";
import { canOpenChatTasks, taskCreationUrl } from "@/utils/taskCenterEntry.uts";

describe("会话任务入口", () => {
  beforeEach(() => {
    uni.removeStorageSync(TAB_PREF_KEY);
    uni.removeStorageSync("nuwax-chat-subpage-tabs-task-v1");
  });

  it("迁移旧偏好一次，之后保留用户主动隐藏的选择", () => {
    uni.setStorageSync(TAB_PREF_KEY, JSON.stringify(["messages", "pin", "files"]));
    expect(readChatTabPrefs()).toContain(CHAT_TAB_TASK);
    saveChatTabPrefs(["messages", "pin", "files"]);
    expect(readChatTabPrefs()).not.toContain(CHAT_TAB_TASK);
  });

  it("只在非群聊、非系统通知会话显示任务", () => {
    const task = chatTabDefOf(CHAT_TAB_TASK)!;
    expect(isChatTabAllowedIn(task, false, true, false)).toBe(true);
    expect(isChatTabAllowedIn(task, false, false, false)).toBe(true);
    expect(isChatTabAllowedIn(task, true, false, false)).toBe(false);
    expect(isChatTabAllowedIn(task, false, false, true)).toBe(false);
    expect(canOpenChatTasks(true, false)).toBe(false);
    expect(canOpenChatTasks(false, true)).toBe(false);
    expect(canOpenChatTasks(false, false)).toBe(true);
  });

  it("侧边栏按原型将任务放在资料库之后", () => {
    expect(defaultChatTabKeys()).toEqual(["messages", "pin", "files", "library", "task"]);
  });

  it("示例进入新建页时保留提示词，且不触发发送", () => {
    const prompt = "整理 A&B 的 50% 数据";
    const url = taskCreationUrl(prompt);
    expect(url.split("?")[0]).toBe("/pages/index/index");
    expect(decodeURIComponent(url.split("taskPrompt=")[1])).toBe(prompt);
    expect(taskCreationUrl("")).toBe("/pages/index/index");
  });
});
