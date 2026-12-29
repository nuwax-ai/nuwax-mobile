import { describe, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

// 鸿蒙运行时把 <image> / 可点击 <text> 的回调交给原生持有，闭包又捕获元素自身；已移除节点的原生
// FrameNode 也不会随 JS 包装对象回收。节点离屏后要把整棵子树显式 dispose。
// 这里用普通对象模拟元素（isConnected / parentNode / children），不依赖真实 DOM。
type MeasureSize = { width: number; height: number };
type Measure = (width: number, widthMode: number, height: number, heightMode: number) => MeasureSize;

type FakeNode = {
  name?: string;
  tagName: string;
  isConnected: boolean;
  parentNode: FakeNode | null;
  children: FakeNode[];
  page?: unknown;
  layoutNode?: { setMeasureFunction: (measure: Measure) => void } | null;
  removeChild?: (child: FakeNode) => FakeNode | null;
  dispose?: () => void;
};

function element(name: string, tagName: string, children: FakeNode[] = []): FakeNode {
  const node: FakeNode = { name, tagName, isConnected: true, parentNode: null, children };
  for (const child of children) child.parentNode = node;
  return node;
}

/** 连同外层一起离屏：后代仍指向各自的父节点，只有连接态变成 false。 */
function detach(node: FakeNode): void {
  node.isConnected = false;
  node.children.forEach(detach);
}

/** Vue 移除单个节点：父指针清空。 */
function remove(node: FakeNode): void {
  detach(node);
  if (node.parentNode != null) {
    const siblings = node.parentNode.children;
    siblings.splice(siblings.indexOf(node), 1);
    node.parentNode = null;
  }
}

function chatRow(): FakeNode {
  const name = element("name", "TEXT");
  const bubble = element("bubble", "VIEW", [name]);
  const avatar = element("avatar", "IMAGE");
  const picture = element("picture", "IMAGE");
  const row = element("row", "VIEW", [avatar, bubble, picture]);
  // 消息行外面还有一层槽位；组件卸载时两层一起离屏，行根的父指针不会被清空。
  element("slot", "VIEW", [row]);
  return row;
}

/** 卸载完成：行连同槽位一起离屏。 */
function unmount(row: FakeNode): void {
  detach(row.parentNode ?? row);
}

function labelled(nodes: FakeNode[]): string[] {
  return nodes.map((node) => node.name ?? node.tagName);
}

function detached(...names: string[]): FakeNode[] {
  return names.map((name) => {
    const node = element(name, "VIEW");
    detach(node);
    return node;
  });
}

type Task = () => void;

/** 把任务留到别人来调用：页面渲染完，或者计时器到点。 */
function holder(): { tasks: Task[]; defer: (task: Task) => void } {
  const tasks: Task[] = [];
  return { tasks, defer: (task): void => {
    tasks.push(task);
  } };
}

function runAll(tasks: Task[]): void {
  tasks.splice(0).forEach((task) => task());
}

function tracking(disposed: FakeNode[]): { dispose: (node: FakeNode) => void } {
  return {
    dispose: (node: FakeNode): void => {
      disposed.push(node);
    },
  };
}

const Core = loadUtsClass(
  "utils/harmonyDomRelease.uts",
  "({ DetachedDomReleaser, ReleaseQueue, collectElements, collectSubtreeElements, disposeElement, hasPendingDetachedDomReleases, whenDetachedDomReleasesSettled })",
  {},
);

describe("Harmony release queue", () => {
  function setup(disposed: FakeNode[] = []) {
    const wait = holder();
    const queue = new Core.ReleaseQueue(tracking(disposed).dispose, wait.defer);
    return { queue, disposed, wait };
  }

  it("reports batch counts only with diagnostics enabled and never interrupts release", () => {
    const wait = holder();
    const events: unknown[][] = [];
    let enabled = true;
    const telemetry = {
      enabled: (): boolean => enabled,
      report: (...args: unknown[]): void => { events.push(args); },
    };
    const disposed: string[] = [];
    const queue = new Core.ReleaseQueue((node: FakeNode): void => {
      if (node.name === "broken") throw new Error("ignored");
      disposed.push(node.name!);
    }, wait.defer, telemetry);
    const connected = element("connected", "VIEW");
    queue.add([detached("good")[0], connected, detached("broken")[0]]);
    runAll(wait.tasks);
    expect(disposed).toEqual(["good"]);
    expect(events[0].slice(0, 5)).toEqual(["queued", 3, 0, 0, 0]);
    expect(events[1].slice(0, 5)).toEqual(["flushed", 3, 1, 1, 1]);
    enabled = false;
    queue.add(detached("disabled"));
    runAll(wait.tasks);
    expect(events).toHaveLength(2);
    expect(disposed).toEqual(["good", "disabled"]);

    const badTelemetry = { enabled: (): boolean => { throw new Error("ignored"); }, report: (): void => {} };
    const another = new Core.ReleaseQueue((node: FakeNode): void => { disposed.push(node.name!); }, wait.defer, badTelemetry);
    another.add(detached("still-released"));
    runAll(wait.tasks);
    expect(disposed).toContain("still-released");

    const throwingReport = { enabled: (): boolean => true, report: (): void => { throw new Error("ignored"); } };
    const last = new Core.ReleaseQueue((node: FakeNode): void => { disposed.push(node.name!); }, wait.defer, throwingReport);
    last.add(detached("report-failed"));
    runAll(wait.tasks);
    expect(disposed).toContain("report-failed");
  });

  it("tracks queued releases and notifies waiters only after they settle", () => {
    const wait = holder();
    const queue = new Core.ReleaseQueue(tracking([]).dispose, wait.defer, null, true);
    const immediate = vi.fn();
    const settled = vi.fn();
    expect(Core.hasPendingDetachedDomReleases()).toBe(false);
    Core.whenDetachedDomReleasesSettled(immediate);
    expect(immediate).toHaveBeenCalledOnce();
    queue.add(detached("a", "b"));
    expect(Core.hasPendingDetachedDomReleases()).toBe(true);
    Core.whenDetachedDomReleasesSettled(settled);
    expect(settled).not.toHaveBeenCalled();
    runAll(wait.tasks);
    expect(Core.hasPendingDetachedDomReleases()).toBe(false);
    expect(settled).toHaveBeenCalledOnce();
  });

  it("splits large batches across multiple deferred turns when batchLimit is set", () => {
    const disposed: FakeNode[] = [];
    const wait = holder();
    const queue = new Core.ReleaseQueue(tracking(disposed).dispose, wait.defer, null, true, 2);
    queue.add(detached("n1", "n2", "n3", "n4", "n5"));
    expect(Core.hasPendingDetachedDomReleases()).toBe(true);
    expect(wait.tasks).toHaveLength(1);
    wait.tasks.shift()!();
    expect(labelled(disposed)).toEqual(["n1", "n2"]);
    expect(Core.hasPendingDetachedDomReleases()).toBe(true);
    expect(wait.tasks).toHaveLength(1);
    wait.tasks.shift()!();
    expect(labelled(disposed)).toEqual(["n1", "n2", "n3", "n4"]);
    expect(Core.hasPendingDetachedDomReleases()).toBe(true);
    expect(wait.tasks).toHaveLength(1);
    wait.tasks.shift()!();
    expect(labelled(disposed)).toEqual(["n1", "n2", "n3", "n4", "n5"]);
    expect(Core.hasPendingDetachedDomReleases()).toBe(false);
    expect(wait.tasks).toHaveLength(0);
  });

  it("keeps one deferred task while more nodes are queued", () => {
    const { queue, disposed, wait } = setup();
    queue.add(detached("a"));
    queue.add(detached("b"));
    expect(disposed).toEqual([]);
    expect(wait.tasks).toHaveLength(1);
    runAll(wait.tasks);
    expect(labelled(disposed)).toEqual(["a", "b"]);
    // 释放完以后再入队，仍然只排一个任务
    queue.add(detached("c"));
    expect(wait.tasks).toHaveLength(1);
    runAll(wait.tasks);
    expect(labelled(disposed)).toEqual(["a", "b", "c"]);
  });

  it("never releases synchronously, however many nodes are waiting", async () => {
    const { queue, disposed, wait } = setup();
    // 快滑时堆积的节点再多也不当场释放：运行时还没把这次移除排版完
    queue.add(detached(...Array.from({ length: 3000 }, (_, i) => "n" + i)));
    await Promise.resolve();
    queue.add(detached("more"));
    expect(disposed).toEqual([]);
    expect(wait.tasks).toHaveLength(1);
    runAll(wait.tasks);
    expect(disposed).toHaveLength(3001);
  });

  it("does not arm a task for an empty batch", () => {
    const { queue, wait } = setup();
    queue.add([]);
    expect(wait.tasks).toEqual([]);
  });

  it("skips nodes that are connected again by the time they are released", () => {
    const { queue, disposed, wait } = setup();
    const first = detached("a", "b");
    queue.add(first);
    first[0].isConnected = true;
    runAll(wait.tasks);
    expect(labelled(disposed)).toEqual(["b"]);
  });

  it("keeps releasing when one dispose throws", () => {
    const disposed: string[] = [];
    const wait = holder();
    const queue = new Core.ReleaseQueue(
      (node: FakeNode): void => {
        if (node.name == "a") throw new Error("already disposed");
        disposed.push(node.name ?? "");
      },
      wait.defer,
    );
    queue.add(detached("a", "b", "c"));
    runAll(wait.tasks);
    expect(disposed).toEqual(["b", "c"]);
  });
});

describe("Harmony element disposal", () => {
  function textElement(): FakeNode & { measure: Measure; frameNode: object | null } {
    let registered: Measure = (): MeasureSize => {
      throw new Error("not registered");
    };
    const node = {
      name: "label",
      tagName: "TEXT",
      isConnected: false,
      parentNode: null,
      children: [] as FakeNode[],
      frameNode: { attribute: {} },
      measure: (null as unknown) as Measure,
      layoutNode: {
        setMeasureFunction: (measure: Measure): void => {
          registered = measure;
        },
      },
      dispose: (): void => {
        node.frameNode = null;
      },
    };
    Object.defineProperty(node.layoutNode, "current", { get: (): Measure => registered });
    node.measure = (width: number, widthMode: number, height: number, heightMode: number): MeasureSize => {
      if (node.frameNode == null) throw new Error("Cannot read property attribute of null");
      return { width: 100, height: 20 };
    };
    return node;
  }

  it("常驻文档反复替换预载页不积累已释放节点的索引，保留同 ID 的新节点", () => {
    const idMap = new Map<string, WeakRef<object>>();
    const page = { document: { store: { idMap } } };
    const make = (id: string) => {
      const node = { ...element(id, "VIEW"), isConnected: false, page: page as typeof page | null,
        getNodeId: () => id, dispose: () => { node.page = null; } };
      idMap.set(id, new WeakRef(node));
      return node;
    };
    const old = make("slot");
    const current = make("slot");
    Core.disposeElement(old, "chat-window-origin");
    for (let i = 0; i < 500; i++) Core.disposeElement(make(String(i)), "chat-window-origin");
    expect(idMap.size).toBe(1);
    expect(idMap.get("slot")?.deref()).toBe(current);
    const failed = make("failed");
    failed.dispose = () => { throw new Error("native dispose failed"); };
    expect(() => Core.disposeElement(failed, "chat-window-origin")).toThrow();
    expect(idMap.get("failed")?.deref()).toBe(failed);
  });

  it("replaces a text's measure function so a late layout pass cannot hit the disposed element", () => {
    const text = textElement();
    // 运行时登记的测量函数会读元素自己的 frameNode，dispose 之后它是空
    text.layoutNode!.setMeasureFunction(text.measure);
    Core.disposeElement(text);
    expect(text.frameNode).toBeNull();
    const late = (text.layoutNode as unknown as { current: Measure }).current;
    expect(late(300, 0, 1000, 2)).toEqual({ width: 0, height: 0 });
  });

  it("does the same for an image", () => {
    const image = textElement();
    image.tagName = "IMAGE";
    Core.disposeElement(image);
    expect((image.layoutNode as unknown as { current: Measure }).current(300, 0, 1000, 2)).toEqual({ width: 0, height: 0 });
  });

  it("leaves the measure function of elements that have none", () => {
    const dispose = vi.fn();
    const set: Measure[] = [];
    Core.disposeElement({
      name: "a",
      tagName: "VIEW",
      isConnected: false,
      parentNode: null,
      children: [],
      layoutNode: { setMeasureFunction: (measure: Measure): void => set.push(measure) },
      dispose,
    });
    expect(dispose).toHaveBeenCalledOnce();
    expect(set).toEqual([]);
  });

  it("still disposes when the layout node is missing or rejects the call", () => {
    const calls: string[] = [];
    const gone = { name: "gone", tagName: "TEXT", isConnected: false, parentNode: null, children: [], layoutNode: null, dispose: (): void => calls.push("gone") };
    const broken = {
      name: "broken",
      tagName: "IMAGE",
      isConnected: false,
      parentNode: null,
      children: [],
      layoutNode: {
        setMeasureFunction: (): void => {
          throw new Error("layout node already freed");
        },
      },
      dispose: (): void => calls.push("broken"),
    };
    Core.disposeElement(gone);
    Core.disposeElement(broken);
    expect(calls).toEqual(["gone", "broken"]);
  });

  function childOf(parent: Partial<FakeNode>): { node: FakeNode; parent: FakeNode } {
    const node = element("label", "TEXT");
    detach(node);
    const holder = { name: "row", tagName: "VIEW", isConnected: false, parentNode: null, children: [node], ...parent };
    node.parentNode = holder;
    return { node, parent: holder };
  }

  it("takes a detached node off its parent first, the way the runtime's own removeChild does", () => {
    // 运行时只在 removeChild 里撤销还排在渲染队列里的原生挂载；随整棵子树离屏的后代没走过它
    const calls: string[] = [];
    const { node, parent } = childOf({ removeChild: (child: FakeNode): FakeNode | null => {
      calls.push("remove:" + child.name);
      return child;
    } });
    node.dispose = (): void => calls.push("dispose");
    Core.disposeElement(node);
    expect(calls).toEqual(["remove:label", "dispose"]);
    expect(parent.children).toEqual([node]);
  });

  it("still disposes when the parent cannot take the node off", () => {
    const calls: string[] = [];
    const throwing = childOf({ removeChild: (): FakeNode | null => {
      throw new Error("node is not a child of this parent");
    } });
    throwing.node.dispose = (): void => calls.push("throwing");
    const plain = childOf({});
    plain.node.dispose = (): void => calls.push("plain");
    Core.disposeElement(throwing.node);
    Core.disposeElement(plain.node);
    expect(calls).toEqual(["throwing", "plain"]);
  });
});

describe("Harmony detached DOM release", () => {
  function releaserFor(rootOf: () => FakeNode | null): { releaser: { sweep: () => void; unmounted: () => void }; disposed: FakeNode[]; wait: { tasks: Task[] } } {
    const disposed: FakeNode[] = [];
    const wait = holder();
    return { releaser: new Core.DetachedDomReleaser(rootOf, new Core.ReleaseQueue(tracking(disposed).dispose, wait.defer)), disposed, wait };
  }

  it("collects every element of the subtree in document order", () => {
    const row = chatRow();
    expect(labelled(Core.collectElements(row))).toEqual(["row", "avatar", "bubble", "name", "picture"]);
    expect(Core.collectElements(null)).toEqual([]);
  });

  it("collects a subtree children first", () => {
    const row = chatRow();
    expect(labelled(Core.collectSubtreeElements(row))).toEqual(["avatar", "name", "bubble", "picture", "row"]);
    expect(Core.collectSubtreeElements(null)).toEqual([]);
  });

  it("releases the subtrees that left the component on a re-render, each node once", () => {
    const row = chatRow();
    const bubble = row.children[1];
    const name = bubble.children[0];
    const picture = row.children[2];
    const { releaser, disposed, wait } = releaserFor((): FakeNode => row);

    releaser.sweep();
    runAll(wait.tasks);
    expect(disposed).toEqual([]);

    // 重渲染：图片被单个移除；气泡连同里面的昵称一起被移除；新增一行已读文案
    remove(picture);
    remove(bubble);
    const readInfo = element("readInfo", "TEXT");
    row.children.splice(1, 0, readInfo);
    releaser.sweep();
    expect(disposed).toEqual([]);
    runAll(wait.tasks);
    // name 虽然也在跟踪列表里，但随气泡一起释放，不重复 dispose
    expect(labelled(disposed)).toEqual(["name", "bubble", "picture"]);

    runAll(wait.tasks);
    expect(disposed).toHaveLength(3);
  });

  it("releases a node a child component removed on its own the next time the owner re-renders", () => {
    const row = chatRow();
    const picture = row.children[2];
    const { releaser, disposed, wait } = releaserFor((): FakeNode => row);
    releaser.sweep();

    remove(picture);
    runAll(wait.tasks);
    expect(disposed).toEqual([]);

    releaser.sweep();
    runAll(wait.tasks);
    expect(labelled(disposed)).toEqual(["picture"]);
  });

  it("tracks nodes that were rendered after the previous sweep", () => {
    const row = chatRow();
    const { releaser, disposed, wait } = releaserFor((): FakeNode => row);
    releaser.sweep();

    // 上次跟踪之后才渲染出来的节点，重渲染时补上跟踪，之后离屏才能被释放
    const readInfo = element("readInfo", "TEXT");
    row.children.push(readInfo);
    releaser.sweep();
    runAll(wait.tasks);
    expect(disposed).toEqual([]);

    remove(readInfo);
    releaser.sweep();
    runAll(wait.tasks);
    expect(labelled(disposed)).toEqual(["readInfo"]);
  });

  it("releases the whole subtree after unmount even though its nodes still point at their parents", () => {
    const row = chatRow();
    const { releaser, disposed, wait } = releaserFor((): FakeNode => row);
    releaser.sweep();

    // 行是连同槽位外层一起移除的：行根的 parentNode 不为空，只有 isConnected 变成 false。
    // 卸载前最后一次渲染新增的节点也要带上（它还没被 sweep 跟踪过）
    unmount(row);
    const tail = element("tail", "IMAGE");
    tail.isConnected = false;
    row.children.push(tail);
    releaser.unmounted();
    expect(disposed).toEqual([]);
    runAll(wait.tasks);
    expect(labelled(disposed)).toEqual(["avatar", "name", "bubble", "picture", "tail", "row"]);
    runAll(wait.tasks);
    expect(disposed).toHaveLength(6);
  });

  it("releases nodes added and removed by an independently updating vote card", () => {
    const loading = element("loading", "TEXT");
    const card = element("vote-card", "VIEW", [loading]);
    const row = element("row", "VIEW", [card]);
    element("slot", "VIEW", [row]);
    const disposed: FakeNode[] = [];
    const wait = holder();
    const queue = new Core.ReleaseQueue(tracking(disposed).dispose, wait.defer);
    const rowRelease = new Core.DetachedDomReleaser((): FakeNode => row, queue);
    const cardRelease = new Core.DetachedDomReleaser((): FakeNode => card, queue);
    rowRelease.sweep();
    cardRelease.sweep();

    // 详情加载完成：卡片更新，不触发消息行更新。
    remove(loading);
    const retry = element("retry", "TEXT");
    retry.parentNode = card;
    card.children.push(retry);
    cardRelease.sweep();
    runAll(wait.tasks);
    expect(labelled(disposed)).toEqual(["loading"]);

    // 重试节点又被卡片自己的渲染移除，消息行自首次挂载以来仍未更新。
    remove(retry);
    cardRelease.sweep();
    runAll(wait.tasks);
    expect(labelled(disposed)).toEqual(["loading", "retry"]);
  });

  it("also releases nodes a child removed after the last sweep when the owner unmounts", () => {
    const row = chatRow();
    const picture = row.children[2];
    const { releaser, disposed, wait } = releaserFor((): FakeNode => row);
    releaser.sweep();
    remove(picture);
    unmount(row);
    releaser.unmounted();
    runAll(wait.tasks);
    // picture 已不在子树里，但仍在跟踪列表中，随卸载一起释放
    expect(labelled(disposed)).toEqual(["picture", "avatar", "name", "bubble", "row"]);
  });

  it("does not queue the root twice when it was removed directly instead of with its slot", () => {
    const row = chatRow();
    const counts = new Map<string, number>();
    const wait = holder();
    const queue = new Core.ReleaseQueue(
      (node: FakeNode): void => {
        const key = node.name ?? node.tagName;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      },
      wait.defer,
    );
    const releaser = new Core.DetachedDomReleaser((): FakeNode => row, queue);
    releaser.sweep();
    // 组件根自己被 removeChild：父指针清空，它既在跟踪列表里又是子树的根
    remove(row);
    releaser.unmounted();
    runAll(wait.tasks);
    expect([...counts.entries()]).toEqual([
      ["avatar", 1],
      ["name", 1],
      ["bubble", 1],
      ["picture", 1],
      ["row", 1],
    ]);
  });

  it("does not queue a node twice when the owner unmounts after releasing on a re-render", () => {
    const row = chatRow();
    const picture = row.children[2];
    const counts = new Map<string, number>();
    const wait = holder();
    const releaser = new Core.DetachedDomReleaser(
      (): FakeNode => row,
      new Core.ReleaseQueue(
        (node: FakeNode): void => {
          const key = node.name ?? node.tagName;
          counts.set(key, (counts.get(key) ?? 0) + 1);
        },
        wait.defer,
      ),
    );
    releaser.sweep();
    remove(picture);
    releaser.sweep();
    runAll(wait.tasks);
    unmount(row);
    releaser.unmounted();
    runAll(wait.tasks);
    expect([...counts.entries()]).toEqual([
      ["picture", 1],
      ["avatar", 1],
      ["name", 1],
      ["bubble", 1],
      ["row", 1],
    ]);
  });

  it("does nothing without an element root", () => {
    const { releaser, disposed, wait } = releaserFor((): FakeNode | null => null);
    releaser.sweep();
    releaser.unmounted();
    runAll(wait.tasks);
    expect(disposed).toEqual([]);
    expect(wait.tasks).toEqual([]);
  });
});

describe("useReleaseDetachedDom on Harmony", () => {
  type Document = { waitNativeRender: (task: Task) => void; getElementById?: (id: string) => unknown };
  type FakeDocument = {
    renders: Task[];
    mounts: Task[];
    page: { document: Document };
    pass: () => void;
    frame: () => void;
  };

  /**
   * 页面文档，行为同运行时：排着待渲染的内容时任务留到这一帧结束，否则同步执行。
   * pass() 是下一轮渲染的开头，运行时在这里执行排队的原生挂载；frame() 是一帧结束。
   */
  function pageDocument(): FakeDocument {
    const doc = {
      renders: [] as Task[],
      mounts: [] as Task[],
      // 刚改过 DOM：默认有一轮渲染排着
      passes: 1,
      page: { document: { waitNativeRender: (task: Task): void => {
        if (doc.passes > 0) doc.renders.push(task);
        else task();
      } } },
      pass: (): void => {
        doc.passes = Math.max(0, doc.passes - 1);
        runAll(doc.mounts);
      },
      frame: (): void => runAll(doc.renders),
    };
    return doc;
  }

  function loadHarmony(rootOf: () => FakeNode | null): { hooks: Record<string, () => void>; use: () => void } {
    const hooks: Record<string, () => void> = {};
    const use = loadUtsClass(
      "utils/harmonyDomRelease.uts",
      "useReleaseDetachedDom",
      {
        getCurrentInstance: (): unknown => ({
          proxy: {
            get $el(): FakeNode | null {
              return rootOf();
            },
          },
        }),
        onMounted: (hook: () => void): void => {
          hooks.mounted = hook;
        },
        onUpdated: (hook: () => void): void => {
          hooks.updated = hook;
        },
        onUnmounted: (hook: () => void): void => {
          hooks.unmounted = hook;
        },
        onBeforeUnmount: (): void => {
          throw new Error("release must wait until the DOM is gone");
        },
      },
      "APP-HARMONY",
    );
    return { hooks, use: (): void => { use("chat-window-origin"); } };
  }

  function disposable(nodes: FakeNode[], disposed: string[]): void {
    for (const node of nodes) {
      node.dispose = (): void => {
        disposed.push(node.name ?? node.tagName);
      };
    }
  }

  const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

  it("文档引用失效后释放队列仍能结算，重新挂回的节点保留", async () => {
    const page = pageDocument();
    const row = chatRow();
    row.page = page.page;
    const disposed: string[] = [];
    const [head, body] = row.children;
    disposable([head, body], disposed);
    detach(row);
    const api = loadUtsClass("utils/harmonyDomRelease.uts",
      "({ enqueueNativeRelease, whenDetachedDomReleasesSettled })", {
        WeakRef: class { deref() { return undefined; } },
      }, "APP-HARMONY");
    const settled = vi.fn();
    api.enqueueNativeRelease(row, "anchor", [head, body]);
    api.whenDetachedDomReleasesSettled(settled);
    expect(page.renders).toHaveLength(0);
    expect(disposed).toEqual([]);
    expect(settled).not.toHaveBeenCalled();
    body.isConnected = true;
    await nextTask();
    expect(disposed).toEqual(["avatar"]);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("下拉预览连同后代回收，聊天外壳不重复扫描内容，重新接回的节点保留", () => {
    const page = pageDocument();
    const bubble = element("bubble", "TEXT");
    const preview = element("preview", "VIEW", [bubble]);
    const chat = element("chat", "VIEW");
    const layer = element("layer", "VIEW", [chat]);
    const scrim = element("scrim", "VIEW");
    const disposed: string[] = [];
    disposable([preview, bubble, layer, chat, scrim], disposed);
    const release = loadUtsClass("utils/harmonyDomRelease.uts", "releaseDetachedLayer", {}, "APP-HARMONY");
    for (const node of [preview, layer, scrim]) {
      node.page = page.page;
      detach(node);
      release(node, "chat-window-origin", node === preview);
    }
    expect(disposed).toEqual([]);
    scrim.isConnected = true;
    page.pass();
    page.frame();
    expect(disposed).toEqual(["bubble", "preview", "layer"]);
    release(scrim, "chat-window-origin", true);
    expect(page.renders).toHaveLength(0);
  });

  it("预载聊天换代后清理整页其它节点，已排队的消息行不重复释放，仍连接的节点不动", () => {
    const page = pageDocument();
    const disposed: string[] = [];
    const header = element("header", "TEXT");
    const row = element("row", "VIEW", [element("body", "TEXT")]);
    const editor = element("editor", "VIEW");
    const root = element("chat", "VIEW", [header, row, editor]);
    root.page = row.page = page.page;
    disposable([root, header, row, row.children[0], editor], disposed);
    let current = row;
    const unmount: Task[] = [];
    const api = loadUtsClass("utils/harmonyDomRelease.uts", "({ useReleaseDetachedDom, useReleaseUnmountedDom })", {
      getCurrentInstance: () => ({ proxy: { $el: current } }),
      onMounted: (hook: Task) => hook(), onUpdated: () => {},
      onUnmounted: (hook: Task) => unmount.push(hook),
    }, "APP-HARMONY");
    api.useReleaseDetachedDom("chat-window-origin");
    current = root;
    api.useReleaseUnmountedDom("chat-window-origin", () => true);
    detach(root);
    unmount.forEach(fn => fn());
    expect(disposed).toEqual([]);
    editor.isConnected = true;
    page.pass();
    page.frame();
    expect(disposed).toEqual(["body", "row", "header", "chat"]);
  });

  it("binds the releaser to the component lifecycle", () => {
    const { hooks, use } = loadHarmony((): FakeNode | null => null);
    use();
    expect(Object.keys(hooks).sort()).toEqual(["mounted", "unmounted", "updated"]);
  });

  it("releases nodes that left on a re-render once the page has rendered them out", async () => {
    const row = chatRow();
    const picture = row.children[2];
    const page = pageDocument();
    row.page = page.page;
    const disposed: string[] = [];
    disposable([row, ...row.children, row.children[1].children[0]], disposed);
    const harmony = loadHarmony((): FakeNode => row);
    harmony.use();

    harmony.hooks.mounted();
    remove(picture);
    harmony.hooks.updated();
    // 页面还没渲染完：不动
    await nextTask();
    expect(disposed).toEqual([]);
    page.frame();
    expect(disposed).toEqual([]);
    page.frame();
    expect(disposed).toEqual(["picture"]);
  });

  it("releases the subtree after unmount once the page has rendered the removal", async () => {
    const row = chatRow();
    const page = pageDocument();
    row.page = page.page;
    const disposed: string[] = [];
    disposable([row, ...row.children, row.children[1].children[0]], disposed);
    const harmony = loadHarmony((): FakeNode => row);
    harmony.use();
    harmony.hooks.mounted();

    unmount(row);
    harmony.hooks.unmounted();
    expect(page.renders).toHaveLength(1);
    // 不能走计时器：运行时可能还没把这次移除排版完
    await nextTask();
    expect(disposed).toEqual([]);
    page.frame();
    expect(disposed).toEqual([]);
    page.frame();
    expect(disposed).toEqual(["avatar", "name", "bubble", "picture", "row"]);
  });

  it("keeps waiting while the runtime still has a render pass queued at the first frame end", () => {
    // 这一帧结束时运行时还排着一轮渲染（别的节点刚挂上来，原生挂载到下一轮才执行）。
    // 在这里释放，那个挂载稍后执行时会碰到已释放的节点。
    const row = chatRow();
    const page = pageDocument();
    row.page = page.page;
    const events: string[] = [];
    disposable([row, ...row.children, row.children[1].children[0]], events);
    page.mounts.push((): void => {
      events.push("mount of a node that is still in the page");
    });
    const harmony = loadHarmony((): FakeNode => row);
    harmony.use();
    harmony.hooks.mounted();

    unmount(row);
    harmony.hooks.unmounted();
    page.frame();
    expect(events).toEqual([]);
    page.pass();
    expect(events).toEqual(["mount of a node that is still in the page"]);
    page.frame();
    expect(events.slice(1)).toEqual(["avatar", "name", "bubble", "picture", "row"]);
  });

  it("releases right away when the page has nothing left to render", () => {
    const row = chatRow();
    // 文档没有待渲染的内容时 waitNativeRender 同步回调
    row.page = { document: { waitNativeRender: (task: Task): void => task() } };
    const disposed: string[] = [];
    disposable([row, ...row.children, row.children[1].children[0]], disposed);
    const harmony = loadHarmony((): FakeNode => row);
    harmony.use();
    harmony.hooks.mounted();

    unmount(row);
    harmony.hooks.unmounted();
    expect(disposed).toEqual(["avatar", "name", "bubble", "picture", "row"]);
  });

  it("falls back to the next task without a page document", async () => {
    const row = chatRow();
    const disposed: string[] = [];
    disposable([row, ...row.children, row.children[1].children[0]], disposed);
    const harmony = loadHarmony((): FakeNode => row);
    harmony.use();
    harmony.hooks.mounted();

    unmount(row);
    harmony.hooks.unmounted();
    expect(disposed).toEqual([]);
    await nextTask();
    expect(disposed).toEqual(["avatar", "name", "bubble", "picture", "row"]);
  });

  it("falls back to the next task when the page document cannot take the task", async () => {
    const row = chatRow();
    const disposed: string[] = [];
    disposable([row, ...row.children, row.children[1].children[0]], disposed);
    row.page = {
      document: {
        waitNativeRender: (): void => {
          throw new Error("page already closed");
        },
      },
    };
    const harmony = loadHarmony((): FakeNode => row);
    harmony.use();
    harmony.hooks.mounted();

    unmount(row);
    harmony.hooks.unmounted();
    expect(disposed).toEqual([]);
    await nextTask();
    expect(disposed).toEqual(["avatar", "name", "bubble", "picture", "row"]);
  });

  it("disposes through the runtime element and submits one follow-up render update for the released images", async () => {
    const row = chatRow();
    const page = pageDocument();
    row.page = page.page;
    const events: string[] = [];
    const renderUpdates: number[] = [];
    page.page.document.getElementById = (id: string): unknown => {
      expect(id).toBe("chat-window-origin");
      return {
        isConnected: true,
        frameNode: {
          getOpacity: (): number => 1,
          commonAttribute: { opacity: (value: number): void => { renderUpdates.push(value); } },
        },
      };
    };
    for (const node of [row, ...row.children, row.children[1].children[0]]) {
      node.page = page.page;
      node.layoutNode = { setMeasureFunction: (): void => events.push("measure:" + (node.name ?? node.tagName)) };
      node.dispose = (): void => {
        node.page = undefined;
        events.push("dispose:" + (node.name ?? node.tagName));
      };
    }
    const harmony = loadHarmony((): FakeNode => row);
    harmony.use();
    harmony.hooks.mounted();

    unmount(row);
    harmony.hooks.unmounted();
    page.frame();
    expect(events).toEqual([]);
    page.frame();
    expect(events).toEqual([
      "measure:avatar",
      "dispose:avatar",
      "measure:name",
      "dispose:name",
      "dispose:bubble",
      "measure:picture",
      "dispose:picture",
      "dispose:row",
    ]);
    expect(renderUpdates).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(renderUpdates).toEqual([0]);
  });

  it("batches nested observers of a detached row on the same page and disposes the avatar once", () => {
    const page = pageDocument();
    const avatar = element("avatar", "IMAGE");
    const row = element("row", "VIEW", [avatar]);
    avatar.page = page.page;
    row.page = page.page;
    const disposed: string[] = [];
    disposable([avatar, row], disposed);
    detach(row);
    const enqueue = loadUtsClass("utils/harmonyDomRelease.uts", "enqueueNativeRelease", {}, "APP-HARMONY");
    enqueue(avatar, "im-conv-window-origin", [avatar]);
    enqueue(row, "im-conv-window-origin", [avatar, row]);

    expect(page.renders).toHaveLength(1);
    page.frame();
    expect(disposed).toEqual([]);
    page.frame();
    expect(disposed).toEqual(["avatar", "row"]);
  });

  it("is inert without a component instance", () => {
    const use = loadUtsClass(
      "utils/harmonyDomRelease.uts",
      "useReleaseDetachedDom",
      {
        getCurrentInstance: (): null => null,
        onMounted: (): void => {
          throw new Error("must not register hooks");
        },
        onUpdated: (): void => {
          throw new Error("must not register hooks");
        },
        onUnmounted: (): void => {
          throw new Error("must not register hooks");
        },
      },
      "APP-HARMONY",
    );
    expect(use()).toBeUndefined();
  });
});
