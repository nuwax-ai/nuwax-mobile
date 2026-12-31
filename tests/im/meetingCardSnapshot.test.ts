import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";

const source = readFileSync("components/im-message-cards/chat-meeting-invite-card.uvue", "utf8")
  .split('<script setup lang="uts">')[1].split("</script>")[0]
  .replace(/^\s*import[^;]*;/gm, "");
const code = transformSync(source, { loader: "ts" }).code;

function card(status: number, current: number) {
  let session = "a";
  const scope = {
    defineProps: () => ({ room: "r" }), defineEmits: () => vi.fn(),
    computed: (fn: () => unknown) => ({ get value() { return fn(); } }), ref: (value: unknown) => ({ value }),
    onMounted: vi.fn(), onUnmounted: vi.fn(), watch: vi.fn(), getImSessionStamp: () => session,
    readChatSnapshot: () => ({ status }), saveChatSnapshot: vi.fn(), dropChatSnapshot: vi.fn(),
    apiImMeetingPublicRoomSafe: async () => ({ status: current, passcode: "sample" }),
    apiResCode: () => "ok", SUCCESS_CODE: "ok", apiResData: (value: unknown) => value,
  };
  const state = new Function(...Object.keys(scope), code + ";return {displayStatus, inactive, loadRoomStatus};")(...Object.values(scope));
  return { state, scope, switchSession: () => { session = "b"; } };
}

it("仅预填终态文案，不代替本次入会判断，最新状态生效", async () => {
  const { state, scope } = card(2, 1);
  expect(state.displayStatus.value).toBe(2);
  expect(state.inactive.value).toBe(false);
  await state.loadRoomStatus();
  expect(scope.dropChatSnapshot).toHaveBeenCalledWith("meeting", "r");
  expect(state.displayStatus.value).toBe(-1);
});

it("不从缓存认定可加入，只缓存结束状态，跨账号回包丢弃", async () => {
  const { state, scope } = card(1, 3);
  expect(state.displayStatus.value).toBe(-1);
  await state.loadRoomStatus();
  expect(scope.saveChatSnapshot).toHaveBeenCalledWith("meeting", "r", { status: 3 });
  const old = card(0, 2);
  const pending = old.state.loadRoomStatus();
  old.switchSession();
  await pending;
  expect(old.scope.saveChatSnapshot).not.toHaveBeenCalled();
});
