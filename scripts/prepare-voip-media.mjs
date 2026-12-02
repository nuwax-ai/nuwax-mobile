import { build } from 'esbuild';
import { mkdir, copyFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function prepareVoipMedia(out = join(root, 'static/app/voip')) {
  await mkdir(out, { recursive: true });
  await build({ entryPoints: [join(root, 'scripts/voip-dev/media.mjs')],
    outfile: join(out, 'media.js'), bundle: true, format: 'iife', target: 'es2020', minify: true });
  await copyFile(join(root, 'scripts/voip-dev/media.html'), join(out, 'media.html'));
  await writeFile(join(out, 'versions.json'), JSON.stringify({ livekitClient: '2.23.0', generatedBy: 'scripts/prepare-voip-media.mjs' }) + '\n');
  console.log('[voip] ArkWeb media assets generated (LiveKit JS 2.23.0)');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await prepareVoipMedia();
