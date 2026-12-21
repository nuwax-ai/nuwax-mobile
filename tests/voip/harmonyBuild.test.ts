import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import JSON5 from 'json5';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fingerprintBusinessQaSource } from '../../scripts/voip-native/prepare-business-qa.mjs';
import createViteConfig, { harmonyVoipSource } from '../../vite.config.mjs';
import { rtcSourceHash } from '../../scripts/meeting-native/harmony-audio/rtc-integrity.mjs';

const root = resolve(import.meta.dirname, '../..');
const fixtures: string[] = [];
const entry = 'unpackage/app-harmony/entry/src/main';
const plugin = 'unpackage/app-harmony/uni_modules/nuwax-voip';
const abilityFile = `${entry}/ets/entryability/EntryAbility.ets`;
const moduleFile = `${entry}/module.json5`;
const listener = 'action.ohos.push.listener';
const buildstamp = `${entry}/resources/resfile/uni-app-x/apps/__UNI__fixture/www/buildstamp`;

async function fixture(abilitySource: string, qa = false, meetingBuilt = true) {
  mkdirSync(join(root, 'out'), { recursive: true });
  const directory = mkdtempSync(join(root, 'out/voip-harmony-fixture-'));
  fixtures.push(directory);
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), content);
  };
  for (const source of [
    'scripts/prepare-voip-harmony.mjs', 'scripts/prepare-harmony-share.mjs', 'scripts/prepare-voip-media.mjs', 'scripts/voip-dev/media.mjs',
    'scripts/voip-dev/media.html', 'scripts/voip-native/harmony', 'scripts/meeting-harmony', 'scripts/harmony-media-pip.mjs',
    'scripts/voip-native/harmony-voice-qa', 'scripts/voip-native/prepare-business-qa.mjs',
    'scripts/meeting-native/harmony-audio',
    'static/voip/call-icons', 'static/images/icon-hand.svg', 'uni_modules/nuwax-voip/utssdk/app-harmony',
    'uni_modules/nuwax-share-target',
    'harmony-configs/entry/src/main/module.json5',
  ]) {
    mkdirSync(dirname(join(directory, source)), { recursive: true });
    cpSync(join(root, source), join(directory, source), { recursive: true });
  }
  const prefix = qa ? 'out/voip-business-qa-project/' : '';
  const writeProject = (path: string, content: string) => write(prefix + path, content);
  writeProject(abilityFile, abilitySource);
  writeProject(moduleFile, JSON.stringify({ module: { abilities: [{
    name: 'EntryAbility', srcEntry: './ets/entryability/EntryAbility.ets',
    startWindowIcon: '$media:icon', startWindowBackground: '$color:background',
    skills: [{ actions: ['action.system.home'] }],
  }] } }));
  writeProject(`${plugin}/src/main/module.json5`, '{"module":{}}');
  writeProject(`${plugin}/utssdk/app-harmony/VoipBridge.ets`, '');
  writeProject(`${entry}/resources/base/profile/main_pages.json`, '{"src":["pages/Index"]}');
  writeProject('unpackage/app-harmony/entry/oh-package.json5', '{"dependencies":{}}');
  const dependencies = qa && meetingBuilt ? { '@uni_modules/nuwax-livekit': './uni_modules/nuwax-livekit' } : {};
  writeProject('unpackage/app-harmony/oh-package.json5', JSON.stringify({ dependencies }));
  write('static/ringtones/ringtone.m4a', 'shared ringtone fixture');
  write('native-voice-fixture.so', 'fixture NwRemotePresenceContractV1');
  write('harmony-rtc.lock.json', JSON.stringify({
    sha256: createHash('sha256').update('fixture NwRemotePresenceContractV1').digest('hex'),
    sourceSha256: await rtcSourceHash(directory),
  }));
  const studio = join(directory, 'deveco-fixture');
  write('deveco-fixture/tools/ohpm/bin/ohpm', `#!/bin/sh
set -eu
test "$1" = install && test "$2" = --all
test -f entry/src/main/cpp/types/libnuwax_harmony_rtc/index.d.ts
mkdir -p entry/oh_modules
ln -s ../src/main/cpp/types/libnuwax_harmony_rtc entry/oh_modules/libnuwax_harmony_rtc.so
`);
  chmodSync(join(studio, 'tools/ohpm/bin/ohpm'), 0o755);
  if (qa) {
    const init = spawnSync('git', ['init', '--quiet'], { cwd: directory, encoding: 'utf8' });
    if (init.status !== 0) throw new Error(init.stderr);
    write('.git/info/exclude', '/out/\n/unpackage/\n');
    const preparedAt = '2026-11-25T07:00:00.000Z';
    writeProject('manifest.json', '{"appid":"__UNI__fixture"}');
    writeProject(buildstamp, String(Date.parse(preparedAt) + 1000));
    writeProject('nuwax-local-qa.json', JSON.stringify({
      flavor: 'voip-business-qa', apiOrigin: 'https://testagent.xspaceagi.com',
      sourceDigest: await fingerprintBusinessQaSource(directory), preparedAt,
    }));
  }
  const run = (voice = false, meetingAudio = false) => spawnSync(process.execPath, ['scripts/prepare-voip-harmony.mjs', prefix + 'unpackage/app-harmony'], {
    cwd: directory, encoding: 'utf8',
    env: {
      ...process.env,
      NUWAX_HARMONY_VOICE_LIBRARY: voice ? join(directory, 'native-voice-fixture.so') : '',
      NUWAX_HARMONY_NATIVE_MEETING_AUDIO: meetingAudio ? '1' : '',
      NUWAX_HARMONY_RTC_LIBRARY: meetingAudio ? join(directory, 'native-voice-fixture.so') : '',
    },
  });
  const read = (path: string) => readFileSync(join(directory, prefix + path), 'utf8');
  return { directory, run, read, write, writeProject, studio };
}

afterEach(() => {
  for (const path of fixtures.splice(0)) rmSync(path, { recursive: true, force: true });
});

function applyBuildHook(project: string, studio?: string) {
  const code = transformSync(readFileSync(join(root, 'harmony-configs/hvigorfile.ts'), 'utf8'), { loader: 'ts', format: 'cjs' }).code;
  const system = {};
  const require = createRequire(import.meta.url);
  const loaded = { exports: {} };
  runInNewContext(code, {
    module: loaded,
    exports: loaded.exports,
    process,
    require: (id: string) => {
      if (id === '@ohos/hvigor-ohos-plugin') return { appTasks: system };
      if (studio && id === 'node:child_process') return {
        spawnSync: (cmd: string, args: string[], options: object) => spawnSync(cmd, args, {
          ...options, env: { ...process.env, DEVECO_HOME: studio, NUWAX_HARMONY_RTC_LIBRARY: '',
            NUWAX_HARMONY_NATIVE_MEETING_AUDIO: '', NUWAX_HARMONY_VOICE_LIBRARY: '' },
        }),
      };
      return require(id);
    },
  });
  const config = (loaded.exports as { default: { system: unknown; plugins: { apply(node: { getNodePath(): string }): void }[] } }).default;
  expect(config.system).toBe(system);
  config.plugins[0].apply({ getNodePath: () => project });
}

describe('Harmony generated VoIP host', () => {
  it.each(['app-harmony', 'h5'])('prepares signing only when loading the %s build configuration', platform => {
    const directory = mkdtempSync(join(tmpdir(), 'nuwax-harmony-config-'));
    fixtures.push(directory);
    const compiler = join(directory, 'node_modules/@dcloudio/vite-plugin-uni');
    mkdirSync(compiler, { recursive: true });
    mkdirSync(join(directory, 'scripts'));
    writeFileSync(join(compiler, 'index.js'), 'exports.default = () => ({ name: "uni:test" });');
    writeFileSync(join(directory, 'scripts/local-base-env.sh'), 'printf "%s\\n" "$@" > signing-prepared.txt');
    writeFileSync(join(directory, 'scripts/prepare-offline-h5.mjs'), '');
    vi.stubEnv('UNI_CLI_CONTEXT', directory);
    vi.stubEnv('UNI_INPUT_DIR', directory);
    vi.stubEnv('UNI_PLATFORM', platform);
    try {
      createViteConfig();
      const result = join(directory, 'signing-prepared.txt');
      if (platform === 'app-harmony') {
        expect(readFileSync(result, 'utf8')).toBe('--harmony-signing\n--hbuilderx\n');
      } else {
        expect(existsSync(result)).toBe(false);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(['dev', 'build'])('prepares the HBuilderX %s project before packaging without changing its signing config', async stage => {
    const { directory, writeProject, write, studio } = await fixture('export default class EntryAbility extends UniEntryAbility {}');
    const overlay = readFileSync(join(root, 'harmony-configs/entry/src/main/module.json5'), 'utf8');
    writeProject(moduleFile, overlay);
    // Hvigor reads these abilities during configuration, before the preparation plugin patches assets.
    const abilities = JSON5.parse(overlay).module.abilities;
    expect(abilities[0].skills).toContainEqual({ actions: [listener] });
    expect(abilities[0].backgroundModes).toEqual(['audioPlayback', 'audioRecording', 'voip']);
    expect(abilities[1]).toMatchObject({
      name: 'NuwaxVoipMediaAbility', backgroundModes: ['voip'], orientation: 'portrait', exported: true,
    });
    const signing = '{"app":{"signingConfigs":[]}}';
    writeProject('unpackage/app-harmony/build-profile.json5', signing);
    const project = join(directory, 'unpackage', 'dist', stage, 'app-harmony');
    mkdirSync(dirname(project), { recursive: true });
    renameSync(join(directory, 'unpackage/app-harmony'), project);
    expect(() => applyBuildHook(project, studio)).toThrow('鸿蒙通话资源准备失败');
    write('scripts/fetch-harmony-rtc-s3.sh', '#!/bin/sh\nmkdir -p out/harmony-native-audio-rtc\ncp native-voice-fixture.so out/harmony-native-audio-rtc/libnuwax_harmony_rtc.so\n');
    applyBuildHook(project, studio);
    const rtc = join(project, 'entry/libs/arm64-v8a/libnuwax_harmony_rtc.so');
    expect(readFileSync(rtc, 'utf8')).toBe('fixture NwRemotePresenceContractV1');
    expect(existsSync(join(project, 'entry/oh_modules/libnuwax_harmony_rtc.so/index.d.ts'))).toBe(true);
    const missingOverride = spawnSync(process.execPath, ['scripts/prepare-voip-harmony.mjs', project], {
      cwd: directory, encoding: 'utf8', env: {
        ...process.env, DEVECO_HOME: studio, NUWAX_HARMONY_VOICE_LIBRARY: '',
        NUWAX_HARMONY_NATIVE_MEETING_AUDIO: '', NUWAX_HARMONY_RTC_LIBRARY: 'missing-custom.so',
      },
    });
    expect(missingOverride.status).not.toBe(0);
    expect(missingOverride.stderr).toContain('找不到鸿蒙 RTC 库');
    applyBuildHook(project, studio);

    expect(readFileSync(join(project, 'build-profile.json5'), 'utf8')).toBe(signing);
    expect(readFileSync(join(project, 'entry/src/main/module.json5'), 'utf8')).toContain(listener);
    expect(readFileSync(join(project, 'entry/src/main/resources/rawfile/voip/media.js'), 'utf8')).toContain('nuwax.voip.media-ready.v1');
    expect(existsSync(join(directory, 'static/app/voip'))).toBe(false);
  });

  it('installs one synchronous hook and one listener and is safe to run again', async () => {
    const project = await fixture(`import { UniEntryAbility } from '@dcloudio/uni-app-x-runtime'
export default class EntryAbility extends UniEntryAbility {
  constructor() { super('__UNI__fixture', {}) }
}`);
    const initial = project.run();
    expect(initial.status, initial.stderr).toBe(0);
    const moduleModifiedAt = statSync(join(project.directory, moduleFile)).mtimeMs;
    const repeat = project.run();
    expect(repeat.status, repeat.stderr).toBe(0);
    expect(statSync(join(project.directory, moduleFile)).mtimeMs).toBe(moduleModifiedAt);
    const source = project.read(abilityFile);
    expect(source).toMatch(/onCreate\([^)]*\): void \{\s+VoipBridge\.bindPush\(this\)\s+super\.onCreate/);
    expect(source.match(/VoipBridge\.bindPush\(this\)/g)).toHaveLength(1);
    const { abilities, requestPermissions } = JSON.parse(project.read(moduleFile)).module;
    expect(abilities[0].skills).toEqual([
      { actions: ['action.system.home'] },
      { actions: [listener] },
      {
        actions: ['ohos.want.action.sendData'],
        uris: [
          { scheme: 'file', utd: 'general.text', maxFileSupported: 1 },
          { scheme: 'file', utd: 'general.hyperlink', maxFileSupported: 1 },
          { scheme: 'file', utd: 'general.image', maxFileSupported: 9 },
          { scheme: 'file', utd: 'general.video', maxFileSupported: 1 },
          { scheme: 'file', utd: 'general.audio', maxFileSupported: 1 },
          { scheme: 'file', utd: 'general.file', maxFileSupported: 10 },
        ],
      },
    ]);
    expect(source).toContain("from '@uni_modules/nuwax-share-target'");
    expect(source.match(/NuwaxShareBridge\.capture\(this\.context, want\)/g)).toHaveLength(2);
    expect(abilities[1]).toMatchObject({
      name: 'NuwaxVoipMediaAbility', orientation: 'portrait', backgroundModes: ['voip'], exported: true,
    });
    expect(requestPermissions.map((permission: { name: string }) => permission.name)).toContain('ohos.permission.MICROPHONE');
    expect(requestPermissions.map((permission: { name: string }) => permission.name)).toContain('ohos.permission.RUNNING_LOCK');
    expect(JSON.parse(project.read(`${entry}/resources/base/profile/main_pages.json`)).src)
      .toEqual(['pages/Index', 'pages/NuwaxVoipMedia']);
    const media = `${entry}/resources/rawfile/voip`;
    expect(project.read(`${media}/media.html`)).toContain('<link rel="stylesheet" href="harmony.css"></head>');
    expect(project.read(`${media}/media.html`)).toContain('<script src="media.js"></script>');
    expect(project.read(`${media}/harmony.css`)).toContain('.local-video');
    expect(project.read(`${media}/ringtone.m4a`)).toBe('shared ringtone fixture');
    expect(project.read(`${media}/call-icons/microphone-off-ink.png`).length).toBeGreaterThan(0);
    const mediaPage = project.read(`${entry}/ets/pages/NuwaxVoipMedia.ets`);
    expect(mediaPage).toContain("const voipMediaURL = voipMediaOrigin + '/media.html'");
    expect(mediaPage).toContain('Web({ src: voipMediaURL');
    expect(mediaPage).toContain("name: 'NuwaxVoip', methodList: ['postMessage', 'postPiPFrame']");
    expect(mediaPage).toContain("getRawFileContentSync('voip/' + name)");
    expect(mediaPage).toContain('.onInterceptRequest(event => this.mediaAssetResponse(event.request.getRequestUrl()))');
    expect(mediaPage).toContain('.onTitleReceive(event => {');
    expect(mediaPage).toContain("event.title.startsWith('{\"type\":')");
    expect(abilities[0].backgroundModes).toEqual(['voip']);
    expect(source).not.toContain('HarmonyNativeVoice');
    expect(source.match(/nuwax-meeting-task-return/g)).toHaveLength(1);
    expect(source).toMatch(/onNewWant\([^)]*\): void \{\s+if \(VoipBridge\.current == null\) handleMeetingBackgroundWant\(want\) .*\n\s+super\.onNewWant\(/);
    const meetingMedia = project.read(`${entry}/resources/rawfile/nuwax-meeting/media.html`);
    const meetingRoom = project.read(`${entry}/resources/rawfile/nuwax-meeting/room.js`);
    expect(meetingMedia).toBe(readFileSync(join(root, 'harmony-configs/entry/src/main/resources/rawfile/nuwax-meeting/media.html'), 'utf8'));
    expect(meetingRoom).toBe(readFileSync(join(root, 'harmony-configs/entry/src/main/resources/rawfile/nuwax-meeting/room.js'), 'utf8'));
    expect(meetingRoom).toContain('NuwaxMeeting');
    const bridge = project.read(`${plugin}/utssdk/app-harmony/VoipBridge.ets`);
    expect(bridge).not.toContain('if (config.apiBaseUrl !== VoipBridge.nativeVoiceTestOrigin) return');
  });

  it('pins the FFmpeg bridge and rejects incompatible installed AKI binaries', async () => {
    const project = await fixture('export default class EntryAbility extends UniEntryAbility {}');
    const dir = 'unpackage/app-harmony/uni_modules/nuwax-video-cover';
    const namespace = dir + '/oh_modules/@ohos';
    project.writeProject(dir + '/utssdk/app-harmony/SoftwareVideo.ets', '');
    project.writeProject(namespace + '/ffmpeg-kit/oh-package.json5', '{}');
    project.writeProject(namespace + '/aki/oh-package.json5', '{"version":"1.3.3"}');
    project.write('deveco-fixture/tools/ohpm/bin/ohpm', '#!/bin/sh\nexit 0\n');
    const run = () => spawnSync(process.execPath, ['scripts/prepare-voip-harmony.mjs', 'unpackage/app-harmony'], {
      cwd: project.directory, encoding: 'utf8', env: { ...process.env, DEVECO_HOME: project.studio },
    });
    const failure = run();
    expect(failure.status).not.toBe(0);
    expect(failure.stderr).toContain('AKI 版本未生效');
    expect(JSON5.parse(project.read('unpackage/app-harmony/oh-package.json5')).overrides['@ohos/aki']).toBe('1.2.25');
    project.writeProject(namespace + '/aki/oh-package.json5', '{"version":"1.2.25"}');
    const success = run();
    expect(success.status, success.stderr).toBe(0);
  });

  it('stages production native meeting audio in a standard Harmony project and is idempotent', async () => {
    const project = await fixture('export default class EntryAbility extends UniEntryAbility {}');
    for (let i = 0; i < 2; i++) {
      const result = project.run(false, true);
      expect(result.status, result.stderr).toBe(0);
    }
    const prepared = project.read(abilityFile);
    expect(prepared.match(/MeetingNativeAudio\.bind\(this\.context\)/g)).toHaveLength(1);
    expect(prepared.match(/MeetingNativeAudio\.nativeStart = HarmonyMeetingAudio\.start/g)).toHaveLength(1);
    expect(prepared.match(/VoipBridge\.nativeVoiceStart = HarmonyNativeVoice\.start/g)).toHaveLength(1);
    expect(prepared).toContain("from '@uni_modules/nuwax-livekit'");
    expect(project.read('unpackage/app-harmony/entry/libs/arm64-v8a/libnuwax_harmony_rtc.so')).toBe('fixture NwRemotePresenceContractV1');
    const host = project.read(`${entry}/ets/meeting/HarmonyMeetingAudio.ets`);
    expect(host).toContain('SOURCE_TYPE_VOICE_COMMUNICATION');
    expect(host).toContain("'meeting-native:' + generation");
    expect(host).not.toMatch(/console\.(?:info|warn|error)\([^\n]*token/);
    const transport = project.read('scripts/voip-native/harmony-voice-qa/transport/rtc.go');
    expect(transport).toContain('go s.mixRemote()');
    expect(transport).toContain('publication.SetMuted(value)');
    expect(transport).toContain('ClockRate: 48000, Channels: 2');
    expect(project.read('unpackage/app-harmony/entry/src/main/cpp/types/libnuwax_harmony_rtc/index.d.ts'))
      .not.toContain('seat-token');
    expect(project.run().stderr).toContain('Generated output contains native meeting audio');
  });

  it('rejects an older RTC library without the remote-presence contract', async () => {
    const project = await fixture('export default class EntryAbility extends UniEntryAbility {}');
    project.write('native-voice-fixture.so', 'older RTC library');
    const result = project.run(false, true);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('鸿蒙 RTC 库版本过旧');
  });

  it('rejects a library or RTC source that differs from the lock', async () => {
    const project = await fixture('export default class EntryAbility extends UniEntryAbility {}');
    project.write('native-voice-fixture.so', 'different library NwRemotePresenceContractV1');
    expect(project.run(false, true).stderr).toContain('鸿蒙 RTC 库与锁文件不一致');
    project.write('native-voice-fixture.so', 'fixture NwRemotePresenceContractV1');
    project.write('scripts/voip-native/harmony-voice-qa/transport/rtc.go', 'changed RTC source');
    expect(project.run(false, true).stderr).toContain('鸿蒙 RTC 源码与锁文件不一致');
  });

  it('fails clearly when production native meeting audio is enabled without its library', async () => {
    const project = await fixture('export default class EntryAbility extends UniEntryAbility {}');
    const result = spawnSync(process.execPath, ['scripts/prepare-voip-harmony.mjs', 'unpackage/app-harmony'], {
      cwd: project.directory, encoding: 'utf8',
      env: { ...process.env, NUWAX_HARMONY_NATIVE_MEETING_AUDIO: '1', NUWAX_HARMONY_RTC_LIBRARY: '' },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('找不到鸿蒙 RTC 库');
  });

  it('rejects staging the native voice library in the standard project', async () => {
    const project = await fixture('export default class EntryAbility extends UniEntryAbility {}');
    const original = project.read(moduleFile);
    const result = project.run(true);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('isolated VoIP business QA output');
    expect(project.read(moduleFile)).toBe(original);
  });

  it('registers before existing initialization and ignores mentions of onCreate outside the lifecycle method', async () => {
    const project = await fixture(`// See onCreate() for initialization.
export default class EntryAbility extends UniEntryAbility {
  override onCreate(
    want: Want,
    launchParam: AbilityConstant.LaunchParam
  ): void {
    super.onCreate(want, launchParam)
  }
}`);
    const result = project.run();
    expect(result.status, result.stderr).toBe(0);
    expect(project.read(abilityFile)).toMatch(/\): void \{\s+VoipBridge\.bindPush\(this\)\s+super\.onCreate/);
  });

  it('rejects an asynchronous onCreate before modifying the generated manifest', async () => {
    const project = await fixture(`export default class EntryAbility extends UniEntryAbility {
  async onCreate(want: Want): Promise<void> {
    await loadConfig(want)
  }
}`);
    const original = project.read(moduleFile);
    const result = project.run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('EntryAbility.onCreate must be synchronous');
    expect(project.read(moduleFile)).toBe(original);
  });
});
