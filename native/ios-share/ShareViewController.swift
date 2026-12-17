import UIKit
import UniformTypeIdentifiers

/// Share Extension 入口：解析系统分享的文本 / 链接 / 图片 / 视频 / 文件，写入 App Group 收件箱。
///
/// 方案 A（App Store 合规基线）：不尝试直接打开主 App；保存成功后提示用户打开女娲伙伴，
/// 主 App 在 onShow / 登录后读取 App Group 并直接进入 im-forward 选人页。
final class ShareViewController: UIViewController {
  private var shareDir: URL?
  private var items: [ShareItem] = []
  private var totalBytes: Int64 = 0
  private var saved = false

  private let titleLabel = UILabel()
  private let summaryLabel = UILabel()
  private let statusLabel = UILabel()
  private let saveButton = UIButton(type: .system)
  private let cancelButton = UIButton(type: .system)
  private let spinner = UIActivityIndicatorView(style: .medium)

  override func viewDidLoad() {
    super.viewDidLoad()
    setupUI()
    Task { await loadShare() }
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    if !saved {
      ShareInboxWriter.remove(shareDir)
      shareDir = nil
    }
  }

  private func setupUI() {
    view.backgroundColor = .systemBackground
    titleLabel.text = "女娲伙伴"
    titleLabel.font = .boldSystemFont(ofSize: 20)
    titleLabel.textAlignment = .center

    summaryLabel.text = "正在读取分享内容…"
    summaryLabel.font = .systemFont(ofSize: 15)
    summaryLabel.numberOfLines = 0
    summaryLabel.textAlignment = .center
    summaryLabel.textColor = .label

    statusLabel.font = .systemFont(ofSize: 14)
    statusLabel.numberOfLines = 0
    statusLabel.textAlignment = .center
    statusLabel.textColor = .secondaryLabel

    saveButton.setTitle("保存到女娲伙伴", for: .normal)
    saveButton.titleLabel?.font = .systemFont(ofSize: 17, weight: .semibold)
    saveButton.backgroundColor = UIColor(red: 0.32, green: 0.28, blue: 1.0, alpha: 1.0)
    saveButton.setTitleColor(.white, for: .normal)
    saveButton.layer.cornerRadius = 12
    saveButton.heightAnchor.constraint(equalToConstant: 48).isActive = true
    saveButton.isEnabled = false
    saveButton.addTarget(self, action: #selector(onSave), for: .touchUpInside)

    cancelButton.setTitle("取消", for: .normal)
    cancelButton.titleLabel?.font = .systemFont(ofSize: 16)
    cancelButton.setTitleColor(.secondaryLabel, for: .normal)
    cancelButton.addTarget(self, action: #selector(onCancel), for: .touchUpInside)

    spinner.hidesWhenStopped = true
    spinner.startAnimating()

    let stack = UIStackView(arrangedSubviews: [titleLabel, spinner, summaryLabel, statusLabel, saveButton, cancelButton])
    stack.axis = .vertical
    stack.spacing = 16
    stack.alignment = .fill
    stack.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
      stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
      stack.centerYAnchor.constraint(equalTo: view.centerYAnchor)
    ])
  }

  @objc private func onSave() {
    guard !saved, let dir = shareDir, !items.isEmpty else { return }
    do {
      let manifest = ShareManifest(
        schemaVersion: ShareInboxWriter.schemaVersion,
        id: dir.lastPathComponent,
        createdAt: Int64(Date().timeIntervalSince1970 * 1000),
        items: items
      )
      try ShareInboxWriter.writeManifest(manifest, to: dir)
      saved = true
      saveButton.isHidden = true
      cancelButton.setTitle("完成", for: .normal)
      summaryLabel.text = "已保存到女娲伙伴"
      statusLabel.text = "请打开女娲伙伴，选择接收人并发送。"
      spinner.stopAnimating()
    } catch {
      statusLabel.text = "保存失败，请重试"
    }
  }

  @objc private func onCancel() {
    if saved {
      finishRequest()
    } else {
      ShareInboxWriter.remove(shareDir)
      shareDir = nil
      finishRequest()
    }
  }

  private func finishRequest() {
    extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
  }

  private func loadShare() async {
    guard let context = extensionContext else {
      showError("无法读取分享内容")
      return
    }
    let inputItems = context.inputItems as? [NSExtensionItem] ?? []
    var providers: [(NSItemProvider, String)] = []
    for input in inputItems {
      let rawTitle = input.attributedTitle?.string ?? input.attributedContentText?.string ?? ""
      let sourceTitle = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
      for provider in input.attachments ?? [] {
        providers.append((provider, sourceTitle))
      }
    }
    guard !providers.isEmpty else {
      showError("没有可分享的内容")
      return
    }
    do {
      let dir = try ShareInboxWriter.createShareDirectory()
      shareDir = dir
      let filesDir = dir.appendingPathComponent("files", isDirectory: true)
      for (provider, sourceTitle) in providers {
        if items.count >= ShareInboxWriter.maxItems { break }
        if let item = await parse(provider, filesDir: filesDir, sourceTitle: sourceTitle) {
          let size = item.size ?? 0
          if totalBytes + size > ShareInboxWriter.maxTotalBytes {
            if let rel = item.localPath {
              try? FileManager.default.removeItem(at: dir.appendingPathComponent(rel))
            }
            continue
          }
          totalBytes += size
          items.append(item)
        }
      }
      if items.isEmpty {
        ShareInboxWriter.remove(dir)
        shareDir = nil
        showError("暂不支持该分享内容")
        return
      }
      spinner.stopAnimating()
      let attachmentCount = items.filter { $0.kind != "text" && $0.kind != "url" }.count
      if attachmentCount > 0 {
        summaryLabel.text = "已选择 \(items.count) 项内容（\(attachmentCount) 个附件）"
      } else {
        summaryLabel.text = "已选择 \(items.count) 项内容"
      }
      statusLabel.text = "保存后打开女娲伙伴即可选择接收人"
      saveButton.isEnabled = true
    } catch {
      showError("读取分享内容失败")
    }
  }

  private func showError(_ message: String) {
    spinner.stopAnimating()
    summaryLabel.text = message
    statusLabel.text = "请返回重试"
    saveButton.isHidden = true
    cancelButton.setTitle("完成", for: .normal)
  }

  // MARK: - 内容解析

  private static func firstHttpUrl(in text: String) -> String {
    guard let regex = try? NSRegularExpression(pattern: "https?://[^\\s<>\"']+", options: []) else {
      return ""
    }
    let ns = text as NSString
    let range = NSRange(location: 0, length: ns.length)
    guard let match = regex.firstMatch(in: text, options: [], range: range) else { return "" }
    return ns.substring(with: match.range)
  }

  private func parse(_ provider: NSItemProvider, filesDir: URL, sourceTitle: String) async -> ShareItem? {
    if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
      if let item = await copyFileRepresentation(provider, type: .image, filesDir: filesDir, kind: "image") {
        return item
      }
      if let item = await copyDataRepresentation(provider, type: .image, filesDir: filesDir, kind: "image") {
        return item
      }
      return nil
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) {
      if let item = await copyFileRepresentation(provider, type: .movie, filesDir: filesDir, kind: "video") {
        return item
      }
      return await copyDataRepresentation(provider, type: .movie, filesDir: filesDir, kind: "video")
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
      return await copyFileURL(provider, filesDir: filesDir)
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
      if let value = await loadItem(provider, type: .url) {
        let rawText: String?
        if let url = value as? URL {
          rawText = url.absoluteString
        } else if let url = value as? NSURL {
          rawText = url.absoluteString
        } else if let string = value as? String {
          rawText = string
        } else {
          rawText = nil
        }
        if let rawText {
          let extracted = ShareViewController.firstHttpUrl(in: rawText)
          if !extracted.isEmpty {
            var linkTitle = sourceTitle
            if linkTitle.isEmpty {
              let rest = rawText.replacingOccurrences(of: extracted, with: "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
              if !rest.isEmpty { linkTitle = String(rest.prefix(120)) }
            }
            return ShareItem(kind: "url", text: linkTitle.isEmpty ? nil : linkTitle, url: extracted)
          }
        }
      }
      return nil
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
      if let value = await loadItem(provider, type: .plainText) {
        let text: String?
        if let string = value as? String {
          text = string
        } else if let attributed = value as? NSAttributedString {
          text = attributed.string
        } else if let data = value as? Data {
          text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .utf16)
        } else {
          text = nil
        }
        if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          let extracted = ShareViewController.firstHttpUrl(in: text)
          if !extracted.isEmpty {
            var linkTitle = sourceTitle
            if linkTitle.isEmpty {
              let rest = text.replacingOccurrences(of: extracted, with: "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
              if !rest.isEmpty { linkTitle = String(rest.prefix(120)) }
            }
            return ShareItem(kind: "url", text: linkTitle.isEmpty ? nil : linkTitle, url: extracted)
          }
          return ShareItem(kind: "text", text: String(text.prefix(ShareInboxWriter.maxTextLength)))
        }
      }
      return nil
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.data.identifier) {
      let name = provider.suggestedName
      if let item = await copyFileRepresentation(provider, type: .data, filesDir: filesDir, kind: "file", preferredName: name) {
        return item
      }
      return await copyDataRepresentation(provider, type: .data, filesDir: filesDir, kind: "file", preferredName: name)
    }
    return nil
  }

  private func loadItem(_ provider: NSItemProvider, type: UTType) async -> NSSecureCoding? {
    await withCheckedContinuation { continuation in
      provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { item, error in
        if error != nil {
          continuation.resume(returning: nil)
        } else {
          continuation.resume(returning: item)
        }
      }
    }
  }

  private func copyFileRepresentation(
    _ provider: NSItemProvider,
    type: UTType,
    filesDir: URL,
    kind: String,
    preferredName: String? = nil
  ) async -> ShareItem? {
    await withCheckedContinuation { continuation in
      provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { [weak self] tempURL, error in
        guard let self, let tempURL, error == nil else {
          continuation.resume(returning: nil)
          return
        }
        // ★ tempURL 只在回调期间有效，必须在此同步复制
        let item = self.materialize(tempURL, type: type, filesDir: filesDir, kind: kind, preferredName: preferredName)
        continuation.resume(returning: item)
      }
    }
  }

  private func copyDataRepresentation(
    _ provider: NSItemProvider,
    type: UTType,
    filesDir: URL,
    kind: String,
    preferredName: String? = nil
  ) async -> ShareItem? {
    let data: Data? = await withCheckedContinuation { continuation in
      provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, error in
        continuation.resume(returning: error == nil ? data : nil)
      }
    }
    guard let data, !data.isEmpty else { return nil }
    if let image = UIImage(data: data) {
      var outData = data
      var fallbackExt = type.preferredFilenameExtension ?? "jpg"
      if let jpeg = image.jpegData(compressionQuality: 0.9) {
        outData = jpeg
        fallbackExt = "jpg"
      }
      return writeData(outData, type: type, filesDir: filesDir, kind: kind, preferredName: preferredName, fallbackExt: fallbackExt)
    }
    return writeData(data, type: type, filesDir: filesDir, kind: kind, preferredName: preferredName, fallbackExt: type.preferredFilenameExtension ?? "bin")
  }

  private func copyFileURL(_ provider: NSItemProvider, filesDir: URL) async -> ShareItem? {
    guard let value = await loadItem(provider, type: .fileURL) else { return nil }
    let url: URL?
    if let u = value as? URL {
      url = u
    } else if let u = value as? NSURL {
      url = u as URL
    } else {
      url = nil
    }
    guard let fileURL = url, fileURL.isFileURL else { return nil }
    let accessing = fileURL.startAccessingSecurityScopedResource()
    defer {
      if accessing { fileURL.stopAccessingSecurityScopedResource() }
    }
    let kind: String
    let mime = UTType(filenameExtension: fileURL.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
    if mime.hasPrefix("image/") {
      kind = "image"
    } else if mime.hasPrefix("video/") {
      kind = "video"
    } else if mime.hasPrefix("audio/") {
      kind = "audio"
    } else {
      kind = "file"
    }
    return materialize(fileURL, type: UTType(filenameExtension: fileURL.pathExtension) ?? .data,
                       filesDir: filesDir, kind: kind, preferredName: fileURL.lastPathComponent)
  }

  private func materialize(_ source: URL, type: UTType, filesDir: URL, kind: String, preferredName: String?) -> ShareItem? {
    let isDirectory = (try? source.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
    if isDirectory { return nil }
    let size = ShareInboxWriter.fileSize(source)
    if size <= 0 || size > ShareInboxWriter.maxSingleBytes { return nil }
    let displayName = ShareInboxWriter.sanitizeName(preferredName ?? source.lastPathComponent)
    let sourceExt = source.pathExtension.isEmpty ? (type.preferredFilenameExtension ?? "bin") : source.pathExtension
    let ext = ShareInboxWriter.extensionFor(displayName, fallback: sourceExt)
    let storedName = "\(UUID().uuidString.lowercased()).\(ext)"
    let dest = filesDir.appendingPathComponent(storedName)
    do {
      try FileManager.default.copyItem(at: source, to: dest)
    } catch {
      return nil
    }
    let mime = type.preferredMIMEType ?? "application/octet-stream"
    return ShareItem(
      kind: kind,
      fileName: displayName,
      mime: mime,
      size: size,
      localPath: "files/\(storedName)"
    )
  }

  private func writeData(_ data: Data, type: UTType, filesDir: URL, kind: String, preferredName: String?, fallbackExt: String) -> ShareItem? {
    let size = Int64(data.count)
    if size <= 0 || size > ShareInboxWriter.maxSingleBytes { return nil }
    let displayName = ShareInboxWriter.sanitizeName(preferredName ?? "shared.\(fallbackExt)")
    let ext = ShareInboxWriter.extensionFor(displayName, fallback: fallbackExt)
    let storedName = "\(UUID().uuidString.lowercased()).\(ext)"
    let dest = filesDir.appendingPathComponent(storedName)
    do {
      try data.write(to: dest, options: .atomic)
    } catch {
      return nil
    }
    return ShareItem(
      kind: kind,
      fileName: displayName,
      mime: type.preferredMIMEType ?? "application/octet-stream",
      size: size,
      localPath: "files/\(storedName)"
    )
  }
}
