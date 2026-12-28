import { expect, it } from "vitest";
import { loadUtsClass } from "./runtimeHarness";
import { ImQuickCreateRange } from "@/utils/im/imQuickCreate.uts";
import { findImCreationEntry, imChatPlusActions } from "@/utils/im/imCreationEntries.uts";

function createComposer(group = true, features: Record<string, boolean> = {}, assistant = false) {
  const Composer = loadUtsClass("pages/message/components/chat-view-runtime/chat-composer.uts", "ChatComposer", {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    ImQuickCreateRange,
    findImCreationEntry,
    imChatPlusActions,
    isWorkCommercialBlockedSync: () => false,
    isTenantFeatureEnabled: (key: string) => features[key] !== false,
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
      isAgentPeerConversation: () => assistant,
      isBotCreationHost: () => assistant,
      isSelfP2p: { value: false },
      isSystemConvLike: { value: false },
    },
    keyboard: { safeBottomPx: { value: 20 } },
    gestures: { pageTapSwallowed: () => false },
  });
}

function touch(x: number, y = 0, identifier = 0) {
  return { clientX: x, clientY: y, identifier };
}

it("群聊保留入口顺序，每页最多八项，左右滑动时面板高度固定", () => {
  const composer = createComposer();
  composer.plusPanelWidthPx.value = 360;
  const pages = composer.plusPanelPages.value;
  const visibleActions = () => pages[composer.plusPanelPageIndex.value].map((tile: { action: string }) => tile.action);
  const height = composer.plusSlotPx.value;
  expect(composer.plusPanelPageCount.value).toBe(2);
  expect(visibleActions()).toEqual(["album", "camera", "call", "file", "location", "vote", "todo", "schedule"]);

  composer.startPlusPanelTouch({ touches: [], changedTouches: [touch(100)] });
  composer.movePlusPanelTouch({ touches: [touch(70)] });
  expect(composer.plusPanelOffsetPx.value).toBe(-30);
  expect(composer.plusPanelDragging.value).toBe(true);
  expect(composer.plusPanelPageIndex.value).toBe(0);
  composer.endPlusPanelTouch({ changedTouches: [touch(45)] });
  expect(composer.plusPanelOffsetPx.value).toBe(-360);
  expect(composer.plusPanelDragging.value).toBe(false);
  expect(visibleActions()).toEqual(["library"]);
  expect(composer.plusSlotPx.value).toBe(height);
  expect(composer.plusPanelClickBlocked()).toBe(true);

  composer.startPlusPanelTouch({ touches: [touch(90)] });
  composer.movePlusPanelTouch({ touches: [touch(30)] });
  expect(composer.plusPanelOffsetPx.value).toBe(-360);
  composer.endPlusPanelTouch({ changedTouches: [touch(30)] });
  expect(composer.plusPanelPageIndex.value).toBe(1);

  composer.startPlusPanelTouch({ touches: [touch(40)] });
  composer.movePlusPanelTouch({ touches: [touch(70)] });
  expect(composer.plusPanelOffsetPx.value).toBe(-330);
  composer.endPlusPanelTouch({ changedTouches: [touch(70)] });
  expect(composer.plusPanelOffsetPx.value).toBe(-360);
  expect(composer.plusPanelPageIndex.value).toBe(1);

  composer.startPlusPanelTouch({ touches: [touch(40)] });
  composer.endPlusPanelTouch({ changedTouches: [touch(95)] });
  expect(composer.plusPanelOffsetPx.value).toBe(0);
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
  expect(composer.plusPanelPages.value[0]).toHaveLength(8);
  expect(composer.plusPanelPageCount.value).toBe(1);
  expect(composer.plusSlotPx.value).toBe(composer.plusPanelGridPx.value + 10 + 20);
});


it("每次展开加号面板重新读取租户开关", () => {
  const features: Record<string, boolean> = { videoEnabled: false, paEnabled: false };
  const composer = createComposer(false, features, true);
  composer.rejectIfMuted = () => false;
  composer.setPanel = (mode: string) => { composer.panelMode.value = mode; };
  composer.refreshCreationAssistant = () => {};
  composer.refreshQuickCreateAssistant = () => {};
  composer.togglePlusPanel();
  let actions = composer.plusPanelTiles.value.map((tile: { action: string }) => tile.action);
  expect(actions).not.toContain("call");
  expect(actions).not.toContain("bot");
  composer.togglePlusPanel();
  features.videoEnabled = true;
  features.paEnabled = true;
  composer.togglePlusPanel();
  actions = composer.plusPanelTiles.value.map((tile: { action: string }) => tile.action);
  expect(actions).toContain("call");
  expect(actions).toContain("bot");
});
