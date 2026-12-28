import { createHash } from 'node:crypto';
import { readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ORIGINAL = '1aea90c8bf81d9faba185ceee858a4fd65e52d62838eb5381e6aca7188665895';
const PATCHED = '8499d60e362c29728fd5ffd792ea9ec153ff437b39002d94ed8172087ba15472';
const digest = source => createHash('sha256').update(source).digest('hex');

// NW-672: 在实测的鸿蒙运行时，全局 WeakMap 的实例经 subTree.el 指回键，
// 退出聊天后仍保留整页。沿用框架的元素扩展存储，让样式查询与元素同寿命。
export function patchElementOwners(source, original = ORIGINAL, patched = PATCHED) {
  const hash = digest(source);
  if (hash === patched) return source;
  if (hash !== original) throw new Error('鸿蒙框架源码已变化，请重新核验元素关联');
  for (const role of ['Root', 'Part']) {
    const map = role + 'ElementInstanceMap';
    const key = '"nw' + role + 'Owner"';
    source = source
      .replace(`var ${map} = /* @__PURE__ */ new WeakMap();\n`, '')
      .replace(`${map}.set(el, instance);`, `setNodeExtraData(el, ${key}, instance);`)
      .replace(`${map}.get(el)`, `getNodeExtraData(el, ${key})`);
  }
  if (digest(source) !== patched) throw new Error('鸿蒙元素关联修复结果校验失败');
  return source;
}

export async function prepareElementOwners(project) {
  const root = await realpath(project);
  const modules = join(root, 'oh_modules');
  const runtime = await realpath(join(modules, '@dcloudio/uni-app-x-runtime'));
  const path = await realpath(join(runtime, 'src/main/ets/runtime/libs/uni-app-x-framework-dev.js'));
  if (!runtime.startsWith(modules + sep) || !path.startsWith(runtime + sep)) {
    throw new Error('鸿蒙框架必须位于本工程 oh_modules 内，拒绝修改 ' + relative(root, path));
  }
  const info = JSON.parse(await readFile(join(runtime, 'oh-package.json5'), 'utf8'));
  if (info.version !== '5.33.2026102101') throw new Error('请重新核验鸿蒙运行时 ' + info.version);
  const source = await readFile(path, 'utf8');
  const result = patchElementOwners(source);
  if (result === source) return false;
  const temp = path + '.nuwax-' + process.pid + '.tmp';
  try {
    await writeFile(temp, result, { flag: 'wx', mode: (await stat(path)).mode });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('请指定鸿蒙原生工程目录');
  const changed = await prepareElementOwners(process.argv[2]);
  console.log('[harmony] 元素关联修复' + (changed ? '已准备' : '已存在'));
}
