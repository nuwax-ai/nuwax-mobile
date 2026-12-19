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

it("batches records, rotates by UTF-8 bytes, and opens a new file after deleting the active one", async () => {
  vi.useFakeTimers();
  const directory = "/sandbox/nuwax-diagnostics/";
  const startedAt = new Date(2026, 11, 9, 14, 0).getTime();
  vi.setSystemTime(startedAt);
  const files = new Map([[directory + "enabled", String(startedAt - 1000)]]);
  type Result<T> = { success: (value: T) => void };
  type FileOp = { filePath: string; success: () => void };
  const filesystem = {
    stat: vi.fn(({ path, success }: { path: string } & Result<{ stats: unknown[] }>) => success({ stats: files.has(path) ? [{ stats: { size: 0 } }] : [] })),
    readdir: ({ success }: Result<{ files: string[] }>) => success({ files: [...files.keys()].map((path) => path.slice(directory.length)) }),
    readFile: ({ filePath, success }: { filePath: string } & Result<{ data?: string }>) => success({ data: files.get(filePath) }),
    writeFile: vi.fn(({ filePath, data, success }: FileOp & { data: string }) => { files.set(filePath, data); success(); }),
    appendFile: vi.fn(({ filePath, data, success }: FileOp & { data: string }) => { files.set(filePath, files.get(filePath) + data); success(); }),
    unlink: ({ filePath, success }: FileOp) => { files.delete(filePath); success(); },
  };
  vi.stubGlobal("uni", {
    env: { USER_DATA_PATH: "/sandbox" },
    getFileSystemManager: () => filesystem,
    getAppBaseInfo: () => ({ appId: "test", appVersion: "1.4.6", appVersionCode: 146 }),
    getDeviceInfo: () => ({ deviceBrand: "test", deviceModel: "test", osName: "test", osVersion: "test" }),
  });
  const record = (name: string, summary = "") =>
    recordPortableDiagnosticEvent(name, 0, "/pages/message/chat", Date.now(), summary, "");

  expect(await refreshPortableDiagnosticLogs()).toBe(true);
  filesystem.stat.mockClear();
  record("first");
  record("second");
  expect(filesystem.writeFile).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(750);
  expect(filesystem.writeFile).toHaveBeenCalledOnce();
  expect(filesystem.writeFile.mock.calls[0][0].data).toContain("first route=/pages/message/chat");
  expect(filesystem.writeFile.mock.calls[0][0].data).toContain("second route=/pages/message/chat");
  record("third");
  await flushPortableDiagnosticEvents();
  expect(filesystem.appendFile).toHaveBeenCalledOnce();

  for (let i = 0; i < 25; i++) record("large", "中😀".repeat(300) + "\n");
  await flushPortableDiagnosticEvents();
  const runtimeFiles = [...files.entries()].filter(([path]) => path.includes("/runtime-"));
  expect(runtimeFiles.length).toBeGreaterThan(1);
  for (const [, contents] of runtimeFiles) expect(Buffer.byteLength(contents, "utf8")).toBeLessThanOrEqual(32 * 1024);
  expect(filesystem.stat).not.toHaveBeenCalled();

  const last = runtimeFiles.at(-1)![0];
  expect(await deletePortableDiagnosticReports([last.slice(directory.length)])).toBe(true);
  record("after_delete");
  await flushPortableDiagnosticEvents();
  expect(files.has(last)).toBe(false);
  expect([...files.values()].some((contents) => contents.includes("after_delete"))).toBe(true);
});
