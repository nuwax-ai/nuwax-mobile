import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function clientFixture(options: {
  storageToken?: unknown; embedded?: boolean; afterSeqs?: any; platform?: string;
  session?: () => string; snapshot?: () => unknown;
} = {}) {
  const callbacks: Record<string, Function> = {};
  const adapter = {
    connect: vi.fn(), close: vi.fn(), send: vi.fn(() => true), isOpen: () => true,
    onOpen: (f: Function) => callbacks.open = f,
    onClose: (f: Function) => callbacks.close = f,
    onError: (f: Function) => callbacks.error = f,
    onMessage: (f: Function) => callbacks.message = f,
  };
  const emit = vi.fn();
  const sync = vi.fn(async () => ({ data: { messages: [], conversations: [] } }));
  const register = vi.fn(async () => ({ code: "0000" }));
  const storageToken = options.storageToken === undefined ? "user-a" : options.storageToken;
  const scope = {
    ACCESS_TOKEN: "token", trackDiagnostic: vi.fn(),
    uni: { getStorageSync: () => storageToken, onNetworkStatusChange: (f: Function) => callbacks.network = f },
    getImSessionStamp: options.session ?? (() => "session-a"),
    getApiBaseUrl: () => "https://example.test", isAppWebViewEmbedded: () => options.embedded !== false,
    applyBearerAuthorization: () => {}, createImWsSocketAdapter: () => adapter,
    getImDeviceId: () => "device", apiImSync: sync, apiResData: (r: any) => r.data,
    // 本地水位线（真实实现见 utils/im/imSeqWatermarks.uts）
    imLocalSeqSnapshot: options.snapshot ?? (() => options.afterSeqs ?? null),
    apiResCode: () => "0000", SUCCESS_CODE: "0000",
    dispatchImEnvelope: () => {},
    eventBus: { emit }, IM_EVENT: { ConnectionState: "state", MessagesSynced: "batch" },
    IM_WS_PATH: "/ws", IM_DEFAULT_HEARTBEAT_INTERVAL_SEC: 30,
    IM_OP: { CONNECT: 1000, CONNECT_ACK: 1001, CONNECT_REJECT: 1002, PING: 2000, PONG: 2001 },
    IM_PROTOCOL_VERSION: 1, ImEnvelope: class {}, ApiImSyncParams: class {}, ApiImSyncCursor: class {},
    imSafeJsonParse: JSON.parse, imParseEnvelope: (o: any) => o,
    imStringifyEnvelope: JSON.stringify, imClampHeartbeatInterval: () => 30,
    newImReqId: () => "req", imFormatId: String, isRetryableRejectCode: loadUtsClass("utils/im/imProtocol.uts", "isRetryableRejectCode", {}),
    // imWsClient 加载即注册踢登录附加动作（App 段），连接恢复用例不触发它
    setAuthKickSideEffect: vi.fn(),
    // 握手 CONNECT 帧和 CONNECT_ACK 后的设备注册要用到
    imDevicePlatform: () => "android", getImPushCid: () => "push-cid",
    apiImDeviceRegister: register, apiResMessage: () => "",
  };
  const Client = loadUtsClass("utils/im/imWsClient.uts", "ImWsClientImpl", { ...scope, console: { warn: vi.fn() } }, options.platform);
  return { client: new Client(), callbacks, adapter, sync, emit, register };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
describe("IM connection recovery", () => {
  it.each(["", "must-not-be-used"])("uses only same-origin cookie auth in browser H5 with stored token %j", storageToken => {
    const f = clientFixture({ storageToken, embedded: false });
    f.client.start();
    expect(f.adapter.connect).toHaveBeenCalledTimes(1);
    expect((f.adapter.connect.mock.calls[0] as any)[0]).toBe("wss://example.test/ws");
    f.callbacks.open();
    expect(f.adapter.send).toHaveBeenCalledWith(expect.stringContaining('"token":""'));
  });

  it("registers the device with the push cid once CONNECT_ACK arrives", async () => {
    const f = clientFixture();
    f.client.start(); f.callbacks.open();
    expect(f.register).not.toHaveBeenCalled();
    f.callbacks.message(JSON.stringify({ op: 1001, body: {} }));
    await vi.advanceTimersByTimeAsync(1);
    expect(f.register).toHaveBeenCalledExactlyOnceWith("push-cid");
  });
});

describe("native SocketTask errors", () => {
  it("reports asynchronous send failure once, releases task and ignores late callbacks", () => {
    const handlers: Record<string, Function> = {};
    const task = {
      close: vi.fn(), send: vi.fn((o: any) => handlers.sendFail = o.fail),
      onOpen: (f: Function) => handlers.open = f, onClose: (f: Function) => handlers.close = f,
      onMessage: (f: Function) => handlers.message = f, onError: (f: Function) => handlers.error = f,
    };
    const Adapter = loadUtsClass("utils/im/imWsSocketAdapter.uts", "UniSocketTaskAdapter", {
      uni: { connectSocket: () => task }, IM_WS_SUBPROTOCOL: "im-v1",
    });
    const adapter = new Adapter(); const error = vi.fn(); const close = vi.fn();
    adapter.onError(error); adapter.onClose(close); adapter.connect("wss://test", {});
    expect(adapter.isOpen()).toBe(false); handlers.open();
    expect(adapter.isOpen()).toBe(true); adapter.send("ping");
    handlers.sendFail({ errMsg: "offline" }); handlers.close({ code: 1006 }); handlers.error({ errMsg: "late" });
    expect(error).toHaveBeenCalledTimes(1); expect(close).not.toHaveBeenCalled();
    expect(task.close).toHaveBeenCalledTimes(1); expect(adapter.isOpen()).toBe(false);
  });
});

describe("IM sync cursor and generation", () => {
  it("follows cursors sequentially and stops a nonadvancing cursor", async () => {
    const f = clientFixture();
    f.sync.mockResolvedValue({ data: { messages: [], conversations: [], hasMore: true, nextCursor: { convId: "987654321098765432", afterSeq: 100 } } } as any);
    f.client.start(); f.callbacks.open();
    f.callbacks.message(JSON.stringify({ op: 1001, body: {} }));
    await vi.advanceTimersByTimeAsync(1);
    expect(f.sync).toHaveBeenCalledTimes(2);
    expect((f.sync.mock.calls[1] as any)[0].cursor.convId).toBe("987654321098765432");
    await vi.advanceTimersByTimeAsync(100);
    expect(f.sync).toHaveBeenCalledTimes(2);
  });
  it("sends the local seq watermark so the server returns messages missed while offline", async () => {
    const f = clientFixture({ afterSeqs: { "987654321098765432": 42 } });
    f.sync.mockResolvedValue({ data: { messages: [{ msgId: "43", convId: "987654321098765432", seq: 43 }], conversations: [] } } as any);
    f.client.start(); f.callbacks.open();
    f.callbacks.message(JSON.stringify({ op: 1001, body: {} }));
    await vi.advanceTimersByTimeAsync(1);
    expect(f.sync).toHaveBeenCalledTimes(1);
    expect((f.sync.mock.calls[0] as any)[0].afterSeqs).toEqual({ "987654321098765432": 42 });
    expect(f.emit.mock.calls.filter(c => c[0] === "batch")[0][1].records).toHaveLength(1);
  });

  it("drops a sync response after hiding and starts only one replacement on return", async () => {
    const f = clientFixture();
    let finish: (r: any) => void = () => {};
    f.sync.mockImplementationOnce(() => new Promise(resolve => finish = resolve));
    f.client.start(); f.callbacks.open();
    f.callbacks.message(JSON.stringify({ op: 1001, body: {} }));
    f.client.pauseKeepalive(); f.client.resumeKeepaliveAndReconnect(); f.callbacks.open();
    f.callbacks.message(JSON.stringify({ op: 1001, body: {} }));
    expect(f.sync).toHaveBeenCalledTimes(1);
    finish({ data: { messages: [{ msgId: "stale" }] } });
    await vi.advanceTimersByTimeAsync(1);
    expect(f.sync).toHaveBeenCalledTimes(2);
    const batches = f.emit.mock.calls.filter(c => c[0] === "batch");
    expect(batches).toHaveLength(1);
    expect(batches[0][1].records).toEqual([]);
  });
});

describe.each(["APP-ANDROID", "APP-IOS", "APP-HARMONY"])("%s 消息补拉与重连", platform => {
  it("换号和换站后只上报新会话持有的序号，旧页面迟到不能覆盖它", async () => {
    let identity = "account-a";
    const session = loadUtsClass("utils/im/imSessionScope.uts", "({ getImSessionStamp, invalidateImSession })", {
      getAuthSessionIdentity: () => identity, clearNativePushSession: vi.fn(), eventBus: { emit: vi.fn() },
    }, platform);
    const { noteImLocalSeq: note, imLocalSeqSnapshot: snapshot } = loadUtsClass(
      "utils/im/imSeqWatermarks.uts", "({ noteImLocalSeq, imLocalSeqSnapshot })",
      { getImSessionStamp: session.getImSessionStamp, UTSJSONObject: class { static keys = Object.keys; } }, platform,
    );
    const a = session.getImSessionStamp();
    note("34567", 800, a);
    note("98765", 15, a);
    const oldRequest = snapshot();
    session.invalidateImSession(true);
    identity = "account-b";
    const b = session.getImSessionStamp();
    note("34567", 12, b);
    note("34567", 900, a);
    note("34567", 10, b);
    const f = clientFixture({ platform, session: session.getImSessionStamp, snapshot });
    f.client.start();
    f.callbacks.open();
    f.callbacks.message(JSON.stringify({ op: 1001, body: {} }));
    await vi.advanceTimersByTimeAsync(1);
    expect(f.sync).toHaveBeenCalledWith(expect.objectContaining({ afterSeqs: { "34567": 12 } }));
    expect(oldRequest).toEqual({ "34567": 800, "98765": 15 });
    // 换站时即使持久化身份尚未变化，epoch 也已经失效。
    session.invalidateImSession();
    note("34567", 20, b);
    expect(snapshot()).toBeNull();
  });

  function exhaustRetries() {
    const f = clientFixture({ platform, afterSeqs: { "34567": 12 } });
    f.client.start();
    for (let i = 0; i < 30; i++) {
      f.callbacks.close(1006, "temporary");
      vi.advanceTimersToNextTimer();
    }
    expect(f.adapter.connect).toHaveBeenCalledTimes(31);
    f.callbacks.error("still unavailable");
    return f;
  }

  it("持续联网时低频重连，成功握手后只补拉一次并恢复普通退避", async () => {
    const f = exhaustRetries();
    const failedAt = Date.now();
    vi.advanceTimersByTime(59999);
    expect(f.adapter.connect).toHaveBeenCalledTimes(31);
    vi.advanceTimersToNextTimer();
    expect(Date.now() - failedAt).toBeLessThanOrEqual(90000);
    expect(f.adapter.connect).toHaveBeenCalledTimes(32);
    f.callbacks.open();
    f.callbacks.message(JSON.stringify({ op: 1002, body: { code: "IM_10503" } }));
    vi.advanceTimersToNextTimer();
    expect(f.adapter.connect).toHaveBeenCalledTimes(33);
    f.callbacks.open();
    f.callbacks.message(JSON.stringify({ op: 1001, body: {} }));
    await vi.advanceTimersByTimeAsync(1);
    expect(f.sync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ afterSeqs: { "34567": 12 } }));
    f.callbacks.close(1006, "again");
    vi.advanceTimersByTime(1000);
    expect(f.adapter.connect).toHaveBeenCalledTimes(34);
  });

  it("后台和断网暂停探测，恢复事件合并为一次连接，登出取消余下重试", () => {
    const f = exhaustRetries();
    f.client.pauseKeepalive();
    vi.advanceTimersByTime(180000);
    expect(f.adapter.connect).toHaveBeenCalledTimes(31);
    f.callbacks.network({ isConnected: false });
    f.client.resumeKeepaliveAndReconnect();
    vi.advanceTimersByTime(180000);
    expect(f.adapter.connect).toHaveBeenCalledTimes(31);
    f.callbacks.network({ isConnected: true });
    f.client.resumeKeepaliveAndReconnect();
    f.callbacks.close(1006, "offline");
    f.client.stop();
    vi.advanceTimersByTime(180000);
    expect(f.adapter.connect).toHaveBeenCalledTimes(32);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("不可重试的鉴权拒绝后，关闭回调不会再拉起连接", () => {
    const f = clientFixture({ platform });
    f.client.start();
    f.callbacks.open();
    f.callbacks.message(JSON.stringify({ op: 1002, body: { code: "IM_10401" } }));
    f.callbacks.close(1006, "closed");
    vi.advanceTimersByTime(180000);
    expect(f.adapter.connect).toHaveBeenCalledTimes(1);
  });
});
