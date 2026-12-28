import UIKit
import UniformTypeIdentifiers
import ObjectiveC
import ImageIO
import AVFoundation

/// Share Extension 入口：解析系统分享的文本 / 链接 / 图片 / 视频 / 文件，写入 App Group 收件箱。
///
/// 交互对齐飞书分享扩展：顶部展示分享内容预览卡片，底部提供「转发给伙伴」和「收藏」动作。
/// 点击发送后写入 App Group，并通过 nuwax://share-forward?id=<shareId> 尽力拉起主 App；
/// 主 App 读取指定分享并执行所选操作。无法唤起时回落到手动打开提示，内容不丢失。
final class ShareViewController: UIViewController {
  private typealias OpenURLIMP = @convention(c) (AnyObject, Selector, URL, NSDictionary?, AnyObject?) -> Void
  private typealias SharedAppIMP = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>?

  private struct LinkPreviewData {
    var title = ""
    var desc = ""
    var siteName = ""
    var imageUrl = ""
  }

  private var shareDir: URL?
  private var sourceAppId = ""
  private var sourceAppName = ""
  private var items: [ShareItem] = []
  private var totalBytes: Int64 = 0
  private var saved = false
  private var saving = false
  private var shareAction = "forward"
  private var openAttempt = 0
  private var metadataTask: URLSessionDataTask?
  private var imageTask: URLSessionDataTask?
  private var videoPreviewGenerator: AVAssetImageGenerator?

  private let headerView = UIView()
  private let cancelButton = UIButton(type: .system)
  private let scrollView = UIScrollView()
  private let contentStack = UIStackView()
  private let titleLabel = UILabel()
  private let previewCard = UIView()
  private let previewRow = UIStackView()
  private let coverView = UIImageView()
  private let previewTextStack = UIStackView()
  private let previewTitleLabel = UILabel()
  private let previewDescLabel = UILabel()
  private let previewSourceLabel = UILabel()
  private let spinner = UIActivityIndicatorView(style: .medium)
  private let statusLabel = UILabel()
  private let sendButton = UIButton(type: .system)
  private let favoriteButton = UIButton(type: .system)
  private let doneButton = UIButton(type: .system)

  override func viewDidLoad() {
    super.viewDidLoad()
    captureSourceApp()
    setupUI()
    Task { await loadShare() }
  }

  override func willMove(toParent parent: UIViewController?) {
    super.willMove(toParent: parent)
    captureSourceApp(from: parent)
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    captureSourceApp()
  }

  private func captureSourceApp(from initialParent: UIViewController? = nil) {
    if !sourceAppId.isEmpty { return }
    var current = initialParent ?? parent
    while let vc = current {
      if let id = ShareViewController.hostBundleId(of: vc) {
        applySourceApp(id)
        return
      }
      current = vc.parent
    }
    if let id = ShareViewController.hostBundleId(of: self) {
      applySourceApp(id)
    }
  }

  private static func hostBundleId(of controller: UIViewController) -> String? {
    // 私有属性 _hostBundleID 可能只有 ivar 没有 getter，直接 perform selector 找不到；
    // 遍历类层级找出 host/source + bundle 相关的 ivar，再通过 KVC 安全读取。
    var candidateKeys: [String] = []
    var cls: AnyClass? = object_getClass(controller)
    while let current = cls {
      var count: UInt32 = 0
      if let ivars = class_copyIvarList(current, &count) {
        for index in 0..<Int(count) {
          if let namePtr = ivar_getName(ivars[index]) {
            let name = String(cString: namePtr)
            let lower = name.lowercased()
            if (lower.contains("host") && lower.contains("bundle")) ||
                (lower.contains("source") && lower.contains("bundle")) {
              if !candidateKeys.contains(name) { candidateKeys.append(name) }
            }
          }
        }
        free(ivars)
      }
      cls = class_getSuperclass(current)
    }
    for key in candidateKeys {
      if let value = controller.value(forKey: key) as? String, !value.isEmpty {
        return value
      }
      let sel = NSSelectorFromString(key)
      if controller.responds(to: sel),
         let value = controller.perform(sel)?.takeUnretainedValue() as? String,
         !value.isEmpty {
        return value
      }
    }
    for name in ["_hostBundleID", "hostBundleID", "_hostBundleId", "hostBundleId"] {
      let sel = NSSelectorFromString(name)
      if controller.responds(to: sel),
         let value = controller.perform(sel)?.takeUnretainedValue() as? String,
         !value.isEmpty {
        return value
      }
    }
    return nil
  }

  private func applySourceApp(_ bundleId: String) {
    guard !bundleId.isEmpty,
          bundleId != Bundle.main.bundleIdentifier,
          bundleId != "com.nuwax.app" else { return }
    sourceAppId = bundleId
    sourceAppName = ShareViewController.sourceAppDisplayName(for: bundleId)
  }

  private static func sourceAppDisplayName(for bundleId: String) -> String {
    let known: [String: String] = [
      "com.tencent.xin": "微信",
      "com.ss.iphone.article.News": "今日头条",
      "com.ss.iphone.ugc.Aweme": "抖音",
      "com.xingin.xhs": "小红书",
      "com.tencent.mqq": "QQ",
      "com.bytedance.ee.lark": "飞书",
      "com.sina.weibo": "微博",
      "com.alipay.iphoneclient": "支付宝",
      "com.apple.mobilesafari": "Safari",
      "com.zhihu.ios": "知乎",
      "tv.danmaku.bilianime": "哔哩哔哩"
    ]
    return known[bundleId] ?? ""
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    metadataTask?.cancel()
    imageTask?.cancel()
    if !saved {
      ShareInboxWriter.remove(shareDir)
      shareDir = nil
    }
  }

  private func setupUI() {
    view.backgroundColor = .systemBackground

    headerView.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(headerView)

    cancelButton.setTitle("取消", for: .normal)
    cancelButton.titleLabel?.font = .systemFont(ofSize: 16)
    cancelButton.setTitleColor(.secondaryLabel, for: .normal)
    cancelButton.addTarget(self, action: #selector(onCancel), for: .touchUpInside)
    cancelButton.translatesAutoresizingMaskIntoConstraints = false
    headerView.addSubview(cancelButton)

    titleLabel.text = "女娲伙伴"
    titleLabel.font = .boldSystemFont(ofSize: 20)
    titleLabel.textAlignment = .center
    titleLabel.textColor = .label
    titleLabel.translatesAutoresizingMaskIntoConstraints = false
    headerView.addSubview(titleLabel)

    NSLayoutConstraint.activate([
      headerView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 4),
      headerView.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
      headerView.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
      headerView.heightAnchor.constraint(equalToConstant: 40),
      cancelButton.leadingAnchor.constraint(equalTo: headerView.leadingAnchor),
      cancelButton.centerYAnchor.constraint(equalTo: headerView.centerYAnchor),
      cancelButton.heightAnchor.constraint(equalToConstant: 40),
      titleLabel.centerXAnchor.constraint(equalTo: headerView.centerXAnchor),
      titleLabel.centerYAnchor.constraint(equalTo: headerView.centerYAnchor),
      titleLabel.leadingAnchor.constraint(greaterThanOrEqualTo: cancelButton.trailingAnchor, constant: 8)
    ])

    scrollView.alwaysBounceVertical = true
    scrollView.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(scrollView)

    contentStack.axis = .vertical
    contentStack.spacing = 14
    contentStack.alignment = .fill
    contentStack.translatesAutoresizingMaskIntoConstraints = false
    scrollView.addSubview(contentStack)

    NSLayoutConstraint.activate([
      scrollView.topAnchor.constraint(equalTo: headerView.bottomAnchor, constant: 4),
      scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      contentStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: 8),
      contentStack.leadingAnchor.constraint(equalTo: scrollView.frameLayoutGuide.leadingAnchor, constant: 20),
      contentStack.trailingAnchor.constraint(equalTo: scrollView.frameLayoutGuide.trailingAnchor, constant: -20),
      contentStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -20)
    ])

    previewCard.backgroundColor = .secondarySystemBackground
    previewCard.layer.cornerRadius = 16

    previewRow.axis = .horizontal
    previewRow.alignment = .top
    previewRow.spacing = 12
    previewRow.translatesAutoresizingMaskIntoConstraints = false
    previewCard.addSubview(previewRow)

    coverView.backgroundColor = .tertiarySystemFill
    coverView.layer.cornerRadius = 10
    coverView.clipsToBounds = true
    coverView.contentMode = .center
    coverView.tintColor = .secondaryLabel
    coverView.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      coverView.widthAnchor.constraint(equalToConstant: 72),
      coverView.heightAnchor.constraint(equalToConstant: 72)
    ])

    previewTitleLabel.font = .systemFont(ofSize: 16, weight: .semibold)
    previewTitleLabel.numberOfLines = 2
    previewTitleLabel.textColor = .label

    previewDescLabel.font = .systemFont(ofSize: 13)
    previewDescLabel.numberOfLines = 3
    previewDescLabel.textColor = .secondaryLabel

    previewSourceLabel.font = .systemFont(ofSize: 12)
    previewSourceLabel.numberOfLines = 1
    previewSourceLabel.textColor = .tertiaryLabel

    previewTextStack.axis = .vertical
    previewTextStack.spacing = 5
    previewTextStack.alignment = .fill
    [previewTitleLabel, previewDescLabel, previewSourceLabel].forEach { previewTextStack.addArrangedSubview($0) }
    previewRow.addArrangedSubview(coverView)
    previewRow.addArrangedSubview(previewTextStack)

    let previewBottom = previewRow.bottomAnchor.constraint(equalTo: previewCard.bottomAnchor, constant: -14)
    previewBottom.priority = .defaultHigh
    NSLayoutConstraint.activate([
      previewRow.topAnchor.constraint(equalTo: previewCard.topAnchor, constant: 14),
      previewRow.leadingAnchor.constraint(equalTo: previewCard.leadingAnchor, constant: 14),
      previewRow.trailingAnchor.constraint(equalTo: previewCard.trailingAnchor, constant: -14),
      previewBottom
    ])

    previewTitleLabel.text = "正在读取分享内容…"
    previewDescLabel.text = ""

    spinner.hidesWhenStopped = true
    spinner.startAnimating()

    statusLabel.font = .systemFont(ofSize: 13)
    statusLabel.numberOfLines = 0
    statusLabel.textAlignment = .center
    statusLabel.textColor = .secondaryLabel
    statusLabel.isHidden = true

    configureActionButton(sendButton, title: "转发给伙伴", icon: "person.2.fill", primary: true)
    sendButton.addTarget(self, action: #selector(onSendToConversation), for: .touchUpInside)

    configureActionButton(favoriteButton, title: "收藏", icon: "star", primary: false)
    favoriteButton.addTarget(self, action: #selector(onFavorite), for: .touchUpInside)

    doneButton.setTitle("完成", for: .normal)
    doneButton.titleLabel?.font = .systemFont(ofSize: 16)
    doneButton.setTitleColor(.secondaryLabel, for: .normal)
    doneButton.isHidden = true
    doneButton.addTarget(self, action: #selector(onDone), for: .touchUpInside)

    setActionsEnabled(false)
    [previewCard, spinner, statusLabel, sendButton, favoriteButton, doneButton].forEach {
      contentStack.addArrangedSubview($0)
    }
  }

  private func configureActionButton(_ button: UIButton, title: String, icon: String, primary: Bool) {
    var config = UIButton.Configuration.filled()
    config.title = title
    config.image = UIImage(systemName: icon)
    config.imagePadding = 10
    config.imagePlacement = .leading
    config.baseForegroundColor = primary ? .white : .label
    config.baseBackgroundColor = primary
      ? UIColor(red: 0.32, green: 0.28, blue: 1.0, alpha: 1.0)
      : .secondarySystemBackground
    config.background.cornerRadius = 14
    config.contentInsets = NSDirectionalEdgeInsets(top: 14, leading: 16, bottom: 14, trailing: 16)
    config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
      var outgoing = incoming
      outgoing.font = .systemFont(ofSize: 16, weight: primary ? .semibold : .medium)
      return outgoing
    }
    button.configuration = config
    button.contentHorizontalAlignment = .leading
    button.heightAnchor.constraint(equalToConstant: 52).isActive = true
  }

  private func setActionsEnabled(_ enabled: Bool) {
    sendButton.isEnabled = enabled
    sendButton.alpha = enabled ? 1.0 : 0.5
    favoriteButton.isEnabled = enabled
    favoriteButton.alpha = enabled ? 1.0 : 0.5
  }

  @discardableResult
  private func writeManifestIfNeeded() -> Bool {
    guard let dir = shareDir, !items.isEmpty else { return false }
    if saved { return true }
    do {
      let manifest = ShareManifest(
        schemaVersion: ShareInboxWriter.schemaVersion,
        id: dir.lastPathComponent,
        createdAt: Int64(Date().timeIntervalSince1970 * 1000),
        items: items,
        sourceAppId: sourceAppId.isEmpty ? nil : sourceAppId,
        sourceAppName: sourceAppName.isEmpty ? nil : sourceAppName,
        action: shareAction
      )
      try ShareInboxWriter.writeManifest(manifest, to: dir)
      saved = true
      return true
    } catch {
      statusLabel.isHidden = false
      statusLabel.text = "保存失败，请重试"
      return false
    }
  }

  @objc private func onSendToConversation() {
    openSelectedAction("forward")
  }

  @objc private func onFavorite() {
    openSelectedAction("favorite")
  }

  private func openSelectedAction(_ action: String) {
    guard !saving, let dir = shareDir, !items.isEmpty else { return }
    shareAction = action
    captureSourceApp()
    guard writeManifestIfNeeded() else { return }
    saving = true
    setActionsEnabled(false)
    statusLabel.isHidden = false
    statusLabel.text = "正在打开女娲伙伴…"

    // 与 Chrome / 飞书扩展一致的顺序：先 openURL，再立刻 completeRequest。
    // 不在扩展里等待 openURL completion 回调，也不延迟关闭，避免系统直接回到来源 App。
    if openHostApp(shareId: dir.lastPathComponent) {
      finishRequest()
    } else {
      showOpenFallback()
    }
  }

  private func showOpenFallback() {
    saving = false
    sendButton.isHidden = true
    favoriteButton.isHidden = true
    doneButton.isHidden = false
    statusLabel.isHidden = false
    statusLabel.text = shareAction == "favorite"
      ? "内容已准备好\n请打开女娲伙伴完成收藏"
      : "内容已准备好\n请打开女娲伙伴完成发送"
  }

  /// 通过 responder chain 找到 UIApplication 后调用现代 openURL:options:completionHandler:。
  /// 只接受 UIApplication 实例，避免误调 responder chain 上其他响应对象导致“看似成功但未切 App”。
  private func openHostApp(shareId: String) -> Bool {
    let encoded = shareId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? shareId
    guard let url = URL(string: "nuwax://share-forward?id=\(encoded)") else { return false }
    let selector = NSSelectorFromString("openURL:options:completionHandler:")
    var responder: UIResponder? = self
    while let current = responder {
      let className = NSStringFromClass(object_getClass(current) ?? type(of: current))
      if current.responds(to: selector) {
        NSLog("[NuwaxShare] responder %@ responds to openURL", className)
        if isApplicationObject(current) {
          if invokeOpenURL(current, selector: selector, url: url) {
            NSLog("[NuwaxShare] opened host via responder %@", className)
            return true
          }
        }
      }
      responder = current.next
    }
    // 兜底：部分系统版本 responder chain 不含 UIApplication，动态取 sharedApplication。
    if let appClass = NSClassFromString("UIApplication"),
       let sharedMethod = class_getClassMethod(appClass, NSSelectorFromString("sharedApplication")) {
      let sharedImp = unsafeBitCast(method_getImplementation(sharedMethod), to: SharedAppIMP.self)
      if let shared = sharedImp(appClass, NSSelectorFromString("sharedApplication"))?.takeUnretainedValue(),
         isApplicationObject(shared),
         invokeOpenURL(shared, selector: selector, url: url) {
        NSLog("[NuwaxShare] opened host via sharedApplication")
        return true
      }
    }
    NSLog("[NuwaxShare] no UIApplication openURL target found")
    return false
  }

  private func isApplicationObject(_ object: AnyObject) -> Bool {
    var cls: AnyClass? = object_getClass(object)
    while let current = cls {
      if NSStringFromClass(current) == "UIApplication" {
        return true
      }
      cls = class_getSuperclass(current)
    }
    return false
  }

  private func invokeOpenURL(_ target: AnyObject, selector: Selector, url: URL) -> Bool {
    guard let cls = object_getClass(target),
          let method = class_getInstanceMethod(cls, selector) else {
      return false
    }
    let implementation = unsafeBitCast(method_getImplementation(method), to: OpenURLIMP.self)
    NSLog("[NuwaxShare] invoke openURL %@", url.absoluteString)
    implementation(target, selector, url, NSDictionary(), nil)
    return true
  }

  @objc private func onCancel() {
    metadataTask?.cancel()
    imageTask?.cancel()
    if !saved {
      ShareInboxWriter.remove(shareDir)
      shareDir = nil
    }
    finishRequest()
  }

  @objc private func onDone() {
    if saved {
      finishRequest()
    } else {
      ShareInboxWriter.remove(shareDir)
      shareDir = nil
      finishRequest()
    }
  }

  private func finishRequest() {
    videoPreviewGenerator?.cancelAllCGImageGeneration()
    videoPreviewGenerator = nil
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
      setActionsEnabled(true)
      statusLabel.isHidden = true
      renderPreview()
    } catch {
      showError("读取分享内容失败")
    }
  }

  private func showError(_ message: String) {
    spinner.stopAnimating()
    previewTitleLabel.text = message
    previewDescLabel.text = "请返回重试"
    previewSourceLabel.text = ""
    statusLabel.text = ""
    sendButton.isHidden = true
    favoriteButton.isHidden = true
    doneButton.isHidden = false
  }

  // MARK: - 分享内容预览

  private func renderPreview() {
    guard let first = items.first else { return }
    let primary = first.kind == "text" && Self.isSharePlaceholder(first.text ?? "")
      ? items.first(where: { $0.kind == "image" || $0.kind == "video" }) ?? first
      : first
    let count = items.count
    let countSuffix = count > 1 ? " · 共 \(count) 项内容" : ""

    let link = items.contains(where: { $0.localPath != nil }) ? nil : items.first(where: { $0.kind == "url" })
    if let link, let rawUrl = link.url, !rawUrl.isEmpty {
      let host = ShareViewController.siteName(of: rawUrl)
      let initialTitle = (link.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let caption = items.first(where: { $0.kind == "text" && !Self.isSharePlaceholder($0.text ?? "") })?.text ?? ""
      let fallbackTitle = initialTitle.isEmpty || Self.isSharePlaceholder(initialTitle)
        ? (caption.isEmpty ? host : caption) : initialTitle
      previewRow.isHidden = false
      previewTitleLabel.text = fallbackTitle
      previewDescLabel.text = rawUrl
      previewSourceLabel.text = host + countSuffix
      setCover(symbol: "link")

      loadLinkPreview(rawUrl) { [weak self] data in
        guard let self, !self.saved else { return }
        DispatchQueue.main.async {
          let title = data.title.isEmpty ? fallbackTitle : data.title
          let site = data.siteName.isEmpty ? host : data.siteName
          self.previewTitleLabel.text = title
          self.previewDescLabel.text = data.desc.isEmpty ? rawUrl : data.desc
          self.previewSourceLabel.text = site + countSuffix
          if !data.imageUrl.isEmpty {
            self.loadPreviewImage(data.imageUrl)
          }
        }
      }
      return
    }

    if primary.kind == "image" {
      previewRow.isHidden = false
      let name = primary.fileName ?? ""
      previewTitleLabel.text = Self.isSharePlaceholder(name) || name.isEmpty ? "图片" : name
      previewDescLabel.text = ShareViewController.formatBytes(primary.size ?? 0)
      previewSourceLabel.text = "图片" + countSuffix
      setCover(symbol: "photo")
      if let rel = primary.localPath, let dir = shareDir {
        let fileURL = dir.appendingPathComponent(rel)
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
          let data = try? Data(contentsOf: fileURL)
          let image = data.flatMap { self?.downsample($0, maxPixelSize: 320) }
          DispatchQueue.main.async {
            if let image { self?.setCover(image: image) }
          }
        }
      }
      return
    }

    if primary.kind == "video" {
      previewCard.isHidden = true
      if let rel = primary.localPath, let dir = shareDir {
        loadVideoPreview(dir.appendingPathComponent(rel))
      }
      return
    }

    if primary.kind == "audio" || primary.kind == "file" {
      previewRow.isHidden = false
      let name = primary.fileName ?? "分享文件"
      previewTitleLabel.text = name
      let sizeText = ShareViewController.formatBytes(primary.size ?? 0)
      let mime = (primary.mime ?? "").isEmpty ? "" : " · \(primary.mime ?? "")"
      previewDescLabel.text = sizeText + mime
      let kindLabel = primary.kind == "audio" ? "音频" : "文件"
      previewSourceLabel.text = kindLabel + countSuffix
      let symbol = primary.kind == "audio" ? "music.note" : "doc.fill"
      setCover(symbol: symbol)
      return
    }

    // 纯文本分享：不展示封面，直接显示文本摘要。
    let text = (primary.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if Self.isSharePlaceholder(text) {
      previewCard.isHidden = true
      return
    }
    previewRow.isHidden = false
    coverView.isHidden = true
    previewTitleLabel.text = "文本内容"
    previewDescLabel.numberOfLines = 5
    previewDescLabel.text = String(text.prefix(400))
    previewSourceLabel.text = "共 \(text.count) 字" + countSuffix
  }

  private static func isSharePlaceholder(_ text: String) -> Bool {
    ["分享", "分享内容", "分享內容", "share"].contains(text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
  }

  private func loadVideoPreview(_ url: URL) {
    let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: 320, height: 320)
    videoPreviewGenerator = generator
    generator.generateCGImagesAsynchronously(forTimes: [NSValue(time: .zero)]) { [weak self] _, frame, _, _, _ in
      DispatchQueue.main.async {
        guard let self, self.videoPreviewGenerator != nil else { return }
        self.videoPreviewGenerator = nil
        guard !self.saved, let frame else { return }
        self.setCover(image: UIImage(cgImage: frame))
        self.coverView.contentMode = .scaleAspectFit
        self.previewTitleLabel.text = "视频"
        self.previewDescLabel.text = nil
        self.previewSourceLabel.text = nil
        self.previewCard.isHidden = false
      }
    }
  }

  private func setCover(symbol: String) {
    coverView.isHidden = false
    coverView.contentMode = .center
    coverView.image = UIImage(systemName: symbol)
    coverView.tintColor = .secondaryLabel
    coverView.backgroundColor = .tertiarySystemFill
  }

  private func setCover(image: UIImage) {
    coverView.isHidden = false
    coverView.contentMode = .scaleAspectFill
    coverView.image = image
    coverView.tintColor = nil
    coverView.backgroundColor = .tertiarySystemFill
  }

  private func loadPreviewImage(_ urlString: String) {
    guard let url = URL(string: urlString) else { return }
    imageTask?.cancel()
    var request = URLRequest(url: url, cachePolicy: .returnCacheDataElseLoad, timeoutInterval: 5)
    request.setValue("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1", forHTTPHeaderField: "User-Agent")
    imageTask = URLSession.shared.dataTask(with: request) { [weak self] data, _, _ in
      guard let data, let image = self?.downsample(data, maxPixelSize: 320) else { return }
      DispatchQueue.main.async {
        guard let self, !self.saved else { return }
        self.setCover(image: image)
      }
    }
    imageTask?.resume()
  }

  private func loadLinkPreview(_ urlString: String, completion: @escaping (LinkPreviewData) -> Void) {
    guard let url = URL(string: urlString) else {
      completion(LinkPreviewData())
      return
    }
    metadataTask?.cancel()
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 4)
    request.setValue("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1", forHTTPHeaderField: "User-Agent")
    request.setValue("text/html,application/xhtml+xml", forHTTPHeaderField: "Accept")
    metadataTask = URLSession.shared.dataTask(with: request) { data, response, error in
      guard error == nil, let data, data.count <= 1_500_000 else {
        completion(LinkPreviewData())
        return
      }
      let html = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1) ?? ""
      let preview = ShareViewController.parseLinkPreview(html: html, baseUrl: url)
      completion(preview)
    }
    metadataTask?.resume()
  }

  private static func parseLinkPreview(html: String, baseUrl: URL) -> LinkPreviewData {
    var data = LinkPreviewData()
    let titleTag = firstMatch(in: html, pattern: "<title[^>]*>([\\s\\S]*?)</title>")
    data.title = decodeHtml(firstMatch(in: html, pattern: "<meta\\b[^>]*>", metaKeys: ["og:title", "twitter:title"]))
    if data.title.isEmpty { data.title = decodeHtml(titleTag).trimmingCharacters(in: .whitespacesAndNewlines) }
    data.desc = decodeHtml(firstMatch(in: html, pattern: "<meta\\b[^>]*>", metaKeys: ["og:description", "twitter:description", "description"]))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    data.siteName = decodeHtml(firstMatch(in: html, pattern: "<meta\\b[^>]*>", metaKeys: ["og:site_name"]))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    var image = decodeHtml(firstMatch(in: html, pattern: "<meta\\b[^>]*>", metaKeys: ["og:image", "og:image:url", "twitter:image"]))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    if !image.isEmpty {
      if let resolved = URL(string: image, relativeTo: baseUrl)?.absoluteURL {
        image = resolved.absoluteString
      }
    }
    data.imageUrl = image
    return data
  }

  private static func firstMatch(in html: String, pattern: String) -> String {
    guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return "" }
    let ns = html as NSString
    let range = NSRange(location: 0, length: ns.length)
    guard let match = regex.firstMatch(in: html, options: [], range: range), match.numberOfRanges > 1 else { return "" }
    return ns.substring(with: match.range(at: 1))
  }

  private static func firstMatch(in html: String, pattern: String, metaKeys: [String]) -> String {
    guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return "" }
    let ns = html as NSString
    let range = NSRange(location: 0, length: ns.length)
    let matches = regex.matches(in: html, options: [], range: range)
    for result in matches {
      let tag = ns.substring(with: result.range)
      let attrs = metaAttributes(tag)
      let key = (attrs["property"] ?? attrs["name"] ?? attrs["itemprop"] ?? "").lowercased()
      if metaKeys.contains(key), let content = attrs["content"], !content.isEmpty {
        return content
      }
    }
    return ""
  }

  private static func metaAttributes(_ tag: String) -> [String: String] {
    var result: [String: String] = [:]
    guard let regex = try? NSRegularExpression(pattern: "([a-zA-Z:_-]+)\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')", options: []) else {
      return result
    }
    let ns = tag as NSString
    let matches = regex.matches(in: tag, options: [], range: NSRange(location: 0, length: ns.length))
    for match in matches {
      let key = ns.substring(with: match.range(at: 1)).lowercased()
      let valueRange = match.range(at: 2).location != NSNotFound ? match.range(at: 2) : match.range(at: 3)
      if valueRange.location != NSNotFound {
        result[key] = ns.substring(with: valueRange)
      }
    }
    return result
  }

  private static func decodeHtml(_ text: String) -> String {
    guard !text.isEmpty else { return "" }
    var value = text
    let replacements: [(String, String)] = [
      ("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&apos;", "'"), ("&nbsp;", " ")
    ]
    for (from, to) in replacements {
      value = value.replacingOccurrences(of: from, with: to, options: .caseInsensitive)
    }
    return value
  }

  private static func siteName(of urlString: String) -> String {
    guard let host = URL(string: urlString)?.host?.lowercased(), !host.isEmpty else { return "" }
    return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
  }

  private static func formatBytes(_ bytes: Int64) -> String {
    if bytes <= 0 { return "" }
    if bytes < 1024 { return "\(bytes) B" }
    if bytes < 1024 * 1024 { return String(format: "%.1f KB", Double(bytes) / 1024.0) }
    return String(format: "%.1f MB", Double(bytes) / 1024.0 / 1024.0)
  }

  private func downsample(_ data: Data, maxPixelSize: Int) -> UIImage? {
    let source = CGImageSourceCreateWithData(data as CFData, nil)
    guard let source else { return UIImage(data: data) }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixelSize
    ]
    guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
      return UIImage(data: data)
    }
    return UIImage(cgImage: cgImage)
  }

  // MARK: - 内容解析

  private static func firstHttpUrl(in text: String) -> String {
    guard let regex = try? NSRegularExpression(pattern: "https?://[^\\s<>\"']+", options: []) else {
      return ""
    }
    let ns = text as NSString
    let range = NSRange(location: 0, length: ns.length)
    guard let match = regex.firstMatch(in: text, options: [], range: range) else { return "" }
    return ns.substring(with: match.range).trimmingCharacters(in: CharacterSet(charactersIn: "，。；！、）】》"))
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
