import { expect, it, vi } from "vitest";
import { ImMsgAtt, ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";
import { loadUtsClass } from "./runtimeHarness";

it.each(["APP-ANDROID"])("opens original image URLs instead of display variants on %s", (platform) => {
  const image = Object.assign(new ImMsgRow(), { msgId: "1", msgType: "image", imageUrl: "/api/f/s3/a.png?ak=x&w=448" });
  const attachment = Object.assign(new ImMsgAtt(), { url: "/api/f/s3/b.png?ak=y&w=448" });
  const rich = Object.assign(new ImMsgRow(), { msgId: "2", imageAtts: [attachment] });
  const preview = vi.fn();
  const nativeViewer = vi.fn(() => true);
  const Preview = loadUtsClass("pages/message/components/chat-view-runtime/chat-media-preview.uts", "ChatMediaPreview", {
    ref: (value: unknown) => ({ value }), isRemoteSvgUrl: () => false,
    openNativeImageViewer: nativeViewer, previewImageCompat: preview, getImSessionStamp: () => "session", getLocalMediaCacheRevision: () => 0,
  }, platform);
  const view = new Preview({
    session: { convId: { value: "conversation" }, isChatCurrent: () => true },
    timeline: { messages: { value: [image, rich] } },
    media: { chatMediaOrigins: new Map([[image.imageUrl, "/api/f/s3/a.png"], [attachment.url, "/api/f/s3/b.png"]]) },
    gestures: { rowPressFired: false, pageTapSwallowed: () => false },
    messageActions: { multiGuard: () => false, multiSwallow: () => false },
  });
  view.handleImageMsgTap(image);
  if (platform === "APP-ANDROID") {
    expect(nativeViewer.mock.calls[0][0]).toEqual(["/api/f/s3/a.png", "/api/f/s3/b.png"]);
  } else {
    expect(preview).toHaveBeenCalledWith(["/api/f/s3/a.png", "/api/f/s3/b.png"], "/api/f/s3/a.png");
  }
});
