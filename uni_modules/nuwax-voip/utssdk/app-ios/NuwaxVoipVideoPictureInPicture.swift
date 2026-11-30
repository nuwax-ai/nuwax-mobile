import AVKit
import UIKit
#if canImport(LiveKit)
import LiveKit
#else
import LiveKitClient
#endif

@MainActor
final class NuwaxVoipVideoPictureInPicture: NSObject, @preconcurrency AVPictureInPictureControllerDelegate, TrackDelegate {
    private var controller: AVPictureInPictureController?
    private var renderer: VideoView?
    private weak var sourceView: UIView?

    func update(source: UIView?, track: VideoTrack?) {
        guard let track else { stop(); return }
        if UIApplication.shared.applicationState == .active, controller?.isPictureInPictureActive != true {
            guard let source, source.window != nil else { stop(); return }
            if sourceView !== source, AVPictureInPictureController.isPictureInPictureSupported() {
                prepare(source: source, dimensions: track.dimensions)
            }
        }
        guard let renderer else { return }
        if renderer.track !== track {
            renderer.track?.remove(delegate: self)
            renderer.track = track
            track.add(delegate: self)
        }
        updatePreferredSize(dimensions: track.dimensions)
    }

    private func prepare(source: UIView, dimensions: Dimensions?) {
        stop()
        let content = AVPictureInPictureVideoCallViewController()
        content.preferredContentSize = preferredSize(dimensions: dimensions, source: source)
        content.view.frame.size = content.preferredContentSize
        content.view.backgroundColor = .black

        let video = VideoView(frame: content.view.bounds)
        video.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        video.renderMode = .sampleBuffer
        video.layoutMode = .fit
        content.view.addSubview(video)

        let pip = AVPictureInPictureController(contentSource: .init(
            activeVideoCallSourceView: source, contentViewController: content
        ))
        pip.delegate = self
        pip.canStartPictureInPictureAutomaticallyFromInline = true
        sourceView = source
        renderer = video
        controller = pip
    }

    private func preferredSize(dimensions: Dimensions?, source: UIView) -> CGSize {
        let referenceSize: CGSize
        if let dimensions, dimensions.width > 0, dimensions.height > 0 {
            // LiveKit reports the displayed dimensions after applying frame rotation.
            referenceSize = CGSize(width: CGFloat(dimensions.width), height: CGFloat(dimensions.height))
        } else if !source.bounds.isEmpty {
            referenceSize = source.bounds.size
        } else if let window = source.window, !window.bounds.isEmpty {
            referenceSize = window.bounds.size
        } else {
            referenceSize = CGSize(width: 3, height: 4)
        }

        // Normalize the size so a change in stream resolution alone doesn't resize the window.
        let scale = 320 / max(referenceSize.width, referenceSize.height)
        return CGSize(width: max(1, (referenceSize.width * scale).rounded()),
                      height: max(1, (referenceSize.height * scale).rounded()))
    }

    private func updatePreferredSize(dimensions: Dimensions?) {
        guard let dimensions, dimensions.width > 0, dimensions.height > 0,
              let sourceView, let content = controller?.contentSource?.activeVideoCallContentViewController else { return }
        let size = preferredSize(dimensions: dimensions, source: sourceView)
        if content.preferredContentSize != size { content.preferredContentSize = size }
    }

    nonisolated func track(_ track: VideoTrack, didUpdateDimensions dimensions: Dimensions?) {
        Task { @MainActor [weak self] in
            guard let self, self.renderer?.track === track else { return }
            self.updatePreferredSize(dimensions: track.dimensions)
        }
    }

    func returnedToForeground() {
        if controller?.isPictureInPictureActive == true { controller?.stopPictureInPicture() }
    }

    func stop() {
        controller?.canStartPictureInPictureAutomaticallyFromInline = false
        if controller?.isPictureInPictureActive == true { controller?.stopPictureInPicture() }
        controller?.contentSource = nil
        controller = nil
        renderer?.track?.remove(delegate: self)
        renderer?.track = nil
        renderer = nil
        sourceView = nil
    }

    func pictureInPictureControllerDidStartPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
        // The foreground callback can arrive before the system finishes the start animation.
        if UIApplication.shared.applicationState == .active { returnedToForeground() }
    }

    func pictureInPictureController(_ pictureInPictureController: AVPictureInPictureController,
                                    failedToStartPictureInPictureWithError error: Error) {
        #if DEBUG
        let failure = error as NSError
        NSLog("[NuwaxVoipVideoPiP] start failed domain=%@ code=%ld", failure.domain, failure.code)
        #endif
    }

    func pictureInPictureController(_ pictureInPictureController: AVPictureInPictureController,
                                    restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler: @escaping (Bool) -> Void) {
        completionHandler(sourceView?.window != nil)
    }
}
