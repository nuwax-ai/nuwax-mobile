import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanOut } from './clean-out.mjs';

function makeTempOut() {
  const base = mkdtempSync(path.join(os.tmpdir(), 'nuwax-clean-out-'));
  const outDir = path.join(base, 'out');
  mkdirSync(outDir, { recursive: true });
  return { base, outDir };
}

function touchFile(filePath, sizeBytes, mtimeSec) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, Buffer.alloc(sizeBytes, 0x61));
  if (mtimeSec !== undefined) {
    utimesSync(filePath, mtimeSec, mtimeSec);
  }
}

test('保留受保护缓存和活跃进程目录，清理过期临时目录', () => {
  const { base, outDir } = makeTempOut();
  try {
    const nowMs = 1_700_000_000_000;
    const oldSec = (nowMs - 3 * 60 * 60 * 1000) / 1000;
    const freshSec = (nowMs - 5 * 60 * 1000) / 1000;

    touchFile(path.join(outDir, 'ios-sdk', 'sdk.bin'), 2048, oldSec);
    touchFile(path.join(outDir, 'harmony-native-audio-rtc', 'lib.so'), 2048, oldSec);
    touchFile(path.join(outDir, 'active-verify-1228', 'run.log'), 4096, oldSec);
    touchFile(path.join(outDir, 'stale-recv-1228', 'dump.mp4'), 8192, oldSec);
    utimesSync(path.join(outDir, 'stale-recv-1228'), oldSec, oldSec);
    touchFile(path.join(outDir, 'fresh-verify-1228', 'run.log'), 1024, freshSec);
    utimesSync(path.join(outDir, 'fresh-verify-1228'), freshSec, freshSec);

    const report = cleanOut({
      outDir,
      auto: true,
      nowMs,
      maxGb: 0,
      detectActive: () => new Set(['active-verify-1228']),
    });

    assert.equal(existsSync(path.join(outDir, 'ios-sdk')), true);
    assert.equal(existsSync(path.join(outDir, 'harmony-native-audio-rtc')), true);
    assert.equal(existsSync(path.join(outDir, 'active-verify-1228')), true);
    assert.equal(existsSync(path.join(outDir, 'fresh-verify-1228')), true);
    assert.equal(existsSync(path.join(outDir, 'stale-recv-1228')), false);
    assert.deepEqual(report.skippedActive, ['active-verify-1228']);
    assert.deepEqual(
      report.removed.map((item) => item.path),
      ['stale-recv-1228'],
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('ios-packages 按前缀仅保留最新 N 份及 latest 软链目标，并同步清理伴生元数据', () => {
  const { base, outDir } = makeTempOut();
  try {
    const nowMs = 1_700_000_000_000;
    const pkgDir = path.join(outDir, 'ios-packages');
    const names = [
      'Nuwax-iOS-Test-20261225-100000.ipa',
      'Nuwax-iOS-Test-20261226-100000.ipa',
      'Nuwax-iOS-Test-20261227-100000.ipa',
      'Nuwax-iOS-Test-20261228-100000.ipa',
    ];
    names.forEach((name, idx) => {
      const ts = (nowMs - (10 - idx) * 3600 * 1000) / 1000;
      touchFile(path.join(pkgDir, name), 4096, ts);
      touchFile(path.join(pkgDir, `${name}.sha256`), 64, ts);
      touchFile(path.join(pkgDir, `${name}.json`), 64, ts);
    });
    // 软链刻意指向最旧的一份，验证软链目标绝不会被删
    symlinkSync(names[0], path.join(pkgDir, 'Nuwax-iOS-Test-latest.ipa'));

    cleanOut({
      outDir,
      keepPackages: 2,
      nowMs,
      maxGb: 0,
      detectActive: () => new Set(),
    });

    assert.equal(existsSync(path.join(pkgDir, names[0])), true, 'latest 软链目标必须保留');
    assert.equal(existsSync(path.join(pkgDir, names[3])), true, '最新一份保留');
    assert.equal(existsSync(path.join(pkgDir, names[2])), false, '超额旧包已删除');
    assert.equal(existsSync(path.join(pkgDir, `${names[2]}.sha256`)), false, '伴生 sha256 已删除');
    assert.equal(existsSync(path.join(pkgDir, `${names[2]}.json`)), false, '伴生 json 已删除');
    assert.equal(existsSync(path.join(pkgDir, names[1])), false, '更旧包已删除');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('超出容量预算时优先淘汰未过期的非活跃临时目录，dryRun 不改动文件', () => {
  const { base, outDir } = makeTempOut();
  try {
    const nowMs = 1_700_000_000_000;
    const recent1 = (nowMs - 10 * 60 * 1000) / 1000;
    const recent2 = (nowMs - 5 * 60 * 1000) / 1000;
    touchFile(path.join(outDir, 'scratch-older', 'a.bin'), 200 * 1024, recent1);
    utimesSync(path.join(outDir, 'scratch-older'), recent1, recent1);
    touchFile(path.join(outDir, 'scratch-newer', 'b.bin'), 200 * 1024, recent2);
    utimesSync(path.join(outDir, 'scratch-newer'), recent2, recent2);

    const dry = cleanOut({
      outDir,
      dryRun: true,
      nowMs,
      scratchTtlMinutes: 120,
      maxGb: 0.00025, // ~256 KB
      detectActive: () => new Set(),
    });
    assert.equal(dry.removed.length, 1);
    assert.equal(dry.removed[0].path, 'scratch-older');
    assert.equal(dry.removed[0].reason, 'budget-evict-scratch');
    assert.equal(existsSync(path.join(outDir, 'scratch-older')), true, 'dryRun 不应删除文件');

    const real = cleanOut({
      outDir,
      dryRun: false,
      nowMs,
      scratchTtlMinutes: 120,
      maxGb: 0.00025,
      detectActive: () => new Set(),
    });
    assert.equal(real.removed.length, 1);
    assert.equal(existsSync(path.join(outDir, 'scratch-older')), false);
    assert.equal(existsSync(path.join(outDir, 'scratch-newer')), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('--deep 清理可重建的增量宿主与 DerivedData 缓存但保留受保护 SDK', () => {
  const { base, outDir } = makeTempOut();
  try {
    const nowMs = 1_700_000_000_000;
    const freshSec = (nowMs - 1000) / 1000;
    touchFile(path.join(outDir, 'ios-host-tester', 'proj.pbxproj'), 1024, freshSec);
    touchFile(path.join(outDir, 'ios-host-tester-derived', 'build.db'), 1024, freshSec);
    touchFile(path.join(outDir, 'perf-packages', 'work', 'cache.bin'), 1024, freshSec);
    touchFile(path.join(outDir, 'ios-sdk', 'sdk.bin'), 1024, freshSec);

    cleanOut({
      outDir,
      deep: true,
      nowMs,
      maxGb: 0,
      detectActive: () => new Set(),
    });

    assert.equal(existsSync(path.join(outDir, 'ios-host-tester')), false);
    assert.equal(existsSync(path.join(outDir, 'ios-host-tester-derived')), false);
    assert.equal(existsSync(path.join(outDir, 'perf-packages', 'work')), false);
    assert.equal(existsSync(path.join(outDir, 'ios-sdk')), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
