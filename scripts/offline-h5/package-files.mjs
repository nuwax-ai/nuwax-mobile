import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

/**
 * 离线包校验清单。文件名不能以 manifest.json 结尾。
 * HBuilderX 读自定义基座 apk 时，用 entryName.endsWith("manifest.json")
 * 取最后一个清单的 id 作为 appid。本清单没有 id，又排在
 * assets/apps/__UNI__xxx/www/manifest.json 之后，会把 appid 读成空，
 * 资源被同步到 apps/null，基座就弹出「未检测到应用资源」。
 */
export const RESOURCE_LIST_FILE = 'offline-h5-resources.json';
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
// Vite 在加载配置时临时写入并异步删除此文件，并不是项目源码。
export const isViteConfigTemporary = relative => /^vite\.config\.mjs\.timestamp-\d+-[0-9a-f]+\.mjs$/.test(relative);

export function sourceSnapshot(root) {
  const entries = [];
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      if (['.git', 'node_modules', 'unpackage', '.hbuilderx', '.diag', '.local-signing', 'local-signing'].includes(name)) continue;
      const file = path.join(dir, name);
      const relative = path.relative(root, file).split(path.sep).join('/');
      if (relative === 'out' || relative === '.claude' || relative.startsWith('static/app/') || isViteConfigTemporary(relative)) continue;
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) walk(file);
      else if (/\.(uts|uvue|vue|js|mjs|css|scss|html)$/.test(name) || ['pages.json', 'manifest.json', 'package.json'].includes(relative)) entries.push([relative, digest(fs.readFileSync(file))]);
    }
  }
  walk(root);
  return { entries, fingerprint: digest(JSON.stringify(entries)) };
}

export const sourceFingerprint = root => sourceSnapshot(root).fingerprint;

export function assertSourceUnchanged(before, after) {
  if (before.fingerprint === after.fingerprint) return;
  const previous = new Map(before.entries);
  const current = new Map(after.entries);
  const changes = [];
  for (const [file, hash] of previous) {
    if (!current.has(file)) changes.push(`删除: ${file}`);
    else if (current.get(file) !== hash) changes.push(`修改: ${file}`);
  }
  for (const [file] of current) {
    if (!previous.has(file)) changes.push(`新增: ${file}`);
  }
  throw new Error(`源码在编译期间发生变化，请重新构建\n${changes.join('\n')}`);
}
/** macOS 会在资源目录留下 .DS_Store。清单可能记下它，云打包又不会打进 APK。 */
function isDesktopStoreFile(resourcePath) {
  return resourcePath === '.DS_Store' || resourcePath.endsWith('/.DS_Store');
}

export function verifyResourcePackage(directory) {
  directory = path.resolve(directory);
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, RESOURCE_LIST_FILE), 'utf8'));
  if (manifest.schemaVersion !== 1 || manifest.protocolVersion !== 1 || !Array.isArray(manifest.files) || !manifest.files.length) throw new Error('Unsupported or empty offline H5 package');
  const seen = new Set();
  for (const entry of manifest.files) {
    if (typeof entry.path !== 'string' || entry.path.includes('\\') || entry.path.startsWith('/') || entry.path.split('/').some(p => !p || p === '.' || p === '..') || seen.has(entry.path)) throw new Error('Invalid resource path');
    seen.add(entry.path);
    if (isDesktopStoreFile(entry.path)) continue;
    const file = path.join(directory, entry.path);
    for (let current = file; current !== path.resolve(directory); current = path.dirname(current)) {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error(`Symlink resource: ${entry.path}`);
    }
    const bytes = fs.readFileSync(file);
    if (bytes.length !== entry.bytes || digest(bytes) !== entry.sha256) throw new Error(`Offline resource missing or modified: ${entry.path}`);
  }
  if (!seen.has('index.html') || !seen.has('app-bundle.js') || !seen.has('offline-h5-bridge.js')) throw new Error('Missing offline entry or bridge');
  if (digest(JSON.stringify(manifest.files)) !== manifest.resourceVersion) throw new Error('Resource manifest version mismatch');
  return manifest;
}
