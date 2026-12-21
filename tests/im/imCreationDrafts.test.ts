import { afterEach, expect, it, vi } from "vitest";
import {
  clearImCreationDraft,
  findImVoteDuplicateOption,
  ImVoteDraftOption,
  imCreationDraftKey,
  imCreationFields,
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
  expect(validateImVoteOptions([option(1, "x".repeat(101)), option(2, "B")]))
    .toBe("Mobile.ImCreate.voteOptionLength");
  expect(validateImVoteOptions(Array.from({ length: 21 }, (_, i) => option(i + 1, `选项${i}`))))
    .toBe("Mobile.ImCreate.voteOptionLimit");
});

it("重复选项按首次出现顺序返回序号对，忽略首尾空格与大小写", () => {
  expect(findImVoteDuplicateOption([option(1, "上午"), option(2, "下午")])).toEqual([]);
  expect(findImVoteDuplicateOption([option(1, "PDF"), option(2, "pdf")])).toEqual([1, 2]);
  expect(findImVoteDuplicateOption([option(1, "上午"), option(2, "下午"), option(3, " 上午 ")])).toEqual([1, 3]);
  expect(findImVoteDuplicateOption([option(1, ""), option(2, "A"), option(3, " a ")])).toEqual([2, 3]);
});

it("每次打开表单独立初始化，主题长度和必填项遵循各自字段", () => {
  const vote = imCreationFields("vote");
  expect(vote[0]).toMatchObject({ key: "title", required: true, multiline: true, maxLength: 250 });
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

afterEach(() => {
  vi.unstubAllGlobals();
});

it("H5 生产环境缺少 API 域名时使用当前页面 origin 作为草稿作用域", () => {
  vi.stubGlobal("window", { location: { origin: "https://tenant.example" } });
  const key = imCreationDraftKey("", "1", "200", "vote");
  expect(key).toContain(encodeURIComponent("https://tenant.example"));
  expect(key).not.toBe("");
});
