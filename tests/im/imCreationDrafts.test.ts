import { expect, it } from "vitest";
import {
  clearImCreationDraft,
  ImVoteDraftOption,
  imCreationDraftKey,
  imCreationFields,
  imVoteDeadlines,
  readImCreationDraft,
  validateImVoteOptions,
  writeImCreationDraft,
} from "@/utils/im/imCreationDrafts.uts";

function option(id: number, label: string, url = "") {
  const result = new ImVoteDraftOption(id);
  result.label = label;
  result.url = url;
  return result;
}

it("投票至少两个不同的非空选项，并校验可选链接", () => {
  expect(validateImVoteOptions([option(1, "上午")])).toBe("Mobile.ImCreate.optionRequired");
  expect(validateImVoteOptions([option(1, "上午"), option(2, " ")]))
    .toBe("Mobile.ImCreate.optionRequired");
  expect(validateImVoteOptions([option(1, "PDF"), option(2, " pdf ")]))
    .toBe("Mobile.ImCreate.optionDuplicate");
  expect(validateImVoteOptions([option(1, "上午"), option(2, "下午", "/not-an-absolute-url")]))
    .toBe("Mobile.ImCreate.optionLinkInvalid");
  expect(validateImVoteOptions([option(1, "上午"), option(2, "下午", "https://example.com/item?q=1")]))
    .toBe("");
});

it("按本地日期计算原型预设，月底跨月，周日截止落在当天", () => {
  const sunday = new Date(2026, 7, 30, 21, 0);
  const [today, tomorrow, endOfWeek] = imVoteDeadlines(sunday.getTime());
  expect(today.at).toBe(new Date(2026, 7, 30, 20, 0).getTime());
  expect(tomorrow.at).toBe(new Date(2026, 7, 31, 12, 0).getTime());
  expect(endOfWeek.at).toBe(today.at);
  expect(imVoteDeadlines(new Date(2026, 7, 31, 12, 0).getTime())[1].at)
    .toBe(new Date(2026, 8, 1, 12, 0).getTime());
});

it("每次打开表单独立初始化，主题长度和必填项遵循各自字段", () => {
  const vote = imCreationFields("vote");
  expect(vote[0]).toMatchObject({ key: "title", required: true, maxLength: 40 });
  vote[0].value = "已填写";
  expect(imCreationFields("vote")[0].value).toBe("");
  expect(imCreationFields("lightApp").filter((field) => field.required).map((field) => field.key))
    .toEqual(["name", "requirements"]);
  expect(imCreationFields("bot").map((field) => field.key))
    .toEqual(["name", "description", "rolePrompt", "modelName"]);
});

it("草稿按服务、账号、会话和类型隔离，缺少上下文时不读写", () => {
  const saved = imCreationDraftKey("https://one.test", "1", "200", "vote");
  const other = [
    imCreationDraftKey("https://two.test", "1", "200", "vote"),
    imCreationDraftKey("https://one.test", "2", "200", "vote"),
    imCreationDraftKey("https://one.test", "1", "201", "vote"),
    imCreationDraftKey("https://one.test", "1", "200", "bot"),
  ];
  const payload = { title: "排期评审", options: [{ label: "周一" }, { label: "周五" }] };
  expect(writeImCreationDraft(saved, payload)).toBe(true);
  expect(readImCreationDraft(saved)).toEqual(payload);
  other.forEach((key) => expect(readImCreationDraft(key)).toBeNull());
  clearImCreationDraft(saved);
  expect(readImCreationDraft(saved)).toBeNull();
  expect(imCreationDraftKey("https://one.test", "", "200", "vote")).toBe("");
  expect(writeImCreationDraft("", payload)).toBe(false);
});
