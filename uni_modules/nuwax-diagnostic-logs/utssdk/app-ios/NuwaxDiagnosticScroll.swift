import UIKit

/// Only inspect the requested list. Never change a recognizer or retain a view.
public final class NuwaxDiagnosticScroll {
    public static func snapshot(_ view: UIView?) -> String {
        guard Thread.isMainThread else { return "thread" }
        guard let view else { return "missing" }
        guard let scroll = (view as? UIScrollView) ?? (view.subviews.first { $0 is UIScrollView } as? UIScrollView)
        else { return "missing" }
        guard scroll.window != nil else { return "detached" }
        let pan = scroll.panGestureRecognizer
        let inset = scroll.adjustedContentInset
        let offset = scroll.contentOffset.y + inset.top
        let range = scroll.contentSize.height + inset.top + inset.bottom - scroll.bounds.height
        guard offset.isFinite, range.isFinite, abs(offset) < 1e9, abs(range) < 1e9 else { return "invalid" }
        return "\(scroll.isScrollEnabled ? 1 : 0)_\(pan.isEnabled ? 1 : 0)_\(pan.state.rawValue)_\(Int(offset.rounded()))_\(Int(max(0, range).rounded()))"
    }
}
