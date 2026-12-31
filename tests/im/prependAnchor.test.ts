import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

// UTS `Number.toInt()` 的 Node 垫片（Kotlin 侧 View.scrollTo(Int, Int) 要求显式转换）
(Number.prototype as any).toInt = function (this: number): number { return Math.trunc(this); };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
function fixture(pixelRatio = 1) {
  let contentTop = 80;
  let listener: any;
  let scrollY = 35; // 原生滚动真值（view 持有；body.scrollTop 为其代理——断言面不变）
  const observer = { isAlive: () => true, addOnPreDrawListener: (v: any) => listener = v, removeOnPreDrawListener: vi.fn() };
  const view = {
    getViewTreeObserver: () => observer,
    invalidate: vi.fn(),
    getScrollY: () => scrollY,
    scrollTo: (_x: number, y: number) => { scrollY = y; },
  };
  const body = {
    get scrollTop() { return scrollY; },
    set scrollTop(v: number) { scrollY = v; },
    getBoundingClientRect: () => ({ top: 100 }),
    getAndroidView: () => view,
  };
  const anchor = { id: "anchor", getBoundingClientRect: () => ({ top: 100 + (contentTop - scrollY) / pixelRatio }) };
  const preserve = loadUtsClass("utils/im/imPrependAnchor.uts", "preserveImPrependAnchor", {
    uni: { getWindowInfo: () => ({ pixelRatio }), getElementById: (id: string) => id === 'body' ? body : anchor.id === id ? anchor : null },
  });
  const cancel = preserve('body', 'anchor');
  return { body, observer, view, anchor, cancel, draw: () => listener.onPreDraw(), prepend: (height: number) => contentTop += height };
}
it('keeps the current reading offset before drawing prepended messages', () => {
  const f = fixture();
  f.body.scrollTop = 15; // User can still move while the response is pending.
  expect(f.draw()).toBe(true);
  expect(f.body.scrollTop).toBe(15);
  f.prepend(800);
  expect(f.draw()).toBe(false);
  expect(f.body.scrollTop).toBe(815);
  expect(f.view.invalidate).toHaveBeenCalledOnce();
  expect(f.observer.removeOnPreDrawListener).not.toHaveBeenCalled();
  expect(f.draw()).toBe(true);
  f.prepend(200); // A second native layout must also be compensated.
  expect(f.draw()).toBe(false);
  expect(f.body.scrollTop).toBe(1015);
  vi.advanceTimersByTime(1000);
  expect(f.observer.removeOnPreDrawListener).toHaveBeenCalledOnce();
});
it('releases an unchanged or abandoned layout without retaining its views', () => {
  const f = fixture();
  vi.advanceTimersByTime(1000);
  expect(f.observer.removeOnPreDrawListener).toHaveBeenCalledOnce();
  f.cancel();
  expect(f.observer.removeOnPreDrawListener).toHaveBeenCalledOnce();
  const hidden = fixture();
  hidden.cancel(); hidden.prepend(400);
  expect(hidden.draw()).toBe(true);
  expect(hidden.body.scrollTop).toBe(35);
});

it('前插后滚动范围延后一拍时只补足截短的距离，保留期间的手势', () => {
  const f = fixture(3);
  f.prepend(32000);
  const scroll = f.view.scrollTo;
  f.view.scrollTo = (x, y) => scroll(x, Math.min(y, 500));
  expect(f.draw()).toBe(false);
  expect(f.body.scrollTop).toBe(500);
  f.body.scrollTop -= 120;
  f.view.scrollTo = scroll;
  expect(f.draw()).toBe(false);
  expect(f.body.scrollTop).toBe(31915);
  expect(f.draw()).toBe(true);
});

it('原生边界一直不可达也能恢复绘制', () => {
  const f = fixture();
  f.prepend(32000);
  f.view.scrollTo = () => {};
  expect([f.draw(), f.draw(), f.draw(), f.draw()]).toEqual([false, false, true, true]);
});

it('红米 450dpi 下前插只补偿一次物理高度，惯性滑动不触发二次补偿', () => {
  const f = fixture(450 / 160);
  f.prepend(18743);
  expect(f.draw()).toBe(false);
  expect(f.body.scrollTop).toBe(18778);
  expect(f.draw()).toBe(true);
  f.body.scrollTop -= 713;
  expect(f.draw()).toBe(true);
  expect(f.body.scrollTop).toBe(18065);
  f.anchor.id = 'recycled';
  f.prepend(5000);
  expect(f.draw()).toBe(true);
  expect(f.body.scrollTop).toBe(18065);
  expect(f.observer.removeOnPreDrawListener).toHaveBeenCalledOnce();
});

/**
 * 缓存命中贴底进入的原生通道夹具。滚动区顶在 100、高 600，末屏锚点底边在内容坐标 1500，
 * 所以贴底要往下滚 900 逻辑像素。view.scrollTo 按最大滚动距离截断，rect 同步反映滚动。
 */
function pinFixture(pixelRatio = 1) {
  let listener: any;
  let scrollY = 0;
  let maxScroll = Number.MAX_SAFE_INTEGER;
  let contentBottom = 1500;
  let live = true;
  let scrollWorks = true;
  const observer = { isAlive: () => true, addOnPreDrawListener: (v: any) => listener = v, removeOnPreDrawListener: vi.fn() };
  const view = {
    getViewTreeObserver: () => observer,
    invalidate: vi.fn(),
    getScrollY: () => scrollY,
    scrollTo: (_x: number, y: number) => { if (scrollWorks) scrollY = Math.min(Math.max(0, y), maxScroll); },
  };
  const body = { height: 600, getAndroidView: () => view, getBoundingClientRect: () => ({ top: 100, height: body.height }) };
  const end = { getBoundingClientRect: () => ({ top: 98 + contentBottom - (live ? scrollY / pixelRatio : 0), height: 2 }) };
  const pin = loadUtsClass("utils/im/imPrependAnchor.uts", "pinChatBottomBeforeDraw", {
    uni: { getWindowInfo: () => ({ pixelRatio }), getElementById: (id: string) => id === 'body' ? body : id === 'end' ? end : null },
  }, 'APP-ANDROID');
  return {
    pin, observer, view,
    install: (shouldPin: () => boolean = () => true, onStopped?: () => void) => pin('body', 'end', shouldPin, onStopped),
    draw: () => listener.onPreDraw(),
    reflow: (height: number) => { contentBottom += height; },
    get scrollY() { return scrollY; },
    clampScroll: (max: number) => { maxScroll = max; },
    breakScroll: () => { scrollWorks = false; },
    staleRects: () => { live = false; },
    unlaid: () => { body.height = 0; },
  };
}
it('未读行在首屏排版后被重置时，绘制前恢复行顶，短尾部停在底部且不阻止绘制', () => {
  const f = pinFixture(2);
  let active = true;
  expect(f.pin('body', 'end', () => active, null, false, true)).toBeTypeOf('function');
  expect(f.scrollY).toBe(2996);
  f.view.scrollTo(0, 0);
  expect(f.draw()).toBe(false);
  expect(f.scrollY).toBe(2996);
  f.clampScroll(2400);
  f.view.scrollTo(0, 0);
  expect(f.draw()).toBe(false);
  expect(f.scrollY).toBe(2400);
  expect(f.draw()).toBe(true);
  active = false;
  f.view.scrollTo(0, 20);
  expect(f.draw()).toBe(true);
  expect(f.scrollY).toBe(20);
  expect(f.observer.removeOnPreDrawListener).toHaveBeenCalledOnce();
});
it('缓存进群转场多帧稳定后才重排，仍在错位画面绘制前贴底', () => {
  const f = pinFixture();
  expect(f.install()).toBeTypeOf('function');
  expect(f.scrollY).toBe(900);
  for (let i = 0; i < 12; i++) {
    vi.advanceTimersByTime(16);
    expect(f.draw()).toBe(true);
  }
  f.reflow(120); // 气泡宽度修正后列表变高，末屏被顶出视口
  expect(f.draw()).toBe(false); // 这一拍不画
  expect(f.scrollY).toBe(1020);
  vi.advanceTimersByTime(600);
  expect(f.draw()).toBe(true);
  expect(f.observer.removeOnPreDrawListener).toHaveBeenCalledOnce();
  f.reflow(300); // 守卫已撤，不再干预
  expect(f.draw()).toBe(true);
  expect(f.scrollY).toBe(1020);
});
it('锚点已贴底时保留底部内边距，迟到的媒体重排不改变末行位置', () => {
  const f = pinFixture();
  // 模拟锚点定位到最底部，底部有 8px 内边距。
  f.view.scrollTo(0, 908);
  expect(f.pin('body', 'end', () => true, null, true)).toBeTypeOf('function');
  expect(f.draw()).toBe(true);
  f.reflow(300);
  expect(f.draw()).toBe(false);
  expect(f.scrollY).toBe(1208);
  expect(f.draw()).toBe(true);
});
it('短会话只在媒体撑满视口后补滚超出的部分', () => {
  const f = pinFixture();
  f.reflow(-1100);
  f.pin('body', 'end', () => true, null, true);
  f.reflow(100);
  expect(f.draw()).toBe(true);
  expect(f.scrollY).toBe(0);
  f.reflow(130);
  expect(f.draw()).toBe(false);
  expect(f.scrollY).toBe(30);
});
it('位移被旧高度截断、矩形尚未更新或布局未完成时不能确认贴底', () => {
  const clamped = pinFixture();
  clamped.clampScroll(800);
  expect(clamped.install()).toBeNull();
  expect(clamped.scrollY).toBe(800);
  clamped.clampScroll(900);
  expect(clamped.install()).toBeTypeOf('function');
  expect(clamped.scrollY).toBe(900);

  const stale = pinFixture(); // 同一拍内 rect 还没反映刚做的滚动，但滚动值确实动了
  stale.staleRects();
  expect(stale.install()).toBeNull();

  const frozen = pinFixture();
  frozen.breakScroll();
  expect(frozen.install()).toBeNull();
  const unlaid = pinFixture();
  unlaid.unlaid();
  expect(unlaid.install()).toBeNull();
  expect(frozen.pin('body', 'missing', () => true)).toBeNull();
});
it('媒体重排先于原生滚动范围更新时，放行本帧并在下一帧恢复贴底', () => {
  const f = pinFixture();
  f.clampScroll(900);
  expect(f.install()).toBeTypeOf('function');
  f.reflow(120);
  expect(f.draw()).toBe(true);
  expect(f.scrollY).toBe(900);
  f.clampScroll(1020);
  expect(f.draw()).toBe(false);
  expect(f.scrollY).toBe(1020);
  expect(f.draw()).toBe(true);
});
it('撤除时通知调用方一次：守卫自己撤了，调用方不能还当它在岗', () => {
  const stopped = vi.fn();
  const self = pinFixture();
  const cancel = self.install(() => false, stopped);
  self.draw();
  cancel();
  vi.advanceTimersByTime(600);
  expect(stopped).toHaveBeenCalledOnce();

  const timed = pinFixture();
  timed.install(() => true, stopped);
  vi.advanceTimersByTime(600);
  expect(stopped).toHaveBeenCalledTimes(2);
});
it('按物理像素换算；到期与外部取消只撤除一次监听；用户接管后不再拉回', () => {
  const f = pinFixture(3);
  f.install();
  expect(f.scrollY).toBe(2700);
  vi.advanceTimersByTime(600);
  expect(f.observer.removeOnPreDrawListener).toHaveBeenCalledOnce();

  let following = true;
  const touched = pinFixture();
  const cancel = touched.install(() => following);
  touched.reflow(200);
  following = false; // 用户摸了列表
  expect(touched.draw()).toBe(true);
  expect(touched.scrollY).toBe(900);
  expect(touched.observer.removeOnPreDrawListener).toHaveBeenCalledOnce();
  cancel();
  expect(touched.observer.removeOnPreDrawListener).toHaveBeenCalledOnce();
});
it('不是 Android 时没有原生通道，返回 null', () => {
  const pin = loadUtsClass("utils/im/imPrependAnchor.uts", "pinChatBottomBeforeDraw", {}, 'APP-IOS');
  expect(pin('body', 'end', () => true)).toBeNull();
});

it("安卓竖屏视频取帧改变父容器位置时，在绘制前恢复任意行顶，触摸后停止", () => {
  const f = pinFixture(3);
  f.view.scrollTo(0, 3504);
  let reading = true;
  const release = f.pin("body", "end", () => reading, null, true, false, 330);
  expect(release).not.toBeNull();
  // 父容器已滚动，原有内容偏移没变。只按屏幕坐标恢复一次。
  f.view.scrollTo(0, 4014);
  expect(f.draw()).toBe(false);
  expect(f.scrollY).toBe(3504);
  expect(f.draw()).toBe(true);
  f.reflow(64);
  expect(f.draw()).toBe(false);
  expect(f.scrollY).toBe(3696);
  reading = false;
  f.reflow(120);
  expect(f.draw()).toBe(true);
  expect(f.scrollY).toBe(3696);
  release?.();
  expect(f.observer.removeOnPreDrawListener).toHaveBeenCalledTimes(1);
});
