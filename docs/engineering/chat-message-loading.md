# 群聊和私聊的消息加载

从 [ChatTimeline](../../pages/message/components/chat-view-runtime/chat-timeline.uts) 的 `initHistory` 进入。群聊和私聊共用一条消息读取链路。群聊另取群成员，私聊用联系人与对端资料。会话首页的会话列表由 `message-content.uvue` 管理，聊天窗口不持有会话列表。

## 按职责查代码

| 修改目标 | 负责模块 | 边界 |
| --- | --- | --- |
| 消息请求、历史预取、空页续拉、跳转取页 | [ChatHistorySource](../../pages/message/components/chat-view-runtime/chat-history-source.uts) | 每个窗口一个实例。通过 servers/im 访问接口，不操作 UI。 |
| 消息快照与删除版本 | [imChatCache](../../utils/im/imChatCache.uts) | 只存服务端最新页，保留原顺序。反应写回，编辑、撤回、删除使旧页失效。 |
| 账号隔离、落盘和容量 | [chatSnapshots](../../utils/im/chatSnapshots.uts) | 只提供展示快照。权限、角色和提交资格从当前响应取得。 |
| 行合并、窗口与位置 | [ChatTimeline](../../pages/message/components/chat-view-runtime/chat-timeline.uts)、ChatHistoryGaps、ChatHistoryCache | 按消息 ID 合并，按序列号排序。维护当前窗口与展开历史的行数据。 |
| 成员与姓名 | [ChatSession](../../pages/message/components/chat-view-runtime/chat-session.uts)、[convMembersCache](../../utils/im/convMembersCache.uts) | 本地仅存 userId、name、nickName 和 avatar。展示字段相同时跳过重建。 |
| 图片与视频尺寸 | [ChatPresentation](../../pages/message/components/chat-view-runtime/chat-presentation.uts)、[localMediaCache](../../utils/im/localMediaCache.uts) | 解码消息时确定初始尺寸。文件与索引按账号、资源、宽度和派生规格隔离。 |
| 头像源和展示策略 | [ChatAvatarSource](../../pages/message/components/chat-view-runtime/chat-avatar-source.uts) | 负责地址变换、鉴权下载、去重、回退状态与释放。 |
| 媒体调度 | [ChatMedia](../../pages/message/components/chat-view-runtime/chat-media.uts) | 按窗口准入，处理滚动背压、并发、停稳回填、失败重挂和过期回调。 |

## 进入与翻页

1. 首屏请求、预热和本地缓存共用 `CHAT_ENTRY_PAGE_SIZE`，当前 40 条。内存先查，未命中再查同一登录会话的磁盘快照。二者都没有时直接请求首屏。只挂载视口附近的行。
2. 命中先展示，再静默取最新页。合并需处理编辑、删除、实时反应和本地失败行。请求失败保留已展示内容。明确无权、会话不存在或本人已退出时撤下旧页并清理成员和消息快照。
3. 普通进入定位到底部。搜索、引用和未读有自己的定位目标。同步未改变行时保留锚点。触摸接管后不能自动拉回末尾。鸿蒙首次定位期间保留末屏窗口。仅在测量确认末端仍在屏外时校准坐标，首屏显示前后各限一次，触摸即停止。
4. 接近顶部时预取一页 80 条，只保存请求结果。会话、游标、历史代次和删除版本均相同才可消费。正式前插时再安装阅读锚点。服务端可能过滤掉整页已删除的记录，续拉要求 nextCursor 严格向前。
5. 隐藏、切会话、重置历史后，过期响应不能覆盖新窗口。恢复时只在几何确实变化且用户没有接管时修正。历史页的渲染数据、媒体文件索引和最新页快照独立淘汰。

## 快照与卡片

| 类型 | 每类条目上限 | 每条序列化字符上限 | 刷新方式 |
| --- | --- | --- | --- |
| page、members | 各 6 | 180000 | 最新页每次进群同步。成员优先使用 5 分钟内的进程缓存，缺失时展示本地名单并重拉。 |
| vote、calendar、task | 各 32 | 24000 | 投票和日程重新查详情。待办与日程共用详情接口。任务复用短期内存查询和运行中轮询。 |

内存中的最新页最多保留 3 个会话。磁盘快照读取期限 24 小时。同一键 240 毫秒内的写入合并，删除会撤销排队中的写入。只用随机登录会话号校验归属，缺失时跳过磁盘读写。账号失效时取消待写并清理聊天快照。文档摘要需要当次访问权限，保留实时校验。

接入新卡片时先明确可缓存的展示字段和所属账号。由卡片状态模块读取并校验业务 ID、数据形状，再用与接口相同的解析器构造视图。预览数据不落盘。接口返回时校验所属会话和组件代次，成功后更新并保存，明确删除或无权时清除。涉及写操作的按钮必须使用当前接口确认过的状态。内容本身变更时允许重新测量，避免为了固定高度裁切新内容。

## 图片与头像

- 仅自有文件代理使用宽度参数。头像 192，聊天图片 448，预览及下载保留原资源。短期 ak 不参与媒体索引匹配，其他规格不可串用。
- 主图和附件优先采用消息宽高。旧图在估高前读内存媒体索引，无尺寸时按占位渲染，首次解码后回填并在停滚时合并写入索引。视频复用封面比例和时长，不在滚动中重新取帧。
- 行内发送者头像优先，然后使用本人或私聊对端头像。群成员头像缺失时显示姓名首字。不要用群头像代替成员。
- Android 与 iOS 的可缓存位图先解析本地地址。鸿蒙的受保护图片和用户头像先拿到本地文件，再交给窗口共享的缩略图队列处理。包内素材直接读取。头像与普通图片共享媒体缓存，重试、占位、绘制完成状态按窗口独立维护。

## 验收

运行 `pnpm exec vitest run tests/im tests/navigation/chatResourceLifecycle.test.ts tests/navigation/loginGuideUpgrade.test.ts tests/favorite.test.ts`。真机至少检查首次无缓存、返回重进、强停后重进、上翻中静默回包、切后台、连续快划后重进、旧卡片已被删除及切换账号。分别记录首条可见位置、末条是否在视口、诊断中的首屏来源和条数、长帧与内存。不要用首屏数据命中耗时代替首帧渲染耗时。
