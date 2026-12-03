import { readFileSync } from 'node:fs';

const [first, second] = process.argv.slice(2);
const manifestOnly = first === '--manifest-only';
const manifest = (manifestOnly ? second : first) ?? new URL('../manifest.json', import.meta.url);
const override = manifestOnly ? '' : (process.env.NUWAX_VAPOR ?? '').trim().toLowerCase();

if (['1', 'true', 'yes', 'on'].includes(override)) {
  console.log('vapor');
} else if (['0', 'false', 'no', 'off'].includes(override)) {
  console.log('vdom');
} else if (!override) {
  const source = JSON.parse(readFileSync(manifest, 'utf8'));
  console.log(source['uni-app-x']?.vapor === true ? 'vapor' : 'vdom');
} else {
  throw new Error('NUWAX_VAPOR 应设为 1 或 0');
}
