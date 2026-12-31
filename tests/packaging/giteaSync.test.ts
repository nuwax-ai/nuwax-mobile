import {
  spawnSync,
  type SpawnSyncOptions,
  type SpawnSyncOptionsWithStringEncoding,
  type SpawnSyncReturns,
} from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const SCRIPT = "scripts/packaging/gitea_sync.py";
/** 用例在临时仓库里运行脚本，所以要绝对路径。 */
const SCRIPT_PATH = join(process.cwd(), SCRIPT);
const BRANCH = "feat-test";
const RESULT = "GITEA-SYNC-RESULT ";
const PYTHON = process.env.NUWAX_TEST_PYTHON || "python3";
/** 提交人和打包机配置都不读开发者本机上的全局 git 配置。 */
const QUIET = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const AS_BOT = ["-c", "user.name=bot", "-c", "user.email=bot@example.com"];

let dir = "";
let src = "";
let gitea = "";
let ssh = "";
let serve = "";
let a = "";
let b = "";
let c = "";
let syncedA = "";
/** 打包机一端的环境变量。 */
const machine: Record<string, string> = {};
/** 本机一端的环境变量，相当于 scripts/local-gitea.env 的内容。 */
const local: Record<string, string> = {
  NUWAX_GITEA_WEB: "https://gitea.invalid/ci/example/actions",
  NUWAX_GITEA_HOST: "machine",
  NUWAX_GITEA_BRANCH: BRANCH,
  NUWAX_GITEA_SOURCES:
    "github.com/nuwax-ai/nuwax-mobile git.yichamao.com/agent-platform/agent-platform-front-weapp",
};

/** 起子进程。读写文件和子进程一律走 readScript、start、leftovers，@test-inputs 供 `pnpm test:related` 选用例。 */
function start(file: string, args: string[], options: SpawnSyncOptionsWithStringEncoding): SpawnSyncReturns<string>;
function start(file: string, args: string[], options: SpawnSyncOptions): SpawnSyncReturns<Buffer>;
function start(file: string, args: string[], options: SpawnSyncOptions) {
  return spawnSync(/* @test-inputs scripts/packaging/gitea_sync.py */ file, args, options);
}

function readScript(file: string) {
  return readFileSync(/* @test-inputs scripts/packaging/gitea_sync.py */ file, "utf8");
}

function git(cwd: string, args: string[], input = "") {
  const done = start("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    input,
    encoding: "utf8",
    env: { ...process.env, ...QUIET },
  });
  if (done.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${done.stderr}`);
  return done.stdout.trim();
}

function env(override: Record<string, string> = {}) {
  return {
    ...process.env,
    ...QUIET,
    NUWAX_GITEA_ENV: "",
    ...machine,
    ...local,
    ...override,
  };
}

function run(args: string[], override: Record<string, string> = {}) {
  return start(PYTHON, [SCRIPT_PATH, "--no-fetch", ...args], {
    cwd: src,
    encoding: "utf8",
    env: env(override),
    timeout: 120_000,
  });
}

/** 绕过 ssh：替身丢掉 ssh 的参数，只在本机执行最后一段命令。 */
function machineRun(input: Buffer | string, ...params: string[]) {
  const command = `${serve} --serve ${params.map((param) => `'${param}'`).join(" ")}`;
  return start(ssh, ["machine", command], { input, encoding: "utf8", env: env() });
}

type MachineResult = { status: number | null; error?: string } & Record<string, unknown>;

/** 打包机一端的结果行。 */
function machineResult(input: Buffer | string, ...params: string[]) {
  const done = machineRun(input, ...params);
  const line = done.stdout.split("\n").find((text) => text.startsWith(RESULT));
  return { status: done.status, ...JSON.parse((line ?? "{}").slice(RESULT.length)) } as MachineResult;
}

const head = () => git(gitea, ["rev-parse", `refs/heads/${BRANCH}`]);
const headTree = () => git(gitea, ["rev-parse", `refs/heads/${BRANCH}^{tree}`]);
const treeOf = (sha: string) => git(src, ["rev-parse", `${sha}^{tree}`]);
const leftovers = () =>
  readdirSync(/* @test-inputs scripts/packaging/gitea_sync.py */ join(dir, "srv"));

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "gitea-sync-"));
  src = join(dir, "src");
  gitea = join(dir, "gitea.git");
  mkdirSync(src);
  git(dir, ["init", "-q", "--bare", gitea]);
  git(src, ["init", "-q"]);
  git(src, ["checkout", "-q", "-b", BRANCH]);
  git(src, ["config", "user.name", "打包测试"]);
  git(src, ["config", "user.email", "pack@example.com"]);
  // 远端故意不叫 origin、gitlab：脚本要按地址特征认出它们
  git(src, ["remote", "add", "gh", "git@github.com:nuwax-ai/nuwax-mobile.git"]);
  git(src, [
    "remote",
    "add",
    "intranet",
    "https://git.yichamao.com/agent-platform/agent-platform-front-weapp.git",
  ]);
  const commit = (message: string, files: Record<string, string>) => {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(join(src, file, ".."), { recursive: true });
      writeFileSync(join(src, file), content);
    }
    git(src, ["add", "-A"]);
    git(src, ["commit", "-q", "-m", message]);
    return git(src, ["rev-parse", "HEAD"]);
  };
  a = commit("A", { "app.txt": "A\n", "manifest.json": '{"versionName":"1.5.0"}' });
  b = commit("B", { "app.txt": "B\n", "sub/new.txt": "B\n" });
  c = commit("C", { "app.txt": "C\n" });
  for (const remote of ["gh", "intranet"]) {
    git(src, ["update-ref", `refs/remotes/${remote}/${BRANCH}`, b]);
  }
  // Gitea：一个根提交，加一个只带 A 的对象的同步提交；Tag 里有别的版本的更大 Build 号
  git(src, ["update-ref", "refs/heads/tmp", a]);
  git(gitea, ["fetch", "-q", src, "refs/heads/tmp:refs/heads/tmp"]);
  git(src, ["update-ref", "-d", "refs/heads/tmp"]);
  git(gitea, ["update-ref", "-d", "refs/heads/tmp"]);
  const root = git(gitea, [...AS_BOT, "commit-tree", git(gitea, ["mktree"]), "-m", "init"]);
  syncedA = git(gitea, [
    ...AS_BOT,
    "commit-tree",
    `${a}^{tree}`,
    "-p",
    root,
    "-m",
    `chore(sync): 同步 ${BRANCH} (${a})`,
  ]);
  git(gitea, ["update-ref", `refs/heads/${BRANCH}`, syncedA]);
  for (const tag of ["v1.5.0+159", "v1.4.0+200"]) git(gitea, ["tag", tag, root]);

  ssh = join(dir, "ssh");
  writeFileSync(ssh, '#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\nexec /bin/sh -c "$1"\n');
  serve = join(dir, "serve");
  writeFileSync(serve, `#!/bin/sh\nexec "${PYTHON}" "${SCRIPT_PATH}" "$@"\n`);
  chmodSync(ssh, 0o755);
  chmodSync(serve, 0o755);
  machine.NUWAX_GITEA_URL = `file://${gitea}`;
  machine.NUWAX_GITEA_TMP = join(dir, "srv");
  local.NUWAX_GITEA_SERVE = serve;
  local.NUWAX_GITEA_SSH = ssh;
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

it("配置全走环境变量：缺哪项报哪项，本机配置不进仓库，脚本里不写地址和分支", () => {
  const before = head();
  const missing = run([], { NUWAX_GITEA_WEB: "", NUWAX_GITEA_HOST: "" });
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("NUWAX_GITEA_WEB、NUWAX_GITEA_HOST");
  expect(missing.stderr).toContain("scripts/local-gitea.env");
  expect(head()).toBe(before);
  const localConfig = start("git", ["check-ignore", "-q", "scripts/local-gitea.env"], {});
  expect(localConfig.status).toBe(0);
  expect(readScript(SCRIPT)).not.toMatch(
    /192\.168\.|yichamao|nuwax-ai|feat-20|nuwax@/,
  );
});

it("两端一致时以同步提交快进到 Gitea，并提示下一个 Build", () => {
  const trailer = "Co-Authored-By: 测试 <pack@example.com>";
  const done = run(["--trailer", trailer]);
  expect(done.status, done.stderr).toBe(0);
  expect(done.stdout).toContain(
    `打开 ${local.NUWAX_GITEA_WEB}，运行工作流，分支 ${BRANCH}，版本 1.5.0，Build 201`,
  );
  expect(headTree()).toBe(treeOf(b));
  expect(
    git(gitea, ["log", "-1", "--format=%P|%an <%ae>|%s|%b", `refs/heads/${BRANCH}`]),
  ).toBe(
    `${syncedA}|打包测试 <pack@example.com>|chore(sync): 同步 ${BRANCH} (${b})|${trailer}`,
  );
  expect(leftovers()).toEqual([]);
});

it("Gitea 上已是这份代码时不再产生提交", () => {
  const before = head();
  const done = run([]);
  expect(done.status, done.stderr).toBe(0);
  expect(done.stdout).toContain("不用同步");
  expect(head()).toBe(before);
  expect(leftovers()).toEqual([]);
});

it("两端不一致、提交没推送、要回退到旧提交时拒绝，不动 Gitea", () => {
  const before = head();
  /** 最后一个参数是期望看到的拒绝原因。 */
  const refused = (...args: string[]) => {
    const done = run(args.slice(0, -1));
    expect(done.stderr).toContain(args[args.length - 1]);
    return done.status === 1 && done.stdout === "";
  };
  const tracking = `refs/remotes/intranet/${BRANCH}`;
  git(src, ["update-ref", tracking, a]);
  expect(refused("分支头不一致")).toBe(true);
  git(src, ["update-ref", tracking, b]);
  expect(refused("--commit", c, "已推送的历史里")).toBe(true);
  expect(refused("--commit", a, "--allow-diverged")).toBe(true);
  expect(head()).toBe(before);
  expect(leftovers()).toEqual([]);
});

it("--dry-run 只试推，--allow-diverged 才回退到旧提交", () => {
  const before = head();
  const dry = run(["--commit", a, "--dry-run", "--allow-diverged"]);
  expect(dry.status, dry.stderr).toBe(0);
  expect(dry.stdout).toContain("试推通过");
  expect(head()).toBe(before);
  const back = run(["--commit", a, "--allow-diverged"]);
  expect(back.status, back.stderr).toBe(0);
  expect(headTree()).toBe(treeOf(a));
  // 往前同步不用放行
  const forward = run(["--commit", b]);
  expect(forward.status, forward.stderr).toBe(0);
  expect(headTree()).toBe(treeOf(b));
  expect(leftovers()).toEqual([]);
});

it("取到基线后分支被别人改动时不推送", () => {
  const before = machineResult("", "--probe", "--branch", BRANCH) as MachineResult & {
    tmp: string;
    head: string;
    tree: string;
  };
  const other = git(gitea, [
    ...AS_BOT,
    "commit-tree",
    `${a}^{tree}`,
    "-p",
    before.head,
    "-m",
    `chore(sync): 同步 ${BRANCH} (${a})`,
  ]);
  git(gitea, ["update-ref", `refs/heads/${BRANCH}`, other]);
  const pack = start(
    "git",
    ["pack-objects", "--revs", "--stdout", "--delta-base-offset"],
    {
      cwd: src,
      input: `${treeOf(a)}\n^${before.tree}\n`,
      env: { ...process.env, ...QUIET },
    },
  ).stdout;
  const done = machineResult(
    pack,
    "--apply",
    "--branch",
    BRANCH,
    "--tmp",
    before.tmp,
    "--base",
    before.head,
    "--tree",
    treeOf(a),
    "--source",
    a,
    "--author-name",
    "x",
    "--author-email",
    "x@example.com",
  );
  expect(done.status).toBe(1);
  expect(done.error).toContain("被别人改动");
  expect(head()).toBe(other);
  expect(leftovers()).toEqual([]);
});

it("--install 装上脚本和启动包装，打包机上已有的配置不覆盖", () => {
  const target = join(dir, "machine", "gitea-sync");
  const config = join(dir, "machine", "gitea-sync.env");
  const install = () => run(["--install"], { NUWAX_GITEA_SERVE: target });
  const first = install();
  expect(first.status, first.stderr).toBe(0);
  expect(first.stdout).toContain(`已安装到 machine:${target}`);
  // 版本号来自装好的那一端经启动包装给出的应答
  expect(first.stdout).toMatch(/（第 \d+ 版）\n$/);
  expect(readScript(join(dir, "machine", "gitea_sync.py"))).toBe(readScript(SCRIPT));
  expect(readScript(config)).toContain(`NUWAX_GITEA_URL=${machine.NUWAX_GITEA_URL}`);

  writeFileSync(config, "NUWAX_GITEA_URL=file:///keep-me\n");
  const again = install();
  expect(again.status, again.stderr).toBe(0);
  expect(readScript(config)).toBe("NUWAX_GITEA_URL=file:///keep-me\n");
});
