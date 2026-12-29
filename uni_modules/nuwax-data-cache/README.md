# nuwax-data-cache

项目内 UTS 模块。缓存保存展示数据，网络请求和数据有效性校验交给使用方。模块不依赖 IM 接口。

## 快照

[CacheController](core/cache.uts) 接受独占存储前缀、当前登录会话号读取函数、同步读字符串函数和按类别返回的 `CachePolicy`。策略参数依次为每类条数、序列化字符上限、有效毫秒数和是否保留内存副本。使用随机登录会话号，禁止把凭证写到快照里。

- 组件挂载用 `peek(kind, id, owner)` 只查内存。停稳后调用 `warm` 异步读盘，同键合并在途读取。`read` 有同步读盘路径，留给首屏恢复等非滚动入口。
- `save` 接收不再修改的对象。立即更新启用的内存副本，240 ms 合并同键写入。序列化和持久化仍使用同步存储接口。
- 实体删除或无权时 `drop`，退出账号时 `clear`。两者都废弃未完成的旧读写。切换账号前由宿主负责清空旧状态。

## 刷新与显示

每张列表独享 [RefreshQueue](core/refresh-queue.uts)，构造时给出并发上限和每批提交前后的两个布局回调。每次挂载用 `allocate()` 分配键，`enqueue` 的最后一个参数返回该行是否在可见区。请求负责处理错误，结果用 `commit` 提交，同键只保留最近一次待提交内容。

滚动或离页调用 `pause()`，已经发出的请求可以完成。停稳后 `resume()`，先处理可见行。换绑或卸载调用 `cancel(key)`，宿主还需校验异步回包的会话和绑定。销毁列表时 `reset()` 清除待办。

[IM 适配器](../../components/im-message-cards/card-flow.uts) 实现先展示快照再查详情。[快照策略](../../utils/im/chatSnapshots.uts) 兼容已有磁盘键。[回归用例](../../tests/im/listPlugins.test.ts) 覆盖滑动、撤销、换绑和账号切换。
