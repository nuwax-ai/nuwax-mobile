import Foundation
import ImageIO

public final class CameraPhoto: NSObject {
    private static let maxEdge = 2560

    public static func normalize(_ path: String, _ done: @escaping (String) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            let output = correctedPhoto(path)
            DispatchQueue.main.async { done(output) }
        }
    }

    private static func correctedPhoto(_ path: String) -> String {
        let input = path.hasPrefix("file://") ? URL(string: path) : URL(fileURLWithPath: path)
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let input, let source = CGImageSourceCreateWithURL(input as CFURL, options),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, options) as? [String: Any] else { return path }
        let orientation = properties[kCGImagePropertyOrientation as String] as? Int ?? 1
        let width = properties[kCGImagePropertyPixelWidth as String] as? Int ?? 0
        let height = properties[kCGImagePropertyPixelHeight as String] as? Int ?? 0
        guard (2...8).contains(orientation) || max(width, height) > maxEdge else { return path }

        let decoding = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxEdge
        ] as CFDictionary
        guard let corrected = CGImageSourceCreateThumbnailAtIndex(source, 0, decoding) else { return path }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("nuwax-camera-\(UUID().uuidString).jpg")
        guard let encoder = CGImageDestinationCreateWithURL(file as CFURL, "public.jpeg" as CFString, 1, nil) else { return path }
        CGImageDestinationAddImage(encoder, corrected, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
        guard CGImageDestinationFinalize(encoder) else {
            try? FileManager.default.removeItem(at: file)
            return path
        }
        return file.absoluteString
    }
}
