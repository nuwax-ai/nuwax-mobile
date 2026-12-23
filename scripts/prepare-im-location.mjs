import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// 地图依赖在 HBuilderX 扫描资源前即随项目存在，不在编译期间生成。
const target = fileURLToPath(new URL('../static/app/im-location/', import.meta.url));
for (const file of ['vue.runtime.global.prod.js', 'vue.LICENSE']) {
  if (!existsSync(join(target, file))) throw new Error(`[im-location] 缺少地图运行依赖: ${file}`);
}
// 清理旧版本生成的副本，地图复用 static 根目录的桥接脚本。
rmSync(join(target, 'uni.webview.1.5.5.js'), { force: true });
