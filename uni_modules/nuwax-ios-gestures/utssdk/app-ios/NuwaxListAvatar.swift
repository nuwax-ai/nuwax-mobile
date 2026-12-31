import UIKit
import ImageIO

/// Only the local, immutable thumbnail files selected by the conversation list are eligible.
public final class NuwaxListAvatar: NSObject {
    private static let shared = NuwaxListAvatar()
    private let decoded = NSCache<NSString, UIImage>()
    private let queue = OperationQueue()
    private var waiting = [String: [(UIImage?, String) -> Void]]()
    private var epoch = 0
    private var scope = ""

    private override init() {
        super.init()
        decoded.totalCostLimit = 8 * 1024 * 1024
        decoded.countLimit = 96
        queue.maxConcurrentOperationCount = 2
        queue.qualityOfService = .userInitiated
        for name in [UIApplication.didReceiveMemoryWarningNotification, UIApplication.didEnterBackgroundNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(trim), name: name, object: nil)
        }
    }

    @objc private func trim() {
        decoded.removeAllObjects()
        epoch += 1
    }

    public static func makeView() -> UIView {
        let view = UIImageView()
        view.contentMode = .scaleAspectFill
        view.clipsToBounds = true
        return view
    }

    public static func load(_ view: UIView, _ file: String, _ session: String, _ done: @escaping (String) -> Void) {
        guard let target = view as? UIImageView, file.hasPrefix("nuwax-cache-v1-"),
              file == (file as NSString).lastPathComponent,
              let base = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            done("fallback")
            return
        }
        let url = base.appendingPathComponent("nuwax-media").appendingPathComponent(file)
        shared.resolve(url, session) { [weak target] image, result in
            if let image { target?.image = image }
            done(result)
        }
    }

    // Cache and fan-out run on the main thread. Only ImageIO touches the worker queue.
    private func resolve(_ url: URL, _ session: String, _ done: @escaping (UIImage?, String) -> Void) {
        if scope != session {
            trim()
            scope = session
        }
        let name = url.lastPathComponent
        if let image = decoded.object(forKey: name as NSString) {
            done(image, "hit")
            return
        }
        let generation = epoch
        let key = "\(generation)/\(name)"
        if waiting[key] != nil {
            waiting[key]?.append(done)
            return
        }
        waiting[key] = [done]
        queue.addOperation {
            let image = autoreleasepool { Self.thumbnail(url) }
            DispatchQueue.main.async {
                let callbacks = self.waiting.removeValue(forKey: key) ?? []
                if generation == self.epoch, let image, let bitmap = image.cgImage {
                    self.decoded.setObject(image, forKey: name as NSString, cost: bitmap.bytesPerRow * bitmap.height)
                }
                for (i, callback) in callbacks.enumerated() {
                    callback(image, image == nil ? "fallback" : (i == 0 ? "decode" : "joined"))
                }
            }
        }
    }

    private static func thumbnail(_ url: URL) -> UIImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              CGImageSourceGetCount(source) == 1 else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: 144
        ]
        guard let bitmap = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: bitmap)
    }
}
