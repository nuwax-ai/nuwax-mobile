import { afterEach, expect, it, vi } from "vitest";
import { listPortableDiagnosticReports, refreshPortableDiagnosticLogs } from "@/utils/diagnostics/portable.uts";

vi.mock("@/uni_modules/nuwax-diagnostic-logs", () => ({
  startDiagnosticCrashObserver: () => {},
  stopDiagnosticCrashObserver: () => {},
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("uses the last file write for display, day grouping, and ordering", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 3, 12, 30));
  const oldest = new Date(2026, 11, 2, 10, 10).getTime();
  const newest = new Date(2026, 11, 3, 9, 20).getTime();
  const firstFile = `runtime-${oldest}-events.log`;
  const secondFile = `runtime-${newest}-events.log`;
  const times = new Map([
    [firstFile, oldest / 1000],
    [secondFile, newest],
  ]);
  type Result<T> = { success: (value: T) => void };
  vi.stubGlobal("uni", {
    env: { USER_DATA_PATH: "/sandbox" },
    getFileSystemManager: () => ({
      readdir: ({ success }: Result<{ files: string[] }>) => success({ files: [firstFile, secondFile] }),
      readFile: ({ success }: Result<{ data: string }>) => success({ data: String(oldest) }),
      stat: ({ path, success }: { path: string } & Result<{ stats: unknown[] }>) => success({ stats: [{
        stats: { size: 512, lastModifiedTime: times.get(path.split("/").at(-1)!) ?? 0 },
      }] }),
    }),
  });

  expect(await refreshPortableDiagnosticLogs()).toBe(true);
  expect((await listPortableDiagnosticReports()).map(({ id, day, time }) => [id, day, time])).toEqual([
    [secondFile, "2026-12-03", "09:20:00"],
    [firstFile, "2026-12-02", "10:10:00"],
  ]);

  times.set(firstFile, new Date(2026, 11, 3, 11, 25, 40).getTime() / 1000);
  expect((await listPortableDiagnosticReports()).map(({ id, day, time }) => [id, day, time])).toEqual([
    [firstFile, "2026-12-03", "11:25:40"],
    [secondFile, "2026-12-03", "09:20:00"],
  ]);
});
