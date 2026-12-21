import { hidebug } from '@kit.PerformanceAnalysisKit';
import { deviceInfo } from '@kit.BasicServicesKit';

// VM 数据属于调用线程。进程 RSS/PSS 只使用异步接口，避免主线程读 smaps_rollup。
export async function readChatMemory(): Promise<string> {
  const fields: string[] = [];
  try {
    const vm = hidebug.getAppVMMemoryInfo();
    fields.push(`vm_used_kb=${vm.heapUsed} vm_total_kb=${vm.totalHeap}`);
  } catch (_) {}
  try {
    fields.push(`native_alloc_kb=${Math.floor(Number(hidebug.getNativeHeapAllocatedSize()) / 1024)}`);
  } catch (_) {}
  if (deviceInfo.sdkApiVersion >= 20) {
    try {
      const process = await hidebug.getAppNativeMemInfoAsync();
      fields.push(`rss_kb=${process.rss} pss_kb=${process.pss}`);
    } catch (_) {}
  }
  return fields.join(' ');
}
