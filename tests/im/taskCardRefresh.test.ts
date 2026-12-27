import { noChatSnapshots } from "./runtimeHarness";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

afterEach(() => vi.useRealTimers());

it("首次查询未找到时保留链接并重试，新任务出现后恢复卡片，卸载后停止", async () => {
  vi.useFakeTimers();
  const loadCard = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ title: "新任务", status: "COMPLETE", time: 0 });
  let unmount = () => {};
  const source = readFileSync("components/im-message-cards/chat-task-link-card.uvue", "utf8")
    .split('<script setup lang="uts">')[1].split("</script>")[0]
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];\s*$/gm, "");
  const code = transformSync(source, { loader: "ts" }).code;
  const scope = {
    ...noChatSnapshots, getImSessionStamp: () => "s",
    computed: (fn: () => unknown) => ({ get value() { return fn(); } }),
    ref: (value: unknown) => ({ value }), onUnmounted: (fn: () => void) => { unmount = fn; },
    defineProps: () => ({ link: { raw: "/home/chat/1/2", convId: "1", agentId: "2" }, preview: null }),
    defineEmits: () => () => {}, loadImTaskCard: loadCard,
    eventBus: { on: () => {}, off: () => {} }, EVENT_TYPE: { ImCustomEvent: "custom" }, t: (key: string) => key,
  };
  const card = new Function(...Object.keys(scope), `${code}; return { failed, title };`)(...Object.values(scope));
  await Promise.resolve();
  expect(card.failed.value).toBe(true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(card.failed.value).toBe(false);
  expect(card.title.value).toBe("新任务");
  unmount();
  await vi.advanceTimersByTimeAsync(15000);
  expect(loadCard).toHaveBeenCalledTimes(2);
});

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
    ...noChatSnapshots, getImSessionStamp: () => "s",
    computed: (fn: () => unknown) => ({ get value() { return fn(); } }),
    ref: (value: unknown) => ({ value }),
    onUnmounted: (fn: () => void) => { unmount = fn; },
    defineProps: () => ({ link: { raw: "/home/chat/1552646/1596", convId: "1552646", agentId: "1596" }, preview: null }),
    defineEmits: () => () => {},
    readChatSnapshot: () => ({ title: "本地任务", status: "CREATE", time: 0 }),
    saveChatSnapshot: vi.fn(),
    loadImTaskCard: loadCard,
    taskStatusFromEvent: (event: { status: string }) => event.status,
    eventBus: { on: () => {}, off: () => {} }, EVENT_TYPE: { ImCustomEvent: "custom" },
    t: (key: string) => key,
  };
  const card = new Function(...Object.keys(scope), `${code}; return { status, onCustomEvent };`)(...Object.values(scope));
  expect(card.status.value).toBe("CREATE");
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
  expect(scope.saveChatSnapshot).toHaveBeenLastCalledWith("task", "1596|1552646", expect.objectContaining({ status: "COMPLETE" }));
  await vi.advanceTimersByTimeAsync(30000);
  expect(loadCard).toHaveBeenCalledTimes(2);
  unmount();
});
