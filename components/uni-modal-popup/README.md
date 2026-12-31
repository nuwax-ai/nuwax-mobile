# uni-modal-popup

基于 uni-app x 内置 [`page-container`](https://doc.dcloud.net.cn/uni-app-x/component/page-container.html) 的弹窗容器。

## 能力

- 内容居中（默认 `position="center"`）
- 多方向：`top` / `bottom` / `left` / `right` / `center`
- 标题栏、关闭按钮、`header-extra` 插槽
- 遮罩点击关闭、底部下滑关闭
- `open` / `close`（`defineExpose`，Android 请用 `$callMethod`）
- 键盘避让：`host-bottom-inset`（px）给宿主底部预留指定高度，居中面板整体上移（iOS 键盘需要，见下方「注意」）

## 示例

```uvue
<template>
  <uni-modal-popup ref="modalRef" title="详情" position="center" :enable-swipe-close="false">
    <template #header-extra>
      <view @tap="onCopy">复制</view>
    </template>
    <view>弹窗内容</view>
  </uni-modal-popup>
</template>

<script setup lang="uts">
  import { ref, type ComponentPublicInstance } from "vue";
  import UniModalPopup from "@/components/uni-modal-popup/uni-modal-popup.uvue";

  const modalRef = ref<any | null>(null);

  const open = (): void => {
    const modal = modalRef.value;
    if (modal == null) return;
    (modal as ComponentPublicInstance).$callMethod("open");
  };
</script>
```

## 注意

- APP-Android：`center/top/bottom` 的蒙层触摸由内容层近透明 tap-mask 整链接管（三星 One UI 对带位移的按压不派发原生 `clickoverlay`，微移还会触发原生下滑手势致蒙层/面板闪动）——在本组件上按下并完整抬起（touchend/touchcancel）即关闭，无位移判定
- APP-Android 例外：从屏幕左右边缘 48px 内按下后收到 touchcancel 时不由蒙层关闭，交给 `page-container` 拦截系统返回。否则蒙层提前关闭会注销返回拦截，同一次手势会把宿主页一起弹掉
- 头部关闭键走 `utils/reliableTap.uts` 三通道派发（touchend/touchcancel 主 + click 兜底 + 500ms 防重，三星带微移按压不合成 click）；自绘关闭键/行按钮的弹层请接同一封装
- 微信小程序同页仅允许 1 个 `page-container`（勿与其他 page-container 弹层叠用）
- 居中弹出默认全屏：`custom-style` 保持透明全屏，宽度加在内容面板上，由内部 flex 居中；点空白区域关闭
- APP-iOS 键盘：`page-container` 是原生层，键盘弹起时既不 resize 也不 pan，居中面板会被键盘盖住下半截（弹窗里有 input 时表现为“输入框看不见”）。弹窗内有输入框时请监听 `uni.onKeyboardHeightChange` 并把高度传给 `host-bottom-inset`，同时给 input 设 `adjust-position="false"`（避免系统默认上推与预留叠加成二次位移）；内容高度超出「窗口高 - 键盘高」时，调用方还要自行压缩可滚动区（参考 `connector-connect-modal`）。Android/鸿蒙保持 `host-bottom-inset` 为 0，系统避让本身就是对的。
