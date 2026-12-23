import { createHash } from 'node:crypto';
import { readFile, realpath, rename, stat, writeFile, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUNTIME_VERSION = '5.33.2026102101';
const ORIGINAL_SHA256 = '518da5790cb74a31a2af6a2051925ae0d30ba47f308afebf6e4b6cd8b324d0c5';
const PREVIOUS_PATCHED_SHA256 = [
  'e8184a9d55fb84d6f7f271b558f4dda0e4ffb5203f0c6c1b1ddf955dfdbfb95e',
  '5761f2e3ea1ea0cd63eb98edac1069a11ee5d812094b72b78653da36f7facb47',
  '204c68e263dbb3f4366cd1ffefc91e2d8abe89a2e6d08645b83dec645109e16f',
];
const PATCHED_SHA256 = '4e66a1c02cdf0c7bbfb62d8f9b295b04ad8b198d495a15137a71857804dea0c5';
const digest = value => createHash('sha256').update(value).digest('hex');
const patchFile = join(dirname(fileURLToPath(import.meta.url)), 'harmony-webview-shared-callbacks.ets');

/** Fail closed if either the upstream source or the reviewed replacement changes. */
export function patchWebviewSource(source, patched, originalHash = ORIGINAL_SHA256, patchedHash = PATCHED_SHA256, previousHashes = PREVIOUS_PATCHED_SHA256) {
  if (digest(patched) !== patchedHash) throw new Error('鸿蒙 WebView 修复内容校验失败');
  const current = digest(source);
  if (current === patchedHash) return { changed: false, source };
  if (current !== originalHash && !previousHashes.includes(current)) throw new Error('鸿蒙 WebView 运行时源码已变化，请重新核验修复');
  return { changed: true, source: patched };
}

export async function prepareHarmonyWebview(project) {
  const root = await realpath(resolve(project));
  const modules = await realpath(join(root, 'oh_modules'));
  const runtime = await realpath(join(modules, '@dcloudio', 'uni-app-x-runtime'));
  const within = relative(modules, runtime);
  if (!within || within.startsWith('..')) throw new Error('鸿蒙 WebView 运行时不在工程 oh_modules 中');
  const info = JSON.parse(await readFile(join(runtime, 'oh-package.json5'), 'utf8'));
  if (info.version !== RUNTIME_VERSION) throw new Error(`不支持的鸿蒙运行时 ${info.version}，请重新核验 WebView 修复`);
  const path = join(runtime, 'src/main/ets/runtime/helper/webview.ets');
  const source = await readFile(path, 'utf8');
  const patched = await readFile(patchFile, 'utf8');
  const result = patchWebviewSource(source, patched);
  if (!result.changed) return false;
  const mode = (await stat(path)).mode;
  const temporary = `${path}.nuwax-${process.pid}.tmp`;
  try {
    await writeFile(temporary, result.source, { mode, flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (!process.argv[2]) throw new Error('请指定鸿蒙原生工程目录');
    const changed = await prepareHarmonyWebview(process.argv[2]);
    console.log(`[harmony-webview] ${changed ? '已准备' : '已存在'}共享回调修复`);
  } catch (error) {
    console.error(`[harmony-webview] ${error.message}`);
    process.exitCode = 1;
  }
}
