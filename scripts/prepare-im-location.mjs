import { copyFileSync, existsSync } from 'node:fs';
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
// iOS WKWebView 仅允许读取 HTML 所在目录，桥接脚本需要放在同一目录。
copyFileSync(fileURLToPath(new URL('../static/uni.webview.1.5.5.js', import.meta.url)), join(target, 'uni.webview.1.5.5.js'));
