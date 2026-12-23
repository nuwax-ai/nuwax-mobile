import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';

function mountLayout(compactOnKeyboard = false) {
  const source = readFileSync('subpackages/pages/login/components/login-layout/login-layout.uvue', 'utf8')
    .split('<script setup lang="uts">')[1].split('</script>')[0]
    .replace(/^\s*import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, '');
  const code = transformSync(source + '\n;({ keyboardInset, keyboardHeight, topBarStyle, compactKeyboard })', { loader: 'ts' }).code;
  let windowHeight = 800;
  let onKeyboard: (event: { height: number }) => void = () => {};
  let onFocus: (active: boolean) => void = () => {};
  let imeHeight = 0;
  const props = { inputActive: false, compactOnKeyboard };
  let mounted: () => void = () => {};
  let unmounted: () => void = () => {};
  const off = vi.fn();
  const layout = runInNewContext(code, {
    defineProps: () => props,
    useI18n: () => ({ t: () => '' }), emptyI18nParams: () => ({}),
    ref: (value: unknown) => ({ value }),
    computed: (fn: () => unknown) => ({ get value() { return fn(); } }),
    watch: (_read: () => boolean, changed: (active: boolean) => void) => { onFocus = changed; },
    UTSAndroid: {
      getUniActivity: () => ({ getWindow: () => ({ getDecorView: () => ({ getRootWindowInsets: () => ({ getInsets: () => ({ bottom: imeHeight }) }) }) }) }),
      devicePX2px: (value: number) => value,
    },
    onMounted: (fn: () => void) => { mounted = fn; },
    onUnmounted: (fn: () => void) => { unmounted = fn; },
    clearInterval, setInterval, Date,
    uni: {
      getWindowInfo: () => ({ windowHeight }),
      onKeyboardHeightChange: (fn: typeof onKeyboard) => { onKeyboard = fn; return 7; },
      offKeyboardHeightChange: off,
    },
  });
  mounted();
  return { layout, off, emit: (height: number) => onKeyboard({ height }), setWindowHeight: (height: number) => { windowHeight = height; }, focus: () => { props.inputActive = true; onFocus(true); }, blur: () => { props.inputActive = false; onFocus(false); }, setIme: (height: number) => { imeHeight = height; }, unmounted };
}

describe('登录页键盘让位', () => {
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
