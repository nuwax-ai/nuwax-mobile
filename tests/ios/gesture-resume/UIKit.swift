@_exported import Foundation

open class UIScene: NSObject {
  public static let didEnterBackgroundNotification = Notification.Name("background")
  public static let willEnterForegroundNotification = Notification.Name("foreground")
}
open class UIWindowScene: UIScene { public var windows = [UIWindow]() }
open class UIWindow: NSObject {
  public var isKeyWindow = true
  public var rootViewController: UIViewController? = UIViewController()
}
open class UIViewController: NSObject { public var viewIfLoaded: UIView? = UIView() }
open class UIView: NSObject {
  public var isHidden = false
  public var subviews = [UIView]()
  public var gestureRecognizers: [UIGestureRecognizer]? = []
}
open class UIScrollView: UIView {
  public var isScrollEnabled = true
  public let panGestureRecognizer = UIGestureRecognizer()
}
open class UIGestureRecognizer: NSObject {
  public enum State { case possible, began, changed, ended, failed, cancelled }
  public var state = State.possible
  public var delegate: NSObject?
  public weak var view: UIView?
  public var numberOfTouches = 0
  public var resets = 0
  public var stuck = false
  public var isEnabled = true {
    didSet {
      if !isEnabled && oldValue {
        resets += 1
        if !stuck {
          state = .possible
          numberOfTouches = 0
        }
      }
    }
  }
}
open class UITapGestureRecognizer: UIGestureRecognizer {}
open class UILongPressGestureRecognizer: UIGestureRecognizer {}
