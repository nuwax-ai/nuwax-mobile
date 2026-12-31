import { afterEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";

afterEach(() => vi.useRealTimers());

// events.uts 分为 Android 原生写入和 iOS / 鸿蒙共用的便携写入。
const platforms = ["APP-ANDROID", "APP-HARMONY"];

it.each(platforms)("aggregates request volume without URLs on %s", platform => {
  vi.useFakeTimers();
  vi.setSystemTime(100000);
  const write = vi.fn();
  let enabled = true;
  let revision = 0;
  const report = loadUtsClass("utils/diagnostics/events.uts", "recordRequestVolume", {
    canRecordLocalDiagnosticLogs: () => enabled,
    localDiagnosticSettingsRevision: () => revision,
    appendDiagnosticEvent: write, recordPortableDiagnosticEvent: write,
  }, platform);
  const route = "/pages/message/chat";
  const url = "/api/instant-message/conversations/private/messages?token=secret";
  report(route, url, 99900, false);
  report(route, url, 98000, true);
  report(route, url, 99950, false);
  expect(write).toHaveBeenCalledTimes(1);
  vi.setSystemTime(110000);
  report(route, url, 109900, false);
  expect(write).toHaveBeenCalledTimes(2);
  expect(write.mock.lastCall![5]).toBe("group=im_messages completed=3 failed=1 slow=1 max_ms=2000");
  expect(JSON.stringify(write.mock.calls)).not.toMatch(/private|secret|token/);
  enabled = false;
  revision++;
  report(route, url, 110000, false);
  enabled = true;
  revision++;
  report(route, url, 110000, false);
  expect(write).toHaveBeenCalledTimes(3);
  expect(write.mock.lastCall![5]).toBe("group=im_messages completed=1 failed=0 slow=0 max_ms=0");
});

it.each(platforms)("records request context without URL or native error text on %s", platform => {
  const write = vi.fn();
  let enabled = true;
  const report = loadUtsClass("utils/diagnostics/events.uts", "recordRequestFailure", {
    canRecordLocalDiagnosticLogs: () => enabled,
    appendDiagnosticEvent: write, recordPortableDiagnosticEvent: write,
  }, platform);
  const reportHistory = () => report("pages/message/chat", "/api/instant-message/conversations/1234567890123/messages?ak=secret",
    Date.now() - 120, "600003", "request:fail timeout https://private.test/secret");
  reportHistory();
  const [name, , route, , , fields] = write.mock.calls[0];
  expect([name, route]).toEqual(["request_failed", "pages/message/chat"]);
  expect(fields).toMatch(/^group=im_messages kind=timeout err_code=600003 duration_ms=\d+$/);
  for (const operation of ["submit", "detail"]) {
    report("pages/message/chat", "/api/vote/" + operation + "?id=secret", Date.now(), "5", "timeout secret");
    expect(write.mock.lastCall![5]).toMatch(new RegExp("^group=im_vote_" + operation + " kind=timeout err_code=5 duration_ms=\\d+$"));
  }
  enabled = false;
  reportHistory();
  expect(write).toHaveBeenCalledTimes(3);
});

it("keeps the Harmony crash report if one attachment fails and recovers safe frames from the next", async () => {
  const path = "/data/storage/el2/log/hiappevent/APP_CRASH_";
  const receive = vi.fn();
  const owner = {};
  const fileIo = {
    stat: vi.fn().mockRejectedValueOnce(new Error("denied")).mockResolvedValue({ size: 900000 }),
    readText: vi.fn(async () => "Reason:SIGSEGV(SEGV_MAPERR)\n#00 pc 0000fe /private/secret/libdemo.so(symbol+4) | extra%\nBearer secret"),
  };
  const store = loadUtsClass("uni_modules/nuwax-diagnostic-logs/utssdk/app-harmony/DiagnosticCrashStore.ets",
    "({ buildCrashReportName, cleanupExternalLogs, isSafeExternalLogPath, persistCrashSync, readFirstAllowedTime })",
    { fileIo });
  const deliver = loadUtsClass("uni_modules/nuwax-diagnostic-logs/utssdk/app-harmony/DiagnosticCrashWatcher.ets",
    "(async (groups) => { watcher = active; receive = callback; await deliverCrashes(groups, active); })",
    {
      ...store,
      fileIo,
      deviceInfo: { sdkApiVersion: 20 },
      hiAppEvent: { domain: { OS: "OS" }, event: { APP_CRASH: "APP_CRASH", APP_FREEZE: "APP_FREEZE" } },
      active: owner,
      callback: receive,
    });
  await deliver([{ appEventInfos: [{ params: {
    time: 1797756886887, pid: 36430, crash_type: "NativeCrash", bundle_version: "1.4.5",
    external_log: ["/private/outside", path + "a", path + "b"],
  } }] }]);
  expect(fileIo.stat).toHaveBeenCalledTimes(2);
  expect(fileIo.readText).toHaveBeenCalledWith(path + "b", { length: 128 * 1024 });
  const details = receive.mock.calls[0][2];
  expect(details).toContain("stack_files=3 stack_read=1 stack_failed=1 stack_candidates=1 stack_frames=1 signal=SIGSEGV");
  expect(details).toContain("#00 pc 0000fe libdemo.so");
  expect(details).not.toMatch(/secret|private|denied/);
});

it.each(platforms)("remembers when the top page was shown, with diagnostics off, and never exports it on %s", platform => {
  vi.useFakeTimers();
  vi.setSystemTime(5000);
  const write = vi.fn();
  const page = { route: platform === "APP-ANDROID" ? "pages/message/chat" : "/pages/message/chat" };
  const api = loadUtsClass("utils/diagnostics/events.uts", "({ recordDiagnosticPageShow, diagnosticPageShownAt })", {
    canRecordLocalDiagnosticLogs: () => false,
    appendDiagnosticEvent: write, recordPortableDiagnosticEvent: write,
    getCurrentPages: () => [page],
  }, platform);
  expect(api.diagnosticPageShownAt("/pages/message/chat")).toBe(0);
  api.recordDiagnosticPageShow();
  expect(api.diagnosticPageShownAt("/pages/message/chat")).toBe(5000);
  expect(api.diagnosticPageShownAt("pages/message/chat")).toBe(5000);
  expect(api.diagnosticPageShownAt("pages/message/message")).toBe(0);
  expect(write).not.toHaveBeenCalled();
});
