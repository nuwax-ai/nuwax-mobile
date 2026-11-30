import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HvigorPlugin } from '@ohos/hvigor';
import { appTasks } from '@ohos/hvigor-ohos-plugin';

const prepareVoip: HvigorPlugin = {
  pluginId: 'nuwax-prepare-voip',
  apply(node) {
    const project = node.getNodePath();
    let source = dirname(project);
    while (!existsSync(join(source, 'scripts', 'prepare-voip-harmony.mjs'))) {
      const parent = dirname(source);
      if (parent === source) throw new Error('[voip] 找不到 uni-app x 项目源码，请从 HBuilderX 项目内生成鸿蒙工程');
      source = parent;
    }

    // The root plugin runs before the entry and UTS modules are evaluated.
    const result = spawnSync(process.execPath, [join(source, 'scripts', 'prepare-voip-harmony.mjs'), project], {
      cwd: source,
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('[voip] 鸿蒙通话资源准备失败，请检查上方日志和项目 pnpm 依赖');
  },
};

export default { system: appTasks, plugins: [prepareVoip] };
