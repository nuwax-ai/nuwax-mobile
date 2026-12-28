#!/usr/bin/env node
/**
 * 修复 HBuilderX 在「三星安全文件夹（Secure Folder / user 150）」环境下
 * 编译成功后静默卡死的问题。
 *
 * 背景见 docs/engineering/hbuilderx-secure-folder-launcher-patch.md。
 *
 * 用法：
 *   node scripts/patch-hx-launcher-secure-folder.mjs                 # 只看当前状态
 *   node scripts/patch-hx-launcher-secure-folder.mjs --apply         # 打补丁（pm list 加 --user 0）
 *   node scripts/patch-hx-launcher-secure-folder.mjs --apply --with-install
 *                                                                    # 顺便给 adb install 也加 --user 0
 *   node scripts/patch-hx-launcher-secure-folder.mjs --revert        # 恢复最近一次备份
 *
 * 环境变量：
 *   HX_APP   HBuilderX 应用目录（默认 /Applications/HBuilderX.app）
 *
 * 注意：HBuilderX 升级会覆盖插件，升级后重新 --apply 即可。
 */
import { existsSync, readdirSync, readFileSync, copyFileSync, writeFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const HX_APP = process.env.HX_APP || '/Applications/HBuilderX.app';
const LAUNCHER_DIR = join(HX_APP, 'Contents/HBuilderX/plugins/launcher');
const MAIN_JS = join(LAUNCHER_DIR, 'out/main.js');
const PKG_JSON = join(LAUNCHER_DIR, 'package.json');

// isAppExist(): 检测基座是否已安装。不带 --user 时在安全文件夹开启的设备上
// 会抛 SecurityException（stdout 空 + exit 255），execFileCMD 直接 reject。
const ISAPP_OLD = '["-s",this.m_Mobile.udid,"shell","pm","list","packages",this.m_App.getPackageName()]';
const ISAPP_NEW = '["-s",this.m_Mobile.udid,"shell","pm","list","packages","--user","0",this.m_App.getPackageName()]';

// installBase(): 安装基座 APK。只有检测被修好后才会走到这里，是否也需要
// --user 0 取决于设备实测，故默认不改，用 --with-install 显式开启。
const INSTALL_OLD = 'await(0,v.exeCMDAndroid)(D,"-s",this.m_Mobile.udid,"install","-r","-d","-t",e)';
const INSTALL_NEW = 'await(0,v.exeCMDAndroid)(D,"-s",this.m_Mobile.udid,"install","--user","0","-r","-d","-t",e)';

const args = new Set(process.argv.slice(2));
const APPLY = args.has('--apply');
const REVERT = args.has('--revert');
const WITH_INSTALL = args.has('--with-install');

function fail(msg) {
  console.error(`\n[错误] ${msg}\n`);
  process.exit(1);
}

function hxVersion() {
  try {
    return JSON.parse(readFileSync(PKG_JSON, 'utf8')).version || 'unknown';
  } catch {
    return 'unknown';
  }
}

function backupName(version) {
  const d = new Date();
  const ts = [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('') + '-' + [
    String(d.getHours()).padStart(2, '0'),
    String(d.getMinutes()).padStart(2, '0'),
    String(d.getSeconds()).padStart(2, '0'),
  ].join('');
  return `main.js.bak-hx${version}-${ts}`;
}

function listBackups() {
  try {
    return readdirSync(join(LAUNCHER_DIR, 'out'))
      .filter((f) => f.startsWith('main.js.bak'))
      .map((f) => ({ name: f, mtime: statSync(join(LAUNCHER_DIR, 'out', f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

function syntaxCheck() {
  try {
    execFileSync(process.execPath, ['--check', MAIN_JS], { stdio: 'pipe' });
    return true;
  } catch (e) {
    return false;
  }
}

function main() {
  if (!existsSync(MAIN_JS)) {
    fail(`找不到 launcher 插件：${MAIN_JS}\n请确认 HBuilderX 已安装，或用 HX_APP 指定应用目录。`);
  }

  const version = hxVersion();
  let src = readFileSync(MAIN_JS, 'utf8');
  // 新版 HBuilderX 自带 --user 0 回退，但第一次查询仍不带用户；
  // 在三星上该次调用直接抛错，回退代码不会执行，不能仅凭回退片段判定已修复。
  const hasIsAppPatch = src.includes(ISAPP_NEW) && !src.includes(ISAPP_OLD);
  const hasInstallPatch = src.includes(INSTALL_NEW);
  const backups = listBackups();

  console.log(`HBuilderX: ${HX_APP}`);
  console.log(`launcher 版本: ${version}`);
  console.log(`isAppExist  --user 0: ${hasIsAppPatch ? '已打' : '未打'}`);
  console.log(`installBase --user 0: ${hasInstallPatch ? '已打' : '未打'}`);
  console.log(`已有备份: ${backups.length ? backups.map((b) => b.name).join(', ') : '无'}`);

  if (REVERT) {
    if (!backups.length) fail('没有可恢复的备份。');
    const bak = join(LAUNCHER_DIR, 'out', backups[0].name);
    copyFileSync(bak, MAIN_JS);
    console.log(`\n已恢复：${backups[0].name}`);
    console.log('请完全退出并重启 HBuilderX 使改动生效。');
    return;
  }

  if (!APPLY) {
    if (!hasIsAppPatch) {
      console.log('\n需要修复。执行：node scripts/patch-hx-launcher-secure-folder.mjs --apply');
    } else {
      console.log('\n无需操作。');
    }
    return;
  }

  if (hasIsAppPatch && (!WITH_INSTALL || hasInstallPatch)) {
    console.log('\n补丁已存在，无需重复修改。');
    return;
  }

  // 匹配数必须恰好为 1，避免 HX 改版后误替换。
  if (!hasIsAppPatch) {
    const n = src.split(ISAPP_OLD).length - 1;
    if (n !== 1) {
      fail(
        `isAppExist 目标串匹配 ${n} 次（期望 1）。HBuilderX ${version} 的插件代码可能已变化，\n` +
          '请按 docs/engineering/hbuilderx-secure-folder-launcher-patch.md 手动定位后再改。',
      );
    }
    src = src.replace(ISAPP_OLD, ISAPP_NEW);
  }

  if (WITH_INSTALL && !hasInstallPatch) {
    const n = src.split(INSTALL_OLD).length - 1;
    if (n !== 1) {
      fail(`installBase 目标串匹配 ${n} 次（期望 1）。请手动定位后再改。`);
    }
    src = src.replace(INSTALL_OLD, INSTALL_NEW);
  }

  const bak = join(LAUNCHER_DIR, 'out', backupName(version));
  copyFileSync(MAIN_JS, bak);
  writeFileSync(MAIN_JS, src, 'utf8');

  if (!syntaxCheck()) {
    copyFileSync(bak, MAIN_JS);
    fail('修改后语法检查失败，已自动回滚。');
  }

  console.log(`\n备份：${bak}`);
  console.log('已写入补丁，语法检查通过。');
  console.log('请完全退出（⌘Q）并重启 HBuilderX，改动才会生效。');
}

main();
