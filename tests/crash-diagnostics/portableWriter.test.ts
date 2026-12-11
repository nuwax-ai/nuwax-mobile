import { afterEach, expect, it, vi } from "vitest";
import {
  deletePortableDiagnosticReports, flushPortableDiagnosticEvents,
  recordPortableDiagnosticEvent, refreshPortableDiagnosticLogs,
} from "@/utils/diagnostics/portable.uts";

vi.mock("@/uni_modules/nuwax-diagnostic-logs", () => ({
  startDiagnosticCrashObserver: () => {},
  stopDiagnosticCrashObserver: () => {},
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("batches records, rotates by UTF-8 bytes, and opens a new file after deleting the active one", () => {
  vi.useFakeTimers();
  const directory = "/sandbox/nuwax-diagnostics/";
  const startedAt = new Date(2026, 11, 9, 14, 0).getTime();
  vi.setSystemTime(startedAt);
  const files = new Map([[directory + "enabled", String(startedAt - 1000)]]);
  const filesystem = {
    statSync: vi.fn((path: string) => files.has(path) ? [{ stats: { size: 0 } }] : []),
    readdirSync: () => [...files.keys()].map((path) => path.slice(directory.length)),
    readFileSync: (path: string) => files.get(path),
    writeFileSync: vi.fn((path: string, contents: string) => files.set(path, contents)),
    appendFileSync: vi.fn((path: string, contents: string) => files.set(path, files.get(path) + contents)),
    unlinkSync: (path: string) => files.delete(path),
  };
  vi.stubGlobal("uni", {
    env: { USER_DATA_PATH: "/sandbox" },
    getFileSystemManager: () => filesystem,
    getAppBaseInfo: () => ({ appId: "test", appVersion: "1.4.6", appVersionCode: 146 }),
    getDeviceInfo: () => ({ deviceBrand: "test", deviceModel: "test", osName: "test", osVersion: "test" }),
  });
  const record = (name: string, summary = "") =>
    recordPortableDiagnosticEvent(name, 0, "/pages/message/chat", Date.now(), summary, "");

  expect(refreshPortableDiagnosticLogs()).toBe(true);
  filesystem.statSync.mockClear();
  record("first");
  record("second");
  expect(filesystem.writeFileSync).not.toHaveBeenCalled();
  vi.advanceTimersByTime(750);
  expect(filesystem.writeFileSync).toHaveBeenCalledOnce();
  expect(filesystem.writeFileSync.mock.calls[0][1]).toContain("first route=/pages/message/chat");
  expect(filesystem.writeFileSync.mock.calls[0][1]).toContain("second route=/pages/message/chat");
  record("third");
  flushPortableDiagnosticEvents();
  expect(filesystem.appendFileSync).toHaveBeenCalledOnce();

  for (let i = 0; i < 25; i++) record("large", "中😀".repeat(300) + "\n");
  flushPortableDiagnosticEvents();
  const runtimeFiles = [...files.entries()].filter(([path]) => path.includes("/runtime-"));
  expect(runtimeFiles.length).toBeGreaterThan(1);
  for (const [, contents] of runtimeFiles) expect(Buffer.byteLength(contents, "utf8")).toBeLessThanOrEqual(32 * 1024);
  expect(filesystem.statSync).not.toHaveBeenCalled();

  const last = runtimeFiles.at(-1)![0];
  expect(deletePortableDiagnosticReports([last.slice(directory.length)])).toBe(true);
  record("after_delete");
  flushPortableDiagnosticEvents();
  expect(files.has(last)).toBe(false);
  expect([...files.values()].some((contents) => contents.includes("after_delete"))).toBe(true);
});
