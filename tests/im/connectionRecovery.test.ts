import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function clientFixture(options: { storageToken?: unknown; embedded?: boolean; afterSeqs?: any } = {}) {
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
    getImSessionStamp: () => "session-a",
    getApiBaseUrl: () => "https://example.test", isAppWebViewEmbedded: () => options.embedded !== false,
    applyBearerAuthorization: () => {}, createImWsSocketAdapter: () => adapter,
    getImDeviceId: () => "device", apiImSync: sync, apiResData: (r: any) => r.data,
    // 本地水位线（真实实现见 utils/im/imSeqWatermarks.uts）
    imLocalSeqSnapshot: () => (options.afterSeqs === undefined ? null : options.afterSeqs),
    apiResCode: () => "0000", SUCCESS_CODE: "0000",
    dispatchImEnvelope: () => {},
    eventBus: { emit }, IM_EVENT: { ConnectionState: "state", MessagesSynced: "batch" },
    IM_WS_PATH: "/ws", IM_DEFAULT_HEARTBEAT_INTERVAL_SEC: 30,
    IM_OP: { CONNECT: 1000, CONNECT_ACK: 1001, PING: 2000, PONG: 2001 },
    IM_PROTOCOL_VERSION: 1, ImEnvelope: class {}, ApiImSyncParams: class {}, ApiImSyncCursor: class {},
    imSafeJsonParse: JSON.parse, imParseEnvelope: (o: any) => o,
    imStringifyEnvelope: JSON.stringify, imClampHeartbeatInterval: () => 30,
    newImReqId: () => "req", imFormatId: String, isRetryableRejectCode: () => true,
    // imWsClient 加载即注册踢登录附加动作（App 段），连接恢复用例不触发它
    setAuthKickSideEffect: vi.fn(),
    // 握手 CONNECT 帧和 CONNECT_ACK 后的设备注册要用到
    imDevicePlatform: () => "android", getImPushCid: () => "push-cid",
    apiImDeviceRegister: register, apiResMessage: () => "",
  };
  const Client = loadUtsClass("utils/im/imWsClient.uts", "ImWsClientImpl", scope);
  return { client: new Client(), callbacks, adapter, sync, emit, register };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
describe("IM connection recovery", () => {
  it("uses only same-origin cookie auth in browser H5, even if storage has a token", () => {
    const f = clientFixture({ storageToken: "must-not-be-used", embedded: false });
    f.client.start();
    expect(f.adapter.connect).toHaveBeenCalledTimes(1);
    expect((f.adapter.connect.mock.calls[0] as any)[0]).toBe("wss://example.test/ws");
    f.callbacks.open();
    expect(f.adapter.send).toHaveBeenCalledWith(expect.stringContaining('"token":""'));
  });

  it("connects with the same-origin URL when the ticket cookie is HttpOnly", () => {
    const f = clientFixture({ storageToken: "", embedded: false });
    f.client.start();
    expect(f.adapter.connect).toHaveBeenCalledTimes(1);
    expect((f.adapter.connect.mock.calls[0] as any)[0]).toBe("wss://example.test/ws");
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

  it("retries a failed /sync fallback once so list refresh is not lost while badge HTTP succeeds", async () => {
    const f = clientFixture();
    f.sync.mockRejectedValueOnce(new Error("gateway 502"));
    f.client.start(); f.callbacks.open();
    f.callbacks.message(JSON.stringify({ op: 1001, body: {} }));
    await vi.advanceTimersByTimeAsync(1);
    expect(f.sync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(f.sync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600);
    expect(f.sync).toHaveBeenCalledTimes(2);
    expect(f.emit.mock.calls.filter(c => c[0] === "batch")).toHaveLength(1);
  });

  it("does not loop sync retries on a persistent failure", async () => {
    const f = clientFixture();
    f.sync.mockRejectedValue(new Error("offline"));
    f.client.start(); f.callbacks.open();
    f.callbacks.message(JSON.stringify({ op: 1001, body: {} }));
    await vi.advanceTimersByTimeAsync(6000);
    expect(f.sync).toHaveBeenCalledTimes(2);
  });
});
