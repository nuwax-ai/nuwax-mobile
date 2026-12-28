// macOS 的 JBR 从标准输入解析参数，口令不会出现在进程参数、文件或构建日志里。
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signingCipher } from '../../harmony-signing-cipher.mjs';

const [input, output] = process.argv.slice(2);
const home = process.env.NUWAX_CI_HOME;
const signing = join(home, 'signing');
const tool = join(home, 'manifest-tool/manifest-sign-tool-1.0.0.jar');
const saved = JSON.parse(readFileSync(join(signing, 'material/nuwax-hbuilderx-passwords.json'), 'utf8'));
const cipher = signingCipher(signing);
const store = cipher.decrypt(saved.storePassword);
const key = cipher.decrypt(saved.keyPassword);

for (const operation of ['sign', 'verify']) {
  const args = ['-jar', tool, '-operation', operation,
    '-keystore', join(signing, 'nuwax-signing-harmony.p12'), '-keystorepasswd', store];
  if (operation === 'sign') {
    args.push('-mode', 'localjks', '-inputFile', input, '-outputFile', output,
      '-keyaliaspasswd', key, '-privatekey', 'nuwax-harmony');
  } else {
    args.push('-inputFile', output);
  }
  const run = spawnSync(join(process.env.JAVA_HOME, 'bin/java'), ['@/dev/stdin'], {
    input: args.map(value => JSON.stringify(value)).join('\n') + '\n',
    encoding: 'utf8', timeout: 60000,
  });
  if (run.status !== 0 || !run.stdout.includes(operation + ' result: success')) {
    throw new Error('华为安装清单工具执行失败，请检查发布证书、签名材料及工具目录。步骤 ' + operation);
  }
  console.log('华为安装清单 ' + operation + ' 校验通过');
}
