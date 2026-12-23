import { afterEach, describe, expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";
import { apiResCode, apiResData } from "@/utils/apiResponse.uts";
import {
  collectCreditDeductionInsufficientErrorKeys,
  hasCreditDeductionInsufficientError,
  lastMessageIndicatesCreditExhausted,
  readCreditSummaryTotalCredit,
  readLastMessageIdentityKey,
} from "@/subpackages/utils/creditInsufficient.uts";

const ref = <T>(value: T) => ({ value });
let appInBackground = false;
const appForegroundRevision = ref(0);

// vue 只在 uni 运行时提供，纯 node 单测里用最小桩加载 hook 模块。
const {
  CreditInsufficientNoticeController,
  CreditInsufficientNoticeOptions,
  useCreditInsufficientNotice,
}: any = loadUtsClass(
  "subpackages/pages/chat-conversation-component/hooks/useCreditInsufficientNotice.uts",
  "({ CreditInsufficientNoticeController, CreditInsufficientNoticeOptions, useCreditInsufficientNotice })",
  {
    ref,
    watch: () => () => {},
    isAppInBackground: () => appInBackground,
    appForegroundRevision,
    SUCCESS_CODE: "0000",
    apiResCode,
    apiResData,
    apiGetCreditSummary: vi.fn(),
    collectCreditDeductionInsufficientErrorKeys,
    lastMessageIndicatesCreditExhausted,
    readCreditSummaryTotalCredit,
    readLastMessageIdentityKey,
  },
  "H5",
);

const controllers: CreditInsufficientNoticeController[] = [];

function trackSuccess(totalCredit: number) {
  return vi.fn(async (_options?: unknown) => ({
    code: "0000",
    data: { totalCredit },
  }));
}

function createOptions(
  fetchCreditSummary: (() => Promise<any>) | null = trackSuccess(0),
) {
  const options = new CreditInsufficientNoticeOptions();
  options.messageList = ref<any[]>([]);
  options.conversationId = ref<number | null>(1);
  options.enableSubscription = ref<number>(1);
  options.historyExhaustedKeyword = "积分已用完";
  options.historyInsufficientKeyword = "积分不足";
  options.fetchCreditSummary = fetchCreditSummary;
  return options;
}

function createController(options: CreditInsufficientNoticeOptions) {
  const controller = new CreditInsufficientNoticeController(options);
  controllers.push(controller);
  return controller;
}

async function flushAll() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

afterEach(() => {
  while (controllers.length > 0) {
    controllers.pop()?.dispose();
  }
  appInBackground = false;
  appForegroundRevision.value = 0;
  vi.useRealTimers();
});

describe("积分不足判定工具", () => {
  it("识别 finalResult 的 errorReason / 错误码 / 本地化文案", () => {
    expect(
      hasCreditDeductionInsufficientError(
        [{ finalResult: { errorReason: " CREDIT_INSUFFICIENT " } }],
        "积分不足",
      ),
    ).toBe(true);
    expect(
      hasCreditDeductionInsufficientError(
        [{ finalResult: { error: "NW_CREDIT_INSUFFICIENT: balance=0" } }],
        "积分不足",
      ),
    ).toBe(true);
    expect(
      hasCreditDeductionInsufficientError(
        [{ finalResult: { error: "积分不足，请充值后重试" } }],
        "积分不足",
      ),
    ).toBe(true);
    expect(
      hasCreditDeductionInsufficientError(
        [{ finalResult: { errorReason: "OTHER", error: "server error" } }],
        "积分不足",
      ),
    ).toBe(false);
    expect(hasCreditDeductionInsufficientError([], "积分不足")).toBe(false);
  });

  it("历史积分不足只看最后一条消息", () => {
    expect(
      lastMessageIndicatesCreditExhausted(
        [{ text: "积分已用完" }, { text: "好的" }],
        "积分已用完",
        "积分不足",
      ),
    ).toBe(false);
    expect(
      lastMessageIndicatesCreditExhausted(
        [{ text: "旧消息" }, { text: "抱歉，积分已用完" }],
        "积分已用完",
        "积分不足",
      ),
    ).toBe(true);
    expect(
      lastMessageIndicatesCreditExhausted(
        [{ text: "当前积分不足" }],
        "积分已用完",
        "积分不足",
      ),
    ).toBe(true);
  });

  it("安全读取积分总览 totalCredit", () => {
    expect(readCreditSummaryTotalCredit({ totalCredit: 12 })).toBe(12);
    expect(readCreditSummaryTotalCredit({ totalCredit: "0" })).toBe(0);
    expect(readCreditSummaryTotalCredit({})).toBeNull();
    expect(readCreditSummaryTotalCredit(null)).toBeNull();
    expect(readCreditSummaryTotalCredit({ totalCredit: "abc" })).toBeNull();
  });
});

describe("积分不足提示状态", () => {
  it("条件 A 默认展示，余额查询为正时收起", async () => {
    const fetchSummary = trackSuccess(100);
    const options = createOptions(fetchSummary);
    options.messageList.value = [
      { finalResult: { errorReason: "CREDIT_INSUFFICIENT" } },
    ];
    const controller = createController(options);
    controller.evaluateNow();
    expect(controller.visible.value).toBe(true);
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(controller.visible.value).toBe(false);
  });

  it("条件 A 余额查询失败时仍展示", async () => {
    const fetchSummary = vi.fn(async () => {
      throw new Error("network");
    });
    const options = createOptions(fetchSummary);
    options.messageList.value = [
      { finalResult: { error: "NW_CREDIT_INSUFFICIENT" } },
    ];
    const controller = createController(options);
    controller.evaluateNow();
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(controller.visible.value).toBe(true);
  });

  it("条件 B 需最后一条命中且总览查询成功 totalCredit <= 0", async () => {
    const fetchSummary = trackSuccess(0);
    const options = createOptions(fetchSummary);
    options.messageList.value = [{ text: "抱歉，积分已用完" }];
    const controller = createController(options);
    controller.evaluateNow();
    expect(controller.visible.value).toBe(false);
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(controller.visible.value).toBe(true);
  });

  it("条件 B 总览为正或查询失败时不展示", async () => {
    for (const fetchSummary of [
      trackSuccess(20),
      vi.fn(async () => {
        throw new Error("network");
      }),
    ]) {
      const options = createOptions(fetchSummary);
      options.messageList.value = [{ text: "积分不足" }];
      const controller = createController(options);
      controller.evaluateNow();
      await flushAll();
      expect(controller.visible.value).toBe(false);
    }
  });

  it("仅更早消息命中条件 B 时不展示也不查询总览", () => {
    const fetchSummary = trackSuccess(0);
    const options = createOptions(fetchSummary);
    options.messageList.value = [{ text: "积分不足" }, { text: "好的" }];
    const controller = createController(options);
    controller.evaluateNow();
    expect(fetchSummary).not.toHaveBeenCalled();
    expect(controller.visible.value).toBe(false);
  });

  it("未开启订阅时完全不提示、不查询", () => {
    const fetchSummary = trackSuccess(0);
    const options = createOptions(fetchSummary);
    options.enableSubscription.value = 0;
    options.messageList.value = [
      { finalResult: { errorReason: "CREDIT_INSUFFICIENT" } },
    ];
    const controller = createController(options);
    controller.evaluateNow();
    expect(fetchSummary).not.toHaveBeenCalled();
    expect(controller.visible.value).toBe(false);
  });

  it("关闭只作用于当前一轮，条件消失后下一轮重新提示", async () => {
    const options = createOptions(trackSuccess(0));
    options.messageList.value = [{ text: "积分不足" }];
    const controller = createController(options);
    controller.evaluateNow();
    await flushAll();
    expect(controller.visible.value).toBe(true);

    controller.dismiss();
    expect(controller.visible.value).toBe(false);
    controller.evaluateNow();
    expect(controller.visible.value).toBe(false);

    options.messageList.value = [{ text: "好的" }];
    controller.evaluateNow();
    expect(controller.visible.value).toBe(false);

    options.messageList.value = [{ text: "积分不足" }];
    controller.evaluateNow();
    await flushAll();
    expect(controller.visible.value).toBe(true);
  });

  it("关闭后同一旧错误保持隐藏，新增积分不足错误才重新提示", () => {
    const options = createOptions(trackSuccess(0));
    const firstError = {
      id: 1,
      finalResult: { errorReason: "CREDIT_INSUFFICIENT" },
    };
    options.messageList.value = [firstError];
    const controller = createController(options);
    controller.evaluateNow();
    expect(controller.visible.value).toBe(true);
    controller.dismiss();
    expect(controller.visible.value).toBe(false);

    // 继续发送但新消息未命中：旧错误仍存在，不重新弹出
    options.messageList.value = [
      firstError,
      { id: 2, text: "继续" },
      { id: 3, text: "正常回复" },
    ];
    controller.evaluateNow();
    expect(controller.visible.value).toBe(false);

    // 新消息再次积分不足：开启新一轮提示
    options.messageList.value = [
      firstError,
      { id: 2, text: "继续" },
      { id: 3, finalResult: { errorReason: "CREDIT_INSUFFICIENT" } },
    ];
    controller.evaluateNow();
    expect(controller.visible.value).toBe(true);
  });

  it("条件 B 关闭后同一末条消息流式更新不重弹，新末条消息命中才重弹", async () => {
    const options = createOptions(trackSuccess(0));
    options.messageList.value = [{ id: 5, text: "积分不足" }];
    const controller = createController(options);
    controller.evaluateNow();
    await flushAll();
    expect(controller.visible.value).toBe(true);
    controller.dismiss();

    // 同一条消息正文更新（同一 id）不算新证据
    options.messageList.value = [{ id: 5, text: "抱歉，积分已用完" }];
    controller.evaluateNow();
    expect(controller.visible.value).toBe(false);

    options.messageList.value = [
      { id: 5, text: "抱歉，积分已用完" },
      { id: 6, text: "再次尝试" },
      { id: 7, text: "当前积分不足" },
    ];
    controller.evaluateNow();
    expect(controller.visible.value).toBe(true);
  });

  it("切换会话重置关闭状态并重新判定", async () => {
    vi.useFakeTimers();
    const options = createOptions(trackSuccess(0));
    options.messageList.value = [{ text: "积分不足" }];
    const controller = createController(options);
    controller.evaluateNow();
    await flushAll();
    expect(controller.visible.value).toBe(true);
    controller.dismiss();
    expect(controller.visible.value).toBe(false);

    options.conversationId.value = 2;
    controller.handleConversationChange();
    expect(controller.visible.value).toBe(false);
    await vi.advanceTimersByTimeAsync(250);
    await flushAll();
    expect(controller.visible.value).toBe(true);
  });

  it("轮询仅在页面前台时运行，余额归零后可重新展示", async () => {
    vi.useFakeTimers();
    const fetchSummary = vi
      .fn()
      .mockResolvedValueOnce({ code: "0000", data: { totalCredit: 100 } })
      .mockResolvedValueOnce({ code: "0000", data: { totalCredit: 0 } });
    const options = createOptions(fetchSummary);
    options.messageList.value = [
      { finalResult: { errorReason: "CREDIT_INSUFFICIENT" } },
    ];
    const controller = createController(options);
    controller.evaluateNow();
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(controller.visible.value).toBe(false);

    await vi.advanceTimersByTimeAsync(60000);
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(2);
    expect(controller.visible.value).toBe(true);

    controller.handlePageHide();
    await vi.advanceTimersByTimeAsync(120000);
    expect(fetchSummary).toHaveBeenCalledTimes(2);
  });

  it("回到前台立即刷新总览", async () => {
    const fetchSummary = trackSuccess(100);
    const options = createOptions(fetchSummary);
    options.messageList.value = [
      { finalResult: { errorReason: "CREDIT_INSUFFICIENT" } },
    ];
    const controller = createController(options);
    controller.evaluateNow();
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(1);

    controller.handlePageHide();
    controller.handlePageShow();
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(2);
  });

  it("App 退后台跳过总览请求，回前台立即刷新并恢复轮询", async () => {
    vi.useFakeTimers();
    const fetchSummary = trackSuccess(0);
    const options = createOptions(fetchSummary);
    options.messageList.value = [
      { finalResult: { errorReason: "CREDIT_INSUFFICIENT" } },
    ];
    const controller = createController(options);
    controller.evaluateNow();
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(1);

    appInBackground = true;
    await vi.advanceTimersByTimeAsync(120000);
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(1);

    appInBackground = false;
    controller.handleAppForeground();
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(60000);
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(3);
  });

  it("增购成功后刷新总览并收起提示", async () => {
    vi.useFakeTimers();
    const fetchSummary = vi
      .fn()
      .mockResolvedValueOnce({ code: "0000", data: { totalCredit: 0 } })
      .mockResolvedValueOnce({ code: "0000", data: { totalCredit: 50 } });
    const options = createOptions(fetchSummary);
    options.messageList.value = [
      { id: 1, finalResult: { errorReason: "CREDIT_INSUFFICIENT" } },
    ];
    const controller = createController(options);
    controller.evaluateNow();
    await flushAll();
    expect(controller.visible.value).toBe(true);

    controller.handlePurchaseSuccess();
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(2);
    expect(controller.visible.value).toBe(false);

    // 余额恢复后停止轮询
    await vi.advanceTimersByTimeAsync(180000);
    expect(fetchSummary).toHaveBeenCalledTimes(2);
  });

  it("购后停止轮询时出现新的积分不足错误会恢复查询", async () => {
    vi.useFakeTimers();
    const fetchSummary = vi
      .fn()
      .mockResolvedValueOnce({ code: "0000", data: { totalCredit: 0 } })
      .mockResolvedValueOnce({ code: "0000", data: { totalCredit: 50 } })
      .mockResolvedValueOnce({ code: "0000", data: { totalCredit: 0 } });
    const options = createOptions(fetchSummary);
    const firstError = {
      id: 1,
      finalResult: { errorReason: "CREDIT_INSUFFICIENT" },
    };
    options.messageList.value = [firstError];
    const controller = createController(options);
    controller.evaluateNow();
    await flushAll();
    controller.handlePurchaseSuccess();
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(2);

    options.messageList.value = [
      firstError,
      { id: 2, text: "继续" },
      { id: 3, finalResult: { errorReason: "CREDIT_INSUFFICIENT" } },
    ];
    controller.evaluateNow();
    expect(fetchSummary).toHaveBeenCalledTimes(3);
    await flushAll();
    expect(controller.visible.value).toBe(true);

    await vi.advanceTimersByTimeAsync(60000);
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(4);
  });

  it("hook 创建后立即判定当前消息", async () => {
    const fetchSummary = trackSuccess(100);
    const options = createOptions(fetchSummary);
    options.messageList.value = [
      { finalResult: { errorReason: "CREDIT_INSUFFICIENT" } },
    ];
    const controller = useCreditInsufficientNotice(options);
    controllers.push(controller);
    expect(controller.visible.value).toBe(true);
    await flushAll();
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(controller.visible.value).toBe(false);
  });
});
