import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  userInfo: vi.fn(), assistantList: vi.fn(), commercial: vi.fn(),
}));
vi.mock("@/utils/authSession", () => ({
  hasLoginSession: () => Boolean(uni.getStorageSync("ACCESS_TOKEN")),
}));
vi.mock("@/servers/account", () => ({ apiUserInfo: mock.userInfo }));
vi.mock("@/servers/personalAgent", () => ({ apiPersonalAgentList: mock.assistantList, PA_TYPE_ASSISTANT: "assistant" }));
vi.mock("@/utils/workCommercial", () => ({ readCachedWorkCommercialEdition: mock.commercial }));

const keys = ["ACCESS_TOKEN", "ACCESS_TOKEN_ORIGIN", "AUTH_SESSION_ID", "profile_setup_pending",
  "profile_setup_resume_url", "profile_setup_assistant_only", "PERSONAL_ASSISTANT_LIST", "TENANT_CONFIG_INFO"];

beforeEach(() => {
  vi.resetModules();
  for (const key of keys) uni.removeStorageSync(key);
  mock.userInfo.mockReset().mockResolvedValue({ code: "0000", data: { nickName: "老用户" } });
  mock.assistantList.mockReset().mockResolvedValue({ code: "0000", data: [] });
  mock.commercial.mockReset().mockReturnValue(true);
});

async function setup() {
  const guide = await import("@/utils/loginGuide.uts");
  const gate = await import("@/utils/profileSetupGate.uts");
  const { getAuthSessionIdentity } = await import("@/utils/authSessionIdentity.uts");
  // 执行首页真实的引导判断与跳转函数，接口和 storage 使用上面的测试环境。
  const source = readFileSync("components/main-tab-content/main-tab-content.uvue", "utf8");
  const body = (name: string) => {
    const start = source.search(new RegExp(`^  function ${name}\\(`, "m"));
    if (start < 0) throw new Error(`Missing ${name}`);
    return source.slice(start, source.indexOf("\n  }", start) + 4);
  };
  const navigateTo = vi.fn();
  const context = {
    ...guide, ...gate, getAuthSessionIdentity,
    readCachedWorkCommercialEdition: mock.commercial,
    resolveWorkCommercialBlocked: () => Promise.resolve(false),
    contentMounted: true, props: { visible: true }, isAppInBackground: () => false,
    uni: { ...uni, navigateTo },
  };
  const script = `let loginGuidePrompting = false, loginGuideChecking = false;\n${[
    "resolveGuideCommercialAuthorized", "navigateToLoginGuide", "promptLoginGuide",
  ].map(body).join("\n")}\nreturn { promptLoginGuide };`;
  const page = new Function(...Object.keys(context), transformSync(script, { loader: "ts" }).code)(...Object.values(context));
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  return { guide, gate, page, navigateTo, flush };
}

function signedIn(session = "session-a") {
  uni.setStorageSync("ACCESS_TOKEN", "old-token");
  uni.setStorageSync("AUTH_SESSION_ID", session);
}

it("覆盖升级保留登录态：无助理时从首页查询接口并进入创建助理", async () => {
  signedIn();
  const f = await setup();
  f.page.promptLoginGuide();
  await f.flush();
  expect(mock.assistantList).toHaveBeenCalledExactlyOnceWith("assistant");
  expect(f.navigateTo).toHaveBeenCalledOnce();
  expect(f.navigateTo.mock.calls[0][0].url).toContain("step=2&assistant=1");
  expect(f.gate.peekLoginCheckPending()).toBe(true);
});

it("已有助理时跳过引导，且同一进程的多次首页展示不重复查询", async () => {
  signedIn();
  mock.userInfo.mockResolvedValue({ code: "0000", data: { nickName: "" } });
  mock.assistantList.mockResolvedValue({ code: "0000", data: [{ paType: "assistant" }] });
  const f = await setup();
  f.page.promptLoginGuide(); await f.flush();
  f.page.promptLoginGuide(); await f.flush();
  expect(mock.assistantList).toHaveBeenCalledOnce();
  expect(f.navigateTo).not.toHaveBeenCalled();
  expect(f.gate.peekLoginCheckPending()).toBe(false);
});

it("接口失败不误判为已有助理，返回首页时重试", async () => {
  signedIn();
  mock.assistantList.mockRejectedValueOnce(new Error("offline"));
  const f = await setup();
  f.page.promptLoginGuide(); await f.flush();
  expect(f.navigateTo).not.toHaveBeenCalled();
  expect(f.gate.peekLoginCheckPending()).toBe(true);
  f.page.promptLoginGuide(); await f.flush();
  expect(mock.assistantList).toHaveBeenCalledTimes(2);
  expect(f.navigateTo).toHaveBeenCalledOnce();
});

it("重启时通过接口复核未完成引导，助理已在别处创建则不再跳转", async () => {
  signedIn();
  uni.setStorageSync("profile_setup_pending", "1");
  uni.setStorageSync("profile_setup_resume_url", "/pages/login-guide/login-guide?step=2&assistant=1&nick=1");
  mock.assistantList.mockResolvedValue({ code: "0000", data: [{ paType: "assistant" }] });
  const f = await setup();
  f.page.promptLoginGuide(); await f.flush();
  expect(mock.assistantList).toHaveBeenCalledOnce();
  expect(f.navigateTo).not.toHaveBeenCalled();
  expect(f.gate.peekLoginCheckPending()).toBe(false);
});

it("非商业版不查询助理，切换账号后会为新会话检查", async () => {
  signedIn();
  mock.commercial.mockReturnValue(false);
  const f = await setup();
  f.page.promptLoginGuide(); await f.flush();
  expect(mock.assistantList).not.toHaveBeenCalled();
  uni.setStorageSync("AUTH_SESSION_ID", "session-b");
  mock.commercial.mockReturnValue(true);
  f.page.promptLoginGuide(); await f.flush();
  expect(mock.assistantList).toHaveBeenCalledOnce();
  expect(f.navigateTo).toHaveBeenCalledOnce();
});

it("账号切换时旧请求返回不会跳转或覆盖新账号助理缓存", async () => {
  signedIn();
  let finishOld!: (value: unknown) => void;
  mock.assistantList.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
  const f = await setup();
  f.page.promptLoginGuide(); await f.flush();
  uni.setStorageSync("AUTH_SESSION_ID", "session-b");
  uni.setStorageSync("PERSONAL_ASSISTANT_LIST", "new-account-cache");
  finishOld({ code: "0000", data: [{ paType: "assistant" }] });
  await f.flush();
  expect(f.navigateTo).not.toHaveBeenCalled();
  expect(uni.getStorageSync("PERSONAL_ASSISTANT_LIST")).toBe("new-account-cache");
  f.page.promptLoginGuide(); await f.flush();
  expect(f.navigateTo).toHaveBeenCalledOnce();
});

it("正常登录的昵称引导仍按原流程执行", async () => {
  signedIn();
  mock.userInfo.mockResolvedValue({ code: "0000", data: { nickName: "" } });
  const f = await setup();
  f.gate.markLoginCheckPending();
  f.page.promptLoginGuide(); await f.flush();
  expect(f.navigateTo.mock.calls[0][0].url).toContain("step=1&assistant=1");
});

it("下次冷启动重新以接口为准，不把此前检查当成永久完成", async () => {
  signedIn();
  mock.assistantList.mockResolvedValueOnce({ code: "0000", data: [{ paType: "assistant" }] });
  const first = await setup();
  first.page.promptLoginGuide(); await first.flush();
  expect(first.navigateTo).not.toHaveBeenCalled();
  vi.resetModules();
  const restarted = await setup();
  restarted.page.promptLoginGuide(); await restarted.flush();
  expect(mock.assistantList).toHaveBeenCalledTimes(2);
  expect(restarted.navigateTo).toHaveBeenCalledOnce();
});

it("助理接口返回异常数据时不误触发创建，等待重试", async () => {
  signedIn();
  mock.assistantList.mockResolvedValueOnce({ code: "0000", data: null });
  const f = await setup();
  f.page.promptLoginGuide(); await f.flush();
  expect(f.navigateTo).not.toHaveBeenCalled();
  expect(f.gate.peekLoginCheckPending()).toBe(true);
  f.page.promptLoginGuide(); await f.flush();
  expect(f.navigateTo).toHaveBeenCalledOnce();
});


it("租户关闭助理时跳过所有引导并清除未完成状态，重新开启后恢复", async () => {
  signedIn();
  uni.setStorageSync("TENANT_CONFIG_INFO", JSON.stringify({ paEnabled: false }));
  mock.userInfo.mockResolvedValue({ code: "0000", data: { nickName: "" } });
  const f = await setup();
  f.gate.markLoginCheckPending();
  f.guide.prefetchLoginGuideStep();
  f.page.promptLoginGuide(); await f.flush();
  expect(mock.userInfo).not.toHaveBeenCalled();
  expect(mock.assistantList).not.toHaveBeenCalled();
  expect(f.navigateTo).not.toHaveBeenCalled();
  expect(f.gate.peekLoginCheckPending()).toBe(false);
  uni.setStorageSync("TENANT_CONFIG_INFO", JSON.stringify({ paEnabled: true }));
  f.gate.markLoginCheckPending();
  f.page.promptLoginGuide(); await f.flush();
  expect(f.navigateTo.mock.calls[0][0].url).toContain("step=1&assistant=1");
});

it("助理请求进行中关闭开关时不进入引导", async () => {
  signedIn();
  let finish!: (value: unknown) => void;
  mock.assistantList.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const f = await setup();
  f.page.promptLoginGuide(); await f.flush();
  uni.setStorageSync("TENANT_CONFIG_INFO", JSON.stringify({ paEnabled: false }));
  finish({ code: "0000", data: [] });
  await f.flush();
  expect(f.navigateTo).not.toHaveBeenCalled();
  expect(f.gate.peekLoginCheckPending()).toBe(false);
});
