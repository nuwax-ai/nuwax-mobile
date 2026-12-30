import { hiAppEvent } from '@kit.PerformanceAnalysisKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import {
  buildCrashReportName,
  cleanupExternalLogs,
  isSafeExternalLogPath,
  persistCrashSync,
  readFirstAllowedTime,
} from './DiagnosticCrashStore';

const WATCHER_NAME = 'nuwax_local_crash';
const APP_KILLED_EVENT = 'APP_KILLED';
const MAX_PENDING_ITEMS = 20;
const NORMAL_KILL_REASONS: Set<string> = new Set<string>([
  'userrequest',
  'normal',
  'appexit',
  'upgrade',
  'uninstall',
  'userexit',
]);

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

interface NormalizedTime {
  time: number;
  fallback: boolean;
}

interface PendingReport {
  time: number;
  id: string;
  details: string;
  persisted: boolean;
}

interface PendingDrop {
  reason: string;
  eventType: string;
}

interface ParsedCrashEvent {
  eventType: string;
  time: number;
  id: string;
  reportName: string | undefined;
  headerLines: string;
  frames: CrashFrames;
  externalPaths: string[];
  stage1Status: string;
  hasExternal: boolean;
  initialDetails: string;
}

let watcher: hiAppEvent.Watcher | undefined;
let receive: ((time: number, id: string, details: string) => void) | undefined;
let receiveHarmony: ((time: number, id: string, details: string, persisted: boolean) => void) | undefined;
let receiveDrop: ((reason: string, eventType: string) => void) | undefined;
let configuredFilesDir = '';
let configuredMetadata = '';
const pendingReports: PendingReport[] = [];
const pendingDrops: PendingDrop[] = [];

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
      if (!isSafeExternalLogPath(path)) continue;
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

function safeToken(raw: string, pattern: RegExp, fallback: string): string {
  return pattern.test(raw) ? raw : fallback;
}

function normalizeEventTime(raw: hiAppEvent.ParamType | undefined): NormalizedTime {
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric > 0) {
    return {
      time: numeric < 100000000000 ? Math.floor(numeric * 1000) : Math.floor(numeric),
      fallback: false,
    };
  }
  return { time: Date.now(), fallback: true };
}

function extractExternalPaths(raw: hiAppEvent.ParamType | undefined): string[] {
  if (Array.isArray(raw)) {
    const result: string[] = [];
    for (const item of raw) {
      if (typeof item === 'string') result.push(item);
    }
    return result;
  }
  if (typeof raw === 'string' && raw.length > 0) return [raw];
  return [];
}

function buildDetails(headerLines: string, frames: CrashFrames): string {
  return `${headerLines}${frames.summary()}\n${Array.from(frames.frames).join('\n')}`;
}

function emitDrop(reason: string, eventType: string): void {
  const safeReason = safeToken(reason, /^[A-Za-z0-9_.-]{1,40}$/, 'unknown');
  const safeType = safeToken(eventType, /^[A-Za-z0-9_.-]{1,40}$/, 'unknown');
  if (receiveDrop !== undefined) {
    receiveDrop(safeReason, safeType);
    return;
  }
  pendingDrops.push({ reason: safeReason, eventType: safeType });
  if (pendingDrops.length > MAX_PENDING_ITEMS) pendingDrops.shift();
}

function emitReport(time: number, id: string, details: string, persisted: boolean): void {
  if (receiveHarmony !== undefined) {
    receiveHarmony(time, id, details, persisted);
    return;
  }
  if (receive !== undefined) {
    receive(time, id, details);
    return;
  }
  if (configuredFilesDir.length > 0) {
    pendingReports.push({ time, id, details, persisted });
    if (pendingReports.length > MAX_PENDING_ITEMS) pendingReports.shift();
  }
}

function flushPending(): void {
  if (receiveDrop !== undefined) {
    while (pendingDrops.length > 0) {
      const item = pendingDrops.shift();
      if (item !== undefined) receiveDrop(item.reason, item.eventType);
    }
  }
  if (receiveHarmony !== undefined) {
    while (pendingReports.length > 0) {
      const item = pendingReports.shift();
      if (item !== undefined) receiveHarmony(item.time, item.id, item.details, item.persisted);
    }
  }
}

function resolveEventType(groupName: string, eventName: string): string {
  if (eventName === hiAppEvent.event.APP_FREEZE || groupName === hiAppEvent.event.APP_FREEZE) {
    return hiAppEvent.event.APP_FREEZE;
  }
  if (eventName === APP_KILLED_EVENT || groupName === APP_KILLED_EVENT) {
    return APP_KILLED_EVENT;
  }
  return hiAppEvent.event.APP_CRASH;
}

function parseSingleEvent(groupName: string, event: hiAppEvent.AppEventInfo): ParsedCrashEvent | undefined {
  const eventType = resolveEventType(groupName, typeof event.name === 'string' ? event.name : '');
  const params = event.params as Record<string, hiAppEvent.ParamType>;
  const timeInfo = normalizeEventTime(params['time']);
  const rawPid = Number(params['pid']);
  const pid = Number.isFinite(rawPid) && rawPid >= 0 ? Math.floor(rawPid) : 0;
  const rawVersion = String(params['bundle_version'] ?? '');
  const version = safeToken(rawVersion, /^[A-Za-z0-9_.+-]{1,64}$/, 'unknown');
  const overLimit = params['log_over_limit'] === true ? ' log_over_limit=1' : '';
  const timeFallback = timeInfo.fallback ? ' time_fallback=1' : '';
  const context = crashContext(params);
  const externalPaths = extractExternalPaths(params['external_log']);
  const frames = new CrashFrames();

  let id = `harmony-${pid}`;
  let headerLines = '';

  if (eventType === APP_KILLED_EVENT) {
    const rawReason = String(params['reason'] ?? '');
    const normalizedReason = rawReason.trim().toLowerCase();
    if (NORMAL_KILL_REASONS.has(normalizedReason)) {
      return undefined;
    }
    const reason = safeToken(rawReason.trim(), /^[A-Za-z0-9_.:-]{1,64}$/, 'unknown');
    id = `harmony-killed-${pid}`;
    headerLines = `source=HiAppEvent event_type=APP_KILLED kill_reason=${reason} crash_app_version=${version}${overLimit}${timeFallback}\n${context}`;
  } else {
    const rawException = params['exception'] as CrashException | string | undefined;
    let exception: CrashException | undefined;
    if (typeof rawException === 'string') {
      try { exception = JSON.parse(rawException) as CrashException; }
      catch (_) { frames.add(rawException); }
    } else if (rawException) {
      exception = rawException;
    }
    const errorName = exception?.name ?? '';
    const name = safeToken(errorName, /^[A-Za-z0-9_.$-]{1,160}$/, 'unknown');
    if (typeof exception?.stack === 'string') frames.add(exception.stack);

    if (eventType === hiAppEvent.event.APP_FREEZE) {
      const rawFaultType = String(params['fault_type'] ?? params['crash_type'] ?? '');
      const faultType = safeToken(rawFaultType, /^[A-Za-z0-9_-]{1,40}$/, 'unknown');
      id = `harmony-freeze-${pid}`;
      headerLines = `source=HiAppEvent event_type=APP_FREEZE crash_type=${faultType} crash_app_version=${version}${overLimit}${timeFallback}\n${context}exception=${name}\n`;
    } else {
      const rawType = String(params['crash_type'] ?? '');
      const kind = safeToken(rawType, /^[A-Za-z0-9_-]{1,40}$/, 'unknown');
      id = `harmony-${pid}`;
      headerLines = `source=HiAppEvent crash_type=${kind} crash_app_version=${version}${overLimit}${timeFallback}\n${context}exception=${name}\n`;
    }
  }

  return {
    eventType,
    time: timeInfo.time,
    id,
    reportName: buildCrashReportName(timeInfo.time, id),
    headerLines,
    frames,
    externalPaths,
    stage1Status: 'skipped',
    hasExternal: externalPaths.length > 0,
    initialDetails: buildDetails(headerLines, frames),
  };
}

function stageEventsSync(groups: hiAppEvent.AppEventGroup[], persistSync: boolean): ParsedCrashEvent[] {
  const staged: ParsedCrashEvent[] = [];
  for (const group of groups) {
    const groupName = typeof group?.name === 'string' ? group.name : '';
    const infos = group?.appEventInfos;
    if (!Array.isArray(infos)) continue;
    for (const event of infos) {
      let parsed: ParsedCrashEvent | undefined;
      try {
        parsed = parseSingleEvent(groupName, event);
      } catch (_) {
        emitDrop('parse_failed', groupName || 'unknown');
        continue;
      }
      if (parsed === undefined) continue;

      if (persistSync && configuredFilesDir.length > 0) {
        if (parsed.reportName === undefined) {
          emitDrop('invalid_name', parsed.eventType);
          continue;
        }
        const status = persistCrashSync(
          configuredFilesDir,
          parsed.reportName,
          parsed.time,
          configuredMetadata,
          parsed.initialDetails,
          false,
        );
        parsed.stage1Status = status;
        if (status === 'disabled') continue;
        if (status === 'before_enabled' || status === 'expired' || status === 'deleted' || status === 'invalid') {
          emitDrop(status, parsed.eventType);
          continue;
        }
      }
      staged.push(parsed);
    }
  }
  return staged;
}

async function enrichCrashes(staged: ParsedCrashEvent[], owner: hiAppEvent.Watcher): Promise<void> {
  for (const item of staged) {
    if (watcher !== owner) return;
    let finalDetails = item.initialDetails;
    if (item.hasExternal) {
      const beforeFrames = item.frames.frames.size;
      const beforeSignal = item.frames.signal;
      try {
        await item.frames.appendFiles(item.externalPaths);
      } catch (_) {}
      finalDetails = buildDetails(item.headerLines, item.frames);
      if (configuredFilesDir.length > 0 && item.reportName !== undefined && item.stage1Status === 'written') {
        const hasNewStack = item.frames.frames.size > beforeFrames || item.frames.signal !== beforeSignal;
        if (hasNewStack || item.hasExternal) {
          const upgraded = persistCrashSync(
            configuredFilesDir,
            item.reportName,
            item.time,
            configuredMetadata,
            finalDetails,
            true,
          );
          if (upgraded === 'written') item.stage1Status = 'written';
        }
      }
    }

    let persisted = false;
    if (configuredFilesDir.length > 0 && item.reportName !== undefined) {
      if (item.stage1Status === 'failed') {
        const retried = persistCrashSync(
          configuredFilesDir,
          item.reportName,
          item.time,
          configuredMetadata,
          finalDetails,
          false,
        );
        if (retried === 'written' || retried === 'exists') item.stage1Status = retried;
      }
      persisted = item.stage1Status === 'written' || item.stage1Status === 'exists';
      if (persisted && item.hasExternal) {
        try { await cleanupExternalLogs(item.externalPaths); } catch (_) {}
      }
    }

    if (watcher !== owner) return;
    emitReport(item.time, item.id, finalDetails, persisted);
  }
}

async function deliverCrashes(groups: hiAppEvent.AppEventGroup[], owner: hiAppEvent.Watcher): Promise<void> {
  const staged = stageEventsSync(groups, false);
  await enrichCrashes(staged, owner);
}

function registerWatcher(): boolean {
  if (watcher !== undefined) return true;
  const candidates: string[][] = [];
  if (deviceInfo?.sdkApiVersion >= 20) {
    candidates.push([hiAppEvent.event.APP_CRASH, hiAppEvent.event.APP_FREEZE, APP_KILLED_EVENT]);
  }
  candidates.push([hiAppEvent.event.APP_CRASH, hiAppEvent.event.APP_FREEZE]);
  candidates.push([hiAppEvent.event.APP_CRASH]);

  for (const names of candidates) {
    const observer: hiAppEvent.Watcher = {
      name: WATCHER_NAME,
      appEventFilters: [{ domain: hiAppEvent.domain.OS, names: names }],
      onReceive: (_domain: string, groups: hiAppEvent.AppEventGroup[]): void => {
        const staged = stageEventsSync(groups, configuredFilesDir.length > 0);
        if (staged.length === 0) return;
        enrichCrashes(staged, observer).catch((): void => {});
      },
    };
    try {
      hiAppEvent.addWatcher(observer);
      watcher = observer;
      return true;
    } catch (_) {}
  }
  return false;
}

export function prepareCrashWatcher(filesDir: string, metadataHeader: string): boolean {
  if (filesDir.length > 0) configuredFilesDir = filesDir;
  if (metadataHeader.length > 0) configuredMetadata = metadataHeader;
  if (readFirstAllowedTime(configuredFilesDir) <= 0) return false;
  return registerWatcher();
}

export function startHarmonyCrashWatcher(
  filesDir: string,
  metadataHeader: string,
  onReport: (time: number, id: string, details: string, persisted: boolean) => void,
  onDrop: (reason: string, eventType: string) => void,
): void {
  if (filesDir.length > 0) configuredFilesDir = filesDir;
  if (metadataHeader.length > 0) configuredMetadata = metadataHeader;
  receiveHarmony = onReport;
  receiveDrop = onDrop;
  receive = undefined;
  registerWatcher();
  flushPending();
}

export function startCrashWatcher(callback: (time: number, id: string, details: string) => void): void {
  receive = callback;
  receiveHarmony = undefined;
  receiveDrop = undefined;
  registerWatcher();
}

export function stopCrashWatcher(): void {
  receive = undefined;
  receiveHarmony = undefined;
  receiveDrop = undefined;
  pendingReports.splice(0, pendingReports.length);
  pendingDrops.splice(0, pendingDrops.length);
  const observer = watcher;
  if (observer !== undefined) {
    watcher = undefined;
    try { hiAppEvent.removeWatcher(observer); } catch (_) {}
  }
}
