import { expect, it } from "vitest";
import { LocalMediaEntry } from "../../utils/im/localMediaIndex.uts";
import { loadUtsClass } from "./runtimeHarness";

function fixture() {
  const files = new Map<string, string>();
  const fs = {
    accessSync: () => {}, mkdirSync: () => {},
    readFileSync: (path: string) => { if (!files.has(path)) throw new Error("missing"); return files.get(path); },
    writeFileSync: (path: string, data: string) => { files.set(path, data); },
  };
  const DiskIndex = loadUtsClass("utils/im/localMediaDiskIndex.uts", "LocalMediaDiskIndex", {
    LocalMediaEntry, uni: { env: { USER_DATA_PATH: "/data" }, getFileSystemManager: () => fs },
  }, "APP-HARMONY");
  const open = () => new DiskIndex();
  return { files, fs, open };
}

it("persists isolated resource records and their tombstones across index instances", () => {
  const f = fixture();
  const entry = Object.assign(new LocalMediaEntry(), {
    key: "alice\n/photo", path: "/data/nuwax-media-v3/nuwax-cache-v1-123-0.jpg",
    kind: "image", bytes: 123, storedAt: 123, conversations: ["group"], uses: ["image|group"],
  });
  expect(f.open().read(entry.key).state).toBe(0);
  expect(f.open().write(entry.key, entry)).toBe(true);
  expect(f.open().read(entry.key).entry).toMatchObject(entry);
  expect(f.open().read("bob\n/photo").state).toBe(0);
  expect(f.open().write(entry.key, null)).toBe(true);
  expect(f.open().read(entry.key)).toMatchObject({ state: 1, entry: null });
});

it("fails closed when a slot is damaged or a write is interrupted", () => {
  const f = fixture();
  const entry = Object.assign(new LocalMediaEntry(), {
    key: "alice\n/photo", path: "/data/nuwax-media-v3/nuwax-cache-v1-123-0.jpg",
    kind: "avatar", bytes: 123, storedAt: 123,
  });
  expect(f.open().write(entry.key, entry)).toBe(true);
  const slot = [...f.files.keys()][0];
  f.files.set(slot, "{broken");
  expect(f.open().read(entry.key).state).toBe(2);
  expect(f.open().write(entry.key, null)).toBe(false);
});
