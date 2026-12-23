import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import type { HvigorPlugin } from '@ohos/hvigor';
import { appTasks } from '@ohos/hvigor-ohos-plugin';

const prepareVoip: HvigorPlugin = {
  pluginId: 'nuwax-prepare-voip',
  apply(node) {
    const project = node.getNodePath();
    const source = findSource(project);

    // The root plugin runs before the entry and UTS modules are evaluated.
    const result = spawnSync(process.execPath, [join(source, 'scripts', 'prepare-voip-harmony.mjs'), project], {
      cwd: source,
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('[voip] 鸿蒙通话资源准备失败，请检查上方日志和项目 pnpm 依赖');

  },
};

const prepareNetwork: HvigorPlugin = {
  pluginId: 'nuwax-prepare-harmony-network',
  apply(node) {
    const project = node.getNodePath();
    const source = findSource(project);
    // ohpm has unpacked the runtime before Hvigor starts. Patch its checked
    // source before ArkTS compilation, for both local runs and release builds.
    const result = spawnSync(process.execPath, [join(source, 'scripts', 'harmony-network-shared-chain.mjs'), project], {
      cwd: source,
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('[harmony-network] 鸿蒙网络运行时修复准备失败，请检查上方日志');
    const webview = spawnSync(process.execPath, [join(source, 'scripts', 'harmony-webview-shared-callbacks.mjs'), project], {
      cwd: source,
      stdio: 'inherit',
    });
    if (webview.error) throw webview.error;
    if (webview.status !== 0) throw new Error('[harmony-webview] 鸿蒙 WebView 运行时修复准备失败，请检查上方日志');
  },
};

function findSource(project: string): string {
  const marker = join(project, 'uni_modules', 'nuwax-voip', 'nuwax-build-source.json');
  const prepareScript = join('scripts', 'prepare-voip-harmony.mjs');
  if (existsSync(marker)) {
    const { source } = JSON.parse(readFileSync(marker, 'utf8'));
    if (typeof source === 'string' && isAbsolute(source) && existsSync(join(source, prepareScript))) {
      return source;
    }
  } else {
    // Older exports in the source tree predate the compiler's source marker.
    let candidate = dirname(project);
    while (candidate !== dirname(candidate)) {
      if (existsSync(join(candidate, prepareScript))) return candidate;
      candidate = dirname(candidate);
    }
  }
  throw new Error('[voip] 找不到 uni-app x 项目源码，请在 HBuilderX 清理项目编译缓存后重新生成鸿蒙工程');
}

export default { system: appTasks, plugins: [prepareVoip, prepareNetwork] };
