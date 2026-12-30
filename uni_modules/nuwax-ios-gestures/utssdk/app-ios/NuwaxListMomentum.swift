import UIKit

public final class NuwaxListMomentum {
    private static var windowKey: UInt8 = 0

    // 只绑定当前列表的滚动容器。下拉预热页与前台页可能同时存在。
    public static func updateChat(_ body: UIView?, _ list: UIView?, _ before: NSNumber, _ after: NSNumber,
                                  _ locked: Bool, _ target: NSNumber) {
        guard let body, let list else { return }
        var parent = list.superview
        while let node = parent, node !== body, !(node is UIScrollView) {
            parent = node.superview
        }
        guard let scroll = (parent as? UIScrollView) ?? (body as? UIScrollView),
              list.isDescendant(of: scroll) else { return }
        let state: ChatScrollWindow
        if let current = objc_getAssociatedObject(scroll, &windowKey) as? ChatScrollWindow {
            state = current
        } else {
            // 常规滑动沿用系统列表的自然减速。快速连甩只限制初速度，不能缩短缓动尾段。
            scroll.decelerationRate = .normal
            // 触顶翻页使用自己的位置补偿，不再叠加橡皮筋回弹。
            scroll.bounces = false
            state = ChatScrollWindow(scroll)
            objc_setAssociatedObject(scroll, &windowKey, state, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        }
        state.update(scroll, list, CGFloat(before.doubleValue), CGFloat(after.doubleValue),
                     locked, CGFloat(target.doubleValue))
    }

    public static func preserveChatPosition(_ body: UIView?, _ content: UIView?) {
        guard let body, let content, content.window != nil else { return }
        var node = content.superview
        while let current = node {
            if let scroll = current as? UIScrollView,
               let state = objc_getAssociatedObject(scroll, &windowKey) as? ChatScrollWindow {
                state.remember(scroll, content)
                return
            }
            if current === body { return }
            node = current.superview
        }
    }

    public static func stop(_ view: UIView?) {
        let stopDeceleration = {
            guard let view,
                  let scroll = (view as? UIScrollView) ?? view.subviews.first(where: { $0 is UIScrollView }) as? UIScrollView else { return }
            (objc_getAssociatedObject(scroll, &windowKey) as? ChatScrollWindow)?.cancelCoasting()
            guard scroll.isDecelerating else { return }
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

/// 手势期间限制滚出挂载范围。翻页期间只保护指定正文，其他定位由页面处理。
private final class ChatScrollWindow: NSObject {
    private weak var list: UIView?
    private var leading: CGFloat = 0
    private var trailing: CGFloat = 0
    private var observation: NSKeyValueObservation?
    private var adjusting = false
    private var resizing: NSKeyValueObservation?
    private var locked = false
    private var target: CGFloat = 0
    private var pending: CGFloat?
    private weak var reading: UIView?
    private var originalY: CGFloat = 0
    private var screenY: CGFloat = 0
    private weak var previousFrame: UIView?

    // 数据已经到达，旧页的消息仍在屏内。只在这次前插的布局与定位分帧提交时
    // 保留滚动区上一帧，不遮挡标题和输入栏，不持久化，也不延长手势锁。
    private func holdViewport(_ view: UIScrollView) {
        guard locked, previousFrame == nil, view.window != nil, let parent = view.superview, !view.bounds.isEmpty,
              let frame = view.snapshotView(afterScreenUpdates: true) else { return }
        frame.frame = view.frame
        frame.isUserInteractionEnabled = false
        frame.accessibilityElementsHidden = true
        parent.insertSubview(frame, aboveSubview: view)
        previousFrame = frame
        // 正常路径由页面确认定位稳定后移除。超时只防页面退场丢失解锁通知。
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak frame] in
            frame?.removeFromSuperview()
        }
    }

    deinit {
        previousFrame?.removeFromSuperview()
    }

    func remember(_ view: UIScrollView, _ content: UIView) {
        guard let list, content.isDescendant(of: list), view.bounds.height > 0 else { return }
        let rect = content.convert(content.bounds, to: view)
        guard rect.height > 0, rect.intersects(view.bounds) else { return }
        holdViewport(view)
        reading = content
        originalY = rect.minY
        screenY = rect.minY - view.contentOffset.y
    }

    private func restoreReading(_ view: UIScrollView) -> Bool {
        guard locked, !adjusting, let row = reading, let list, row.isDescendant(of: list),
              view.window != nil, row.bounds.height > 0, list.isDescendant(of: view) else { return false }
        let top = row.convert(row.bounds, to: view).minY
        let y = top - screenY
        // 旧页仍在时不能抢先移动。内容高尚未更新则等下一轮布局。
        guard top > originalY + 1, y.isFinite, y >= 0, y + view.bounds.height <= view.contentSize.height + 1 else { return false }
        if abs(view.contentOffset.y - y) >= 1 {
            adjusting = true
            defer { adjusting = false }
            view.contentOffset = CGPoint(x: view.contentOffset.x, y: y)
        }
        return true
    }

    func update(_ view: UIScrollView, _ list: UIView, _ before: CGFloat, _ after: CGFloat,
                _ holding: Bool, _ position: CGFloat) {
        self.list = list
        leading = before
        trailing = after
        // 顶部蒙层只挡下一次触摸，已经开始的惯性仍可能覆盖程序化前插。
        let starting = holding && !locked
        if starting {
            if view.isDragging {
                view.panGestureRecognizer.isEnabled = false
                view.panGestureRecognizer.isEnabled = true
            }
            NuwaxListMomentum.stop(view)
        }
        locked = holding
        // 正文节点可能在异步 remember 到达前就被换掉。先固定已停下的滚动区，
        // 不依赖某条消息是否复用，也不在请求结束后额外等待。
        if starting { holdViewport(view) }
        if !holding {
            previousFrame?.removeFromSuperview()
            previousFrame = nil
            reading = nil
            pending = nil
        } else if position != target && position > 0 {
            pending = position
        }
        target = position
        alignPrepend(view)
    }

    // scroll-top 和 contentSize 可以先后到达。仅当新窗口已就绪、屏幕还落在整段占位时
    // 补一次定位；正文已可见时只由原有锚点修正实测差值。
    private func alignPrepend(_ view: UIScrollView) {
        if restoreReading(view) {
            pending = nil
            return
        }
        guard locked, !adjusting, let y = pending, let list, view.window != nil,
              list.isDescendant(of: view), view.bounds.height > 0, leading > 0,
              view.contentSize.height >= y + view.bounds.height else { return }
        let frame = list.convert(list.bounds, to: view)
        let start = frame.minY + leading
        guard y >= start, y < frame.maxY - trailing else { return }
        pending = nil
        guard view.contentOffset.y + view.bounds.height <= start else { return }
        adjusting = true
        defer { adjusting = false }
        view.contentOffset = CGPoint(x: view.contentOffset.x, y: y)
    }

    private weak var scroll: UIScrollView?
    private var link: CADisplayLink?
    private var velocity: CGFloat = 0
    private var lastFrame: CFTimeInterval = 0
    private var lastY: CGFloat = 0
    // UIKit 的衰减率按毫秒计，积分得到这帧的位移，保持不同刷新率下的滑行距离一致。
    private static let decay = -1000 * log(UIScrollView.DecelerationRate.normal.rawValue)

    func cancelCoasting() {
        link?.invalidate()
        link = nil
    }

    // 快速连甩时系统会叠加速度，单次位移可能跨过全部已挂载行。只接管超速的松手滑行。
    @objc private func onPan(_ gesture: UIPanGestureRecognizer) {
        cancelCoasting()
        guard gesture.state == .ended, !locked, let view = scroll, view.bounds.height > 0 else { return }
        let speed = -gesture.velocity(in: view).y
        let limit = view.bounds.height * 6
        guard abs(speed) > limit else { return }
        DispatchQueue.main.async { [weak self, weak view] in
            guard let self, let view, !self.locked, view.isDecelerating, !view.isTracking,
                  view.window != nil, view.isScrollEnabled else { return }
            NuwaxListMomentum.stop(view)
            self.lastY = view.contentOffset.y
            self.lastFrame = CACurrentMediaTime()
            self.velocity = min(limit, max(-limit, speed))
            let display = CADisplayLink(target: self, selector: #selector(self.advance(_:)))
            self.link = display
            display.add(to: .main, forMode: .common)
        }
    }

    // 惯性只走已显示的消息区。补行尚未完成时不补算积压的位移，避免跨帧追赶。
    @objc private func advance(_ display: CADisplayLink) {
        guard !locked, let view = scroll, let list, view.window != nil,
              !view.isTracking, !view.isDragging, !view.isDecelerating, view.isScrollEnabled,
              list.isDescendant(of: view), abs(view.contentOffset.y - lastY) < 1,
              abs(velocity) > 12 else { cancelCoasting(); return }
        let now = display.targetTimestamp
        let dt = CGFloat(max(0, min(1.0 / 40, now - lastFrame)))
        lastFrame = now
        let frame = list.convert(list.bounds, to: view)
        let start = leading > 0 ? frame.minY + leading : -view.adjustedContentInset.top
        let end = (trailing > 0 ? frame.maxY - trailing : view.contentSize.height + view.adjustedContentInset.bottom) - view.bounds.height
        let remaining = exp(-Self.decay * dt)
        let proposed = lastY + velocity * (1 - remaining) / Self.decay
        let y = velocity < 0 ? max(start, proposed) : min(end, proposed)
        velocity *= remaining
        if (y - lastY) * velocity <= 0 {
            if velocity < 0 ? leading == 0 : trailing == 0 { cancelCoasting() }
            return
        }
        view.contentOffset = CGPoint(x: view.contentOffset.x, y: y)
        lastY = view.contentOffset.y
    }

    init(_ scroll: UIScrollView) {
        self.scroll = scroll
        super.init()
        scroll.panGestureRecognizer.addTarget(self, action: #selector(onPan(_:)))
        resizing = scroll.observe(\.contentSize) { [weak self] view, _ in
            self?.alignPrepend(view)
        }
        observation = scroll.observe(\.contentOffset, options: [.old]) { [weak self] view, change in
            guard let self, !self.adjusting else { return }
            if self.locked {
                // 排版完成后若迟到的 scroll-top 又写入预估位置，同帧恢复实测坐标。
                if abs(view.contentOffset.y - self.target) < 1 { _ = self.restoreReading(view) }
                return
            }
            guard let previous = change.oldValue,
                  view.isDragging || view.isDecelerating, let list = self.list,
                  view.window != nil, list.isDescendant(of: view) else { return }
            let current = view.contentOffset
            let up = current.y < previous.y
            guard (up ? self.leading : self.trailing) > 0 else { return }
            let frame = list.convert(list.bounds, to: view)
            let start = frame.minY + self.leading
            let end = frame.maxY - self.trailing - view.bounds.height
            guard start.isFinite, end.isFinite, start <= end else { return }
            // 已在区间外说明正在换窗或定位。不能把用户拉回旧窗口。
            let margin = min((end - start) * 0.25, view.bounds.height * 0.35)
            let edge = up ? min(previous.y, start + margin) : max(previous.y, end - margin)
            guard up ? (previous.y >= start && current.y < edge)
                     : (previous.y <= end && current.y > edge) else { return }
            self.adjusting = true
            defer { self.adjusting = false }
            NuwaxListMomentum.stop(view)
            view.contentOffset = CGPoint(x: current.x, y: edge)
        }
    }
}
