import { expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ send: vi.fn(), emit: vi.fn(), uuid: vi.fn(() => "idempotency-1"), stamp: "session-a" }));
vi.mock("@/servers/im", () => ({ apiImSendVoteRef: state.send }));
vi.mock("@/utils/common", () => ({ generateUUID: state.uuid }));
vi.mock("@/utils/im/imSessionScope", () => ({ getImSessionStamp: () => state.stamp }));
vi.mock("@/utils/eventBus", () => ({ default: { emit: state.emit } }));
import { sendImVoteReference } from "@/utils/im/imVoteRefSend";
import { IM_VOTE_REF_SENT } from "@/utils/im/imDataCardRef";

it("发送结果不确定时复用幂等键，确认成功后通知目标聊天刷新", async () => {
  state.send.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ code: "0000" });
  await expect(sendImVoteReference("101", "202")).rejects.toThrow("offline");
  expect(state.emit).not.toHaveBeenCalled();
  await sendImVoteReference("101", "202");
  expect(state.send.mock.calls).toEqual([["101", "202", "idempotency-1"], ["101", "202", "idempotency-1"]]);
  expect(state.emit).toHaveBeenCalledWith(IM_VOTE_REF_SENT, expect.objectContaining({ convId: "101" }));
});

it("切换账号后的旧发送响应不通知新会话", async () => {
  state.emit.mockClear();
  let finish!: (value: unknown) => void;
  state.send.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const pending = sendImVoteReference("301", "302");
  state.stamp = "session-b";
  finish({ code: "0000" });
  await pending;
  expect(state.emit).not.toHaveBeenCalled();
});
