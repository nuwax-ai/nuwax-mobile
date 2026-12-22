import AVFoundation
import UIKit

public final class VideoCoverBridge: NSObject {
  private static let queue = DispatchQueue(label: "com.nuwax.video-cover", qos: .utility)
  private static let queueLock = NSLock()
  private static var queued = 0
  private static var documents: URL {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
  }
  private static var directory: URL {
    documents.appendingPathComponent("nuwax-video-cover", isDirectory: true)
  }
  private static func sourceURL(_ source: String) -> URL? {
    let prefix = "unifile://usr/"
    if source.hasPrefix(prefix) {
      let relative = String(source.dropFirst(prefix.count))
      guard !relative.isEmpty, !relative.split(separator: "/").contains("..") else { return nil }
      return documents.appendingPathComponent(relative)
    }
    if source.hasPrefix("http://") || source.hasPrefix("https://") || source.hasPrefix("file://") {
      return URL(string: source)
    }
    return URL(fileURLWithPath: source)
  }

  public static func extract(_ source: String, _ metadataOnly: Bool, _ callback: @escaping (String, NSNumber) -> Void) {
    queueLock.lock()
    guard queued < 5 else { queueLock.unlock(); callback("", 0); return }
    queued += 1
    queueLock.unlock()
    queue.async {
      defer { queueLock.lock(); queued -= 1; queueLock.unlock() }
      var output = ""
      var seconds = 0.0
      let url = sourceURL(source)
      if let url = url {
        let asset = AVURLAsset(url: url)
        let ready = DispatchSemaphore(value: 0)
        asset.loadValuesAsynchronously(forKeys: ["duration"]) { ready.signal() }
        let deadline = DispatchTime.now() + 10 // 给上层 12 秒超时留出回调时间
        if !metadataOnly {
          let generator = AVAssetImageGenerator(asset: asset)
          generator.appliesPreferredTrackTransform = true
          generator.maximumSize = CGSize(width: 320, height: 320)
          do {
            let done = DispatchSemaphore(value: 0)
            let lock = NSLock()
            var frame: CGImage?
            // 某些 HEVC 的编辑列表使零时刻不可取。共用截止时间，避免并行保留两张解码帧。
            for time in [CMTime.zero, CMTime(value: 1, timescale: 4)] {
              if time != .zero { generator.requestedTimeToleranceBefore = .zero }
              generator.generateCGImagesAsynchronously(forTimes: [NSValue(time: time)]) { _, image, _, _, _ in
                lock.lock()
                frame = image
                lock.unlock()
                done.signal()
              }
              if done.wait(timeout: deadline) == .timedOut {
                generator.cancelAllCGImageGeneration()
                break
              }
              lock.lock()
              let found = frame != nil
              lock.unlock()
              if found { break }
            }
            lock.lock()
            let image = frame
            lock.unlock()
            if let image = image, let data = UIImage(cgImage: image).jpegData(compressionQuality: 0.78) {
              try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
              let target = directory.appendingPathComponent(UUID().uuidString + ".jpg")
              try data.write(to: target, options: .atomic)
              output = "unifile://usr/nuwax-video-cover/" + target.lastPathComponent
            }
          } catch { }
        }
        if ready.wait(timeout: deadline) == .success, asset.statusOfValue(forKey: "duration", error: nil) == .loaded {
          let value = CMTimeGetSeconds(asset.duration)
          if value.isFinite && value > 0 { seconds = value }
        } else { asset.cancelLoading() }
      }
      let result = output
      let duration = NSNumber(value: seconds)
      DispatchQueue.main.async { callback(result, duration) }
    }
  }

  public static func remove(_ path: String) {
    guard let url = sourceURL(path), url.isFileURL,
          url.deletingLastPathComponent().standardizedFileURL == directory.standardizedFileURL else { return }
    try? FileManager.default.removeItem(at: url)
  }
}
