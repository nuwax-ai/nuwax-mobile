import { X509Certificate, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import JSON5 from 'json5';

const root = fileURLToPath(new URL('../', import.meta.url));
const hx = process.env.HBUILDERX_HOME;
const studio = process.env.DEVECO_HOME;
const profilePath = join(root, 'harmony-configs/build-profile.json5');
const manifestPath = join(root, 'manifest.json');
const keyAlias = process.env.NUWAX_HARMONY_KEY_ALIAS;
const fromHBuilder = process.argv.includes('--hbuilderx');

function setting(name) {
  const value = process.env[name];
  if (!value) throw new Error(`请在 scripts/local-secrets.env 配置 ${name}`);
  return value;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, options);
  if (result.error) throw result.error;
  return result;
}

function writeLocal(path, contents, mode = 0o600) {
  const temporary = path + '.' + randomUUID();
  try {
    writeFileSync(temporary, contents, { mode, flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function readTemplate() {
  const archive = join(hx, 'plugins/launcher-harmony/base/project-x.zip');
  const result = run('unzip', ['-p', archive, 'build-profile.json5'], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error('无法读取 HBuilderX 鸿蒙工程模板，请检查 HBUILDERX_HOME');
  return JSON5.parse(result.stdout);
}

// HBuilderX and Hvigor use the password encryption material beside the .p12.
function signingCipher(directory) {
  const sdk = join(studio, 'tools/hvigor/hvigor/src');
  const require = createRequire(import.meta.url);
  const daemon = require(join(sdk, 'base/daemon/const/daemon-const.js'));
  daemon.DEFAULT_DAEMON_META_PATH = join(directory, 'material');
  const paths = require(join(sdk, 'common/const/path-const.js'));
  paths.HVIGOR_PROJECT_ROOT_DIR = homedir();
  paths.HVIGOR_PROJECT_WRAPPER_HOME = join(homedir(), 'hvigor');
  paths.HVIGOR_PROJECT_CACHE_PATH = join(homedir(), '.hvigor');
  const { SessionIdHelper } = require(join(sdk, 'base/daemon/session/session-id.js'));
  const fail = () => { throw new Error('无法读取 DevEco 签名加密材料'); };
  const logger = { debug() {}, errorMessageExit: fail, printErrorExit: fail };
  SessionIdHelper.key = SessionIdHelper.getKey(daemon.DEFAULT_DAEMON_META_PATH, logger);
  return {
    decrypt: value => SessionIdHelper.decryptPwd(value, logger),
    encrypt: value => SessionIdHelper.encryptPwd(value, logger).toUpperCase(),
  };
}

async function promptPasswords() {
  if (!process.stdin.isTTY) throw new Error('请在终端运行此命令，以便输入签名口令');
  const silent = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const input = createInterface({ input: process.stdin, output: silent, terminal: true });
  async function ask(prompt) {
    process.stderr.write(prompt);
    try {
      return await input.question('');
    } finally {
      process.stderr.write('\n');
    }
  }
  try {
    const store = await ask('私钥库密码：');
    const key = await ask('私钥密码（与私钥库密码相同可直接回车）：');
    if (!store) throw new Error('请填写私钥库密码');
    return { store, key: key || store };
  } finally {
    input.close();
  }
}

function checkKeystore(storeFile, passwords) {
  const keytool = join(studio, 'jbr/Contents/Home/bin/keytool');
  const env = { ...process.env, NUWAX_SIGN_STORE_INPUT: passwords.store, NUWAX_SIGN_KEY_INPUT: passwords.key };
  const args = ['-storetype', 'PKCS12', '-keystore', storeFile, '-alias', keyAlias, '-storepass:env', 'NUWAX_SIGN_STORE_INPUT'];
  const request = run(keytool, ['-certreq', ...args, '-keypass:env', 'NUWAX_SIGN_KEY_INPUT'], { env });
  if (request.status !== 0) return null;
  const cert = run(keytool, ['-exportcert', ...args], { env });
  if (cert.status !== 0) return null;
  return new X509Certificate(cert.stdout);
}

function configureLaunchPaths({ applyEdits, modify }) {
  const configured = {
    distPathDev: process.env.NUWAX_HARMONY_DIST_PATH_DEV,
    distPathBuild: process.env.NUWAX_HARMONY_DIST_PATH_BUILD,
  };
  const overrides = Object.entries(configured).filter(([, value]) => value);
  if (!overrides.length) return;
  const path = join(root, '.hbuilderx/launch.json');
  const original = existsSync(path) ? readFileSync(path, 'utf8') : '{}\n';
  const launch = JSON5.parse(original);
  const configurations = launch.configurations ?? [];
  const index = configurations.findIndex(value => value.type === 'uni-app:app-harmony');
  const format = { formattingOptions: { insertSpaces: true, tabSize: 2 } };
  let updated = original;
  if (index === -1) {
    const paths = Object.fromEntries(overrides.map(([key, value]) => [key, resolve(root, value)]));
    updated = applyEdits(updated, modify(updated, ['configurations', configurations.length], {
      type: 'uni-app:app-harmony', ...paths,
    }, { ...format, isArrayInsertion: true }));
  } else {
    for (const [key, value] of overrides) {
      const target = resolve(root, value);
      if (configurations[index][key] !== target) {
        updated = applyEdits(updated, modify(updated, ['configurations', index, key], target, format));
      }
    }
  }
  if (updated !== original) {
    mkdirSync(dirname(path), { recursive: true });
    writeLocal(path, updated);
  }
}

async function main() {
  if (fromHBuilder && !process.env.NUWAX_HARMONY_SIGNING_DIR) return;
  setting('HBUILDERX_HOME');
  setting('DEVECO_HOME');
  setting('NUWAX_HARMONY_KEY_ALIAS');
  const signAlg = setting('NUWAX_HARMONY_SIGN_ALG');
  const directory = resolve(setting('NUWAX_HARMONY_SIGNING_DIR'));
  const signingFile = name => resolve(directory, setting(name));
  const storeFile = signingFile('NUWAX_HARMONY_KEYSTORE');
  const signing = [
    { name: 'default', certpath: signingFile('NUWAX_HARMONY_DEBUG_CERT'), profile: signingFile('NUWAX_HARMONY_DEBUG_PROFILE') },
    { name: 'release', certpath: signingFile('NUWAX_HARMONY_RELEASE_CERT'), profile: signingFile('NUWAX_HARMONY_RELEASE_PROFILE') },
  ];
  for (const file of [storeFile, ...signing.flatMap(({ certpath, profile }) => [certpath, profile])]) {
    if (!existsSync(file)) throw new Error(`缺少鸿蒙签名文件 ${file}`);
  }
  const originalProfile = existsSync(profilePath) ? readFileSync(profilePath, 'utf8') : '';
  const local = originalProfile ? JSON5.parse(originalProfile) : readTemplate();
  const products = local.app.products ??= [];
  const missingProducts = signing.filter(({ name }) => !products.some(product => product.name === name));
  if (missingProducts.length) {
    const defaults = readTemplate().app.products;
    for (const { name } of missingProducts) {
      const product = defaults.find(value => value.name === name);
      if (!product) throw new Error(`HBuilderX 鸿蒙模板缺少 ${name} 产品配置`);
      products.push(product);
    }
  }
  for (const product of products) {
    if (product.name === 'default' || product.name === 'release') product.signingConfig = product.name;
  }
  const sourceManifest = readFileSync(manifestPath, 'utf8');
  const inline = JSON5.parse(sourceManifest)['app-harmony']?.distribute?.signingConfigs ?? {};
  const existing = local.app.signingConfigs ?? [];
  const credentialPath = join(dirname(storeFile), 'material/nuwax-hbuilderx-passwords.json');
  const sharedPasswords = existsSync(credentialPath) ? JSON.parse(readFileSync(credentialPath, 'utf8')) : null;
  const cipher = signingCipher(dirname(storeFile));
  const savedPasswords = [...existing.map(entry => entry.material), sharedPasswords, ...Object.values(inline)];
  let encrypted;
  let passwords;
  let certificate;
  const configuredStorePassword = process.env.NUWAX_HARMONY_STORE_PASSWORD;
  if (configuredStorePassword) {
    passwords = { store: configuredStorePassword, key: process.env.NUWAX_HARMONY_KEY_PASSWORD || configuredStorePassword };
    certificate = checkKeystore(storeFile, passwords);
    if (!certificate) throw new Error('local-secrets.env 中的鸿蒙口令或别名与密钥库不匹配');
  } else {
    for (const saved of savedPasswords) {
      if (!saved?.storePassword || !saved.keyPassword) continue;
      try {
        passwords = { store: cipher.decrypt(saved.storePassword), key: cipher.decrypt(saved.keyPassword) };
      } catch {
        continue;
      }
      certificate = checkKeystore(storeFile, passwords);
      if (certificate) {
        encrypted = { storePassword: saved.storePassword, keyPassword: saved.keyPassword };
        break;
      }
    }
  }
  if (!certificate) {
    if (fromHBuilder) throw new Error('请同步签名材料目录中的加密口令文件，或在本机 local-secrets.env 中配置鸿蒙口令');
    passwords = await promptPasswords();
    certificate = checkKeystore(storeFile, passwords);
  }
  if (!certificate) throw new Error(`无法用别名 ${keyAlias} 打开签名私钥，请检查 .p12 和两项口令`);
  const publicKey = certificate.publicKey.export({ type: 'spki', format: 'der' });
  for (const { certpath } of signing) {
    const chain = readFileSync(certpath, 'utf8').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
    if (!chain.some(pem => new X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' }).equals(publicKey))) {
      throw new Error(`证书与签名私钥不匹配 ${certpath}`);
    }
  }
  encrypted ??= { storePassword: cipher.encrypt(passwords.store), keyPassword: cipher.encrypt(passwords.key) };
  local.app.signingConfigs = existing.filter(entry => entry.name !== 'default' && entry.name !== 'release');
  for (const { name, certpath, profile } of signing) {
    local.app.signingConfigs.push({
      name, type: 'HarmonyOS',
      material: { storeFile, keyAlias, ...encrypted, certpath, profile, signAlg },
    });
  }

  const require = createRequire(join(hx, 'plugins/uniapp-cli-vite/package.json'));
  const jsonEditor = require('jsonc-parser');
  let cleanedManifest = sourceManifest;
  if (Object.keys(inline).length) {
    const { applyEdits, modify } = jsonEditor;
    cleanedManifest = applyEdits(sourceManifest, modify(sourceManifest, ['app-harmony', 'distribute', 'signingConfigs'], {}, {}));
    if (Object.keys(JSON5.parse(cleanedManifest)['app-harmony'].distribute.signingConfigs).length) {
      throw new Error('无法清理 manifest.json 中覆盖本机配置的签名条目');
    }
  }
  if (readFileSync(manifestPath, 'utf8') !== sourceManifest) throw new Error('manifest.json 已变化，请重试');
  const nextProfile = JSON.stringify(local, null, 2) + '\n';
  if (nextProfile !== originalProfile) writeLocal(profilePath, nextProfile);
  if (cleanedManifest !== sourceManifest) writeLocal(manifestPath, cleanedManifest, statSync(manifestPath).mode & 0o777);
  configureLaunchPaths(jsonEditor);
  if (process.argv.includes('--save-credentials')) writeLocal(credentialPath, JSON.stringify(encrypted, null, 2) + '\n');
  console.log('已配置 HBuilderX Debug 和 Release 签名。运行到鸿蒙使用调试签名，发行到应用市场使用发布签名。');
}

main().catch(error => {
  console.error(`[harmony-signing] ${error.message}`);
  process.exitCode = 1;
});
