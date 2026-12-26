import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { videoBoxHeight } from "@/pages/message/components/chat-view-model/video-layout.uts";
import { pictureContentHeight } from "@/pages/message/components/chat-view-model/picture-layout.uts";

export function utsForPlatform(source: string, platform: string): string {
  const flags = new Set([platform]);
  if (platform.startsWith("APP-")) flags.add("APP");
  if (platform === "H5") flags.add("WEB");
  const active = [true];
  return source.split("\n").filter((line) => {
    const directive = line.match(/^\s*\/\/\s*#(ifdef|ifndef|endif)\s*(.*)$/);
    if (!directive) return active.at(-1);
    const [, kind, condition] = directive;
    if (kind === "endif") {
      active.pop();
    } else {
      const matches = condition.split("||").some((flag) => flags.has(flag.trim()));
      active.push(Boolean(active.at(-1)) && (kind === "ifdef" ? matches : !matches));
    }
    return false;
  }).join("\n");
}

export const noChatSnapshots = {
  readChatSnapshot: () => null, saveChatSnapshot: () => {}, dropChatSnapshot: () => {},
};

// 只复用当前测试模块内的转译文本。每次仍读取源码、注入独立的 mock 并创建新作用域。
const compiled = new Map<string, { source: string; code: string }>();

// test:related 按调用点的第一个参数选测，递归加载也用完整路径。
export function loadUtsClass(path: string, className: string, scope: Record<string, unknown>, platform?: string) {
  if (path === "utils/im/imChatCache.uts") scope = { ...noChatSnapshots, ...scope };
  if (path.endsWith("/chat-media.uts")) {
    scope = { ...scope, ChatAvatarSource: loadUtsClass(
      "pages/message/components/chat-view-runtime/chat-avatar-source.uts", "ChatAvatarSource", scope, platform) };
  }
  if (path.endsWith("/chat-timeline.uts")) {
    scope = { ...scope, ChatHistorySource: loadUtsClass(
      "pages/message/components/chat-view-runtime/chat-history-source.uts", "ChatHistorySource", scope, platform) };
  }
  const source = readFileSync(path, "utf8");
  const key = `${platform ?? ""}:${path}`;
  let cached = compiled.get(key);
  if (cached?.source !== source) {
    const body = source
      .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*$/gm, "")
      .replace(/^export\s+\{[^}]+\}\s+from\s+["'][^"']+["'];\s*$/gm, "")
      .replace(/^export /gm, "");
    const { code } = transformSync(platform ? utsForPlatform(body, platform) : body, { loader: "ts" });
    cached = { source, code };
    compiled.set(key, cached);
  }
  return new Function(...Object.keys(scope), `${cached.code}; return ${className};`)(...Object.values(scope));
}

export const chatOrder = loadUtsClass("pages/message/components/chat-view-model/message-record.uts",
  "({ msgRowPosKey, compareChatRows, chatInsertIndex, chatSortTime, anchorLaterSends, removeConfirmedPlaceholder })", {});

export const chatTimelineImports = {
  ...chatOrder,
  isWorkCommercialBlockedSync: () => false,
  resolveRepoRequestOrigin: () => "https://example.test",
  parseImRepoDocLinks: () => [],
  ...loadUtsClass("utils/im/imChatCache.uts", "({ CHAT_ENTRY_PAGE_SIZE })", {}),
  chatDeleteVersion: () => 0,
  getCachedChatHasMore: () => null,
  ...loadUtsClass("utils/im/rowWindow.uts", "({ ImRowOffsets, ImRowSlots, ImRowWindow })", {}),
  computed: (read: () => unknown) => ({ get value() { return read(); } }),
  ref: (value: unknown) => ({ value }),
  toRaw: (value: unknown) => value,
  uni: { getWindowInfo: () => ({ windowWidth: 360, windowHeight: 800 }), getElementById: () => null },
  ChatPerformance: class {},
  ChatHistoryGaps: loadUtsClass("pages/message/components/chat-view-runtime/chat-history-gaps.uts", "ChatHistoryGaps", {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    ...chatOrder,
    readString: (record, key) => String(record[key] ?? ""),
    readNumber: (record, key, fallback) => Number(record[key] ?? fallback),
    readBool: (record, key) => record[key] === true,
  }),
  ChatHistoryCache: class {
    update() {}
    reset() {}
    rememberRecords() {}
    forgetRecord() {}
  },
  chatForegroundPressure: { value: false },
  pictureContentHeight,
  videoBoxHeight,
  peekLocalVideoAspect: () => 0,
  isFileCardAtt: (name: string, _url: string) => name.length > 0,
  // IM sync 水位线（真实实现在 utils/im/imSeqWatermarks.uts，页面合并后推进）
  noteImLocalSeq: () => {},
  createImWorkSampler: () => () => {},
  // 进页记录默认关闭，缓存默认算内存命中；安卓原生贴底默认不可用，走原有的「挂锚点 + 探测」。
  recordDiagnosticMeasurements: () => {},
  canRecordLocalDiagnosticLogs: () => false,
  cachedChatRecordsFromDisk: () => false,
  pinChatBottomBeforeDraw: () => null,
};
