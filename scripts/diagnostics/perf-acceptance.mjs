#!/usr/bin/env node
/**
 * 响应性能验收检查：读取「查看与导出诊断日志」得到的 .log 或 .zip，
 * 按 docs/engineering/performance-acceptance.md 的场景与门槛逐项给出判定。
 *
 * 用法：
 *   pnpm perf:accept <日志或zip>... [--baseline <日志或zip>] [--json]
 *
 * .zip 依赖系统 unzip；没有时先手动解压再传 .log。脚本只读，不写任何文件。
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** 验收门槛。改动时同步更新 performance-acceptance.md 的判定表。 */
export const LIMITS = Object.freeze({
  // Tab 切换
  minTabSamples: 10,
  naturalPaceMs: 300,
  sessionGapMs: 5000,
  warmGraceMs: 3000,
  tabCommitMs: { p50: 100, p95: 150, max: 300 },
  tabRapidCommitMs: { p95: 300, max: 500 },
  tabHandlerMs: 16,
  tabQueueMs: 50,
  // 二次进群
  minChatSamples: 3,
  chatNetworkFirstScreens: 1,
  chatCacheReadMs: 200,
  chatCacheCommitMs: { p50: 250, p95: 500, max: 800 },
  // 页面显示之后、列表揭幕之前用户能看到的空白；首帧还没画出来的那段时间不算。
  chatVisibleBlankMs: 100,
  // 滚动
  scrollMinFrames: 10,
  minScrollSamples: 3,
  scrollLongFrameRatio: 0.05,
  scrollHitchMs: 200,
  scrollHitchRatio: 0.05,
  scrollFreezeMs: 500,
  historyApplyMs: 500,
  // 与基线对比
  regressionRatio: 1.3,
  regressionTabMs: 15,
  regressionChatMs: 50,
  regressionChatBlankMs: 30,
});

const TAB_ROUTES = new Set([
  "pages/message/message", "pages/union-record/union-record", "pages/discover/discover", "pages/mine/mine",
  "pages/index/index", "pages/expert-list/expert-list", "pages/app-dev/app-dev",
]);
const CHAT_ROUTE = "pages/message/chat";
const SCROLL_PAGES = new Map([["pages/message/message", "会话列表"], [CHAT_ROUTE, "聊天详情"]]);
const scrollBucket = () => ({ valid: 0, short: 0, frames: 0, longFrames: 0, hitches: 0, freezes: 0, worst: null, ratio: null });
const ROUTE_LABEL = {
  "pages/message/message": "消息", "pages/union-record/union-record": "智联录", "pages/discover/discover": "发现",
  "pages/mine/mine": "我的", "pages/index/index": "任务", "pages/expert-list/expert-list": "专家",
  "pages/app-dev/app-dev": "应用", "pages/message/chat": "群聊/私聊",
};
const LIST_REQUEST_GROUPS = ["im_conversations", "im_contacts", "im_messages"];
const ERROR_EVENT_RE = /^(app_error|page_error|native_crash|request_failed|app_memory_warning|custom_error\.|custom\.diagnostics\.queue_overflow|custom\.perf\.chat_flush_degraded)/;

const EVENT_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3})(?:[+-]\d{2}:\d{2})?\s+(\S+)\s*(.*)$/;
const FIELD_RE = /([A-Za-z_][A-Za-z0-9_]*)=(\S+)/g;

const routeName = (route) => ROUTE_LABEL[route] ?? route;
const number = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

/**
 * 一条进页记录（custom.perf.chat_entry）。reveal_ms、layout_ms 为 -1 表示到离开都没有发生。
 * blankMs 是用户能看到的空白：列表有尺寸到揭幕，再裁掉页面显示之前的部分；量不到为 null。
 */
function chatEntryRecord(fields) {
  const revealMs = number(fields.reveal_ms, -1);
  const layoutMs = number(fields.layout_ms, -1);
  return {
    trigger: fields.trigger ?? "", entry: fields.entry ?? "page", source: fields.source ?? "", target: fields.target ?? "bottom",
    reason: fields.reason ?? "", revealMs, layoutMs, indicatorMs: number(fields.indicator_ms),
    blankMs: revealMs >= 0 && layoutMs >= 0 ? Math.max(0, revealMs - layoutMs) : null,
  };
}

/** 贴底进入的缓存命中：只有这种进页要求看不到加载过程。 */
function cachedBottomEntries(records) {
  return records.filter((item) => item.entry !== "pull" && (item.source === "memory" || item.source === "disk") && item.target === "bottom");
}

function readFields(text) {
  const fields = {};
  for (const match of text.matchAll(FIELD_RE)) fields[match[1]] = match[2];
  return fields;
}

export function percentile(values, ratio) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * ratio) - 1)];
}

function distribution(values) {
  return { n: values.length, p50: percentile(values, 0.5), p95: percentile(values, 0.95), max: values.length ? Math.max(...values) : null };
}

/** 读取导出内容。.zip 用系统 unzip 直接输出各成员：成员自带 ===== 标题行，拼接后仍可解析。 */
export function readDiagnosticsText(file) {
  if (!/\.zip$/i.test(file)) return readFileSync(file, "utf8");
  try {
    return execFileSync("unzip", ["-p", file], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  } catch (_error) {
    throw new Error(`无法用系统 unzip 读取 ${path.basename(file)}，请先手动解压再传 .log`);
  }
}

/** 解析导出日志原文。一个包里可能有多个版本或多次轮转，按「机型 + 版本 + 构建号」分组。Android 的路由不带前导斜杠，统一去掉。 */
export function parseDiagnosticsLog(text) {
  const groups = new Map();
  let current = null;
  let order = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("=====")) {
      current = null;
    } else if (/^(package|appid)=/.test(line)) {
      const fields = readFields(line);
      current = {
        version: fields.version ?? "", build: fields.build ?? "", package: fields.package ?? fields.appid ?? "",
        device: current?.device ?? "", system: current?.system ?? "",
      };
    } else if (line.startsWith("device=")) {
      const body = line.slice("device=".length).trim();
      const cut = body.search(/\s+(android|os)=/);
      current ??= { version: "", build: "", package: "", device: "", system: "" };
      current.device = cut < 0 ? body : body.slice(0, cut);
      current.system = cut < 0 ? "" : body.slice(cut + 1);
    }
    const match = EVENT_RE.exec(line);
    if (match == null) continue;
    current ??= { version: "", build: "", package: "", device: "", system: "" };
    const key = `${current.device}|${current.version}|${current.build}`;
    if (!groups.has(key)) groups.set(key, { key, meta: { ...current }, events: [] });
    const fields = readFields(match[3]);
    groups.get(key).events.push({
      t: Date.parse(match[1]), at: match[1], name: match[2], route: String(fields.route ?? "").replace(/^\/+/, ""), fields, order: order++,
    });
  }
  return [...groups.values()];
}

/** 相邻两次点击超过 sessionGapMs 没有新点击，视为新一轮切换。 */
function splitTabSessions(tabs) {
  const sessions = [];
  for (const event of tabs) {
    let session = sessions[sessions.length - 1];
    if (session == null || event.t - session.end > LIMITS.sessionGapMs) {
      session = { start: event.t, end: event.t, taps: [], firstSwitch: new Map() };
      sessions.push(session);
    }
    const gap = session.taps.length === 0 ? null : event.t - session.end;
    session.taps.push({ event, gap, natural: gap != null && gap >= LIMITS.naturalPaceMs, rapid: gap != null && gap < LIMITS.naturalPaceMs });
    session.end = event.t;
    const target = event.route;
    if (!session.firstSwitch.has(target)) session.firstSwitch.set(target, event.t);
  }
  return sessions;
}

/** 切换窗口内落在列表页上的列表首屏与会话/联系人/消息类请求。首次切到某个 tab 后的挂载和首拉不计。 */
function tabSessionFindings(session, events) {
  const end = session.end + 1000;
  const graceFor = (route) => (session.firstSwitch.get(route) ?? session.start) + LIMITS.warmGraceMs;
  const rebuilds = [];
  const requests = {};
  for (const event of events) {
    if (event.t < session.start || event.t > end || event.t <= graceFor(event.route)) continue;
    if (event.name === "custom.perf.list_initial_data" && TAB_ROUTES.has(event.route)) rebuilds.push(event);
    if (event.name === "custom.perf.request_volume" && TAB_ROUTES.has(event.route) && LIST_REQUEST_GROUPS.includes(event.fields.group)) {
      requests[event.fields.group] = (requests[event.fields.group] ?? 0) + 1;
    }
  }
  return { rebuilds, requests };
}

export function collectPerformance(events) {
  const sorted = [...events].sort((a, b) => a.t - b.t || a.order - b.order);
  const ofName = (name) => sorted.filter((event) => event.name === name);
  const metrics = {
    span: sorted.length ? { from: sorted[0].at, to: sorted[sorted.length - 1].at, events: sorted.length } : { from: "", to: "", events: 0 },
    tabs: { total: 0, sessions: 0, byTarget: {}, gaps: [], handlerMax: 0, queueMax: 0, coalesced: 0, retap: 0, rebuilds: 0, requests: {} },
    lists: {},
    chat: { page: {}, pull: {}, entry: { legacy: 0, records: [] } },
    scroll: { ...scrollBucket(), byPage: {} },
    navigation: { opened: [], other: 0 },
    viewport: { normal: 0, abnormal: 0, clipped: 0, restored: 0 },
    history: { failed: 0, slowApply: 0 },
    requests: { completed: 0, failed: 0, slow: 0, byGroup: {} },
    errors: {},
  };

  const tabs = ofName("custom.perf.tab_response");
  metrics.tabs.total = tabs.length;
  const sessions = splitTabSessions(tabs);
  metrics.tabs.sessions = sessions.length;
  for (const session of sessions) {
    const findings = tabSessionFindings(session, sorted);
    metrics.tabs.rebuilds += findings.rebuilds.length;
    for (const [group, count] of Object.entries(findings.requests)) {
      metrics.tabs.requests[group] = (metrics.tabs.requests[group] ?? 0) + count;
    }
    for (const { event, gap, natural, rapid } of session.taps) {
      const bucket = metrics.tabs.byTarget[event.route] ??= { ui: [], naturalUi: [], rapidUi: [] };
      bucket.ui.push(number(event.fields.ui_commit_ms));
      if (natural) {
        bucket.naturalUi.push(number(event.fields.ui_commit_ms));
        metrics.tabs.gaps.push(gap);
      } else if (rapid) {
        bucket.rapidUi.push(number(event.fields.ui_commit_ms));
      }
      metrics.tabs.coalesced += number(event.fields.coalesced);
      if (event.fields.interaction === "retap") metrics.tabs.retap += 1;
      metrics.tabs.handlerMax = Math.max(metrics.tabs.handlerMax, number(event.fields.handler_ms));
      metrics.tabs.queueMax = Math.max(metrics.tabs.queueMax, number(event.fields.queue_ms));
    }
  }
  for (const bucket of Object.values(metrics.tabs.byTarget)) {
    bucket.all = distribution(bucket.ui);
    bucket.natural = distribution(bucket.naturalUi);
    bucket.rapid = distribution(bucket.rapidUi);
  }

  const entryOf = new Map();
  for (const event of ofName("custom.perf.chat_lifecycle")) {
    if (event.fields.list_instance != null && !entryOf.has(event.fields.list_instance)) {
      entryOf.set(event.fields.list_instance, event.fields.entry ?? "");
    }
  }
  for (const event of ofName("custom.perf.list_initial_data")) {
    const source = event.fields.source ?? "";
    const list = metrics.lists[`${event.route}|${source}`] ??= { ui: [], sourceMsMax: 0, rows: new Set() };
    list.ui.push(number(event.fields.ui_commit_ms));
    list.sourceMsMax = Math.max(list.sourceMsMax, number(event.fields.source_ms));
    list.rows.add(event.fields.rows ?? "");
    if (event.route !== CHAT_ROUTE) continue;
    // 进群方式取自同一实例的生命周期；没有记录时按提交前的阶段推断。
    const entry = entryOf.get(event.fields.list_instance ?? "") || (event.fields.stage === "preloaded" ? "pull" : "page");
    const chat = metrics.chat[entry === "pull" ? "pull" : "page"][source] ??= { ui: [], sourceMsMax: 0, stages: {} };
    chat.ui.push(number(event.fields.ui_commit_ms));
    chat.sourceMsMax = Math.max(chat.sourceMsMax, number(event.fields.source_ms));
    const stage = event.fields.stage ?? "";
    chat.stages[stage] = (chat.stages[stage] ?? 0) + 1;
  }
  const finish = (item) => ({ ...distribution(item.ui), sourceMsMax: item.sourceMsMax,
    rows: [...(item.rows ?? [])].sort().join("/") || null, stages: item.stages ?? null });
  for (const [key, list] of Object.entries(metrics.lists)) metrics.lists[key] = finish(list);
  for (const entry of ["page", "pull"]) {
    for (const [source, chat] of Object.entries(metrics.chat[entry])) metrics.chat[entry][source] = finish(chat);
  }
  // 旧版本在来源确定时就写出 chat_entry，没有来源与揭幕字段（source 缺失），只能计数。
  for (const event of ofName("custom.perf.chat_entry")) {
    if (event.fields.source == null) metrics.chat.entry.legacy += 1;
    else metrics.chat.entry.records.push(chatEntryRecord(event.fields));
  }

  // 只有帧数足够的采样段才代表持续滚动；1–2 帧的段多是手指刚停时采到的收尾间隔。
  for (const event of ofName("custom.perf.list_scroll")) {
    const frames = number(event.fields.frame_intervals);
    const interval = number(event.fields.max_interval_ms);
    const buckets = [metrics.scroll];
    if (SCROLL_PAGES.has(event.route)) buckets.push(metrics.scroll.byPage[event.route] ??= scrollBucket());
    for (const bucket of buckets) {
      if (frames < LIMITS.scrollMinFrames) {
        bucket.short += 1;
        continue;
      }
      bucket.valid += 1;
      bucket.frames += frames;
      bucket.longFrames += number(event.fields.intervals_ge_34ms);
      if (interval >= LIMITS.scrollHitchMs) bucket.hitches += 1;
      if (interval >= LIMITS.scrollFreezeMs) bucket.freezes += 1;
      bucket.worst = Math.max(bucket.worst ?? 0, interval);
      bucket.ratio = bucket.longFrames / bucket.frames;
    }
  }

  for (const event of ofName("custom.perf.conversation_navigation")) {
    if (event.fields.stage === "opened") metrics.navigation.opened.push(number(event.fields.duration_ms));
    else if (event.fields.stage !== "requested") metrics.navigation.other += 1;
  }
  // 挂载瞬间可能还没有尺寸。只看有数据的实测，区分布局复核异常与原生裁剪。
  for (const { fields } of ofName("custom.perf.conversation_viewport")) {
    if (!fields.state || number(fields.rows) <= 0) continue;
    const viewport = metrics.viewport;
    const after = fields.stage === "after_fill" || fields.stage === "after_restore";
    if (fields.state !== "ok") {
      if (fields.stage === "confirm" || after) viewport.abnormal++;
    } else if (["clipped", "zero", "parent_zero", "hidden", "detached"].includes(fields.native)) {
      viewport.clipped++;
    } else {
      viewport.normal++;
      if (after) viewport.restored++;
    }
  }
  for (const event of ofName("custom.perf.chat_history_page")) {
    if (event.fields.result === "failed") metrics.history.failed += 1;
    else if (number(event.fields.apply_ms) >= LIMITS.historyApplyMs) metrics.history.slowApply += 1;
  }
  for (const event of ofName("custom.perf.request_volume")) {
    metrics.requests.completed += number(event.fields.completed);
    metrics.requests.failed += number(event.fields.failed);
    metrics.requests.slow += number(event.fields.slow);
    const group = event.fields.group ?? "";
    metrics.requests.byGroup[group] = (metrics.requests.byGroup[group] ?? 0) + number(event.fields.completed);
  }
  for (const event of sorted) {
    if (ERROR_EVENT_RE.test(event.name)) metrics.errors[event.name] = (metrics.errors[event.name] ?? 0) + 1;
  }
  return metrics;
}

const ms = (value) => (value == null ? "-" : `${Math.round(value)}ms`);
const within = (value, limit) => value != null && value <= limit;

/**
 * 逐项判定。status 含义：
 *   pass 通过 / fail 不通过 / warn 需人工核对 / insufficient 样本不足 / unmeasured 日志无法判定。
 */
export function evaluatePerformance(metrics) {
  const checks = [];
  const add = (group, name, status, result, limit) => checks.push({ group, name, status, result, limit });
  const gates = (group, label, dist, limits, note, keys = ["p50", "p95", "max"]) => {
    for (const key of keys) {
      const title = { p50: "P50", p95: "P95", max: "最大值" }[key];
      add(group, `${label} ${title}`, within(dist[key], limits[key]) ? "pass" : "fail",
        `${ms(dist[key])}${key === "p50" || keys.length < 3 ? `（n=${dist.n}）` : ""}${note}`, `≤ ${limits[key]}ms`);
    }
  };

  const tabs = metrics.tabs;
  if (tabs.total === 0) {
    add("tab", "Tab 切换", "insufficient", "日志里没有 tab_response", "先做切换场景");
  } else {
    // 自然节奏与快速点击分开设门槛：快速连点时提交要等上一拍，耗时天然偏长。
    for (const [route, bucket] of Object.entries(tabs.byTarget).sort((a, b) => a[0].localeCompare(b[0]))) {
      const decided = [];
      if (bucket.natural.n >= LIMITS.minTabSamples) {
        gates("tab", routeName(route), bucket.natural, LIMITS.tabCommitMs, "");
        decided.push(true);
      }
      if (bucket.rapid.n >= LIMITS.minTabSamples) {
        gates("tab", `${routeName(route)}快速点击`, bucket.rapid, LIMITS.tabRapidCommitMs, "", ["p95", "max"]);
        decided.push(true);
      }
      if (decided.length === 0) {
        add("tab", `${routeName(route)}切换提交`, "insufficient", `n=${bucket.all.n}`, `同一节奏 n ≥ ${LIMITS.minTabSamples}`);
      }
    }
    add("tab", "切换处理与排队", tabs.handlerMax <= LIMITS.tabHandlerMs && tabs.queueMax <= LIMITS.tabQueueMs ? "pass" : "fail",
      `handler 最大 ${tabs.handlerMax}ms，排队最大 ${tabs.queueMax}ms`, `≤ ${LIMITS.tabHandlerMs}ms / ≤ ${LIMITS.tabQueueMs}ms`);
    add("tab", "切换期间没有列表重建", tabs.rebuilds === 0 ? "pass" : "fail", `${tabs.rebuilds} 条首屏记录`, "0");
    const requests = Object.entries(tabs.requests).map(([group, count]) => `${group}×${count}`).join(" ");
    add("tab", "切换期间列表页上的整表请求", requests ? "warn" : "pass", requests || "无",
      "受控纯切换场景下应为 0");
  }

  const viewport = metrics.viewport;
  if (viewport && viewport.normal + viewport.abnormal + viewport.clipped > 0) {
    add("tab", "消息列表视口", viewport.abnormal || viewport.clipped ? "warn" : "pass",
      `正常 ${viewport.normal} 次（含修正后 ${viewport.restored} 次），复核异常 ${viewport.abnormal} 次，原生不可见 ${viewport.clipped} 次`,
      "异常时核对返回录屏和修正后的视口");
  }
  const page = metrics.chat.page;
  const cache = page.cache;
  if (cache == null || cache.n < LIMITS.minChatSamples) {
    add("cache", "二次进群首屏命中缓存", "insufficient", `n=${cache?.n ?? 0}`, `n ≥ ${LIMITS.minChatSamples}`);
  } else {
    const network = page.network?.n ?? 0;
    add("cache", "二次进群首屏命中缓存", network <= LIMITS.chatNetworkFirstScreens ? "pass" : "warn",
      `缓存首屏 ${cache.n} 次，网络首屏 ${network} 次`, `网络首屏 ≤ ${LIMITS.chatNetworkFirstScreens}（首次进入那一次）`);
    add("cache", "读缓存耗时", cache.sourceMsMax <= LIMITS.chatCacheReadMs ? "pass" : "fail",
      `最大 ${cache.sourceMsMax}ms`, `≤ ${LIMITS.chatCacheReadMs}ms`);
    gates("cache", "缓存首屏提交", cache, LIMITS.chatCacheCommitMs, "");
  }
  // 加载提示与可见空白只看贴底进入的缓存命中。带未读或跳转目标的进入本来就要等定位，
  // 预热实例不是页面进入，都不参与；它们只在明细里报。
  const records = metrics.chat.entry?.records ?? [];
  const cachedEntries = cachedBottomEntries(records);
  const unrevealed = cachedEntries.filter((item) => item.reason === "none").length;
  const decided = cachedEntries.filter((item) => item.reason !== "none");
  if (decided.length === 0) {
    // 有缓存页面进入却一条带揭幕字段的记录都没有：旧版本日志。既不能判通过，也不能判不通过。
    const legacy = records.length === 0 && (cache?.n ?? 0) > 0;
    const detail = legacy
      ? `日志里的 chat_entry 没有揭幕字段（旧版本，${metrics.chat.entry?.legacy ?? 0} 条）`
      : `n=0${unrevealed > 0 ? `，另有 ${unrevealed} 次到离开仍未揭幕` : ""}`;
    add("cache", "命中缓存时不出现加载提示", legacy ? "unmeasured" : "insufficient", detail, "0 次");
    add("cache", "命中缓存时内容区可见空白", legacy ? "unmeasured" : "insufficient", detail, `≤ ${LIMITS.chatVisibleBlankMs}ms`);
  } else {
    // 样本不足时只要有一次违规就先判不通过，不能因为样本少而放过。
    const short = decided.length < LIMITS.minChatSamples;
    const shown = decided.filter((item) => item.indicatorMs > 0);
    add("cache", "命中缓存时不出现加载提示", shown.length > 0 ? "fail" : short ? "insufficient" : "pass",
      `${shown.length}/${decided.length} 次出现，最长 ${shown.length ? Math.max(...shown.map((item) => item.indicatorMs)) : 0}ms`, "0 次");
    const measured = decided.filter((item) => item.blankMs != null);
    const over = measured.filter((item) => item.blankMs > LIMITS.chatVisibleBlankMs);
    const blankMax = measured.length ? Math.max(...measured.map((item) => item.blankMs)) : null;
    const missing = decided.length - measured.length;
    add("cache", "命中缓存时内容区可见空白", over.length > 0 ? "fail" : missing > 0 ? "unmeasured" : short ? "insufficient" : "pass",
      `最大 ${ms(blankMax)}，超限 ${over.length} 次，实测 ${measured.length}/${decided.length} 次`, `≤ ${LIMITS.chatVisibleBlankMs}ms`);
    const timeouts = decided.filter((item) => item.reason === "timeout").length;
    if (timeouts > 0) add("cache", "缓存进群贴底超时", "warn", `${timeouts} 次`, "核对末条消息是否可见");
  }
  if (unrevealed > 0) add("cache", "进页后到离开仍未揭幕", "warn", `${unrevealed} 次（reason=none）`, "0 次");

  const checkScroll = (scroll, prefix = "") => {
    if (scroll.valid < LIMITS.minScrollSamples) {
      add("scroll", prefix + "滚动采样", "insufficient", `有效采样段 ${scroll.valid}`, `n ≥ ${LIMITS.minScrollSamples}`);
      return;
    }
    add("scroll", prefix + "滚动长帧占比", scroll.ratio <= LIMITS.scrollLongFrameRatio ? "pass" : "fail",
      `${(scroll.ratio * 100).toFixed(1)}%（${scroll.longFrames}/${scroll.frames} 帧，${scroll.valid} 段）`, `≤ ${LIMITS.scrollLongFrameRatio * 100}%`);
    const hitchRatio = scroll.hitches / scroll.valid;
    add("scroll", prefix + "滚动卡顿段占比", hitchRatio <= LIMITS.scrollHitchRatio && scroll.freezes === 0 ? "pass" : "fail",
      `≥ ${LIMITS.scrollHitchMs}ms 的 ${scroll.hitches}/${scroll.valid} 段，最长 ${ms(scroll.worst)}`,
      `≥ ${LIMITS.scrollHitchMs}ms 的段 ≤ ${LIMITS.scrollHitchRatio * 100}%，无 ≥ ${LIMITS.scrollFreezeMs}ms`);
  };
  checkScroll(metrics.scroll);
  if (Object.keys(metrics.scroll.byPage).length > 0) {
    for (const [route, label] of SCROLL_PAGES) {
      const page = metrics.scroll.byPage[route] ?? scrollBucket();
      checkScroll(page, label);
      add("scroll", label + "滑动顺畅度", page.valid ? "unmeasured" : "insufficient",
        page.valid ? "需同机对照录屏，抽样无法判断画面位移" : "未采到有效滚动", "无可复现的停顿、白屏、跳位、反向窜动或停稳后漂移");
    }
  }
  add("scroll", "历史翻页", metrics.history.failed === 0 && metrics.history.slowApply === 0 ? "pass" : "warn",
    `失败 ${metrics.history.failed} 次，本地准备 ≥ ${LIMITS.historyApplyMs}ms ${metrics.history.slowApply} 次`, "0 / 0");

  const errors = Object.entries(metrics.errors).map(([name, count]) => `${name}=${count}`).join(" ");
  add("zero", "无错误、降级与内存告警", errors ? "fail" : "pass", errors || "无", "0");
  const requested = metrics.requests.completed + metrics.requests.failed > 0;
  add("zero", "请求失败", !requested ? "insufficient" : metrics.requests.failed === 0 ? "pass" : "warn",
    requested ? `${metrics.requests.failed} / ${metrics.requests.completed}` : "日志里没有 request_volume", "0");
  return checks;
}

/** 同机型对比基线：中位数变慢超过比例且超出绝对余量才算回归，避免小数值上的百分比抖动误报。 */
function compareBaseline(metrics, base, checks) {
  for (const [route, label] of SCROLL_PAGES) {
    const page = metrics.scroll.byPage[route];
    const prior = base.scroll.byPage[route];
    if (!page || !prior || page.valid < LIMITS.minScrollSamples || prior.valid < LIMITS.minScrollSamples) continue;
    const rate = (bucket) => `${(bucket.ratio * 100).toFixed(1)}%（${bucket.longFrames}/${bucket.frames}）`;
    checks.push({ group: "regression", name: label + "长帧占比对比基线",
      status: page.ratio > prior.ratio ? "warn" : "pass",
      result: `${rate(prior)} → ${rate(page)}`, limit: "升高时复测同一操作并核对录屏" });
  }
  const worse = (current, previous, marginMs) => current > previous * LIMITS.regressionRatio && current - previous > marginMs;
  const add = (name, status, result) => checks.push({ group: "regression", name, status, result,
    limit: `中位数慢 ≥ ${Math.round((LIMITS.regressionRatio - 1) * 100)}%` });
  for (const [route, bucket] of Object.entries(metrics.tabs.byTarget)) {
    const medianOf = (item) => (item.natural.n >= LIMITS.minTabSamples ? item.natural.p50 : item.all.n >= LIMITS.minTabSamples ? item.all.p50 : null);
    const current = medianOf(bucket);
    const previous = base.tabs.byTarget[route] ? medianOf(base.tabs.byTarget[route]) : null;
    const name = `${routeName(route)}切换提交对比基线`;
    if (current == null || previous == null) add(name, "insufficient", "样本不足");
    else add(name, worse(current, previous, LIMITS.regressionTabMs) ? "fail" : "pass", `${ms(previous)} → ${ms(current)}`);
  }
  const current = metrics.chat.page.cache;
  const previous = base.chat.page.cache;
  if (current?.n >= LIMITS.minChatSamples && previous?.n >= LIMITS.minChatSamples) {
    add("进群缓存首屏提交对比基线", worse(current.p50, previous.p50, LIMITS.regressionChatMs) ? "fail" : "pass",
      `${ms(previous.p50)} → ${ms(current.p50)}`);
  }
  const blankOf = (item) => cachedBottomEntries(item.chat.entry?.records ?? []).filter((entry) => entry.blankMs != null).map((entry) => entry.blankMs);
  const blank = blankOf(metrics);
  const baseBlank = blankOf(base);
  if (blank.length >= LIMITS.minChatSamples && baseBlank.length >= LIMITS.minChatSamples) {
    add("进群缓存可见空白对比基线", worse(percentile(blank, 0.5), percentile(baseBlank, 0.5), LIMITS.regressionChatBlankMs) ? "fail" : "pass",
      `${ms(percentile(baseBlank, 0.5))} → ${ms(percentile(blank, 0.5))}`);
  }
}

export function analyzeDiagnosticsText(text, baselineText = null) {
  const baseline = baselineText == null ? [] : parseDiagnosticsLog(baselineText)
    .map((group) => ({ meta: group.meta, metrics: collectPerformance(group.events) }));
  return parseDiagnosticsLog(text).map((group) => {
    const metrics = collectPerformance(group.events);
    const checks = evaluatePerformance(metrics);
    if (baselineText != null) {
      const sameDevice = baseline.filter((item) => group.meta.device && item.meta.device === group.meta.device);
      if (sameDevice.length === 0) {
        checks.push({ group: "regression", name: "基线机型一致", status: "warn",
          result: `基线来自 ${baseline.map((item) => item.meta.device || "未知机型").join("、")}，耗时不可直接对比`, limit: "同机型" });
      }
      for (const item of sameDevice) compareBaseline(metrics, item.metrics, checks);
    }
    return { meta: group.meta, metrics, checks, status: overallStatus(checks) };
  });
}

const STATUS_LABEL = { pass: "通过", fail: "不通过", warn: "待核对", insufficient: "样本不足", unmeasured: "无法判定" };
const GROUP_TITLE = { tab: "Tab 切换响应", cache: "二次进群与缓存加载", scroll: "滑动与加载", zero: "零容忍", regression: "与基线对比" };

/** 每个场景的主指标是否可判定：切换看有没有哪个 tab 的样本够数，进群与滚动看主指标是否样本不足；
 *  进群还可能缺少揭幕或布局时间。 */
function scenarioCoverage(checks) {
  const decided = (group, pattern) => checks.some((check) =>
    check.group === group && pattern.test(check.name) && (check.status === "pass" || check.status === "fail"));
  const chat = checks.filter((check) => check.group === "cache");
  return {
    tab: decided("tab", / (P50|P95|最大值)$/) ? "decided" : "insufficient",
    cache: chat.some((check) => check.status === "insufficient") ? "insufficient"
      : chat.some((check) => check.status === "unmeasured") ? "unmeasured" : "decided",
    scroll: checks.some((check) => check.group === "scroll" && check.status === "unmeasured") ? "unmeasured"
      : checks.some((check) => check.group === "scroll" && check.status === "insufficient") ? "insufficient" : "decided",
  };
}

export function overallStatus(checks) {
  if (checks.some((check) => check.status === "fail")) return "fail";
  if (checks.some((check) => check.status === "warn" || check.status === "unmeasured")) return "warn";
  const coverage = scenarioCoverage(checks);
  return Object.values(coverage).every((state) => state === "insufficient") ? "insufficient" : "pass";
}

function formatChecks(checks) {
  const lines = [];
  for (const group of Object.keys(GROUP_TITLE)) {
    const items = checks.filter((check) => check.group === group);
    if (items.length === 0) continue;
    lines.push(`### ${GROUP_TITLE[group]}`, "", "| 判定 | 项目 | 结果 | 门槛 |", "| --- | --- | --- | --- |");
    for (const check of items) lines.push(`| ${STATUS_LABEL[check.status]} | ${check.name} | ${check.result} | ${check.limit} |`);
    lines.push("");
  }
  return lines.join("\n");
}

function formatMetrics(metrics) {
  const lines = [];
  const tabs = Object.entries(metrics.tabs.byTarget).sort((a, b) => a[0].localeCompare(b[0]));
  if (tabs.length > 0) {
    lines.push("| 切换到 | 自然节奏 P50 / P95 / 最大 | 快速点击 P95 / 最大 |", "| --- | --- | --- |");
    for (const [route, bucket] of tabs) {
      const natural = bucket.natural.n > 0 ? `${ms(bucket.natural.p50)} / ${ms(bucket.natural.p95)} / ${ms(bucket.natural.max)}（n=${bucket.natural.n}）` : "-";
      const rapid = bucket.rapid.n > 0 ? `${ms(bucket.rapid.p95)} / ${ms(bucket.rapid.max)}（n=${bucket.rapid.n}）` : "-";
      lines.push(`| ${routeName(route)} ${route} | ${natural} | ${rapid} |`);
    }
    lines.push("", `共 ${metrics.tabs.total} 次切换、${metrics.tabs.sessions} 轮；自然节奏下相邻间隔中位 ${ms(percentile(metrics.tabs.gaps, 0.5))}，` +
      `最短 ${ms(metrics.tabs.gaps.length ? Math.min(...metrics.tabs.gaps) : null)}；双击定位 ${metrics.tabs.retap} 次，合并点击 ${metrics.tabs.coalesced} 次。`, "");
  }
  const chatRows = [];
  for (const [entry, label] of [["page", "页面进入"], ["pull", "预热"]]) {
    for (const [source, item] of Object.entries(metrics.chat[entry])) {
      chatRows.push(`| ${label} | ${source} | ${item.n} | ${ms(item.p50)} | ${ms(item.p95)} | ${ms(item.max)} | ${item.sourceMsMax} |`);
    }
  }
  if (chatRows.length > 0) {
    lines.push("| 进群方式 | 首屏来源 | 样本 | P50 | P95 | 最大 | 读缓存最大(ms) |", "| --- | --- | --- | --- | --- | --- | --- |");
    lines.push(...chatRows, "");
  }
  const records = metrics.chat.entry?.records ?? [];
  if (records.length > 0) {
    lines.push("| 进群方式 | 数据来源 | 进入目标 | 样本 | 揭幕 P50 / P95 / 最大 | 可见空白 P50 / 最大 | 加载提示最长 | 揭幕路径 |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |");
    const groups = new Map();
    for (const item of records) groups.set(`${item.entry}|${item.source}|${item.target}`, [...(groups.get(`${item.entry}|${item.source}|${item.target}`) ?? []), item]);
    for (const [key, items] of groups) {
      const [kind, source, target] = key.split("|");
      const revealed = items.filter((item) => item.revealMs >= 0).map((item) => item.revealMs);
      const blank = items.filter((item) => item.blankMs != null).map((item) => item.blankMs);
      const reasons = new Map();
      for (const item of items) reasons.set(item.reason || "-", (reasons.get(item.reason || "-") ?? 0) + 1);
      lines.push(`| ${kind === "pull" ? "预热" : "页面进入"} | ${source} | ${target} | ${items.length}` +
        ` | ${revealed.length ? `${ms(percentile(revealed, 0.5))} / ${ms(percentile(revealed, 0.95))} / ${ms(Math.max(...revealed))}` : "-"}` +
        ` | ${blank.length ? `${ms(percentile(blank, 0.5))} / ${ms(Math.max(...blank))}` : "-"}` +
        ` | ${Math.max(...items.map((item) => item.indicatorMs))}ms` +
        ` | ${[...reasons].map(([reason, count]) => `${reason}×${count}`).join(" ")} |`);
    }
    lines.push("", "揭幕与可见空白都从页面显示起算；可见空白不含首帧之前的时间。`-1` 表示到离开都没有揭幕或量到列表尺寸。", "");
  }
  const others = Object.entries(metrics.lists).filter(([key]) => !key.startsWith(`${CHAT_ROUTE}|`));
  if (others.length > 0) {
    lines.push("| 列表首屏 | 样本 | P50 | P95 | 最大 | 行数 |", "| --- | --- | --- | --- | --- | --- |");
    for (const [key, item] of others) {
      const [route, source] = key.split("|");
      lines.push(`| ${routeName(route)} ${source} | ${item.n} | ${ms(item.p50)} | ${ms(item.p95)} | ${ms(item.max)} | ${item.rows ?? "-"} |`);
    }
    lines.push("");
  }
  if (metrics.scroll.valid > 0 || metrics.scroll.short > 0) {
    lines.push(`滚动采样 ${metrics.scroll.valid} 段有效、${metrics.scroll.short} 段过短未计入：长帧 ${metrics.scroll.longFrames}/${metrics.scroll.frames} 帧` +
      `（${((metrics.scroll.ratio ?? 0) * 100).toFixed(1)}%），最长帧间隔 ${ms(metrics.scroll.worst)}。`, "");
  }
  const requests = Object.entries(metrics.requests.byGroup).sort((a, b) => b[1] - a[1]).map(([group, count]) => `${group}=${count}`).join(" ");
  lines.push(`请求完成 ${metrics.requests.completed}（${requests || "无"}），失败 ${metrics.requests.failed}，≥2s ${metrics.requests.slow}。`);
  const opened = metrics.navigation.opened;
  if (opened.length > 0) lines.push(`点会话到页面打开：P50 ${ms(percentile(opened, 0.5))}，P95 ${ms(percentile(opened, 0.95))}（n=${opened.length}）。`);
  return lines.join("\n");
}

const clock = (at) => at.slice(5, 19).replace("T", " ");

export function formatReport(reports) {
  const lines = ["# 响应性能验收检查", ""];
  for (const { file, meta, metrics, checks, status } of reports) {
    const coverage = scenarioCoverage(checks);
    const decided = Object.keys(coverage).filter((group) => coverage[group] === "decided").map((group) => GROUP_TITLE[group]);
    const missing = Object.keys(coverage).filter((group) => coverage[group] === "insufficient").map((group) => GROUP_TITLE[group]);
    const unmeasured = Object.keys(coverage).filter((group) => coverage[group] === "unmeasured").map((group) => GROUP_TITLE[group]);
    lines.push(`## ${meta.device || "未知机型"} ${meta.system} · ${meta.version || "?"}(${meta.build || "?"})`, "",
      `来源：${file}`, "",
      `事件 ${metrics.span.events} 条，${clock(metrics.span.from)} – ${clock(metrics.span.to)}`,
      `结论：**${STATUS_LABEL[status]}**。已判定：${decided.join("、") || "无"}；样本不足：${missing.join("、") || "无"}` +
      `${unmeasured.length > 0 ? `；无法判定：${unmeasured.join("、")}` : ""}。`, "",
      formatChecks(checks), "### 指标明细", "", formatMetrics(metrics), "");
  }
  return `${lines.join("\n")}\n`;
}

function parseArgs(argv) {
  const options = { files: [], baseline: null, json: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--json") options.json = true;
    else if (arg === "--baseline" || arg.startsWith("--baseline=")) {
      const value = arg === "--baseline" ? argv[++index] : arg.slice("--baseline=".length);
      if (!value) throw new Error("--baseline 需要一个日志或 zip 路径");
      options.baseline = value;
    } else if (arg.startsWith("--")) throw new Error(`未知参数 ${arg}`);
    else options.files.push(arg);
  }
  if (options.files.length === 0) {
    throw new Error("用法: pnpm perf:accept <日志或zip>... [--baseline <日志或zip>] [--json]");
  }
  if (options.baseline != null && options.files.length !== 1) throw new Error("带 --baseline 时只接受一个当前日志");
  return options;
}

function main(argv) {
  const options = parseArgs(argv);
  const baselineText = options.baseline == null ? null : readDiagnosticsText(options.baseline);
  const reports = options.files.flatMap((file) =>
    analyzeDiagnosticsText(readDiagnosticsText(file), baselineText).map((report) => ({ file, ...report })));
  if (options.json) process.stdout.write(`${JSON.stringify(reports, null, 2)}\n`);
  else process.stdout.write(formatReport(reports));
  process.exitCode = reports.some((report) => report.status === "fail") ? 1 : 0;
}

if (process.argv[1] != null && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error?.message ?? error}\n`);
    process.exitCode = 2;
  }
}
