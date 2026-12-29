import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import { resolvePersonalWorkspacePath } from "@/types/interfaces/displayRecommend.uts";

const source = readFileSync("pages/index/index-content.uvue", "utf8");
function fragment(startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  if (start < 0 || end < 0) throw new Error(`Missing homepage fragment: ${startMarker}`);
  return source.slice(start, end + endMarker.length);
}
const code = transformSync([
  fragment("  const isAgentComputerBound = computed(", "\n  });"),
  fragment("  const effectiveHomeComputerId = computed(", "\n  });"),
  fragment("  const showWorkspaceDirBar = computed(", "\n  });"),
  fragment("  function handleWorkspaceDirSelect(", "\n  }"),
  fragment("  function openHomeWorkspaceDirMenu(", "\n  }"),
  fragment("  function handleComputerChange(", "\n  }"),
  fragment("  async function loadActiveAgentDetail(", "\n  }"),
  "({isAgentComputerBound, effectiveHomeComputerId, showWorkspaceDirBar, handleWorkspaceDirSelect, openHomeWorkspaceDirMenu, handleComputerChange, loadActiveAgentDetail});",
].join("\n"), { loader: "ts" }).code;

function setup(sandboxId: unknown = "366") {
  const ref = <T>(value: T) => ({ value });
  const context = {
    pinnedNormalProject: ref(false), pinnedProject: ref(null), disablePersonalComputer: ref(false),
    pinnedProjectConfigLoading: ref(false),
    effectiveTaskAgent: ref(true), activeAgentType: ref("TaskAgent"),
    activeAgentId: ref(7), activeRecId: ref(null),
    activeAgentDetailSequence: 0, activeAgentDetailLoading: ref(false),
    activeAgentSandboxId: ref(""), activeAllowPrivateSandbox: ref(true),
    activeAllowOtherModel: ref(true), activeAllowChooseMode: ref(1),
    activeDetailAgentType: ref("TaskAgent"), activeManualComponents: ref([]), activeGuideQuestions: ref([]),
    recommendAllowAtSkill: ref(1), recommendEnableVersionControl: ref(0),
    defaultAgentId: ref(0), defaultAgentName: ref(""), defaultAgentType: ref("ChatBot"), defaultEnableVersionControl: ref(0),
    summonedExpertId: ref(7), currentComputerId: ref("403"), currentComputerName: ref("上一台电脑"),
    workspacePath: ref("/tmp/previous-agent"), workspaceDirMenuVisible: ref(true), workspaceDirSheetVisible: ref(true),
    apiPublishedAgentInfo: vi.fn().mockResolvedValue({ code: "0000", data: { sandboxId, type: "TaskAgent", allowPrivateSandbox: 1 } }),
    apiResCode: (res: any) => res.code, apiResData: (res: any) => res.data,
    resObject: (value: unknown) => value,
    strOf: (value: unknown) => value == null ? "" : String(value),
    numFromAny: (value: unknown, fallback: number) => value == null ? fallback : Number(value),
    objectRows: (value: unknown) => Array.isArray(value) ? value : [],
    parseHomeGuideQuestions: () => [], HomeManualComponent: class {},
    resolvePersonalWorkspacePath,
    SUCCESS_CODE: "0000", t: (key: string) => key,
    computed: (getter: () => unknown) => ({ get value() { return getter(); } }),
  };
  const handlers = runInNewContext(code, context);
  return { ...context, ...handlers };
}

describe("首页私人智能体的固定电脑与目录", () => {
  it.each(["366", 366, "private-computer"])("从详情固定电脑 %s，仍允许在绑定电脑上选择目录", async (sandboxId) => {
    const page = setup(sandboxId);
    await page.loadActiveAgentDetail(7, null);
    expect(page.apiPublishedAgentInfo).toHaveBeenCalledTimes(1);
    expect(page.activeAgentSandboxId.value).toBe(String(sandboxId));
    expect(page.isAgentComputerBound.value).toBe(true);
    expect(page.effectiveHomeComputerId.value).toBe(String(sandboxId));
    expect(page.showWorkspaceDirBar.value).toBe(true);
    expect(page.workspacePath.value).toBe("");
    expect(page.workspaceDirMenuVisible.value).toBe(false);
    expect(page.workspaceDirSheetVisible.value).toBe(false);
    page.handleWorkspaceDirSelect("/tmp/private-workspace");
    page.openHomeWorkspaceDirMenu();
    page.handleComputerChange("-1", "云端电脑");
    expect(page.workspacePath.value).toBe("/tmp/private-workspace");
    expect(page.workspaceDirMenuVisible.value).toBe(true);
    expect(page.effectiveHomeComputerId.value).toBe(String(sandboxId));
    expect(page.currentComputerId.value).toBe("403");
    expect(page.currentComputerName.value).toBe("Mobile.CreateHub.selectComputer");
    expect(page.activeAgentDetailLoading.value).toBe(false);
    page.handleWorkspaceDirSelect("");
    expect(page.workspacePath.value).toBe("");
  });

  it.each(["", "-1", "0", null])("未绑定或云端哨兵 %s 仍允许自选电脑和目录", async (sandboxId) => {
    const page = setup(sandboxId);
    await page.loadActiveAgentDetail(7, null);
    expect(page.isAgentComputerBound.value).toBe(false);
    page.handleComputerChange("404", "自选电脑");
    page.handleWorkspaceDirSelect("/tmp/new-workspace");
    expect(page.currentComputerId.value).toBe("404");
    expect(page.workspacePath.value).toBe("/tmp/new-workspace");
  });

});

describe("首页默认智能体详情初始化", () => {
  const init = transformSync([
    fragment("  const defaultAgentId = ref", ";"),
    fragment("  const activeAgentId = computed(", "\n  });"),
    fragment("  const activeRecId = computed(", "\n  });"),
    fragment("  const activeAgentDetailKey = computed(", ";"),
    fragment("  function applyDefaultAgentConfig(", "\n  }"),
    fragment("  async function loadActiveAgentDetail(", "\n  }"),
    fragment("  const activeAgentType = computed(", "\n  });"),
    fragment("  const showHomeComputerSelector = computed(", "\n  });"),
    fragment("  watch(activeAgentDetailKey,", "\n\n"),
    "({applyDefaultAgentConfig, showHomeComputerSelector});",
  ].join("\n"), { loader: "ts" }).code;

  it.each([null, { defaultAgentId: 7 }])("缓存 %j 时首次加载一次，同 ID 刷新不重复，切换后加载新详情", async (cache) => {
    const context = setup("-1");
    context.activeAllowPrivateSandbox.value = false;
    let flush = () => {};
    const page = runInNewContext(init, {
      ...context, initialTenantConfig: cache, effectiveTaskAgent: { value: false },
      summonedExpertId: { value: 0 }, selectedRecommend: { value: null }, isUserAppPinned: { value: false },
      ref: (value: unknown) => ({ value }),
      watch(key: { value: string }, callback: (value: string) => void, options?: { immediate?: boolean }) {
        let last = key.value;
        if (options?.immediate) callback(last);
        flush = () => {
          if (last === key.value) return;
          last = key.value;
          callback(last);
        };
      },
    });
    for (const defaultAgentId of [7, 7, 8]) {
      page.applyDefaultAgentConfig({ defaultAgentId }, false);
      flush();
      await new Promise(resolve => setImmediate(resolve));
      expect(page.showHomeComputerSelector.value).toBe(true);
    }
    expect(context.apiPublishedAgentInfo.mock.calls).toEqual([[7, false, null], [8, false, null]]);
  });
});
