# IM 投票卡片对接记录

本记录依据 2026-12-12 只读核对的 `nuwax-im` `origin/main`（`cc42c4614`）和投票服务 `origin/feat-vote`（`fdaebf892`）整理。分支代码不代表接口已合并或部署；上线前需用目标环境核实。

## 现有协议

- `nuwax-im` 的 `msgType=card` 使用 `CardBody`：`title`、`desc`、`fields`、`actions` 等；交互动作上限为三个，动作通过已有消息动作接口执行。该通用结构本身没有投票 ID、选项状态或票数的约定，不能把投票选项擅自映射为通用动作。
- 投票服务 `POST /api/vote/create` 接收群会话 `groupConvId`、`title`（≤250 字）、`options`（2–20 条文本，每条不超过 100 字，不允许重复）、`multiSelect`、`anonymous`、可选 `description`、`link`（http/https 开头，≤1000 字）与 `deadline`。创建者必须是群成员；服务端未定义选项级链接（投票级 `link` 与选项无关）。移动端创建表单已支持投票级 `link`（2026-12 弹窗改版新增），`description` 仍不发送。
- `POST /api/vote/detail` 以 `{id}` 查询详情；返回 `VoteDto`：`id`、`groupConvId`、`convName`、`creatorId`、`creatorNickName`、`creatorUserName`、`creatorAvatar`、`title`、`description`、`link`、`multiSelect`、`anonymous`、`resultsVisibleBeforeEnd`、`deadline`、`status`（ACTIVE/ENDED）、`endType`（AUTO/MANUAL）、`endTime`、`memberCount`、`votedCount`、`options`、`myVote`、`hasVoted` 等。选项含从 1 开始的 `no`、`content`、`count`、`percent`、`voterUserIds`、`voters`（`userId/nickName/userName/avatar`）；匿名投票不含任何投票人明细；未结束且 `resultsVisibleBeforeEnd=false` 时各选项 `count/percent/voterUserIds/voters` 均为 null；须是群成员。已接入统一文件（`apiImVoteDetail`）。点击投票列表项进入 `subpackages/pages/im-vote-detail` 投票详情页：详情卡展示标题、单选/多选·实名/匿名·截止时间、各选项票数/百分比/占比条、实名可见时的投票人头像与参与人数/我投的选项；进行中且未过截止时点击选项选择（单选直接切换、多选可多选），出现「提交投票/修改投票」确认条走 `/api/vote/submit` 后刷新详情。右上「…」图标打开底部操作面板（修改投票 / 删除投票 / 取消）：修改投票走 `/api/vote/update` 并复用 `openVoteUpdate`，删除投票走 `/api/vote/delete`（仅发起人，服务端校验）；发起人昵称与头像直接取详情 `creatorNickName/creatorUserName`、`creatorAvatar`，缺失时仅回落「用户{id}」占位，不再额外查询群成员。详情页「发送到聊天中」向该投票所属群聊发送 `msgType=vote` 的引用卡，发送失败可重试。
- `POST /api/vote/list-my-created` 无请求参数（form-urlencoded），返回我发起的投票列表（含已结束）`VoteDto` 数组。已接入统一文件（`apiImVoteListMyCreated`）。
- `POST /api/vote/list-by-group` 以 `{groupConvId}` 查某群投票列表（须是该群成员）。已接入统一文件（`apiImVoteListByGroup` / `buildImVoteGroupBody`）。群聊右侧抽屉「投票」页签进入 `subpackages/pages/im-vote-list` 投票列表页：进页即按此接口取数，无数据显示空态（「还没有投票」+ 发起投票），有数据显示顶部汇总（「本群共 N 个投票」）与分隔线列表项（标题 + 已投/已结束徽标，元信息行「N 人已投 · 单选/多选 · 实名/匿名 · 相对时间 截止/结束」）；右上 ⊕ 与空态按钮复用 `im-create-draft-sheet` 发起群投票，创建成功经 `voteChanged` 事件刷新列表。页签在 `utils/im/chatSubpageTabs.uts` 注册（`CHAT_TAB_VOTE`，仅群聊可见，含旧偏好迁移）。
- `POST /api/vote/delete` 以 `{id}` 删除投票（仅发起人；任意状态可删，静默无通知），data 为是否成功。已接入统一文件（`apiImVoteDelete`）。
- `POST /api/vote/close` 以 `{id}` 手动结束（仅发起人；结束发全员结果摘要），data 为结束后的 VoteDto。已接入统一文件（`apiImVoteClose`）。
- `POST /api/vote/submit` 以 `{voteId, optionNos}` 提交或改票。单选必须恰好一个选项，服务端校验状态和群成员权限；重复序号视为一次。长整型 ID 端上须保留精度。已接入投票接口层统一文件 `servers/imVote/imVote.uts`（`apiImVoteSubmit` / `buildImVoteSubmitBody`，端上同步去重并丢弃非正数序号），单选/多选与选项数约束由调用方按投票详情校验。
- `POST /api/vote/list-my-groups` 无请求参数（form-urlencoded），返回我所在全部群的投票 `VoteDto` 数组：未投的也在列表里，用 `hasVoted`/`myVote` 标记；`convName` 供跨群列表展示（解析失败为 null 不阻断）。已接入统一文件（`apiImVoteListMyGroups`，form 头沿用日历模块先例）。
- `POST /api/vote/update`（仅发起人、仅进行中）以 `{id, title?, description?, link?, deadline?, options?, multiSelect?, anonymous?}` 更新投票，null 字段不变。有人投票后 `options/multiSelect/anonymous` 被服务端锁定，非 null 会被拒绝（403）；`title/description/link/deadline` 截止前始终可改。`link` 非空须以 `http://`/`https://` 开头且 ≤1000 字，空串表示清除；`deadline` 非 null 时必须晚于当前时间，且没有清除（去截止）语义。请求体里 `deadline` 端上按 epoch 毫秒提交，与创建接口和日历模块约定一致（swagger 标注 `string(date-time)`，实际兼容性待联调核实）。
- detail / delete / close 共用 `VoteIdReq`（`{id}`），请求体由 `buildImVoteIdBody` 产出；list-by-group 用 `VoteConvReq`（`{groupConvId}`）。id 与 groupConvId 均先经 `validateImVoteId` 校验，按十进制文本保留 int64 精度。

## 移动端当前范围

自定义投票表单统一调用 `/api/vote/create` 创建接口，校验服务端选项数量、长度、截止时间；不支持的选项链接会明确提示，缺少合法群会话 ID 时提示群会话不可用。创建请求失败时不伪报成功，网络异常时提醒先确认结果，避免重复发起。创建成功后会尝试向所属群聊发送引用卡；若发送失败会明确提示从投票详情重试。服务端创建成功不代表发送或投票操作成功。

更新接口已在 `servers/imVote/imVote.uts`（投票接口层统一文件：`apiImVoteUpdate` / `validateImVoteUpdate` / `buildImVoteUpdateBody`）接好：锁定状态下选项类字段以 null 提交，投票 id 按十进制文本保留 int64 精度。编辑表单复用 `im-create-draft-sheet`（`openVoteUpdate(vote, groupConvId)`）：预填主题/选项/投票方式/链接/截止时间，`votedCount > 0` 时锁定选项、多选与匿名并提示（链接与截止时间仍可改），投票已有截止时间时隐藏「清除」（服务端不支持去截止）；`description` 端上表单暂不编辑，恒传 null 不变；`link` 按编辑后的实际值提交，空串=清除。聊天投票卡已接入选项提交和状态刷新；卡片内暂未直接提供编辑入口，编辑仍从投票详情页进入。

截止时间交互对齐新建待办：复用 `components/todo-due-picker`（整页月历 + 可选时刻，过期日期置灰），不要求必选具体时刻（未选时刻按当天 23:59:59 截止），`zIndex` 压过表单弹层；表单行内保留清除入口（仅未锁定截止时显示）。

## 待对齐

1. 消息体引用协议已按 nuwax-im 当前实现对齐为 `msgType=vote` 和 `body={cardType:"vote",dataId}`；仍需在目标环境验证创建、发送和历史消息。
2. 聊天卡已接入直接选项交互、提交后重查和 `vote_changed` 刷新；仍需验证多端实时事件、弱网及服务端状态。详情和提交以服务端真实状态为准。
3. 原型中的选项级链接、单聊投票与现有服务契约存在差异；需确认产品范围及服务端支持方式。更新接口支持投票级 `description`/`link` 编辑，端上表单是否跟进待产品确认。
4. 目标环境的接口部署、权限、时间格式与创建后的群内展现，以及 Android、iOS、鸿蒙和 H5 实际行为均待联调验证；更新接口 `deadline` 的毫秒时间戳形态也一并核实。

## 卡片聚合演示

开发调试可通过路由 `/subpackages/pages/im-cards-demo/im-cards-demo` 打开演示页，「我的」页面不提供入口。待办、文档、会议及通用卡使用聊天页相同的展示组件；样例数据位于 `subpackages/pages/im-cards-demo/im-cards-demo-data.uts`。App 上点击位置样例会打开[App 内置地图](../engineering/im-location-webview.md)，其余卡片点击仅改变本地演示状态并提示，不发送消息、投票或进入真实会议；重置可恢复初始状态。无权限文档、禁用动作等边界状态也可在同一页观察。投票、AI 任务、日程、待办及位置均使用本地样例和聊天共享组件；演示不等于真实服务联调。
