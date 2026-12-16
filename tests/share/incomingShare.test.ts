import { describe, expect, it, vi } from "vitest";
import { loadUtsClass } from "../im/runtimeHarness";

const forward = loadUtsClass("utils/im/imForwardSession.uts", "({ ImForwardAttachment, ImForwardSession })", {});

function loadIncomingShare(options: {
  raw: string;
  privacy?: boolean;
  login?: boolean;
  route?: string;
}) {
  const opened: any[] = [];
  const finished: Array<{ id: string; deleteFiles: boolean }> = [];
  const scope = {
    ...(forward as Record<string, unknown>),
    hasAppPrivacyConsent: () => options.privacy !== false,
    hasLoginSession: () => options.login !== false,
    isOnLoginPage: () => false,
    getCurrentPages: () => [{ route: options.route ?? "pages/tab-shell/tab-shell" }],
    cleanupStaleShares: vi.fn(),
    listPendingShares: vi.fn(async () => options.raw),
    finishShare: (id: string, deleteFiles: boolean) => finished.push({ id, deleteFiles }),
    openImForward: (session: any) => opened.push(session),
    console,
  };
  const api = loadUtsClass(
    "utils/share/incomingShare.uts",
    "({ consumePendingIncomingShare, finishIncomingShare, cleanupIncomingShareStale })",
    scope,
    "APP-ANDROID",
  ) as {
    consumePendingIncomingShare: () => Promise<boolean>;
    finishIncomingShare: (id: string, deleteFiles: boolean) => void;
    cleanupIncomingShareStale: () => void;
  };
  return { api, opened, finished, scope };
}

describe("incoming share", () => {
  it("maps text, url and attachments into an ImForwardSession and opens im-forward", async () => {
    const raw = JSON.stringify([
      {
        id: "share-1",
        createdAt: 100,
        items: [
          { kind: "text", text: "看看这个" },
          { kind: "url", url: "https://example.com/a", text: "文章标题" },
          {
            kind: "image",
            fileName: "photo.jpg",
            mime: "image/jpeg",
            size: 128,
            localPath: "/cache/incoming-share/share-1/files/a.jpg",
          },
        ],
      },
    ]);
    const { api, opened, finished, scope } = loadIncomingShare({ raw });
    await expect(api.consumePendingIncomingShare()).resolves.toBe(true);
    expect(scope.cleanupStaleShares).toHaveBeenCalledOnce();
    expect(finished).toEqual([]);
    expect(opened).toHaveLength(1);
    const session = opened[0];
    expect(session.mode).toBe("incoming_share");
    expect(session.shareId).toBe("share-1");
    expect(session.shareBody).toBe("看看这个\n文章标题\nhttps://example.com/a");
    expect(session.shareTitle).toBe("看看这个\n文章标题\nhttps://example.com/a");
    expect(session.attachments).toHaveLength(1);
    expect(session.attachments[0]).toMatchObject({
      kind: "image",
      fileName: "photo.jpg",
      mime: "image/jpeg",
      size: 128,
      localPath: "/cache/incoming-share/share-1/files/a.jpg",
    });
  });

  it("skips invalid payloads and opens the next valid share exactly once", async () => {
    const raw = JSON.stringify([
      { id: "bad", createdAt: 100, items: [{ kind: "text", text: "" }] },
      { id: "good", createdAt: 101, items: [{ kind: "text", text: "hello" }] },
    ]);
    const { api, opened, finished } = loadIncomingShare({ raw });
    await expect(api.consumePendingIncomingShare()).resolves.toBe(true);
    expect(finished).toContainEqual({ id: "bad", deleteFiles: true });
    expect(opened).toHaveLength(1);
    expect(opened[0].shareId).toBe("good");
  });

  it("does not consume while privacy is not accepted, logged out, or already on im-forward", async () => {
    const raw = JSON.stringify([{ id: "s", items: [{ kind: "text", text: "hi" }] }]);
    const noPrivacy = loadIncomingShare({ raw, privacy: false });
    await expect(noPrivacy.api.consumePendingIncomingShare()).resolves.toBe(false);
    expect(noPrivacy.scope.listPendingShares).not.toHaveBeenCalled();

    const loggedOut = loadIncomingShare({ raw, login: false });
    await expect(loggedOut.api.consumePendingIncomingShare()).resolves.toBe(false);
    expect(loggedOut.scope.listPendingShares).not.toHaveBeenCalled();

    const alreadyForward = loadIncomingShare({ raw, route: "subpackages/pages/im-forward/im-forward" });
    await expect(alreadyForward.api.consumePendingIncomingShare()).resolves.toBe(false);
    expect(alreadyForward.scope.listPendingShares).not.toHaveBeenCalled();
  });

  it("forwards finish requests and ignores empty share ids", () => {
    const { api, finished } = loadIncomingShare({ raw: "[]" });
    api.finishIncomingShare("share-1", true);
    api.finishIncomingShare("", true);
    expect(finished).toEqual([{ id: "share-1", deleteFiles: true }]);
  });
});
