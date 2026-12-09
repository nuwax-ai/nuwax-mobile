import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("App meeting link navigation", () => {
  const system = readFileSync("utils/system.uts", "utf8");
  const start = system.indexOf("export function openNativeMeetingInviteLink");
  const end = system.indexOf("/**", start);
  const helper = system.slice(start, end);
  const chatMessageRow = readFileSync("pages/message/components/chat-message-row.uvue", "utf8");
  const preview = readFileSync("pages/message/components/chat-view-runtime/chat-media-preview.uts", "utf8");
  const actions = readFileSync("pages/message/components/chat-view-runtime/chat-message-actions.uts", "utf8");

  it("routes Harmony meeting links to the native join page", () => {
    expect(helper).toContain("// #ifdef APP-ANDROID || APP-IOS || APP-HARMONY");
    expect(helper).toContain("// #ifndef APP-ANDROID || APP-IOS || APP-HARMONY");
    expect(helper).toContain("/subpackages/pages/im-meeting/im-meeting-join?room=");
    expect(helper).toContain("&auto=1");
  });

  it("uses the meeting-link interceptor for message links and action cards", () => {
    expect(preview).toContain("handleExternalLinkInWebview(url, \"\")");
    expect(preview).toContain("if (openNativeMeetingInviteLink(url)) return;");
    expect(chatMessageRow).toContain("@join=\"handleBubbleTap(msg)\"");
    expect(actions).toContain("/subpackages/pages/im-meeting/im-meeting-room?room=");
  });
});
