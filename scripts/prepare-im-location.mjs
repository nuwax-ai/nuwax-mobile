import { copyFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const target = fileURLToPath(new URL('../static/app/im-location/', import.meta.url));
const plugin = 'plugins/uniapp-cli-vite/node_modules/vue';
const vue = [
  process.env.HX_APP_ROOT && join(process.env.HX_APP_ROOT, plugin),
  process.env.HBUILDERX_PLUGINS && join(process.env.HBUILDERX_PLUGINS, 'uniapp-cli-vite/node_modules/vue'),
  join(process.execPath, '../../..', plugin),
  join('C:/Program Files/HBuilderX', plugin),
  join('D:/HBuilderX', plugin),
  join('/Applications/HBuilderX.app/Contents/HBuilderX', plugin),
  process.env.HX_HOME && join(process.env.HX_HOME, plugin),
].find(dir => dir && existsSync(join(dir, 'dist/vue.runtime.global.prod.js')));
if (!vue) throw new Error('Set HX_APP_ROOT to the HBuilderX directory containing plugins/uniapp-cli-vite.');
copyFileSync(join(vue, 'dist/vue.runtime.global.prod.js'), join(target, 'vue.runtime.global.prod.js'));
copyFileSync(join(vue, 'LICENSE'), join(target, 'vue.LICENSE'));
// 清理旧版本生成的副本，地图复用 static 根目录的桥接脚本。
rmSync(join(target, 'uni.webview.1.5.5.js'), { force: true });
