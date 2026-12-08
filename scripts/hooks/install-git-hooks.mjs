#!/usr/bin/env node
// 安装仓库受控的 git pre-push 钩子到当前仓的 .git/hooks/pre-push（保留既有 pre-commit 等钩子不动）。
import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const src = resolve(root, '.githooks', 'pre-push');
if (!existsSync(src)) {
  console.error(`[hooks:install] 未找到模板：${src}`);
  process.exit(1);
}

const dstRel = execFileSync('git', ['-C', root, 'rev-parse', '--git-path', 'hooks/pre-push'], {
  encoding: 'utf8',
}).trim();
const dst = resolve(root, dstRel);
mkdirSync(dirname(dst), { recursive: true });
copyFileSync(src, dst);
chmodSync(dst, 0o755);
console.log(`[hooks:install] 已安装 pre-push 钩子：${dst}`);
