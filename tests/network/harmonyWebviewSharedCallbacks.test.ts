import { setImmediate as flushPromises } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';
import { patchWebviewSource, prepareHarmonyWebview } from '../../scripts/harmony-webview-shared-callbacks.mjs';

const source = readFileSync('scripts/harmony-webview-shared-callbacks.ets', 'utf8');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

function harness() {
  const save = vi.fn();
  const open = vi.fn(async (path: string) => ({ fd: path }));
  const copyFile = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  const makeCall = vi.fn(async () => {});
  const warn = vi.fn();
  class Delegate {
    before: any; failed: any; finish: any;
    onBeforeDownload(cb: any) { this.before = cb; }
    onDownloadFailed(cb: any) { this.failed = cb; }
    onDownloadFinish(cb: any) { this.finish = cb; }
  }
  class Handler { start: any; onRequestStart(cb: any) { this.start = cb; } }
  class Options { newFileNames: string[] = []; }
  class Picker { save = save; }
  const code = source.replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '') +
    '\n;({createDownloadDelegate, createTelSchemeHandler})';
  const compiled = transformSync(code, { loader: 'ts', target: 'es2020' }).code;
  const api = runInNewContext(compiled, {
    harmonyWebView: { WebDownloadDelegate: Delegate, WebSchemeHandler: Handler },
    picker: { DocumentSaveOptions: Options, DocumentViewPicker: Picker },
    fs: { OpenMode: { READ_ONLY: 1, CREATE: 2, WRITE_ONLY: 4 }, open, copyFile, close },
    getAbilityContext: () => ({}), getEnv: () => ({ TEMP_PATH: '/tmp' }), call: { makeCall }, console: { warn },
  });
  return { api, save, open, copyFile, close, makeCall, warn };
}

describe('鸿蒙 WebView 共享回调', () => {
  it('保留独立委托与处理器，复用无状态回调', () => {
    const { api, makeCall } = harness();
    const a = api.createDownloadDelegate(), b = api.createDownloadDelegate();
    const ta = api.createTelSchemeHandler(), tb = api.createTelSchemeHandler();
    expect(a).not.toBe(b);
    expect(ta).not.toBe(tb);
    expect(a.before).toBe(b.before);
    expect(a.failed).toBe(b.failed);
    expect(a.finish).toBe(b.finish);
    expect(ta.start).toBe(tb.start);
    expect(ta.start({ getRequestUrl: () => 'tel: 10086 ' })).toBe(true);
    expect(makeCall).toHaveBeenCalledWith('10086');
    a.onBeforeDownload(undefined);
    ta.onRequestStart(undefined);
    expect(b.before).toBeTypeOf('function');
    expect(tb.start({ getRequestUrl: () => 'tel:10010' })).toBe(true);
    expect(makeCall).toHaveBeenLastCalledWith('10010');
  });

  it('拨号同步异常及异步拒绝均被处理，日志不包含电话号码', async () => {
    const h = harness();
    h.makeCall.mockImplementationOnce(() => { throw new Error('blocked'); })
      .mockRejectedValueOnce(new Error('denied'));
    const handler = h.api.createTelSchemeHandler();
    expect(handler.start({ getRequestUrl: () => 'tel:10086' })).toBe(true);
    expect(handler.start({ getRequestUrl: () => 'tel:10010' })).toBe(true);
    await flushPromises();
    expect(h.warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(h.warn.mock.calls)).not.toMatch(/10086|10010/);
  });

  it('并发下载以 GUID 区分保存路径，完成后各自复制并关闭文件', async () => {
    const h = harness();
    h.save.mockResolvedValueOnce(['uri-a']).mockResolvedValueOnce(['uri-b']);
    const a = h.api.createDownloadDelegate(), b = h.api.createDownloadDelegate();
    const ia = { getSuggestedFileName: () => 'a.txt', getGuid: () => 'a', start: vi.fn(), cancel: vi.fn() };
    const ib = { getSuggestedFileName: () => 'b.txt', getGuid: () => 'b', start: vi.fn(), cancel: vi.fn() };
    a.before(ia); b.before(ib);
    await flushPromises();
    expect(ib.start).toHaveBeenCalled();
    expect(ia.start).toHaveBeenCalledWith('/tmp/download/a.txt.0');
    expect(ib.start).toHaveBeenCalledWith('/tmp/download/b.txt.1');
    await Promise.all([b.finish(ib), a.finish(ia)]);
    expect(h.copyFile).toHaveBeenCalledWith('/tmp/download/a.txt.0', 'uri-a');
    expect(h.copyFile).toHaveBeenCalledWith('/tmp/download/b.txt.1', 'uri-b');
    expect(h.close).toHaveBeenCalledTimes(4);
  });

  it('选择保存位置期间下载失败，迟到的选择结果不能重启该任务或影响其他下载', async () => {
    const h = harness();
    let completeFirst!: (result: string[]) => void;
    h.save.mockReturnValueOnce(new Promise(resolve => { completeFirst = resolve; }))
      .mockResolvedValueOnce(['uri-b']);
    const a = h.api.createDownloadDelegate(), b = h.api.createDownloadDelegate();
    const ia = { getSuggestedFileName: () => 'a', getGuid: () => 'a', start: vi.fn(), cancel: vi.fn() };
    const ib = { getSuggestedFileName: () => 'b', getGuid: () => 'b', start: vi.fn(), cancel: vi.fn() };
    a.before(ia);
    b.before(ib);
    a.failed(ia);
    completeFirst(['uri-a']);
    await flushPromises();
    expect(ib.start).toHaveBeenCalledOnce();
    expect(ia.start).not.toHaveBeenCalled();
    expect(ia.cancel).not.toHaveBeenCalled();
    await a.finish(ia);
    await b.finish(ib);
    expect(h.copyFile).toHaveBeenCalledTimes(1);
    expect(h.copyFile).toHaveBeenCalledWith('/tmp/download/b.0', 'uri-b');
  });

  it('选择器同步抛错时取消对应下载', () => {
    const h = harness();
    h.save.mockImplementationOnce(() => { throw new Error('picker unavailable'); });
    const delegate = h.api.createDownloadDelegate();
    const item = { getSuggestedFileName: () => 'x', getGuid: () => 'x', start: vi.fn(), cancel: vi.fn() };
    delegate.before(item);
    expect(item.start).not.toHaveBeenCalled();
    expect(item.cancel).toHaveBeenCalledOnce();
  });

  it('文件选择失败时取消下载，失败任务不再执行复制', async () => {
    const h = harness(); h.save.mockRejectedValueOnce(new Error('cancelled'));
    const delegate = h.api.createDownloadDelegate();
    const item = { getSuggestedFileName: () => 'x', getGuid: () => 'x', start: vi.fn(), cancel: vi.fn() };
    delegate.before(item);
    await flushPromises();
    expect(item.cancel).toHaveBeenCalledOnce();
    delegate.failed(item);
    await delegate.finish(item);
    expect(h.copyFile).not.toHaveBeenCalled();
  });

  it('选择器返回空结果或启动下载失败时取消，并清理对应任务', async () => {
    const h = harness();
    h.save.mockResolvedValueOnce([]).mockResolvedValueOnce(['uri']);
    const delegate = h.api.createDownloadDelegate();
    const empty = { getSuggestedFileName: () => 'empty', getGuid: () => 'empty', start: vi.fn(), cancel: vi.fn() };
    const failed = { getSuggestedFileName: () => 'failed', getGuid: () => 'failed', start: vi.fn(() => { throw new Error('start'); }), cancel: vi.fn() };
    delegate.before(empty);
    delegate.before(failed);
    await flushPromises();
    expect(empty.cancel).toHaveBeenCalledOnce();
    expect(failed.cancel).toHaveBeenCalledOnce();
    expect(empty.start).not.toHaveBeenCalled();
    await delegate.finish(failed);
    expect(h.copyFile).not.toHaveBeenCalled();
  });

  it.each(['open', 'copy'])('保存文件时 %s 失败仍关闭已经打开的文件', async failure => {
    const h = harness();
    h.save.mockResolvedValueOnce(['uri']);
    if (failure === 'open') h.open.mockResolvedValueOnce({ fd: 'source' }).mockRejectedValueOnce(new Error('open'));
    else h.copyFile.mockRejectedValueOnce(new Error('copy'));
    const delegate = h.api.createDownloadDelegate();
    const item = { getSuggestedFileName: () => 'x', getGuid: () => 'x', start: vi.fn(), cancel: vi.fn() };
    delegate.before(item);
    await flushPromises();
    expect(item.start).toHaveBeenCalledOnce();
    await expect(delegate.finish(item)).rejects.toThrow(failure);
    if (failure === 'open') expect(h.close).toHaveBeenCalledWith({ fd: 'source' });
    else {
      expect(h.close).toHaveBeenCalledWith({ fd: '/tmp/download/x.0' });
      expect(h.close).toHaveBeenCalledWith({ fd: 'uri' });
    }
    await delegate.finish(item);
    expect(h.open).toHaveBeenCalledTimes(2);
  });

  it('只替换已核验的运行时源码，重复执行幂等', () => {
    const old = 'known upstream';
    expect(patchWebviewSource(old, source, hash(old), hash(source))).toEqual({ changed: true, source });
    expect(patchWebviewSource(source, source, hash(old), hash(source)).changed).toBe(false);
    expect(() => patchWebviewSource('unknown', source, hash(old), hash(source))).toThrow();
    expect(patchWebviewSource('previous', source, hash(old), hash(source), [hash('previous')])).toEqual({ changed: true, source });
    expect(() => patchWebviewSource(old, source + ' ', hash(old), hash(source))).toThrow();
    expect(patchWebviewSource(source, source).changed).toBe(false);
    expect(() => patchWebviewSource(source, source + ' ')).toThrow('修复内容校验失败');
  });

  it('构建时拒绝未经核验的运行时版本或源码，不改写已有文件', async () => {
    const project = mkdtempSync(join(tmpdir(), 'nuwax-webview-'));
    const runtime = join(project, 'oh_modules', '@dcloudio', 'uni-app-x-runtime');
    const helper = join(runtime, 'src', 'main', 'ets', 'runtime', 'helper');
    const file = join(helper, 'webview.ets');
    try {
      mkdirSync(helper, { recursive: true });
      writeFileSync(join(runtime, 'oh-package.json5'), JSON.stringify({ version: '5.33.2026102101' }));
      writeFileSync(file, source);
      await expect(prepareHarmonyWebview(project)).resolves.toBe(false);
      writeFileSync(file, 'unknown upstream');
      await expect(prepareHarmonyWebview(project)).rejects.toThrow('运行时源码已变化');
      expect(readFileSync(/* @fixture */ file, 'utf8')).toBe('unknown upstream');
      writeFileSync(join(runtime, 'oh-package.json5'), JSON.stringify({ version: 'unreviewed' }));
      await expect(prepareHarmonyWebview(project)).rejects.toThrow('不支持的鸿蒙运行时');
      expect(readFileSync(/* @fixture */ file, 'utf8')).toBe('unknown upstream');
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});
