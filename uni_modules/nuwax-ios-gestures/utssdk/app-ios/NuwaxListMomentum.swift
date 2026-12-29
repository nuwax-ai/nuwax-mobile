import UIKit

public final class NuwaxListMomentum {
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
