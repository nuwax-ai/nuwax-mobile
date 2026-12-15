import { beforeEach, describe, expect, it } from "vitest";
import { CHAT_TAB_TASK, CHAT_TAB_VOTE, TAB_PREF_KEY, chatTabDefOf, defaultChatTabKeys, isChatTabAllowedIn, readChatTabPrefs, saveChatTabPrefs } from "@/utils/im/chatSubpageTabs.uts";
import { canOpenChatTasks, taskCreationUrl } from "@/utils/taskCenterEntry.uts";

describe("会话任务入口", () => {
  beforeEach(() => {
    uni.removeStorageSync(TAB_PREF_KEY);
    uni.removeStorageSync("nuwax-chat-subpage-tabs-task-v1");
    uni.removeStorageSync("nuwax-chat-subpage-tabs-vote-v1");
  });

  it("迁移旧偏好一次，之后保留用户主动隐藏的选择", () => {
    uni.setStorageSync(TAB_PREF_KEY, JSON.stringify(["messages", "pin", "files"]));
    expect(readChatTabPrefs()).toContain(CHAT_TAB_TASK);
    expect(readChatTabPrefs()).toContain(CHAT_TAB_VOTE);
    saveChatTabPrefs(["messages", "pin", "files"]);
    expect(readChatTabPrefs()).not.toContain(CHAT_TAB_TASK);
    expect(readChatTabPrefs()).not.toContain(CHAT_TAB_VOTE);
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

  it("侧边栏按原型排序：待办日程在置顶之后、投票在文件之后、任务在资料库之后，且投票只在群聊显示", () => {
    expect(defaultChatTabKeys()).toEqual(["messages", "pin", "todo", "schedule", "files", "vote", "library", "task"]);
    const vote = chatTabDefOf(CHAT_TAB_VOTE)!;
    expect(isChatTabAllowedIn(vote, true, false, false)).toBe(true);
    expect(isChatTabAllowedIn(vote, false, false, false)).toBe(false);
    expect(isChatTabAllowedIn(vote, true, false, true)).toBe(false);
  });

  it("示例进入新建页时保留提示词，且不触发发送", () => {
    const prompt = "整理 A&B 的 50% 数据";
    const url = taskCreationUrl(prompt);
    expect(url.split("?")[0]).toBe("/pages/index/index");
    expect(decodeURIComponent(url.split("taskPrompt=")[1])).toBe(prompt);
    expect(taskCreationUrl("")).toBe("/pages/index/index");
  });
});
