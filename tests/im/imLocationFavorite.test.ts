import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { expect, it, vi } from "vitest";
import { locationBody } from "@/utils/im/imLocationPicker.uts";

function setup(save: ReturnType<typeof vi.fn>, preview = { demo: false, convId: "123", favoriteMsgId: "456" }) {
  const page = readFileSync("subpackages/pages/im-location/im-location.uvue", "utf8");
  const source = page.slice(page.indexOf("async function favorite()"), page.indexOf("\nfunction showCopy"));
  const state = {
    request: { favorited: false, point: { latitude: 30.5, longitude: 104.1, name: "广场", address: "成都" }, ...preview }, favoriteBusy: false, active: true,
    apiFavoriteAddImMessage: save, SUCCESS_CODE: 200,
    saveDirectFavorite: vi.fn(async () => {}), locationBody,
    apiResCode: (res: any) => res.code, apiResData: (res: any) => res.data,
    apiResMessage: (res: any) => res.message ?? "",
    valid: () => state.active, t: (key: string) => key, toast: vi.fn(),
  };
  const favorite = vm.runInNewContext(stripTypeScriptTypes(source) + "\nfavorite", state) as () => Promise<void>;
  return { favorite, state };
}

it("保存来源消息，防重复提交，服务端明确失败时不提示成功", async () => {
  let resolve!: (value: unknown) => void;
  const save = vi.fn(() => new Promise((done) => { resolve = done; }));
  const { favorite, state } = setup(save);
  const pending = favorite();
  await favorite();
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith("123", "456");
  resolve({ code: 200, data: false });
  await pending;
  expect(state.toast).toHaveBeenCalledWith("Mobile.Message.favoriteFailed");
  save.mockImplementationOnce(async () => ({ code: 200, data: true }));
  await favorite();
  expect(state.toast).toHaveBeenLastCalledWith("Mobile.Message.favoriteSuccess");
});

it("收藏中的位置沿用已收藏状态，外部位置可直接收藏并防止重复添加", async () => {
  const page = setup(vi.fn(), { demo: false, convId: "", favoriteMsgId: "" });
  await page.favorite();
  expect(page.state.saveDirectFavorite).toHaveBeenCalledWith("location", { location: {
    latitude: 30.5, longitude: 104.1, name: "广场", address: "成都", provider: "amap",
  } });
  await page.favorite();
  expect(page.state.saveDirectFavorite).toHaveBeenCalledOnce();
  expect(page.state.apiFavoriteAddImMessage).not.toHaveBeenCalled();
  const existing = setup(vi.fn());
  existing.state.request.favorited = true;
  await existing.favorite();
  expect(existing.state.saveDirectFavorite).not.toHaveBeenCalled();
  expect(existing.state.apiFavoriteAddImMessage).not.toHaveBeenCalled();
});

it("演示地点不会调用收藏接口，页面离开后不显示异步结果", async () => {
  const save = vi.fn();
  const demo = setup(save, { demo: true, convId: "123", favoriteMsgId: "456" });
  await demo.favorite();
  expect(save).not.toHaveBeenCalled();
  expect(demo.state.toast).toHaveBeenCalledWith("Mobile.Location.demoOnly");
  let resolve!: (value: unknown) => void;
  const page = setup(vi.fn(() => new Promise((done) => { resolve = done; })));
  const pending = page.favorite();
  page.state.active = false;
  resolve({ code: 200, data: true });
  await pending;
  expect(page.state.toast).not.toHaveBeenCalled();
});
