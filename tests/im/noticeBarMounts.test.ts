import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isImNoticeRouteAllowed, isNoticeSuppressedByActiveChat } from '@/utils/im/noticeRouteGate';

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
 * 不挂横幅的页面及原因：
 * - 消息 tab：路由闸门本身就隐藏
 * - dialogPage 模态弹窗：透明覆盖层，不承载业务页
 * - 启动/隐私引导中转页：无业务内容
 * - 通话页：其页面组件 features/voip/screens/call.uvue 内已挂载
 * - 登录/鉴权流程页：未进主界面，不弹 IM 横幅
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

describe('IM notice bar mounts and route gate', () => {
  it('mounts the notice bar on every registered page except documented exclusions', () => {
    const missing: string[] = [];
    const duplicated: string[] = [];
    for (const route of registeredRoutes()) {
      if (EXCLUDED_ROUTES.has(route)) continue;
      const file = resolvePageFile(route);
      expect(file, `registered route ${route} has no page file`).not.toBeNull();
      const source = readFileSync(/* @test-inputs pages subpackages */ file!, 'utf8');
      const mountCount = source.match(/<im-notice-bar\b/g)?.length ?? 0;
      if (mountCount === 0) missing.push(file!);
      if (mountCount > 1) duplicated.push(file!);
    }
    expect(missing).toEqual([]);
    expect(duplicated).toEqual([]);
  });

  it('keeps the root tab shell and media/call screens mounted once', () => {
    for (const file of [
      'pages/tab-shell/tab-shell.uvue',
      'subpackages/pages/im-call/im-call.uvue',
      'subpackages/pages/im-meeting/im-meeting-room.uvue',
      'features/voip/screens/call.uvue',
    ]) {
      const source = readFileSync(/* @test-inputs pages subpackages features */ file, 'utf8');
      expect(source.match(/<im-notice-bar\b/g)?.length ?? 0, file).toBe(1);
    }
  });

  it('does not mount the notice bar inside tab content components hosted by tab-shell', () => {
    for (const file of [
      'pages/index/index-content.uvue',
      'pages/expert-list/expert-list-content.uvue',
      'pages/app-dev/app-dev-content.uvue',
      'pages/discover/discover-content.uvue',
      'pages/mine/mine-content.uvue',
    ]) {
      const source = readFileSync(/* @test-inputs pages */ file, 'utf8');
      expect(source).not.toContain('<im-notice-bar');
    }
  });

  it('shows on every route except the message tab', () => {
    expect(isImNoticeRouteAllowed('/pages/message/message')).toBe(false);
    expect(isImNoticeRouteAllowed('pages/message/message')).toBe(false);
    for (const route of [
      '/pages/discover/discover',
      '/pages/mine/mine',
      '/pages/union-record/union-record',
      '/pages/index/index',
      '/pages/message/chat',
      '/pages/todo/todo-detail',
      '/subpackages/pages/agent-detail/agent-detail',
      '/subpackages/pages/im-call/im-call',
      '/subpackages/pages/im-meeting/im-meeting-room',
    ]) {
      expect(isImNoticeRouteAllowed(route), route).toBe(true);
    }
  });

  it('suppresses the banner when the message belongs to the chat page currently open', () => {
    // 聊天页 + 同一会话：不弹（单聊即当前对端，群聊即当前群内任意发送者）
    expect(isNoticeSuppressedByActiveChat('pages/message/chat', 'conv-1', 'conv-1')).toBe(true);
    expect(isNoticeSuppressedByActiveChat('/pages/message/chat', 'conv-1', 'conv-1')).toBe(true);
    // 聊天页 + 别的会话（含同一发送者从别的会话发来）：照弹
    expect(isNoticeSuppressedByActiveChat('pages/message/chat', 'conv-2', 'conv-1')).toBe(false);
    // 非聊天页：不按会话静默
    expect(isNoticeSuppressedByActiveChat('pages/discover/discover', 'conv-1', 'conv-1')).toBe(false);
    expect(isNoticeSuppressedByActiveChat('pages/message/quote-detail', 'conv-1', 'conv-1')).toBe(false);
    // 聊天页上下文还没注册 / 消息缺 convId：不静默
    expect(isNoticeSuppressedByActiveChat('pages/message/chat', 'conv-1', '')).toBe(false);
    expect(isNoticeSuppressedByActiveChat('pages/message/chat', 'CONV', 'conv-1')).toBe(false);
  });
});
