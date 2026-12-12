import { expect, it } from "vitest";
import { buildImQuickCreateDraft } from "@/utils/im/imQuickCreate.uts";

it("群投票使用成员提及，含代理对的文字仅选中末尾占位", () => {
  const lead = "帮我给工程👩‍💻创建一个投票，主题：";
  const draft = buildImQuickCreateDraft(lead, "xx", "云助理");
  expect(draft.text).toBe("@云助理 " + lead + "xx");
  expect(draft.text.slice(draft.selection.start, draft.selection.end)).toBe("xx");
});

it("单聊投票和轻应用使用同一预填机制，保留英文提示中的空格", () => {
  for (const lead of ["Create a poll on this topic: ", "Create a light app: "]) {
    const draft = buildImQuickCreateDraft(lead, "xx", "");
    expect(draft.text).toBe(lead + "xx");
    expect(draft.selection).toMatchObject({ start: lead.length, end: lead.length + 2 });
  }
});
