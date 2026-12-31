import { loadUtsClass } from "./runtimeHarness";
import { HarmonyEntryJump } from "@/pages/message/components/chat-view-runtime/chat-entry-jump.uts";
import { ImRowOffsets, ImRowSlots, ImRowWindow } from "@/utils/im/rowWindow.uts";
import { videoBoxHeight } from "@/pages/message/components/chat-view-model/video-layout.uts";
import { parseImAmapLinks } from "@/utils/im/imLocationCard.uts";
import { estimateChatTextHeight } from "@/pages/message/components/chat-view-model/message-rich-text.uts";
import { chatBubbleMaxWidth, bubbleContentWidth, pictureContentHeight } from "@/pages/message/components/chat-view-model/picture-layout.uts";

export const chatOrder = loadUtsClass("pages/message/components/chat-view-model/message-record.uts",
  "({ msgRowPosKey, compareChatRows, chatInsertIndex, chatSortTime, anchorLaterSends, removeConfirmedPlaceholder, carrySentVideoPreview })", {});

export const chatTimelineImports = {
  ...chatOrder,
  isWorkCommercialBlockedSync: () => false,
  resolveRepoRequestOrigin: () => "https://example.test",
  parseImRepoDocLinks: () => [],
  ...loadUtsClass("utils/im/imChatCache.uts", "({ CHAT_ENTRY_PAGE_SIZE })", {}),
  chatDeleteVersion: () => 0,
  getCachedChatHasMore: () => null,
  HarmonyEntryJump, ImRowOffsets, ImRowSlots, ImRowWindow,
  computed: (read: () => unknown) => ({ get value() { return read(); } }),
  ref: (value: unknown) => ({ value }),
  toRaw: (value: unknown) => value,
  uni: { getWindowInfo: () => ({ windowWidth: 360, windowHeight: 800 }), getElementById: () => null },
  ChatPerformance: class {},
  ChatHistoryGaps: loadUtsClass("pages/message/components/chat-view-runtime/chat-history-gaps.uts", "ChatHistoryGaps", {
    ref: (value: unknown) => ({ value }),
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    ...chatOrder,
    readString: (record, key) => String(record[key] ?? ""),
    readNumber: (record, key, fallback) => Number(record[key] ?? fallback),
    readBool: (record, key) => record[key] === true,
  }),
  ChatHistoryCache: class {
    restoreEnteringRows() {}
    update() {}
    reset() {}
    rememberRecords() {}
    forgetRecord() {}
  },
  chatForegroundPressure: { value: false },
  chatBubbleMaxWidth, pictureContentHeight, bubbleContentWidth, estimateChatTextHeight, parseImAmapLinks,
  videoBoxHeight,
  noteLocalMediaScroll: () => {},
  peekLocalVideoAspect: () => 0,
  isFileCardAtt: (name: string, _url: string) => name.length > 0,
  // IM sync 水位线（真实实现在 utils/im/imSeqWatermarks.uts，页面合并后推进）
  noteImLocalSeq: () => {},
  createImWorkSampler: () => () => {},
  // 进页记录默认关闭，缓存默认算内存命中；安卓原生贴底默认不可用，走原有的「挂锚点 + 探测」。
  recordDiagnosticMeasurements: () => {},
  canRecordLocalDiagnosticLogs: () => false,
  cachedChatRecordsFromDisk: () => false,
  pinChatBottomBeforeDraw: () => null,
};
