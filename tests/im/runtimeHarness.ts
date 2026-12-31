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
  if (path.endsWith("/chat-media.uts")) {
    scope = { ...scope, ChatAvatarSource: loadUtsClass(
      "pages/message/components/chat-view-runtime/chat-avatar-source.uts", "ChatAvatarSource", scope, platform) };
  }
  if (path.endsWith("/chat-timeline.uts")) {
    const ChatCardLayouts = loadUtsClass("pages/message/components/chat-view-runtime/chat-card-layouts.uts", "ChatCardLayouts", {
      ...noChatSnapshots, getImSessionStamp: () => "", getCurrentLanguage: () => "zh", ...scope,
      uni: { getWindowInfo: () => ({ pixelRatio: 1 }) },
      UTSAndroid: { getAppContext: () => null }, UTSHarmony: { getUIAbilityContext: () => ({}) },
    }, platform);
    const ChatEntryJump = loadUtsClass("pages/message/components/chat-view-runtime/chat-entry-jump.uts",
      "ChatEntryJump", scope, platform);
    scope = { ...scope, ChatEntryJump, ChatCardLayouts, ChatHistorySource: loadUtsClass(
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
