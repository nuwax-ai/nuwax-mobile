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

type EntryShape = {
  /** 旧版本日志：chat_entry 在来源确定时就写出，没有来源和揭幕字段。 */
  legacy?: boolean;
  /** 杀进程后重开，缓存来自磁盘快照。 */
  disk?: boolean;
  target?: string;
  revealMs?: number;
  layoutMs?: number;
  indicatorMs?: number;
  reason?: string;
};

/** 一次进群：页面进入默认不带阶段里的预热标记，与 Android 导出的写法一致。
 *  chat_entry 默认是一回合格的贴底进入：页面显示后 30ms 列表有尺寸，55ms 揭幕，看不到加载提示。 */
function chatEntry(
  offsetMs: number, instance: number, source: "cache" | "network", ui: number, entry = "page", shape: EntryShape = {},
): string[] {
  const listInstance = `list_instance=1798183042383-${instance}`;
  const reveal = shape.legacy
    ? ev(offsetMs + 30, "custom.perf.chat_entry", "/pages/message/chat", `${listInstance} trigger=entry info_ms=2 paint_ms=6`)
    : ev(offsetMs + (shape.revealMs ?? 55), "custom.perf.chat_entry", "/pages/message/chat",
      `${listInstance} trigger=entry entry=${entry} source=${source === "cache" ? (shape.disk ? "disk" : "memory") : "network"}` +
      ` target=${shape.target ?? "bottom"} info_ms=2 paint_ms=6 reveal_ms=${shape.revealMs ?? 55} layout_ms=${shape.layoutMs ?? 30}` +
      ` indicator_ms=${shape.indicatorMs ?? 0} reason=${shape.reason ?? "probe"}`);
  return [
    ev(offsetMs, "custom.perf.chat_lifecycle", "/pages/message/chat", `${listInstance} entry=${entry} stage=hidden event=init rows=0`),
    ev(offsetMs + 30, "custom.perf.list_initial_data", "pages/message/chat",
      `source=${source} rows=40 ui_commit_ms=${ui} ${listInstance} rendered_rows=12 source_ms=0 ` +
      `prepare_ms=11 flush_ms=19 foreground=5 stage=${entry === "pull" ? "preloaded" : "hidden"}`),
    reveal,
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

/** count 次贴底进入的缓存命中，都带着 shape 描述的揭幕记录。 */
const cachedVisits = (shape: EntryShape = {}, count = 3): string[] =>
  Array.from({ length: count }, (_, index) => chatEntry(1400 + index * 400, index + 1, "cache", 60, "page", shape)).flat();
const INDICATOR = "命中缓存时不出现加载提示";
const BLANK = "命中缓存时内容区可见空白";

it("fails a cached revisit that shows a loading indicator or a blank longer than the limit", () => {
  const clean = firstReport(section("1.5.0", "150", cachedVisits({ disk: true })));
  expect(check(clean, INDICATOR)).toBe("pass");
  expect(check(clean, BLANK)).toBe("pass");
  expect(clean.status).toBe("pass");
  // 可见空白从列表有尺寸起算，不是从页面显示起算；磁盘来源单独可见。
  expect(clean.metrics.chat.entry.records.map((item: { source: string; blankMs: number | null }) => [item.source, item.blankMs])).toEqual(
    [["disk", 25], ["disk", 25], ["disk", 25]]);

  // 加载提示只要出现过就不通过，样本再少也一样。
  const indicator = firstReport(section("1.5.0", "150",
    [...cachedVisits({}, 2), ...chatEntry(2200, 3, "cache", 60, "page", { indicatorMs: 40 })]));
  expect(check(indicator, INDICATOR)).toBe("fail");
  expect(indicator.status).toBe("fail");

  // 页面显示 40ms 后列表才有尺寸，180ms 才揭幕：用户盯着 140ms 空白。
  const blank = firstReport(section("1.5.0", "150",
    [...cachedVisits({}, 2), ...chatEntry(2200, 3, "cache", 60, "page", { revealMs: 180, layoutMs: 40 })]));
  expect(check(blank, BLANK)).toBe("fail");
  expect(check(blank, INDICATOR)).toBe("pass");

  // 鸿蒙式：页面显示 300ms 后才画出首帧，330ms 揭幕。只看揭幕耗时会误判，可见空白其实只有 30ms。
  const slowFirstFrame = firstReport(section("1.5.0", "150", cachedVisits({ revealMs: 330, layoutMs: 300 })));
  expect(check(slowFirstFrame, BLANK)).toBe("pass");
});

it("never passes or fails an old log and keeps positioning entries out of the verdict", () => {
  // 旧版本日志有缓存页面进入，但 chat_entry 没有揭幕字段：两条都无法判定，整体待核对。
  const legacy = firstReport(section("1.5.0", "150", cachedVisits({ legacy: true })));
  expect(check(legacy, INDICATOR)).toBe("unmeasured");
  expect(check(legacy, BLANK)).toBe("unmeasured");
  expect(check(legacy, "二次进群首屏命中缓存")).toBe("pass");
  expect(legacy.status).toBe("warn");

  // 到离开都没揭幕的进页没有可判定的内容，记待核对而不是通过。
  const unrevealed = firstReport(section("1.5.0", "150",
    [...cachedVisits({}, 2), ...chatEntry(2200, 3, "cache", 60, "page", { reason: "none", revealMs: -1, layoutMs: -1 })]));
  expect(check(unrevealed, "进页后到离开仍未揭幕")).toBe("warn");
  expect(check(unrevealed, BLANK)).toBe("insufficient");
  expect(unrevealed.status).toBe("warn");

  // 带未读定位、跳转目标的进入本来就要等定位，预热实例不是页面进入：都不计入，只在明细里报。
  for (const excluded of [cachedVisits({ target: "unread", revealMs: 900, layoutMs: 30 }),
    Array.from({ length: 3 }, (_, index) => chatEntry(1400 + index * 400, index + 1, "cache", 60, "pull", { revealMs: 900 })).flat()]) {
    const report = firstReport(section("1.5.0", "150", excluded));
    expect(check(report, BLANK)).toBe("insufficient");
    expect(check(report, INDICATOR)).toBe("insufficient");
  }
  expect(check(firstReport(section("1.5.0", "150", cachedVisits({}, 2))), BLANK)).toBe("insufficient");
});

it("does not let smooth scrolling hide unverified cached entries", () => {
  const steady = [1, 2, 3].map(i => scroll(4000 + i * 8000, i, 20, 0, 30));
  const report = (shape: EntryShape) => firstReport(section("1.5.0", "150",
    [...steady, ...cachedVisits(), ...chatEntry(3200, 4, "cache", 60, "page", shape)]));
  const incomplete = report({ reason: "confirm", layoutMs: -1 });
  expect(check(incomplete, BLANK)).toBe("unmeasured");
  expect(incomplete.status).toBe("warn");
  expect(report({ reason: "timeout" }).status).toBe("warn");
  expect(check(report({ reason: "timeout", target: "unread" }), BLANK)).toBe("pass");
  expect(report({ reason: "timeout", revealMs: 600 }).status).toBe("fail");
});

it("flags persistent list gaps and native clipping without treating a transient mount as a white screen", () => {
  const viewport = (fields: string) => ev(3000, "custom.perf.conversation_viewport", MESSAGE, fields);
  const report = (...samples: string[]) => firstReport(section("1.5.0", "150",
    [...cachedVisits(), ...samples.map(viewport)]));
  expect(report("stage=attached native=zero", "stage=resume state=zero rows=35",
    "stage=confirm state=ok rows=35").status).toBe("pass");
  expect(report("stage=resume state=ok rows=50 native=clipped").status).toBe("warn");
  expect(report("stage=confirm state=gap rows=50", "stage=after_restore state=ok rows=50").status).toBe("warn");
  expect(report("stage=after_fill state=zero rows=50").status).toBe("warn");
  expect(report("stage=confirm state=empty rows=0").status).toBe("pass");
});

it("compares the visible blank of cached revisits against a baseline from the same device", () => {
  const baseline = section("1.5.0", "150", cachedVisits());
  const [fixed] = analyzeDiagnosticsText(section("1.5.0", "151", cachedVisits({ revealMs: 20, layoutMs: 15 })), baseline);
  expect(check(fixed, "进群缓存可见空白对比基线")).toBe("pass");
  // 90ms 的空白没超 100ms 的硬门槛，但比基线慢了这么多，对比基线要拦下。
  const [regressed] = analyzeDiagnosticsText(section("1.5.0", "151", cachedVisits({ revealMs: 120, layoutMs: 30 })), baseline);
  expect(check(regressed, BLANK)).toBe("pass");
  expect(check(regressed, "进群缓存可见空白对比基线")).toBe("fail");
  expect(regressed.status).toBe("fail");
});

it("ignores scroll tail samples, fails on frozen frames and blocks on memory warnings", () => {
  const steady = [1, 2, 3].map((index) => scroll(1000 + index * 8000, index, 20, 0, 40));
  // 手指刚停时采到的 1–2 帧不是持续滚动，不参与长帧与卡顿判定。
  const tails = [scroll(2000, 7, 1, 1, 180), scroll(9000, 7, 2, 1, 220)];
  const smooth = firstReport(section("1.5.0", "150", [...steady, ...tails]));
  expect(check(smooth, "滚动长帧占比")).toBe("pass");
  expect(check(smooth, "滚动卡顿段占比")).toBe("pass");
  expect(check(smooth, "会话列表滑动顺畅度")).toBe("unmeasured");
  expect(check(smooth, "聊天详情滑动顺畅度")).toBe("insufficient");
  expect(smooth.status).toBe("warn");

  // 长帧占比合计只有 5%，但聊天详情单独达到 10%，不能被列表平均掉。
  const chat = [4, 5, 6].map(i => scroll(1000 + i * 8000, i, 20, 2, 65).replace(MESSAGE, "pages/message/chat"));
  const mixed = firstReport(section("1.5.0", "150", [...steady, ...chat]));
  expect(check(mixed, "滚动长帧占比")).toBe("pass");
  expect(check(mixed, "会话列表滚动长帧占比")).toBe("pass");
  expect(check(mixed, "聊天详情滚动长帧占比")).toBe("fail");
  expect(mixed.status).toBe("fail");

  const baseline = section("1.5.0", "150", steady);
  const higher = [1, 2, 3].map(i => scroll(1000 + i * 8000, i, 40, 1, 45));
  const [trend] = analyzeDiagnosticsText(section("1.5.0", "151", higher), baseline);
  expect(check(trend, "会话列表滚动长帧占比")).toBe("pass");
  expect(check(trend, "会话列表长帧占比对比基线")).toBe("warn");

  // 四十段里只有一段冻结：卡顿段占比不超标，也必须拦下。
  const many = Array.from({ length: 40 }, (_, index) => scroll(1000 + index * 8000, index + 1, 20, 0, 40));
  const frozen = firstReport(section("1.5.0", "150", [...many, scroll(400000, 99, 20, 2, 600)]));
  expect(check(frozen, "滚动卡顿段占比")).toBe("fail");

  const warned = firstReport(section("1.5.0", "150", [...steady, ev(41000, "app_memory_warning", "", "status=1")]));
  expect(check(warned, "无错误、降级与内存告警")).toBe("fail");
  expect(warned.status).toBe("fail");
});
