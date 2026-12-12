import { expect, it, vi } from "vitest";
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/servers/useRequest", () => ({ default: request }));
import { apiImVoteCreate } from "@/servers/imVote.uts";

it("群投票创建使用已存在的用户态接口并原样发送安全序列化的请求体", async () => {
  const body = '{"groupConvId":1931463741537304579,"title":"投票","options":["A","B"]}';
  request.mockResolvedValueOnce({ code: "0000", data: { id: "1" } });
  await apiImVoteCreate(body);
  expect(request).toHaveBeenCalledWith({ url: "/api/vote/create", method: "POST", data: body, suppressErrorToast: true });
});
