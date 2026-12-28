/**
 * 嵌套编译输出隔离。
 *
 * App 编译时 vite.config.mjs 会同步触发离线 H5 重建（build-offline-h5.mjs）。
 * 若嵌套编译直接继承外层 HBuilderX 编译子进程的 stdout/stderr，HBuilderX 会按行
 * 识别到其中的 `DONE  Build complete.`，误以为外层 App 编译已经完成并立刻 kill 外层
 * 离线编译进程——App 产物目录（unpackage/dist/build/app-*）只留下空目录，随后云打包
 * 上传空资源包，服务端报「打包参数无法解析，应用资源包中未包含文件 manifest.json」。
 *
 * 这里统一给嵌套输出加前缀，并在 HBuilderX 用于判定编译状态/错误的短语中间插入
 * 零宽空格，既保留日志可读性，也不会再触发外层的编译状态机。
 */
const HX_SESSION_MARKERS = [
  'Build complete.',
  'hot updated',
  'DONE  Restart required.',
  'Build failed with errors.',
  'Build optimizing',
  '开始差量编译...',
  '正在差量编译...',
  '正在编译中...',
  'Compiling...',
  '本次代码变更，编译结果未发生变化，跳过同步手机端程序文件。',
  'The compilation outcome remains unchanged; there is no need to synchronize.',
  '%HXRunUniAPPPluginName%',
  '%AndroidClassStart%',
  '%AndroidClassEnd%',
  'DeprecationWarning: The legacy HTTP parser is deprecated',
  'LibSass 的二进制文件',
];

export function sanitizeCompileOutput(line) {
  let text = String(line);
  for (const marker of HX_SESSION_MARKERS) {
    if (!text.includes(marker)) continue;
    const cut = Math.max(1, Math.floor(marker.length / 2));
    text = text.split(marker).join(marker.slice(0, cut) + '\u200b' + marker.slice(cut));
  }
  return `[offline-h5] ${text}`;
}

/** 外层 HBuilderX App 编译会话的环境变量，不能透传给嵌套的 H5 编译。 */
const HX_SESSION_ENV_KEYS = [
  'UNI_APP_PLATFORM',
  'UNI_APP_PACK_TYPE',
  'UNI_COMPILE_TARGET',
  'UNI_APPID',
  'UNI_HBUILDERX_LANGID',
  'UNI_SOCKET_HOSTS',
  'UNI_SOCKET_PORT',
  'UNI_SOCKET_ID',
  'UNI_CLI_LAUNCH_PAGE_PATH',
  'UNI_CLI_LAUNCH_PAGE_QUERY',
  'UNI_OUTPUT_DIR',
  'UNI_INPUT_DIR',
  'UNI_PLATFORM',
  'UNI_UTS_PLATFORM',
  'UNI_APP_X_DOM2',
  'UNI_MINIMIZE',
  'UNI_SUBPACKGE',
  'HX_RUN_DEVICE_TYPE',
  'HX_DEPENDENCIES_DIR',
];

export function nestedCompilerEnv(baseEnv, overrides = {}) {
  const env = { ...baseEnv };
  for (const key of HX_SESSION_ENV_KEYS) delete env[key];
  return { ...env, ...overrides };
}
