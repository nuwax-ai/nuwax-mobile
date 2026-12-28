import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { expect, it } from "vitest";
import { isFileCardAtt } from "@/utils/imFileCard";
import { stripImAtTags } from "@/utils/im/imAtTag.uts";

const page = readFileSync("pages/message/quote-detail.uvue", "utf8");

function sliceBetween(start: string, end: string): string {
  const from = page.indexOf(start);
  const to = page.indexOf(end, from + start.length);
  if (from < 0 || to < 0) throw new Error(`quote-detail 片段定位失败: ${start}`);
  return page.slice(from, to);
}

/** 提取 quote-detail 的附件解析逻辑（QdAtt / readString / readNumber / isImageUrl / isImageAtt / parseBody）。 */
function loadParser() {
  const src = [
    sliceBetween("class QdAtt", "// ===== 页面入参"),
    sliceBetween("function readString", "function pad2"),
    sliceBetween("function isImageUrl", "function hostOf"),
    sliceBetween("function pushAttachment", "/** 从文件详情页返回"),
  ].join("\n");
  const code = transformSync(src, { loader: "ts" }).code;
  const state = {
    bodyText: { value: "" },
    imageUrl: { value: "" },
    imageAtts: { value: [] as any[] },
    fileAtts: { value: [] as any[] },
    linkAtts: { value: [] as any[] },
    unescapeMarkdownEscapes: (s: string): string => s,
    stripImAtTags,
    isFileCardAtt,
  };
  const parseBody = new Function(...Object.keys(state), `${code}\nreturn parseBody;`)(
    ...Object.values(state),
  ) as (msgType: string, body: any | null) => void;
  return { parseBody, ...state };
}

it("引用单文件消息（msgType=file）展示文件卡片，不丢顶层附件", () => {
  const { parseBody, fileAtts, linkAtts, imageAtts, bodyText, imageUrl } = loadParser();
  // 实测服务端 msgDetail：file 消息附件字段在 body 顶层，无 body.text / body.attachments
  parseBody("file", {
    url: "/api/f/s3/default/20261226/2d6c323bf8844a52a2a7ffb78f2b4657.xlsx",
    fileName: "1798192376002-0-高校AI能力中心-功能拆解-02-AI中台标红版.xlsx",
    size: 32956,
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  expect(bodyText.value).toBe("");
  expect(imageUrl.value).toBe("");
  expect(imageAtts.value).toHaveLength(0);
  expect(linkAtts.value).toHaveLength(0);
  expect(fileAtts.value).toHaveLength(1);
  expect(fileAtts.value[0]).toMatchObject({
    url: "/api/f/s3/default/20261226/2d6c323bf8844a52a2a7ffb78f2b4657.xlsx",
    fileName: "1798192376002-0-高校AI能力中心-功能拆解-02-AI中台标红版.xlsx",
    size: 32956,
  });
});

it("引用视频/语音消息走顶层 body：有后缀进文件卡片，受保护无后缀地址进链接行", () => {
  const { parseBody, fileAtts, linkAtts } = loadParser();
  parseBody("video", { url: "/api/f/s3/default/a.mp4", fileName: "演示.mp4", size: 1024, mime: "video/mp4" });
  expect(fileAtts.value).toHaveLength(1);
  expect(linkAtts.value).toHaveLength(0);

  const voice = loadParser();
  voice.parseBody("audio", { url: "/api/f/s3/default/voice01", duration: 12 });
  expect(voice.fileAtts.value).toHaveLength(0);
  expect(voice.linkAtts.value).toHaveLength(1);
  expect(voice.linkAtts.value[0].url).toBe("/api/f/s3/default/voice01");
});

it("引用富文本消息仍按 attachments 分流，图片消息仍只走 imageUrl", () => {
  const { parseBody, bodyText, imageAtts, fileAtts, linkAtts } = loadParser();
  parseBody("rich_text", {
    text: "看看这个",
    attachments: [
      { url: "/api/f/s3/a.png", fileName: "a.png", mime: "image/png" },
      { url: "/api/f/s3/b.pdf", fileName: "b.pdf", size: 2048 },
      { url: "/api/f/s3/noext", fileName: "" },
    ],
  });
  expect(bodyText.value).toBe("看看这个");
  expect(imageAtts.value).toHaveLength(1);
  expect(fileAtts.value).toHaveLength(1);
  expect(fileAtts.value[0].fileName).toBe("b.pdf");
  expect(linkAtts.value).toHaveLength(1);

  const image = loadParser();
  image.parseBody("image", { url: "/api/f/s3/photo.jpg", width: 800, height: 600 });
  expect(image.imageUrl.value).toBe("/api/f/s3/photo.jpg");
  expect(image.imageAtts.value).toHaveLength(0);
  expect(image.fileAtts.value).toHaveLength(0);
});

it("body 为空不解析", () => {
  const { parseBody, fileAtts, linkAtts } = loadParser();
  parseBody("file", null);
  parseBody("file", {});
  expect(fileAtts.value).toHaveLength(0);
  expect(linkAtts.value).toHaveLength(0);
});
