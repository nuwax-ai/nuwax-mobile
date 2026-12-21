import { expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function movie() {
  const media = new Uint8Array(16001);
  // ftyp、mdat 和位于尾块的 hvcC，使用真实的长度字段和配置版本。
  media.set([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109]);
  media.set([0, 0, 0, 32, 104, 118, 99, 67, 1], 15500);
  return media;
}

function setup(bytes: Uint8Array, platform = "APP-HARMONY") {
  const staged: number[] = [];
  const unlinkSync = vi.fn();
  const write = (_path: string, data: ArrayBuffer) => staged.push(...new Uint8Array(data));
  const fs = { writeFileSync: write, appendFileSync: write, unlinkSync };
  const { ChatVideoRangeServer, hasHevcConfig } = loadUtsClass("utils/im/chatVideoRange.uts",
    "({ ChatVideoRangeServer, hasHevcConfig })", {
      uni: { getFileSystemManager: () => fs, env: { CACHE_PATH: "/cache" } },
      getImSessionStamp: () => "test",
    }, platform);
  const server = new ChatVideoRangeServer(() => true);
  const address = "http://127.0.0.1:3456/secret/play/1";
  const block = vi.fn(async (start: number, length: number) =>
    ({ total: bytes.length, bytes: bytes.slice(start, start + length).buffer }));
  server.root = address.split("/play/")[0];
  server.sources.set("1", { block, played: true });
  return { server, address, staged, unlinkSync, block, hasHevcConfig };
}

it.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("stages HEVC from the same account's ranges in order on %s", async platform => {
  const bytes = movie();
  const s = setup(bytes, platform);
  const progress = vi.fn();
  expect(await s.server.stageHevc(s.address, () => true, progress)).toMatch(/^\/cache\/nuwax_compat_in_.*\.mp4$/);
  expect(Uint8Array.from(s.staged)).toEqual(bytes);
  expect(progress).toHaveBeenLastCalledWith(100);
});

it("doesn't assemble non-HEVC, malformed, oversized or foreign sources", async () => {
  const bytes = movie();
  bytes[15508] = 0;
  const s = setup(bytes);
  const stage = (url = s.address) => s.server.stageHevc(url, () => true, vi.fn());
  expect(await stage("http://127.0.0.1:3456/other/play/1")).toBe("");
  expect(s.block).not.toHaveBeenCalled();
  expect(await stage()).toBe("");
  expect(s.staged).toHaveLength(0);
  bytes[15508] = 1;
  expect(s.hasHevcConfig(bytes.slice(15500, 15512).buffer)).toBe(false);
  s.block.mockResolvedValueOnce({ total: 256 * 1024 * 1024, bytes: new ArrayBuffer(1) });
  expect(await stage()).toBe("");
  expect(s.staged).toHaveLength(0);
});

it("discards the partial file when leaving a chat during preparation", async () => {
  const s = setup(movie());
  let active = true;
  const result = await s.server.stageHevc(s.address, () => active, () => { active = false; });
  expect(result).toBe("");
  expect(s.unlinkSync).toHaveBeenCalledOnce();
  expect(s.staged.length).toBeLessThan(16001);
});
