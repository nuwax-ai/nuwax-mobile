#!/usr/bin/env python3
"""Generate native incoming-call sounds from the shared ringtone and localize Android channels."""
import shutil
import struct
import subprocess
import sys
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / 'device'))
from android_resources import RESOURCE_PATH, localized_labels

source = Path(__file__).resolve().parents[2]
ffmpeg = shutil.which('ffmpeg')
if ffmpeg is None:
    sys.exit('Install ffmpeg to regenerate the native VoIP ringtones')

ringtone = source / 'static/ringtones/ringtone.m4a'
rate = 22050
frames = subprocess.check_output([
    ffmpeg, '-v', 'error', '-nostdin', '-i', str(ringtone), '-map', '0:a:0',
    '-ac', '1', '-ar', str(rate), '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1',
])
android_tone = source / RESOURCE_PATH / 'raw/nuwax_voip_ring.wav'
android_tone.parent.mkdir(parents=True, exist_ok=True)
with wave.open(str(android_tone), 'wb') as audio:
    audio.setnchannels(1)
    audio.setsampwidth(2)
    audio.setframerate(rate)
    audio.writeframes(frames)


# iOS sends one notification sound. Six copies of the phrase must total less than 30 seconds.
ios_frames = bytearray(frames[:(rate * 495 // 100) * 2])
fade_frames = min(rate // 100, len(ios_frames) // 4)
for index in range(fade_frames):
    for offset in (index * 2, len(ios_frames) - (index + 1) * 2):
        value, = struct.unpack_from('<h', ios_frames, offset)
        struct.pack_into('<h', ios_frames, offset, round(value * index / fade_frames))
ios_tone = source / 'uni_modules/nuwax-voip/utssdk/app-ios/Resources/nuwax_voip_ring.caf'
ios_tone.parent.mkdir(parents=True, exist_ok=True)
subprocess.run(
    [ffmpeg, '-v', 'error', '-nostdin', '-f', 's16le', '-ac', '1', '-ar', str(rate), '-i', 'pipe:0',
     '-c:a', 'adpcm_ima_qt', '-fflags', '+bitexact', '-flags:a', '+bitexact', '-f', 'caf', '-y', str(ios_tone)],
    input=ios_frames * 6, check=True,
)
print('Generated Android PCM WAV and iOS IMA4 CAF from ' + str(ringtone))

for path, data in localized_labels(source).items():
    destination = source / RESOURCE_PATH / path
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(data)
print('Generated native call notification labels from the four mobile locales')
