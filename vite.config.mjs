import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export function harmonyVoipSource(source) {
  return {
    name: 'nuwax-harmony-voip-source',
    apply: 'build',
    generateBundle() {
      // HBuilderX copies the UTS module into the native project, outside the app's www assets.
      this.emitFile({
        type: 'asset',
        fileName: 'uni_modules/nuwax-voip/nuwax-build-source.json',
        source: JSON.stringify({ source }),
      });
    },
  };
}

export default function config() {
  const harmony = process.env.UNI_PLATFORM === 'app-harmony';
  const source = process.env.UNI_INPUT_DIR ?? import.meta.dirname;
  if (harmony) {
    // Generate the local profile before HBuilderX copies harmony-configs into the native project.
    const preparation = spawnSync('/bin/bash', [
      resolve(source, 'scripts/local-base-env.sh'), '--harmony-signing', '--hbuilderx',
    ], {
      cwd: source,
      env: { ...process.env, NUWAX_HARMONY_SIGNING_NODE: process.execPath },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    if (preparation.error) throw preparation.error;
    if (preparation.status !== 0) throw new Error('[harmony-signing] 鸿蒙签名配置生成失败，请检查上方日志');
  }
  // Use the same uni plugin as HBuilderX's default Vite config.
  const require = createRequire(resolve(process.env.UNI_CLI_CONTEXT ?? import.meta.dirname, 'package.json'));
  const uni = require('@dcloudio/vite-plugin-uni').default;
  return {
    plugins: [
      uni(),
      harmony && harmonyVoipSource(source),
    ],
  };
}
