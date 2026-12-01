#!/usr/bin/env python3
"""Generate native incoming-call WAVs from the shared ringtone and localize Android channels."""
import io
import shutil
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
wav = io.BytesIO()
with wave.open(wav, 'wb') as audio:
    audio.setnchannels(1)
    audio.setsampwidth(2)
    audio.setframerate(rate)
    audio.writeframes(frames)
for relative_path in (
    RESOURCE_PATH / 'raw/nuwax_voip_ring.wav',
    Path('uni_modules/nuwax-voip/utssdk/app-ios/Resources/nuwax_voip_ring.wav'),
):
    target = source / relative_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(wav.getvalue())
print('Generated Android and iOS incoming-call WAVs from ' + str(ringtone))

for path, data in localized_labels(source).items():
    destination = source / RESOURCE_PATH / path
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(data)
print('Generated native call notification labels from the four mobile locales')
