#!/usr/bin/env node
// 标准调试基座缺类清点：uts 插件在标准基座上运行时，基座只加载各插件自己的 classes.dex，
// 插件声明的三方 AAR（core-telecom / LiveKit / QuickJS / SmartRefreshLayout …）都不在。
// 这里按「插件 dex 引用了、但基座 APK + Android 框架 + 其它插件 dex 里都没有的类」逐插件列出来，
// 并单列 -CC / -EL（D8 脱糖伴生类，Android 17 起启动类路径里已没有）。
//
// 用法：
//   node scripts/vapor/standard-base-missing-classes.mjs <base.apk> [--plugins <dir>] [--boot <dir>]
//       --plugins  放各插件 classes.dex 的目录（文件名 = 插件名.dex）；默认取
//                  <仓库>/unpackage/dist/dev/app-android/uni_modules/*/utssdk/app-android/classes.dex
//       --boot     从设备 $BOOTCLASSPATH 拉下来的 jar 所在目录；给了就核对 -CC / -EL 是否真的缺失
//   node scripts/vapor/standard-base-missing-classes.mjs <base.apk> --methods <插件名> [--class <简单类名>[:<方法名>]]
//       列出该插件里「执行到就会触发类解析」（check-cast / instance-of / new-instance / invoke-*）
//       且指向缺失类的指令。需要 build-tools 的 dexdump（自动找 ANDROID_HOME 下最新的，或用 DEXDUMP 指定）。
//
// 注意：check-cast / instance-of 指向缺失类时，值是 null 也会抛 NoClassDefFoundError（Android 17 实测）；
// sget / iget / 只出现在方法签名里的类型不会。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const IGNORE = ['Ldalvik/annotation/', 'Lcom/android/tools/r8/', 'Lkotlin/Metadata;'];
const COMPANION = /(\$-CC;|\$-EL;)$/;

function parseArgs(argv) {
  const args = { base: '', plugins: '', boot: '', methods: '', cls: '', androidJar: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--plugins') args.plugins = argv[++i];
    else if (a === '--boot') args.boot = argv[++i];
    else if (a === '--methods') args.methods = argv[++i];
    else if (a === '--class') args.cls = argv[++i];
    else if (a === '--android-jar') args.androidJar = argv[++i];
    else if (!args.base) args.base = a;
    else throw new Error(`多余的参数：${a}`);
  }
  if (!args.base) usage();
  return args;
}

function usage() {
  console.log('用法见文件头注释；至少要给标准基座的 base.apk（adb shell pm path io.dcloud.uniappx 后 pull 下来）。');
  process.exit(2);
}

function zipEntries(file) {
  return execFileSync('unzip', ['-Z1', file], { maxBuffer: 64 << 20 }).toString('utf8').split('\n').filter(Boolean);
}

function zipRead(file, entry) {
  return spawnSync('unzip', ['-p', file, entry], { maxBuffer: 512 << 20 }).stdout;
}

/** 读 dex 的 type 表与 class_defs。magic 认 035–041（Android 15+ 的 jar 里是 041）。 */
function readDex(buf) {
  const magic = buf.subarray(0, 8).toString('latin1');
  if (!/^dex\n0(3[5-9]|4[01])\0$/.test(magic)) return null;
  const stringIdsSize = buf.readUInt32LE(56);
  const stringIdsOff = buf.readUInt32LE(60);
  const typeIdsSize = buf.readUInt32LE(64);
  const typeIdsOff = buf.readUInt32LE(68);
  const classDefsSize = buf.readUInt32LE(96);
  const classDefsOff = buf.readUInt32LE(100);
  const strings = new Array(stringIdsSize);
  for (let i = 0; i < stringIdsSize; i++) {
    let p = buf.readUInt32LE(stringIdsOff + 4 * i);
    for (;;) { const b = buf[p++]; if ((b & 0x80) === 0) break; } // uleb128 的字符数
    let end = p;
    while (buf[end] !== 0) end++;
    strings[i] = buf.subarray(p, end).toString('utf8');
  }
  const types = new Array(typeIdsSize);
  for (let i = 0; i < typeIdsSize; i++) types[i] = strings[buf.readUInt32LE(typeIdsOff + 4 * i)];
  const defined = new Set();
  for (let i = 0; i < classDefsSize; i++) defined.add(types[buf.readUInt32LE(classDefsOff + 32 * i)]);
  return { defined, referenced: new Set(types) };
}

function definedInArchive(file) {
  const out = new Set();
  for (const entry of zipEntries(file)) {
    if (/(^|\/)classes\d*\.dex$/.test(entry)) {
      const dex = readDex(zipRead(file, entry));
      if (dex) for (const t of dex.defined) out.add(t);
    } else if (entry.endsWith('.class')) {
      out.add(`L${entry.slice(0, -6)};`);
    }
  }
  return out;
}

function androidSdk() {
  return process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(homedir(), 'workspace/Android/sdk');
}

/** 取 SDK 某个目录下版本号最大的那一项（platforms/android-36、build-tools/36.0.0）。 */
function newestDir(parent, filter) {
  if (!existsSync(parent)) return '';
  const versions = readdirSync(parent).filter(filter).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  return versions.length === 0 ? '' : join(parent, versions[0]);
}

function findAndroidJar(explicit) {
  if (explicit) return explicit;
  const platform = newestDir(join(androidSdk(), 'platforms'), (n) => /^android-\d+$/.test(n));
  return platform ? join(platform, 'android.jar') : '';
}

function findDexdump() {
  if (process.env.DEXDUMP) return process.env.DEXDUMP;
  const onPath = spawnSync('which', ['dexdump']).stdout?.toString().trim();
  if (onPath) return onPath;
  const tools = newestDir(join(androidSdk(), 'build-tools'), (n) => /^\d+\./.test(n));
  return tools && existsSync(join(tools, 'dexdump')) ? join(tools, 'dexdump') : '';
}

function defaultPluginDexes() {
  const root = join(repo, 'unpackage/dist/dev/app-android/uni_modules');
  if (!existsSync(root)) return [];
  return readdirSync(root).map((name) => join(root, name, 'utssdk/app-android/classes.dex')).filter(existsSync);
}

function pkg(type) {
  return type.slice(1, -1).split('/').slice(0, 3).join('.');
}

function simple(type) {
  const parts = type.slice(1, -1).split('/');
  return parts[parts.length - 1] ?? type;
}

function sweep(args) {
  const files = args.plugins
    ? readdirSync(args.plugins).filter((f) => f.endsWith('.dex')).map((f) => join(args.plugins, f))
    : defaultPluginDexes();
  if (files.length === 0) {
    console.log('没找到插件 dex：先编译一次，或用 --plugins 指定目录。');
    process.exit(1);
  }
  const have = definedInArchive(args.base);
  const androidJar = findAndroidJar(args.androidJar);
  if (androidJar && existsSync(androidJar)) {
    for (const c of definedInArchive(androidJar)) have.add(c);
  } else {
    console.log('（没找到 android.jar，框架类会被误报成缺失；用 --android-jar 指定）');
  }
  const plugins = files.map((file) => {
    const dex = readDex(readFileSync(file));
    if (!dex) throw new Error(`不是标准 dex：${file}`);
    for (const t of dex.defined) have.add(t);
    return { name: file.split('/').pop().slice(0, -4), dex };
  });
  const boot = args.boot
    ? new Set(readdirSync(args.boot).filter((f) => f.endsWith('.jar')).flatMap((f) => [...definedInArchive(join(args.boot, f))]))
    : null;
  for (const { name, dex } of plugins) {
    const missing = [...dex.referenced].filter((t) => t.startsWith('L') && !have.has(t) && !IGNORE.some((p) => t.startsWith(p)));
    const companions = missing.filter((t) => COMPANION.test(t)).filter((t) => !boot || !boot.has(t));
    const real = missing.filter((t) => !COMPANION.test(t));
    console.log(`=== ${name}  自带类 ${dex.defined.size}，缺失类 ${real.length + companions.length}`);
    const groups = new Map();
    for (const t of real) groups.set(pkg(t), [...(groups.get(pkg(t)) ?? []), t]);
    for (const [p, list] of [...groups].sort()) {
      console.log(`  ${p.padEnd(34)} ${String(list.length).padStart(3)}  ${list.map(simple).slice(0, 14).join(', ')}${list.length > 14 ? ' …' : ''}`);
    }
    if (companions.length) {
      console.log(`  ⚠ 脱糖伴生类 ${companions.length} 个（${companions.map(simple).join(', ')}）`);
      console.log(boot ? '    设备启动类路径里没有：被框架回调到（如 ActivityLifecycleCallbacks 的 onActivityPre*）就抛 NoClassDefFoundError' : '    Android 17 起启动类路径里没有这类类；要确认设备实际情况可加 --boot');
    }
  }
}

function listMethods(args) {
  const dexdump = findDexdump();
  if (!dexdump) throw new Error('找不到 dexdump（在 Android SDK 的 build-tools 里），用 DEXDUMP 环境变量指定');
  const file = args.plugins
    ? join(args.plugins, `${args.methods}.dex`)
    : defaultPluginDexes().find((f) => f.endsWith(`uni_modules/${args.methods}/utssdk/app-android/classes.dex`));
  if (!file || !existsSync(file)) throw new Error(`找不到 ${args.methods} 的 classes.dex`);
  const dex = readDex(readFileSync(file));
  if (!dex) throw new Error(`不是标准 dex：${file}`);
  const have = new Set(definedInArchive(args.base));
  const androidJar = findAndroidJar(args.androidJar);
  if (androidJar && existsSync(androidJar)) for (const c of definedInArchive(androidJar)) have.add(c);
  // 方法模式只看一个插件，不并入其它插件的类（插件之间不互相引用）
  for (const t of dex.defined) have.add(t);
  const missing = new Set([...dex.referenced].filter((t) => !have.has(t) && !IGNORE.some((p) => t.startsWith(p))));
  const dumped = spawnSync(dexdump, ['-d', file], { maxBuffer: 512 << 20 });
  if (dumped.status !== 0) throw new Error(`dexdump 失败：${dumped.stderr?.toString().trim()}`);
  const out = dumped.stdout.toString('utf8');
  const [wantClass, wantMethod] = args.cls.split(':');
  const header = /^\s+#[0-9a-f]+\s+:\s+\(in\s+(L[^;]+;)\)/;
  const nameLine = /^\s+name\s+:\s+'([^']*)'/;
  const instruction = /\|[0-9a-f]{4}:\s+([a-z0-9/-]+)(.*)$/;
  const resolving = /^(check-cast|instance-of|new-instance|invoke-\S+)/;
  let cls = '';
  let method = '';
  let printed = new Set();
  for (const line of out.split('\n')) {
    const h = header.exec(line);
    if (h) { cls = h[1]; method = ''; continue; }
    const n = nameLine.exec(line);
    if (n && cls && !method) { method = n[1]; continue; }
    const ins = instruction.exec(line);
    if (!ins || !resolving.test(ins[1])) continue;
    const refs = [...ins[2].matchAll(/L[^;\s]+;/g)].map((m) => m[0]).filter((t) => missing.has(t));
    if (refs.length === 0) continue;
    if (wantClass && simple(cls) !== wantClass) continue;
    if (wantMethod && method !== wantMethod) continue;
    const key = `${cls}.${method}`;
    if (!printed.has(key)) { printed.add(key); console.log(`--- ${key}`); }
    console.log(`    ${ins[1]}${ins[2].split(' //')[0]}`.trimEnd().slice(0, 170));
  }
  console.log(`共 ${printed.size} 个方法`);
}

const args = parseArgs(process.argv.slice(2));
if (!existsSync(args.base)) {
  console.log(`找不到 ${args.base}`);
  process.exit(2);
}
if (args.methods) listMethods(args);
else sweep(args);
