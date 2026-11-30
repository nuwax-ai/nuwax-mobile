import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export function harmonyVoipSource(source) {
  return {
    name: 'nuwax-harmony-voip-source',
    apply: 'build',
    generateBundle() {
      // HBuilderX copies the UTS module into the native project, outside the app's www assets.
      this.emitFile({
        type: 'asset',
        fileName: 'uni_modules/nuwax-voip/nuwax-build-source.json',
        source: JSON.stringify({ source }),
      });
    },
  };
}

export default function config() {
  // Use the same uni plugin as HBuilderX's default Vite config.
  const require = createRequire(resolve(process.env.UNI_CLI_CONTEXT ?? import.meta.dirname, 'package.json'));
  const uni = require('@dcloudio/vite-plugin-uni').default;
  return {
    plugins: [
      uni(),
      process.env.UNI_PLATFORM === 'app-harmony' && harmonyVoipSource(process.env.UNI_INPUT_DIR),
    ],
  };
}
