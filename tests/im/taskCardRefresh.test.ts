import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

afterEach(() => vi.useRealTimers());

it("运行中定时刷新，终态事件不会被较早的请求覆盖并停止后续轮询", async () => {
  vi.useFakeTimers();
  const slow = deferred<{ title: string; status: string; time: number } | null>();
  const loadCard = vi.fn()
    .mockResolvedValueOnce({ title: "旧任务", status: "EXECUTING", time: 0 })
    .mockReturnValueOnce(slow.promise);
  let unmount = () => {};
  const source = readFileSync("components/im-message-cards/chat-task-link-card.uvue", "utf8")
    .split('<script setup lang="uts">')[1].split("</script>")[0]
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*$/gm, "");
  const code = transformSync(source, { loader: "ts" }).code;
  const scope = {
    computed: (fn: () => unknown) => ({ get value() { return fn(); } }),
    ref: (value: unknown) => ({ value }),
    onUnmounted: (fn: () => void) => { unmount = fn; },
    defineProps: () => ({ link: { raw: "/home/chat/1552646/1596", convId: "1552646", agentId: "1596" }, preview: null }),
    defineEmits: () => () => {},
    loadImTaskCard: loadCard,
    taskStatusFromEvent: (event: { status: string }) => event.status,
    eventBus: { on: () => {}, off: () => {} }, EVENT_TYPE: { ImCustomEvent: "custom" },
    t: (key: string) => key,
  };
  const card = new Function(...Object.keys(scope), `${code}; return { status, onCustomEvent };`)(...Object.values(scope));
  await Promise.resolve();
  await Promise.resolve();
  expect(card.status.value).toBe("EXECUTING");
  await vi.advanceTimersByTimeAsync(15000);
  expect(loadCard).toHaveBeenCalledTimes(2);
  expect(loadCard.mock.calls[1][1]).toBe(true);
  card.onCustomEvent({ status: "COMPLETE" });
  slow.resolve({ title: "旧任务", status: "EXECUTING", time: 0 });
  await Promise.resolve();
  await Promise.resolve();
  expect(card.status.value).toBe("COMPLETE");
  await vi.advanceTimersByTimeAsync(30000);
  expect(loadCard).toHaveBeenCalledTimes(2);
  unmount();
});
