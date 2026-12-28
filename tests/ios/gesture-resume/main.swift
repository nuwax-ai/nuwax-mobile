import UIKit

class UniScrollerComponentView: UIScrollView {}
class UniViewComponent: NSObject {}
let scene = UIWindowScene()
let window = UIWindow()
let center = NotificationCenter.default
scene.windows = [window]
let root = window.rootViewController!.viewIfLoaded!
// 只有滚动组件自己的 pan 可以操作。业务禁用的列表必须保持禁用。
let scroller = UniScrollerComponentView()
let locked = UniScrollerComponentView()
let pan = scroller.panGestureRecognizer
let untouched = locked.panGestureRecognizer
for view in [scroller, locked] {
  root.subviews.append(view)
  let g = view.panGestureRecognizer
  g.view = view
  g.delegate = view
  g.state = .failed
  view.gestureRecognizers = [g]
}
locked.isScrollEnabled = false
// 真实设备返回后仍有 failed + 1 个触点。模拟一个复位后仍未清理的识别器，检查 remaining。
let stale = UITapGestureRecognizer()
let cancelled = UILongPressGestureRecognizer()
let disabled = UITapGestureRecognizer()
let other = UITapGestureRecognizer()
let noTouch = UITapGestureRecognizer()
let active = UILongPressGestureRecognizer()
let notPan = UIGestureRecognizer()
let gs = [stale, cancelled, disabled, other, noTouch, active, notPan]
root.gestureRecognizers = gs
for g in gs {
  g.view = root
  g.delegate = UniViewComponent()
  g.numberOfTouches = 1
  g.state = .failed
}
disabled.isEnabled = false
disabled.resets = 0
disabled.state = .failed
cancelled.state = .cancelled
cancelled.stuck = true
other.delegate = NSObject()
noTouch.numberOfTouches = 0
active.state = .changed
notPan.delegate = scroller
notPan.view = scroller
var reports = [String]()
NuwaxGestureResume.install { reports.append($0) }
NuwaxGestureResume.install { _ in fatalError("duplicate observer") }
func enter(_ s: UIWindowScene) {
  center.post(name: UIScene.willEnterForegroundNotification, object: s)
}
func leave(_ s: UIWindowScene) {
  center.post(name: UIScene.didEnterBackgroundNotification, object: s)
}
DispatchQueue.main.async {
  // 冷启动、其他场景和重复通知不能消费同一轮后台标记。
  enter(scene)
  leave(scene)
  enter(UIWindowScene())
  precondition(reports.isEmpty && pan.resets == 0)
  enter(scene)
  enter(scene)
  precondition(reports == ["pan=1 touch=2 remaining=1"])
  precondition(pan.resets == 1 && stale.resets == 1 && cancelled.resets == 1)
  precondition([pan, stale, cancelled].allSatisfy { $0.isEnabled })
  precondition([untouched, disabled, active, other, noTouch, notPan].allSatisfy { $0.resets == 0 })
  precondition(!disabled.isEnabled && !locked.isScrollEnabled)
  root.isHidden = true
  leave(scene)
  enter(scene)
  precondition(reports.last == "pan=0 touch=0 remaining=0")
  print("iOS 手势复位范围和前后台切换测试通过")
  exit(0)
}
dispatchMain()
