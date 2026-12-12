# IM 投票卡片对接记录

本记录依据 2026-12-12 只读核对的 `nuwax-im` `origin/main`（`cc42c4614`）和投票服务 `origin/feat-vote`（`fdaebf892`）整理。分支代码不代表接口已合并或部署；上线前需用目标环境核实。

## 现有协议

- `nuwax-im` 的 `msgType=card` 使用 `CardBody`：`title`、`desc`、`fields`、`actions` 等；交互动作上限为三个，动作通过已有消息动作接口执行。该通用结构本身没有投票 ID、选项状态或票数的约定，不能把投票选项擅自映射为通用动作。
- 投票服务 `POST /api/vote/create` 接收群会话 `groupConvId`、`title`、`options`（2–20 条文本，每条不超过 100 字）、`multiSelect`、`anonymous`、可选 `deadline`。创建者必须是群成员；服务端未定义选项级链接。
- `POST /api/vote/detail` 以 `{id}` 查询详情；返回 `id`、`groupConvId`、`title`、`status`、`multiSelect`、`anonymous`、`deadline`、`myVote`、`votedCount`、`options` 等。选项含从 1 开始的 `no`、`content`、`count`、`percent`；匿名投票不返回投票人明细。
- `POST /api/vote/submit` 以 `{voteId, optionNos}` 提交或改票。单选必须恰好一个选项，服务端校验状态和群成员权限。长整型 ID 端上须保留精度。

## 移动端当前范围

群聊自定义投票表单调用现有创建接口，校验服务端选项数量、长度、截止时间；不支持的选项链接会明确提示。创建请求失败时不伪报成功，网络异常时提醒先确认结果，避免重复发起。单聊投票仍是本地草稿。创建成功只表示服务端返回成功，不代表卡片已发送或能投票。

## 待对齐

1. 投票服务创建后如何产生 IM 消息、消息类型和 `voteId` 的实际位置，以及历史消息和通知的关联；当前没有足够证据将任意消息映射到投票 ID。
2. 投票卡直接选项交互、多选确认、状态刷新与消息更新策略；详情和提交应以服务端真实状态为准，不能用本地假票数代替。
3. 原型中的选项级链接、单聊投票与现有服务契约存在差异；需确认产品范围及服务端支持方式。
4. 目标环境的接口部署、权限、时间格式与创建后的群内展现，以及 Android、iOS、鸿蒙和 H5 实际行为均待联调验证。

## 卡片聚合演示

开发环境从「我的 → 消息卡片演示」进入，页面路由为 `/subpackages/pages/im-cards-demo/im-cards-demo`。待办、文档、会议及通用卡使用聊天页相同的展示组件；样例数据位于 `subpackages/pages/im-cards-demo/im-cards-demo-data.uts`。点击仅改变本地演示状态并提示，不发送消息、投票或进入真实会议；重置可恢复初始状态。无权限文档、禁用动作等边界状态也可在同一页观察。投票选项和 AI 任务数据尚未接通，页面展示目前通用卡片的能力，不代表专属卡已完成。
