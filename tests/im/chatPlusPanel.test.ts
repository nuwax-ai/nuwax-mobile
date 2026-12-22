import { expect, it } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { ImQuickCreateRange } from "@/utils/im/imQuickCreate.uts";
import { findImCreationEntry, imChatPlusActions } from "@/utils/im/imCreationEntries.uts";

function createComposer(group = true) {
  const Composer = loadUtsClass("pages/message/components/chat-view-runtime/chat-composer.uts", "ChatComposer", {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    ImQuickCreateRange,
    findImCreationEntry,
    imChatPlusActions,
    isWorkCommercialBlockedSync: () => false,
    readDefaultIMAgentId: () => 0,
    readDefaultIMAgentUserId: () => "",
    readCachedTenantConfig: () => null,
    chatTodoComposeOn: { value: false },
  }, "APP-ANDROID");
  return new Composer({
    session: {
      convType: { value: group ? 2 : 1 },
      isGroupLike: { value: group },
      peerTag: { value: "" },
      isAgentPeerConversation: () => false,
      isBotCreationHost: () => false,
      isSelfP2p: { value: false },
      isSystemConvLike: { value: false },
    },
    keyboard: { safeBottomPx: { value: 20 } },
  });
}

function touch(x: number, y = 0, identifier = 0) {
  return { clientX: x, clientY: y, identifier };
}

it("群聊保留入口顺序，每页最多八项，左右滑动时面板高度固定", () => {
  const composer = createComposer();
  const visibleActions = () => composer.plusPanelVisibleTiles.value.map((tile: { action: string }) => tile.action);
  const height = composer.plusSlotPx.value;
  expect(composer.plusPanelPageCount.value).toBe(2);
  expect(visibleActions()).toEqual(["album", "camera", "call", "file", "library", "location", "vote", "todo"]);

  composer.startPlusPanelTouch({ touches: [], changedTouches: [touch(100)] });
  composer.endPlusPanelTouch({ changedTouches: [touch(45)] });
  expect(visibleActions()).toEqual(["schedule"]);
  expect(composer.plusSlotPx.value).toBe(height);
  expect(composer.plusPanelClickBlocked()).toBe(true);

  composer.startPlusPanelTouch({ touches: [touch(90)] });
  composer.endPlusPanelTouch({ changedTouches: [touch(30)] });
  expect(composer.plusPanelPageIndex.value).toBe(1);

  composer.startPlusPanelTouch({ touches: [touch(40)] });
  composer.endPlusPanelTouch({ changedTouches: [touch(95)] });
  expect(composer.plusPanelPageIndex.value).toBe(0);

  composer.startPlusPanelTouch({ touches: [touch(50)] });
  composer.endPlusPanelTouch({ changedTouches: [touch(52)] });
  expect(composer.plusPanelClickBlocked()).toBe(false);
  composer.selectPlusPanelPage(1);
  composer.resetPlusPanelPage();
  expect(composer.plusPanelPageIndex.value).toBe(0);
});

it("纵滑、取消和多指触摸不翻页或触发入口", () => {
  const composer = createComposer();
  composer.startPlusPanelTouch({ touches: [touch(100)] });
  composer.endPlusPanelTouch({ changedTouches: [touch(50, 70)] });
  expect(composer.plusPanelPageIndex.value).toBe(0);
  expect(composer.plusPanelClickBlocked()).toBe(true);

  composer.startPlusPanelTouch({ touches: [touch(100)] });
  composer.movePlusPanelTouch({ touches: [touch(40)] });
  composer.cancelPlusPanelTouch();
  composer.endPlusPanelTouch({ changedTouches: [touch(40)] });
  expect(composer.plusPanelPageIndex.value).toBe(0);
  expect(composer.plusPanelClickBlocked()).toBe(true);

  composer.startPlusPanelTouch({ touches: [touch(100)] });
  composer.startPlusPanelTouch({ touches: [touch(40, 0, 1)] });
  composer.endPlusPanelTouch({ changedTouches: [touch(40)] });
  expect(composer.plusPanelPageIndex.value).toBe(0);
  expect(composer.plusPanelClickBlocked()).toBe(true);
});

it("恰好八个入口时使用单页，面板高度不含页码圆点", () => {
  const composer = createComposer(false);
  expect(composer.plusPanelVisibleTiles.value).toHaveLength(8);
  expect(composer.plusPanelPageCount.value).toBe(1);
  expect(composer.plusSlotPx.value).toBe(composer.plusPanelGridPx.value + 10 + 20);
});
