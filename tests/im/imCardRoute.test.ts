import { beforeEach, expect, it, vi } from "vitest";

const ports = vi.hoisted(() => ({
  invite: vi.fn(),
  meeting: vi.fn(),
  chat: vi.fn(),
  repoBlocked: vi.fn(),
  navigate: vi.fn(),
  web: vi.fn(),
  protectedFile: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/constants/config", () => ({ getApiBaseUrl: () => "https://example.com" }));
vi.mock("@/utils/i18n", () => ({ t: (key: string) => key, emptyI18nParams: () => ({}) }));
vi.mock("@/utils/authProtectedFileUrl", () => ({
  isAuthProtectedFileUrl: (url: string) => url.includes("/api/f/"),
  openAuthProtectedLinkUrl: ports.protectedFile,
}));
vi.mock("@/utils/system", () => ({
  isWorkCommercialRepoLinkBlocked: ports.repoBlocked,
  navigateToPageOnce: ports.navigate,
  openInnerWebviewPage: ports.web,
  openNativeHomeChatLink: ports.chat,
  openNativeMeetingInviteLink: ports.meeting,
  openNativeSpaceInviteLink: ports.invite,
}));

import { openImCardLink } from "@/utils/im/imCardRoute.uts";

beforeEach(() => {
  vi.resetAllMocks();
  ports.web.mockReturnValue(true);
  ports.protectedFile.mockResolvedValue(undefined);
  vi.stubGlobal("uni", { ...uni, showToast: ports.toast });
});

it("以字符串传递待办长 ID，未知协议和非法 ID 不送入 WebView", () => {
  openImCardLink(" nuwax://todo?id=7890123456789012345 ");
  expect(ports.navigate).toHaveBeenCalledWith("/pages/todo/todo-detail?id=7890123456789012345");
  openImCardLink("nuwax://todo?id=12&x=34");
  openImCardLink("nuwax://vote?id=12");
  expect(ports.navigate).toHaveBeenCalledTimes(1);
  expect(ports.web).not.toHaveBeenCalled();
  expect(ports.toast).toHaveBeenCalledTimes(2);
});

it("先用已有原生入口处理会议、空间和会话链接", () => {
  ports.invite.mockReturnValueOnce(true);
  openImCardLink("/space/invite");
  expect(ports.invite).toHaveBeenCalledWith("https://example.com/space/invite");
  expect(ports.meeting).not.toHaveBeenCalled();
  ports.meeting.mockReturnValueOnce(true);
  openImCardLink("/instant-message/?meeting=123");
  expect(ports.chat).not.toHaveBeenCalled();
  ports.chat.mockReturnValueOnce(true);
  openImCardLink("/home/chat");
  expect(ports.web).not.toHaveBeenCalled();
});

it("站内文件走受保护预览，外站同名路径走普通 WebView", () => {
  openImCardLink("/api/f/123");
  openImCardLink("//other.example/api/f/123");
  expect(ports.protectedFile).toHaveBeenCalledExactlyOnceWith("https://example.com/api/f/123");
  expect(ports.web).toHaveBeenCalledExactlyOnceWith("https://other.example/api/f/123");
});

it("未授权资料库和打不开的链接有提示", () => {
  ports.repoBlocked.mockReturnValueOnce(true);
  openImCardLink("/repo/doc/123");
  expect(ports.web).not.toHaveBeenCalled();
  expect(ports.toast).toHaveBeenCalledWith({ title: "Mobile.Message.workCommercialRequired", icon: "none" });
  ports.web.mockReturnValueOnce(false);
  openImCardLink("/help");
  expect(ports.toast).toHaveBeenLastCalledWith({ title: "Mobile.Link.openFailed", icon: "none" });
});
