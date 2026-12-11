import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  origin: "https://tenant.example",
  request: vi.fn(),
}));

vi.mock("@/constants/config", () => ({ getApiBaseUrl: () => fixture.origin }));
vi.mock("@/servers/accessTokenRefresh", () => ({ requestAccessTokenRefresh: fixture.request }));
vi.mock("@/utils/appPrivacyConsent", () => ({ hasAppPrivacyConsent: () => true }));

class TestUTSJSONObject {
  static [Symbol.hasInstance](value: unknown) {
    return value != null && typeof value === "object" && !Array.isArray(value);
  }
}

const START = Date.parse("2026-12-11T02:00:00Z");
const minutes = (value: number) => value * 60_000;
const expiresIn = (value: number) => new Date(START + minutes(value)).toISOString();
const success = (token: string, expireDate: string) => ({ status: 200, body: { code: "0000", data: { token, expireDate } } });

let storage: Map<string, string>;
let onNetwork: (event: { isConnected: boolean }) => void;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(START);
  fixture.origin = "https://tenant.example";
  fixture.request.mockReset();
  storage = new Map([
    ["ACCESS_TOKEN", "original"],
    ["ACCESS_TOKEN_ORIGIN", fixture.origin],
    ["EXPIRE_DATE", expiresIn(120)],
  ]);
  vi.stubGlobal("UTSJSONObject", TestUTSJSONObject);
  vi.stubGlobal("uni", {
    getStorageSync: (key: string) => storage.get(key) ?? "",
    setStorageSync: (key: string, value: string) => storage.set(key, value),
    removeStorageSync: (key: string) => storage.delete(key),
    onNetworkStatusChange: (callback: typeof onNetwork) => { onNetwork = callback; },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function setup() {
  const refresh = await import("@/utils/accessTokenRefresh.uts");
  const session = await import("@/utils/im/imSessionScope.uts");
  const { default: bus } = await import("@/utils/eventBus.uts");
  return { refresh, session, bus };
}

describe("App access token renewal", () => {
  it("migrates only data owned by the current login and keeps its identity through rotation", async () => {
    const own = JSON.stringify({ s: "original|https://tenant.example", items: [{ id: "existing" }] });
    storage.set("IM_CHAT_DRAFTS", own);
    storage.set("IM_CHAT_FAILED_SENDS", own);
    storage.set("IM_LIST_CACHE_V1_CONVS", own);
    const other = JSON.stringify({ s: "other|https://tenant.example", items: [{ id: "other" }] });
    storage.set("IM_LIST_CACHE_V1_CONTACTS", other);
    fixture.request.mockResolvedValueOnce(success("replacement", expiresIn(180)));

    const { refresh, session } = await setup();
    refresh.startAccessTokenRefresh();
    const stamp = session.getImSessionStamp();
    await refresh.waitForAccessTokenRefresh(fixture.origin);

    expect(storage.get("ACCESS_TOKEN")).toBe("replacement");
    expect(storage.get("EXPIRE_DATE")).toBe(expiresIn(180));
    expect(session.getImSessionStamp()).toBe(stamp);
    for (const key of ["IM_CHAT_DRAFTS", "IM_CHAT_FAILED_SENDS", "IM_LIST_CACHE_V1_CONVS"]) {
      expect(JSON.parse(storage.get(key)!)).toEqual({
        s: storage.get("AUTH_SESSION_ID"),
        items: [{ id: "existing" }],
      });
    }
    expect(storage.get("IM_LIST_CACHE_V1_CONTACTS")).toBe(other);
  });

  it("reschedules from the new expiry when the server reuses the same token", async () => {
    fixture.request
      .mockResolvedValueOnce(success("original", expiresIn(180)))
      .mockResolvedValueOnce(success("original", expiresIn(360)));

    const { refresh, bus } = await setup();
    const changed = vi.fn();
    bus.on(refresh.ACCESS_TOKEN_REFRESHED, changed);
    refresh.startAccessTokenRefresh();
    await refresh.waitForAccessTokenRefresh(fixture.origin);
    expect(storage.get("EXPIRE_DATE")).toBe(expiresIn(180));
    expect(changed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(minutes(175) - 1);
    expect(fixture.request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fixture.request).toHaveBeenCalledTimes(2);
    expect(storage.get("EXPIRE_DATE")).toBe(expiresIn(360));
  });

  it("pauses the timer in background and coalesces due checks after resume", async () => {
    fixture.request
      .mockResolvedValueOnce(success("original", expiresIn(120)))
      .mockResolvedValueOnce(success("original", expiresIn(120)));

    const { refresh } = await setup();
    refresh.startAccessTokenRefresh();
    await refresh.waitForAccessTokenRefresh(fixture.origin);
    refresh.pauseAccessTokenRefresh();
    await vi.advanceTimersByTimeAsync(minutes(116));
    expect(fixture.request).toHaveBeenCalledTimes(1);

    refresh.resumeAccessTokenRefresh();
    refresh.resumeAccessTokenRefresh();
    await refresh.waitForAccessTokenRefresh(fixture.origin);
    expect(fixture.request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(fixture.request).toHaveBeenCalledTimes(2);
  });

  it("keeps a usable session on transient failure and tries again when the network returns", async () => {
    fixture.request.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(success("replacement", expiresIn(180)));

    const { refresh, bus } = await setup();
    const rejected = vi.fn();
    bus.on(refresh.ACCESS_TOKEN_REFRESH_REJECTED, rejected);
    refresh.startAccessTokenRefresh();
    await refresh.waitForAccessTokenRefresh(fixture.origin);
    expect(storage.get("ACCESS_TOKEN")).toBe("original");
    expect(rejected).not.toHaveBeenCalled();

    onNetwork({ isConnected: false });
    onNetwork({ isConnected: true });
    await refresh.waitForAccessTokenRefresh(fixture.origin);
    expect(storage.get("ACCESS_TOKEN")).toBe("replacement");
  });

  it("allows the first authenticated request through after its one-second wait", async () => {
    fixture.request.mockReturnValueOnce(new Promise(() => {}));
    const { refresh } = await setup();
    refresh.startAccessTokenRefresh();
    const released = vi.fn();
    void refresh.waitForAccessTokenRefresh(fixture.origin)?.then(released);
    await vi.advanceTimersByTimeAsync(999);
    expect(released).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(released).toHaveBeenCalledOnce();
    expect(fixture.request).toHaveBeenCalledTimes(1);
  });

  it("reports an expired login once and discards old refresh results after the session changes", async () => {
    storage.set("EXPIRE_DATE", expiresIn(-1));
    let reply!: (value: unknown) => void;
    fixture.request.mockResolvedValueOnce({ status: 403, body: null })
      .mockReturnValueOnce(new Promise(resolve => { reply = resolve; }));

    const { refresh, session, bus } = await setup();
    const rejected = vi.fn(() => {
      session.invalidateImSession();
      refresh.resetAccessTokenRefresh();
      storage.clear();
    });
    bus.on(refresh.ACCESS_TOKEN_REFRESH_REJECTED, rejected);
    refresh.startAccessTokenRefresh();
    await refresh.waitForAccessTokenRefresh(fixture.origin);
    expect(rejected).toHaveBeenCalledOnce();

    storage.set("ACCESS_TOKEN", "another-login");
    refresh.resumeAccessTokenRefresh();
    const pending = refresh.waitForAccessTokenRefresh(fixture.origin);
    session.invalidateImSession();
    refresh.resetAccessTokenRefresh();
    storage.set("ACCESS_TOKEN", "new-login");
    reply(success("stale-result", expiresIn(60)));
    await pending;
    expect(storage.get("ACCESS_TOKEN")).toBe("new-login");
    expect(rejected).toHaveBeenCalledOnce();
  });
});

describe("WebView token updates", () => {
  it("updates a trusted document in place and leaves an external document alone", async () => {
    const { runInNewContext } = await import("node:vm");
    const { buildWebViewAccessTokenUpdate } = await import("@/utils/webViewAccessToken.uts");
    storage.set("ACCESS_TOKEN", "replacement");
    for (const location of [
      { origin: fixture.origin, protocol: "https:", pathname: "/m/" },
      { origin: "null", protocol: "file:", pathname: "/app/static/app/offline-h5/index.html" },
      { origin: "https://external.example", protocol: "https:", pathname: "/m/" },
    ]) {
      const trusted = location.origin == fixture.origin || location.protocol == "file:";
      const window: Record<string, unknown> = {};
      const setItem = vi.fn();
      const replaceState = vi.fn();
      runInNewContext(buildWebViewAccessTokenUpdate(true), {
        window,
        location: { ...location, hash: "#/chat?id=7&accessToken=old&appNativeLogin=1" },
        localStorage: { setItem },
        history: { state: { current: true }, replaceState },
      });
      if (trusted) {
        expect(setItem).toHaveBeenCalledExactlyOnceWith("ACCESS_TOKEN", "replacement");
        expect(window.__nuwaxHostAccessToken).toBe("replacement");
        expect(replaceState).toHaveBeenCalledExactlyOnceWith({ current: true }, "", "#/chat?id=7&appNativeLogin=1");
      } else {
        expect(setItem).not.toHaveBeenCalled();
        expect(replaceState).not.toHaveBeenCalled();
      }
    }
  });
});
