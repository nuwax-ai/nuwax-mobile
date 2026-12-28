import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { transformSync } from 'esbuild';
import { patchNetworkSource, prepareHarmonyNetwork, rewriteNetworkSource } from '../../scripts/harmony-network-shared-chain.mjs';

const hash = (source: string) => createHash('sha256').update(source).digest('hex');
const cookieFunction = `function getCookieSync(url: string): string {
    return webview.WebCookieManager.fetchCookieSync(url);
}`;
const block = (suffix: string) => `    if (HttpInterceptorChain${suffix}) {
        const interceptorChain = new HttpInterceptorChain${suffix}();
        class RedirectInterceptor {
            interceptorType: ESObject = InterceptorType${suffix}.REDIRECTION;
            async interceptorHandle(reqContext: ESObject, rspContext: ESObject): Promise<ESObject> {
                const url: string = rspContext.header['Location'] || rspContext.header['location'];
                if (!url) return true;
                reqContext.header['Cookie'] = getCookieSync(url);
                return true;
            }
        }
        interceptorChain.addChain([new RedirectInterceptor()]);
        interceptorChain.apply(httpRequest);
    }`;
const original = `${cookieFunction}\n` + ['', '__1', '__2'].map((suffix, i) =>
  `function request${i}(httpRequest: ESObject): void {\n${block(suffix)}\n}`).join('\n');

describe('Harmony network runtime patch', () => {
  it('shares one stateless chain across requests and keeps the destination cookie isolated', async () => {
    const rewritten = rewriteNetworkSource(original);
    const js = transformSync(rewritten, { loader: 'ts', target: 'es2020' }).code;
    const chains: Array<{ interceptor: any; requests: any[] }> = [];
    class FakeChain {
      interceptor: any;
      requests: any[] = [];
      constructor() { chains.push(this); }
      addChain(items: any[]) { this.interceptor = items[0]; return true; }
      apply(request: any) { this.requests.push(request); request.chain = this; return true; }
    }
    const cookieValues: Record<string, string> = { 'https://one.test': 'one=1', 'https://two.test': 'two=2' };
    const webview = { WebCookieManager: { fetchCookieSync: (url: string) => cookieValues[url] } };
    const make = new Function('HttpInterceptorChain', 'HttpInterceptorChain__1', 'HttpInterceptorChain__2',
      'InterceptorType', 'webview', `${js}; return {request0,request1,request2};`);
    const requests = make(FakeChain, FakeChain, FakeChain, { REDIRECTION: 'redirect' }, webview);
    const targets = [{}, {}, {}];
    requests.request0(targets[0]); requests.request1(targets[1]); requests.request2(targets[2]);
    expect(chains).toHaveLength(1);
    expect(chains[0].requests).toEqual(targets);
    const one = { header: {} as Record<string, string> };
    const two = { header: {} as Record<string, string> };
    const absent = { header: {} as Record<string, string> };
    await Promise.all([
      chains[0].interceptor.interceptorHandle(one, { header: { Location: 'https://one.test' } }),
      chains[0].interceptor.interceptorHandle(two, { header: { location: 'https://two.test' } }),
      chains[0].interceptor.interceptorHandle(absent, { header: {} }),
    ]);
    expect(one.header.Cookie).toBe('one=1');
    expect(two.header.Cookie).toBe('two=2');
    expect(absent.header).toEqual({});
  });

  it('is idempotent and rejects unexpected or corrupted runtime sources', () => {
    const expected = rewriteNetworkSource(original);
    const first = patchNetworkSource(original, hash(original), hash(expected));
    expect(first).toEqual({ changed: true, source: expected });
    expect(patchNetworkSource(first.source, hash(original), hash(expected)).changed).toBe(false);
    expect(() => patchNetworkSource(`${original}\nchanged`, hash(original), hash(expected))).toThrow();
    expect(() => patchNetworkSource(`${expected}\nchanged`, hash(original), hash(expected))).toThrow();
    expect(() => rewriteNetworkSource(original.replace(block('__2'), ''))).toThrow();
  });

  it('retries chain creation after the system declines an interceptor', () => {
    const js = transformSync(rewriteNetworkSource(original), { loader: 'ts', target: 'es2020' }).code;
    const chains: Array<{ requests: unknown[] }> = [];
    class SometimesUnavailableChain {
      requests: unknown[] = [];
      constructor() { chains.push(this); }
      addChain() { return chains.length > 1; }
      apply(request: unknown) { this.requests.push(request); return true; }
    }
    const make = new Function('HttpInterceptorChain', 'InterceptorType', 'webview',
      `${js}; return request0;`);
    const request = make(SometimesUnavailableChain, { REDIRECTION: 'redirect' },
      { WebCookieManager: { fetchCookieSync: () => '' } });
    request('first'); request('second'); request('third');
    expect(chains).toHaveLength(2);
    expect(chains[0].requests).toEqual(['first']);
    expect(chains[1].requests).toEqual(['second', 'third']);
  });

  it('leaves an unrecognized runtime untouched and fails the build', async () => {
    const project = await mkdtemp(join(tmpdir(), 'nuwax-harmony-network-'));
    const runtime = join(project, 'oh_modules/@dcloudio/uni-app-x-runtime');
    const source = join(runtime, 'src/main/ets/modules/uni_modules/uni-network/utssdk/app-harmony/index.ets');
    try {
      await mkdir(dirname(source), { recursive: true });
      await writeFile(join(runtime, 'oh-package.json5'), JSON.stringify({ version: '5.33.2026102101' }));
      await writeFile(source, 'unknown runtime content');
      await expect(prepareHarmonyNetwork(project)).rejects.toThrow('源码版本或内容已变化');
      expect(await readFile(/* @fixture */ source, 'utf8')).toBe('unknown runtime content');
      await writeFile(join(runtime, 'oh-package.json5'), JSON.stringify({ version: 'future' }));
      await expect(prepareHarmonyNetwork(project)).rejects.toThrow('不支持的鸿蒙运行时');
      expect(await readFile(/* @fixture */ source, 'utf8')).toBe('unknown runtime content');
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });
});
