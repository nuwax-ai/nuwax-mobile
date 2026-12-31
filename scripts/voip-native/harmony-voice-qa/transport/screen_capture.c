#include <hilog/log.h>

#undef LOG_TAG
#define LOG_TAG "NuwaxMeetingScreen"
#include <multimedia/player_framework/native_avbuffer.h>
#include <multimedia/player_framework/native_avcodec_videoencoder.h>
#include <multimedia/player_framework/native_avscreen_capture.h>
#include <native_window/external_window.h>
#include <stdatomic.h>
#include <stdlib.h>

extern void NwScreenFrame(uint32_t handle, void *bytes, int size, int flags, int64_t pts);

enum { SCREEN_FRAME_RATE = 30 };

typedef struct {
    uint32_t handle;
    OH_AVScreenCapture *capture;
    OH_AVCodec *encoder;
    OHNativeWindow *window;
    bool capturing;
    bool encoding;
    atomic_int state;
} ScreenCapture;

static void captureState(OH_AVScreenCapture *capture, OH_AVScreenCaptureStateCode state, void *data) {
    (void)capture;
    ScreenCapture *screen = data;
    switch (state) {
        case OH_SCREEN_CAPTURE_STATE_STARTED: {
            int result = OH_AVScreenCapture_SetMaxVideoFrameRate(capture, SCREEN_FRAME_RATE);
            atomic_store(&screen->state, 1);
            OH_LOG_INFO(LOG_APP, "[MeetingScreen] captureStarted targetFps=%{public}d frameRateResult=%{public}d",
                SCREEN_FRAME_RATE, result);
            break;
        }
        case OH_SCREEN_CAPTURE_STATE_CANCELED:
            atomic_store(&screen->state, -2);
            break;
        case OH_SCREEN_CAPTURE_STATE_STOPPED_BY_USER:
        case OH_SCREEN_CAPTURE_STATE_INTERRUPTED_BY_OTHER:
        case OH_SCREEN_CAPTURE_STATE_STOPPED_BY_CALL:
        case OH_SCREEN_CAPTURE_STATE_STOPPED_BY_USER_SWITCHES:
            atomic_store(&screen->state, -3);
            break;
        default:
            break;
    }
}

static void captureError(OH_AVScreenCapture *capture, int32_t code, void *data) {
    (void)capture;
    (void)code;
    atomic_store(&((ScreenCapture *)data)->state, -1);
}

static void encoderError(OH_AVCodec *encoder, int32_t code, void *data) {
    (void)encoder;
    (void)code;
    atomic_store(&((ScreenCapture *)data)->state, -1);
}

static void encoderFormat(OH_AVCodec *encoder, OH_AVFormat *format, void *data) {
    (void)encoder;
    (void)format;
    (void)data;
}

static void encoderInput(OH_AVCodec *encoder, uint32_t index, OH_AVBuffer *buffer, void *data) {
    (void)encoder;
    (void)index;
    (void)buffer;
    (void)data;
}

static void encoderOutput(OH_AVCodec *encoder, uint32_t index, OH_AVBuffer *buffer, void *data) {
    ScreenCapture *screen = data;
    OH_AVCodecBufferAttr attr;
    if (buffer && atomic_load(&screen->state) == 1 &&
        OH_AVBuffer_GetBufferAttr(buffer, &attr) == AV_ERR_OK && attr.size > 0 && attr.offset >= 0) {
        uint8_t *bytes = OH_AVBuffer_GetAddr(buffer);
        int32_t capacity = OH_AVBuffer_GetCapacity(buffer);
        if (bytes && attr.offset <= capacity && attr.size <= capacity - attr.offset) {
            NwScreenFrame(screen->handle, bytes + attr.offset, attr.size, attr.flags, attr.pts);
        }
    }
    OH_VideoEncoder_FreeOutputBuffer(encoder, index);
}

void NwScreenCaptureClose(void *instance) {
    ScreenCapture *screen = instance;
    if (screen->capture) {
        if (screen->capturing) OH_AVScreenCapture_StopScreenCapture(screen->capture);
        OH_AVScreenCapture_Release(screen->capture);
    }
    if (screen->encoder) {
        if (screen->encoding) OH_VideoEncoder_Stop(screen->encoder);
        OH_VideoEncoder_Destroy(screen->encoder);
    }
    if (screen->window) OH_NativeWindow_DestroyNativeWindow(screen->window);
    free(screen);
}

void *NwScreenCaptureOpen(uint32_t handle, int width, int height) {
    ScreenCapture *screen = calloc(1, sizeof(*screen));
    if (!screen) return NULL;
    screen->handle = handle;
    atomic_init(&screen->state, 0);
    screen->encoder = OH_VideoEncoder_CreateByMime(OH_AVCODEC_MIMETYPE_VIDEO_AVC);
    screen->capture = OH_AVScreenCapture_Create();
    OH_AVFormat *format = OH_AVFormat_Create();
    bool ready = screen->encoder && screen->capture && format;
    if (ready) {
        OH_AVFormat_SetIntValue(format, OH_MD_KEY_WIDTH, width);
        OH_AVFormat_SetIntValue(format, OH_MD_KEY_HEIGHT, height);
        OH_AVFormat_SetIntValue(format, OH_MD_KEY_PIXEL_FORMAT, AV_PIXEL_FORMAT_SURFACE_FORMAT);
        OH_AVFormat_SetIntValue(format, OH_MD_KEY_PROFILE, AVC_PROFILE_BASELINE);
        OH_AVFormat_SetDoubleValue(format, OH_MD_KEY_FRAME_RATE, SCREEN_FRAME_RATE);
        OH_AVFormat_SetLongValue(format, OH_MD_KEY_BITRATE, 1800000);
        OH_AVFormat_SetIntValue(format, OH_MD_KEY_I_FRAME_INTERVAL, 1000);
        OH_AVCodecCallback callbacks = { encoderError, encoderFormat, encoderInput, encoderOutput };
        ready = OH_VideoEncoder_RegisterCallback(screen->encoder, callbacks, screen) == AV_ERR_OK &&
            OH_VideoEncoder_Configure(screen->encoder, format) == AV_ERR_OK &&
            OH_VideoEncoder_GetSurface(screen->encoder, &screen->window) == AV_ERR_OK &&
            OH_VideoEncoder_Prepare(screen->encoder) == AV_ERR_OK &&
            OH_VideoEncoder_Start(screen->encoder) == AV_ERR_OK;
        screen->encoding = ready;
    }
    if (format) OH_AVFormat_Destroy(format);
    if (ready) {
        OH_AVScreenCaptureConfig config = {0};
        config.captureMode = OH_CAPTURE_HOME_SCREEN;
        config.dataType = OH_ORIGINAL_STREAM;
        config.videoInfo.videoCapInfo.videoFrameWidth = width;
        config.videoInfo.videoCapInfo.videoFrameHeight = height;
        config.videoInfo.videoCapInfo.videoSource = OH_VIDEO_SOURCE_SURFACE_RGBA;
        ready = OH_AVScreenCapture_SetStateCallback(screen->capture, captureState, screen) == AV_SCREEN_CAPTURE_ERR_OK &&
            OH_AVScreenCapture_SetErrorCallback(screen->capture, captureError, screen) == AV_SCREEN_CAPTURE_ERR_OK &&
            OH_AVScreenCapture_Init(screen->capture, config) == AV_SCREEN_CAPTURE_ERR_OK &&
            OH_AVScreenCapture_SetMicrophoneEnabled(screen->capture, false) == AV_SCREEN_CAPTURE_ERR_OK &&
            OH_AVScreenCapture_StartScreenCaptureWithSurface(screen->capture, screen->window) == AV_SCREEN_CAPTURE_ERR_OK;
        screen->capturing = ready;
    }
    if (!ready) {
        NwScreenCaptureClose(screen);
        return NULL;
    }
    return screen;
}

void NwScreenRequestKeyFrame(void *instance) {
    ScreenCapture *screen = instance;
    if (atomic_load(&screen->state) != 1) return;
    OH_AVFormat *format = OH_AVFormat_Create();
    if (!format) return;
    OH_AVFormat_SetIntValue(format, OH_MD_KEY_REQUEST_I_FRAME, 1);
    OH_VideoEncoder_SetParameter(screen->encoder, format);
    OH_AVFormat_Destroy(format);
}

void NwScreenLogFirstFrame(void) {
    OH_LOG_INFO(LOG_APP, "[MeetingScreen] firstFrameSent");
}

void NwScreenLogStats(unsigned windowMs, unsigned encoded, unsigned sent, unsigned skipped,
    unsigned maxQueueMs, unsigned maxFrameGapMs) {
    OH_LOG_INFO(LOG_APP, "[MeetingScreen] windowMs=%{public}u encoded=%{public}u sent=%{public}u "
        "skipped=%{public}u maxQueueMs=%{public}u maxFrameGapMs=%{public}u",
        windowMs, encoded, sent, skipped, maxQueueMs, maxFrameGapMs);
}

int NwScreenCaptureState(void *instance) {
    return atomic_load(&((ScreenCapture *)instance)->state);
}
