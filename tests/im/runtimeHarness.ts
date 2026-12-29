import { DynamicListController } from "@/uni_modules/nuwax-virtual-list/core/window.uts";
import { cardBodyHeight, textBodyHeight } from "@/pages/message/components/chat-view-model/row-layout.uts";
import { MediaFrames } from "@/uni_modules/nuwax-media-view/core/media-frame.uts";
import { RowSignals } from "@/uni_modules/nuwax-virtual-list/core/controller.uts";
import { RefreshQueue } from "@/uni_modules/nuwax-data-cache/core/refresh-queue.uts";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";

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
  if (path.endsWith("/chat-avatar-source.uts") && !scope.getAvatarFailures) {
    const getAvatarFailures = loadUtsClass("utils/im/avatarFailures.uts", "getAvatarFailures", {
      getPersistentAuthSessionId: () => "",
    }, platform);
    scope = { ...scope, getAvatarFailures };
  }
  if (path.endsWith("/chat-message-actions.uts") || path.endsWith("/chat-realtime.uts")) {
    scope = { RowSignals, ...scope };
  }
  if (path.endsWith("/chat-media.uts")) {
    scope = { RowSignals, ...scope, ChatAvatarSource: loadUtsClass(
      "pages/message/components/chat-view-runtime/chat-avatar-source.uts", "ChatAvatarSource", scope, platform) };
  }
  if (path.endsWith("/chat-timeline.uts")) {
    const ListScheduler = loadUtsClass("uni_modules/nuwax-virtual-list/core/scheduler.uts", "ListScheduler", {}, platform);
    const ListViewport = loadUtsClass("uni_modules/nuwax-virtual-list/core/viewport.uts", "ListViewport", scope, platform);
    const ListAnchors = loadUtsClass("uni_modules/nuwax-virtual-list/core/anchors.uts", "ListAnchors", scope, platform);
    scope = { ListAnchors, ListScheduler, ListViewport, cardBodyHeight, textBodyHeight, DynamicListController, RowSignals, MediaFrames, RefreshQueue, ...scope, ChatHistorySource: loadUtsClass(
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
