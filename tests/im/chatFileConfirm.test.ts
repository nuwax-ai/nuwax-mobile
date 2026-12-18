import { describe, expect, it, vi } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

function harness(options: { sizeAllowed?: (name: string) => boolean } = {}) {
  let chooseOpts: any = null;
  let modalOpts: any = null;
  const queueMediaRow = vi.fn();
  const uni = {
    chooseFile: vi.fn((opts: any) => { chooseOpts = opts; }),
    showModal: vi.fn((opts: any) => { modalOpts = opts; }),
    showToast: vi.fn(),
  };
  const t = (key: string) => key;
  const Attachments = loadUtsClass(
    "pages/message/components/chat-view-runtime/chat-attachments.uts",
    "ChatAttachments",
    {
      ref: (value: unknown) => ({ value }),
      computed: (read: () => unknown) => ({ get value() { return read(); } }),
      watch: () => {},
      uni,
      ChatStagedMedia: class {},
      generateUUID: () => "id",
      enforceUploadSizeLimit: (name: string) => options.sizeAllowed != null ? options.sizeAllowed(name) : true,
      t,
      tCount: t,
      tFileConfirm: (key: string, count: number, names: string) => `${key}:${count}:${names}`,
    },
    "APP-ANDROID",
  );
  const view = {
    gestures: { pageTapSwallowed: () => false },
    delivery: { queueMediaRow },
  };
  const attachments = new Attachments(view);
  return {
    attachments,
    uni,
    queueMediaRow,
    choose: () => chooseOpts,
    modal: () => modalOpts,
  };
}

describe("加号面板选择文件后的二次确认", () => {
  it("选择多个文件后先弹确认，确认前不发送；取消不发送，确认后才逐个入队", () => {
    const h = harness();
    h.attachments.handlePickFile();
    expect(h.uni.chooseFile).toHaveBeenCalledOnce();
    h.choose().success({ tempFiles: [
      { path: "/tmp/a.pdf", name: "a.pdf", size: 10 },
      { path: "/tmp/dir/b.txt", size: 20 },
      { path: "", name: "ignored.txt", size: 30 },
    ] });
    expect(h.uni.showModal).toHaveBeenCalledOnce();
    expect(h.modal().title).toBe("Mobile.Message.sendFileConfirmTitle");
    expect(h.modal().content).toBe("Mobile.Message.sendFileConfirmMulti:2:a.pdf\nb.txt");
    expect(h.queueMediaRow).not.toHaveBeenCalled();

    h.modal().success({ confirm: false });
    expect(h.queueMediaRow).not.toHaveBeenCalled();

    h.modal().success({ confirm: true });
    expect(h.queueMediaRow).toHaveBeenCalledTimes(2);
    expect(h.queueMediaRow).toHaveBeenNthCalledWith(1, "/tmp/a.pdf", "a.pdf", false);
    expect(h.queueMediaRow).toHaveBeenNthCalledWith(2, "/tmp/dir/b.txt", "b.txt", false);
  });

  it("单文件使用单文件确认文案", () => {
    const h = harness();
    h.attachments.handlePickFile();
    h.choose().success({ tempFiles: [{ path: "/tmp/report.xlsx", name: "report.xlsx", size: 1 }] });
    expect(h.modal().content).toBe("Mobile.Message.sendFileConfirmSingle:1:report.xlsx");
  });

  it("全部文件被大小限制拦下时不弹确认也不发送", () => {
    const h = harness({ sizeAllowed: () => false });
    h.attachments.handlePickFile();
    h.choose().success({ tempFiles: [{ path: "/tmp/huge.zip", name: "huge.zip", size: 1 }] });
    expect(h.uni.showModal).not.toHaveBeenCalled();
    expect(h.queueMediaRow).not.toHaveBeenCalled();
  });
});
