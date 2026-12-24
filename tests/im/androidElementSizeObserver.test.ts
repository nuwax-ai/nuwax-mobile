import { describe, expect, it, vi } from 'vitest';
import { loadUtsClass } from './runtimeHarness';

function fixture() {
  const record = vi.fn();
  const api = loadUtsClass('utils/androidElementSizeObserver.uts',
    '({ AndroidElementSizeObserver, observeAndroidElementSize })',
    { recordDiagnosticMeasurements: record }, 'APP-ANDROID');
  let current: any;
  const makeTree = () => ({
    alive: true,
    isAlive() { return this.alive; },
    addOnGlobalLayoutListener: vi.fn(),
    removeOnGlobalLayoutListener: vi.fn(),
  });
  current = makeTree();
  const host = { getViewTreeObserver: () => current };
  let rect = { width: 0, height: 0 };
  const element = {
    getAndroidView: () => host,
    getAndroidActivity: () => null,
    getBoundingClientRect: () => rect,
  };
  return { ...api, record, host, element, tree: current, makeTree,
    setTree(value: any) { current = value; }, setRect(width: number, height: number) { rect = { width, height }; } };
}

describe('Android element size observation', () => {
  it('emits only real size changes and unregisters its native listener on disposal', () => {
    const f = fixture();
    const handler = vi.fn();
    const observer = f.observeAndroidElementSize(f.element, 'list', handler);
    expect(observer).not.toBeNull();
    expect(f.tree.addOnGlobalLayoutListener).toHaveBeenCalledExactlyOnceWith(observer);
    expect(handler).not.toHaveBeenCalled();
    f.setRect(320, 500);
    observer.onGlobalLayout();
    observer.onGlobalLayout();
    f.setRect(320, 700);
    observer.onGlobalLayout();
    expect(handler.mock.calls).toEqual([[320, 500], [320, 700]]);
    observer.dispose();
    observer.dispose();
    expect(f.tree.removeOnGlobalLayoutListener).toHaveBeenCalledExactlyOnceWith(observer);
    f.setRect(320, 900);
    observer.onGlobalLayout();
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('unregisters from a new live view tree if the original tree was replaced', () => {
    const f = fixture();
    const observer = f.observeAndroidElementSize(f.element, 'list', vi.fn());
    const replacement = f.makeTree();
    f.tree.alive = false;
    f.setTree(replacement);
    observer.dispose();
    expect(f.tree.removeOnGlobalLayoutListener).not.toHaveBeenCalled();
    expect(replacement.removeOnGlobalLayoutListener).toHaveBeenCalledExactlyOnceWith(observer);
  });

  it('uses the activity root when the element has no native view and handles a missing host', () => {
    const f = fixture();
    const element = { ...f.element, getAndroidView: () => null,
      getAndroidActivity: () => ({ getWindow: () => ({ getDecorView: () => f.host }) }) };
    const observer = f.observeAndroidElementSize(element, 'plus', vi.fn());
    expect(observer).not.toBeNull();
    observer.dispose();
    expect(f.tree.removeOnGlobalLayoutListener).toHaveBeenCalledExactlyOnceWith(observer);
    expect(f.observeAndroidElementSize({ ...element, getAndroidActivity: () => null }, 'plus', vi.fn())).toBeNull();
  });
});
