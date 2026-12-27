# 测试 App 接入共享云空间的推送函数

App 登录 `https://testagent.xspaceagi.com` 后，会议推送登记、邀请和查询走 `push-nuwax`（`env-00jy6ydc5dxi`）的 `/push-send-test`。生产 App 的会议推送走同一空间的 `/push-send`。各系统和厂商共用其环境对应的函数，函数根据设备能力选通道。

客户端路由由 `constants/config.uts` 选择，iOS 原生层核对对应地址。测试函数使用 `https://env-00jy6ydc5dxi.dev-hz.cloudbasefunction.cn/push-send-test`，通过现有测试 IM 接口校验 App 登录身份。

## 云函数部署

1. 在 `push-nuwax` 创建私有集合 `nuwax-meeting-push-test` 并应用仓库中的 schema 和索引。切换后让测试设备打开新版 App 自动重登记。
2. 给 `push-send-test` 单独配置测试签名 `PUSH_SIGN_KEY`，只上传 `push-send-test`，确认 URL 路径为 `/push-send-test`。
3. 核对新地址的 `meetingAction=capabilities` 回执和签名校验。用新版 App 核对登记及会议邀请，覆盖华为、其他 Android 厂商、鸿蒙和 iOS。

## 设备注册和推送接口

- App 用现有 `POST /api/instant-message/devices` 上报设备 ID、`pushToken`（CID）和 `pushEnabled`。IM 主动发送的普通通知、推送自测和补推沿用当前服务端配置。客户端的会议推送地址单独生效。
- 测试和生产各使用自己的函数、签名和会议集合。华为 Android 与其他厂商共用测试入口，由云函数按设备能力选路。
- 测试函数的 APNs 默认是 `development`，`NUWAX_VOIP_IOS_APNS_ENVIRONMENT` 可用于 TestFlight 验证。[iOS 来电登记与云函数接口](voip-ios-im-cloud-handoff.md)

[IM 离线推送对接说明](im-offline-push.md#11-测试与生产的推送配置)
