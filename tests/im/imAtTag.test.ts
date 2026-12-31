import { expect, it } from "vitest";
import { stripImAtTags } from "@/utils/im/imAtTag.uts";
import { applyChatRichText, buildFullRichLines, plainBodyForCopy } from "../../pages/message/components/chat-view-model/message-rich-text.uts";
import { ImMember, ImMsgRow } from "../../pages/message/components/chat-view-model/message-types.uts";

it("去掉女娲 at 标签外壳并保留昵称文字", () => {
  expect(stripImAtTags('<at user_id="1772020781">@老狗李</at> 今天群里就两件事：'))
    .toBe("@老狗李 今天群里就两件事：");
  expect(stripImAtTags("<at user_id='1'>@张三</at>、<AT user_id=\"2\" >@李四</at> 你好"))
    .toBe("@张三、@李四 你好");
  expect(stripImAtTags('<at user_id="1" />正文<at>@全体</at>')).toBe("正文@全体");
  expect(stripImAtTags('<at user_id="a>b">@昵称</at>')).toBe("@昵称");
});

it("不误伤其他尖括号内容与未闭合标签", () => {
  const keep = [
    "a < b 且 c > d",
    "<atom>不是提及</atom>",
    "<attach user_id=\"1\">x</attach>",
    '<at user_id="1" 未闭合',
    "<at",
  ];
  for (const text of keep) {
    expect(stripImAtTags(text)).toBe(text);
  }
  expect(stripImAtTags("纯文本")).toBe("纯文本");
});

it("聊天气泡、全文与复制都按去掉标签后的正文解析", () => {
  const members = [Object.assign(new ImMember(), { token: "老狗李" })];
  const bodyText = '<at user_id="1772020781">@老狗李</at> **今天群里就两件事**';

  const row = Object.assign(new ImMsgRow(), { bodyText });
  applyChatRichText(row, members);
  expect(row.bodyFormatted).toBe(true);
  expect(row.lines[0].segs.map(s => [s.text, s.mention, s.bold])).toEqual([
    ["@老狗李", true, false],
    [" ", false, false],
    ["今天群里就两件事", false, true],
  ]);
  expect(row.bodyText).toBe(bodyText);

  const full = buildFullRichLines(bodyText, members);
  expect(full[0].segs.some(s => s.text == "今天群里就两件事" && s.bold)).toBe(true);
  expect(full[0].segs.some(s => s.text.indexOf("<at") >= 0)).toBe(false);
  expect(plainBodyForCopy(bodyText, members)).toBe("@老狗李 今天群里就两件事");
});

it("纯 at 标签消息在无富文本特征时也走纯文本清洗", () => {
  const members = [Object.assign(new ImMember(), { token: "老狗李" })];
  const bodyText = '<at user_id="1772020781">@老狗李</at> 今天群里就两件事：';
  const row = Object.assign(new ImMsgRow(), { bodyText });
  applyChatRichText(row, []);
  expect(row.bodyFormatted).toBe(false);
  expect(row.bodyPreview).toBe("");
  expect(plainBodyForCopy(bodyText, [])).toBe("@老狗李 今天群里就两件事：");
  expect(buildFullRichLines(bodyText, members)[0].segs.map(s => [s.text, s.mention])).toEqual([
    ["@老狗李", true],
    [" 今天群里就两件事：", false],
  ]);
});
