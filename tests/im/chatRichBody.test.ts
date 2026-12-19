import { expect, it } from "vitest";
import { applyChatRichText, buildFullRichLines, plainBodyForCopy } from "../../pages/message/components/chat-view-model/message-rich-text.uts";
import { ImMember, ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";

it("renders escaped stars literally inside and outside real emphasis like PC IM", () => {
  const members = [Object.assign(new ImMember(), { token: "同事" })];
  const bodyText = "@同事 返回里没有 \\*\\* ，**之前web端加了 \\*\\*，请确认**";
  const row = Object.assign(new ImMsgRow(), { bodyText });
  applyChatRichText(row, members);
  for (const lines of [row.lines, buildFullRichLines(bodyText, members)]) {
    expect(lines[0].segs.map(s => [s.text, s.mention, s.bold, s.italic])).toEqual([
      ["@同事", true, false, false],
      [" 返回里没有 ** ，", false, false, false],
      ["之前web端加了 **，请确认", false, true, false],
    ]);
  }
  expect(plainBodyForCopy(bodyText, members)).toBe("@同事 返回里没有 ** ，之前web端加了 **，请确认");
  expect(row.bodyText).toBe(bodyText);
});

it("pairs only unescaped markers and preserves literal code and paired backslashes", () => {
  const text = "\\\\**标题** *含\\*的斜体* `**原样** \\*`";
  const segs = buildFullRichLines(text, [])[0].segs;
  expect(segs.filter(s => s.bold).map(s => s.text)).toEqual(["标题"]);
  expect(segs.filter(s => s.italic).map(s => s.text)).toEqual(["含*的斜体"]);
  expect(segs.filter(s => s.code).map(s => s.text)).toEqual(["**原样** \\*"]);
  expect(plainBodyForCopy(text, [])).toBe("\\标题 含*的斜体 **原样** \\*");
});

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

it("keeps bare URL paths containing a middle dot intact", () => {
  const url = "https://m.guancha.cn/GuoJi·ZhanLue/2026_12_14_912370.shtml";
  const bodyText = `看这个 ${url} 谢谢`;
  const row = Object.assign(new ImMsgRow(), { bodyText });
  applyChatRichText(row, []);
  for (const lines of [row.lines, buildFullRichLines(bodyText, [])]) {
    const links = lines.reduce<string[]>((all, line) => all.concat(line.segs.filter(seg => seg.link).map(seg => seg.url)), []);
    expect(links).toEqual([url]);
  }
});

it("trims a trailing middle dot after a bare URL", () => {
  const segs = buildFullRichLines("见 https://a.com/x·后文", [])[0].segs;
  expect(segs.map(s => [s.text, s.link, s.url])).toEqual([
    ["见 ", false, ""],
    ["https://a.com/x", true, "https://a.com/x"],
    ["·后文", false, ""],
  ]);
});

it("builds full rich lines so the view-all sheet can open links", () => {
  const lines = buildFullRichLines("看[这里](https://example.com/a) 或 https://www.baidu.com", []);

  const links = lines.reduce<string[]>((all, line) => all.concat(line.segs.filter(seg => seg.link).map(seg => seg.url)), []);
  expect(links).toEqual(["https://example.com/a", "https://www.baidu.com"]);
  expect(buildFullRichLines("普通一句话，没有标记", [])).toEqual([]);
});

it("keeps a long list of numbered lines with links rich", () => {
  const lines: string[] = [];
  for (let i = 1; i <= 12; i++) {
    lines.push(`${i}. 北京的冬天，穿多少都觉得漏风，屋里屋外都冷。`);
    lines.push("https://www.baidu.com");
  }
  const row = Object.assign(new ImMsgRow(), { bodyText: lines.join("\n") + "\n" + "补".repeat(300) });

  applyChatRichText(row, []);

  expect(row.bodyFormatted).toBe(true);
  expect(row.lines.filter(line => line.segs.some(seg => seg.link)).length).toBeGreaterThan(5);
});

it("keeps links inside a bounded long preview clickable", () => {
  const row = Object.assign(new ImMsgRow(), {
    bodyText: "北京没有你。\nhttps://www.baidu.com\n" + "补充正文。".repeat(200),
  });

  applyChatRichText(row, []);

  expect(row.bodyPreview.length).toBeGreaterThan(0);
  expect(row.bodyFormatted).toBe(true);
  const links = row.lines.reduce<string[]>((all, line) => all.concat(line.segs.filter(seg => seg.link).map(seg => seg.url)), []);
  expect(links).toEqual(["https://www.baidu.com"]);
  expect(row.lines[row.lines.length - 1].segs[0].text.endsWith("…")).toBe(true);
});

it("extends the preview to the end of a URL it would cut, keeping it clickable", () => {
  const url = "https://www.baidu.com/abcdefghij";
  const row = Object.assign(new ImMsgRow(), {
    bodyText: "a".repeat(620) + "\n" + url + "\n" + "z".repeat(400),
  });

  applyChatRichText(row, []);

  expect(row.bodyFormatted).toBe(true);
  expect(row.bodyPreview).toContain(url);
  const links = row.lines.reduce<string[]>((all, line) => all.concat(line.segs.filter(seg => seg.link).map(seg => seg.url)), []);
  expect(links).toEqual([url]);
});

it("extends a markdown link the preview would cut", () => {
  const url = "https://example.com/" + "a".repeat(40);
  const row = Object.assign(new ImMsgRow(), {
    bodyText: "x".repeat(600) + "\n点点[看看](" + url + ")\n" + "y".repeat(400),
  });

  applyChatRichText(row, []);

  expect(row.lines.some(line => line.segs.some(seg => seg.link && seg.url === url))).toBe(true);
});

it("does not linkify an over-long URL the preview cuts and cannot complete", () => {
  const row = Object.assign(new ImMsgRow(), {
    bodyText: "a".repeat(620) + "\nhttps://www.baidu.com/" + "p".repeat(300) + "z".repeat(400),
  });

  applyChatRichText(row, []);

  expect(row.bodyFormatted).toBe(true);
  expect(row.lines.every(line => line.segs.every(seg => !seg.link))).toBe(true);
  expect(row.lines[row.lines.length - 1].segs[0].text.endsWith("…")).toBe(true);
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
