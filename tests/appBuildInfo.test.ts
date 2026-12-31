import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectBuildInfo,
  createBuildInfoPlugin,
  formatBuildTime,
  normalizeBranchName,
  renderBuildInfoModule,
} from "../vite.config.mjs";
import {
  BUILD_INFO_REVEAL_TAPS,
  BUILD_INFO_TAP_WINDOW_MS,
  buildInfoDisplayItems,
  createAppBuildDetails,
  formatBasicVersionDisplay,
  formatBuildCopyText,
  formatExpandedVersionLine,
  getAppBuildDetails,
  nextRevealTapState,
} from "@/utils/appBuildInfo";

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("vite.config.mjs build info collection", () => {
  const fixedNow = new Date(2026, 11, 30, 15, 20, 0);

  it("collects commit, branch, and dirty flag for a local repository (including manifest.json)", () => {
    const info = collectBuildInfo(
      "/repo",
      { UNI_APP_PACK_TYPE: "debug" },
      {
        now: fixedNow,
        runGit: (args: string[]) => {
          const cmd = args.join(" ");
          if (cmd === "rev-parse HEAD") return "a1b2c3d4e5f6789012345678901234567890abcd";
          if (cmd === "symbolic-ref --short HEAD") return "feat-2026.12.24";
          if (cmd === "status --porcelain --untracked-files=no") return " M manifest.json";
          return "";
        },
      },
    );

    expect(info).toEqual({
      commit: "a1b2c3d4e5f6789012345678901234567890abcd",
      branch: "feat-2026.12.24",
      dirty: true,
      buildTime: formatBuildTime(fixedNow),
      ciRun: "",
      kind: "debug",
    });
  });

  it("uses CI env ref on detached HEAD and ignores only manifest.json in CI porcelain output", () => {
    const ciEnv = {
      GITHUB_SHA: "deadbeef1234567890abcdef1234567890abcdef",
      GITHUB_REF: "refs/heads/release/1.5.0",
      GITHUB_RUN_NUMBER: "42",
      MOBILE_BUILD: "154",
      MOBILE_KIND: "release",
    };

    const cleanCi = collectBuildInfo("/ci-repo", ciEnv, {
      now: fixedNow,
      runGit: (args: string[]) => {
        const cmd = args.join(" ");
        if (cmd === "rev-parse HEAD") return "";
        if (cmd === "symbolic-ref --short HEAD") return "HEAD";
        if (cmd === "status --porcelain --untracked-files=no") return " M manifest.json\n";
        return "";
      },
    });

    expect(cleanCi.commit).toBe(ciEnv.GITHUB_SHA);
    expect(cleanCi.branch).toBe("release/1.5.0");
    expect(cleanCi.dirty).toBe(false);
    expect(cleanCi.ciRun).toBe("42");
    expect(cleanCi.kind).toBe("release");

    const dirtyCi = collectBuildInfo("/ci-repo", ciEnv, {
      now: fixedNow,
      runGit: (args: string[]) => {
        const cmd = args.join(" ");
        if (cmd === "rev-parse HEAD") return ciEnv.GITHUB_SHA;
        if (cmd === "status --porcelain --untracked-files=no") {
          return " M manifest.json\n M pages/mine/mine-content.uvue";
        }
        return "";
      },
    });
    expect(dirtyCi.dirty).toBe(true);
  });

  it("gracefully falls back to empty strings when git fails", () => {
    const info = collectBuildInfo(
      "/not-a-repo",
      {},
      {
        now: fixedNow,
        runGit: () => "",
      },
    );
    expect(info.commit).toBe("");
    expect(info.branch).toBe("");
    expect(info.dirty).toBe(false);
    expect(info.ciRun).toBe("");
    expect(info.kind).toBe("");
    expect(normalizeBranchName("HEAD")).toBe("");
    expect(normalizeBranchName("refs/tags/v1.5.0+154")).toBe("v1.5.0+154");
  });
});

describe("vite.config.mjs build info plugin", () => {
  it("transforms only constants/buildInfo.uts (including query suffix) with escaped UTS exports", () => {
    const dir = mkdtempSync(join(tmpdir(), "nuwax-build-info-"));
    tempDirs.push(dir);
    mkdirSync(join(dir, "constants"), { recursive: true });
    const targetFile = join(dir, "constants/buildInfo.uts");
    writeFileSync(targetFile, "export const BUILD_GIT_COMMIT: string = \"\";\n");

    const plugin = createBuildInfoPlugin(
      dir,
      { GITHUB_RUN_NUMBER: "7", MOBILE_KIND: "release" },
      {
        now: new Date(2026, 11, 30, 15, 20, 0),
        runGit: (args: string[]) => {
          const cmd = args.join(" ");
          if (cmd === "rev-parse HEAD") return "1234567890abcdef1234567890abcdef12345678";
          if (cmd === "symbolic-ref --short HEAD") return 'feat/"quoted"';
          return "";
        },
      },
    );

    expect(plugin.enforce).toBe("pre");
    expect(plugin.transform("code", join(dir, "utils/appBuildInfo.uts"))).toBeNull();
    expect(plugin.transform("code", "\0virtual:constants/buildInfo.uts")).toBeNull();

    const realTarget = realpathSync(targetFile);
    const transformed = plugin.transform("code", `${realTarget}?raw=0`);
    expect(transformed).not.toBeNull();
    expect(transformed!.map).toBeNull();
    expect(transformed!.code).toContain('export const BUILD_GIT_COMMIT: string = "1234567890abcdef1234567890abcdef12345678";');
    expect(transformed!.code).toContain('export const BUILD_GIT_BRANCH: string = "feat/\\"quoted\\"";');
    expect(transformed!.code).toContain("export const BUILD_GIT_DIRTY: boolean = false;");
    expect(transformed!.code).toContain('export const BUILD_CI_RUN: string = "7";');
    expect(transformed!.code).toContain('export const BUILD_KIND: string = "release";');

    const rendered = renderBuildInfoModule({
      commit: "abc1234",
      branch: "main",
      dirty: true,
      buildTime: "2026-12-30 15:20 +08:00",
      ciRun: "",
      kind: "",
    });
    expect(rendered).toContain("export const BUILD_GIT_DIRTY: boolean = true;");
  });
});

describe("utils/appBuildInfo", () => {
  it("normalizes appVersionCode across number, string, and null", () => {
    vi.stubGlobal("uni", {
      getAppBaseInfo: () => ({ appVersion: "1.5.0", appVersionCode: 154 }),
    });
    expect(getAppBuildDetails().buildCode).toBe("154");
    expect(getAppBuildDetails().version).toBe("1.5.0");

    vi.stubGlobal("uni", {
      getAppBaseInfo: () => ({ appVersion: "1.5.0", appVersionCode: " 155 " }),
    });
    expect(getAppBuildDetails().buildCode).toBe("155");

    vi.stubGlobal("uni", {
      getAppBaseInfo: () => ({ appVersion: "1.5.0", appVersionCode: null }),
    });
    expect(getAppBuildDetails().buildCode).toBe("");
  });

  it("formats basic, expanded, detail rows, and clipboard text consistently", () => {
    const clean = createAppBuildDetails(
      "1.5.0",
      "154",
      "a1b2c3d4e5f6789012345678901234567890abcd",
      "feat-2026.12.24",
      false,
      "2026-12-30 15:20 +08:00",
      "42",
      "release",
    );
    expect(formatBasicVersionDisplay(clean)).toBe("v1.5.0");
    expect(formatExpandedVersionLine(clean)).toBe("v1.5.0 (154) · a1b2c3d");
    expect(buildInfoDisplayItems(clean)).toEqual([
      { key: "Version", value: "v1.5.0" },
      { key: "Build", value: "154" },
      { key: "Tag", value: "v1.5.0+154" },
      { key: "Commit", value: "a1b2c3d4e5f6789012345678901234567890abcd" },
      { key: "Branch", value: "feat-2026.12.24" },
      { key: "CI Run", value: "#42" },
      { key: "Build Kind", value: "release" },
      { key: "Built At", value: "2026-12-30 15:20 +08:00" },
    ]);
    expect(formatBuildCopyText(clean)).toContain("Tag: v1.5.0+154");
    expect(formatBuildCopyText(clean)).toContain("Commit: a1b2c3d4e5f6789012345678901234567890abcd");

    const dirty = createAppBuildDetails("1.5.0", "154", "a1b2c3d4e5", "main", true, "", "", "");
    expect(formatExpandedVersionLine(dirty)).toBe("v1.5.0 (154) · a1b2c3d*");
    expect(formatBuildCopyText(dirty)).toContain("Commit: a1b2c3d4e5 (dirty)");

    const minimal = createAppBuildDetails("1.5.0", "", "", "", false, "", "", "");
    expect(formatExpandedVersionLine(minimal)).toBe("v1.5.0");
    expect(buildInfoDisplayItems(minimal)).toEqual([{ key: "Version", value: "v1.5.0" }]);
  });

  it("reveals only after threshold consecutive taps within the window and stays revealed", () => {
    let state = { count: 0, lastTapAt: 0, revealed: false };
    let now = 1000;
    for (let i = 0; i < BUILD_INFO_REVEAL_TAPS - 1; i++) {
      state = nextRevealTapState(
        state.count,
        state.lastTapAt,
        now,
        state.revealed,
        BUILD_INFO_REVEAL_TAPS,
        BUILD_INFO_TAP_WINDOW_MS,
      );
      expect(state.revealed).toBe(false);
      now += 200;
    }

    // 超出窗口后重新从 1 计数。
    now += BUILD_INFO_TAP_WINDOW_MS + 1;
    state = nextRevealTapState(
      state.count,
      state.lastTapAt,
      now,
      state.revealed,
      BUILD_INFO_REVEAL_TAPS,
      BUILD_INFO_TAP_WINDOW_MS,
    );
    expect(state).toEqual({ count: 1, lastTapAt: now, revealed: false });

    for (let i = 1; i < BUILD_INFO_REVEAL_TAPS; i++) {
      now += 150;
      state = nextRevealTapState(
        state.count,
        state.lastTapAt,
        now,
        state.revealed,
        BUILD_INFO_REVEAL_TAPS,
        BUILD_INFO_TAP_WINDOW_MS,
      );
    }
    expect(state).toEqual({ count: 0, lastTapAt: 0, revealed: true });
    expect(
      nextRevealTapState(0, 0, now + 5000, true, BUILD_INFO_REVEAL_TAPS, BUILD_INFO_TAP_WINDOW_MS),
    ).toEqual({ count: 0, lastTapAt: 0, revealed: true });
  });
});
