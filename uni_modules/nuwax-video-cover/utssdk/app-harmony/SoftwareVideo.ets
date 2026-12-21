import fs from '@ohos.file.fs';
import { ffmpegSession, ffmpegSessionExecute, abstractSessionGetReturnCode, cancelSession, setSessionHistorySize } from '@ohos/ffmpeg-kit';

// 只接收本模块生成的沙箱文件。禁用网络、播放列表、附加轨道和命令行字符串解析。
let active = 0;
let converting = false;

function run(input: string, output: string, cover: boolean): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (active !== 0) { resolve(false); return; }
    const args: string[] = ['-nostdin', '-loglevel', 'quiet', '-n', '-protocol_whitelist', 'file',
      '-f', 'mov', '-threads', '2', '-i', input, '-map', '0:v:0', '-map_metadata', '-1', '-map_chapters', '-1',
      '-filter_threads', '1'];
    if (cover) {
      args.push('-an', '-frames:v', '1', '-vf', 'scale=320:320:force_original_aspect_ratio=decrease',
        '-c:v', 'mjpeg', '-threads', '1', '-q:v', '4', '-update', '1');
    } else {
      args.push('-map', '0:a:0?', '-vf', 'scale=min(1280\\,iw):min(1280\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2',
        '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-threads', '2',
        '-c:a', 'aac', '-ac', '2', '-b:a', '128k');
    }
    try {
      setSessionHistorySize(2);
      const id = ffmpegSession(args.concat([output])).get('sessionId') as number;
      if (!(id > 0)) { resolve(false); return; }
      active = id;
      converting = !cover;
      let cancelled = false;
      const timer = setTimeout(() => {
        cancelled = true;
        try { cancelSession(id); } catch (_) {}
      }, cover ? 5000 : 90000);
      ffmpegSessionExecute(id, () => {
        clearTimeout(timer);
        if (active === id) active = 0;
        try {
          resolve(!cancelled && abstractSessionGetReturnCode(id) === 0 && fs.statSync(output).size > 0);
        } catch (_) { resolve(false); }
      });
    } catch (_) { active = 0; resolve(false); }
  });
}

export async function softwareFrame(input: string, output: string): Promise<boolean> {
  return await run(input, output, true);
}

export async function softwareMovie(input: string, output: string): Promise<boolean> {
  if (active !== 0 && !converting) {
    for (let i = 0; i < 60 && active !== 0; i++) {
      await new Promise<void>((resolve) => { setTimeout(() => resolve(), 100); });
    }
  }
  return await run(input, output, false);
}
