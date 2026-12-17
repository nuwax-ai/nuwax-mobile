# 消息和任务卡片组件

本目录集中维护聊天消息中使用的卡片和聊天内 AI 任务入口。`chat-message-row.uvue` 是群聊、私聊消息卡片的接入入口；消息卡片演示页复用相同组件，样例数据仅用于展示。

| 组件 | 用途 |
| --- | --- |
| `chat-vote-ref-card.uvue` | 投票引用卡 |
| `chat-calendar-ref-card.uvue` | 日程、待办引用卡 |
| `chat-task-link-card.uvue` | AI 任务链接卡 |
| `chat-ai-task-card.uvue` | 聊天页 AI 任务入口 |
| `chat-location-card.uvue` | 位置消息及位置链接卡；功能迭代按后续批次安排 |
| `chat-meeting-invite-card.uvue` | 会议邀请卡 |
| `im-card-host.uvue`、`imCardPress.uts` | 通用互动卡及长按处理 |
| `im-todo-card.uvue` | 群待办互动卡 |
| `im-repo-doc-card.uvue` | 资料库文档链接卡 |

消息解码、请求适配及纯逻辑仍分别位于 `pages/message/components/chat-view-model/`、`servers/`、`utils/im/`；各业务功能和详情页由对应负责人维护，涉及其行为修改时先同步。
