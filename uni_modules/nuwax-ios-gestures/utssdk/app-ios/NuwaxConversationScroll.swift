import UIKit

/// 只调整消息列表高速甩动的惯性。保留系统手势、delegate、拖动距离及回弹。
public final class NuwaxConversationScroll: NSObject {
    private static let observer = NuwaxConversationScroll()

    public static func attach(_ view: UIView?) {
        guard let view, let scroll = (view as? UIScrollView) ??
            (view.subviews.first { $0 is UIScrollView } as? UIScrollView),
            scroll.decelerationRate == .normal else { return }
        let pan = scroll.panGestureRecognizer
        let action = #selector(track(_:))
        pan.removeTarget(observer, action: action)
        pan.addTarget(observer, action: action)
    }

    @objc private func track(_ pan: UIPanGestureRecognizer) {
        guard let scroll = pan.view as? UIScrollView, scroll.panGestureRecognizer === pan else { return }
        let height = scroll.bounds.height
        guard height > 0 else { return }
        let speed = abs(pan.velocity(in: scroll).y)
        // 常速保持系统默认值。约 8 屏/秒以上渐进减速，避免极短甩动一次跨过多次换窗。
        let rate = max(0.97,
                       min(UIScrollView.DecelerationRate.normal.rawValue, 1 - speed / (4000 * height)))
        let next = UIScrollView.DecelerationRate(rawValue: rate)
        if scroll.decelerationRate != next { scroll.decelerationRate = next }
    }
}
