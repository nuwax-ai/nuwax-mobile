import { fileIo } from '@kit.CoreFileKit';

const DIAGNOSTIC_DIR_NAME = 'nuwax-diagnostics';
const ENABLED_FILE_NAME = 'enabled';
const DELETED_CRASHES_FILE_NAME = 'deleted-crashes';
const MAX_CRASH_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CRASH_ID_PATTERN = /^[A-Za-z0-9_-]{1,96}$/;
const CRASH_REPORT_NAME = /^crash-(\d{13})-[A-Za-z0-9_-]{1,96}\.log$/;
const SAFE_EXTERNAL_LOG = /^\/data\/storage\/el[12]\/log\/(?:hiappevent\/(?:APP_CRASH|APP_FREEZE|APP_KILLED)_[A-Za-z0-9_.-]+|watchdog\/[A-Za-z0-9_.-]+)$/;

let tempSeq = 0;

export type CrashWriteStatus =
  'written' | 'exists' | 'deleted' | 'disabled' | 'before_enabled' | 'expired' | 'invalid' | 'failed';

export function isSafeExternalLogPath(path: string): boolean {
  return typeof path === 'string' && !path.includes('..') && SAFE_EXTERNAL_LOG.test(path);
}

export function diagnosticDirectory(filesDir: string): string {
  return `${filesDir}/${DIAGNOSTIC_DIR_NAME}`;
}

export function readFirstAllowedTime(filesDir: string): number {
  if (filesDir.length === 0) return 0;
  try {
    const consentPath = `${diagnosticDirectory(filesDir)}/${ENABLED_FILE_NAME}`;
    if (!fileIo.accessSync(consentPath)) return 0;
    const raw = fileIo.readTextSync(consentPath).trim();
    const allowed = parseInt(raw);
    return Number.isFinite(allowed) && allowed > 0 ? allowed : 0;
  } catch (_) {
    return 0;
  }
}

export function isDeletedCrash(filesDir: string, reportName: string): boolean {
  if (filesDir.length === 0 || reportName.length === 0) return false;
  try {
    const deletedPath = `${diagnosticDirectory(filesDir)}/${DELETED_CRASHES_FILE_NAME}`;
    if (!fileIo.accessSync(deletedPath)) return false;
    const lines = fileIo.readTextSync(deletedPath).split('\n');
    for (const line of lines) {
      if (line.trim() === reportName) return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

export function formatLocalTimestamp(time: number): string {
  const date = new Date(time);
  const year = date.getFullYear();
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const day = date.getDate().toString().padStart(2, '0');
  const hours = date.getHours().toString().padStart(2, '0');
  const minutes = date.getMinutes().toString().padStart(2, '0');
  const seconds = date.getSeconds().toString().padStart(2, '0');
  const millis = date.getMilliseconds().toString().padStart(3, '0');
  const offset = -date.getTimezoneOffset();
  const offsetHours = Math.floor(Math.abs(offset) / 60).toString().padStart(2, '0');
  const offsetMinutes = (Math.abs(offset) % 60).toString().padStart(2, '0');
  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}.${millis}${offset >= 0 ? '+' : '-'}${offsetHours}:${offsetMinutes}`;
}

export function buildCrashReportName(time: number, id: string): string | undefined {
  if (!Number.isFinite(time) || !CRASH_ID_PATTERN.test(id)) return undefined;
  const name = `crash-${Math.floor(time)}-${id}.log`;
  return CRASH_REPORT_NAME.test(name) ? name : undefined;
}

export function persistCrashSync(
  filesDir: string,
  reportName: string,
  time: number,
  metadataHeader: string,
  details: string,
  allowOverwrite: boolean,
): CrashWriteStatus {
  if (filesDir.length === 0 || !CRASH_REPORT_NAME.test(reportName) || !Number.isFinite(time)) {
    return 'invalid';
  }
  const firstAllowed = readFirstAllowedTime(filesDir);
  if (firstAllowed <= 0) return 'disabled';
  if (time < firstAllowed) return 'before_enabled';
  if (time < Date.now() - MAX_CRASH_AGE_MS) return 'expired';
  if (isDeletedCrash(filesDir, reportName)) return 'deleted';

  const dir = diagnosticDirectory(filesDir);
  const targetPath = `${dir}/${reportName}`;
  if (!allowOverwrite) {
    try {
      if (fileIo.accessSync(targetPath)) return 'exists';
    } catch (_) {}
  }

  tempSeq += 1;
  const tmpPath = `${dir}/.tmp-${reportName}-${Date.now()}-${tempSeq}`;
  const content = `time=${formatLocalTimestamp(time)} event=native_crash\n${metadataHeader}${details}\n`;
  let file: fileIo.File | undefined;
  try {
    try {
      if (!fileIo.accessSync(dir)) fileIo.mkdirSync(dir, true);
    } catch (_) {
      fileIo.mkdirSync(dir, true);
    }
    file = fileIo.openSync(tmpPath, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    const written = fileIo.writeSync(file.fd, content);
    if (written <= 0) {
      throw new Error('Empty crash write');
    }
    fileIo.closeSync(file);
    file = undefined;
    fileIo.renameSync(tmpPath, targetPath);
    return 'written';
  } catch (_) {
    if (file !== undefined) {
      try { fileIo.closeSync(file); } catch (_) {}
    }
    try { fileIo.unlinkSync(tmpPath); } catch (_) {}
    return 'failed';
  }
}

export async function cleanupExternalLogs(paths: string[]): Promise<number> {
  const unique = new Set<string>();
  for (const path of paths) {
    if (isSafeExternalLogPath(path)) unique.add(path);
  }
  let removed = 0;
  for (const path of unique) {
    try {
      await fileIo.unlink(path);
      removed += 1;
    } catch (_) {}
  }
  return removed;
}
