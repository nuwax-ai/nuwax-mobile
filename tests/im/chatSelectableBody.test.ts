import { expect, it } from "vitest";
import { buildSelectableChatBody, selectableChatLinkAt } from "../../pages/message/components/chat-view-model/selectable-chat-body.uts";
import { ImRichLine, ImSeg } from "../../pages/message/components/chat-view-model/message-types.uts";

it("renders message text literally when exposing the inline selection", () => {
  const body = buildSelectableChatBody("<a href='other'>普通&正文</a>\r\n  第二行", [], "已编辑", false, false);

  expect(body.html).toContain("&lt;a href='other'&gt;普通&amp;正文&lt;/a&gt;<br/>&#160; 第二行");
  expect(body.html).toContain('font-size:16px;line-height:25px;color:#22212a');
  expect(body.html).toContain("已编辑");
  expect(body.links).toEqual([]);
});

it("routes each displayed link back to its original message segment", () => {
  const first = Object.assign(new ImSeg(), { text: "第一条", link: true, url: "/api/f/one?a=1&b=2" });
  const second = Object.assign(new ImSeg(), { text: "第二条", link: true, url: "/api/f/two" });
  const line = Object.assign(new ImRichLine(), { segs: [first, second] });
  const body = buildSelectableChatBody("", [line], "", false, false);
  const hrefs = Array.from(body.html.matchAll(/href="([^"]+)"/g), match => match[1]);

  expect(hrefs.map(href => selectableChatLinkAt(body, href))).toEqual([first, second]);
  expect(selectableChatLinkAt(body, hrefs[0] + "#suffix")).toBeNull();
  expect(body.html).not.toContain(first.url);
});
