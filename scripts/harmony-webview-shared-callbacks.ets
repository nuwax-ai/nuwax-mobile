// nuwax-harmony-shared-webview-callbacks
import harmonyWebView from '@ohos.web.webview';
import { picker } from '@kit.CoreFileKit';
import fs from '@ohos.file.fs';
import { getAbilityContext } from '../App';
import { getEnv } from './io';
import call from '@ohos.telephony.call';

interface IDownloadTask { downloadItemSaveUri: string; downloadTmpPath: string }
let uniqueDownloadId: number = 0;
let pendingDownloadId: number = 0;
const downloadTaskMap = new Map<string, IDownloadTask>();
const pendingDownloadMap = new Map<string, number>();

function nuwaxBeforeDownload(webDownloadItem: harmonyWebView.WebDownloadItem): void {
  const downloadGuid = webDownloadItem.getGuid();
  const pendingId = pendingDownloadId++;
  pendingDownloadMap.set(downloadGuid, pendingId);
  try {
    const documentSaveOptions = new picker.DocumentSaveOptions();
    const suggestedFileName = webDownloadItem.getSuggestedFileName();
    documentSaveOptions.newFileNames = [suggestedFileName];
    const documentPicker = new picker.DocumentViewPicker(getAbilityContext()!);
    documentPicker.save(documentSaveOptions).then((documentSaveResult: Array<string>): void => {
      if (pendingDownloadMap.get(downloadGuid) != pendingId) return;
      if (documentSaveResult.length == 0 || documentSaveResult[0].length == 0) {
        pendingDownloadMap.delete(downloadGuid);
        webDownloadItem.cancel();
        return;
      }
      const downloadItemSaveUri = documentSaveResult[0];
      const downloadTmpPath = getEnv().TEMP_PATH + '/download/' + suggestedFileName + '.' + uniqueDownloadId++;
      downloadTaskMap.set(downloadGuid, { downloadItemSaveUri, downloadTmpPath });
      webDownloadItem.start(downloadTmpPath);
      if (pendingDownloadMap.get(downloadGuid) == pendingId) pendingDownloadMap.delete(downloadGuid);
    }).catch((err: Error): void => {
      if (pendingDownloadMap.get(downloadGuid) != pendingId) return;
      pendingDownloadMap.delete(downloadGuid);
      downloadTaskMap.delete(downloadGuid);
      webDownloadItem.cancel();
    });
  } catch (err) {
    if (pendingDownloadMap.get(downloadGuid) != pendingId) return;
    pendingDownloadMap.delete(downloadGuid);
    downloadTaskMap.delete(downloadGuid);
    webDownloadItem.cancel();
  }
}
function nuwaxDownloadFailed(webDownloadItem: harmonyWebView.WebDownloadItem): void {
  const downloadGuid = webDownloadItem.getGuid();
  pendingDownloadMap.delete(downloadGuid);
  downloadTaskMap.delete(downloadGuid);
}
async function nuwaxDownloadFinish(webDownloadItem: harmonyWebView.WebDownloadItem): Promise<void> {
  const downloadGuid = webDownloadItem.getGuid();
  pendingDownloadMap.delete(downloadGuid);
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
  try {
    call.makeCall(phoneNumber).catch(nuwaxTelFailed);
  } catch (_error) {
    console.warn('[harmony-webview] telephone request failed');
  }
  return true;
}
function nuwaxTelFailed(_error: Error): void {
  console.warn('[harmony-webview] telephone request failed');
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
