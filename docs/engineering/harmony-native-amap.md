# 鸿蒙 IM 高德原生地图验证

首轮只接聊天位置详情和开发环境模拟，不动聊天列表的静态瓦片。通过 UTS 的 native-view 挂载 ArkTS MapViewComponent，保留当前渲染模式。地图展示不申请设备位置权限。三人模拟没有 IM 房间、定位上报或音频连接。

## 准备

- 插件 `uni_modules/nuwax-amap/utssdk/app-harmony/config.json` 声明 OHPM 的 map3d、common、location 11.2.1。location 是地图 SDK 的依赖。首次引入需把插件及原生依赖打进鸿蒙包，旧基座热更页面无法验证。
- 按[高德官方指引](https://lbs.amap.com/api/harmonyosnext-map3d-sdk/guide/get-key)绑定 HarmonyOS 平台和实际签名 AppID。开发包可从「我的 → 消息卡片演示 → 位置 → 复制当前鸿蒙 AppID」取得。使用与目标包相同的签名，云真机或正式包需核对各自 AppID。IM 的 Web 服务 Key 只用于服务端。
- 构建前在主工程 `harmony-configs/entry/src/main/resources/rawfile/nuwax-amap.key` 放置一行鸿蒙应用 Key。该路径已忽略，不要提交、打印或附在日志中。它会作为客户端资源打包，必须按 AppID 限制用途，不能放服务端密钥。切换签名或去掉配置时清理旧导出，核对实际包内资源。不要将临时 worktree 导入 HBuilderX。
- 未配置时普通聊天仍走原高德网页，开发演示页提示配置缺失。配置后用户在详情页阅读说明并点击同意才初始化 SDK。上线前复核平台隐私政策、第三方 SDK 清单和实际网络采集，参考[高德开发注意事项](https://lbs.amap.com/api/harmonyosnext-map3d-sdk/guide/dev-attention)。

## 设备验收

1. 单聊、群聊的单点卡和纯高德链接分别点击，验证同地点与 PC 一致。多选、长按不误跳，快速点开和返回不同位置不串点。详情页路由只传一次性编号，账号变更清理。
2. 退出授权页不应开图。弱网或错误 Key 试重试和网页查看，原生地图超时 12 秒释放。SDK 加载事件不保证底图鉴权成功，需目视验证瓦片、署名和标记。
3. 开发演示页同意后点「模拟三人移动」。每 3 秒移动两个标记，拖动和缩放视野不被重置。头像解码失败保留普通图钉。切后台暂停模拟，回前台继续，退出销毁。重复进出 20 次观察内存和残留回调。
4. 在独立语音房保持连接时进出地图，双方确认采集、静音、外放与耳机切换。此项检验音频共存，实时共享的会话和音频授权需单独联调。

## 定向测试

```sh
pnpm exec vitest run tests/im/{harmonyLocationPreview,imLocationCard,imCardDemo,chatCardActionsIntegration,rowWindow}.test.ts
```

单测模拟原生地图和页面生命周期，不能代替鸿蒙打包、签名鉴权、瓦片加载或真机语音。
