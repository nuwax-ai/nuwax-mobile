#!/usr/bin/env node
/**
 * 清理仓库 out/ 下的历史安装包与一次性 Agent 临时验证目录，防止磁盘膨胀。
 *
 * 保护策略：
 * - 永久保留离线 SDK 与原生音频库缓存（ios-sdk、harmony-native-audio-rtc）。
 * - 通过 lsof 跳过当前有进程打开/驻留的目录（如进行中的构建、真机或 soak 验证）。
 * - 托管目录按前缀保留最新 N 份产物（默认 2 份）并同步清理伴生 .sha256 / .json。
 * - 未知临时目录（scratch）超过 TTL 自动淘汰；--all-scratch 立即清理全部非活跃临时目录。
 * - 总容量超过预算（默认 8 GB）时，按最旧优先淘汰非活跃临时目录与多余旧包。
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROTECTED_DIRS = new Set([
  'ios-sdk',
  'harmony-native-audio-rtc',
]);

export const MANAGED_DIRS = new Set([
  'ios-packages',
  'perf-packages',
  'ios-hx',
]);

export const REBUILDABLE_DIRS = new Set([
  'ios-host',
  'ios-host-derived',
  'ios-host-tester',
  'ios-host-tester-derived',
  'ios-host-perf',
  'ios-host-perf-derived',
  'ios-host-production',
  'ios-host-production-derived',
  'ios-share',
  'ios-share-build',
  'ios-share-derived',
  'ios-share-perf',
  'ios-broadcast',
  'android-custom-base',
  'voip-business-qa-project',
  'voip-native-work',
  'voip-device-ios',
  'voip-device-project',
  'voip-android-policy-tests',
  'voice-note-live-activity-build',
]);

const IOS_PACKAGE_PREFIXES = [
  'Nuwax-iOS-AppStore-',
  'Nuwax-iOS-Perf-',
  'Nuwax-iOS-Test-',
  'iOS_debug-hx-',
  'iOS_debug-',
];

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 || index === 0 ? value.toFixed(index === 0 ? 0 : 1) : value.toFixed(2)} ${units[index]}`;
}

export function detectActiveEntries(outDir) {
  const active = new Set();
  if (!existsSync(outDir)) return active;
  let resolved;
  try {
    resolved = realpathSync(outDir);
  } catch {
    resolved = path.resolve(outDir);
  }
  const prefixes = [...new Set([path.resolve(outDir), resolved])].map((dir) =>
    dir.endsWith(path.sep) ? dir : `${dir}${path.sep}`,
  );
  try {
    const stdout = execFileSync('lsof', ['-nP', '-Fn'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const line of stdout.split('\n')) {
      if (!line.startsWith('n')) continue;
      const target = line.slice(1);
      for (const prefix of prefixes) {
        if (!target.startsWith(prefix)) continue;
        const rest = target.slice(prefix.length);
        const top = rest.split(path.sep)[0];
        if (top) active.add(top);
        break;
      }
    }
  } catch {
    // 非 macOS/Linux 或权限受限时退化为仅按 TTL 保护。
  }
  return active;
}

function measurePathBytes(target) {
  try {
    const stat = lstatSync(target);
    if (!stat.isDirectory()) return stat.size;
  } catch {
    return 0;
  }
  try {
    const out = execFileSync('du', ['-sk', target], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const kb = Number.parseInt(out.trim().split(/\s+/)[0], 10);
    if (Number.isFinite(kb) && kb >= 0) return kb * 1024;
  } catch {
    // fallback below
  }
  let total = 0;
  const stack = [target];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      try {
        const st = lstatSync(full);
        if (st.isDirectory()) stack.push(full);
        else total += st.size;
      } catch {
        // ignore vanishing files
      }
    }
  }
  return total;
}

function newestMtimeMs(target) {
  let latest = 0;
  try {
    const st = lstatSync(target);
    latest = st.mtimeMs;
    if (!st.isDirectory()) return latest;
  } catch {
    return 0;
  }
  // 扫描顶层与一层子项即可覆盖日志与最新写入，避免全树遍历大目录。
  try {
    for (const entry of readdirSync(target, { withFileTypes: true })) {
      const full = path.join(target, entry.name);
      try {
        const st = lstatSync(full);
        if (st.mtimeMs > latest) latest = st.mtimeMs;
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
  return latest;
}

function matchIosPackagePrefix(filename) {
  if (!filename.endsWith('.ipa') || filename.endsWith('-latest.ipa')) return null;
  for (const prefix of IOS_PACKAGE_PREFIXES) {
    if (filename.startsWith(prefix)) return prefix;
  }
  return null;
}

function collectLatestTargets(dir) {
  const pinned = new Set();
  if (!existsSync(dir)) return pinned;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isSymbolicLink() || !entry.name.endsWith('-latest.ipa')) continue;
    try {
      const linkTarget = readlinkSync(path.join(dir, entry.name));
      const base = path.basename(linkTarget);
      if (existsSync(path.join(dir, base))) pinned.add(base);
    } catch {
      // ignore broken symlink
    }
  }
  return pinned;
}

function removeEntry(target, dryRun) {
  const bytes = measurePathBytes(target);
  if (!dryRun) {
    rmSync(target, { recursive: true, force: true });
  }
  return bytes;
}

function planIosPackagesCleanup(dir, keepPackages, nowMs, ttlMs) {
  if (!existsSync(dir)) return { deletions: [], extraCandidates: [] };
  const pinned = collectLatestTargets(dir);
  const groups = new Map();
  const entries = readdirSync(dir, { withFileTypes: true });
  const existingNames = new Set(entries.map((entry) => entry.name));
  const deletions = [];

  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.name.startsWith('.ios-package.') && entry.isDirectory()) {
      if (nowMs - newestMtimeMs(full) >= ttlMs) {
        deletions.push({ path: full, reason: 'stale-stage' });
      }
      continue;
    }
    const prefix = matchIosPackagePrefix(entry.name);
    if (!prefix) continue;
    let mtimeMs = 0;
    try {
      mtimeMs = lstatSync(full).mtimeMs;
    } catch {
      continue;
    }
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push({ name: entry.name, path: full, mtimeMs, pinned: pinned.has(entry.name) });
  }

  const extraCandidates = [];
  for (const [, list] of groups) {
    list.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
    const pinnedCount = list.filter((item) => item.pinned).length;
    let nonPinnedQuota = Math.max(0, keepPackages - pinnedCount);
    let keptTotal = pinnedCount;
    for (const item of list) {
      if (item.pinned) continue;
      if (nonPinnedQuota > 0) {
        nonPinnedQuota -= 1;
        keptTotal += 1;
        // 预算超限时，只允许淘汰超过 1 份的非固定包。
        if (keptTotal > 1) {
          extraCandidates.push(item);
        }
        continue;
      }
      deletions.push({ path: item.path, reason: 'old-ipa' });
      for (const ext of ['.sha256', '.json']) {
        const companion = `${item.name}${ext}`;
        if (existingNames.has(companion)) {
          deletions.push({ path: path.join(dir, companion), reason: 'old-ipa-meta' });
        }
      }
    }
  }

  return { deletions, extraCandidates };
}

function planPerfPackagesCleanup(dir, keepPackages, deep) {
  if (!existsSync(dir)) return { deletions: [], extraCandidates: [] };
  const deletions = [];
  const runs = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.name === 'work') {
      if (deep) deletions.push({ path: full, reason: 'deep-build-cache' });
      continue;
    }
    if (entry.name === '.lock') continue;
    if (/^\d{8}-\d{6}-/.test(entry.name) && entry.isDirectory()) {
      runs.push({ name: entry.name, path: full, mtimeMs: newestMtimeMs(full) });
    }
  }
  runs.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  const extraCandidates = [];
  runs.forEach((item, index) => {
    if (index >= keepPackages) {
      deletions.push({ path: item.path, reason: 'old-perf-run' });
    } else if (index >= 1) {
      extraCandidates.push(item);
    }
  });
  return { deletions, extraCandidates };
}

function planIosHxCleanup(dir, nowMs, ttlMs) {
  if (!existsSync(dir)) return [];
  const deletions = [];
  const patches = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.name === 'ipa-stage' && entry.isDirectory()) {
      if (nowMs - newestMtimeMs(full) >= ttlMs) {
        deletions.push({ path: full, reason: 'stale-stage' });
      }
      continue;
    }
    if (entry.name.startsWith('absorbed-native-patches-')) {
      patches.push({ name: entry.name, path: full, mtimeMs: newestMtimeMs(full) });
    }
  }
  patches.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  for (const item of patches.slice(1)) {
    deletions.push({ path: item.path, reason: 'old-native-patch-backup' });
  }
  return deletions;
}

export function cleanOut(options = {}) {
  const {
    outDir,
    dryRun = false,
    auto = false,
    deep = false,
    allScratch = false,
    keepPackages = Number.parseInt(process.env.NUWAX_OUT_KEEP_PACKAGES || '2', 10) || 2,
    scratchTtlMinutes = auto ? 120 : 30,
    buildTtlDays = 7,
    maxGb = Number.parseFloat(process.env.NUWAX_OUT_MAX_GB || '8'),
    nowMs = Date.now(),
    detectActive = detectActiveEntries,
  } = options;

  const report = {
    outDir,
    dryRun,
    removed: [],
    skippedActive: [],
    protectedDirs: [],
    freedBytes: 0,
    remainingBytes: 0,
  };

  if (!outDir || !existsSync(outDir)) return report;

  const active = detectActive(outDir);
  const scratchTtlMs = Math.max(0, scratchTtlMinutes) * 60 * 1000;
  const buildTtlMs = Math.max(0, buildTtlDays) * 24 * 60 * 60 * 1000;
  const removedPaths = new Set();

  const applyDelete = (target, reason) => {
    if (removedPaths.has(target) || !existsSync(target)) return 0;
    const bytes = removeEntry(target, dryRun);
    removedPaths.add(target);
    report.removed.push({
      path: path.relative(outDir, target) || path.basename(target),
      bytes,
      reason,
    });
    report.freedBytes += bytes;
    return bytes;
  };

  const survivingScratch = [];
  const extraPackageCandidates = [];

  for (const entry of readdirSync(outDir, { withFileTypes: true })) {
    const name = entry.name;
    if (name === '.DS_Store') continue;
    const full = path.join(outDir, name);

    if (PROTECTED_DIRS.has(name)) {
      report.protectedDirs.push(name);
      continue;
    }

    if (active.has(name)) {
      report.skippedActive.push(name);
      continue;
    }

    if (name === 'ios-packages') {
      const { deletions, extraCandidates } = planIosPackagesCleanup(full, keepPackages, nowMs, scratchTtlMs);
      for (const item of deletions) applyDelete(item.path, item.reason);
      for (const item of extraCandidates) extraPackageCandidates.push({ ...item, dir: full });
      continue;
    }

    if (name === 'perf-packages') {
      const { deletions, extraCandidates } = planPerfPackagesCleanup(full, keepPackages, deep);
      for (const item of deletions) applyDelete(item.path, item.reason);
      for (const item of extraCandidates) extraPackageCandidates.push({ ...item, dir: full });
      continue;
    }

    if (name === 'ios-hx') {
      for (const item of planIosHxCleanup(full, nowMs, scratchTtlMs)) {
        applyDelete(item.path, item.reason);
      }
      continue;
    }

    if (REBUILDABLE_DIRS.has(name)) {
      const ageMs = nowMs - newestMtimeMs(full);
      if (deep || (buildTtlMs > 0 && ageMs >= buildTtlMs)) {
        applyDelete(full, deep ? 'deep-build-cache' : 'expired-build-cache');
      }
      continue;
    }

    // 未知顶层目录/文件：视为一次性 Agent 验证或临时 scratch 产物。
    const mtimeMs = newestMtimeMs(full);
    const ageMs = nowMs - mtimeMs;
    if (allScratch || ageMs >= scratchTtlMs) {
      applyDelete(full, allScratch ? 'scratch' : 'expired-scratch');
    } else {
      survivingScratch.push({ name, path: full, mtimeMs });
    }
  }

  // 容量预算兜底：统计非受保护目录体积，超限时按最旧优先继续淘汰非活跃临时目录与冗余旧包。
  const budgetBytes = Number.isFinite(maxGb) && maxGb > 0 ? maxGb * 1024 * 1024 * 1024 : 0;
  const computeNonProtectedBytes = () => {
    let total = 0;
    for (const entry of readdirSync(outDir, { withFileTypes: true })) {
      if (entry.name === '.DS_Store' || PROTECTED_DIRS.has(entry.name)) continue;
      const full = path.join(outDir, entry.name);
      if (removedPaths.has(full)) continue;
      total += measurePathBytes(full);
    }
    if (dryRun) {
      // dryRun 时子目录内计划删除的体积需要从父目录统计中扣除。
      for (const item of report.removed) {
        if (item.path.includes(path.sep)) total = Math.max(0, total - item.bytes);
      }
    }
    return total;
  };

  let remaining = computeNonProtectedBytes();
  if (budgetBytes > 0 && remaining > budgetBytes) {
    survivingScratch.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const item of survivingScratch) {
      if (remaining <= budgetBytes) break;
      const freed = applyDelete(item.path, 'budget-evict-scratch');
      remaining = Math.max(0, remaining - freed);
    }
    if (remaining > budgetBytes) {
      extraPackageCandidates.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const item of extraPackageCandidates) {
        if (remaining <= budgetBytes) break;
        const freed = applyDelete(item.path, 'budget-evict-package');
        remaining = Math.max(0, remaining - freed);
        if (item.path.endsWith('.ipa')) {
          for (const ext of ['.sha256', '.json']) {
            const companion = `${item.path}${ext}`;
            if (existsSync(companion)) {
              const metaFreed = applyDelete(companion, 'budget-evict-package-meta');
              remaining = Math.max(0, remaining - metaFreed);
            }
          }
        }
      }
    }
  }

  report.remainingBytes = remaining;
  return report;
}

function parseCliArgs(argv) {
  const opts = {
    dryRun: false,
    auto: false,
    deep: false,
    allScratch: false,
    quiet: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--auto') opts.auto = true;
    else if (arg === '--deep') opts.deep = true;
    else if (arg === '--all-scratch') opts.allScratch = true;
    else if (arg === '--quiet') opts.quiet = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--keep-packages' && argv[i + 1]) {
      opts.keepPackages = Number.parseInt(argv[++i], 10);
    } else if (arg === '--ttl-minutes' && argv[i + 1]) {
      opts.scratchTtlMinutes = Number.parseFloat(argv[++i]);
    } else if (arg === '--max-gb' && argv[i + 1]) {
      opts.maxGb = Number.parseFloat(argv[++i]);
    } else if (arg === '--help' || arg === '-h') {
      console.log(`用法: node scripts/clean-out.mjs [选项]
  --dry-run            仅预览，不删除任何文件
  --auto               打包后自动模式（临时目录 TTL=120 分钟，保护增量编译缓存）
  --all-scratch        立即清理所有非活跃的临时验证目录（无视 TTL）
  --deep               同时清理可重建的 Xcode/Gradle 增量宿主与 DerivedData 缓存
  --keep-packages N    每种包前缀保留最新 N 份（默认 2，或 NUWAX_OUT_KEEP_PACKAGES）
  --ttl-minutes N      未知临时目录保留窗口（默认手动 30 / 自动 120 分钟）
  --max-gb N           非受保护目录总容量上限 GB（默认 8，0 表示不限）
  --quiet              仅在有清理动作时输出一行摘要
  --json               输出 JSON 报告`);
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return opts;
}

function main() {
  if (process.env.NUWAX_OUT_SKIP_AUTO_CLEAN === '1' && process.argv.includes('--auto')) {
    return;
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const opts = parseCliArgs(process.argv.slice(2));
  const report = cleanOut({ ...opts, outDir: path.join(root, 'out') });
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (opts.quiet && report.removed.length === 0) return;
  const verb = report.dryRun ? '计划清理' : '已清理';
  console.log(
    `[clean-out] ${verb} ${report.removed.length} 项，释放 ${formatBytes(report.freedBytes)}，out/ 非受保护剩余约 ${formatBytes(report.remainingBytes)}` +
      (report.skippedActive.length ? `；跳过活跃目录: ${report.skippedActive.join(', ')}` : ''),
  );
  if (!opts.quiet) {
    for (const item of report.removed) {
      console.log(`  - ${item.path} (${formatBytes(item.bytes)}, ${item.reason})`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
