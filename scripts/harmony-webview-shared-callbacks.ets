// nuwax-harmony-shared-webview-callbacks
import harmonyWebView from '@ohos.web.webview';
import { picker } from '@kit.CoreFileKit';
import fs from '@ohos.file.fs';
import { getAbilityContext } from '../App';
import { getEnv } from './io';
import call from '@ohos.telephony.call';

interface IDownloadTask { downloadItemSaveUri: string; downloadTmpPath: string }
let uniqueDownloadId: number = 0;
const downloadTaskMap = new Map<string, IDownloadTask>();

function nuwaxBeforeDownload(webDownloadItem: harmonyWebView.WebDownloadItem): void {
  const documentSaveOptions = new picker.DocumentSaveOptions();
  const suggestedFileName = webDownloadItem.getSuggestedFileName();
  documentSaveOptions.newFileNames = [suggestedFileName];
  const documentPicker = new picker.DocumentViewPicker(getAbilityContext()!);
  documentPicker.save(documentSaveOptions).then((documentSaveResult: Array<string>): void => {
    if (documentSaveResult.length == 0 || documentSaveResult[0].length == 0) {
      webDownloadItem.cancel();
      return;
    }
    const downloadItemSaveUri = documentSaveResult[0];
    const downloadTmpPath = getEnv().TEMP_PATH + '/download/' + suggestedFileName + '.' + uniqueDownloadId++;
    const downloadGuid = webDownloadItem.getGuid();
    downloadTaskMap.set(downloadGuid, { downloadItemSaveUri, downloadTmpPath });
    webDownloadItem.start(downloadTmpPath);
  }).catch((err: Error): void => {
    downloadTaskMap.delete(webDownloadItem.getGuid());
    webDownloadItem.cancel();
  });
}
function nuwaxDownloadFailed(webDownloadItem: harmonyWebView.WebDownloadItem): void {
  const downloadGuid = webDownloadItem.getGuid();
  downloadTaskMap.delete(downloadGuid);
}
async function nuwaxDownloadFinish(webDownloadItem: harmonyWebView.WebDownloadItem): Promise<void> {
  const downloadGuid = webDownloadItem.getGuid();
  const downloadTask = downloadTaskMap.get(downloadGuid);
  downloadTaskMap.delete(downloadGuid);
  if (!downloadTask) return;
  const fromFile = await fs.open(downloadTask.downloadTmpPath, fs.OpenMode.READ_ONLY);
  try {
    const toFile = await fs.open(downloadTask.downloadItemSaveUri, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY);
    try {
      await fs.copyFile(fromFile.fd, toFile.fd);
    } finally {
      await fs.close(toFile);
    }
  } finally {
    await fs.close(fromFile);
  }
}
function nuwaxTelRequest(request: harmonyWebView.WebSchemeHandlerRequest): boolean {
  const url = request.getRequestUrl();
  const phoneNumber = url.replace('tel:', '').trim();
  call.makeCall(phoneNumber);
  return true;
}
export function createDownloadDelegate(): harmonyWebView.WebDownloadDelegate {
  const delegate = new harmonyWebView.WebDownloadDelegate();
  delegate.onBeforeDownload(nuwaxBeforeDownload);
  delegate.onDownloadFailed(nuwaxDownloadFailed);
  delegate.onDownloadFinish(nuwaxDownloadFinish);
  return delegate;
}
export function createTelSchemeHandler(): harmonyWebView.WebSchemeHandler {
  const handler = new harmonyWebView.WebSchemeHandler();
  handler.onRequestStart(nuwaxTelRequest);
  return handler;
}
