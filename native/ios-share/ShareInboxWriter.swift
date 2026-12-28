import Foundation

/// 写入 App Group 收件箱的统一数据模型，与 Android / Harmony 收件箱字段一致。
struct ShareItem: Encodable {
  let kind: String
  let text: String?
  let url: String?
  let fileName: String?
  let mime: String?
  let size: Int64?
  let localPath: String?

  init(kind: String, text: String? = nil, url: String? = nil, fileName: String? = nil,
       mime: String? = nil, size: Int64? = nil, localPath: String? = nil) {
    self.kind = kind
    self.text = text
    self.url = url
    self.fileName = fileName
    self.mime = mime
    self.size = size
    self.localPath = localPath
  }
}

struct ShareManifest: Encodable {
  let schemaVersion: Int
  let id: String
  let createdAt: Int64
  let items: [ShareItem]
  let action: String
  let sourceAppId: String?
  let sourceAppName: String?

  init(schemaVersion: Int, id: String, createdAt: Int64, items: [ShareItem],
       sourceAppId: String? = nil, sourceAppName: String? = nil, action: String = "forward") {
    self.action = action
    self.schemaVersion = schemaVersion
    self.id = id
    self.createdAt = createdAt
    self.items = items
    self.sourceAppId = sourceAppId
    self.sourceAppName = sourceAppName
  }
}

enum ShareInboxWriter {
  static let appGroup = "group.com.nuwax.app"
  static let schemaVersion = 1
  static let maxItems = 10
  static let maxTextLength = 20000
  static let maxSingleBytes: Int64 = 50 * 1024 * 1024
  static let maxTotalBytes: Int64 = 100 * 1024 * 1024

  static func rootURL() -> URL? {
    guard let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: appGroup
    ) else {
      return nil
    }
    return container.appendingPathComponent("ShareInbox", isDirectory: true)
  }

  static func createShareDirectory() throws -> URL {
    guard let root = rootURL() else {
      throw NSError(domain: "NuwaxShare", code: 1, userInfo: [
        NSLocalizedDescriptionKey: "App Group 不可用"
      ])
    }
    let dir = root.appendingPathComponent(UUID().uuidString.lowercased(), isDirectory: true)
    try FileManager.default.createDirectory(
      at: dir.appendingPathComponent("files", isDirectory: true),
      withIntermediateDirectories: true
    )
    return dir
  }

  static func writeManifest(_ manifest: ShareManifest, to dir: URL) throws {
    let data = try JSONEncoder().encode(manifest)
    try data.write(to: dir.appendingPathComponent("manifest.json"), options: .atomic)
  }

  static func remove(_ dir: URL?) {
    guard let dir else { return }
    try? FileManager.default.removeItem(at: dir)
  }

  static func sanitizeName(_ raw: String) -> String {
    let invalid = CharacterSet(charactersIn: "\\/:*?\"<>|\r\n\t")
    let cleaned = raw.components(separatedBy: invalid).joined(separator: "_")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    if cleaned.isEmpty { return "shared" }
    return String(cleaned.prefix(120))
  }

  static func extensionFor(_ displayName: String, fallback: String) -> String {
    let ext = (displayName as NSString).pathExtension.lowercased()
    if !ext.isEmpty && ext.count <= 8 && ext.range(of: "^[a-z0-9]+$", options: .regularExpression) != nil {
      return ext
    }
    let fallbackExt = fallback.lowercased()
    if !fallbackExt.isEmpty && fallbackExt.count <= 8 && fallbackExt.range(of: "^[a-z0-9]+$", options: .regularExpression) != nil {
      return fallbackExt
    }
    return "bin"
  }

  static func fileSize(_ url: URL) -> Int64 {
    let values = try? url.resourceValues(forKeys: [.fileSizeKey])
    return Int64(values?.fileSize ?? 0)
  }
}
