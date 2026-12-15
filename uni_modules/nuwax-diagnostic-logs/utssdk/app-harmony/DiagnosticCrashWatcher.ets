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

function stackFrames(text: string): string[] {
  return text.split('\n')
    .filter((line: string): boolean => {
      return /^\s*(at\s+[A-Za-z0-9_.<>$/:|@#()\[\]+,&*~ -]{1,384}|#\d+\s+pc\s+[0-9A-Fa-f]+\s+[A-Za-z0-9_./<>$()+=:@,\[\]&*~ -]{1,384})\s*$/.test(line);
    })
    .slice(0, 80);
}

async function nativeStackFrames(paths: string[] | undefined): Promise<string[]> {
  if (paths === undefined || paths.length === 0) return [];
  const path = paths[0];
  if (!/^\/data\/storage\/el[12]\/log\/hiappevent\/APP_CRASH_[A-Za-z0-9_.-]+$/.test(path)) return [];
  const length = Math.min((await fileIo.stat(path)).size, 128 * 1024);
  return stackFrames(await fileIo.readText(path, { length: length }));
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
      const exception = event.params['exception'] as CrashException | undefined;
      const rawType = String(event.params['crash_type']);
      const kind = /^[A-Za-z0-9_-]{1,40}$/.test(rawType) ? rawType : 'unknown';
      const rawVersion = String(event.params['bundle_version']);
      const version = /^[A-Za-z0-9_.+-]{1,64}$/.test(rawVersion) ? rawVersion : 'unknown';
      const errorName = exception?.name ?? '';
      const name = /^[A-Za-z0-9_.$-]{1,160}$/.test(errorName) ? errorName : 'unknown';
      const frames = new Set<string>(stackFrames(exception?.stack ?? '').map((frame: string): string => frame.trim()));
      // The event may only contain a short exception summary. Add distinct frames from the system file.
      try {
        const extra = await nativeStackFrames(event.params['external_log'] as string[] | undefined);
        for (const frame of extra) {
          if (frames.size >= 80) break;
          frames.add(frame.trim());
        }
      } catch (_) {}
      const context = crashContext(event.params as Record<string, hiAppEvent.ParamType>);
      if (watcher !== owner) return;
      receive?.(time, `harmony-${Number.isFinite(pid) ? pid : 0}`,
        `source=HiAppEvent crash_type=${kind} crash_app_version=${version}\n${context}` +
        `exception=${name}\n${Array.from(frames).join('\n')}`);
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
