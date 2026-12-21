import { hiAppEvent } from '@kit.PerformanceAnalysisKit';
import { fileIo } from '@kit.CoreFileKit';

interface CrashException {
  name?: string;
  stack?: string;
}

interface CrashMemory {
  rss?: number;
  sys_avail_mem?: number;
  sys_free_mem?: number;
  sys_total_mem?: number;
}

let watcher: hiAppEvent.Watcher | undefined;
let receive: ((time: number, id: string, details: string) => void) | undefined;

class CrashFrames {
  frames: Set<string> = new Set<string>();
  candidates: number = 0;
  files: number = 0;
  read: number = 0;
  failed: number = 0;
  signal: string = '';

  add(text: string): void {
    // 只保留信号名。Reason 中的地址、用户路径和异常消息不能进入导出文件。
    if (!this.signal) {
      const match = /(?:^|\n)\s*(?:Reason:\s*|Signal:\s*)?(SIG(?:ABRT|SEGV|BUS|ILL|FPE|TRAP|SYS|PIPE))\b/.exec(text);
      if (match) this.signal = match[1];
    }
    for (const raw of text.split('\n')) {
      if (this.frames.size >= 80) break;
      const line = raw.trim();
      if (!/^(?:at\s+|#\d+\s+pc\s+)/.test(line)) continue;
      this.candidates++;
      if (/^at\s+[A-Za-z0-9_.<>$/:|@#()\[\]+,&*~ -]{1,384}$/.test(line)) {
        this.frames.add(line);
        continue;
      }
      // 提取模块和偏移，忽略 BuildId、符号尾注等格式差异。
      const native = /^(#\d{1,4}\s+pc\s+[0-9A-Fa-f]{1,16})\s+(?:[^\s()]*\/)?([A-Za-z0-9_.+-]{1,128}\.so(?:\.\d+)*)(?=[(\s]|$)/.exec(line);
      if (native) this.frames.add(native[1] + ' ' + native[2]);
      else if (/^#\d+\s+pc\s+[0-9A-Fa-f]+\s+[A-Za-z0-9_.+-]{1,128}$/.test(line)) this.frames.add(line);
    }
  }

  async appendFiles(paths: string[]): Promise<void> {
    this.files = paths.length;
    let budget = 512 * 1024;
    for (const path of paths) {
      if (this.frames.size >= 80 || budget <= 0 || this.read + this.failed >= 4) break;
      if (typeof path !== 'string' || !/^\/data\/storage\/el[12]\/log\/hiappevent\/APP_CRASH_[A-Za-z0-9_.-]+$/.test(path)) continue;
      try {
        const length = Math.min((await fileIo.stat(path)).size, 128 * 1024, budget);
        if (length <= 0) { this.failed++; continue; }
        budget -= length;
        this.add(await fileIo.readText(path, { length: length }));
        this.read++;
      } catch (_) { this.failed++; }
    }
  }

  summary(): string {
    return `stack_files=${this.files} stack_read=${this.read} stack_failed=${this.failed} stack_candidates=${this.candidates} stack_frames=${this.frames.size}` +
      (this.signal ? ` signal=${this.signal}` : '');
  }
}

function numberField(name: string, value: number | undefined): string {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? ` ${name}=${Math.floor(value)}` : '';
}

function crashContext(params: Record<string, hiAppEvent.ParamType>): string {
  const uptime = params['process_life_time'];
  const foreground = params['foreground'];
  const releaseType = params['release_type'];
  let memory: CrashMemory | undefined;
  const raw = params['memory'];
  try {
    const json = typeof raw === 'string' ? raw : JSON.stringify(raw);
    if (json && json.length <= 512) memory = JSON.parse(json) as CrashMemory;
  } catch (_) {}
  const fields = (typeof uptime === 'number' ? numberField('process_life_s', uptime) : '') +
    (typeof foreground === 'boolean' ? ` foreground=${foreground ? 1 : 0}` : '') +
    (releaseType === 'debug' || releaseType === 'release' ? ` release_type=${releaseType}` : '') +
    numberField('rss_kb', memory?.rss) + numberField('sys_available_kb', memory?.sys_avail_mem) +
    numberField('sys_free_kb', memory?.sys_free_mem) + numberField('sys_total_kb', memory?.sys_total_mem);
  return fields.length > 0 ? `crash_context${fields}\n` : '';
}

async function deliverCrashes(groups: hiAppEvent.AppEventGroup[], owner: hiAppEvent.Watcher): Promise<void> {
  for (const group of groups) {
    for (const event of group.appEventInfos) {
      const time = Number(event.params['time']);
      const pid = Number(event.params['pid']);
      if (!Number.isFinite(time)) continue;
      const rawException = event.params['exception'] as CrashException | string | undefined;
      let exception: CrashException | undefined;
      const frames = new CrashFrames();
      if (typeof rawException === 'string') {
        try { exception = JSON.parse(rawException) as CrashException; }
        catch (_) { frames.add(rawException); }
      } else if (rawException) exception = rawException;
      const rawType = String(event.params['crash_type']);
      const kind = /^[A-Za-z0-9_-]{1,40}$/.test(rawType) ? rawType : 'unknown';
      const rawVersion = String(event.params['bundle_version']);
      const version = /^[A-Za-z0-9_.+-]{1,64}$/.test(rawVersion) ? rawVersion : 'unknown';
      const errorName = exception?.name ?? '';
      const name = /^[A-Za-z0-9_.$-]{1,160}$/.test(errorName) ? errorName : 'unknown';
      if (typeof exception?.stack === 'string') frames.add(exception.stack);
      const external = event.params['external_log'] as string[] | string | undefined;
      if (Array.isArray(external)) await frames.appendFiles(external);
      else if (typeof external === 'string') await frames.appendFiles([external]);
      const context = crashContext(event.params as Record<string, hiAppEvent.ParamType>);
      if (watcher !== owner) return;
      receive?.(time, `harmony-${Number.isFinite(pid) ? pid : 0}`,
        `source=HiAppEvent crash_type=${kind} crash_app_version=${version}\n${context}` +
        `exception=${name}\n${frames.summary()}\n${Array.from(frames.frames).join('\n')}`);
    }
  }
}

export function startCrashWatcher(callback: (time: number, id: string, details: string) => void): void {
  receive = callback;
  if (watcher !== undefined) return;
  const observer: hiAppEvent.Watcher = {
    name: 'nuwax_local_crash',
    appEventFilters: [{ domain: hiAppEvent.domain.OS, names: [hiAppEvent.event.APP_CRASH] }],
    onReceive: (_domain: string, groups: hiAppEvent.AppEventGroup[]): void => {
      deliverCrashes(groups, observer).catch((): void => {});
    },
  };
  hiAppEvent.addWatcher(observer);
  watcher = observer;
}

export function stopCrashWatcher(): void {
  receive = undefined;
  const observer = watcher;
  if (observer !== undefined) {
    watcher = undefined;
    hiAppEvent.removeWatcher(observer);
  }
}
