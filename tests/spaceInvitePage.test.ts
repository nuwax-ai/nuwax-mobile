import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import { spaceInvitePageUrl } from "../utils/spaceInvite.uts";

const source = readFileSync(
  "subpackages/pages/space-invite/space-invite.uvue",
  "utf8",
)
  .split('<script setup lang="uts">')[1]
  .split("</script>")[0];
const active = {
  status: "Active",
  spaceId: "1140",
  spaceName: "学校团队",
  joined: false,
};
const ok = (data: unknown) => ({ code: "0000", data });
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup(
  options: {
    app?: boolean;
    token?: string;
    info?: object;
    embedded?: boolean;
    sdkReady?: boolean;
  } = {},
) {
  // 执行真实页面脚本，分别保留 H5 与 APP 的条件编译分支。
  const script = source
    .replace(/\/\/ #ifdef APP\n([\s\S]*?)\/\/ #endif/g, (_, body) =>
      options.app ? body : "",
    )
    .replace(/\/\/ #ifdef H5 \|\| WEB\n([\s\S]*?)\/\/ #endif/g, (_, body) =>
      options.app ? "" : body,
    )
    .replace(/^import .+;\s*$/gm, "");
  const info = vi.fn().mockResolvedValue(ok(options.info ?? active));
  const join = vi.fn().mockImplementation(async () => {
    info.mockResolvedValue(ok({ ...active, joined: true }));
    return ok(null);
  });
  const enter = vi.fn().mockResolvedValue(
    ok({
      convId: "9007199254740993",
      convType: 4,
      name: "学校 & 交流",
      avatar: "/team.png?a=1&b=2",
    }),
  );
  const redirect = vi.fn();
  const login = vi.fn();
  const native = vi.fn().mockReturnValue(true);
  const sdkReady = vi.fn().mockResolvedValue(options.sdkReady ?? true);
  let load: (query: object) => void = () => {};
  let unload: () => void = () => {};
  const page = runInNewContext(
    transformSync(
      script + "\n({ continueInvite, confirmJoin, state, errorText });",
      { loader: "ts" },
    ).code,
    {
      ref: <T>(value: T) => ({ value }),
      computed: vi.fn(),
      onLoad: (callback: typeof load) => {
        load = callback;
      },
      onUnload: (callback: typeof unload) => {
        unload = callback;
      },
      apiSpaceInviteInfo: info,
      apiSpaceInviteJoin: join,
      apiImSpaceEnter: enter,
      apiResCode: (r: any) => r.code,
      apiResData: (r: any) => r.data,
      apiResMessage: (r: any) => r.message ?? "",
      SUCCESS_CODE: "0000",
      USER_NO_LOGIN: "4010",
      REDIRECT_LOGIN: "4011",
      ACCESS_TOKEN: "ACCESS_TOKEN",
      redirectToLoginOnce: login,
      LOGIN_PAGE_PATH: "/subpackages/pages/login/login",
      spaceInvitePageUrl,
      useI18n: () => ({ t: (key: string) => key }),
      emptyI18nParams: () => ({}),
      authBrowserQuery: () => null,
      isNativeAppWebView: () => options.embedded ?? false,
      ensureAppWebViewNavigationReady: sdkReady,
      navigateViaWebViewSdk: native,
      uni: {
        getStorageSync: () => options.token ?? "session",
        redirectTo: redirect,
      },
    },
  );
  return {
    ...page,
    info,
    join,
    enter,
    redirect,
    login,
    native,
    sdkReady,
    load,
    unload,
  };
}

describe("邀请页面手动确认后入团并打开指定群", () => {
  it.each([false, true])(
    "H5 / APP=%s 等待确认，点击后加入并保留精确群号",
    async (app) => {
      const p = setup({ app });
      p.load({ code: "school-code" });
      await settle();
      expect(p.state.value).toBe("ready");
      expect(p.join).not.toHaveBeenCalled();
      expect(p.enter).not.toHaveBeenCalled();
      expect(p.redirect).not.toHaveBeenCalled();
      p.confirmJoin();
      p.confirmJoin();
      await settle();
      expect(p.join).toHaveBeenCalledExactlyOnceWith("school-code");
      expect(p.enter).toHaveBeenCalledExactlyOnceWith(
        "1140",
        spaceInvitePageUrl("school-code"),
      );
      expect(p.redirect.mock.calls[0][0].url).toBe(
        "/pages/message/chat?convId=9007199254740993&convType=4&name=%E5%AD%A6%E6%A0%A1%20%26%20%E4%BA%A4%E6%B5%81&avatar=%2Fteam.png%3Fa%3D1%26b%3D2",
      );
    },
  );

  it.each(["4010", "4011"])(
    "登录过期 %s 保留原邀请，不进入群聊",
    async (code) => {
      const p = setup();
      p.info.mockResolvedValue({ code });
      p.load({ code: "school" });
      await settle();
      expect(p.login).toHaveBeenCalledWith(
        "/subpackages/pages/login/login",
        spaceInvitePageUrl("school"),
      );
      expect(p.join).not.toHaveBeenCalled();
      expect(p.enter).not.toHaveBeenCalled();
    },
  );

  it("确认前已过期时刷新邀请状态，不提交加入", async () => {
    const p = setup();
    p.info
      .mockResolvedValueOnce(ok(active))
      .mockResolvedValueOnce(ok({ ...active, status: "Expired" }));
    p.load({ code: "school" });
    await settle();
    expect(p.state.value).toBe("ready");
    p.confirmJoin();
    await settle();
    expect(p.state.value).toBe("expired");
    expect(p.join).not.toHaveBeenCalled();
    expect(p.enter).not.toHaveBeenCalled();
  });

});

describe("App 内打开邀请网页后转原生群聊", () => {
  it.each([false, true])(
    "joined=%s 手动点击后使用原生导航，保留 int64 群号",
    async (joined) => {
      const p = setup({ embedded: true, info: { ...active, joined } });
      p.load({ code: "school" });
      await settle();
      expect(p.native).not.toHaveBeenCalled();
      expect(p.enter).not.toHaveBeenCalled();
      p.confirmJoin();
      await settle();
      expect(p.join).toHaveBeenCalledTimes(joined ? 0 : 1);
      expect(p.native).toHaveBeenCalledOnce();
      expect(p.native.mock.calls[0][0]).toContain(
        "/pages/message/chat?convId=9007199254740993&convType=4",
      );
      expect(p.redirect).not.toHaveBeenCalled();
      expect(p.state.value).toBe("joined");
    },
  );
  it("JSSDK 失败时保留重试，不落入 H5 群聊", async () => {
    const p = setup({ embedded: true, sdkReady: false });
    p.load({ code: "school" });
    await settle();
    p.confirmJoin();
    await settle();
    expect(p.state.value).toBe("error");
    expect(p.native).not.toHaveBeenCalled();
    expect(p.redirect).not.toHaveBeenCalled();
    p.sdkReady.mockResolvedValue(true);
    await p.continueInvite();
    expect(p.native).toHaveBeenCalledOnce();
    expect(p.join).toHaveBeenCalledOnce();
  });
  it("等待 JSSDK 时离开邀请页，旧页面不再打开原生群聊", async () => {
    const p = setup({ embedded: true });
    let ready!: (value: boolean) => void;
    p.sdkReady.mockReturnValue(
      new Promise((resolve) => {
        ready = resolve;
      }),
    );
    p.load({ code: "school" });
    await settle();
    p.confirmJoin();
    await settle();
    p.unload();
    ready(true);
    await settle();
    expect(p.native).not.toHaveBeenCalled();
    expect(p.redirect).not.toHaveBeenCalled();
  });
});
