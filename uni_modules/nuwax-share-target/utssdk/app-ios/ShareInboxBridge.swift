import Foundation

/// 主 App 读取 iOS Share Extension 写入 App Group 的待分享内容。
///
/// 数据目录：
/// - App Group：group.com.nuwax.app/ShareInbox/<shareId>/manifest.json + files/*
/// - 主 App cache：Library/Caches/incoming-share/<shareId>/files/*
///
/// 返回给 JS 的 JSON 中 localPath 为主 App cache 下的绝对路径，避免 uni.uploadFile
/// 直接访问 App Group 外部容器路径时出现兼容问题；finishShare 再统一删除两处目录。
public final class ShareInboxBridge {
    private static let appGroup = "group.com.nuwax.app"
    private static let inboxName = "ShareInbox"
    private static let cacheName = "incoming-share"
    private static let schemaVersion = 1
    private static let staleAge: TimeInterval = 7 * 24 * 60 * 60
    private static let queue = DispatchQueue(label: "com.nuwax.share.inbox")

    private static func containerRoot() -> URL? {
        guard let container = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: appGroup
        ) else {
            return nil
        }
        return container.appendingPathComponent(inboxName, isDirectory: true)
    }

    private static func cacheRoot() -> URL {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent(cacheName, isDirectory: true)
    }

    private static func isValidId(_ value: String) -> Bool {
        return value.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil
    }

    private static func safeRelativePath(_ relative: String) -> Bool {
        if relative.isEmpty || relative.hasPrefix("/") || relative.contains("\\") || relative.contains("..") {
            return false
        }
        return relative.hasPrefix("files/")
    }

    /// 极轻量的同步探测：冷启动时决定是否隐藏消息页、直接进入 im-forward。
    public static func hasPendingShare() -> Bool {
        return queue.sync {
            guard let root = containerRoot(),
                  let dirs = try? FileManager.default.contentsOfDirectory(
                    at: root,
                    includingPropertiesForKeys: nil,
                    options: [.skipsHiddenFiles]
                  ) else {
                return false
            }
            return dirs.contains { dir in
                let id = dir.lastPathComponent
                guard isValidId(id) else { return false }
                return FileManager.default.fileExists(atPath: dir.appendingPathComponent("manifest.json").path)
            }
        }
    }

    public static func listPendingShares() -> String {
        return queue.sync {
            guard let root = containerRoot() else {
                return "[]"
            }
            let fmRef = FileManager.default
            guard let dirs = try? fmRef.contentsOfDirectory(
                at: root,
                includingPropertiesForKeys: [.isDirectoryKey],
                options: [.skipsHiddenFiles]
            ) else {
                return "[]"
            }
            var entries: [(Int64, [String: Any])] = []
            for dir in dirs {
                guard (try? dir.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else {
                    continue
                }
                let id = dir.lastPathComponent
                guard isValidId(id) else { continue }
                let manifestURL = dir.appendingPathComponent("manifest.json")
                guard let data = try? Data(contentsOf: manifestURL),
                      let manifest = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                      (manifest["schemaVersion"] as? Int) == schemaVersion,
                      let manifestId = manifest["id"] as? String,
                      manifestId == id,
                      let rawItems = manifest["items"] as? [[String: Any]] else {
                    continue
                }
                let createdAt = (manifest["createdAt"] as? NSNumber)?.int64Value ?? 0
                let cacheDir = cacheRoot().appendingPathComponent(id, isDirectory: true)
                let cacheFiles = cacheDir.appendingPathComponent("files", isDirectory: true)
                try? fmRef.createDirectory(at: cacheFiles, withIntermediateDirectories: true)
                var items: [[String: Any]] = []
                for raw in rawItems {
                    let kind = raw["kind"] as? String ?? ""
                    if kind == "text" {
                        let text = raw["text"] as? String ?? ""
                        if text.isEmpty { continue }
                        items.append(["kind": "text", "text": text])
                    } else if kind == "url" {
                        let url = raw["url"] as? String ?? ""
                        if url.isEmpty { continue }
                        var out: [String: Any] = ["kind": "url", "url": url]
                        if let text = raw["text"] as? String, !text.isEmpty {
                            out["text"] = text
                        }
                        items.append(out)
                    } else if ["image", "video", "audio", "file"].contains(kind) {
                        let rel = raw["localPath"] as? String ?? ""
                        guard safeRelativePath(rel) else { continue }
                        let source = dir.appendingPathComponent(rel).standardizedFileURL
                        let dirPath = dir.standardizedFileURL.path
                        guard source.path.hasPrefix(dirPath + "/"),
                              fmRef.fileExists(atPath: source.path) else {
                            continue
                        }
                        let destination = cacheDir.appendingPathComponent(rel).standardizedFileURL
                        let cachePath = cacheDir.standardizedFileURL.path
                        guard destination.path.hasPrefix(cachePath + "/") else { continue }
                        try? fmRef.createDirectory(
                            at: destination.deletingLastPathComponent(),
                            withIntermediateDirectories: true
                        )
                        if fmRef.fileExists(atPath: destination.path) {
                            try? fmRef.removeItem(at: destination)
                        }
                        do {
                            try fmRef.copyItem(at: source, to: destination)
                        } catch {
                            continue
                        }
                        var size: Int64 = (raw["size"] as? NSNumber)?.int64Value ?? 0
                        if let attrs = try? fmRef.attributesOfItem(atPath: destination.path),
                           let number = attrs[.size] as? NSNumber {
                            size = number.int64Value
                        }
                        items.append([
                            "kind": kind,
                            "fileName": raw["fileName"] as? String ?? source.lastPathComponent,
                            "mime": raw["mime"] as? String ?? "application/octet-stream",
                            "size": size,
                            "localPath": destination.path
                        ])
                    }
                }
                if items.isEmpty { continue }
                entries.append((createdAt, [
                    "id": id,
                    "createdAt": createdAt,
                    "items": items
                ]))
            }
            entries.sort { $0.0 < $1.0 }
            let payload = entries.map { $0.1 }
            guard let out = try? JSONSerialization.data(withJSONObject: payload, options: []),
                  let text = String(data: out, encoding: .utf8) else {
                return "[]"
            }
            return text
        }
    }

    public static func finishShare(_ id: String, _ deleteFiles: Bool) {
        guard deleteFiles, isValidId(id) else { return }
        queue.sync {
            let fm = FileManager.default
            if let root = containerRoot() {
                let target = root.appendingPathComponent(id, isDirectory: true)
                try? fm.removeItem(at: target)
            }
            let cache = cacheRoot().appendingPathComponent(id, isDirectory: true)
            try? fm.removeItem(at: cache)
        }
    }

    public static func cleanupStaleShares() {
        queue.sync {
            let fm = FileManager.default
            let cutoff = Date().addingTimeInterval(-staleAge)
            for base in [containerRoot(), Optional(cacheRoot())] {
                guard let root = base,
                      let dirs = try? fm.contentsOfDirectory(
                        at: root,
                        includingPropertiesForKeys: [.contentModificationDateKey],
                        options: [.skipsHiddenFiles]
                      ) else {
                    continue
                }
                for dir in dirs {
                    let modified = (try? dir.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? Date()
                    if modified < cutoff {
                        try? fm.removeItem(at: dir)
                    }
                }
            }
        }
    }
}
