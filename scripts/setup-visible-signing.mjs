#!/usr/bin/env node
// 将签名材料移到项目外的可见目录，同时保留旧路径供现有脚本和配置使用。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const legacy = path.join(root, '.local-signing');
const visible = path.join(path.dirname(root), `${path.basename(root)}-signing`);
const exists = p => { try { fs.lstatSync(p); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };

try {
  if (exists(legacy) && fs.lstatSync(legacy).isSymbolicLink()) {
    if (fs.realpathSync(legacy) !== fs.realpathSync(visible)) throw new Error('旧路径已经指向其他位置，请手动检查，未作更改');
  } else {
    if (!exists(legacy) || !fs.lstatSync(legacy).isDirectory()) throw new Error('找不到 .local-signing 目录，未作更改');
    if (exists(visible)) throw new Error(`目标已存在：${visible}；为避免覆盖，未作更改`);
    fs.renameSync(legacy, visible);
    try { fs.symlinkSync(visible, legacy, 'dir'); }
    catch (error) {
      try { fs.renameSync(visible, legacy); } catch { throw new Error(`创建兼容链接失败，请将 ${visible} 手动移回 ${legacy}`); }
      throw error;
    }
  }
  console.log(`HBuilderX 证书目录：${visible}`);
  console.log('旧的 .local-signing 路径继续有效。');
} catch (error) {
  console.error(`签名目录设置失败：${error.message}`);
  process.exitCode = 1;
}
