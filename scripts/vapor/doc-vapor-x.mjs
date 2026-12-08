#!/usr/bin/env node
/**
 * doc-vapor-x.mjs —— 官方资料里「VDOM 可用、蒸汽（Vapor）为 x」的条目清点 + 业务代码对账（规约 V35）
 *
 * 背景：规约 V01–V33 是 12-02 迁移时整理的，覆盖不到官方兼容表里的全部条目。12-08 逐条复核时，
 * 主线合入的 main.uts 用了 app.mixin + defineMixin（蒸汽不支持）、带 flatten 的 text 用了 lines，
 * 审计都是 0 —— 这类问题只能对着官方的兼容性标注逐项对账。
 *
 * 两条来源，都是 HBuilderX 自带、跟着本机 HX 版本走：
 *   1. 内置文档 docs/** 的兼容性表：带 Android(Vapor) / iOS(Vapor) / HarmonyOS(Vapor) 列，或单元格里
 *      写 "xxx(Vapor): x" 的行（css / component / api / vue / page / collocation）。
 *   2. 类型声明里的 @uniPlatform 注解：unixVer（VDOM）有版本号、unixVaporVer 为 x 的声明（API / 方法 / 字段）。
 *
 * 用法：
 *   node scripts/vapor/doc-vapor-x.mjs                    # 两条来源各有多少条 x，按目录分布
 *   node scripts/vapor/doc-vapor-x.mjs --list <关键字>     # 列出来源 / 标题 / 名称里含关键字的 x 条目
 *   node scripts/vapor/doc-vapor-x.mjs --usage            # 用「业务代码可能用到」的那部分对账，列出命中与处置
 *   环境变量 HBX_ROOT 覆盖 HBuilderX 目录（默认 /Applications/HBuilderX.app/Contents/HBuilderX）
 *
 * 判定口径（docs/vapor/vapor-rules.md V35）：
 *   - 先看它是不是「只在拍平元素上不支持」（css/README.md「不支持拍平的 CSS 属性」那一类）：非拍平元素照常支持，
 *     对账对象是带 flatten 属性的元素（审计 V34）。
 *   - 文档标 x 不等于运行时没有：拿本机蒸汽基座的运行时核实过再下结论（V08、createEditorContextAsync 都是文档 x、
 *     运行时有）。
 *   - 无替代写法的登记为平台限制，写进同步记录的待验证清单，不要硬改。
 *
 * 退出码恒为 0（清点工具，不下结论）。
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const HBX = process.env.HBX_ROOT || '/Applications/HBuilderX.app/Contents/HBuilderX';
const DOCS = path.join(HBX, 'plugins/hbuilderx-ai-chat/uni-agent/knowledges/uni-app-x/docs');
const TYPES = path.join(HBX, 'plugins/hbuilderx-language-services/builtin-dts/uniappx/node_modules/@dcloudio/uni-app-x/types');
const APP_PLATFORMS = ['android', 'ios', 'harmony'];

function parseArgs(argv) {
  const opts = { list: [], usage: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--list') opts.list.push(argv[++i]);
    else if (a === '--usage') opts.usage = true;
    else { console.error(`未知参数：${a}（--list <关键字> | --usage）`); process.exit(2); }
  }
  return opts;
}

const walk = d => readdirSync(d).flatMap(n => { const p = path.join(d, n); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.md') || p.endsWith('.d.ts') ? [p] : []; });
const dirOf = rel => rel.split(path.sep)[0];

/* ------------------------- 来源 1：内置文档的兼容性表 ------------------------- */

function docRows(root) {
  const rows = [];
  for (const f of walk(root)) {
    const rel = path.relative(root, f).split(path.sep).join('/');
    if (!/^(css|component|api|vue|page\.md|collocation|uts)\b/.test(rel)) continue;
    let header = null; // 当前表的表头；只有带 Vapor 列的表才保留
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      if (!/^\|/.test(line)) { header = null; continue; } // 表结束
      const cells = line.split('|').slice(1, -1).map(s => s.trim());
      if (cells.every(s => /^:?-+:?$/.test(s))) { // 表头下的分隔行：判定这张表有没有 Vapor 列
        if (!header || !header.some(s => /Vapor/.test(s))) header = null;
        continue;
      }
      if (!header) { header = cells; continue; }
      const hit = new Set();
      // 列形态：| 名称 | Android(Vapor) | iOS(Vapor) | HarmonyOS(Vapor) |
      header.forEach((h, k) => { if (/Vapor/.test(h) && /^x$/i.test(cells[k] || '')) hit.add(h.replace(/\s*/g, '')); });
      // 单元格形态：Web: 4.0; Android(Vapor): x; iOS(Vapor): 5.11
      for (const c of cells) for (const m of c.matchAll(/([\w-]+\s*\(Vapor\))\s*:\s*x\b/g)) hit.add(m[1].replace(/\s*/g, ''));
      if (hit.size) rows.push({ src: 'doc', where: rel, name: cells[0], platforms: [...hit].join(' '), note: (cells[cells.length - 1] || '').slice(0, 90) });
    }
  }
  return rows;
}

/* ------------------------- 来源 2：类型声明的 @uniPlatform 注解 ------------------------- */

function typeRows(root) {
  const rows = [];
  if (!existsSync(root)) return rows;
  for (const f of walk(root)) {
    if (!f.endsWith('.d.ts')) continue;
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/\/\*\*[\s\S]*?\*\//g)) {
      const c = m[0];
      const at = c.indexOf('@uniPlatform');
      if (at < 0) continue;
      const body = c.slice(at).split('\n').map(l => l.replace(/^\s*\*\s?/, '')).join('\n');
      const hits = [];
      for (const p of APP_PLATFORMS) {
        const pm = body.match(new RegExp(`"${p}"\\s*:\\s*\\{([^{}]*)\\}`));
        if (!pm) continue;
        const vapor = (pm[1].match(/"unixVaporVer"\s*:\s*"([^"]*)"/) || [])[1];
        const vdom = (pm[1].match(/"unixVer"\s*:\s*"([^"]*)"/) || [])[1];
        if (vapor === 'x' && vdom && vdom !== 'x') hits.push(`${p}(vapor x / vdom ${vdom})`);
      }
      if (!hits.length) continue;
      const after = text.slice(m.index + c.length, m.index + c.length + 300).split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('*') && !s.startsWith('//'));
      const first = c.split('\n').map(s => s.trim().replace(/^\*+\/?/, '').replace(/\/\*\*+/, '').trim()).find(s => s && !s.startsWith('@')) || '';
      rows.push({ src: 'types', where: path.relative(root, f).split(path.sep).join('/'), name: (after[0] || '').slice(0, 100), platforms: hits.join(' '), note: first.slice(0, 90) });
    }
  }
  return rows;
}

/* ------------------------- 业务代码对账（人工整理的一张表） ------------------------- */

// 每条：label、匹配正则、处置（对账结论，2026-12-08）。只收「VDOM 可用、蒸汽为 x 且业务代码可能用到」的；
// DrawableContext / getDrawableContext 是 V17，uts/utsactivitycallback 的原生回调是 V10，不重复列。
const USAGE_CHECKS = [
  ['mixin / 全局注册：defineMixin、app.mixin、app.use、globalProperties、$forceUpdate（三端蒸汽 x）',
    /\bdefineMixin\s*\(|\.\s*!?\s*mixin\s*\(|\bapp\s*\.\s*use\s*\(|\bglobalProperties\b|\$forceUpdate\s*\(/,
    '审计 V02（error）。页面级钩子改 uni.onAppRoute（三端蒸汽 5.25+）'],
  ['keep-alive / v-memo / 渲染函数 h() 等（三端蒸汽 x）',
    /<keep-alive|\bKeepAlive\b|\bv-memo\b|\b(cloneVNode|mergeProps|resolveComponent|withDirectives|withModifiers|isVNode)\s*\(/,
    '不支持即编译 / 运行时报错，命中必须改'],
  ['v-html（Android 蒸汽 x）', /\bv-html\b/, 'App 端用 rich-text；只给 H5 / 小程序编译的要包条件编译'],
  ['UniElement DOM 操作 appendChild / insertBefore / removeChild / remove / hasAttribute（三端蒸汽 x）',
    /\.(appendChild|insertBefore|removeChild|hasAttribute)\s*\(/,
    '蒸汽没有可操作的 DOM 树，改模板驱动（v-if / v-for）'],
  ['UniElement.getAttribute / setAttribute / getAnyAttribute / setAnyAttribute（iOS / 鸿蒙蒸汽 x）',
    /\.(getAttribute|setAttribute|getAnyAttribute|setAnyAttribute)\s*\(/,
    '同上；属性值改从数据侧取'],
  ['UniElement.focus / blur（鸿蒙蒸汽 x）', /\.(focus|blur)\(\s*\)/, '鸿蒙蒸汽程序化聚焦待实机确认；不行就只靠用户点按 / :focus 属性'],
  ['UniElement.style.updateStyle / removeProperty、nodeName（鸿蒙蒸汽 x）', /\.updateStyle\s*\(|\.removeProperty\s*\(|\.nodeName\b/, '改 style.setProperty / 从数据侧取'],
  ['uni.getPerformance（三端蒸汽 x）', /getPerformance\s*\(/, '性能采集不用这个 API（utils/diagnostics 走自采）'],
  ['uni.createWorker（Android 蒸汽 x）', /createWorker\s*\(/, 'Android 蒸汽不用 worker'],
  ['uni.createEditorContextAsync（文档标 Android / iOS 蒸汽 x）', /createEditorContextAsync\s*\(/,
    'iOS 5.34 蒸汽运行时有完整实现（success/fail/component 都调），可继续用；Android 蒸汽待实机复验'],
  ['uni.setTabBarItem / showTabBar / hideTabBar / TabBarRedDot / TabBarBadge（鸿蒙蒸汽 x）',
    /(setTabBarItem|showTabBar|hideTabBar|showTabBarRedDot|hideTabBarRedDot|setTabBarBadge|removeTabBarBadge|setTabBarStyle)\s*\(/,
    '鸿蒙蒸汽无原生 tabBar 动态能力：角标 / 隐藏 / 切语言文案都不生效，登记为平台限制'],
  ['showNavigationBarLoading / hideNavigationBarLoading / 下拉刷新 onPullDownRefresh（鸿蒙蒸汽 x）',
    /(show|hide)NavigationBarLoading\s*\(|\bonPullDownRefresh\b|(start|stop)PullDownRefresh\s*\(/,
    '鸿蒙蒸汽无页面级下拉刷新，列表刷新用 scroll-view 的 refresher'],
  ['onResize 的 size 字段（鸿蒙蒸汽 x）', /\.size\.(windowWidth|windowHeight|screenWidth|screenHeight)\b/,
    '取不到时回读 uni.getWindowInfo()（login-form 已按此改）'],
  ['小程序专属页面钩子 onShareAppMessage / onAddToFavorites / onShareTimeline（Android / iOS / 鸿蒙蒸汽 x）',
    /\b(onShareAppMessage|onAddToFavorites|onShareTimeline)\s*\(/,
    'App 上一直是空注册（Android / iOS VDOM 也是 x），照常保留，不用包条件编译'],
  ['image lazy-load / webp（鸿蒙蒸汽 x）', /\blazy-load\b|:webp\b|\swebp\b/, '鸿蒙蒸汽不懒加载，只是多用点流量'],
  ['video 的 show-* / title / *gesture（鸿蒙蒸汽 x）', /<(video)[\s\S]{0,600}?\b(title|show-[a-z-]+|enable-progress-gesture|vslide-gesture(?:-in-fullscreen)?|page-gesture)\s*=/,
    '这些属性只在 Android 分支绑；鸿蒙只有 title（全屏标题）不生效，可接受'],
  ['WebviewContext 的 reload / back / forward / loadData / getContentHeight（Android 蒸汽 x）',
    /\bctx!?\.(reload|back|forward|loadData|getContentHeight)\s*\(/,
    'context 必须经 ensureWebviewContextEvalJS(ById) 取，缺的方法由 utils/webviewContextShim.uts 转发到元素'],
];

function listBusinessFiles() {
  const all = execFileSync('git', ['ls-files'], { cwd: REPO_ROOT }).toString().split('\n')
    .filter(f => /\.(uvue|uts|ts|vue)$/.test(f)
      && /^(App\.uvue|main\.uts|pages\/|subpackages\/|components\/|features\/|utils\/|hooks\/|servers\/|constants\/|types\/|uni_modules\/nuwax-)/.test(f)
      && !/(^|\/)uni_modules\/(?!nuwax-)[^/]+\//.test(f));
  return all.filter(f => existsSync(path.join(REPO_ROOT, f)));
}

function usage() {
  const files = listBusinessFiles();
  let total = 0;
  for (const [label, re, verdict] of USAGE_CHECKS) {
    const hits = [];
    for (const f of files) {
      // 注释行不算；条件编译不在这里求值（审计脚本里 V02 / V34 是按蒸汽包求值的），#ifndef VUE3-VAPOR 里的命中自己看上下文
      readFileSync(path.join(REPO_ROOT, f), 'utf8').split('\n').forEach((l, i) => {
        const t = l.trim();
        if (!/^(\/\/|\/\*|\*)/.test(t) && re.test(l)) hits.push(`${f}:${i + 1}  ${t.slice(0, 110)}`);
      });
    }
    total += hits.length;
    console.log(`\n### ${label} → ${hits.length} 处\n    处置：${verdict}`);
    if (hits.length && hits.length <= 30) console.log(hits.map(h => '    ' + h).join('\n'));
    else if (hits.length) {
      const by = new Map();
      for (const h of hits) { const k = h.split(':')[0]; by.set(k, (by.get(k) || 0) + 1); }
      console.log([...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => `    ${n}\t${k}`).join('\n'));
    }
  }
  console.log(`\n业务文件 ${files.length} 个，命中合计 ${total}。命中不等于问题：字符串里的注入 JS（evalJS）、H5 分支里的 document 调用都算进来，逐条看上下文。`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.usage) { usage(); return; }
  if (!existsSync(DOCS) || !existsSync(TYPES)) { console.error(`找不到 HBuilderX 的文档 / 类型声明（${HBX}），用 HBX_ROOT 指定`); process.exit(2); }
  const rows = [...docRows(DOCS), ...typeRows(TYPES)];
  const count = (src, dir) => rows.filter(r => r.src === src && (dir ? dirOf(r.where) === dir : true)).length;
  console.log(`# 官方资料里「VDOM 可用、蒸汽为 x」的条目（HBuilderX ${HBX}）`);
  const dirs = [...new Set(rows.map(r => `${r.src}:${dirOf(r.where)}`))].sort();
  for (const d of dirs) {
    const [src, dir] = d.split(':');
    console.log(`  ${src.padEnd(5)} ${dir.padEnd(24)} ${count(src, dir)}`);
  }
  if (opts.list.length) {
    const picked = rows.filter(r => opts.list.some(k => `${r.where} ${r.name} ${r.note}`.toLowerCase().includes(k.toLowerCase())));
    console.log(`\n## 含「${opts.list.join(' / ')}」的条目（${picked.length}）`);
    for (const r of picked) console.log(`${r.src}\t${r.where}\t${r.name}\t${r.platforms}\t${r.note}`);
  } else {
    console.log('\n看明细加 --list <关键字>（如 --list css、--list tabBar）；对业务代码对账用 --usage。');
  }
}

main();
