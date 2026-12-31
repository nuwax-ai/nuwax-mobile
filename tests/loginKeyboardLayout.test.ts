import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';

function mountLayout(compactOnKeyboard = false, harmony = false) {
  const skip = harmony ? 'ifndef APP-HARMONY|ifdef APP-ANDROID' : 'ifdef APP-HARMONY';
  const source = readFileSync('subpackages/pages/login/components/login-layout/login-layout.uvue', 'utf8')
    .split('<script setup lang="uts">')[1].split('</script>')[0]
    .replace(new RegExp(`// #(?:${skip})\\s[\\s\\S]*?// #endif`, 'g'), '')
    .replace(/^\s*import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, '');
  const code = transformSync(source + '\n;({ keyboardInset, keyboardHeight, topBarStyle, compactKeyboard, handleLayoutTap })', { loader: 'ts' }).code;
  let windowHeight = 800;
  let onKeyboard: (event: { height: number }) => void = () => {};
  let onFocus: (field: string, previous: string) => void = () => {};
  let imeHeight = 0;
  const props = { activeField: '', compactOnKeyboard };
  let mounted: () => void = () => {};
  let unmounted: () => void = () => {};
  const off = vi.fn();
  const hideKeyboard = vi.fn();
  const blurAccount = vi.fn();
  const layout = runInNewContext(code, {
    defineProps: () => props,
    useI18n: () => ({ t: () => '' }), emptyI18nParams: () => ({}),
    ref: (value: unknown) => ({ value }),
    computed: (fn: () => unknown) => ({ get value() { return fn(); } }),
    watch: (_read: () => string, changed: typeof onFocus) => { onFocus = changed; },
    UTSAndroid: {
      getUniActivity: () => ({ getWindow: () => ({ getDecorView: () => ({ getRootWindowInsets: () => ({ getInsets: () => ({ bottom: imeHeight }) }) }) }) }),
      devicePX2px: (value: number) => value,
    },
    onMounted: (fn: () => void) => { mounted = fn; },
    onUnmounted: (fn: () => void) => { unmounted = fn; },
    clearInterval, setInterval, clearTimeout, setTimeout, Date,
    uni: {
      hideKeyboard,
      getElementById: () => ({ blur: blurAccount }),
      getWindowInfo: () => ({ windowHeight }),
      onKeyboardHeightChange: (fn: typeof onKeyboard) => { onKeyboard = fn; return 7; },
      offKeyboardHeightChange: off,
    },
  });
  mounted();
  function focus(field = 'other') {
    const previous = props.activeField;
    props.activeField = field;
    onFocus(field, previous);
  }
  return {
    layout, off, hideKeyboard, blurAccount, focus, blur: () => focus(''), unmounted,
    emit: (height: number) => onKeyboard({ height }),
    setWindowHeight: (height: number) => { windowHeight = height; },
    setIme: (height: number) => { imeHeight = height; },
  };
}

describe('登录页键盘让位', () => {
  it('鸿蒙悬浮密码键盘持续报零时释放页面让位，保留输入焦点', () => {
    vi.useFakeTimers();
    try {
      const h = mountLayout(false, true);
      h.focus('account');
      h.emit(314);
      h.focus('password');
      h.emit(0);
      vi.advanceTimersByTime(500);
      expect(h.layout.keyboardInset.value).toBe(0);
      expect(h.layout.keyboardHeight.value).toBe(0);
      expect(h.hideKeyboard).not.toHaveBeenCalled();
      expect(h.blurAccount).not.toHaveBeenCalled();
      h.focus('account');
      h.emit(314);
      expect(h.layout.keyboardInset.value).toBe(314);
      h.unmounted();
    } finally { vi.useRealTimers(); }
  });

  it('鸿蒙安全键盘退出时先保留让位，普通键盘到达后立即按实际高度布局', () => {
    vi.useFakeTimers();
    try {
      const h = mountLayout(false, true);
      h.focus('password');
      h.emit(368);
      h.blur();
      h.emit(0);
      h.focus('account');
      vi.advanceTimersByTime(320);
      expect(h.layout.keyboardInset.value).toBe(368);
      h.emit(314);
      expect(h.layout.keyboardInset.value).toBe(314);
      vi.advanceTimersByTime(450);
      expect(h.layout.keyboardInset.value).toBe(314);
      h.layout.handleLayoutTap();
      expect(h.blurAccount).toHaveBeenCalledOnce();
      h.blur();
      h.emit(0);
      vi.advanceTimersByTime(450);
      expect(h.layout.keyboardInset.value).toBe(0);
      h.unmounted();
    } finally { vi.useRealTimers(); }
  });

  it('键盘弹起时补足未收缩的高度，收起时恢复页面和顶部栏', () => {
    const h = mountLayout();
    h.emit(300);
    expect(h.layout.keyboardInset.value).toBe(300);
    expect(h.layout.compactKeyboard.value).toBe(false);
    expect(h.layout.topBarStyle.value).toContain('-300px');
    h.emit(0);
    expect(h.layout.keyboardInset.value).toBe(0);
    expect(h.layout.keyboardHeight.value).toBe(0);
    h.unmounted();
    expect(h.off).toHaveBeenCalledWith(7);
  });

  it('系统已经收缩窗口时不重复填充，顶部仍随键盘上移', () => {
    const h = mountLayout(true);
    h.setWindowHeight(500);
    h.emit(300);
    expect(h.layout.keyboardInset.value).toBe(0);
    expect(h.layout.compactKeyboard.value).toBe(true);
    expect(h.layout.topBarStyle.value).toContain('-300px');
    h.setWindowHeight(800);
    h.emit(0);
    expect(h.layout.compactKeyboard.value).toBe(false);
    h.unmounted();
  });
  it('账号切密码时忽略短暂零高度，保留原窗口基准并接收密码键盘的新高度', () => {
    vi.useFakeTimers();
    try {
      const h = mountLayout(true);
      h.focus('account');
      h.setWindowHeight(550);
      h.emit(300);
      h.blur();
      h.emit(0);
      vi.advanceTimersByTime(60);
      expect(h.layout.keyboardInset.value).toBe(50);
      expect(h.layout.compactKeyboard.value).toBe(true);
      expect(h.layout.topBarStyle.value).toContain('-300px');
      h.focus('password');
      h.emit(330);
      vi.advanceTimersByTime(200);
      expect(h.layout.keyboardInset.value).toBe(80);
      expect(h.layout.keyboardHeight.value).toBe(330);
      h.unmounted();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ['account', 'password'], ['password', 'image'], ['phone', 'image'], ['image', 'code'], ['phone', 'code'],
  ])('%s 转 %s 时过滤 iOS 短暂降低的键盘高度，稳定的新高度仍生效', (from, to) => {
    vi.useFakeTimers();
    try {
      const h = mountLayout(true);
      h.focus(from);
      h.emit(328);
      h.emit(301);
      h.focus(to);
      vi.advanceTimersByTime(60);
      expect(h.layout.keyboardInset.value).toBe(328);
      h.emit(328);
      vi.advanceTimersByTime(200);
      expect(h.layout.keyboardHeight.value).toBe(328);
      h.setIme(295);
      h.emit(295);
      vi.advanceTimersByTime(200);
      expect(h.layout.keyboardInset.value).toBe(295);
      h.unmounted();
    } finally { vi.useRealTimers(); }
  });

  it('点空白收起账号键盘，重复零高度不延长等待，卸载取消未完成的恢复', () => {
    vi.useFakeTimers();
    try {
      const h = mountLayout(true);
      h.focus('account');
      h.emit(300);
      h.layout.handleLayoutTap();
      expect(h.hideKeyboard).toHaveBeenCalledOnce();
      h.emit(0);
      h.blur();
      vi.advanceTimersByTime(100);
      h.emit(0);
      vi.advanceTimersByTime(100);
      expect(h.layout.keyboardHeight.value).toBe(0);
      expect(h.layout.compactKeyboard.value).toBe(false);
      h.focus('account');
      h.emit(300);
      h.emit(0);
      h.unmounted();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('Android 轮询读到相同高度也会撤销过渡期的收起，真正返回时允许保留焦点', () => {
    vi.useFakeTimers();
    try {
      const h = mountLayout();
      h.focus('account');
      h.setIme(300);
      h.emit(300);
      vi.advanceTimersByTime(250);
      h.emit(0);
      vi.advanceTimersByTime(200);
      expect(h.layout.keyboardHeight.value).toBe(300);
      h.setIme(0);
      vi.advanceTimersByTime(350);
      expect(h.layout.keyboardHeight.value).toBe(0);
      h.unmounted();
    } finally { vi.useRealTimers(); }
  });

  it('Android 返回页面丢失事件时，保留焦点可反复弹起并在失焦后停止', () => {
    vi.useFakeTimers();
    try {
      const h = mountLayout();
      h.focus();
      h.setIme(300);
      vi.advanceTimersByTime(300);
      expect(h.layout.keyboardInset.value).toBe(300);
      h.setIme(0);
      vi.advanceTimersByTime(300);
      expect(h.layout.keyboardInset.value).toBe(0);
      h.setIme(300);
      vi.advanceTimersByTime(300);
      expect(h.layout.keyboardInset.value).toBe(300);
      h.blur();
      h.setIme(0);
      vi.advanceTimersByTime(300);
      expect(h.layout.keyboardInset.value).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      h.unmounted();
    } finally { vi.useRealTimers(); }
  });

});
