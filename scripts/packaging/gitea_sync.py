"""把 GitHub、内网两个远端上需求分支的最新代码同步到 Gitea，供「移动端手动打包」检出。

Gitea 仓库不是镜像，而手动打包只检出它自己的分支。能写它的只有打包机上的部署密钥，打包机又未必连得上源码
所在的远端，所以分两段：本机在仓库检出里核对各远端的分支头，把新增的对象打成包，经 ssh 交给打包机；打包机以
Gitea 分支当前的头为父节点造一个同步提交，普通推送（只快进）并回读。tag 和 Release 由打包流水线自己登记。

地址、分支、远端这些环境相关的值都不写在代码里，全部来自 NUWAX_GITEA_* 环境变量。本机的可以放在
scripts/local-gitea.env（不进仓库，模板是 scripts/local-gitea.env.example）；打包机的放在启动包装同目录的 gitea-sync.env。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

VERSION = '1'
PREFIX = 'GITEA-SYNC-RESULT '
SCRIPT = 'gitea_sync.py'
ENV_FILE = 'scripts/local-gitea.env'
ENV_EXAMPLE = 'scripts/local-gitea.env.example'
MACHINE_ENV = 'gitea-sync.env'
SYNCED = re.compile(r'chore\(sync\): 同步 (\S+) \(([0-9a-f]{40})\)')
SHA = '[0-9a-f]{40}'
STALE = 24 * 60 * 60


def git(*args, env=None, cwd=None, data=None, check=True, both=False, raw=False):
    """运行 git，返回标准输出的文本（raw 时为字节，both 时并入标准错误）；check 为假时返回 (退出码, 输出)。"""
    try:
        done = subprocess.run(['git', *args], cwd=cwd, env={**os.environ, **(env or {})}, input=data,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT if both else subprocess.PIPE)
    except OSError as exc:
        raise ValueError(f'无法运行 git：{exc}')
    text = done.stdout.decode(errors='replace').strip()
    if check and done.returncode:
        err = done.stderr.decode(errors='replace').strip() if done.stderr else ''
        raise ValueError(f'git {args[0]} 失败：{(err + chr(10) + text)[-800:]}')
    return done.stdout if raw else (text if check else (done.returncode, text))


def need(*names):
    """配置项缺了就一次列全。"""
    missing = [name for name in names if not os.environ.get(name)]
    if missing:
        raise ValueError(f'没有配置 {"、".join(missing)}。写进环境变量，或填在 {os.environ.get("NUWAX_GITEA_ENV") or ENV_FILE}（模板 {ENV_EXAMPLE}）')


def load_env():
    """读 ENV 文件里的 KEY=VALUE，可带 export、引号和注释；已经在环境里的变量优先。"""
    path = Path(os.environ.get('NUWAX_GITEA_ENV') or Path(git('rev-parse', '--show-toplevel'))/ENV_FILE)
    if not path.is_file():
        return
    for line in path.read_text(encoding='utf-8').splitlines():
        matched = re.fullmatch(r'\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*', line)
        if not matched:
            continue
        key, value = matched.groups()
        if len(value) > 1 and value[0] == value[-1] and value[0] in '\'"':
            value = value[1:-1]
        os.environ.setdefault(key, value)


def call(params, data=None):
    """经 ssh 请打包机执行一段，取回它的结果行。"""
    remote = f'{os.environ["NUWAX_GITEA_SERVE"]} --serve ' + ' '.join(shlex.quote(param) for param in params)
    try:
        done = subprocess.run([os.environ.get('NUWAX_GITEA_SSH', 'ssh'), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15',
                               os.environ['NUWAX_GITEA_HOST'], remote],
                              input=data or b'', stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=900)
    except subprocess.TimeoutExpired:
        raise ValueError('等待打包机应答超时')
    except OSError as exc:
        raise ValueError(f'无法运行 ssh：{exc}')
    lines = [line[len(PREFIX):] for line in done.stdout.decode(errors='replace').splitlines() if line.startswith(PREFIX)]
    if not lines:
        raise ValueError('打包机没有应答：' + done.stderr.decode(errors='replace').strip()[-800:])
    result = json.loads(lines[-1])
    if 'error' in result:
        raise ValueError(result['error'])
    return result


def remotes():
    """按 NUWAX_GITEA_SOURCES 的地址特征认出各源远端，不依赖远端别名。"""
    features = os.environ['NUWAX_GITEA_SOURCES'].split()
    found = {}
    for name in git('remote').split():
        url = git('remote', 'get-url', name)
        for index, feature in enumerate(features):
            if re.search(re.escape(feature).replace('/', '[:/]'), url):
                found[index] = name
    if len(found) != len(features):
        raise ValueError(f'按 NUWAX_GITEA_SOURCES 没能在本仓库的远端里认出 {len(features)} 个源仓库，或用 --remotes 指定')
    return [found[index] for index in range(len(features))]


def pick(args):
    """取各远端的分支头，必须一致；返回要同步的提交，它必须在已推送的历史里。"""
    git('check-ref-format', '--branch', args.branch)
    sources = args.remotes or remotes()
    if args.commit.startswith('-') or any(source.startswith('-') for source in sources):
        raise ValueError('远端名和提交不能以 - 开头')
    heads = {}
    for remote in sources:
        if args.no_fetch:
            code, head = git('rev-parse', '--quiet', '--verify', f'refs/remotes/{remote}/{args.branch}', check=False)
        else:
            git('fetch', '--quiet', remote, args.branch)
            code, head = git('ls-remote', remote, f'refs/heads/{args.branch}', check=False)
            head = head.split()[0] if head else ''
        if code or not re.fullmatch(SHA, head):
            raise ValueError(f'{remote} 上取不到分支 {args.branch}：{head[:300] or "没有这个分支"}')
        heads[remote] = head
    if len(set(heads.values())) != 1:
        raise ValueError('各远端分支头不一致，先对齐再打包：' + '，'.join(f'{remote}={head[:10]}' for remote, head in heads.items()))
    head = next(iter(heads.values()))
    if not args.commit:
        return head, heads
    code, source = git('rev-parse', '--quiet', '--verify', f'{args.commit}^{{commit}}', check=False)
    if code:
        raise ValueError(f'本地没有提交 {args.commit}')
    if git('merge-base', '--is-ancestor', source, head, check=False)[0]:
        raise ValueError(f'提交 {source[:10]} 不在 {args.branch} 已推送的历史里，不能打包')
    return source, heads


def newer(source, other):
    """other 是 source 的前代（含相同）；本地没有 other 时视为不是。"""
    if git('cat-file', '-e', other + '^{commit}', check=False)[0]:
        return False
    return not git('merge-base', '--is-ancestor', other, source, check=False)[0]


def next_build(tags):
    """Build 号接着 Gitea 上所有版本里最大的往下排，换版本后 versionCode 也不回退。"""
    used = [int(match.group(1)) for tag in tags for match in [re.fullmatch(r'v[0-9.]+\+([0-9]+)', tag)] if match]
    return max(used, default=0) + 1


def client(args):
    source, heads = pick(args)
    tree = git('rev-parse', f'{source}^{{tree}}')
    try:
        version = args.version or json.loads(git('show', f'{source}:manifest.json'))['versionName']
    except (ValueError, KeyError):
        raise ValueError('读不到源码 manifest.json 的 versionName，用 --version 指定')
    probe = call(['--probe', '--branch', args.branch])

    def hint():
        return f'下一步：打开 {os.environ["NUWAX_GITEA_WEB"]}，运行工作流，分支 {args.branch}，版本 {version}，Build {next_build(probe["tags"])}'

    try:
        if probe['script_version'] != VERSION:
            raise ValueError(f'打包机上的脚本是第 {probe["script_version"]} 版，本机是第 {VERSION} 版。先运行 --install')
        if probe['tree'] == tree:
            print(f'Gitea 的 {args.branch} 已是 {source[:10]} 这份代码，不用同步。\n{hint()}')
            return 0
        recorded = probe['recorded_source']
        if recorded and not args.allow_diverged and not newer(source, recorded):
            raise ValueError(f'Gitea 上现有的代码 {recorded[:10]} 不是 {source[:10]} 的前代。确认要回退或换代码线时加 --allow-diverged')
        name, email = git('config', 'user.name', check=False)[1], git('config', 'user.email', check=False)[1]
        if not (name and email):
            raise ValueError('先设置 git user.name 和 user.email')
        params = ['--apply', '--branch', args.branch, '--tmp', probe['tmp'], '--base', probe['head'], '--tree', tree,
                  '--source', source, '--author-name', name, '--author-email', email]
        for trailer in args.trailer:
            params += ['--trailer', trailer]
        if args.dry_run:
            params.append('--dry-run')
        # 本机没有旧树的对象时无法按它裁剪，整棵新树都打进包，打包机上多出来的对象无害
        revs = tree + ('' if git('cat-file', '-e', probe['tree'], check=False)[0] else '\n^' + probe['tree'])
        pack = git('pack-objects', '--revs', '--stdout', '--delta-base-offset', data=revs.encode(), raw=True)
        result = call(params, pack)
        if result['tree'] != tree:
            raise ValueError('打包机回读的树哈希与源提交不一致')
    finally:
        try:
            call(['--cleanup', '--tmp', probe['tmp']])
        except ValueError:
            pass
    done = '试推通过，没有改动 Gitea' if args.dry_run else '已推送并回读分支头和树哈希'
    print(f'源码：{args.branch} = {source[:10]}（{"、".join(heads)} 一致）\n'
          f'Gitea：{probe["head"][:10]} → {result["head"][:10]}，{done}\n{hint()}')
    return 0


def install():
    """把本文件和启动包装放到打包机；打包机自己的配置在包装同目录的 gitea-sync.env，已有的不动。"""
    serve, host = os.environ['NUWAX_GITEA_SERVE'], os.environ['NUWAX_GITEA_HOST']
    folder = serve.rsplit('/', 1)[0]
    wrapper = ('#!/bin/sh\n# 由 gitea_sync.py --install 生成，不要手改；这台机器的配置放同目录的 ' + MACHINE_ENV + '。\n'
               'dir=$(dirname "$0")\n[ ! -f "$dir/' + MACHINE_ENV + '" ] || . "$dir/' + MACHINE_ENV + '"\n'
               'exec "${NUWAX_GITEA_PYTHON:-python3}" "$dir/' + SCRIPT + '" "$@"\n')
    url = os.environ.get('NUWAX_GITEA_URL')
    machine = ('# 这台打包机的同步配置（ENV 格式）。两项都要有：\n'
               '# NUWAX_GITEA_URL  Gitea 仓库的 git 地址\n'
               '# GIT_SSH_COMMAND  使用 Tag 部署密钥的 ssh 命令\n'
               + (f'NUWAX_GITEA_URL={url}\n' if url else '# NUWAX_GITEA_URL=ssh://git@gitea:2223/ci/example.git\n')
               + "# GIT_SSH_COMMAND='ssh -i /path/to/deploy-key -o IdentitiesOnly=yes'\n")

    def run(cmd, data=None):
        done = subprocess.run([os.environ.get('NUWAX_GITEA_SSH', 'ssh'), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, cmd],
                              input=data or b'', stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if done.returncode:
            raise ValueError('安装失败：' + done.stderr.decode(errors='replace').strip()[-800:])

    run(f'mkdir -p {folder}')
    run(f'cat > {folder}/{SCRIPT}', Path(__file__).read_bytes())
    run(f'[ -f {folder}/{MACHINE_ENV} ] || cat > {folder}/{MACHINE_ENV}', machine.encode())
    run(f'cat > {serve} && chmod 700 {serve}', wrapper.encode())
    print(f'已安装到 {host}:{serve}（第 {call(["--script-version"])["script_version"]} 版）')
    return 0


def temp(args, root):
    """校验临时仓库的位置：必须在临时根目录下、带本脚本的前缀；已被清掉时返回 None。"""
    work = Path(args.tmp or '').resolve()
    if work.parent != root or not work.name.startswith('gitea-sync.'):
        raise ValueError('临时仓库路径不符，请重跑')
    return work if work.exists() else None


def probe(args, url, root):
    for stale in root.glob('gitea-sync.*'):
        if time.time() - stale.stat().st_mtime > STALE:
            shutil.rmtree(stale, ignore_errors=True)
    ref = f'refs/heads/{args.branch}'
    found = git('ls-remote', url, ref)
    if not found:
        raise ValueError(f'Gitea 上没有分支 {args.branch}，先请有写权限的人建立')
    head = found.split()[0]
    tags = [line.split('\t')[1][len('refs/tags/'):] for line in git('ls-remote', url, 'refs/tags/*').splitlines()
            if not line.endswith('^{}')]
    work = Path(tempfile.mkdtemp(prefix='gitea-sync.', dir=str(root)))
    try:
        repo = str(work/'repo.git')
        git('init', '-q', '--bare', repo)
        git('-C', repo, 'fetch', '-q', '--depth', '1', url, f'{ref}:refs/gitea-sync/base')
        if git('-C', repo, 'rev-parse', 'refs/gitea-sync/base') != head:
            raise ValueError(f'{args.branch} 在取基线时被别人改动，请重跑')
        tree = git('-C', repo, 'rev-parse', 'refs/gitea-sync/base^{tree}')
        subject = git('-C', repo, 'log', '-1', '--format=%s', 'refs/gitea-sync/base')
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    synced = SYNCED.fullmatch(subject)
    return {'script_version': VERSION, 'tmp': str(work), 'head': head, 'tree': tree, 'tags': tags,
            'recorded_source': synced.group(2) if synced and synced.group(1) == args.branch else None}


def apply(args, url, root):
    work = temp(args, root)
    repo = str(work/'repo.git') if work else ''
    if not work or git('-C', repo, 'rev-parse', 'refs/gitea-sync/base') != args.base:
        raise ValueError('临时仓库里的基线与请求不符，请重跑')
    try:
        pack = sys.stdin.buffer.read()
        if not pack.startswith(b'PACK'):
            raise ValueError('收到的不是 git 数据包')
        git('-C', repo, 'index-pack', '--stdin', data=pack)
        try:
            objects = [line.split(' ', 1)[0] for line in git('-C', repo, 'rev-list', '--objects', args.tree).splitlines()]
            kinds = git('-C', repo, 'cat-file', '--batch-check=%(objectname) %(objecttype)', data='\n'.join(objects).encode())
        except ValueError:
            objects = []
        if not objects or 'missing' in kinds:
            raise ValueError('新代码的对象不全，无法继续')
        who = {'GIT_AUTHOR_NAME': args.author_name, 'GIT_AUTHOR_EMAIL': args.author_email,
               'GIT_COMMITTER_NAME': args.author_name, 'GIT_COMMITTER_EMAIL': args.author_email}
        message = ['-m', f'chore(sync): 同步 {args.branch} ({args.source})']
        if args.trailer:
            message += ['-m', '\n'.join(args.trailer)]
        new = git('-C', repo, 'commit-tree', args.tree, '-p', args.base, *message, env=who)
        if git('-C', repo, 'rev-parse', f'{new}^{{tree}}') != args.tree:
            raise ValueError('同步提交的树与请求不符')
        ref = f'refs/heads/{args.branch}'
        if git('ls-remote', url, ref).split()[0] != args.base:
            raise ValueError(f'{args.branch} 在同步期间被别人改动，请重跑')
        step = rf'^\s*{args.base[:7]}[0-9a-f]*\.\.{new[:7]}[0-9a-f]*\s+\S+ -> {re.escape(args.branch)}$'
        if not re.search(step, git('-C', repo, 'push', '--dry-run', url, f'{new}:{ref}', both=True), re.M):
            raise ValueError('试推结果不是快进，已停止')
        if not args.dry_run:
            git('-C', repo, 'push', url, f'{new}:{ref}')
            if git('ls-remote', url, ref).split()[0] != new:
                raise ValueError('远端分支头回读失败')
            git('-C', repo, 'fetch', '-q', '--depth', '1', url, f'{ref}:refs/gitea-sync/after')
            if git('-C', repo, 'rev-parse', 'refs/gitea-sync/after^{tree}') != args.tree:
                raise ValueError('远端树回读失败')
        return {'script_version': VERSION, 'head': new, 'tree': args.tree}
    finally:
        shutil.rmtree(work, ignore_errors=True)


def server(args):
    if sum(map(bool, (args.script_version, args.probe, args.apply, args.cleanup))) != 1:
        raise ValueError('每次只做一种打包机操作')
    if args.script_version:
        return {'script_version': VERSION}
    url = os.environ.get('NUWAX_GITEA_URL') or os.environ.get('CI_TAG_URL')
    if not url:
        raise ValueError(f'这台打包机没有配置 NUWAX_GITEA_URL，填在启动包装同目录的 {MACHINE_ENV}')
    if not args.cleanup:
        git('check-ref-format', '--branch', args.branch)
    if args.apply and not (args.tmp and args.base and args.tree and args.source):
        raise ValueError('缺少临时仓库或提交哈希')
    for name in ('base', 'tree', 'source'):
        if getattr(args, name) and not re.fullmatch(SHA, getattr(args, name)):
            raise ValueError(f'{name} 不是完整的提交哈希')
    root = Path(os.environ.get('NUWAX_GITEA_TMP') or tempfile.gettempdir()).resolve()
    root.mkdir(parents=True, exist_ok=True)
    if args.probe:
        return probe(args, url, root)
    work = temp(args, root)
    if args.cleanup:
        if work:
            shutil.rmtree(work, ignore_errors=True)
        return {}
    return apply(args, url, root)


def main():
    parser = argparse.ArgumentParser(description='把需求分支的最新代码同步到 Gitea，供「移动端手动打包」检出')
    parser.add_argument('--branch', help='要同步的分支；默认取 NUWAX_GITEA_BRANCH')
    parser.add_argument('--commit', help='同步到分支上的某个提交；默认取分支头')
    parser.add_argument('--remotes', nargs='+', help='取分支头的各远端；默认按 NUWAX_GITEA_SOURCES 的地址特征去认')
    parser.add_argument('--dry-run', action='store_true', help='走到试推为止，不改 Gitea')
    parser.add_argument('--allow-diverged', action='store_true', help='所选提交不比 Gitea 现有代码新时照样同步')
    parser.add_argument('--trailer', action='append', default=[], help='追加到同步提交说明末尾的一行，可重复')
    parser.add_argument('--install', action='store_true', help='把打包机一端安装到 NUWAX_GITEA_HOST 后退出')
    parser.add_argument('--no-fetch', action='store_true', help=argparse.SUPPRESS)
    parser.add_argument('--version', help=argparse.SUPPRESS)
    for name in ('serve', 'script-version', 'probe', 'apply', 'cleanup'):
        parser.add_argument('--' + name, action='store_true', help=argparse.SUPPRESS)
    for name in ('tmp', 'base', 'tree', 'source', 'author-name', 'author-email'):
        parser.add_argument('--' + name, help=argparse.SUPPRESS)
    args = parser.parse_args()
    args.commit, args.trailer = args.commit or '', args.trailer or []
    try:
        if not args.serve:
            load_env()
            required = ['NUWAX_GITEA_HOST', 'NUWAX_GITEA_SERVE'] if args.install else [
                'NUWAX_GITEA_WEB', 'NUWAX_GITEA_HOST', 'NUWAX_GITEA_SERVE', 'NUWAX_GITEA_SOURCES']
            if not args.install and not (args.branch or os.environ.get('NUWAX_GITEA_BRANCH')):
                required.append('NUWAX_GITEA_BRANCH')
            need(*required)
            args.branch = args.branch or os.environ['NUWAX_GITEA_BRANCH']
            if re.fullmatch(r'\$HOME/[A-Za-z0-9_./-]+|[A-Za-z0-9_./-]+', os.environ.get('NUWAX_GITEA_SERVE', '')) is None:
                raise ValueError('NUWAX_GITEA_SERVE 只能由字母、数字和 _./- 组成，可以用 $HOME 开头')
            if args.install:
                return install()
            return client(args)
        result = server(args)
    except Exception as exc:  # 打包机一端必须用结果行应答，不能只留一段 traceback
        message = str(exc) or type(exc).__name__
        if args.serve:
            print(PREFIX + json.dumps({'error': message}))
        else:
            print('同步未完成：' + message, file=sys.stderr)
        return 1
    print(PREFIX + json.dumps(result))
    return 0


if __name__ == '__main__':
    sys.exit(main())
