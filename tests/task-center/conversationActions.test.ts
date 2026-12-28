import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chooseTaskAction, taskActionLabels } from "@/utils/taskConversationActions.uts";

const mock = vi.hoisted(() => ({
  pin: vi.fn(), archive: vi.fn(), collect: vi.fn(), uncollect: vi.fn(),
  rename: vi.fn(), remove: vi.fn(), emit: vi.fn(), publish: vi.fn(), modal: vi.fn(),
}));
vi.mock("@/servers/conversation", () => ({
  apiAgentConversationPin: mock.pin, apiAgentConversationArchive: mock.archive,
  apiAgentConversationCollect: mock.collect, apiAgentConversationUnCollect: mock.uncollect,
  apiAgentConversationUpdate: mock.rename, apiAgentConversationDelete: mock.remove,
}));
vi.mock("@/utils/i18n", () => ({ t: (key: string) => key, emptyI18nParams: () => ({}) }));
vi.mock("@/utils/drawerTitleSync", () => ({
  captureDrawerTitleContext: () => ({ session: "current" }), publishDrawerTitleChange: mock.publish,
}));
vi.mock("@/utils/im/imSessionScope", () => ({ getImSessionStamp: () => "current" }));
vi.mock("@/utils/eventBus", () => ({ default: { emit: mock.emit } }));
vi.mock("@/types/interfaces/agent", () => ({ AgentConversationUpdateParams: class {} }));

afterEach(() => { vi.unstubAllGlobals(); });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("uni", { showModal: mock.modal, showToast: vi.fn() });
  for (const fn of [mock.pin, mock.archive, mock.collect, mock.uncollect, mock.rename, mock.remove]) {
    fn.mockResolvedValue({ code: "0000" });
  }
});

it("置顶和收藏只在接口成功后切换状态，重复点击只提交一次", async () => {
  chooseTaskAction(10, "a", false, false, false, 0);
  chooseTaskAction(10, "a", false, false, false, 0);
  expect(mock.pin).toHaveBeenCalledExactlyOnceWith(10, true);
  expect(mock.emit).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(mock.emit).toHaveBeenCalledWith(expect.any(String), { id: 10, pinned: true });
  mock.uncollect.mockResolvedValueOnce({ code: "500" });
  chooseTaskAction(10, "a", true, false, true, 2);
  await Promise.resolve();
  expect(mock.uncollect).toHaveBeenCalledWith(10);
  expect(mock.emit).toHaveBeenCalledTimes(1);
  expect(taskActionLabels(true, false, true)[2]).toBe("Mobile.Conversation.unfavorite");
});

it("取消归档确认、取消删除确认及空白名称均不写入，合法改名同步侧栏", async () => {
  for (const action of [1, 4, 3, 3]) chooseTaskAction(12, "a", false, false, false, action);
  const dialogs = mock.modal.mock.calls.map(([opts]) => opts);
  dialogs[0].success({ confirm: false });
  dialogs[1].success({ confirm: false });
  dialogs[2].success({ confirm: true, content: " " });
  expect(mock.archive).not.toHaveBeenCalled();
  expect(mock.remove).not.toHaveBeenCalled();
  expect(mock.rename).not.toHaveBeenCalled();
  dialogs[3].success({ confirm: true, content: " 新名称 " });
  await Promise.resolve();
  expect(mock.publish).toHaveBeenCalledWith("conversation", 12, "新名称", "", expect.anything());
});
