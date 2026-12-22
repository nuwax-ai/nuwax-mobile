#!/usr/bin/env node
// 将旧签名目录迁到项目内可见位置；保留旧路径兼容现有配置。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const legacy = path.join(root, '.local-signing');
const visible = path.join(root, 'local-signing');
const previous = path.join(path.dirname(root), `${path.basename(root)}-signing`);
const exists = p => { try { fs.lstatSync(p); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
try {
  if (exists(visible)) {
    if (!fs.statSync(visible).isDirectory() || !exists(legacy) || !fs.lstatSync(legacy).isSymbolicLink() || fs.realpathSync(legacy) !== fs.realpathSync(visible)) throw new Error('目标目录已存在，未作更改，请手动检查');
  } else {
    if (!exists(legacy)) throw new Error('找不到 .local-signing 目录，未作更改');
    const isLink = fs.lstatSync(legacy).isSymbolicLink();
    const source = isLink ? fs.realpathSync(legacy) : legacy;
    if (isLink && source !== previous) throw new Error('旧路径指向非预期位置，未作更改');
    if (!fs.statSync(source).isDirectory()) throw new Error('签名路径不是目录，未作更改');
    fs.renameSync(source, visible);
    try {
      if (isLink) fs.unlinkSync(legacy);
      fs.symlinkSync('local-signing', legacy, 'dir');
    } catch (error) {
      try { fs.renameSync(visible, source); if (isLink && !exists(legacy)) fs.symlinkSync(source, legacy, 'dir'); }
      catch { throw new Error(`迁移未完成，请检查 ${visible} 与 ${legacy}`); }
      throw error;
    }
  }
  console.log(`HBuilderX 证书目录：${visible}`);
  console.log('旧的 .local-signing 路径继续有效。');
} catch (error) {
  console.error(`签名目录设置失败：${error.message}`);
  process.exitCode = 1;
}
