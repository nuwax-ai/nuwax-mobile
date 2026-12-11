#!/usr/bin/env python3
"""校验并准备录音 Live Activity 扩展的云打包材料。

HBuilderX 云打包不会编译 Widget 源码，只消费预先编好、签好名的 .appex，外加
扩展自己的描述文件。本脚本做四件事：

1. 校验 .appex：Bundle ID、可执行文件、签名，以及版本是否与 manifest.json 一致；
2. 校验扩展描述文件：App ID / Team / 有效期，并要求与 .appex 内嵌描述文件同 UUID；
3. 把 .appex 放进 UTS 插件目录，把描述文件复制到 ``nativeResources/ios/``
   （``ios-extension.json`` 的 profile 是相对路径，云打包时文件必须在位）；
4. 保证 ``nativeResources/ios/ios-extension.json`` 里有对应节点。

正常本地打包（``make base-ios-device`` / ``make ios-tester``）不需要本脚本：
``prepare-ios.py`` 已经把 Widget 作为真实 target 编进包里。

用法::

    python3 scripts/voice-note/prepare-live-activity-cloud.py --check            # 开发件只校验
    python3 scripts/voice-note/prepare-live-activity-cloud.py                    # 开发件（自定义基座/联调）
    python3 scripts/voice-note/prepare-live-activity-cloud.py --distribution     # 上架件（Release + 发行描述文件）
    python3 scripts/voice-note/prepare-live-activity-cloud.py --distribution --retag-version
                                                                                 # 发版：只对齐版本号并重签，不重编
    python3 scripts/voice-note/prepare-live-activity-cloud.py --clean            # 云打包完成后清理

项目里固定使用 ``nativeResources/ios/NuwaxVoiceNoteWidget.mobileprovision`` 这个文件名，
开发/发行只是替换文件内容，``ios-extension.json`` 不需要跟着改。
版本号变化后必须重新出一次本地包再跑本脚本，否则版本校验会失败。
"""
import argparse
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PLUGIN = Path('uni_modules/nuwax-stream-pcm-player/utssdk/app-ios')
APPEX_NAME = 'VoiceNoteLiveActivity.appex'
BUNDLE_ID = 'com.nuwax.app.voicenote'
HOST_BUNDLE_ID = 'com.nuwax.app'
# 项目里固定用这个中性文件名，开发/发行只替换文件内容，避免来回改 ios-extension.json。
STAGED_PROFILE_NAME = 'NuwaxVoiceNoteWidget.mobileprovision'
DEV_PROFILE_NAME = 'NuwaxVoiceNoteWidgetDevelopment.mobileprovision'
DIST_PROFILE_NAME = 'NuwaxVoiceNoteWidgetDistribution.mobileprovision'
EXTENSION_CONFIG = Path('nativeResources/ios/ios-extension.json')
DEBUG_APPEX = ROOT / 'out/ios-host-derived/Build/Products/Debug-iphoneos/UniAppX.app/PlugIns' / APPEX_NAME
RELEASE_APPEX_CANDIDATES = [
    ROOT / 'out/ios-host-production-derived/Build/Products/Release-iphoneos/UniAppX.app/PlugIns' / APPEX_NAME,
    ROOT / 'out/ios-host-derived/Build/Products/Release-iphoneos/UniAppX.app/PlugIns' / APPEX_NAME,
]
SIGNING_HOME = Path(os.environ.get('NUWAX_SIGNING_HOME') or Path.home() / 'workspace/nuwax-signing')


def fail(message):
    sys.exit('错误：' + message)


def read_plist(path):
    return plistlib.loads(Path(path).read_bytes())


def decode_profile(path):
    try:
        raw = subprocess.run(['security', 'cms', '-D', '-i', str(path)],
                             capture_output=True, check=True).stdout
    except subprocess.CalledProcessError:
        fail('无法解码描述文件（不是有效的 .mobileprovision）：' + str(path))
    return plistlib.loads(raw)


def manifest_version():
    manifest = json.loads((ROOT / 'manifest.json').read_text())
    return str(manifest['versionName']), str(manifest['versionCode'])


def resolve_appex(appex):
    appex = Path(appex)
    if appex.suffix == '.app':
        appex = appex / 'PlugIns' / APPEX_NAME
    return appex


def certificate_team(name):
    """读钥匙串里证书的 OU（Team），用来避免选到个人 Team 的证书。"""
    pem = subprocess.run(['security', 'find-certificate', '-c', name, '-p'],
                         capture_output=True).stdout
    if not pem:
        return ''
    subject = subprocess.run(['openssl', 'x509', '-noout', '-subject'],
                             input=pem, capture_output=True).stdout.decode(errors='ignore')
    match = re.search(r'OU\s*=\s*([A-Z0-9]+)', subject)
    return match.group(1) if match else ''


def available_identity(team):
    """按 Team 选签名证书：优先发行证书，其次开发证书。"""
    output = subprocess.run(['security', 'find-identity', '-v', '-p', 'codesigning'],
                            capture_output=True, text=True).stdout
    identities = re.findall(r'"([^"]+)"', output)
    for prefix in ('Apple Distribution:', 'Apple Development:'):
        for name in identities:
            if name.startswith(prefix) and (not team or certificate_team(name) == team):
                return name
    fail('钥匙串里没有 Team %s 的可用签名证书；请导入对应 .p12。' % (team or '（任意）'))


def retag_appex(appex, profile):
    """把扩展的版本号对齐 manifest.json 并重签，避免每次发版都重新编译 widget。"""
    info_path = appex / 'Info.plist'
    info = read_plist(info_path)
    version_name, version_code = manifest_version()
    current = (str(info.get('CFBundleShortVersionString')), str(info.get('CFBundleVersion')))
    if current == (version_name, version_code):
        print('扩展版本已一致：%s (%s)，跳过重签。' % current)
        return
    teams = decode_profile(profile).get('TeamIdentifier') or []
    identity = available_identity(teams[0] if teams else '')
    info['CFBundleShortVersionString'] = version_name
    info['CFBundleVersion'] = version_code
    info_path.write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
    result = subprocess.run(['codesign', '--force', '--sign', identity, '--timestamp=none',
                             '--preserve-metadata=identifier,entitlements,flags', str(appex)],
                            capture_output=True)
    if result.returncode != 0:
        fail('扩展重签失败：' + result.stderr.decode(errors='ignore').strip())
    print('已把扩展版本改为 %s (%s) 并用「%s」重签。' % (version_name, version_code, identity))


def check_appex(appex):
    """返回内嵌描述文件信息；任何不一致直接退出。"""
    if not appex.is_dir():
        fail('找不到扩展：%s\n先出一次本地包（make base-ios-device），或显式传 --appex。' % appex)
    info = read_plist(appex / 'Info.plist')
    if info.get('CFBundleIdentifier') != BUNDLE_ID:
        fail('.appex 的 Bundle ID 是 %s，预期 %s' % (info.get('CFBundleIdentifier'), BUNDLE_ID))
    executable = appex / info.get('CFBundleExecutable', '')
    if not executable.is_file():
        fail('扩展缺少可执行文件：%s' % executable)

    version_name, version_code = manifest_version()
    appex_name = str(info.get('CFBundleShortVersionString'))
    appex_code = str(info.get('CFBundleVersion'))
    if (appex_name, appex_code) != (version_name, version_code):
        fail('扩展版本 %s (%s) 与 manifest.json %s (%s) 不一致；版本变化后需要重新出包再导出。'
             % (appex_name, appex_code, version_name, version_code))

    result = subprocess.run(['codesign', '--verify', '--strict', str(appex)], capture_output=True)
    if result.returncode != 0:
        fail('扩展签名校验失败：' + result.stderr.decode(errors='ignore').strip())

    embedded = appex / 'embedded.mobileprovision'
    if not embedded.is_file():
        fail('扩展缺少 embedded.mobileprovision，请从完整签名的产物导出。')
    return decode_profile(embedded)


def check_profile(profile, embedded, team_env=None, distribution=False):
    data = decode_profile(profile)
    entitlements = data.get('Entitlements', {})
    teams = data.get('TeamIdentifier') or []
    team = teams[0] if teams else ''
    if team_env and team != team_env:
        fail('描述文件 Team %s 与 IOS_DEVELOPMENT_TEAM %s 不一致' % (team, team_env))
    if not team:
        fail('描述文件缺少 TeamIdentifier')

    expected = team + '.' + BUNDLE_ID
    actual = entitlements.get('application-identifier', '')
    if actual != expected:
        fail('描述文件 App ID 是 %s，预期 %s' % (actual, expected))

    expiration = data.get('ExpirationDate')
    if not isinstance(expiration, datetime):
        fail('描述文件缺少到期时间')
    if expiration.replace(tzinfo=timezone.utc) < datetime.now(timezone.utc):
        fail('描述文件已过期：%s' % expiration)

    if distribution:
        if entitlements.get('get-task-allow') is True:
            fail('上架需要 App Store Distribution 描述文件，这份仍是开发描述文件（get-task-allow=true）。')
        if data.get('ProvisionedDevices'):
            fail('上架描述文件不应带设备列表；Ad Hoc 和 Development 都不行。')
        if data.get('ProvisionsAllDevices'):
            fail('这份是企业签（ProvisionsAllDevices），不能用于 App Store。')
        print('提示：发行描述文件与扩展内嵌的描述文件 UUID 不同属正常，DCloud 会用这份描述文件重签扩展。')
        return data

    if entitlements.get('get-task-allow') is not True:
        fail('这是发行/Ad Hoc 描述文件，本地调试请用 Development 描述文件（或用 --distribution）。')
    if not data.get('ProvisionedDevices'):
        fail('开发描述文件缺少设备列表。')
    embedded_uuid = str(embedded.get('UUID', '')).lower()
    profile_uuid = str(data.get('UUID', '')).lower()
    if embedded_uuid != profile_uuid:
        fail('扩展内嵌描述文件 UUID %s 与 %s 提供的 %s 不一致；请用同一份描述文件重新导出扩展。'
             % (embedded_uuid, DEV_PROFILE_NAME, profile_uuid))
    return data


def ensure_extension_config(profile_name):
    config_path = ROOT / EXTENSION_CONFIG
    config = json.loads(config_path.read_text()) if config_path.is_file() else {}
    node = config.setdefault(APPEX_NAME, {})
    wanted = {'identifier': BUNDLE_ID, 'profile': profile_name}
    changed = False
    for key, value in wanted.items():
        if node.get(key) != value:
            node[key] = value
            changed = True
    if changed:
        config_path.parent.mkdir(parents=True, exist_ok=True)
        config_path.write_text(json.dumps(config, ensure_ascii=False, indent=2) + '\n')
    return changed


def copy_appex(appex):
    destination = ROOT / PLUGIN / 'Plugins' / APPEX_NAME
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='nuwax-live-activity-', dir=destination.parent) as temp:
        staged = Path(temp) / APPEX_NAME
        shutil.copytree(appex, staged, symlinks=True)
        if destination.exists():
            shutil.rmtree(destination)
        staged.replace(destination)
    return destination


def copy_profile(profile):
    destination = ROOT / 'nativeResources/ios' / STAGED_PROFILE_NAME
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(profile, destination)
    os.chmod(destination, 0o600)
    return destination


def clean():
    removed = []
    appex = ROOT / PLUGIN / 'Plugins' / APPEX_NAME
    profile = ROOT / 'nativeResources/ios' / STAGED_PROFILE_NAME
    for item in (appex, profile):
        if item.exists():
            shutil.rmtree(item) if item.is_dir() else item.unlink()
            removed.append(str(item.relative_to(ROOT)))
    plugins_dir = ROOT / PLUGIN / 'Plugins'
    if plugins_dir.is_dir() and not any(plugins_dir.iterdir()):
        plugins_dir.rmdir()
    if removed:
        print('已清理云打包材料：' + '、'.join(removed))
    else:
        print('项目里没有需要清理的云打包材料。')
    print('ios-extension.json 的节点保留，下次准备时脚本会自动校验。')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--appex', type=Path, default=None,
                        help='已签名的 VoiceNoteLiveActivity.appex，或包含它的 UniAppX.app（默认按模式取本地基座产物）')
    parser.add_argument('--profile', type=Path, default=None,
                        help='扩展描述文件（默认按模式取签名目录里的 Development 或 Distribution 那份）')
    parser.add_argument('--distribution', action='store_true',
                        help='上架模式：用 Release 产物 + App Store Distribution 描述文件')
    parser.add_argument('--allow-debug-appex', action='store_true',
                        help='上架模式下仍允许 Debug 产物（仅排查用，不建议真正发行）')
    parser.add_argument('--retag-version', action='store_true',
                        help='把扩展版本改成 manifest.json 的版本并重签（发版改版本号后无需重新编译 widget）')
    parser.add_argument('--check', action='store_true', help='只校验，不复制、不修改 ios-extension.json')
    parser.add_argument('--clean', action='store_true', help='删除已 stage 到项目里的 appex 与描述文件')
    args = parser.parse_args()

    if args.clean:
        clean()
        return

    if args.distribution:
        if args.appex:
            appex = resolve_appex(args.appex)
        else:
            appex = next((p for p in RELEASE_APPEX_CANDIDATES if p.is_dir()), None)
            if appex is None:
                appex = resolve_appex(RELEASE_APPEX_CANDIDATES[0])
        profile = Path(args.profile).expanduser() if args.profile else SIGNING_HOME / 'ios-app' / DIST_PROFILE_NAME
        if not appex.is_dir() and args.allow_debug_appex and args.appex is None:
            appex = resolve_appex(DEBUG_APPEX)
        if not args.allow_debug_appex and 'Release-iphoneos' not in str(appex):
            fail('上架应使用 Release 产物：%s\n先出一次 Release 包，或显式传 --appex / --allow-debug-appex。' % appex)
    else:
        appex = resolve_appex(args.appex or DEBUG_APPEX)
        profile = Path(args.profile).expanduser() if args.profile else SIGNING_HOME / 'ios-app' / DEV_PROFILE_NAME

    if not profile.is_file():
        fail('找不到扩展描述文件：%s\n签名材料统一放在 %s 下，不要提交到仓库。' % (profile, SIGNING_HOME / 'ios-app'))

    if args.retag_version:
        retag_appex(appex, profile)

    embedded = check_appex(appex)
    check_profile(profile, embedded, os.environ.get('IOS_DEVELOPMENT_TEAM'), distribution=args.distribution)
    version_name, version_code = manifest_version()

    if args.check:
        print('校验通过（%s）：%s %s (%s)'
              % ('上架/发行' if args.distribution else '开发', BUNDLE_ID, version_name, version_code))
        print('未修改项目；去掉 --check 再跑一次即可落盘。')
        return

    staged_appex = copy_appex(appex)
    staged_profile = copy_profile(profile)
    config_changed = ensure_extension_config(STAGED_PROFILE_NAME)
    print('已就绪（%s）：' % ('上架/发行' if args.distribution else '开发'))
    print('  ' + str(staged_appex.relative_to(ROOT)))
    print('  ' + str(staged_profile.relative_to(ROOT)))
    print('  ' + str(EXTENSION_CONFIG) + ('（已更新）' if config_changed else '（无需修改）'))
    print('下一步：HBuilderX 云打包 iOS，证书与描述文件选主 App 那套（%s）。' % HOST_BUNDLE_ID)
    print('打包完成后执行 --clean，项目里就不会留下描述文件和 appex。')


if __name__ == '__main__':
    main()
