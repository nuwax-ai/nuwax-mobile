# nuwax-virtual-list

这是项目内的 uni-app x 组件，直接导入组件和对应的 UTS 控制器。页面保留外层 `scroll-view`、触摸手势、翻页、焦点和滚动事件。

## 定高列表

[会话列表接入](../../pages/message/components/conv-list-pane.uvue) 在 Android 和鸿蒙上使用 `nuwax-fixed-list`。传入 `count` 和 `itemHeight`，总高度由组件计算。行高含分割线，必须和实际布局相同。

1. 每张列表创建一个 [FixedListController](core/controller.uts)，参数依次为行高、视口高度和单侧缓冲行数。
2. 滚动时先保存最新偏移，再调用 `schedule`。回调里读取最新偏移，用 `range(count, offset, compact)` 计算左闭右开的窗口。
3. 只遍历窗口长度，用物理槽号作为 key。调用 `index(range, slot)` 找数据行，调用 `style(index)` 定位槽位。程序定位按行号乘行高计算偏移。窗口容量变化时允许增减槽位。
4. 用 `VisibleRange` 通知资源进入和离开加载区，用 `RowSignals` 通知单行变化。同一资源 ID 支持多行订阅。用 [useRowRevision](core/row-revision.uts) 跟随换绑和卸载自动注销，手动绑定时调用返回的注销函数。多个回包可先 `enqueue`，再 `flush` 合并同一 ID 的通知。列表卸载时取消控制器调度并清空订阅。

## 变高列表

[消息列表接入](../../pages/message/components/chat-message-list.uvue) 的 `nuwax-dynamic-list` 通过 `bindHost` 交出实际视图节点，卸载时传 null。宿主据此挂接和移除尺寸观察器。`veiled` 只控制首屏定位期间的可见性。

[DynamicListController](core/window.uts) 持有消息 ID 索引、实测高度和累计偏移。整页变化时建立索引和初始高度表。内容版本变更时丢弃旧测量，单行测量通过 `measure(id, position, height)` 更新，过期位置无效。宽度变化由宿主失效处理。新数据集调用 `clear()`。

偏移表用树状数组维护，单行修正和按偏移查找行均为 O(log N)。[ListViewport](core/viewport.uts) 只读取当前容器的节点。滚动换窗按高度表保留占位，测量在布局后回写。

每个列表实例独立创建 [ListScheduler](core/scheduler.uts) 和 [ListAnchors](core/anchors.uts)。用 `scroll` 合并滚动和停稳通知，`measure` 合并测量请求。前插调用 `beforePrepend`，数据合并后执行其返回的校正函数。异步内容批量替换前后分别调用 `beforeContent`、`afterCommit`。前插优先于异步回填。[原生位置守卫](core/scroll-anchor.uts) 处理 Android 和 iOS 的前插，鸿蒙按布局差值回写滚动位置。手势接管和主动定位时取消过期校正，离页调用锚点的 `cancel()` 和调度器的 `reset()`。

行为用例见 [listPlugins.test.ts](../../tests/im/listPlugins.test.ts)，设备验收见 [消息加载手册](../../docs/engineering/chat-message-loading.md)。
