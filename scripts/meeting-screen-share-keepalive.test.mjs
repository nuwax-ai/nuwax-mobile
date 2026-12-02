import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const androidProcessor = read('../uni_modules/nuwax-livekit/utssdk/app-android/src/com/nuwax/livekit/MeetingScreenShareKeepAliveProcessor.kt');
const androidBridge = read('../uni_modules/nuwax-livekit/utssdk/app-android/src/com/nuwax/livekit/MeetingRoomBridge.kt');
const iosProcessor = read('../uni_modules/nuwax-livekit/utssdk/app-ios/MeetingScreenShareProcessor.swift');
const iosBridge = read('../uni_modules/nuwax-livekit/utssdk/app-ios/MeetingRoomBridge.swift');

test('Android 屏幕共享在静止时按 1 fps 重发最后一帧，并成对管理原生 buffer', () => {
  assert.match(androidProcessor, /scheduleAtFixedRate\(::emitIdleFrame, 1, 1, TimeUnit\.SECONDS\)/);
  assert.match(androidProcessor, /lastSourceFrameAtNs < IDLE_FRAME_AFTER_NS/);
  assert.match(androidProcessor, /val buffer = frame\.buffer\.toI420\(\)/);
  assert.match(androidProcessor, /lastBuffer = buffer/);
  assert.doesNotMatch(androidProcessor, /frame\.buffer\.retain\(\)/);
  assert.match(androidProcessor, /lastBuffer\?\.release\(\)/);
  assert.match(androidProcessor, /VideoFrame\(snapshot\.second, snapshot\.third, System\.nanoTime\(\)\)/);
});

test('Android 共享轨显式挂保帧 processor，停止和离会都会释放', () => {
  assert.match(androidBridge, /createScreencastTrack\([\s\S]*videoProcessor = keepAlive/);
  assert.match(androidBridge, /publishVideoTrack\([\s\S]*screenShareTrackPublishDefaults/);
  assert.match(androidBridge, /releaseScreenShareTrack\(r, track\)/);
  assert.match(androidBridge, /releaseScreenShareTrack\(r\)\n\s+room = null/);
  assert.match(androidBridge, /keepAlive\?\.close\(\)/);
});

test('iOS Broadcast BufferCapturer 静止时重投帧，所有退出路径停止 timer', () => {
  assert.match(iosProcessor, /timer\.schedule\(deadline: \.now\(\) \+ 1, repeating: 1\)/);
  assert.match(iosProcessor, /capturer\.capture\(buffer, timeStampNs: VideoCapturer\.createTimeStampNs\(\)\)/);
  assert.match(iosProcessor, /func stopKeepAlive\(\)/);
  assert.match(iosBridge, /track\.capturer as\? BufferCapturer/);
  assert.match(iosBridge, /processor\.startKeepAlive\(capturer: bufferCapturer\)/);
  assert.match(iosBridge, /processor\?\.stopKeepAlive\(\)/);
});
