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

export function iosCloudPackMode(env) {
  if (env.UNI_PLATFORM !== 'app' || env.UNI_APP_PLATFORM !== 'ios' || env.UNI_COMPILE_TARGET) return null;
  return ['release', 'debug'].includes(env.UNI_APP_PACK_TYPE) ? env.UNI_APP_PACK_TYPE : null;
}

export function needsOfflineH5(env) {
  return !env.UNI_COMPILE_TARGET && ['app', 'app-android', 'app-ios', 'app-harmony'].includes(env.UNI_PLATFORM);
}

function prepareOfflineH5(source) {
  console.log('[offline-h5] App 编译前自动准备离线资源…');
  const result = spawnSync(process.execPath, [resolve(source, 'scripts/prepare-offline-h5.mjs')], {
    cwd: source, env: process.env, stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('[offline-h5] 离线资源准备失败，请检查上方日志');
}

function prepareIosCloudPack(source, mode) {
  for (const [command, args, label] of [
    ['python3', [resolve(source, 'scripts/voice-note/prepare-live-activity-cloud.py'),
      ...(mode === 'release' ? ['--distribution'] : []), '--retag-version'], '录音扩展签名'],
    ['python3', [resolve(source, 'scripts/ios-broadcast/stage_cloud_profile.py'), mode], '会议广播描述文件'],
  ]) {
    console.log(`[ios-cloud] 自动准备${label}…`);
    const result = spawnSync(command, args, { cwd: source, env: process.env, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`[ios-cloud] ${label}准备失败，请检查上方日志`);
  }
}

export default function config() {
  const harmony = process.env.UNI_PLATFORM === 'app-harmony';
  const source = process.env.UNI_INPUT_DIR ?? import.meta.dirname;
  const iosPackMode = iosCloudPackMode(process.env);
  if (needsOfflineH5(process.env)) prepareOfflineH5(source);
  if (iosPackMode) prepareIosCloudPack(source, iosPackMode);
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
