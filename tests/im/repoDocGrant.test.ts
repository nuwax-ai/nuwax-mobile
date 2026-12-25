import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  pageBySlug: vi.fn(),
  grantUser: vi.fn(),
  shareSpaces: vi.fn(),
  convDetail: vi.fn(),
  conversations: vi.fn(),
  convCache: null as { records: Record<string, unknown>[] } | null,
  subjectType: 0,
  myUserId: "1",
}));

vi.mock("@/servers/repo", () => ({
  apiRepoPageBySlug: api.pageBySlug,
  apiRepoGrantMentionAccess: api.grantUser,
  apiRepoShareToSpaces: api.shareSpaces,
}));
vi.mock("@/servers/im", () => ({
  apiImConvDetail: api.convDetail,
  apiImConversations: api.conversations,
}));
vi.mock("@/utils/imNoticeBar", () => ({ getMyUserIdSync: () => api.myUserId }));
vi.mock("@/utils/im/imListCache", () => ({
  readImConvCache: () => api.convCache,
  readCachedContactSubjectType: () => api.subjectType,
}));

import {
  extractRepoDocSlugs,
  grantRepoDocAccessAfterSend,
  REPO_DOC_GROUP_PERM_BITS,
} from "@/utils/repoDocGrant";

const slug = "xcCBum7Kqz4TVJYU";
const docText = `看看 /repo/doc/${slug}`;

async function flushGrant(): Promise<void> {
  await vi.waitFor(() => {
    expect(api.pageBySlug.mock.calls.length + api.grantUser.mock.calls.length + api.shareSpaces.mock.calls.length).toBeGreaterThan(0);
  });
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  api.pageBySlug.mockReset();
  api.grantUser.mockReset();
  api.shareSpaces.mockReset();
  api.convDetail.mockReset();
  api.conversations.mockReset();
  api.convCache = null;
  api.subjectType = 0;
  api.myUserId = "1";
  api.pageBySlug.mockResolvedValue({ code: "0000", data: { id: 1886, spaceId: 42 } });
  api.grantUser.mockResolvedValue({ code: "0000" });
  api.shareSpaces.mockResolvedValue({ code: "0000" });
  api.convDetail.mockResolvedValue({ code: "0000", data: {} });
  api.conversations.mockResolvedValue({ code: "0000", data: { records: [] } });
});

describe("extractRepoDocSlugs", () => {
  it("抽出资料库文档 key，绝对地址和 query 都能识别", () => {
    expect(extractRepoDocSlugs(`https://agent.nuwax.com/repo/doc/${slug}?x=1`)).toEqual([slug]);
  });
});

describe("grantRepoDocAccessAfterSend", () => {
  it("真人单聊：先按 slug 查文档 id，再给对端用户授权", async () => {
    grantRepoDocAccessAfterSend(docText, "7001", 1, "", "39", false, false);
    await flushGrant();
    expect(api.pageBySlug).toHaveBeenCalledWith(slug, "", true);
    expect(api.grantUser).toHaveBeenCalledWith("1886", "39");
    expect(api.shareSpaces).not.toHaveBeenCalled();
  });

  it("群聊：shares/spaces 使用会话空间 id，不用文档接口返回的 spaceId", async () => {
    grantRepoDocAccessAfterSend(docText, "7100", 2, "53269189", "", false, false);
    await flushGrant();
    expect(api.pageBySlug).toHaveBeenCalledWith(slug, "", true);
    expect(api.shareSpaces).toHaveBeenCalledWith("1886", "53269189", REPO_DOC_GROUP_PERM_BITS);
    expect(api.grantUser).not.toHaveBeenCalled();
  });

  it("群聊缺少空间 id 时，从会话列表接口补齐", async () => {
    api.conversations.mockResolvedValue({
      code: "0000",
      data: { records: [{ convId: "7100", convType: 2, spaceId: "53269189" }] },
    });
    grantRepoDocAccessAfterSend(docText, "7100", 2, "", "", false, false);
    await vi.waitFor(() => expect(api.shareSpaces).toHaveBeenCalled());
    expect(api.conversations).toHaveBeenCalledWith("", 50, true, true);
    expect(api.shareSpaces).toHaveBeenCalledWith("1886", "53269189", 17);
  });

  it("文档空间与群空间相同则只查不分享", async () => {
    grantRepoDocAccessAfterSend(docText, "7100", 2, "42", "", false, false);
    await flushGrant();
    expect(api.shareSpaces).not.toHaveBeenCalled();
  });

  it("智能体单聊不授权", async () => {
    grantRepoDocAccessAfterSend(docText, "7001", 1, "", "39", true, false);
    await Promise.resolve();
    await Promise.resolve();
    expect(api.pageBySlug).not.toHaveBeenCalled();
    expect(api.grantUser).not.toHaveBeenCalled();
  });

  it("查文档完成前不调用授权接口", async () => {
    let releaseLookup: ((value: unknown) => void) | null = null;
    api.pageBySlug.mockImplementation(() => new Promise((resolve) => {
      releaseLookup = resolve;
    }));
    grantRepoDocAccessAfterSend(docText, "7001", 1, "", "39", false, false);
    await vi.waitFor(() => expect(api.pageBySlug).toHaveBeenCalled());
    expect(api.grantUser).not.toHaveBeenCalled();
    expect(api.shareSpaces).not.toHaveBeenCalled();
    releaseLookup!({ code: "0000", data: { id: 1886, spaceId: 42 } });
    await vi.waitFor(() => expect(api.grantUser).toHaveBeenCalledWith("1886", "39"));
  });
});
