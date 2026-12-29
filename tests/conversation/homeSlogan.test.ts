import { describe, expect, it } from "vitest";
import { homeSloganNodesPlainText, parseHomeSloganNodes } from "@/utils/homeSlogan.uts";

describe("homeSloganNodesPlainText", () => {
  it("extracts visible text from parsed slogan nodes including br", () => {
    const nodes = parseHomeSloganNodes("<b>蒲静</b>&nbsp;，<span>今天</span><br/>做点什么？", "left");
    expect(homeSloganNodesPlainText(nodes)).toBe("蒲静 ，今天\n做点什么？");
  });

  it("falls back to empty string when slogan has only blocked markup", () => {
    expect(homeSloganNodesPlainText(parseHomeSloganNodes("<script>alert(1)</script>", "left"))).toBe("");
  });
});
