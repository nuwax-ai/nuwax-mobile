import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { homedir } from 'node:os';

const GIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

export function normalizeBranchName(rawRef) {
  const trimmed = String(rawRef ?? '').trim();
  if (!trimmed || trimmed === 'HEAD') return '';
  return trimmed.replace(/^refs\/(?:heads|tags)\//, '');
}

export function formatBuildTime(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hour = pad(date.getHours());
  const minute = pad(date.getMinutes());
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absOffset = Math.abs(offsetMinutes);
  const offsetHour = pad(Math.floor(absOffset / 60));
  const offsetMinute = pad(absOffset % 60);
  return `${year}-${month}-${day} ${hour}:${minute} ${sign}${offsetHour}:${offsetMinute}`;
}

function defaultRunGit(source, args) {
  try {
    const result = spawnSync('git', args, {
      cwd: source,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    });
    if (result.error || result.status !== 0) return '';
    return String(result.stdout ?? '').replace(/[\r\n]+$/, '');
  } catch (_e) {
    return '';
  }
}

export function collectBuildInfo(source, env = process.env, options = {}) {
  const runGit = typeof options.runGit === 'function'
    ? options.runGit
    : (args) => defaultRunGit(source, args);

  const gitCommitRaw = String(runGit(['rev-parse', 'HEAD']) ?? '').trim();
  const envCommitRaw = String(env.GITHUB_SHA ?? '').trim();
  const commit = GIT_SHA_RE.test(gitCommitRaw)
    ? gitCommitRaw
    : (GIT_SHA_RE.test(envCommitRaw) ? envCommitRaw : '');

  const envBranch = normalizeBranchName(env.GITHUB_REF_NAME || env.GITHUB_REF);
  const branch = envBranch || normalizeBranchName(runGit(['symbolic-ref', '--short', 'HEAD']));

  const isCi = Boolean(
    String(env.GITHUB_RUN_NUMBER ?? '').trim() || String(env.MOBILE_BUILD ?? '').trim(),
  );
  const porcelain = String(runGit(['status', '--porcelain', '--untracked-files=no']) ?? '');
  let dirty = false;
  for (const rawLine of porcelain.split(/\r?\n/)) {
    if (!rawLine) continue;
    const entry = rawLine.length >= 4 ? rawLine.slice(3).trim() : rawLine.trim();
    if (!entry) continue;
    const unquoted = entry.replace(/^"(.*)"$/, '$1');
    if (isCi && unquoted === 'manifest.json') continue;
    dirty = true;
    break;
  }

  return {
    commit,
    branch,
    dirty,
    buildTime: formatBuildTime(options.now ?? new Date()),
    ciRun: String(env.GITHUB_RUN_NUMBER ?? '').trim(),
    kind: String(env.MOBILE_KIND ?? env.UNI_APP_PACK_TYPE ?? '').trim(),
  };
}

export function renderBuildInfoModule(info) {
  return [
    '/**',
    ' * 构建元信息：编译期由 vite.config.mjs 注入。',
    ' */',
    `export const BUILD_GIT_COMMIT: string = ${JSON.stringify(String(info.commit ?? ''))};`,
    `export const BUILD_GIT_BRANCH: string = ${JSON.stringify(String(info.branch ?? ''))};`,
    `export const BUILD_GIT_DIRTY: boolean = ${Boolean(info.dirty)};`,
    `export const BUILD_TIME: string = ${JSON.stringify(String(info.buildTime ?? ''))};`,
    `export const BUILD_CI_RUN: string = ${JSON.stringify(String(info.ciRun ?? ''))};`,
    `export const BUILD_KIND: string = ${JSON.stringify(String(info.kind ?? ''))};`,
    '',
  ].join('\n');
}

function normalizeModulePath(filePath) {
  return String(filePath ?? '').replace(/\\/g, '/');
}

export function createBuildInfoPlugin(source, env = process.env, options = {}) {
  const target = resolve(source, 'constants/buildInfo.uts');
  const targetPaths = new Set([normalizeModulePath(target)]);
  try {
    targetPaths.add(normalizeModulePath(realpathSync(target)));
  } catch (_e) {
    // 临时测试目录可能不存在 constants/buildInfo.uts。
  }
  const rendered = renderBuildInfoModule(collectBuildInfo(source, env, options));

  return {
    name: 'nuwax-build-info',
    enforce: 'pre',
    transform(_code, id) {
      if (!id || id.startsWith('\0')) return null;
      const cleanId = normalizeModulePath(id.split('?')[0]);
      if (!cleanId.endsWith('/constants/buildInfo.uts')) return null;
      if (targetPaths.has(cleanId)) {
        return { code: rendered, map: null };
      }
      try {
        if (targetPaths.has(normalizeModulePath(realpathSync(cleanId)))) {
          return { code: rendered, map: null };
        }
      } catch (_e) {
        return null;
      }
      return null;
    },
  };
}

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
  const iosPackMode = iosCloudPackMode(process.env);
  if (needsOfflineH5(process.env)) prepareOfflineH5(source);
  if (iosPackMode) prepareIosCloudPack(source);
  if (harmony && process.env.NUWAX_CI_HARMONY_EXPORT !== '1') {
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
      createBuildInfoPlugin(source),
      uni(),
      harmony && harmonyVoipSource(source),
    ],
  };
}
