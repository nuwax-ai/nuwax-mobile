import { describe, expect, it } from "vitest";
import { descriptionOverflows, estimateDescriptionWidth } from "../utils/descriptionOverflow.uts";

describe("descriptionOverflows", () => {
  it("短描述在一行内时不判定为溢出", () => {
    expect(descriptionOverflows("成都今日天气查询", 320, 12.5)).toBe(false);
    expect(descriptionOverflows("", 320, 12.5)).toBe(false);
  });

  it("长描述超出一行可用宽度时判定为溢出", () => {
    const text = "当用户要在 Nuwax 平台自带的站内 IM 里以我的身份发消息时，需要先确认会话对象和权限范围。";
    expect(estimateDescriptionWidth(text, 12.5)).toBeGreaterThan(320);
    expect(descriptionOverflows(text, 320, 12.5)).toBe(true);
  });
});
