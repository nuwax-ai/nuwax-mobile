import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";
import { utsForPlatform } from "../im/runtimeHarness";

function loadMemoryWarning(platform: string) {
  const source = utsForPlatform(readFileSync("utils/diagnostics/memoryWarning.uts", "utf8"), platform)
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*$/gm, "")
    .replace(/^export /gm, "");
  const code = transformSync(source, { loader: "ts" }).code;
  const pressure = vi.fn();
  const record = vi.fn();
  let handler: ((event: { level?: number }) => void) | null = null;
  const uni = { onMemoryWarning: vi.fn((callback: (event: { level?: number }) => void) => { handler = callback; }) };
  new Function("uni", "applyChatForegroundPressure", "recordDiagnosticEvent", "canRecordLocalDiagnosticLogs",
    `${code}; registerDiagnosticMemoryWarning();`)(uni, pressure, record, () => false);
  if (handler == null) throw new Error("onMemoryWarning handler not registered");
  return { pressure, record, emit: (level: number) => handler!({ level }) };
}

it("ignores Harmony background memory levels and keeps foreground alerts", () => {
  const harmony = loadMemoryWarning("APP-HARMONY");
  for (const level of [3, 4, 5, 6, 20, 40, 60, 80]) harmony.emit(level);
  expect(harmony.pressure).not.toHaveBeenCalled();
  expect(harmony.record).not.toHaveBeenCalled();
  harmony.emit(1);
  harmony.emit(10);
  expect(harmony.pressure).toHaveBeenCalledTimes(2);
  expect(harmony.pressure).toHaveBeenCalledWith("system_memory_warning");
});

it("keeps Android background UI_HIDDEN filtered while applying real trim warnings", () => {
  const android = loadMemoryWarning("APP-ANDROID");
  android.emit(20);
  expect(android.pressure).not.toHaveBeenCalled();
  android.emit(10);
  expect(android.pressure).toHaveBeenCalledExactlyOnceWith("system_memory_warning");
});
