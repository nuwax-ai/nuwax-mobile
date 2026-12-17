import { common, Want, bundleManager } from '@kit.AbilityKit';
import { systemShare } from '@kit.ShareKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import fs from '@ohos.file.fs';

interface ShareItem {
  kind: string;
  text?: string;
  url?: string;
  fileName?: string;
  mime?: string;
  size?: number;
  localPath?: string;
}

interface ShareManifest {
  schemaVersion: number;
  id: string;
  createdAt: number;
  items: ShareItem[];
  sourceAppId?: string;
  sourceAppName?: string;
}

interface PendingShare {
  id: string;
  createdAt: number;
  items: ShareItem[];
  sourceAppId?: string;
  sourceAppName?: string;
}

const INBOX_DIR = 'share-inbox';
const SCHEMA_VERSION = 1;
const MAX_ITEMS = 10;
const MAX_TEXT_LENGTH = 20000;
const MAX_SINGLE_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const STALE_MS = 7 * 24 * 60 * 60 * 1000;

/** 鸿蒙 EntryAbility 分享收件桥接：收件、读取、清理，供主 App 与 EntryAbility 注入代码共用。 */
export class ShareInboxBridge {
  private static queue: Promise<void> = Promise.resolve();
  private static pendingCaptures: number = 0;

  private static inboxRoot(context: common.UIAbilityContext): string {
    return `${context.filesDir}/${INBOX_DIR}`;
  }

  private static validId(id: string): boolean {
    return /^[A-Za-z0-9_-]{1,64}$/.test(id);
  }

  private static safeRelative(rel: string): boolean {
    return rel.length > 0 && rel.startsWith('files/') && rel.indexOf('..') < 0 && rel.indexOf('\\') < 0;
  }

  /** EntryAbility.onCreate / onNewWant 调用；已排队但非分享启动会被过滤。 */
  static capture(context: common.UIAbilityContext, want: Want): void {
    if (want == null || want.action !== 'ohos.want.action.sendData') {
      return;
    }
    ShareInboxBridge.pendingCaptures += 1;
    ShareInboxBridge.queue = ShareInboxBridge.queue.then(() => ShareInboxBridge.processCapture(context, want));
  }

  private static async processCapture(context: common.UIAbilityContext, want: Want): Promise<void> {
    try {
      await ShareInboxBridge.writeShare(context, want);
    } catch (error) {
      const e = error as BusinessError;
      console.error(`[ShareTarget][harmony] capture failed: ${e.code} ${e.message}`);
    } finally {
      ShareInboxBridge.pendingCaptures = Math.max(0, ShareInboxBridge.pendingCaptures - 1);
    }
  }

  /** 极轻量的同步探测：冷启动 / 回前台时决定是否隐藏主界面，直接进入 im-forward。 */
  static hasPendingShare(context: common.UIAbilityContext): boolean {
    if (ShareInboxBridge.pendingCaptures > 0) return true;
    const root = ShareInboxBridge.inboxRoot(context);
    let names: string[] = [];
    try {
      names = fs.listFileSync(root);
    } catch (_error) {
      return false;
    }
    for (let i = 0; i < names.length; i++) {
      const id = names[i];
      if (!ShareInboxBridge.validId(id)) continue;
      try {
        if (fs.statSync(`${root}/${id}/manifest.json`).isFile()) return true;
      } catch (_statError) {
        // 未写完或损坏的目录不算待处理分享，避免主界面被一直隐藏
      }
    }
    return false;
  }

  private static async writeShare(context: common.UIAbilityContext, want: Want): Promise<void> {
    const data: systemShare.SharedData = await systemShare.getSharedData(want);
    const records: Array<systemShare.SharedRecord> = data.getRecords();
    const shareId = util.generateRandomUUID(true);
    const root = `${ShareInboxBridge.inboxRoot(context)}/${shareId}`;
    const filesDir = `${root}/files`;
    let dirCreated = false;
    let totalBytes = 0;
    const items: ShareItem[] = [];

    for (let i = 0; i < records.length && items.length < MAX_ITEMS; i++) {
      const record: systemShare.SharedRecord = records[i];
      const content = record.content ?? '';
      const uri = record.uri ?? '';
      const title = record.title ?? '';
      const utd = record.utd ?? '';

      if (content.length > 0 && items.length < MAX_ITEMS) {
        if (ShareInboxBridge.isUrl(content)) {
          const item: ShareItem = { kind: 'url', url: content };
          if (title.length > 0) item.text = title.substring(0, MAX_TEXT_LENGTH);
          items.push(item);
        } else {
          items.push({ kind: 'text', text: content.substring(0, MAX_TEXT_LENGTH) });
        }
      }

      if (uri.length > 0 && items.length < MAX_ITEMS) {
        if (ShareInboxBridge.isUrl(uri)) {
          // 部分来源 App 把链接放在 uri 而非 content。
          if (content.length == 0 || content != uri) {
            const item: ShareItem = { kind: 'url', url: uri };
            if (title.length > 0) item.text = title.substring(0, MAX_TEXT_LENGTH);
            items.push(item);
          }
        } else {
          if (!dirCreated) {
            fs.mkdirSync(filesDir, true);
            dirCreated = true;
          }
          const copied = ShareInboxBridge.copyUri(uri, filesDir, utd, title, totalBytes);
          if (copied != null) {
            totalBytes += copied.size ?? 0;
            items.push(copied);
          }
        }
      }
    }

    if (items.length === 0) {
      if (dirCreated) ShareInboxBridge.removeDir(root);
      return;
    }

    // 纯文本 / 链接分享没有文件，filesDir 未创建；此时必须先建 share 目录，否则写 manifest 会 ENOENT 丢分享。
    if (!dirCreated) {
      fs.mkdirSync(root, true);
    }

    const manifest: ShareManifest = {
      schemaVersion: SCHEMA_VERSION,
      id: shareId,
      createdAt: Date.now(),
      items: items
    };
    const sourceAppId = ShareInboxBridge.sourceAppIdFromWant(context, want);
    if (sourceAppId.length > 0) {
      manifest.sourceAppId = sourceAppId;
      const sourceAppName = ShareInboxBridge.sourceAppNameFromBundle(sourceAppId);
      if (sourceAppName.length > 0) manifest.sourceAppName = sourceAppName;
    }
    const manifestPath = `${root}/manifest.json`;
    const manifestTmp = `${manifestPath}.tmp`;
    ShareInboxBridge.writeText(manifestTmp, JSON.stringify(manifest));
    fs.renameSync(manifestTmp, manifestPath);
  }

  /**
   * 从拉起本 Ability 的 Want 中取来源应用包名。
   * 系统会把调用方信息写入 parameters['ohos.aafwk.param.callerBundleName'] / callerUid；
   * Share Kit 的 sendData Want 里 want.bundleName 是目标应用自身，不能作为来源。
   */
  private static sourceAppIdFromWant(context: common.UIAbilityContext, want: Want): string {
    let selfBundle = '';
    try {
      selfBundle = context.abilityInfo.bundleName ?? '';
    } catch (_error) {
      // 读取自身包名失败时仍继续尝试参数
    }
    try {
      const params = want.parameters;
      if (params != null) {
        const bundleValue = params['ohos.aafwk.param.callerBundleName'];
        if (typeof bundleValue === 'string' && (bundleValue as string).trim().length > 0) {
          const caller = (bundleValue as string).trim();
          if (caller !== selfBundle) return caller;
        }
        const uidValue = params['ohos.aafwk.param.callerUid'];
        const uid = typeof uidValue === 'number' ? (uidValue as number) : parseInt(`${uidValue ?? ''}`, 10);
        if (!isNaN(uid) && uid > 0) {
          try {
            const caller = bundleManager.getBundleNameByUidSync(uid);
            if (caller.length > 0 && caller !== selfBundle) return caller;
          } catch (_uidError) {
            // API 14 以下或缺少 GET_BUNDLE_INFO 权限时忽略
          }
        }
      }
    } catch (_error) {
      // 参数不包含来源应用信息时继续尝试 bundleName
    }
    try {
      const candidate = want.bundleName ?? '';
      if (candidate.length > 0 && candidate !== selfBundle) {
        return candidate;
      }
    } catch (_error) {
      // 无法读取来源应用信息
    }
    return '';
  }

  /** 来源包名映射展示名；未命中时尝试读取系统应用标签（只接受非资源描述符的文本）。 */
  private static sourceAppNameFromBundle(bundleName: string): string {
    const known: Record<string, string> = {
      'com.tencent.wechat': '微信',
      'com.ss.hm.article.news': '今日头条',
      'com.ss.hm.ugc.aweme': '抖音',
      'com.xingin.xhs_hos': '小红书',
      'com.tencent.mqq': 'QQ',
      'com.sina.weibo.stage': '微博',
      'com.alipay.mobile.client': '支付宝'
    };
    const mapped = known[bundleName];
    if (mapped != null && mapped.length > 0) return mapped;
    try {
      const info = bundleManager.getBundleInfoSync(bundleName, bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION);
      const label = info.appInfo.label ?? '';
      if (label.length > 0 && !label.startsWith('$') && !label.startsWith('@')) {
        return label;
      }
    } catch (_error) {
      // 权限不足或系统低版本时忽略
    }
    return '';
  }

  private static copyUri(uri: string, filesDir: string, utd: string, title: string, alreadyBytes: number): ShareItem | null {
    let source: fs.File | null = null;
    try {
      source = fs.openSync(uri, fs.OpenMode.READ_ONLY);
      const stat = fs.statSync(source.fd);
      const size = stat.size;
      if (size <= 0 || size > MAX_SINGLE_BYTES || alreadyBytes + size > MAX_TOTAL_BYTES) {
        return null;
      }
      const rawName = title.length > 0 ? title : ShareInboxBridge.uriTail(uri);
      const displayName = ShareInboxBridge.sanitizeName(rawName);
      const ext = ShareInboxBridge.extensionFor(displayName, uri, utd);
      const storedName = `${util.generateRandomUUID(true)}.${ext}`;
      const destination = `${filesDir}/${storedName}`;
      fs.copyFileSync(source.fd, destination);
      const destStat = fs.statSync(destination);
      return {
        kind: ShareInboxBridge.kindFor(utd, ext),
        fileName: displayName,
        mime: ShareInboxBridge.mimeFor(utd, ext),
        size: destStat.size,
        localPath: `files/${storedName}`
      };
    } catch (error) {
      const e = error as BusinessError;
      console.warn(`[ShareTarget][harmony] copy uri failed: ${e.code} ${e.message}`);
      return null;
    } finally {
      if (source != null) {
        try { fs.closeSync(source); } catch (_closeError) {}
      }
    }
  }

  static async listPending(context: common.UIAbilityContext): Promise<string> {
    try {
      await ShareInboxBridge.queue;
    } catch (_error) {
      // queue 已自行捕获异常
    }
    const root = ShareInboxBridge.inboxRoot(context);
    let names: string[] = [];
    try {
      names = fs.listFileSync(root);
    } catch (_error) {
      return '[]';
    }
    const entries: PendingShare[] = [];
    for (let i = 0; i < names.length; i++) {
      const id = names[i];
      if (!ShareInboxBridge.validId(id)) continue;
      const dir = `${root}/${id}`;
      const manifestPath = `${dir}/manifest.json`;
      try {
        const manifest = JSON.parse(fs.readTextSync(manifestPath)) as ShareManifest;
        if (manifest == null || manifest.schemaVersion !== SCHEMA_VERSION || manifest.id !== id) continue;
        const rawItems = manifest.items ?? [];
        const outItems: ShareItem[] = [];
        for (let j = 0; j < rawItems.length; j++) {
          const item = rawItems[j];
          if (item.kind === 'text') {
            if (item.text != null && item.text!.length > 0) outItems.push({ kind: 'text', text: item.text });
          } else if (item.kind === 'url') {
            if (item.url != null && item.url!.length > 0) {
              const out: ShareItem = { kind: 'url', url: item.url };
              if (item.text != null && item.text!.length > 0) out.text = item.text;
              outItems.push(out);
            }
          } else if (item.kind === 'image' || item.kind === 'video' || item.kind === 'audio' || item.kind === 'file') {
            const rel = item.localPath ?? '';
            if (!ShareInboxBridge.safeRelative(rel)) continue;
            const absolute = `${dir}/${rel}`;
            try {
              const stat = fs.statSync(absolute);
              if (!stat.isFile()) continue;
              outItems.push({
                kind: item.kind,
                fileName: item.fileName ?? absolute.substring(absolute.lastIndexOf('/') + 1),
                mime: item.mime ?? 'application/octet-stream',
                size: stat.size,
                localPath: absolute
              });
            } catch (_statError) {
              // 文件已被清理时跳过
            }
          }
        }
        if (outItems.length === 0) continue;
        const entry: PendingShare = {
          id: id,
          createdAt: manifest.createdAt ?? 0,
          items: outItems
        };
        if (manifest.sourceAppId != null && manifest.sourceAppId.length > 0) {
          entry.sourceAppId = manifest.sourceAppId;
        }
        if (manifest.sourceAppName != null && manifest.sourceAppName.length > 0) {
          entry.sourceAppName = manifest.sourceAppName;
        }
        entries.push(entry);
      } catch (_error) {
        // manifest 损坏跳过
      }
    }
    // 小数组按 createdAt 升序
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        if (entries[j].createdAt < entries[i].createdAt) {
          const t = entries[i]; entries[i] = entries[j]; entries[j] = t;
        }
      }
    }
    return JSON.stringify(entries);
  }

  static returnToSourceApp(context: common.UIAbilityContext, sourceAppId: string): boolean {
    const bundleName = sourceAppId.trim();
    if (bundleName.length > 0) {
      try {
        const abilityName = ShareInboxBridge.launchAbilityNameForBundle(bundleName);
        const want: Want = {
          bundleName: bundleName,
          abilityName: abilityName.length > 0 ? abilityName : 'EntryAbility'
        };
        context.startAbility(want).then(() => {
          console.info(`[ShareTarget][harmony] returnToSourceApp started ${bundleName}`);
        }).catch((error: BusinessError) => {
          console.error(`[ShareTarget][harmony] returnToSourceApp startAbility failed: ${error.code} ${error.message}`);
          ShareInboxBridge.moveToBackground(context);
        });
        return true;
      } catch (error) {
        const e = error as BusinessError;
        console.error(`[ShareTarget][harmony] returnToSourceApp failed: ${e.code} ${e.message}`);
      }
    }
    return ShareInboxBridge.moveToBackground(context);
  }

  /** 查找来源应用的桌面入口 Ability，优先命中 home skill，查不到时回落常见的 EntryAbility。 */
  private static launchAbilityNameForBundle(bundleName: string): string {
    try {
      const flags = bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_HAP_MODULE |
        bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_ABILITY |
        bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_SKILL;
      const info = bundleManager.getBundleInfoSync(bundleName, flags);
      const modules = info.hapModulesInfo ?? [];
      for (let i = 0; i < modules.length; i++) {
        const abilities = modules[i].abilitiesInfo ?? [];
        for (let j = 0; j < abilities.length; j++) {
          const ability = abilities[j];
          const skills = ability.skills ?? [];
          for (let k = 0; k < skills.length; k++) {
            const actions = skills[k].actions ?? [];
            const entities = skills[k].entities ?? [];
            for (let a = 0; a < actions.length; a++) {
              if (actions[a] === 'action.system.home' || actions[a] === 'ohos.want.action.home') {
                return ability.name;
              }
            }
            for (let e = 0; e < entities.length; e++) {
              if (entities[e] === 'entity.system.home') {
                return ability.name;
              }
            }
          }
        }
      }
    } catch (_error) {
      // 权限不足、API 版本较低或包信息读取失败时回落
    }
    return '';
  }

  private static moveToBackground(context: common.UIAbilityContext): boolean {
    try {
      context.moveAbilityToBackground().then(() => {
        console.info('[ShareTarget][harmony] moveAbilityToBackground success');
      }).catch((error: BusinessError) => {
        console.error(`[ShareTarget][harmony] moveAbilityToBackground failed: ${error.code} ${error.message}`);
      });
      return true;
    } catch (error) {
      const e = error as BusinessError;
      console.error(`[ShareTarget][harmony] moveAbilityToBackground failed: ${e.code} ${e.message}`);
      return false;
    }
  }

  static finishShare(context: common.UIAbilityContext, id: string, deleteFiles: boolean): void {
    if (!deleteFiles || !ShareInboxBridge.validId(id)) return;
    ShareInboxBridge.removeDir(`${ShareInboxBridge.inboxRoot(context)}/${id}`);
  }

  static cleanupStale(context: common.UIAbilityContext): void {
    const root = ShareInboxBridge.inboxRoot(context);
    let names: string[] = [];
    try {
      names = fs.listFileSync(root);
    } catch (_error) {
      return;
    }
    const cutoff = Date.now() - STALE_MS;
    for (let i = 0; i < names.length; i++) {
      const dir = `${root}/${names[i]}`;
      try {
        const manifest = JSON.parse(fs.readTextSync(`${dir}/manifest.json`)) as ShareManifest;
        if ((manifest.createdAt ?? 0) < cutoff) ShareInboxBridge.removeDir(dir);
      } catch (_error) {
        // 无效目录交由后续排查，不主动删除正在写入的目录
      }
    }
  }

  private static removeDir(path: string): void {
    try {
      const names = fs.listFileSync(path);
      for (let i = 0; i < names.length; i++) {
        const child = `${path}/${names[i]}`;
        try {
          const stat = fs.statSync(child);
          if (stat.isDirectory()) ShareInboxBridge.removeDir(child);
          else fs.unlinkSync(child);
        } catch (_error) {}
      }
      fs.rmdirSync(path);
    } catch (_error) {}
  }

  private static writeText(path: string, text: string): void {
    const file = fs.openSync(path, fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
    try {
      const bytes = new util.TextEncoder().encodeInto(text);
      fs.writeSync(file.fd, bytes.buffer);
    } finally {
      fs.closeSync(file);
    }
  }

  private static isUrl(value: string): boolean {
    const v = value.trim();
    return v.startsWith('http://') || v.startsWith('https://');
  }

  private static uriTail(uri: string): string {
    const cut = uri.indexOf('?');
    const pure = cut >= 0 ? uri.substring(0, cut) : uri;
    const slash = pure.lastIndexOf('/');
    return slash >= 0 ? pure.substring(slash + 1) : pure;
  }

  private static sanitizeName(raw: string): string {
    const cleaned = raw.replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim();
    const limited = cleaned.length > 120 ? cleaned.substring(0, 120) : cleaned;
    return limited.length > 0 ? limited : 'shared';
  }

  private static extensionFor(displayName: string, uri: string, utd: string): string {
    const dot = displayName.lastIndexOf('.');
    if (dot > 0 && dot < displayName.length - 1) {
      const ext = displayName.substring(dot + 1).toLowerCase();
      if (/^[a-z0-9]{1,8}$/.test(ext)) return ext;
    }
    const tail = ShareInboxBridge.uriTail(uri);
    const tailDot = tail.lastIndexOf('.');
    if (tailDot > 0 && tailDot < tail.length - 1) {
      const ext = tail.substring(tailDot + 1).toLowerCase();
      if (/^[a-z0-9]{1,8}$/.test(ext)) return ext;
    }
    if (utd.endsWith('.png')) return 'png';
    if (utd.endsWith('.jpeg') || utd.endsWith('.jpg')) return 'jpg';
    if (utd.indexOf('image') >= 0) return 'jpg';
    if (utd.indexOf('video') >= 0) return 'mp4';
    if (utd.indexOf('audio') >= 0) return 'm4a';
    if (utd.indexOf('pdf') >= 0) return 'pdf';
    if (utd.indexOf('plain-text') >= 0) return 'txt';
    return 'bin';
  }

  private static kindFor(utd: string, ext: string): string {
    if (utd.indexOf('image') >= 0) return 'image';
    if (utd.indexOf('video') >= 0) return 'video';
    if (utd.indexOf('audio') >= 0) return 'audio';
    const e = ext.toLowerCase();
    if (e === 'jpg' || e === 'jpeg' || e === 'png' || e === 'gif' || e === 'webp' || e === 'heic' || e === 'heif') return 'image';
    if (e === 'mp4' || e === 'mov' || e === 'mkv' || e === 'webm' || e === '3gp') return 'video';
    if (e === 'mp3' || e === 'm4a' || e === 'wav' || e === 'aac' || e === 'ogg') return 'audio';
    return 'file';
  }

  private static mimeFor(utd: string, ext: string): string {
    const e = ext.toLowerCase();
    if (e === 'jpg' || e === 'jpeg') return 'image/jpeg';
    if (e === 'png') return 'image/png';
    if (e === 'gif') return 'image/gif';
    if (e === 'webp') return 'image/webp';
    if (e === 'heic' || e === 'heif') return 'image/heic';
    if (e === 'mp4') return 'video/mp4';
    if (e === 'mov') return 'video/quicktime';
    if (e === 'mp3') return 'audio/mpeg';
    if (e === 'm4a') return 'audio/mp4';
    if (e === 'pdf') return 'application/pdf';
    if (e === 'txt') return 'text/plain';
    if (utd.indexOf('image') >= 0) return 'image/*';
    if (utd.indexOf('video') >= 0) return 'video/*';
    if (utd.indexOf('audio') >= 0) return 'audio/*';
    return 'application/octet-stream';
  }
}
