import { afterEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";

function createMemoryFileIo() {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const fds = new Map<number, { path: string; chunks: string[] }>();
  let nextFd = 10;
  let unlinkCalls: string[] = [];
  let renameCalls: Array<[string, string]> = [];
  let failRename = false;
  let failOpen = false;

  const OpenMode = { CREATE: 1, WRITE_ONLY: 2, TRUNC: 4 };
  const fileIo = {
    OpenMode,
    accessSync: vi.fn((path: string) => files.has(path) || dirs.has(path)),
    readTextSync: vi.fn((path: string) => {
      if (!files.has(path)) throw new Error("ENOENT");
      return files.get(path)!;
    }),
    mkdirSync: vi.fn((path: string) => {
      dirs.add(path);
    }),
    openSync: vi.fn((path: string) => {
      if (failOpen) throw new Error("EACCES");
      const fd = nextFd++;
      fds.set(fd, { path, chunks: [] });
      return { fd };
    }),
    writeSync: vi.fn((fd: number, data: string) => {
      const entry = fds.get(fd);
      if (!entry) throw new Error("EBADF");
      entry.chunks.push(data);
      return Buffer.byteLength(data, "utf8");
    }),
    closeSync: vi.fn((file: { fd: number }) => {
      const entry = fds.get(file.fd);
      if (!entry) return;
      files.set(entry.path, entry.chunks.join(""));
      fds.delete(file.fd);
    }),
    renameSync: vi.fn((oldPath: string, newPath: string) => {
      if (failRename) throw new Error("EIO");
      const data = files.get(oldPath);
      if (data === undefined) throw new Error("ENOENT");
      files.set(newPath, data);
      files.delete(oldPath);
      renameCalls.push([oldPath, newPath]);
    }),
    unlinkSync: vi.fn((path: string) => {
      if (!files.has(path)) throw new Error("ENOENT");
      files.delete(path);
    }),
    stat: vi.fn(async (path: string) => {
      if (!files.has(path)) throw new Error("ENOENT");
      return { size: Buffer.byteLength(files.get(path)!, "utf8") };
    }),
    readText: vi.fn(async (path: string, opts?: { length?: number }) => {
      if (!files.has(path)) throw new Error("ENOENT");
      const raw = files.get(path)!;
      return opts?.length ? raw.slice(0, opts.length) : raw;
    }),
    unlink: vi.fn(async (path: string) => {
      unlinkCalls.push(path);
      if (!files.has(path)) throw new Error("ENOENT");
      files.delete(path);
    }),
  };

  return {
    fileIo,
    files,
    dirs,
    get unlinkCalls() { return unlinkCalls; },
    get renameCalls() { return renameCalls; },
    setFailRename(value: boolean) { failRename = value; },
    setFailOpen(value: boolean) { failOpen = value; },
  };
}

function loadStore(fileIo: unknown) {
  return loadUtsClass(
    "uni_modules/nuwax-diagnostic-logs/utssdk/app-harmony/DiagnosticCrashStore.ets",
    "({ buildCrashReportName, cleanupExternalLogs, diagnosticDirectory, formatLocalTimestamp, isDeletedCrash, isSafeExternalLogPath, persistCrashSync, readFirstAllowedTime })",
    { fileIo },
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("persists atomically with temp rename, enforces gates, handles UTF-8, and cleans safe external logs", async () => {
  vi.useFakeTimers();
  const now = new Date(2026, 11, 30, 12, 0, 0).getTime();
  vi.setSystemTime(now);
  const mem = createMemoryFileIo();
  const store = loadStore(mem.fileIo);
  const filesDir = "/sandbox/files";
  const dir = `${filesDir}/nuwax-diagnostics`;
  const reportName = store.buildCrashReportName(now, "harmony-123");
  expect(reportName).toBe(`crash-${now}-harmony-123.log`);
  expect(store.buildCrashReportName(now, "../bad")).toBeUndefined();

  // Disabled gate
  expect(store.persistCrashSync(filesDir, reportName, now, "meta=1\n", "details", false)).toBe("disabled");

  // Enable diagnostics
  mem.dirs.add(dir);
  mem.files.set(`${dir}/enabled`, String(now - 5000));

  expect(store.persistCrashSync(filesDir, reportName, now - 6000, "meta=1\n", "details", false)).toBe("before_enabled");
  mem.files.set(`${dir}/enabled`, String(now - 10 * 24 * 60 * 60 * 1000));
  expect(store.persistCrashSync(filesDir, reportName, now - 8 * 24 * 60 * 60 * 1000, "meta=1\n", "details", false)).toBe("expired");
  mem.files.set(`${dir}/enabled`, String(now - 5000));

  // Atomic write + UTF-8 multibyte content
  expect(store.persistCrashSync(filesDir, reportName, now, "appid=test\n", "中文😀细节", false)).toBe("written");
  expect(mem.renameCalls.length).toBe(1);
  expect(mem.renameCalls[0][0]).toContain(".tmp-");
  expect(mem.renameCalls[0][1]).toBe(`${dir}/${reportName}`);
  expect(mem.files.get(`${dir}/${reportName}`)).toContain("中文😀细节");

  // Existing without overwrite
  expect(store.persistCrashSync(filesDir, reportName, now, "appid=test\n", "new", false)).toBe("exists");
  // Existing with overwrite
  expect(store.persistCrashSync(filesDir, reportName, now, "appid=test\n", "upgraded", true)).toBe("written");
  expect(mem.files.get(`${dir}/${reportName}`)).toContain("upgraded");

  // Failed rename cleans up tmp file
  mem.setFailRename(true);
  expect(store.persistCrashSync(filesDir, store.buildCrashReportName(now + 1, "harmony-124"), now + 1, "", "d", false)).toBe("failed");
  expect([...mem.files.keys()].some((k) => k.includes(".tmp-"))).toBe(false);
  mem.setFailRename(false);

  // Deleted crashes list gate
  mem.files.set(`${dir}/deleted-crashes`, `${reportName}\n`);
  expect(store.persistCrashSync(filesDir, reportName, now, "", "d", true)).toBe("deleted");

  // Safe external log path validation and cleanup
  const crashExt = "/data/storage/el2/log/hiappevent/APP_CRASH_1.log";
  const freezeExt = "/data/storage/el1/log/hiappevent/APP_FREEZE_2.log";
  const killedExt = "/data/storage/el2/log/hiappevent/APP_KILLED_3.log";
  const watchdogExt = "/data/storage/el2/log/watchdog/wd_4.log";
  const traversal = "/data/storage/el2/log/hiappevent/APP_CRASH_../secret";
  const outside = "/data/storage/el2/files/secret.log";
  mem.files.set(crashExt, "a");
  mem.files.set(freezeExt, "b");
  mem.files.set(killedExt, "c");
  mem.files.set(watchdogExt, "d");
  mem.files.set(traversal, "e");
  mem.files.set(outside, "f");

  expect(store.isSafeExternalLogPath(traversal)).toBe(false);
  expect(store.isSafeExternalLogPath(outside)).toBe(false);
  const removed = await store.cleanupExternalLogs([crashExt, crashExt, freezeExt, killedExt, watchdogExt, traversal, outside]);
  expect(removed).toBe(4);
  expect(mem.files.has(crashExt)).toBe(false);
  expect(mem.files.has(freezeExt)).toBe(false);
  expect(mem.files.has(killedExt)).toBe(false);
  expect(mem.files.has(watchdogExt)).toBe(false);
  expect(mem.files.has(traversal)).toBe(true);
  expect(mem.files.has(outside)).toBe(true);
});

it("subscribes with API fallback, persists synchronously before JS callback, isolates parse errors, filters normal kills, and skips cleanup on write failure", async () => {
  vi.useFakeTimers();
  const now = new Date(2026, 11, 30, 12, 0, 0).getTime();
  vi.setSystemTime(now);
  const mem = createMemoryFileIo();
  const store = loadStore(mem.fileIo);
  const filesDir = "/sandbox/files";
  const dir = `${filesDir}/nuwax-diagnostics`;
  mem.dirs.add(dir);
  mem.files.set(`${dir}/enabled`, String(now - 5000));

  const crashExt = "/data/storage/el2/log/hiappevent/APP_CRASH_10.log";
  const freezeExt = "/data/storage/el2/log/watchdog/freeze_11.log";
  const failedExt = "/data/storage/el2/log/hiappevent/APP_CRASH_fail.log";
  mem.files.set(crashExt, "Reason:SIGABRT\n#00 pc 000010 /system/lib/libfoo.so(bar+1)\n");
  mem.files.set(freezeExt, "at sampleFunc (entry:12:3)\n");
  mem.files.set(failedExt, "Reason:SIGSEGV\n");

  const registered: Array<{ name: string; appEventFilters: Array<{ names: string[] }>; onReceive: (domain: string, groups: unknown[]) => void }> = [];
  let rejectFirst = true;
  const hiAppEvent = {
    domain: { OS: "OS" },
    event: { APP_CRASH: "APP_CRASH", APP_FREEZE: "APP_FREEZE" },
    addWatcher: vi.fn((observer: typeof registered[number]) => {
      if (rejectFirst && observer.appEventFilters[0].names.includes("APP_KILLED")) {
        throw new Error("unsupported");
      }
      registered.push(observer);
    }),
    removeWatcher: vi.fn(),
  };

  const api = loadUtsClass(
    "uni_modules/nuwax-diagnostic-logs/utssdk/app-harmony/DiagnosticCrashWatcher.ets",
    "({ prepareCrashWatcher, startHarmonyCrashWatcher, stopCrashWatcher })",
    { ...store, fileIo: mem.fileIo, deviceInfo: { sdkApiVersion: 20 }, hiAppEvent },
  );

  expect(api.prepareCrashWatcher(filesDir, "appid=test\n")).toBe(true);
  // First attempt with APP_KILLED threw, fallback registered APP_CRASH + APP_FREEZE
  expect(hiAppEvent.addWatcher).toHaveBeenCalledTimes(2);
  expect(registered[0].appEventFilters[0].names).toEqual(["APP_CRASH", "APP_FREEZE"]);

  // Deliver batch BEFORE JS callback is bound: one malformed event, one normal APP_KILLED, one abnormal APP_KILLED, one APP_CRASH, one APP_FREEZE
  const badEvent = {
    name: "APP_CRASH",
    get params() { throw new Error("boom"); },
  };
  registered[0].onReceive("OS", [{
    name: "APP_CRASH",
    appEventInfos: [
      badEvent,
      {
        name: "APP_KILLED",
        params: { time: now + 1, pid: 100, reason: "UserRequest", bundle_version: "1.5.0" },
      },
      {
        name: "APP_KILLED",
        params: { time: now + 2, pid: 101, reason: "RssThresholdKiller", foreground: true, bundle_version: "1.5.0" },
      },
      {
        name: "APP_CRASH",
        params: { time: now + 3, pid: 102, crash_type: "NativeCrash", bundle_version: "1.5.0", log_over_limit: true, external_log: [crashExt] },
      },
      {
        name: "APP_FREEZE",
        params: { time: now + 4, pid: 103, fault_type: "THREAD_BLOCK_6S", bundle_version: "1.5.0", external_log: [freezeExt] },
      },
    ],
  }]);

  // Immediately persisted synchronously BEFORE awaiting enrichCrashes
  expect(mem.files.has(`${dir}/crash-${now + 2}-harmony-killed-101.log`)).toBe(true);
  expect(mem.files.has(`${dir}/crash-${now + 3}-harmony-102.log`)).toBe(true);
  expect(mem.files.has(`${dir}/crash-${now + 4}-harmony-freeze-103.log`)).toBe(true);
  expect(mem.files.has(`${dir}/crash-${now + 1}-harmony-killed-100.log`)).toBe(false);

  // Flush async enrichment
  await Promise.resolve();
  await Promise.resolve();
  await vi.runAllTimersAsync();

  expect(mem.files.get(`${dir}/crash-${now + 2}-harmony-killed-101.log`)).toContain("event_type=APP_KILLED kill_reason=RssThresholdKiller");
  expect(mem.files.get(`${dir}/crash-${now + 3}-harmony-102.log`)).toContain("log_over_limit=1");
  expect(mem.files.get(`${dir}/crash-${now + 3}-harmony-102.log`)).toContain("#00 pc 000010 libfoo.so");
  expect(mem.files.get(`${dir}/crash-${now + 4}-harmony-freeze-103.log`)).toContain("event_type=APP_FREEZE");
  expect(mem.files.get(`${dir}/crash-${now + 4}-harmony-freeze-103.log`)).toContain("at sampleFunc (entry:12:3)");
  expect(mem.files.has(crashExt)).toBe(false);
  expect(mem.files.has(freezeExt)).toBe(false);

  // Now bind JS callback and verify buffered reports and drops flush
  const reports: Array<[number, string, string, boolean]> = [];
  const drops: Array<[string, string]> = [];
  api.startHarmonyCrashWatcher(
    filesDir,
    "appid=test\n",
    (time: number, id: string, details: string, persisted: boolean) => reports.push([time, id, details, persisted]),
    (reason: string, eventType: string) => drops.push([reason, eventType]),
  );
  expect(drops).toEqual([["parse_failed", "APP_CRASH"]]);
  expect(reports.map((r) => [r[1], r[3]])).toEqual([
    ["harmony-killed-101", true],
    ["harmony-102", true],
    ["harmony-freeze-103", true],
  ]);

  // Write failure must NOT delete external_log and passes persisted=false
  mem.setFailOpen(true);
  reports.length = 0;
  registered[0].onReceive("OS", [{
    name: "APP_CRASH",
    appEventInfos: [{
      name: "APP_CRASH",
      params: { time: now + 5, pid: 104, crash_type: "NativeCrash", bundle_version: "1.5.0", external_log: [failedExt] },
    }],
  }]);
  await Promise.resolve();
  await Promise.resolve();
  await vi.runAllTimersAsync();
  expect(mem.files.has(failedExt)).toBe(true);
  expect(reports.length).toBe(1);
  expect(reports[0][3]).toBe(false);

  api.stopCrashWatcher();
  expect(hiAppEvent.removeWatcher).toHaveBeenCalledTimes(1);
});

it("registers watcher early on Harmony, appends timeline once without overwriting persisted body, notifies listeners, and records crash_drop", async () => {
  vi.useFakeTimers();
  const now = new Date(2026, 11, 30, 12, 0, 0).getTime();
  vi.setSystemTime(now);
  const directory = "/sandbox/nuwax-diagnostics/";
  const files = new Map<string, string>([
    [`${directory}enabled`, String(now - 10000)],
    [`${directory}runtime-${now - 2000}-events.log`, `${new Date(now - 2000).toISOString()} app_ready\n`],
    [`${directory}crash-${now - 1000}-harmony-77.log`, "NATIVE_BODY\n"],
  ]);

  let onReport: ((time: number, id: string, details: string, persisted: boolean) => void) | undefined;
  let onDrop: ((reason: string, eventType: string) => void) | undefined;
  const prepareDiagnosticCrashObserver = vi.fn(() => true);
  const startHarmonyDiagnosticCrashObserver = vi.fn((_meta: string, r: typeof onReport, d: typeof onDrop) => {
    onReport = r;
    onDrop = d;
  });

  type Op = { filePath: string; data?: string; success: (res?: unknown) => void; fail: (err: { errMsg: string }) => void };
  let failNextWrite = false;
  const filesystem = {
    stat: vi.fn(({ path, success }: { path: string; success: (res: unknown) => void }) =>
      success({ stats: files.has(path) ? [{ stats: { size: files.get(path)!.length, lastModifiedTime: now } }] : [] })),
    readdir: vi.fn(({ success }: { success: (res: unknown) => void }) =>
      success({ files: [...files.keys()].map((p) => p.slice(directory.length)) })),
    readFile: vi.fn(({ filePath, success }: Op) => success({ data: files.get(filePath) ?? "" })),
    writeFile: vi.fn(({ filePath, data, success, fail }: Op) => {
      if (failNextWrite) {
        failNextWrite = false;
        fail({ errMsg: "disk full" });
        return;
      }
      files.set(filePath, data ?? "");
      success();
    }),
    appendFile: vi.fn(({ filePath, data, success }: Op) => {
      files.set(filePath, (files.get(filePath) ?? "") + (data ?? ""));
      success();
    }),
    unlink: vi.fn(({ filePath, success }: Op) => {
      files.delete(filePath);
      success();
    }),
  };

  vi.stubGlobal("uni", {
    env: { USER_DATA_PATH: "/sandbox" },
    getFileSystemManager: () => filesystem,
    getAppBaseInfo: () => ({ appId: "test", appVersion: "1.5.0", appVersionCode: 150 }),
    getDeviceInfo: () => ({ deviceBrand: "test", deviceModel: "test", osName: "HarmonyOS", osVersion: "5.0" }),
  });

  const fileOps = loadUtsClass(
    "utils/diagnostics/portableFiles.uts",
    "({ diagnosticFileInfo, readDiagnosticDirectory, readDiagnosticText, removeDiagnosticFile, setDiagnosticDirectory, writeDiagnosticText })",
    {},
    "APP-HARMONY",
  );
  const portable = loadUtsClass(
    "utils/diagnostics/portable.uts",
    "({ flushPortableDiagnosticEvents, refreshPortableDiagnosticLogs, subscribePortableDiagnosticReports })",
    {
      ...fileOps,
      prepareDiagnosticCrashObserver,
      startHarmonyDiagnosticCrashObserver,
      startDiagnosticCrashObserver: vi.fn(),
      stopDiagnosticCrashObserver: vi.fn(),
      readDiagnosticChatMemory: vi.fn(async () => ""),
      exportDiagnosticLogs: vi.fn(),
    },
    "APP-HARMONY",
  );

  const listener = vi.fn();
  const unsubscribe = portable.subscribePortableDiagnosticReports(listener);
  expect(await portable.refreshPortableDiagnosticLogs()).toBe(true);
  expect(prepareDiagnosticCrashObserver).toHaveBeenCalledTimes(1);
  expect(startHarmonyDiagnosticCrashObserver).toHaveBeenCalledTimes(1);

  // Persisted crash should preserve NATIVE_BODY and append timeline once
  onReport!(now - 1000, "harmony-77", "IGNORED_OVERWRITE", true);
  await vi.runAllTimersAsync();
  await Promise.resolve();
  await portable.flushPortableDiagnosticEvents();
  const persistedPath = `${directory}crash-${now - 1000}-harmony-77.log`;
  expect(files.get(persistedPath)).toContain("NATIVE_BODY");
  expect(files.get(persistedPath)).not.toContain("IGNORED_OVERWRITE");
  expect(files.get(persistedPath)).toContain("[recent_events_before_crash]");
  expect(listener).toHaveBeenCalledTimes(1);

  // Repeating persisted notification must not duplicate timeline section
  onReport!(now - 1000, "harmony-77", "IGNORED_OVERWRITE", true);
  await vi.runAllTimersAsync();
  expect((files.get(persistedPath)!.match(/\[recent_events_before_crash\]/g) ?? []).length).toBe(1);

  // Unsubscribe stops further notifications
  unsubscribe();
  onDrop!("parse_failed", "APP_CRASH");
  failNextWrite = true;
  onReport!(now - 500, "harmony-88", "FALLBACK_BODY", false);
  await vi.runAllTimersAsync();
  await portable.flushPortableDiagnosticEvents();
  const runtimeContent = [...files.entries()].filter(([k]) => k.includes("/runtime-")).map(([, v]) => v).join("\n");
  expect(runtimeContent).toContain("custom.diagnostics.crash_drop reason=parse_failed event_type=APP_CRASH");
  expect(runtimeContent).toContain("custom.diagnostics.crash_drop reason=write_failed event_type=unknown");
  expect(listener).toHaveBeenCalledTimes(1);
});
