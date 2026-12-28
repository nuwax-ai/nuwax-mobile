import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';

// HBuilderX and Hvigor use the password encryption material beside the .p12.
export function signingCipher(directory, studio = process.env.DEVECO_HOME) {
  const sdk = join(studio, 'tools/hvigor/hvigor/src');
  const require = createRequire(import.meta.url);
  const daemon = require(join(sdk, 'base/daemon/const/daemon-const.js'));
  daemon.DEFAULT_DAEMON_META_PATH = join(directory, 'material');
  const paths = require(join(sdk, 'common/const/path-const.js'));
  paths.HVIGOR_PROJECT_ROOT_DIR = homedir();
  paths.HVIGOR_PROJECT_WRAPPER_HOME = join(homedir(), 'hvigor');
  paths.HVIGOR_PROJECT_CACHE_PATH = join(homedir(), '.hvigor');
  const { SessionIdHelper } = require(join(sdk, 'base/daemon/session/session-id.js'));
  const fail = () => { throw new Error('无法读取 DevEco 签名加密材料'); };
  const logger = { debug() {}, errorMessageExit: fail, printErrorExit: fail };
  SessionIdHelper.key = SessionIdHelper.getKey(daemon.DEFAULT_DAEMON_META_PATH, logger);
  return {
    decrypt: value => SessionIdHelper.decryptPwd(value, logger),
    encrypt: value => SessionIdHelper.encryptPwd(value, logger).toUpperCase(),
  };
}
