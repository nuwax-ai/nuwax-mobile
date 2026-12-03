import { hiAppEvent } from '@kit.PerformanceAnalysisKit';
import { fileIo } from '@kit.CoreFileKit';

interface CrashException {
  name?: string;
  stack?: string;
}

let watcher: hiAppEvent.Watcher | undefined;
let receive: ((time: number, id: string, details: string) => void) | undefined;

function stackFrames(text: string): string[] {
  return text.split('\n')
    .filter((line: string): boolean => {
      return /^\s*(at\s+[A-Za-z0-9_.<>$/:|@#()\[\]+ -]{1,300}|#\d+\s+pc\s+[0-9A-Fa-f]+\s+[A-Za-z0-9_./<>$()+=:@ -]{1,300})\s*$/.test(line);
    })
    .slice(0, 80);
}

function nativeStackFrames(paths: string[] | undefined): string[] {
  if (paths === undefined || paths.length === 0) return [];
  const path = paths[0];
  if (!/^\/data\/storage\/el[12]\/log\/hiappevent\/APP_CRASH_[A-Za-z0-9_.-]+$/.test(path)) return [];
  const length = Math.min(fileIo.statSync(path).size, 128 * 1024);
  return stackFrames(fileIo.readTextSync(path, { length: length }));
}

export function startCrashWatcher(callback: (time: number, id: string, details: string) => void): void {
  receive = callback;
  if (watcher !== undefined) return;
  const observer: hiAppEvent.Watcher = {
    name: 'nuwax_local_crash',
    appEventFilters: [{ domain: hiAppEvent.domain.OS, names: [hiAppEvent.event.APP_CRASH] }],
    onReceive: (_domain: string, groups: hiAppEvent.AppEventGroup[]): void => {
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
          let frames = stackFrames(exception?.stack ?? '');
          if (frames.length === 0) {
            try {
              frames = nativeStackFrames(event.params['external_log'] as string[] | undefined);
            } catch (_) {}
          }
          receive?.(time, `harmony-${Number.isFinite(pid) ? pid : 0}`,
            `source=HiAppEvent crash_type=${kind} crash_app_version=${version}\nexception=${name}\n${frames.join('\n')}`);
        }
      }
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
