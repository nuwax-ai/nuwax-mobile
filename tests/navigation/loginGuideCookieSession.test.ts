import { beforeEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";

const storage = new Map<string, unknown>();
const uniStub = {
  getStorageSync: (key: string): unknown => (storage.has(key) ? storage.get(key) : ""),
  setStorageSync: (key: string, value: unknown): void => { storage.set(key, value); },
  removeStorageSync: (key: string): void => { storage.delete(key); },
};

function loadAuthSession() {
  let sessionSeq = 0;
  const clearIdentity = vi.fn(() => {
    storage.delete("AUTH_SESSION_ID");
    storage.delete("AUTH_SESSION_MIGRATED_ID");
  });
  const markPending = vi.fn(() => {
    storage.delete("profile_setup_resume_url");
    storage.delete("profile_setup_assistant_only");
    storage.set("profile_setup_pending", "1");
  });
  const clearPending = vi.fn(() => {
    storage.delete("profile_setup_pending");
    storage.delete("profile_setup_resume_url");
    storage.delete("profile_setup_assistant_only");
  });
  const invalidateIm = vi.fn();
  const api = loadUtsClass("utils/authSession.uts", "({ hasLoginSession, hasH5CookieLoginSession, markH5CookieLoginSession, saveAccessToken, clearAccessToken })", {
    uni: uniStub,
    process: { env: { NODE_ENV: "production" } },
    ACCESS_TOKEN: "ACCESS_TOKEN",
    ACCESS_TOKEN_ORIGIN: "ACCESS_TOKEN_ORIGIN",
    EXPIRE_DATE: "EXPIRE_DATE",
    invalidateImSession: invalidateIm,
    notifyImSessionReady: vi.fn(),
    clearLoginCheckPending: clearPending,
    markLoginCheckPending: markPending,
    clearAuthSessionIdentity: clearIdentity,
    prepareAuthSessionIdentity: vi.fn(),
    prepareCookieSessionIdentity: () => {
      if (storage.has("AUTH_SESSION_ID")) return;
      sessionSeq += 1;
      storage.set("AUTH_SESSION_ID", `session-cookie-${sessionSeq}`);
    },
    readStorageString: (key: string): string => {
      const raw = storage.get(key);
      return raw != null ? `${raw}` : "";
    },
    getApiBaseUrl: () => "https://testagent.xspaceagi.com",
    readCookie: () => "",
    trackAuthLifecycle: vi.fn(),
    trackDiagnostic: vi.fn(),
    isAppWebViewEmbedded: () => false,
    persistAppWebViewEmbeddedFlag: vi.fn(),
    readAccessTokenFromHashQuery: () => "",
  }, "H5");
  return { api, invalidateIm, markPending, clearPending, clearIdentity };
}

beforeEach(() => {
  storage.clear();
});

it("H5 生产 Cookie 登录：ticket 不可读也判定已登录，并置引导待判标记", () => {
  const { api, markPending, invalidateIm } = loadAuthSession();
  expect(api.hasLoginSession()).toBe(false);

  api.markH5CookieLoginSession();

  expect(api.hasH5CookieLoginSession()).toBe(true);
  expect(api.hasLoginSession()).toBe(true);
  expect(markPending).toHaveBeenCalledOnce();
  expect(storage.get("profile_setup_pending")).toBe("1");
  expect(storage.get("AUTH_SESSION_ID")).toBe("session-cookie-1");
  expect(invalidateIm).toHaveBeenCalledOnce();
});

it("退出登录 / 切换服务清理 Cookie 会话标记与待判标记", () => {
  const { api } = loadAuthSession();
  api.markH5CookieLoginSession();
  api.clearAccessToken();

  expect(api.hasLoginSession()).toBe(false);
  expect(api.hasH5CookieLoginSession()).toBe(false);
  expect(storage.has("profile_setup_pending")).toBe(false);
  expect(storage.has("AUTH_SESSION_ID")).toBe(false);
});

it("同域重新登录生成新会话号，不复用旧账号的判定缓存", () => {
  const { api } = loadAuthSession();
  api.markH5CookieLoginSession();
  const first = storage.get("AUTH_SESSION_ID");
  // 未登出直接再次登录（覆盖 Cookie）：清旧会话号并生成新的。
  api.markH5CookieLoginSession();
  const second = storage.get("AUTH_SESSION_ID");

  expect(first).toBeTruthy();
  expect(second).toBeTruthy();
  expect(second).not.toBe(first);
});

it("无本地 token 的 Cookie 会话用会话号作为判定身份", () => {
  storage.set("AUTH_SESSION_ID", "session-cookie-7");
  const { getAuthSessionIdentity, prepareCookieSessionIdentity } = loadUtsClass(
    "utils/authSessionIdentity.uts",
    "({ getAuthSessionIdentity, prepareCookieSessionIdentity })",
    {
      uni: uniStub,
      ACCESS_TOKEN: "ACCESS_TOKEN",
      ACCESS_TOKEN_ORIGIN: "ACCESS_TOKEN_ORIGIN",
      readStorageString: (key: string): string => {
        const raw = storage.get(key);
        return raw != null ? `${raw}` : "";
      },
    },
    "H5",
  );
  expect(getAuthSessionIdentity()).toBe("session-cookie-7");
  storage.delete("AUTH_SESSION_ID");
  prepareCookieSessionIdentity();
  expect(getAuthSessionIdentity()).toBeTruthy();
  expect(getAuthSessionIdentity()).not.toBe("session-cookie-7");
});
