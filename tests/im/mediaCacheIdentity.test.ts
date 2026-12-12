import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

it("shares identity lookup and discards the result after an account change", async () => {
  let stamp = "alice";
  let finish!: (value: unknown) => void;
  const request = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const save = vi.fn();
  const { ensureMediaCacheIdentity } = loadUtsClass("utils/im/mediaCacheIdentity.uts", "({ ensureMediaCacheIdentity })", {
    getCachedMyInfo: () => null, hasLoginSession: () => true, getImSessionStamp: () => stamp,
    apiUserInfo: request, apiResCode: (r: any) => r.code, apiResData: (r: any) => r.data,
    SUCCESS_CODE: "0000", setCachedMyInfo: save,
  });
  const first = ensureMediaCacheIdentity();
  const second = ensureMediaCacheIdentity();
  expect(request).toHaveBeenCalledTimes(1);
  stamp = "bob";
  finish({ code: "0000", data: { id: "alice" } });
  await Promise.all([first, second]);
  expect(save).not.toHaveBeenCalled();
});
