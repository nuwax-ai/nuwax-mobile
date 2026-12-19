import { describe, expect, it } from "vitest";
import { planImInvite } from "../utils/imInviteEntry.uts";

describe("IM 承接页参数", () => {
  it("spaceId 只进入 enter，不生成聊天页地址", () => {
    const plan = planImInvite("?spaceId=9007199254740993");
    expect(plan.action).toBe("enter");
    expect(plan.value).toBe("9007199254740993");
    expect(JSON.stringify(plan)).not.toContain("/pages/message/chat");
  });

  it("多个参数时 convId 优先于 spaceId", () => {
    const plan = planImInvite("?spaceId=1140&convId=00088");
    expect(plan.action).toBe("detail");
    expect(plan.value).toBe("88");
  });

  it("invite 覆盖 groupNo，群号去掉短横线后预填加群页", () => {
    const both = planImInvite("?invite=1790-762262&groupNo=1111");
    expect(both.action).toBe("join");
    expect(both.value).toBe("1790762262");
    const onlyGroup = planImInvite("?groupNo=1790762262");
    expect(onlyGroup.action).toBe("join");
    expect(onlyGroup.value).toBe("1790762262");
  });

});

describe("与 PC 群号及双目标的边界", () => {
  it.each(["1", "1790+762262", "1790%20762262", "1790%E3%80%80762262"])("接受合法群号 %s", (value) => {
    expect(planImInvite("?invite=" + value).action).toBe("join");
  });
  it.each(["12345678901234567890", "abc", "%ZZ"])("拒绝非法群号 %s", (value) => {
    expect(planImInvite("?groupNo=" + value).action).toBe("invalid");
  });
  it.each(["convId", "userId", "agentId", "spaceId"])("invite+%s 不静默丢一个目标", (key) => {
    expect(planImInvite("?invite=001&" + key + "=42").action).toBe("unsupported");
  });
});
