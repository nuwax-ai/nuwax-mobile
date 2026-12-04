import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, relative } from 'node:path';
import JSON5 from 'json5';

const libraryName = 'libnuwax_harmony_rtc.so';
const source = new URL('./', import.meta.url);
const marker = '// nuwax-meeting-native-audio-hook';
const hooks = [
  '    MeetingNativeAudio.bind(this.context)',
  '    MeetingNativeAudio.nativeStart = HarmonyMeetingAudio.start',
  '    MeetingNativeAudio.nativeStop = HarmonyMeetingAudio.stop',
  '    MeetingNativeAudio.nativeMute = HarmonyMeetingAudio.mute',
].join('\n');

export async function stageMeetingNativeAudio(project, library, entryAbility, abilitySource) {
  const entry = `${project}/entry`;
  const nativeLibrary = `${entry}/libs/arm64-v8a/${libraryName}`;
  const types = `${entry}/src/main/cpp/types/libnuwax_harmony_rtc`;
  const nativeHost = `${entry}/src/main/ets/meeting/HarmonyMeetingAudio`;
  const importPath = relative(dirname(entryAbility), nativeHost);
  const hostImport = `import { HarmonyMeetingAudio } from '${importPath.startsWith('.') ? importPath : './' + importPath}'\n`;
  const bridgeImport = "import { MeetingNativeAudio } from '@uni_modules/nuwax-livekit'\n";
  const packageFile = `${entry}/oh-package.json5`;
  const entryPackage = JSON5.parse(await readFile(packageFile, 'utf8'));
  const dependency = 'file:./src/main/cpp/types/libnuwax_harmony_rtc';
  const anchor = '    VoipBridge.bindPush(this)';
  const existingDependency = entryPackage.dependencies?.[libraryName];
  if (abilitySource.split(anchor).length !== 2 || (existingDependency && existingDependency !== dependency)) {
    throw new Error('Native Harmony meeting audio conflicts with the generated entry configuration');
  }

  const unhooked = abilitySource
    .replace(marker + '\n', '')
    .replace(hostImport, '')
    .replace(bridgeImport, '')
    .replace('\n' + hooks, '');
  const prepared = marker + '\n' + bridgeImport + hostImport + unhooked.replace(anchor, anchor + '\n' + hooks);
  await mkdir(dirname(nativeLibrary), { recursive: true });
  await mkdir(types, { recursive: true });
  await mkdir(dirname(nativeHost), { recursive: true });
  if (library !== nativeLibrary) await copyFile(library, nativeLibrary);
  await copyFile(new URL('HarmonyMeetingAudio.ets', source), `${nativeHost}.ets`);
  await copyFile(new URL('index.d.ts', source), `${types}/index.d.ts`);
  await writeFile(`${types}/oh-package.json5`, JSON.stringify({
    name: libraryName, version: '1.0.0', types: './index.d.ts',
  }, null, 2) + '\n');
  entryPackage.dependencies ??= {};
  entryPackage.dependencies[libraryName] = dependency;
  await writeFile(packageFile, JSON.stringify(entryPackage, null, 2) + '\n');
  await writeFile(entryAbility, prepared);
}
