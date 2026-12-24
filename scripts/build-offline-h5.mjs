#!/usr/bin/env node
/** 先 HBuilderX 编译 Web，再派生离线包。默认仅本地构建，不托管、不发布。 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { assertSourceUnchanged, isViteConfigTemporary, sourceSnapshot, verifyResourcePackage } from './offline-h5/package-files.mjs';
import { nestedCompilerEnv, sanitizeCompileOutput } from './offline-h5/compile-output.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// HX 根：env 优先；否则按「经 HBuilderX 内置 node 运行」推导（plugins/node/node[.exe] 上溯三级，
// Windows/Mac 同深度），最后回落各平台默认安装路径——用系统 node（nvm/fnm/系统包）直接跑
// 本脚本时推导必然落空，回落缺位会 spawn 出 <node 版本目录>/plugins/node/node 并 ENOENT。
// Windows 下 node 二进制须带 .exe 后缀。
const exe = (name) => name + (process.platform === 'win32' ? '.exe' : '');
const hxNode = (base) => path.join(base, 'plugins/node', exe('node'));
const hxCompiler = (base) => path.join(base, 'plugins/uniapp-cli-vite/node_modules/@dcloudio/vite-plugin-uni/bin/uni.js');
const DEFAULT_HX_ROOTS = {
  darwin: ['/Applications/HBuilderX.app/Contents/HBuilderX'],
  win32: ['C:/Program Files/HBuilderX', 'D:/HBuilderX'],
}[process.platform] || [];

function resolveHxRoot() {
  // 显式 HX_APP_ROOT 不再回落：写错了要报出来，而不是静默换一个 HBuilderX 编译
  const candidates = process.env.HX_APP_ROOT
    ? [process.env.HX_APP_ROOT]
    : [path.resolve(process.execPath, '..', '..', '..'), ...DEFAULT_HX_ROOTS];
  const found = candidates.find((base) => fs.existsSync(hxNode(base)) && fs.existsSync(hxCompiler(base)));
  if (found == null) {
    throw new Error(
      `未找到 HBuilderX 编译器，已尝试：${candidates.join(', ')}\n` +
      '请设置 HX_APP_ROOT 指向 HBuilderX 安装目录（Mac 通常是 /Applications/HBuilderX.app/Contents/HBuilderX）',
    );
  }
  return found;
}

const hxRoot = resolveHxRoot();
const compiler = hxCompiler(hxRoot);
const node = hxNode(hxRoot);
// 派生步骤同样用这套 HBuilderX 里的 esbuild，避免两步落在不同安装上
const esbuildBin = process.env.ESBUILD_BIN
  || path.join(hxRoot, 'plugins/uniapp-cli-vite/node_modules/.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild');
const webOutput = path.join(root, 'unpackage/offline-h5-web');
const before = sourceSnapshot(root);
const stage = path.join(root, 'unpackage/offline-h5');

// 离线包 pages 子集：容器只从离线包进这几个页面，其余入口一律经 uni.webView 桥交原生处理，
// 编译期收窄 pages.json，未列页面及其组件不进 bundle。改离线入口时同步维护此清单：
// 页内新增「纯 H5 路由跳转」（非 uni.webView 桥）的目标页必须加入，否则路由 miss 白屏。
// 当前依据：agent-detail/app-details 图内跳转全走 uni.webView 桥；应用智能体会话经
// history.replaceState 把 hash 换到 app-details（AgentDetailService.uts 新会话跳转）。
const OFFLINE_PAGES = {
  pages: [
    // 极简默认页：只初始化运行时与桥，不挂载业务组件（与全量 pages.json 中同名页面同构）
    { path: 'pages/offline-h5-bootstrap/offline-h5-bootstrap', style: { navigationStyle: 'custom' } },
  ],
  subPackages: [
    {
      root: 'subpackages',
      pages: [
        { path: 'pages/agent-detail/agent-detail', style: { enablePageCache: false, enableShareAppMessage: true, navigationStyle: 'custom', softinputMode: 'nothing' } },
        { path: 'pages/app-details/app-details', style: { enablePageCache: false, enableShareAppMessage: true, navigationStyle: 'custom' } },
      ],
    },
  ],
  easycom: { autoscan: true },
  globalStyle: { navigationStyle: 'custom', navigationBarTextStyle: 'black', navigationBarBackgroundColor: '#F8F8F8', navigationBarTitleText: '加载中', backgroundColor: '#F8F8F8', rpxCalcMaxDeviceWidth: 960, rpxCalcBaseDeviceWidth: 375, rpxCalcIncludeWidth: 750, dynamicRpx: true },
};

// 离线子集必须在独立输入目录里编译。旧流程会临时覆盖仓库 pages.json，并移走
// static/app/offline-h5；若 H5 开发服务同时运行，文件监听会立刻热更新成「无首页、无
// tabBar」的离线清单，表现为白屏或底栏消失。临时工程既隔离 watcher，也天然避免
// 已安装离线包被递归复制进 Web 产物。
const buildRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuwax-offline-h5-'));
const excludedTopLevel = new Set(['.git', '.claude', 'node_modules', 'unpackage', 'dist', 'out', '.diag', '.local-signing', 'local-signing']);

function copyProjectInput() {
  for (const name of fs.readdirSync(root)) {
    if (excludedTopLevel.has(name) || isViteConfigTemporary(name)) continue;
    const source = path.join(root, name);
    const target = path.join(buildRoot, name);
    fs.cpSync(source, target, {
      recursive: true,
      filter: (entry) => {
        const relative = path.relative(root, entry).split(path.sep).join('/');
        return relative !== 'scripts/local-secrets.env' && relative !== 'static/app/offline-h5' && !relative.startsWith('static/app/offline-h5/');
      },
    });
  }
  fs.writeFileSync(path.join(buildRoot, 'pages.json'), JSON.stringify(OFFLINE_PAGES, null, 2));
  const modules = path.join(root, 'node_modules');
  if (fs.existsSync(modules)) {
    // Windows 普通权限创建目录符号链接需开发者模式/管理员（EPERM），junction 等效且免特权
    fs.symlinkSync(modules, path.join(buildRoot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  }
}

function runCompiler(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    const forward = (stream, target) => {
      let buffer = '';
      stream.setEncoding('utf8');
      const flush = (line) => { if (line) target.write(sanitizeCompileOutput(line) + '\n'); };
      stream.on('data', (chunk) => {
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop();
        lines.forEach(flush);
      });
      stream.on('end', () => { flush(buffer); buffer = ''; });
    };
    forward(child.stdout, process.stdout);
    forward(child.stderr, process.stderr);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`离线 H5 编译失败（exit=${code}${signal ? `, signal=${signal}` : ''}）`));
    });
  });
}

fs.mkdirSync(path.dirname(stage), { recursive: true });
try {
  copyProjectInput();
  fs.rmSync(webOutput, { recursive: true, force: true });
  await runCompiler(node, [compiler, 'build', '-p', 'h5'], {
    cwd: buildRoot,
    env: nestedCompilerEnv(process.env, { NODE_ENV: 'production', HX_APP_ROOT: hxRoot, UNI_INPUT_DIR: buildRoot, UNI_OUTPUT_DIR: webOutput, UNI_APP_X: 'true', UNI_PLATFORM: 'h5', UNI_UTS_PLATFORM: 'web', RUN_BY_HBUILDERX: '1' }),
  });
  assertSourceUnchanged(before, sourceSnapshot(root));
  fs.writeFileSync(path.join(root, 'unpackage/offline-h5-source.json'), JSON.stringify({ sourceFingerprint: before.fingerprint }));
  execFileSync(process.execPath, [path.join(root, 'scripts/offline-h5/derive-uni-app-x.mjs')], { stdio: 'inherit', env: { ...process.env, WEB_DIST: webOutput, ESBUILD_BIN: esbuildBin } });
  verifyResourcePackage(stage);
  // 打包成功后清理中间 Web 产物（仅派生排查时需要，OFFLINE_H5_KEEP_WEB=1 可保留现场）
  if (process.env.OFFLINE_H5_KEEP_WEB !== '1') fs.rmSync(webOutput, { recursive: true, force: true });
} finally {
  fs.rmSync(buildRoot, { recursive: true, force: true });
}
