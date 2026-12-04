import { common } from '@kit.AbilityKit';
import { BusinessError, zlib } from '@kit.BasicServicesKit';
import { fileIo, picker } from '@kit.CoreFileKit';

const REPORT_NAME = /^(runtime|crash)-\d{13}-[A-Za-z0-9_-]{1,96}\.log$/;
const MAX_REPORTS = 34;
const MAX_EXPORT_BYTES = 8 * 1024 * 1024;
let pickerOpen = false;

async function appendReport(target: number, path: string, name: string, remaining: number): Promise<number> {
  const file = await fileIo.open(path, fileIo.OpenMode.READ_ONLY);
  try {
    const size = (await fileIo.stat(file.fd)).size;
    if (size <= 0 || size > remaining) throw new Error('Invalid diagnostic export size');
    const contents = new ArrayBuffer(size);
    if (await fileIo.read(file.fd, contents) !== size) throw new Error('Incomplete diagnostic log');
    const heading = `===== ${name} =====\n`;
    if (await fileIo.write(target, heading) !== heading.length || await fileIo.write(target, contents) !== size ||
        await fileIo.write(target, '\n\n') !== 2) {
      throw new Error('Incomplete diagnostic merge');
    }
    return size;
  } finally {
    await fileIo.close(file);
  }
}

async function mergeLogs(directory: string, names: string[], mergedPath: string): Promise<void> {
  const merged = await fileIo.open(mergedPath, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.APPEND);
  try {
    let remaining = MAX_EXPORT_BYTES;
    for (const name of names) {
      remaining -= await appendReport(merged.fd, `${directory}/${name}`, name, remaining);
    }
  } finally {
    await fileIo.close(merged);
  }
}

async function saveArchive(path: string, uri: string, size: number): Promise<void> {
  const file = await fileIo.open(uri, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC);
  try {
    await fileIo.copyFile(path, file.fd);
    if ((await fileIo.stat(file.fd)).size !== size) throw new Error('Incomplete diagnostic archive');
  } finally {
    await fileIo.close(file);
  }
}

async function clearStaging(directory: string): Promise<void> {
  try { await fileIo.unlink(`${directory}/nuwax-diagnostics.log`); } catch (_) {}
  try { await fileIo.unlink(`${directory}/nuwax-diagnostics.zip`); } catch (_) {}
  try { await fileIo.rmdir(directory); } catch (_) {}
}

export async function saveDiagnosticLogs(context: common.UIAbilityContext, selection: string): Promise<string> {
  if (pickerOpen) return 'cancelled';
  pickerOpen = true;
  let exportDir = '';
  try {
    const names = JSON.parse(selection) as string[];
    if (names.length === 0 || names.length > MAX_REPORTS || new Set<string>(names).size !== names.length ||
        names.some((name: string): boolean => !REPORT_NAME.test(name))) return 'failed';
    names.sort((first: string, second: string): number => Number(first.split('-')[1]) - Number(second.split('-')[1]));

    // Clear a previous temporary export if the app was interrupted before its picker closed.
    exportDir = `${context.cacheDir}/nuwax-diagnostics-export`;
    await clearStaging(exportDir);
    await fileIo.mkdir(exportDir);
    const directory = `${context.getApplicationContext().filesDir}/nuwax-diagnostics`;
    const mergedPath = `${exportDir}/nuwax-diagnostics.log`;
    const archiveName = `nuwax-diagnostics-${Date.now()}.zip`;
    const archivePath = `${exportDir}/nuwax-diagnostics.zip`;
    await mergeLogs(directory, names, mergedPath);
    await zlib.compressFile(mergedPath, archivePath, {});
    const size = (await fileIo.stat(archivePath)).size;
    if (size <= 0) return 'failed';

    const options = new picker.DocumentSaveOptions();
    options.newFileNames = [archiveName];
    const destinations = await new picker.DocumentViewPicker(context).save(options);
    if (destinations.length === 0) return 'cancelled';
    if (destinations.length !== 1) return 'failed';

    // Let the picker return control to the app before opening the granted URIs.
    await new Promise<void>((resolve) => { setTimeout(() => resolve(), 0); });
    await saveArchive(archivePath, destinations[0], size);
    return 'saved';
  } catch (error) {
    console.warn(`[nuwax-diagnostics] Log export failed, code=${(error as BusinessError).code ?? 'unknown'}`);
    return 'failed';
  } finally {
    if (exportDir.length > 0) await clearStaging(exportDir);
    pickerOpen = false;
  }
}
