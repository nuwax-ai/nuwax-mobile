import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { homedir } from 'node:os';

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

// 云端的实际运行库仍需下载成品核对。此处只检查本次提交使用的编译器。
export function checkCloudCompiler(source, env) {
  if (env.UNI_COMPILE_TARGET || !['release', 'debug'].includes(env.UNI_APP_PACK_TYPE)) return;
  const platform = env.UNI_PLATFORM === 'app' ? env.UNI_APP_PLATFORM : env.UNI_PLATFORM;
  if (!['android', 'ios', 'app-android', 'app-ios'].includes(platform)) return;
  const locked = execFileSync(process.execPath, [
    resolve(source, 'scripts/resolve-package-profile.mjs'), 'locked-sdk',
  ], { encoding: 'utf8' }).trim();
  if (env.UNI_COMPILER_VERSION !== locked) {
    throw new Error(`[cloud] HBuilderX 编译器 ${env.UNI_COMPILER_VERSION || '未知'} 与分支锁定的 SDK ${locked} 不一致，请切换版本后再打包`);
  }
}

export function needsOfflineH5(env) {
  return !env.UNI_COMPILE_TARGET && ['app', 'app-android', 'app-ios', 'app-harmony'].includes(env.UNI_PLATFORM);
}

export function iosCloudPrepSteps(source, mode) {
  return [
    ['python3', [resolve(source, 'scripts/voice-note/prepare-live-activity-cloud.py'),
      ...(mode === 'release' ? ['--distribution'] : []), '--retag-version'], '录音扩展签名'],
    ['python3', [resolve(source, 'scripts/ios-broadcast/stage_cloud_profile.py'), mode], '会议广播描述文件'],
    ['python3', [resolve(source, 'scripts/ios-share/prepare_cloud.py'),
      '--mode', mode === 'release' ? 'distribution' : 'development'], '分享扩展签名'],
  ];
}

function prepareOfflineH5(source) {
  console.log('[offline-h5] App 编译前自动准备离线资源…');
  const result = spawnSync(process.execPath, [resolve(source, 'scripts/prepare-offline-h5.mjs')], {
    cwd: source, env: process.env, stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('[offline-h5] 离线资源准备失败，请检查上方日志');
}

function prepareIosCloudPack(source) {
  const dataDir = process.env.NUWAX_IOS_USER_DATA_PATH || process.env.USER_DATA_PATH || resolve(homedir(), 'Library/Application Support/HBuilder X');
  const selected = spawnSync('python3', [resolve(source, 'scripts/ios-broadcast/selected_cloud_mode.py'), source, dataDir], {
    cwd: source, env: process.env, encoding: 'utf8',
  });
  if (selected.error) throw selected.error;
  if (selected.status !== 0) throw new Error(selected.stderr.trim() || '[ios-cloud] 无法确认主 App 签名类型');
  const mode = selected.stdout.trim();
  if (!['debug', 'release'].includes(mode)) throw new Error('[ios-cloud] 无法确认主 App 签名类型');
  console.log(`[ios-cloud] 根据主 App 描述文件选择${mode === 'debug' ? '开发' : '发行'}扩展签名。`);
  for (const [command, args, label] of iosCloudPrepSteps(source, mode)) {
    console.log(`[ios-cloud] 自动准备${label}…`);
    const result = spawnSync(command, args, { cwd: source, env: process.env, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`[ios-cloud] ${label}准备失败，请检查上方日志`);
  }
  const verify = spawnSync('python3', [resolve(source, 'scripts/ios-broadcast/selected_cloud_mode.py'), source, dataDir, '--verify'], {
    cwd: source, env: process.env, encoding: 'utf8',
  });
  if (verify.error) throw verify.error;
  if (verify.status !== 0 || verify.stdout.trim() !== mode) {
    throw new Error(verify.stderr.trim() || '[ios-cloud] 主 App 或扩展签名发生变化，请重新打包');
  }
  console.log('[ios-cloud] 主 App 与录音、会议、分享扩展的描述文件已对齐。');
}

export default function config() {
  const harmony = process.env.UNI_PLATFORM === 'app-harmony';
  const source = process.env.UNI_INPUT_DIR ?? import.meta.dirname;
  checkCloudCompiler(source, process.env);
  const iosPackMode = iosCloudPackMode(process.env);
  if (needsOfflineH5(process.env)) prepareOfflineH5(source);
  if (iosPackMode) prepareIosCloudPack(source);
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
