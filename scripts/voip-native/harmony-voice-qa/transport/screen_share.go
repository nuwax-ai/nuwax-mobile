package main

/*
#include <stdint.h>
void *NwScreenCaptureOpen(uint32_t handle, int width, int height);
void NwScreenCaptureClose(void *instance);
int NwScreenCaptureState(void *instance);
void NwScreenRequestKeyFrame(void *instance);
void NwScreenLogFirstFrame(void);
void NwScreenLogStats(unsigned windowMs, unsigned encoded, unsigned sent, unsigned skipped,
    unsigned maxQueueMs, unsigned maxFrameGapMs);
*/
import "C"

import (
	"encoding/json"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	protocol "github.com/livekit/protocol/livekit"
	livekit "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

const (
	syncFrame                = 1 << 1
	codecData                = 1 << 3
	screenFrameTime          = time.Second / 30
	maxScreenQueueAge        = 120 * time.Millisecond
	screenKeyRequestInterval = 250 * time.Millisecond
)

type screenFrame struct {
	data     []byte
	flags    int
	pts      int64
	sequence uint32
	queuedAt time.Time
}

type screenShare struct {
	frames   chan screenFrame
	status   atomic.Int32
	done     atomic.Bool
	encoded  atomic.Uint32
	feedback atomic.Bool
	stop     chan struct{}
	stopOnce sync.Once
}

func screenAllowed(room *livekit.Room) bool {
	var metadata struct {
		ShareHolder string `json:"shareHolder"`
	}
	if json.Unmarshal([]byte(room.Metadata()), &metadata) != nil || metadata.ShareHolder != room.LocalParticipant.Identity() {
		return false
	}
	permission := room.LocalParticipant.Permissions()
	if permission == nil || !permission.CanPublish {
		return false
	}
	if len(permission.CanPublishSources) == 0 {
		return true
	}
	for _, source := range permission.CanPublishSources {
		if source == protocol.TrackSource_SCREEN_SHARE {
			return true
		}
	}
	return false
}

func (share *screenShare) run(s *session, room *livekit.Room, width, height C.int) {
	defer func() {
		share.done.Store(true)
		if share.status.Load() >= 0 {
			share.status.Store(-3)
		}
	}()
	allowed := time.NewTicker(100 * time.Millisecond)
	defer allowed.Stop()
	deadline := time.NewTimer(4 * time.Second)
	defer deadline.Stop()
	for !screenAllowed(room) {
		select {
		case <-share.stop:
			return
		case <-s.stopped:
			return
		case <-deadline.C:
			share.status.Store(-4)
			return
		case <-allowed.C:
		}
	}
	select {
	case <-share.stop:
		return
	case <-s.stopped:
		return
	default:
	}
	capture := C.NwScreenCaptureOpen(C.uint32_t(s.id), width, height)
	if capture == nil {
		share.status.Store(-1)
		return
	}
	defer C.NwScreenCaptureClose(capture)
	track, err := livekit.NewLocalSampleTrack(webrtc.RTPCodecCapability{
		MimeType: webrtc.MimeTypeH264, ClockRate: 90000,
		SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
	}, livekit.WithRTCPHandler(func(packet rtcp.Packet) {
		switch packet.(type) {
		case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
			share.feedback.Store(true)
		}
	}))
	if err != nil {
		share.status.Store(-5)
		return
	}
	defer track.Close()
	var publication *livekit.LocalTrackPublication
	defer func() {
		if publication != nil {
			_ = room.LocalParticipant.UnpublishTrack(publication.SID())
		}
	}()
	var header []byte
	var previousPTS int64
	var previousSentAt time.Time
	needKey := true
	var lastKeyRequest time.Time
	requestKey := func(now time.Time) {
		if now.Sub(lastKeyRequest) < screenKeyRequestInterval || C.NwScreenCaptureState(capture) != 1 {
			return
		}
		lastKeyRequest = now
		C.NwScreenRequestKeyFrame(capture)
	}
	var previousSequence, previousEncoded, sent, skipped uint32
	var maxQueueAge, maxFrameGap time.Duration
	var previousFrameAt time.Time
	lastReport := time.Time{}
	for {
		select {
		case <-share.stop:
			return
		case <-s.stopped:
			return
		case now := <-allowed.C:
			state := int32(C.NwScreenCaptureState(capture))
			if state < 0 {
				share.status.Store(state)
				return
			}
			if !screenAllowed(room) {
				share.status.Store(-4)
				return
			}
			if needKey || share.feedback.Swap(false) {
				requestKey(now)
			}
			if state == 1 {
				if lastReport.IsZero() {
					lastReport = now
				} else if elapsed := now.Sub(lastReport); elapsed >= 5*time.Second {
					encoded := share.encoded.Load()
					C.NwScreenLogStats(C.uint(elapsed.Milliseconds()), C.uint(encoded-previousEncoded),
						C.uint(sent), C.uint(skipped), C.uint(maxQueueAge.Milliseconds()), C.uint(maxFrameGap.Milliseconds()))
					lastReport, previousEncoded, sent, skipped, maxQueueAge, maxFrameGap = now, encoded, 0, 0, 0, 0
				}
			}
		case frame := <-share.frames:
			if frame.flags&codecData != 0 && frame.flags&syncFrame == 0 {
				header = frame.data
				continue
			}
			if C.NwScreenCaptureState(capture) != 1 || !screenAllowed(room) {
				continue
			}
			now := time.Now()
			age := now.Sub(frame.queuedAt)
			maxQueueAge = max(maxQueueAge, age)
			if !previousFrameAt.IsZero() {
				maxFrameGap = max(maxFrameGap, frame.queuedAt.Sub(previousFrameAt))
			}
			previousFrameAt = frame.queuedAt
			if previousSequence != 0 && frame.sequence != previousSequence+1 {
				skipped += frame.sequence - previousSequence - 1
				needKey = true
			}
			previousSequence = frame.sequence
			key := frame.flags&syncFrame != 0
			if age > maxScreenQueueAge || (needKey && !key) {
				needKey = true
				skipped++
				requestKey(now)
				continue
			}
			if publication == nil {
				publication, err = room.LocalParticipant.PublishTrack(track, &livekit.TrackPublicationOptions{
					Name: "harmony-screen", Source: protocol.TrackSource_SCREEN_SHARE,
					VideoWidth: int(width), VideoHeight: int(height),
				})
				if err != nil {
					share.status.Store(-5)
					return
				}
			}
			if !track.IsBound() {
				needKey = true
				skipped++
				requestKey(now)
				continue
			}
			if key && len(header) != 0 {
				data := make([]byte, 0, len(header)+len(frame.data))
				data = append(data, header...)
				frame.data = append(data, frame.data...)
			}
			duration := screenFrameTime
			if !previousSentAt.IsZero() {
				// Preserve real gaps in the RTP timeline, including after idle or frame drops.
				if gap := frame.queuedAt.Sub(previousSentAt); gap > 0 {
					duration = gap
				}
				// Prefer encoder PTS when it agrees with the monotonic clock.
				const maximumClockDifference = 250 * time.Millisecond
				if elapsed := frame.pts - previousPTS; previousPTS >= 0 && elapsed > 0 &&
					elapsed <= (duration+maximumClockDifference).Microseconds() {
					ptsDuration := time.Duration(elapsed) * time.Microsecond
					if ptsDuration >= duration-maximumClockDifference {
						duration = ptsDuration
					}
				}
			}
			previousSentAt, previousPTS = frame.queuedAt, frame.pts
			if err := track.WriteSample(media.Sample{Data: frame.data, Duration: duration}, nil); err != nil {
				share.status.Store(-5)
				return
			}
			needKey = false
			sent++
			if share.status.Swap(1) == 0 {
				C.NwScreenLogFirstFrame()
			}
		}
	}
}

//export NwStartScreen
func NwStartScreen(handle C.uint32_t, width, height C.int) C.int {
	s := find(handle)
	if s == nil || s.phase.Load() != 1 || width < 2 || height < 2 || width > 1280 || height > 1280 {
		return -1
	}
	room := s.room.Load()
	if room == nil {
		return -1
	}
	share := &screenShare{frames: make(chan screenFrame, 8), stop: make(chan struct{})}
	for {
		previous := s.screen.Load()
		if previous != nil && !previous.done.Load() {
			return -1
		}
		if s.screen.CompareAndSwap(previous, share) {
			break
		}
	}
	go share.run(s, room, width, height)
	return 0
}

//export NwScreenStatus
func NwScreenStatus(handle C.uint32_t) C.int {
	if s := find(handle); s != nil {
		if share := s.screen.Load(); share != nil {
			return C.int(share.status.Load())
		}
	}
	return -1
}

//export NwStopScreen
func NwStopScreen(handle C.uint32_t) {
	if s := find(handle); s != nil {
		if share := s.screen.Load(); share != nil {
			share.stopOnce.Do(func() { close(share.stop) })
		}
	}
}

//export NwScreenFrame
func NwScreenFrame(handle C.uint32_t, bytes unsafe.Pointer, size, flags C.int, pts C.int64_t) {
	if s := find(handle); s != nil && size > 0 && size <= 4*1024*1024 {
		if share := s.screen.Load(); share != nil && share.status.Load() >= 0 {
			frame := screenFrame{flags: int(flags), pts: int64(pts), queuedAt: time.Now()}
			if frame.flags&codecData == 0 || frame.flags&syncFrame != 0 {
				frame.sequence = share.encoded.Add(1)
			}
			if len(share.frames) >= cap(share.frames) {
				return
			}
			frame.data = C.GoBytes(bytes, size)
			select {
			case share.frames <- frame:
			default:
			}
		}
	}
}
