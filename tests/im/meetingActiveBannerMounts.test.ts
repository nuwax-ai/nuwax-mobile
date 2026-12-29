import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const PAGES_JSON = readFileSync('pages.json', 'utf8');

/** pages.json 里登记的页面路由（含条件编译分支中的路由）。 */
function registeredRoutes(): string[] {
  return [...PAGES_JSON.matchAll(/"path"\s*:\s*"([^"]+)"/g)].map((match) => match[1]);
}

function resolvePageFile(route: string): string | null {
  for (const candidate of [`${route}.uvue`, `subpackages/${route}.uvue`]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * 不挂会议快捷入口的页面，与 meeting-invite-banner 同口径：
 * - 主界面 tab 入口：由 tab-shell 常驻实例统一承载
 * - dialogPage 模态弹窗：透明覆盖层，不承载业务页
 * - 启动/隐私引导中转页：无业务内容
 * - 通话页：其页面组件 features/voip/screens/call.uvue 内已挂载
 * - 登录/鉴权流程页：未进主界面，不承载会议快捷入口
 */
const EXCLUDED_ROUTES = new Set([
  'pages/message/message',
  'pages/offline-h5-bootstrap/offline-h5-bootstrap',
  'pages/launch/launch',
  'pages/mine/components/delete-account-dialog/delete-account-dialog',
  'pages/mine/components/update-dialog/update-dialog',
  'pages/voip-call/voip-call',
  'pages/login/login',
  'pages/login-weixin/login-weixin',
  'pages/qr-login/qr-login',
  'pages/auth/idp-return',
  'pages/aliyun-captcha/aliyun-captcha',
]);

describe('meeting active banner mounts', () => {
  it('mounts the active banner on every registered page except documented exclusions', () => {
    const missing: string[] = [];
    const duplicated: string[] = [];
    for (const route of registeredRoutes()) {
      if (EXCLUDED_ROUTES.has(route)) continue;
      const file = resolvePageFile(route);
      expect(file, `registered route ${route} has no page file`).not.toBeNull();
      const source = readFileSync(/* @test-inputs pages subpackages */ file!, 'utf8');
      const mountCount = source.match(/<meeting-active-banner\b/g)?.length ?? 0;
      if (mountCount === 0) missing.push(file!);
      if (mountCount > 1) duplicated.push(file!);
    }
    expect(missing).toEqual([]);
    expect(duplicated).toEqual([]);
  });

  it('keeps the root tab shell and media/call screens mounted once', () => {
    for (const file of [
      'pages/tab-shell/tab-shell.uvue',
      'pages/message/chat.uvue',
      'subpackages/pages/im-meeting/im-meeting-home.uvue',
      'subpackages/pages/im-meeting/im-meeting-room.uvue',
      'subpackages/pages/im-call/im-call.uvue',
      'features/voip/screens/call.uvue',
    ]) {
      const source = readFileSync(/* @test-inputs pages subpackages features */ file, 'utf8');
      expect(source.match(/<meeting-active-banner\b/g)?.length ?? 0, file).toBe(1);
    }
  });
});
