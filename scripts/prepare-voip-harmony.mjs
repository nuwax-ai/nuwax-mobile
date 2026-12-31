import { readFile, writeFile, mkdir, copyFile, cp, realpath, stat, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { delimiter, dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSON5 from 'json5';
import { build } from 'esbuild';
import { prepareVoipMedia } from './prepare-voip-media.mjs';
import { pinVoiceQaBridge, stageVoiceQa, verifyVoiceQaTarget, wireMeetingTaskReturn } from './voip-native/harmony-voice-qa/stage.mjs';
import { stageMeetingNativeAudio } from './meeting-native/harmony-audio/stage.mjs';
import { verifyLocalRtcBuild } from './meeting-native/harmony-audio/rtc-integrity.mjs';
import { ensureSharePermission, ensureShareSkill, stageSharePlugin, wireShareTarget } from './prepare-harmony-share.mjs';

async function writeJsonAtomically(path, value) {
  const contents = JSON.stringify(value, null, 2) + '\n';
  if (await readFile(path, 'utf8').catch(() => '') === contents) return;
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function prepareEntryAbility(source) {
  const marker = '// nuwax-voip-entry-hook';
  const hook = 'VoipBridge.bindPush(this)';
  const entryClass = /^[ \t]*export\s+default\s+class\s+EntryAbility\s+extends\s+\w+\s*\{/m;
  const lifecycle = /^[ \t]*(?:(?:public|protected|override)\s+)*onCreate\s*\([^)]*\)\s*(?::\s*void\s*)?\{/m;
  const lifecycleDeclaration = /^[ \t]*(?:(?:public|protected|override|async)\s+)*onCreate\s*\(/m;
  const entry = entryClass.exec(source);
  if (!entry) throw new Error('Cannot locate the generated EntryAbility class for the VoIP hook');
  const bodyStart = entry.index + entry[0].length;
  const body = source.slice(bodyStart);
  const onCreate = lifecycle.exec(body);
  if (source.includes(marker)) {
    if (!onCreate || !body.slice(onCreate.index + onCreate[0].length).trimStart().startsWith(hook)) {
      throw new Error('VoIP hook marker exists but EntryAbility.onCreate does not register push first');
    }
    return source;
  }
  if (!onCreate && lifecycleDeclaration.test(body)) {
    throw new Error('EntryAbility.onCreate must be synchronous to register VoIP push');
  }
  const imports = `${marker}\nimport { VoipBridge } from '@uni_modules/nuwax-voip'\n`;
  if (onCreate) {
    return imports + source.slice(0, bodyStart) + body.replace(lifecycle, `$&\n    ${hook}`);
  }
  return imports + "import { Want as VoipWant, AbilityConstant as VoipAbilityConstant } from '@kit.AbilityKit'\n" +
    source.slice(0, bodyStart) + `\n  onCreate(want: VoipWant, launchParam: VoipAbilityConstant.LaunchParam): void {
    ${hook}
    super.onCreate(want, launchParam)
  }` + body;
}

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const project = await realpath(resolve(process.argv[2] ?? `${root}/unpackage/dist/dev/app-harmony`));
let distribution = project === resolve(root, 'unpackage/dist/build/app-harmony');
let standardDevelopment = project === resolve(root, 'unpackage/dist/dev/app-harmony');
if (!distribution) {
  const launchFile = await readFile(resolve(root, '.hbuilderx/launch.json'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '{}';
    throw error;
  });
  const configuredPaths = (JSON5.parse(launchFile).configurations ?? [])
    .filter(config => config.type === 'uni-app:app-harmony')
    .flatMap(config => ['distPathDev', 'distPathBuild'].map(key => ({ key, path: config[key] })))
    .filter(output => typeof output.path === 'string' && output.path.length > 0);
  const outputPaths = await Promise.all(configuredPaths.map(async output => ({
    key: output.key, path: await realpath(resolve(root, output.path)).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    }),
  })));
  const matched = outputPaths.filter(output => output.path === project);
  distribution = matched.some(output => output.key === 'distPathBuild');
  standardDevelopment ||= matched.some(output => output.key === 'distPathDev');
  if (!matched.length && !['out', 'unpackage'].some(dir => relative(root, project).startsWith(dir + sep))) {
    throw new Error('[voip] 鸿蒙工程必须位于当前项目的构建目录，或由 .hbuilderx/launch.json 的 distPathDev / distPathBuild 指定');
  }
}
const voiceQaLibrary = process.env.NUWAX_HARMONY_VOICE_LIBRARY;
const requestedRtcLibrary = process.env.NUWAX_HARMONY_RTC_LIBRARY;
const localRtcLibrary = resolve(root, 'out/harmony-native-audio-rtc/development/libnuwax_harmony_rtc.so');
const bundledRtcLibrary = resolve(root, 'native-libs/harmony/arm64-v8a/libnuwax_harmony_rtc.so');
const explicitLocalRtcBuild = process.env.NUWAX_HARMONY_LOCAL_RTC_BUILD === '1';
if (explicitLocalRtcBuild && distribution) {
  throw new Error('[meeting] 发行工程必须使用通过锁文件校验的鸿蒙 RTC 库。');
}
let useDefaultLocalRtc = !voiceQaLibrary && !distribution && !requestedRtcLibrary &&
  (explicitLocalRtcBuild || (standardDevelopment &&
    (await stat(localRtcLibrary + '.build.json').catch(() => null))?.isFile()));
if (useDefaultLocalRtc && !explicitLocalRtcBuild) {
  try {
    await verifyLocalRtcBuild(root, localRtcLibrary);
  } catch {
    console.warn('[meeting] 本地调试 RTC 库已过期或无效，改用锁定的 RTC 库。');
    useDefaultLocalRtc = false;
  }
}
const localRtcBuild = explicitLocalRtcBuild || useDefaultLocalRtc;
const hasBundledRtc = (await stat(bundledRtcLibrary).catch(() => null))?.isFile() === true;
const meetingAudioLibrary = resolve(root, requestedRtcLibrary || (useDefaultLocalRtc ? localRtcLibrary :
  hasBundledRtc ? bundledRtcLibrary : 'out/harmony-native-audio-rtc/libnuwax_harmony_rtc.so'));
if (!voiceQaLibrary && (distribution || standardDevelopment) && !requestedRtcLibrary && !useDefaultLocalRtc &&
    !(await stat(meetingAudioLibrary).catch(() => null))?.isFile()) {
  console.log('[meeting] 鸿蒙 RTC 库缺失，按锁文件自动获取…');
  const fetch = spawnSync('bash', [resolve(root, 'scripts/fetch-harmony-rtc-s3.sh')], {
    cwd: root, stdio: 'inherit',
    env: { ...process.env, PATH: dirname(process.execPath) + delimiter + (process.env.PATH || '') },
  });
  if (fetch.error) throw fetch.error;
  if (fetch.status !== 0) throw new Error('[meeting] 自动获取鸿蒙 RTC 库失败，请检查网络与锁文件');
}
const meetingAudioEnabled = !voiceQaLibrary && (distribution || standardDevelopment ||
  process.env.NUWAX_HARMONY_NATIVE_MEETING_AUDIO === '1' ||
  (await stat(meetingAudioLibrary).catch(() => null))?.isFile() === true);
if (meetingAudioEnabled && !(await stat(meetingAudioLibrary).catch(() => null))?.isFile()) {
  throw new Error(`[meeting] 找不到鸿蒙 RTC 库 ${meetingAudioLibrary}。` +
    '请先运行 pnpm meeting:harmony:audio:fetch 按 harmony-rtc.lock.json 拉取已验证的库（或把已验证的库放入该路径），再重新打包。' +
    '只有需要重新构建库本身时才运行 pnpm meeting:harmony:audio:build（依赖 OpenHarmony SIG Go 工具链）。');
}
if (voiceQaLibrary) await verifyVoiceQaTarget(root, project);
const entry = `${project}/entry/src/main`;
const modulePath = `${entry}/module.json5`;
const config = JSON5.parse(await readFile(modulePath, 'utf8'));
const main = config.module.abilities.find(value => value.name === 'EntryAbility');
if (!main) throw new Error('EntryAbility not found');
const abilityPath = await realpath(resolve(entry, main.srcEntry ?? './ets/entryability/EntryAbility.ets'));
if (!relative(entry, abilityPath).startsWith('ets' + sep)) throw new Error('EntryAbility must be inside the generated entry source directory');
const abilitySource = (await readFile(abilityPath, 'utf8')).replace(
  "from '../../../../../uni_modules/nuwax-voip/utssdk/app-harmony/VoipBridge'", "from '@uni_modules/nuwax-voip'");
const preparedAbility = wireShareTarget(wireMeetingTaskReturn(prepareEntryAbility(abilitySource)));
if (!voiceQaLibrary && preparedAbility.includes('// nuwax-voice-qa-hook')) {
  throw new Error('Generated QA output contains native voice. Supply NUWAX_HARMONY_VOICE_LIBRARY or regenerate the standard project.');
}
if (!meetingAudioEnabled && preparedAbility.includes('MeetingNativeAudio.nativeStart = HarmonyMeetingAudio.start')) {
  throw new Error('Generated output contains native meeting audio. Enable it with its RTC library or regenerate the standard project.');
}
const receiverOwners = config.module.abilities.filter(value => value.name !== 'EntryAbility' && value.skills?.some(skill => skill.actions?.includes('action.ohos.push.listener')));
if (receiverOwners.length) throw new Error('Native push listener already belongs to another Ability; reconcile it before building');
main.skills ??= [];
if (!main.skills.some(skill => skill.actions?.includes('action.ohos.push.listener'))) main.skills.push({ actions: ['action.ohos.push.listener'] });
// Meetings acquire their VOIP background task on EntryAbility, not on the call Ability.
main.backgroundModes ??= [];
if (!main.backgroundModes.includes('voip')) main.backgroundModes.push('voip');
let callAbility = config.module.abilities.find(value => value.name === 'NuwaxVoipMediaAbility');
if (!callAbility) {
  // Older HBuilderX exports can still be staged before invoking Hvigor from the command line.
  const overlay = JSON5.parse(await readFile(`${root}/harmony-configs/entry/src/main/module.json5`, 'utf8'));
  callAbility = overlay.module.abilities.find(value => value.name === 'NuwaxVoipMediaAbility');
  config.module.abilities.push(callAbility);
}
// The system call UI launches this Ability after answer; it must be externally launchable.
callAbility.exported = true;
// 通话结束时同步移除最近任务的通话卡片，保留消息主页的任务。
callAbility.removeMissionAfterTerminate = true;
// 通话 Ability 是独立的全屏页。沿用主 Ability 的白色启动窗 + 图标，每次拨号都会先闪一下白屏；
// 改成通话页底色作启动窗背景，图标换成 1×1 透明图（Harmony schema 要求 startWindowIcon 必填），
// 这样启动窗只剩与通话页同色的底，进入拨打/接听界面不再白闪。
const windowIcon = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=', 'base64');
await mkdir(`${entry}/resources/base/media`, { recursive: true });
await writeFile(`${entry}/resources/base/media/voip_call_window_icon.png`, windowIcon);
callAbility.startWindowIcon = '$media:voip_call_window_icon';
callAbility.startWindowBackground = '$color:voip_call_window_background';
const colorFile = `${entry}/resources/base/element/color.json`;
let colors = { color: [] };
try { colors = JSON5.parse(await readFile(colorFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
colors.color ??= [];
const windowColor = colors.color.find(value => value.name === 'voip_call_window_background');
if (windowColor) windowColor.value = '#202827';
else colors.color.push({ name: 'voip_call_window_background', value: '#202827' });
await mkdir(`${entry}/resources/base/element`, { recursive: true });
await writeFile(colorFile, JSON.stringify(colors, null, 2) + '\n');
const permissions = JSON5.parse(await readFile(`${root}/uni_modules/nuwax-voip/utssdk/app-harmony/module.json5`, 'utf8')).module.requestPermissions;
const pluginModule = `${project}/uni_modules/nuwax-voip/src/main/module.json5`;
const plugin = JSON5.parse(await readFile(pluginModule, 'utf8'));
delete plugin.requestPermissions;
plugin.module.requestPermissions = permissions;
await writeJsonAtomically(pluginModule, plugin);
await cp(`${root}/uni_modules/nuwax-voip/utssdk/app-harmony/resources`, `${project}/uni_modules/nuwax-voip/src/main/resources`, { recursive: true });
const bridgePath = 'uni_modules/nuwax-voip/utssdk/app-harmony/VoipBridge.ets';
const bridgeSource = await readFile(`${root}/${bridgePath}`, 'utf8');
await writeFile(`${project}/${bridgePath}`, voiceQaLibrary ? pinVoiceQaBridge(bridgeSource) : bridgeSource);
config.module.requestPermissions ??= [];
for (const permission of permissions) {
  const old = config.module.requestPermissions.find(value => value.name === permission.name);
  if (!old) config.module.requestPermissions.push(permission);
  else if (permission.usedScene) old.usedScene = { ...old.usedScene, abilities: [...new Set([...(old.usedScene?.abilities ?? []), ...permission.usedScene.abilities])], when: 'inuse' };
}
const source = `${root}/scripts/voip-native/harmony`;
await mkdir(`${entry}/ets/voip`, { recursive: true });
await mkdir(`${entry}/ets/pages`, { recursive: true });
await copyFile(`${source}/NuwaxVoipMediaAbility.ets`, `${entry}/ets/voip/NuwaxVoipMediaAbility.ets`);
await copyFile(`${source}/NuwaxVoipMedia.ets`, `${entry}/ets/pages/NuwaxVoipMedia.ets`);
const media = `${entry}/resources/rawfile/voip`;
await prepareVoipMedia(media);
await copyFile(`${root}/static/ringtones/ringtone.m4a`, `${media}/ringtone.m4a`);
await cp(`${root}/static/voip/call-icons`, `${media}/call-icons`, { recursive: true });
await copyFile(`${source}/media.css`, `${media}/harmony.css`);
const mediaHtml = await readFile(`${media}/media.html`, 'utf8');
if (!mediaHtml.includes('</head>')) throw new Error('Cannot find the head of the generated VoIP media page');
await writeFile(`${media}/media.html`, mediaHtml.replace('</head>', '<link rel="stylesheet" href="harmony.css"></head>'));
const pagesFile = `${entry}/resources/base/profile/main_pages.json`;
const pages = JSON5.parse(await readFile(pagesFile, 'utf8'));
if (!pages.src.includes('pages/NuwaxVoipMedia')) pages.src.push('pages/NuwaxVoipMedia');
await writeFile(pagesFile, JSON.stringify(pages, null, 2) + '\n');
for (const locale of ['base', 'en_US', 'zh_CN', 'zh_TW', 'zh_HK']) {
  const dir = `${entry}/resources/${locale}/element`; await mkdir(dir, { recursive: true });
  const path = `${dir}/string.json`; let strings;
  try { strings = JSON5.parse(await readFile(path, 'utf8')); } catch { strings = { string: [] }; }
  const values = locale === 'en_US' ? { voip_call_label: 'Call', voip_microphone_reason: 'Microphone access for voice calls', voip_camera_reason: 'Camera access for video calls' } :
    { voip_call_label: '通话', voip_microphone_reason: '用于语音通话', voip_camera_reason: '用于视频通话' };
  for (const [name, value] of Object.entries(values)) { const old = strings.string.find(item => item.name === name); if (old) old.value = value; else strings.string.push({ name, value }); }
  await writeFile(path, JSON.stringify(strings, null, 2) + '\n');
}
if (voiceQaLibrary) {
  await stageVoiceQa(project, resolve(voiceQaLibrary), abilityPath, preparedAbility);
} else await writeFile(abilityPath, preparedAbility);
if (meetingAudioEnabled) {
  const stagedAbility = await readFile(abilityPath, 'utf8');
  await stageMeetingNativeAudio(project, meetingAudioLibrary, abilityPath, stagedAbility, localRtcBuild);
  // HBuilderX can run ohpm before this hook adds the Entry dependency on a clean export.
  if ((distribution || standardDevelopment) && !(await stat(`${project}/entry/oh_modules/libnuwax_harmony_rtc.so/index.d.ts`).catch(() => null))?.isFile()) {
    const studio = process.env.DEVECO_HOME || '/Applications/DevEco-Studio.app/Contents';
    const ohpm = resolve(studio, 'tools/ohpm/bin/ohpm');
    const install = spawnSync(ohpm, ['install', '--all'], {
      cwd: project, stdio: 'inherit', env: { ...process.env, PATH: dirname(process.execPath) + delimiter + (process.env.PATH || '') },
    });
    if (install.error) throw install.error;
    if (install.status !== 0) throw new Error('[meeting] ohpm 安装鸿蒙 RTC 依赖失败');
  }
  console.log('[meeting] 已装入鸿蒙会议原生音频库 libnuwax_harmony_rtc.so');
}
ensureShareSkill(config);
ensureSharePermission(config);
await stageSharePlugin(project, root);
const meeting = `${entry}/resources/rawfile/nuwax-meeting`;
await mkdir(meeting, { recursive: true });
await build({
  entryPoints: [`${root}/scripts/meeting-harmony/room.mjs`],
  outfile: `${meeting}/room.js`, bundle: true, format: 'iife', target: 'es2020', minify: true,
  loader: { '.png': 'dataurl', '.svg': 'dataurl' },
});
await copyFile(`${root}/scripts/meeting-harmony/media.html`, `${meeting}/media.html`);
await writeJsonAtomically(modulePath, config);
console.log('[voip] Harmony native call host / push / background configuration regenerated');
