import { describe, expect, it } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

const BufferedAvatarState = loadUtsClass(
  "uni_modules/nuwax-media-view/core/bufferedAvatar.uts",
  "BufferedAvatarState",
  {},
);

function loadedAvatar() {
  const state = new BufferedAvatarState();
  state.update("avatar-a", "display-a", false);
  const original = state.layers[0];
  state.imageLoaded(original.id);
  return { state, original };
}

describe("buffered avatars", () => {
  it("keeps a known avatar pending until its display address resolves or fails", () => {
    const state = new BufferedAvatarState();
    state.update("/api/f/avatar", "", false, "message-1");
    expect(state.layers).toEqual([]);
    expect(state.loading).toBe(true);

    state.update("/api/f/avatar", "/cache/avatar", false, "message-1");
    expect(state.loading).toBe(true);
    expect(state.imageLoaded(state.layers[0].id)).toBe(true);
    expect(state.loading).toBe(false);

    const failed = new BufferedAvatarState();
    failed.update("/api/f/avatar", "", true, "message-2");
    expect(failed.loading).toBe(false);
    expect(failed.layers).toEqual([]);
  });

  it("keeps the original node during resolution and until the new image loads", () => {
    const { state, original } = loadedAvatar();
    state.update("avatar-b", "", false);
    expect(state.layers).toEqual([original]);
    expect(state.loading).toBe(true);

    state.update("avatar-b", "display-b", false);
    const candidate = state.layers[1];
    expect(state.layers[0]).toBe(original);
    expect(candidate.loaded).toBe(false);

    expect(state.imageLoaded(candidate.id)).toBe(true);
    expect(state.layers).toEqual([candidate]);
    expect(state.layers[0]).toBe(candidate);
    expect(candidate.loaded).toBe(true);
    expect(state.loading).toBe(false);
  });

  it("retains the old image if the replacement fails", () => {
    const { state, original } = loadedAvatar();
    state.update("avatar-b", "display-b", false);
    expect(state.imageFailed(state.layers[1].id)).toBe(true);
    expect(state.layers).toEqual([original]);
    expect(state.loading).toBe(false);

    state.update("avatar-b", "display-b", true);
    expect(state.layers).toEqual([original]);
  });

  it("drops a hidden row's in-flight layer and ignores its callbacks after resuming", () => {
    const { state, original } = loadedAvatar();
    state.update("avatar-b", "display-b", false);
    const interrupted = state.layers[1];

    state.pause();
    expect(state.layers).toEqual([original]);
    expect(state.loading).toBe(false);
    state.update("avatar-b", "display-b", false);
    const resumed = state.layers[1];
    expect(state.imageFailed(interrupted.id)).toBe(false);
    expect(state.imageLoaded(interrupted.id)).toBe(false);
    expect(state.imageLoaded(resumed.id)).toBe(true);
    expect(state.layers).toEqual([resumed]);
  });

  it("discards the previous row's layers and callbacks when a slot is reused", () => {
    const state = new BufferedAvatarState();
    state.update("avatar-a", "display-a", false, "conversation-a");
    const previous = state.layers[0];
    state.update("avatar-b", "display-b", false, "conversation-b");
    const current = state.layers[0];
    expect(state.layers.map((layer: { url: string }) => layer.url)).toEqual(["display-b"]);
    expect(state.imageLoaded(previous.id)).toBe(false);
    expect(state.imageLoaded(current.id)).toBe(true);
  });

  it("keeps the painted layer when consecutive rows in a slot share the same avatar", () => {
    const state = new BufferedAvatarState();
    state.update("shared", "shared-display", false, "conversation-a");
    const layer = state.layers[0];
    expect(state.imageLoaded(layer.id)).toBe(true);
    state.update("shared", "shared-display", false, "conversation-b");
    expect(state.layers).toEqual([layer]);
    expect(state.loading).toBe(false);
  });

  it("clears the old painted avatar when a hidden slot rebinds to the previous pending source", () => {
    const state = new BufferedAvatarState();
    state.update("avatar-a", "display-a", false, "conversation-a");
    state.imageLoaded(state.layers[0].id);
    state.update("avatar-b", "display-b", false, "conversation-a");
    const stale = state.layers[1].id;

    state.update("avatar-b", "display-b", false, "conversation-b", false);
    expect(state.layers).toEqual([]);
    expect(state.loading).toBe(false);

    state.update("avatar-b", "display-b", false, "conversation-b");
    expect(state.imageLoaded(stale)).toBe(false);
    expect(state.imageLoaded(state.layers[0].id)).toBe(true);
  });
});
