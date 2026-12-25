import { expect, it } from "vitest";
import { analyzeDiagnosticsText, parseDiagnosticsLog } from "../../scripts/diagnostics/perf-acceptance.mjs";

const START = Date.parse("2026-12-25T15:18:28.000+08:00");
const MESSAGE = "pages/message/message";
const UNION = "pages/union-record/union-record";

/** 导出日志的时间戳带 +08:00 偏移。 */
function stamp(offsetMs: number): string {
  return new Date(START + offsetMs + 8 * 3600 * 1000).toISOString().replace("Z", "+08:00");
}

function ev(offsetMs: number, name: string, route: string, fields: string): string {
  return `${stamp(offsetMs)} ${name}${route ? ` route=${route}` : ""} ${fields}`;
}

function section(version: string, build: string, lines: string[]): string {
  return [
    `===== runtime-2026-12-25-${build}.log =====`,
    `package=com.nuwax.app version=${version} build=${build}`,
    "device=HONOR BKQ-AN00 android=16",
    ...lines,
  ].join("\n");
}

/** 消息与智联录交替点击，首次点智联录；交替本身就是测试动作。 */
function tabTaps(count: number, ui: number, gapMs = 500): string[] {
  const lines: string[] = [];
  for (let index = 0; index < count; index++) {
    const toUnion = index % 2 === 0;
    lines.push(ev(1000 + index * gapMs, "custom.perf.tab_response", toUnion ? UNION : MESSAGE,
      `from=/${toUnion ? MESSAGE : UNION} interaction=switch handler_ms=1 ui_commit_ms=${ui} queue_ms=0 coalesced=0`));
  }
  return lines;
}

/** 一次进群：页面进入默认不带阶段里的预热标记，与 Android 导出的写法一致。 */
function chatEntry(offsetMs: number, instance: number, source: "cache" | "network", ui: number, entry = "page"): string[] {
  return [
    ev(offsetMs, "custom.perf.chat_lifecycle", "/pages/message/chat",
      `list_instance=1798183042383-${instance} entry=${entry} stage=hidden event=init rows=0`),
    ev(offsetMs + 30, "custom.perf.list_initial_data", "pages/message/chat",
      `source=${source} rows=40 ui_commit_ms=${ui} list_instance=1798183042383-${instance} rendered_rows=12 source_ms=0 ` +
      `prepare_ms=11 flush_ms=19 foreground=5 stage=${entry === "pull" ? "preloaded" : "hidden"}`),
  ];
}

function scroll(offsetMs: number, instance: number, frames: number, long: number, max: number): string {
  return ev(offsetMs, "custom.perf.list_scroll", MESSAGE,
    `window_ms=500 frame_intervals=${frames} avg_interval_ms=10 max_interval_ms=${max} intervals_ge_34ms=${long} list_instance=1798183042383-${instance}`);
}

type Report = { status: string; metrics: any; checks: Array<{ name: string; status: string }> };
const firstReport = (text: string): Report => analyzeDiagnosticsText(text)[0];
const check = (report: Report, name: string) => report.checks.find((item) => item.name === name)?.status;
const cacheEntries = (ui: (index: number) => number) =>
  [1, 2, 3].flatMap((index) => chatEntry(1000 + index * 400, index, "cache", ui(index)));

it("reads alternating tab taps as test input and fails only a tab page whose list is rebuilt", () => {
  const taps = tabTaps(24, 70);
  const healthy = firstReport(section("1.5.0", "150", taps));
  expect(healthy.status).toBe("pass");
  expect(check(healthy, "消息 P50")).toBe("pass");
  expect(check(healthy, "智联录 P95")).toBe("pass");
  expect(check(healthy, "切换期间没有列表重建")).toBe("pass");
  expect(check(healthy, "二次进群首屏命中缓存")).toBe("insufficient");

  // 快速连点按另一套门槛判定，不拿自然节奏的尺子去卡。
  const rapid = firstReport(section("1.5.0", "150", tabTaps(24, 250, 150)));
  expect(check(rapid, "消息快速点击 P95")).toBe("pass");
  expect(check(rapid, "消息 P50")).toBeUndefined();

  // 首次切到智联录后 3 秒内的懒挂载与首拉不算；过了宽限还在出首屏记录才是重建。
  const lazyMount = ev(3500, "custom.perf.list_initial_data", UNION,
    "source=cache rows=48 ui_commit_ms=100 list_instance=1798183042383-5");
  const rebuilt = ev(5500, "custom.perf.list_initial_data", MESSAGE,
    "source=cache rows=113 ui_commit_ms=80 list_instance=1798183042383-9");
  expect(check(firstReport(section("1.5.0", "150", [...taps, lazyMount])), "切换期间没有列表重建")).toBe("pass");
  const broken = firstReport(section("1.5.0", "150", [...taps, lazyMount, rebuilt]));
  expect(check(broken, "切换期间没有列表重建")).toBe("fail");
  expect(broken.status).toBe("fail");

  // 一个包里混着两个版本时分开统计，对比基线才不会拿旧版本的数据当同版本。
  const mixed = `${section("1.4.2", "142", tabTaps(2, 20))}\n\n${section("1.5.0", "150", taps)}`;
  expect(parseDiagnosticsLog(mixed).map((item) => item.meta.version)).toEqual(["1.4.2", "1.5.0"]);
});

it("requires a revisited group to open on cached rows without counting preloaded instances", () => {
  const cached = firstReport(section("1.5.0", "150", [...cacheEntries((index) => 60 + index * 20), ...chatEntry(3000, 9, "cache", 900, "pull")]));
  expect(check(cached, "二次进群首屏命中缓存")).toBe("pass");
  expect(cached.metrics.chat.page.cache.p95).toBe(120);
  expect(check(cached, "缓存首屏提交 P95")).toBe("pass");

  // 首次进入那一次可以走网络；出现两次以上就要人工核对是不是缓存没留住。
  const revisited = [...cacheEntries((index) => 60 + index * 20), ...chatEntry(5000, 4, "network", 500), ...chatEntry(6000, 5, "network", 500)];
  expect(check(firstReport(section("1.5.0", "150", revisited)), "二次进群首屏命中缓存")).toBe("warn");
  const firstVisit = [...cacheEntries((index) => 60 + index * 20), ...chatEntry(5000, 4, "network", 500)];
  expect(check(firstReport(section("1.5.0", "150", firstVisit)), "二次进群首屏命中缓存")).toBe("pass");

  // 命中了缓存但提交太慢，用户仍然盯着加载态，按不通过处理。
  const slow = firstReport(section("1.5.0", "150", cacheEntries((index) => 300 + index * 10)));
  expect(check(slow, "缓存首屏提交 P50")).toBe("fail");
  expect(slow.status).toBe("fail");
});

it("ignores scroll tail samples, fails on frozen frames and blocks on memory warnings", () => {
  const steady = [1, 2, 3].map((index) => scroll(1000 + index * 8000, index, 20, 0, 40));
  // 手指刚停时采到的 1–2 帧不是持续滚动，不参与长帧与卡顿判定。
  const tails = [scroll(2000, 7, 1, 1, 180), scroll(9000, 7, 2, 1, 220)];
  const smooth = firstReport(section("1.5.0", "150", [...steady, ...tails]));
  expect(check(smooth, "滚动长帧占比")).toBe("pass");
  expect(check(smooth, "滚动卡顿段占比")).toBe("pass");

  // 四十段里只有一段冻结：卡顿段占比不超标，也必须拦下。
  const many = Array.from({ length: 40 }, (_, index) => scroll(1000 + index * 8000, index + 1, 20, 0, 40));
  const frozen = firstReport(section("1.5.0", "150", [...many, scroll(400000, 99, 20, 2, 600)]));
  expect(check(frozen, "滚动卡顿段占比")).toBe("fail");

  const warned = firstReport(section("1.5.0", "150", [...steady, ev(41000, "app_memory_warning", "", "status=1")]));
  expect(check(warned, "无错误、降级与内存告警")).toBe("fail");
  expect(warned.status).toBe("fail");
});
