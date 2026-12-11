#!/usr/bin/env python3
"""一条命令完成 iOS 云打包（含录音 Live Activity 扩展）。

做三件事：

1. 自动同步扩展版本并 stage 上架材料（Release appex + App Store 发行描述文件），
   等价于 ``prepare-live-activity-cloud.py --distribution --retag-version``；
2. 调用 HBuilderX CLI ``pack --platform ios`` 云打包；
3. 可选 ``--clean`` 在打包后清掉项目里的签名材料。

需要 HBuilderX 已启动、本项目已导入、且已登录 DCloud 账号。证书口令优先读环境变量
``IOS_DIST_CERT_PASSWORD``，不要写进仓库。

用法::

    pnpm ios:cloud:pack                 # 同步材料并云打包
    pnpm ios:cloud:pack -- --dry-run    # 只打印将要执行的命令
    pnpm ios:cloud:pack -- --clean      # 打包后清理项目里的签名材料
"""
import argparse
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PREPARE = ROOT / 'scripts/voice-note/prepare-live-activity-cloud.py'
HX_CLI = Path(os.environ.get('HX_CLI') or '/Applications/HBuilderX.app/Contents/MacOS/cli')
SIGNING_HOME = Path(os.environ.get('NUWAX_SIGNING_HOME') or Path.home() / 'workspace/nuwax-signing')
DEFAULT_CERT = SIGNING_HOME / 'ios-app' / 'DistributionCer.p12'
DEFAULT_PROFILE = SIGNING_HOME / 'ios-app' / 'NuwaxAppProfileDistribution.mobileprovision'
BUNDLE_ID = 'com.nuwax.app'


def masked(command):
    result = []
    skip_next = False
    for item in command:
        if skip_next:
            result.append('******')
            skip_next = False
            continue
        result.append(item)
        if item == '--ios.certpassword':
            skip_next = True
    return result


def run(command, dry_run):
    print('$ ' + ' '.join(masked(command)))
    if dry_run:
        return
    result = subprocess.run(command)
    if result.returncode != 0:
        sys.exit('命令失败（退出码 %d）' % result.returncode)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--dry-run', action='store_true', help='只打印命令，不执行')
    parser.add_argument('--no-sync', action='store_true', help='跳过扩展版本同步与 stage（材料已就绪时用）')
    parser.add_argument('--clean', action='store_true', help='云打包结束后清理项目里的签名材料')
    parser.add_argument('--cert', type=Path, default=DEFAULT_CERT, help='主 App 发行证书 p12')
    parser.add_argument('--profile', type=Path, default=DEFAULT_PROFILE, help='主 App 发行描述文件')
    parser.add_argument('--password', default=os.environ.get('IOS_DIST_CERT_PASSWORD', ''),
                        help='证书口令，默认读环境变量 IOS_DIST_CERT_PASSWORD')
    args = parser.parse_args()

    if not args.no_sync:
        run([sys.executable, str(PREPARE), '--distribution', '--retag-version'], args.dry_run)

    if not args.cert.is_file():
        sys.exit('找不到发行证书：%s' % args.cert)
    if not args.profile.is_file():
        sys.exit('找不到主 App 发行描述文件：%s' % args.profile)
    if not args.password:
        sys.exit('缺少证书口令：设置环境变量 IOS_DIST_CERT_PASSWORD 或传 --password。')

    pack = [str(HX_CLI), 'pack', '--platform', 'ios', '--project', str(ROOT),
            '--ios.bundle', BUNDLE_ID,
            '--ios.certfile', str(args.cert),
            '--ios.certpassword', args.password,
            '--ios.profile', str(args.profile)]
    run(pack, args.dry_run)

    if args.clean:
        run([sys.executable, str(PREPARE), '--clean'], args.dry_run)

    print('云打包已提交。产物在 HBuilderX 的打包结果里下载；如需再次打包，直接重跑本命令即可。')


if __name__ == '__main__':
    main()
