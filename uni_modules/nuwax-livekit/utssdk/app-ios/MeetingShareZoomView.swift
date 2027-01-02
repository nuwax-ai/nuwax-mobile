import UIKit
import LiveKitClient

final class MeetingShareZoomView: UIView, UIGestureRecognizerDelegate {
  private let videoView: VideoView
  // LiveKit 按 VideoView 的 frame 布局视频，变换外层以保留它的原始布局尺寸。
  private let contentView = UIView()
  private var zoom: CGFloat = 1
  private var offset: CGPoint = .zero

  init(videoView: VideoView) {
    self.videoView = videoView
    super.init(frame: .zero)
    backgroundColor = .black
    clipsToBounds = true
    addSubview(contentView)
    contentView.addSubview(videoView)

    addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(pinch(_:))))
    let drag = UIPanGestureRecognizer(target: self, action: #selector(pan(_:)))
    drag.maximumNumberOfTouches = 1
    drag.delegate = self
    addGestureRecognizer(drag)
  }

  required init?(coder: NSCoder) { return nil }

  override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    // UIView 也会询问双指缩放能否开始，原始比例下只限制单指拖动。
    guard gestureRecognizer is UIPanGestureRecognizer else {
      return super.gestureRecognizerShouldBegin(gestureRecognizer)
    }
    return zoom > 1
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                         shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    return other.view === self && other is UIPinchGestureRecognizer
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    contentView.bounds = CGRect(origin: .zero, size: bounds.size)
    videoView.frame = contentView.bounds
    applyZoom(offset)
  }

  @objc private func pinch(_ gesture: UIPinchGestureRecognizer) {
    guard gesture.state == .began || gesture.state == .changed else { return }
    let nextZoom = min(max(zoom * gesture.scale, 1), 4)
    let ratio = nextZoom / zoom
    let focus = gesture.location(in: self)
    let x = focus.x - bounds.midX
    let y = focus.y - bounds.midY
    zoom = nextZoom
    applyZoom(CGPoint(x: x + (offset.x - x) * ratio, y: y + (offset.y - y) * ratio))
    gesture.scale = 1
  }

  @objc private func pan(_ gesture: UIPanGestureRecognizer) {
    guard zoom > 1, gesture.state == .began || gesture.state == .changed else { return }
    let delta = gesture.translation(in: self)
    applyZoom(CGPoint(x: offset.x + delta.x, y: offset.y + delta.y))
    gesture.setTranslation(.zero, in: self)
  }

  private func applyZoom(_ proposed: CGPoint) {
    var fittedSize = bounds.size
    if videoView.layoutMode == .fit, let track = videoView.track {
      let aspect = track.aspectRatio
      if aspect.isFinite && aspect > 0 {
        fittedSize.width = min(bounds.width, bounds.height * aspect)
        fittedSize.height = min(bounds.height, bounds.width / aspect)
      }
    }
    let maxX = max(0, (fittedSize.width * zoom - bounds.width) / 2)
    let maxY = max(0, (fittedSize.height * zoom - bounds.height) / 2)
    offset = CGPoint(x: min(max(proposed.x, -maxX), maxX), y: min(max(proposed.y, -maxY), maxY))
    contentView.center = CGPoint(x: bounds.midX + offset.x, y: bounds.midY + offset.y)
    contentView.transform = CGAffineTransform(scaleX: zoom, y: zoom)
  }
}
