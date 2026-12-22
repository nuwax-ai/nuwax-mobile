import { createHash } from 'node:crypto';
import { readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// This exact runtime is shipped by the currently pinned HBuilderX Harmony build.
// Refuse unknown versions or edits instead of silently shipping an unverified patch.
const RUNTIME_VERSION = '5.33.2026102101';
const ORIGINAL_SHA256 = '3135509c81bbdd29c74caca0566760acc1a9a03d4171ce24a26e9ae45275988a';
const PATCHED_SHA256 = 'd866f85eefb919be821b1498f2ca3fcee51c5043512165c215d1cc1625dbf8fc';
const MARKER = '// nuwax-harmony-shared-redirect-chain';
const COOKIE_FUNCTION = `function getCookieSync(url: string): string {
    return webview.WebCookieManager.fetchCookieSync(url);
}`;
const SHARED_CHAIN = `
${MARKER}
// The interceptor is stateless. Sharing both it and the chain avoids retaining
// a request's lexical environment through a native global handle per request.
class NuwaxSharedRedirectInterceptor {
    interceptorType: ESObject = InterceptorType.REDIRECTION;
    async interceptorHandle(reqContext: ESObject, rspContext: ESObject): Promise<ESObject> {
        const url: string = rspContext.header['Location'] || rspContext.header['location'];
        if (!url) return true;
        reqContext.header['Cookie'] = getCookieSync(url);
        return true;
    }
}
let nuwaxSharedRedirectChain: ESObject = null;
function nuwaxApplySharedRedirectChain(request: ESObject): void {
    if (!HttpInterceptorChain) return;
    if (nuwaxSharedRedirectChain == null) {
        const chain = new HttpInterceptorChain();
        if (chain.addChain([new NuwaxSharedRedirectInterceptor()]) === false) {
            // Preserve the original one-request behavior and retry initialization
            // on the next request if the system could not add the interceptor.
            chain.apply(request);
            return;
        }
        nuwaxSharedRedirectChain = chain;
    }
    nuwaxSharedRedirectChain.apply(request);
}
`;

const digest = (value) => createHash('sha256').update(value).digest('hex');

/** Rewrite exactly the known framework shape; no files are accessed here. */
export function rewriteNetworkSource(source) {
  if (source.split(COOKIE_FUNCTION).length !== 2) throw new Error('Cookie 函数不符合预期');
  let result = source.replace(COOKIE_FUNCTION, `${COOKIE_FUNCTION}\n${SHARED_CHAIN}`);
  for (const suffix of ['', '__1', '__2']) {
    const name = `HttpInterceptorChain${suffix}`;
    const startToken = `    if (${name}) {`;
    const endToken = '        interceptorChain.apply(httpRequest);\n    }';
    const start = result.indexOf(startToken);
    if (start < 0 || result.indexOf(startToken, start + startToken.length) !== -1) {
      throw new Error(`${name} 拦截器块不符合预期`);
    }
    const end = result.indexOf(endToken, start);
    if (end < 0) throw new Error(`${name} 拦截器结束位置缺失`);
    const block = result.slice(start, end + endToken.length);
    if (!block.includes('class RedirectInterceptor') || !block.includes('getCookieSync(url)') ||
        !block.includes(`InterceptorType${suffix}.REDIRECTION`)) {
      throw new Error(`${name} 重定向逻辑不符合预期`);
    }
    result = result.slice(0, start) + '    nuwaxApplySharedRedirectChain(httpRequest);' + result.slice(end + endToken.length);
  }
  return result;
}

export function patchNetworkSource(source, expectedOriginal = ORIGINAL_SHA256, expectedPatched = PATCHED_SHA256) {
  const before = digest(source);
  if (before === expectedPatched) return { changed: false, source };
  if (before !== expectedOriginal || source.includes(MARKER)) throw new Error('uni-network 源码版本或内容已变化，请重新核验鸿蒙网络修复');
  const patched = rewriteNetworkSource(source);
  if (digest(patched) !== expectedPatched) throw new Error('uni-network 修复输出校验失败');
  return { changed: true, source: patched };
}

export async function prepareHarmonyNetwork(project) {
  const projectRoot = await realpath(resolve(project));
  const modulesRoot = await realpath(join(projectRoot, 'oh_modules'));
  const runtimeRoot = await realpath(join(modulesRoot, '@dcloudio', 'uni-app-x-runtime'));
  const withinModules = relative(modulesRoot, runtimeRoot);
  if (withinModules.startsWith('..') || withinModules === '') throw new Error('uni-network 运行时不在当前工程的 oh_modules 中');
  const packageInfo = JSON.parse(await readFile(join(runtimeRoot, 'oh-package.json5'), 'utf8'));
  if (packageInfo.version !== RUNTIME_VERSION) throw new Error(`不支持的鸿蒙运行时 ${packageInfo.version}；请核验网络修复后再构建`);
  const path = join(runtimeRoot, 'src/main/ets/modules/uni_modules/uni-network/utssdk/app-harmony/index.ets');
  const before = await readFile(path, 'utf8');
  const result = patchNetworkSource(before);
  if (!result.changed) return false;
  const mode = (await stat(path)).mode;
  const temporary = `${path}.nuwax-${process.pid}.tmp`;
  try {
    await writeFile(temporary, result.source, { mode, flag: 'wx' });
    await rename(temporary, path);
  } finally {
    // rename removes the temporary file on success; a failed write must not
    // leave an alternate network source for a later build to pick up.
    const { rm } = await import('node:fs/promises');
    await rm(temporary, { force: true });
  }
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (!process.argv[2]) throw new Error('请指定鸿蒙原生工程目录');
    const changed = await prepareHarmonyNetwork(process.argv[2]);
    console.log(`[harmony-network] ${changed ? '已准备' : '已存在'}共享重定向链修复`);
  } catch (error) {
    console.error(`[harmony-network] ${error.message}`);
    process.exitCode = 1;
  }
}
