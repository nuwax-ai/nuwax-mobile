#!/usr/bin/env node
/**
 * vitest-diff.mjs —— 两份 vitest JSON 报告做差（主线同步流程的「单测三基线」用）
 *
 * 主线自身带着一批失败用例（改了实现没更新测试），判回归只能做差，不能看失败数。
 *
 * 用法：
 *   node_modules/.bin/vitest run --no-cache --reporter=json --outputFile=/tmp/vitest-now.json
 *   node scripts/vapor/vitest-diff.mjs /tmp/vitest-now.json /tmp/vitest-baseline.json
 *
 * 三基线：主线 tip / 合并前蒸汽 tip / 合并结果。合并结果对两个基线都应「新增失败 0」。
 * 退出码：相对基线有新增失败 → 1；否则 0。
 */
import { readFileSync } from 'node:fs';

const norm = n => n.replace(/.*\/(tests\/)/, '$1');
function load(file) {
  const d = JSON.parse(readFileSync(file, 'utf8'));
  const fails = new Map();
  const suiteFails = [];
  let total = 0;
  for (const r of d.testResults || []) {
    const name = norm(r.name);
    for (const a of r.assertionResults || []) {
      total++;
      if (a.status === 'failed') fails.set(`${name} :: ${a.fullName}`, ((a.failureMessages || [''])[0] || '').split('\n')[0].slice(0, 110));
    }
    // 整个文件加载失败（没有断言结果）也要算进来
    if (r.status === 'failed' && !(r.assertionResults || []).length) suiteFails.push(`${name} :: ${(r.message || '').split('\n')[0].slice(0, 140)}`);
  }
  return { total, fails, suiteFails };
}

const [cur, base] = [load(process.argv[2]), load(process.argv[3])];
console.log(`当前：用例 ${cur.total}，失败 ${cur.fails.size}，加载失败文件 ${cur.suiteFails.length}`);
console.log(`基线：用例 ${base.total}，失败 ${base.fails.size}，加载失败文件 ${base.suiteFails.length}`);
const added = [...cur.fails].filter(([k]) => !base.fails.has(k));
const gone = [...base.fails].filter(([k]) => !cur.fails.has(k));
console.log(`\n相对基线新增失败 ${added.length}：`);
for (const [k, m] of added) console.log(`  + ${k}\n      ${m}`);
console.log(`相对基线消失的失败 ${gone.length}`);
for (const [k] of gone) console.log(`  - ${k}`);
if (cur.suiteFails.length) { console.log('\n当前加载失败的文件：'); for (const s of cur.suiteFails) console.log(`  ${s}`); }
if (added.length || cur.suiteFails.length) process.exit(1);
