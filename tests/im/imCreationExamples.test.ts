import { expect, it } from "vitest";
import { lightAppExamples } from "@/utils/im/imCreationExamples.uts";

it("轻应用示例每批六条，换批后循环回到第一批", () => {
  const keys = (batch: number) => lightAppExamples(batch).map((item) => item.promptKey);
  expect(keys(0)).toHaveLength(6);
  expect(keys(1)).toHaveLength(6);
  expect(new Set([...keys(0), ...keys(1)]).size).toBe(12);
  expect(keys(2)).toEqual(keys(0));
});
