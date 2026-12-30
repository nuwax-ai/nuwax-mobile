import UIKit

public final class NuwaxListMomentum {
    // 连续甩动会越过多页已经渲染的消息。只调整聊天详情松手后的惯性，
    // 手指拖动和程序化定位仍由原滚动视图处理。
    public static func configureChat(_ view: UIView?) {
        guard let view,
              let scroll = (view as? UIScrollView) ?? view.subviews.first(where: { $0 is UIScrollView }) as? UIScrollView
        else { return }
        scroll.decelerationRate = .fast
    }

    public static func stop(_ view: UIView?) {
        let stopDeceleration = {
            guard let view,
                  let scroll = (view as? UIScrollView) ?? view.subviews.first(where: { $0 is UIScrollView }) as? UIScrollView,
                  scroll.isDecelerating else { return }
            if #available(iOS 17.4, *) {
                scroll.stopScrollingAndZooming()
            } else {
                scroll.setContentOffset(scroll.contentOffset, animated: false)
            }
        }
        if Thread.isMainThread {
            stopDeceleration()
        } else {
            DispatchQueue.main.async(execute: stopDeceleration)
        }
    }
}
