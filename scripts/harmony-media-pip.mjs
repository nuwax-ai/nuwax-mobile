// The Harmony PiP window draws locally sampled frames from the existing room.
// Keep only its selected remote track subscribed while ArkWeb is hidden.
export function createHarmonyPiP(selectVideo, postFrame, width, height) {
  let canvas, context, observedTrack;
  const surface = {
    element: {}, width: () => width, height: () => height,
    visible: true, pictureInPicture: true, observe() {}, stopObserving() {},
  };
  const observe = track => {
    const remote = track?.isAdaptiveStream ? track : undefined;
    if (remote === observedTrack) return;
    observedTrack?.stopObservingElementInfo(surface);
    observedTrack = remote;
    remote?.observeElementInfo(surface);
  };
  return {
    sample() {
      const source = selectVideo();
      observe(source?.track);
      const video = source?.element;
      if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
        postFrame('');
        return;
      }
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        context = canvas.getContext('2d', { alpha: false });
      }
      if (!context) return;
      const scale = (source.contain ? Math.min : Math.max)(width / video.videoWidth, height / video.videoHeight);
      const drawWidth = video.videoWidth * scale;
      const drawHeight = video.videoHeight * scale;
      context.setTransform(source.mirror ? -1 : 1, 0, 0, 1, source.mirror ? width : 0, 0);
      context.fillRect(0, 0, width, height);
      context.drawImage(video, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
      postFrame(canvas.toDataURL('image/jpeg', 0.7));
    },
    stop() {
      observe(undefined);
    },
  };
}
