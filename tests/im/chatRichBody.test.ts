import { expect, it } from "vitest";
import { applyChatRichText, plainBodyForCopy } from "../../pages/message/components/chat-view-model/message-rich-text.uts";
import { ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";

it("bounds the chat preview without changing the full message", () => {
  const row = Object.assign(new ImMsgRow(), { bodyText: "x".repeat(639) + "😀".repeat(700) });
  const original = row.bodyText;

  applyChatRichText(row, []);

  expect(row.bodyPreview).toBe("x".repeat(639) + "…");
  expect(row.bodyFormatted).toBe(false);
  expect(row.lines).toEqual([]);
  expect(row.bodyText).toBe(original);
  expect(plainBodyForCopy(row.bodyText, [])).toBe(original);
});

it("keeps long multiline and dense formatted text within the preview budget", () => {
  const multiline = Object.assign(new ImMsgRow(), { bodyText: Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n") });
  const dense = Object.assign(new ImMsgRow(), { bodyText: " **text** ".repeat(25) });

  applyChatRichText(multiline, []);
  applyChatRichText(dense, []);

  expect(multiline.bodyPreview.split("\n")).toHaveLength(12);
  expect(dense.bodyPreview).toContain("text");
  expect(dense.bodyPreview).not.toContain("**");
  expect(dense.lines).toEqual([]);
});

it("keeps short rich text and link targets after resetting a previous preview", () => {
  const row = Object.assign(new ImMsgRow(), { bodyPreview: "earlier…", bodyText: "**Bold** [Example](https://example.com)" });

  applyChatRichText(row, []);

  expect(row.bodyPreview).toBe("");
  expect(row.bodyFormatted).toBe(true);
  expect(row.lines[0].segs).toEqual(expect.arrayContaining([
    expect.objectContaining({ text: "Bold", bold: true }),
    expect.objectContaining({ text: "Example", link: true, url: "https://example.com" }),
  ]));
});

it("retains rich text source but delays allocating segments until a row is displayed", () => {
  const row = Object.assign(new ImMsgRow(), { bodyText: "**Bold** [Example](https://example.com)" });
  applyChatRichText(row, [], true);
  expect(row.bodyFormatted).toBe(true);
  expect(row.lines).toHaveLength(0);

  applyChatRichText(row, []);
  expect(row.lines[0].segs.some(segment => segment.link && segment.url === "https://example.com")).toBe(true);
});

it("defers long history previews and restores the same formatted preview when displayed", () => {
  const bodyText = ("**Bold** [Example](https://example.com) ").repeat(40);
  const expected = Object.assign(new ImMsgRow(), { bodyText });
  const history = Object.assign(new ImMsgRow(), { bodyText });
  applyChatRichText(expected, []);
  applyChatRichText(history, [], true);
  expect(history.bodyPreviewDeferred).toBe(true);
  expect(history.bodyPreview).toBe("");
  expect(history.bodyText).toBe(bodyText);
  applyChatRichText(history, []);
  expect(history.bodyPreviewDeferred).toBe(false);
  expect(history.bodyPreview).toBe(expected.bodyPreview);
  expect(history.bodyText).toBe(bodyText);
});
