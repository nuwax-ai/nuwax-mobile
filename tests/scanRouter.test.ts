/**
 * scanRouter 单测：四路分发 + build/match 对称性。
 *
 * 现行格式为下载页名片码：https://nuwax.com/app.html?u={userId}[&a=账号] /
 * ?g={群号}[&c=convId]——外部扫码落下载页引导安装，App 内扫码按 query 判型，
 * 不依赖 API 域名（域名经 setApiBaseUrl 走真实配置代码路径控制，
 * tests/setup.ts 已 mock uni storage）。
 * 任意 http(s) URL 只要同时带纯数字 g+c，也必须按群码处理且优先于其它 URL 路由。
 * 旧格式（API 域名 /u/ 个人码、group# 文本群码）仅为兼容已分享历史码保留识别，
 * 「match 容错」describe 即旧格式兼容用例（手写字面量）。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { buildGroupCardUrl, buildUserCardUrl, parseScanContent } from "@/utils/scanRouter.uts";
import { setApiBaseUrl } from "@/constants/config";

const HOST = "https://agent.nuwax.com";
const DL = "https://nuwax.com/app.html";
const USER_ID = "1234567890123456789";
const GROUP_NO = "9876543210987654321"; // 契约 19 位（测试环境实测 10 位）
const CONV_ID = "5555555555555555555";

describe("scanRouter", () => {
  beforeEach(() => {
    setApiBaseUrl(HOST);
  });

  describe("build 与 match 对称（下载页格式）", () => {
    it('App 扫本站团队邀请走原生页面，外站仿冒地址仍作为普通链接', () => {
      const invite = parseScanContent(HOST + '/invite/space/abc?source=qr');
      expect(invite.kind).toBe('spaceInvite');
      expect(invite.spaceInviteCode).toBe('abc');
      expect(parseScanContent('https://evil.example/invite/space/abc').kind).toBe('url');
      expect(parseScanContent(HOST + '.evil.example/invite/space/abc').kind).toBe('url');
      expect(parseScanContent(HOST + '/invite/space/').kind).toBe('url');
    });
    it("个人码：带账号 → 识别 user 且 a 解码还原", () => {
      const url = buildUserCardUrl(USER_ID, "zq010");
      expect(url).toBe(`${DL}?u=${USER_ID}&a=zq010`);
      const route = parseScanContent(url);
      expect(route.kind).toBe("user");
      expect(route.userId).toBe(USER_ID);
      expect(route.userAccount).toBe("zq010");
    });

    it("群码：带 convId → 识别 group 且 &c= 还原", () => {
      const url = buildGroupCardUrl(GROUP_NO, CONV_ID);
      expect(url).toBe(`${DL}?g=${GROUP_NO}&c=${CONV_ID}`);
      const route = parseScanContent(url);
      expect(route.kind).toBe("group");
      expect(route.groupNo).toBe(GROUP_NO);
      expect(route.groupConvId).toBe(CONV_ID);
    });
  });

  describe("下载页名片码 match（现行格式）", () => {
    it("无参/坏参回退普通 url（外部扫码落下载页，App 内不当名片处理）", () => {
      expect(parseScanContent(DL).kind).toBe("url");
      expect(parseScanContent(`${DL}?x=1`).kind).toBe("url");
      expect(parseScanContent(`${DL}?u=abc`).kind).toBe("url"); // 非纯数字
      expect(parseScanContent(`${DL}?g=`).kind).toBe("url"); // 空群号
    });

    it("跨域仿冒不认；子域放行", () => {
      expect(parseScanContent(`https://evil.com/app.html?u=${USER_ID}`).kind).toBe("url");
      const route = parseScanContent(`https://www.nuwax.com/app.html?u=${USER_ID}`);
      expect(route.kind).toBe("user");
      expect(route.userId).toBe(USER_ID);
    });
  });

  describe("通用群链接 query match（域名与路径不限）", () => {
    it("通用群链接允许乱序及额外参数，优先使用 g/c", () => {
      const route = parseScanContent(
        `https://example.com/instant-message?source=qr&c=${CONV_ID}&g=1790753084&invite=legacy`,
      );
      expect(route.kind).toBe("group");
      expect(route.groupNo).toBe("1790753084");
      expect(route.groupConvId).toBe(CONV_ID);
    });

    it("通用链接必须同时带合法纯数字 g/c", () => {
      expect(parseScanContent(`https://example.com/x?g=${GROUP_NO}`).kind).toBe("url");
      expect(parseScanContent(`https://example.com/x?c=${CONV_ID}`).kind).toBe("url");
      expect(parseScanContent(`https://example.com/x?g=${GROUP_NO}&c=abc`).kind).toBe("url");
      expect(parseScanContent(`https://example.com/x?g=abc&c=${CONV_ID}`).kind).toBe("url");
    });
  });

  describe("match 容错（旧格式兼容：API 域名 /u/ 个人码、group# 文本群码）", () => {
    it("旧个人码归一化 /m 前缀和尾斜杠", () => {
      expect(parseScanContent(`${HOST}/m/u/${USER_ID}/`).userId).toBe(USER_ID);
    });

    it("跨域名 /u/ 不认（防伪造），按 url 走", () => {
      expect(parseScanContent(`https://evil.com/u/${USER_ID}`).kind).toBe("url");
    });

    it("旧格式兼容聚合：API 域名 /u/ 与 group# 文本仍按名片处理（历史已分享码不失效）", () => {
      const userRoute = parseScanContent(`${HOST}/u/${USER_ID}?a=zq010`);
      expect(userRoute.kind).toBe("user");
      expect(userRoute.userAccount).toBe("zq010");
      const groupRoute = parseScanContent(`group#${GROUP_NO}#${CONV_ID}`);
      expect(groupRoute.kind).toBe("group");
      expect(groupRoute.groupNo).toBe(GROUP_NO);
    });
  });
});
