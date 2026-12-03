import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo, picker } from '@kit.CoreFileKit';

const REPORT_NAME = /^(runtime|crash)-\d{13}-[A-Za-z0-9_-]{1,96}\.log$/;
let pickerOpen = false;

function readLog(path: string): ArrayBuffer {
  const file = fileIo.openSync(path, fileIo.OpenMode.READ_ONLY);
  try {
    const size = fileIo.statSync(file.fd).size;
    if (size <= 0) throw new Error('Empty diagnostic log');
    const contents = new ArrayBuffer(size);
    if (fileIo.readSync(file.fd, contents) !== size) throw new Error('Incomplete diagnostic log');
    return contents;
  } finally {
    fileIo.closeSync(file);
  }
}

function writeLog(uri: string, contents: ArrayBuffer): void {
  const file = fileIo.openSync(uri, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC);
  try {
    const written = fileIo.writeSync(file.fd, contents);
    if (written !== contents.byteLength || fileIo.statSync(file.fd).size !== written) {
      throw new Error('Incomplete diagnostic export');
    }
  } finally {
    fileIo.closeSync(file);
  }
}

export async function saveDiagnosticLogs(context: common.UIAbilityContext, selection: string): Promise<string> {
  if (pickerOpen) return 'cancelled';
  pickerOpen = true;
  try {
    const names = JSON.parse(selection) as string[];
    if (names.length === 0 || names.some((name: string): boolean => !REPORT_NAME.test(name))) return 'failed';

    const directory = `${context.getApplicationContext().filesDir}/nuwax-diagnostics`;
    const contents = names.map((name: string): ArrayBuffer => readLog(`${directory}/${name}`));
    const options = new picker.DocumentSaveOptions();
    options.newFileNames = names;
    const destinations = await new picker.DocumentViewPicker(context).save(options);
    if (destinations.length === 0) return 'cancelled';
    if (destinations.length !== contents.length) return 'failed';

    // Let the picker return control to the app before opening the granted URIs.
    await new Promise<void>((resolve) => { setTimeout(() => resolve(), 0); });
    // The picker creates the destination files. The app writes the selected log data to them.
    for (let i = 0; i < destinations.length; i++) {
      writeLog(destinations[i], contents[i]);
    }
    return 'saved';
  } catch (error) {
    console.warn(`[nuwax-diagnostics] Log export failed, code=${(error as BusinessError).code ?? 'unknown'}`);
    return 'failed';
  } finally {
    pickerOpen = false;
  }
}
