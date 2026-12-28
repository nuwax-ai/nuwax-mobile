import { expect, it, vi } from 'vitest';
import { ReleasableResizeCallback } from '../../utils/releasable-resize-callback.uts';

it('releases the component callback even if the native page keeps the observer', () => {
  const component = { onResize: vi.fn() };
  const callback = new ReleasableResizeCallback((entries: UniResizeObserverEntry[]) => component.onResize(entries));
  // The Android SDK keeps this native callback after disconnect. Only the holder survives.
  const nativeCallback = (entries: UniResizeObserverEntry[]) => callback.dispatch(entries);
  const first = [{}] as UniResizeObserverEntry[];
  nativeCallback(first);
  expect(component.onResize).toHaveBeenCalledExactlyOnceWith(first);
  callback.dispose();
  callback.dispose();
  nativeCallback([{}] as UniResizeObserverEntry[]);
  expect(component.onResize).toHaveBeenCalledTimes(1);
  expect((callback as any).handler).toBeNull();
});
