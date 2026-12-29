# nuwax-media-view

项目内 uni-app x 媒体组件。业务层负责下载、鉴权、预览、文件索引和诊断。组件只接收显示地址及几何参数。

| 组件 | 使用约定 |
| --- | --- |
| [nuwax-avatar](components/nuwax-avatar/nuwax-avatar.uvue) | `ownerKey` 标记实体，`sourceKey` 标记资源，`src` 为实际显示地址。`active` 控制启动加载。默认插槽显示兜底内容。IM 通过 [适配组件](../../components/im-buffered-avatar/im-buffered-avatar.uvue) 注入诊断和鸿蒙回收钩子。 |
| [nuwax-image](components/nuwax-image/nuwax-image.uvue) | 传入 `availableWidth`、`attachment`、自然尺寸和可选 `frame`。简单图片用 `src`，重试、手势和过渡图层可用默认插槽。估高调用 [pictureBoxSize](core/picture-layout.uts)。 |
| [nuwax-video-poster](components/nuwax-video-poster/nuwax-video-poster.uvue) | `preview` 和 `cover` 叠放在同一 `box`，使用 [videoBoxStyle](core/video-layout.uts) 计算显示框，播放入口由宿主提供。 |
| [nuwax-media-placeholder](components/nuwax-media-placeholder/nuwax-media-placeholder.uvue) | `height` 为骨架内容区像素高度，建议至少 48。静态呈现，无计时器。 |

每个窗口创建一个 [MediaFrames](core/media-frame.uts)。首次显示时用消息 ID、内容版本和附件位置构成键，调用 `lock(key, width, height)`。尺寸未知也锁定首次占位，解码结果仍写入业务索引。估高和展示要读取同一帧。换窗保留记录，重置会话调用 `clear()`。实际接入见 [ChatTimeline](../../pages/message/components/chat-view-runtime/chat-timeline.uts)。
