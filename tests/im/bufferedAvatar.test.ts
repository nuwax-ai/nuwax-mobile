import { describe, expect, it } from "vitest";
import { loadUtsClass } from "./runtimeHarness";

const BufferedAvatarState = loadUtsClass(
  "utils/im/bufferedAvatar.uts",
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

  it("uses a placeholder on first load, and enables fallback only after failure", () => {
    const state = new BufferedAvatarState();
    state.update("avatar-a", "", false);
    expect(state.layers).toEqual([]);
    expect(state.loading).toBe(true);
    state.update("avatar-a", "display-a", false);
    state.imageFailed(state.layers[0].id);
    expect(state.layers).toEqual([]);
    expect(state.loading).toBe(false);
  });

});
