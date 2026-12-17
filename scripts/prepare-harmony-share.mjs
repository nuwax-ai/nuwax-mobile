#!/usr/bin/env node
/**
 * 鸿蒙分享接收的构建前准备：
 * 1. 确保生成的 module.json5 的 EntryAbility 声明 ohos.want.action.sendData skill；
 * 2. 在生成的 EntryAbility.ets 的 onCreate / onNewWant 注入收件 hook；
 * 3. 把 nuwax-share-target 的 app-harmony 源码同步到构建工程。
 *
 * 由 scripts/prepare-voip-harmony.mjs 自动调用，也可单独执行：
 *   node scripts/prepare-harmony-share.mjs [unpackage/dist/dev/app-harmony]
 */
import { copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSON5 from 'json5';

const MARKER = '// nuwax-share-entry-hook';
const IMPORT = "import { ShareInboxBridge as NuwaxShareBridge } from '@uni_modules/nuwax-share-target'\n";
const SHARE_SKILL = {
  actions: ['ohos.want.action.sendData'],
  uris: [
    { scheme: 'file', utd: 'general.text', maxFileSupported: 1 },
    { scheme: 'file', utd: 'general.hyperlink', maxFileSupported: 1 },
    { scheme: 'file', utd: 'general.image', maxFileSupported: 9 },
    { scheme: 'file', utd: 'general.video', maxFileSupported: 1 },
    { scheme: 'file', utd: 'general.audio', maxFileSupported: 1 },
    { scheme: 'file', utd: 'general.file', maxFileSupported: 10 },
  ],
};

export function ensureShareSkill(config) {
  const main = config?.module?.abilities?.find((ability) => ability.name === 'EntryAbility');
  if (!main) throw new Error('EntryAbility not found for share skill');
  main.skills ??= [];
  if (main.skills.some((skill) => Array.isArray(skill.actions) && skill.actions.includes('ohos.want.action.sendData'))) {
    return false;
  }
  main.skills.push(SHARE_SKILL);
  return true;
}

export function ensureSharePermission(config) {
  if (!config?.module) throw new Error('Module config not found for share permission');
  config.module.requestPermissions ??= [];
  if (config.module.requestPermissions.some((permission) => permission?.name === 'ohos.permission.GET_BUNDLE_INFO')) {
    return false;
  }
  // normal 级权限，安装即授予，用于把 Share Kit 传入的 callerUid 解析为来源应用包名。
  config.module.requestPermissions.push({ name: 'ohos.permission.GET_BUNDLE_INFO' });
  return true;
}

function insertIntoLifecycle(body, match, hook, preferredLinePattern) {
  const at = match.index + match[0].length;
  const existing = body.slice(at);
  // 尽量放在已有 super / VoIP 调用之后，既保留现有生命周期顺序，也让原有代码检查保持稳定。
  const preferred = preferredLinePattern ? preferredLinePattern.exec(existing) : null;
  if (preferred) {
    const insertAt = at + preferred.index + preferred[0].length;
    return body.slice(0, insertAt) + '    ' + hook + '\n' + body.slice(insertAt);
  }
  return body.slice(0, at) + '\n    ' + hook + body.slice(at);
}

export function wireShareTarget(source) {
  const entryClass = /^[ \t]*export\s+default\s+class\s+EntryAbility\s+extends\s+\w+\s*\{/m;
  const entry = entryClass.exec(source);
  if (!entry) throw new Error('Cannot locate EntryAbility for share hook');
  const bodyStart = entry.index + entry[0].length;
  let body = source.slice(bodyStart);

  if (source.includes(MARKER)) {
    if (!source.includes(IMPORT.trim())) {
      throw new Error('Share hook marker exists but import is missing');
    }
    return source;
  }

  let imports = MARKER + '\n' + IMPORT;
  const onCreate = /^[ \t]*(?:(?:public|protected|override)\s+)*onCreate\s*\(\s*(\w+)[^)]*\)\s*(?::\s*void\s*)?\{/m.exec(body);
  if (onCreate) {
    const hook = `NuwaxShareBridge.capture(this.context, ${onCreate[1]})`;
    body = insertIntoLifecycle(body, onCreate, hook, /^[ \t]*super\.onCreate\([^\n]*\n/m);
  } else {
    const onCreateDecl = /^[ \t]*(?:(?:public|protected|override|async)\s+)*onCreate\s*\(/m.test(body);
    if (onCreateDecl) throw new Error('EntryAbility.onCreate must accept a Want parameter for share hook');
    body = `\n  onCreate(want: ShareWant, launchParam: ShareAbilityConstant.LaunchParam): void {\n    NuwaxShareBridge.capture(this.context, want)\n    super.onCreate(want, launchParam)\n  }` + body;
    imports += "import { Want as ShareWant, AbilityConstant as ShareAbilityConstant } from '@kit.AbilityKit'\n";
  }

  const onNewWant = /^[ \t]*(?:(?:public|protected|override)\s+)*onNewWant\s*\(\s*(\w+)[^)]*\)\s*(?::\s*void\s*)?\{/m.exec(body);
  if (onNewWant) {
    const hook = `NuwaxShareBridge.capture(this.context, ${onNewWant[1]})`;
    body = insertIntoLifecycle(body, onNewWant, hook, /^[ \t]*super\.onNewWant\([^\n]*\n/m);
  } else {
    const onNewWantDecl = /^[ \t]*(?:(?:public|protected|override|async)\s+)*onNewWant\s*\(/m.test(body);
    if (onNewWantDecl) throw new Error('EntryAbility.onNewWant must accept a Want parameter for share hook');
    body = `\n  onNewWant(want: ShareWant, launchParam: ShareAbilityConstant.LaunchParam): void {\n    NuwaxShareBridge.capture(this.context, want)\n    super.onNewWant(want, launchParam)\n  }` + body;
    if (!imports.includes('ShareWant')) {
      imports += "import { Want as ShareWant, AbilityConstant as ShareAbilityConstant } from '@kit.AbilityKit'\n";
    }
  }

  return imports + source.slice(0, bodyStart) + body;
}

export async function stageSharePlugin(project, root) {
  const sourceDir = resolve(root, 'uni_modules/nuwax-share-target/utssdk/app-harmony');
  const targetDir = resolve(project, 'uni_modules/nuwax-share-target/utssdk/app-harmony');
  await mkdir(targetDir, { recursive: true });
  for (const name of ['index.uts', 'ShareInboxBridge.ets', 'config.json']) {
    await copyFile(resolve(sourceDir, name), resolve(targetDir, name));
  }
  // 确保 package.json 存在，供 @uni_modules/nuwax-share-target 别名解析
  const packageTarget = resolve(project, 'uni_modules/nuwax-share-target/package.json');
  await copyFile(resolve(root, 'uni_modules/nuwax-share-target/package.json'), packageTarget);
}

async function main() {
  const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
  const project = await realpath(resolve(process.argv[2] ?? `${root}/unpackage/dist/dev/app-harmony`));
  const entry = `${project}/entry/src/main`;
  const modulePath = `${entry}/module.json5`;
  const config = JSON5.parse(await readFile(modulePath, 'utf8'));
  ensureShareSkill(config);
  ensureSharePermission(config);
  const mainAbility = config.module.abilities.find((ability) => ability.name === 'EntryAbility');
  const abilityPath = resolve(entry, mainAbility.srcEntry ?? './ets/entryability/EntryAbility.ets');
  const abilitySource = await readFile(abilityPath, 'utf8');
  await writeFile(abilityPath, wireShareTarget(abilitySource));
  await writeFile(modulePath, JSON.stringify(config, null, 2) + '\n');
  await stageSharePlugin(project, root);
  console.log('[share-target] Harmony EntryAbility share hook and sendData skill prepared');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
