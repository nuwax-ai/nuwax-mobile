import { afterEach, describe, expect, it, vi } from "vitest";
import { TENANT_CONFIG_INFO } from "../../constants/home.constants.uts";
import { buildAppMeetingInviteText } from "../../utils/meeting/meetingInviteText.uts";

vi.mock("@/utils/i18n", async () => {
  const { getLocalFallback } = await import("../../constants/i18n.local.constants.uts");
  return {
    toI18nParams: (params: Map<string, string>) => params,
    t: (key: string, params: Map<string, string> = new Map()) => {
      const template = getLocalFallback("zh-cn", key) ?? key;
      return template.replace(/\{(\w+)\}/g, (match, name) => params.get(name) ?? match);
    },
  };
});

const url = "https://example.com/instant-message/?meeting=nbh9vh6hdhcf";

afterEach(() => vi.unstubAllGlobals());

describe("App 会议邀请文案", () => {
  it("在会议号后放预约时间，在链接后放带站点名的入会提示", () => {
    const getStorageSync = vi.fn(() => JSON.stringify({ siteName: " 示例站点 " }));
    vi.stubGlobal("uni", { getStorageSync });

    const text = buildAppMeetingInviteText("冯飞", "周会", "011217794", url, "123456", "2027-01-05 14:30");

    expect(getStorageSync).toHaveBeenCalledWith(TENANT_CONFIG_INFO);
    expect(text.split("\n")).toEqual([
      "冯飞邀请您参加会议",
      "会议主题：周会",
      "会议号：011 217 794",
      "会议时间：2027-01-05 14:30",
      "会议密码：123456",
      "会议链接：" + url,
      "复制该信息，打开示例站点APP即可参与",
    ]);
  });

  it("即时会议省略预约时间，租户缓存损坏时显示默认应用名", () => {
    vi.stubGlobal("uni", { getStorageSync: () => "{invalid" });

    const text = buildAppMeetingInviteText("", "", "011217794", url);

    expect(text.split("\n").slice(2)).toEqual([
      "会议号：011 217 794",
      "会议链接：" + url,
      "复制该信息，打开NuwaXAPP即可参与",
    ]);
  });
});
