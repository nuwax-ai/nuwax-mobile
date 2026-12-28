import { execFileSync } from 'node:child_process';
import { it } from 'vitest';

it('keeps local Release builds on development signing and out of tester and store outputs', () => {
  execFileSync(/* @test-inputs scripts/packaging/ios/package-ios.sh */ 'python3', ['-c', `
from pathlib import Path
import os, shutil, subprocess, tempfile
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    script = root / 'scripts/packaging/ios/package-ios.sh'
    script.parent.mkdir(parents=True)
    shutil.copyfile('scripts/packaging/ios/package-ios.sh', script)
    # Stop at the simulated build, before signing or packaging.
    for name, body in [('python3', 'echo 5.34'), ('xcodebuild', 'echo "$@"; exit 42')]:
        stub = root / name
        stub.write_text('#!/bin/sh\\n'+body+'\\n')
        stub.chmod(0o755)
    env = dict(HOME=tmp, PATH=tmp+':/usr/bin:/bin', DCLOUD_APPKEY='test', IOS_DEVELOPMENT_TEAM='test',
               IOS_PROVISIONING_PROFILE_UUID='test', NUWAX_IOS_PUSH_PROVIDER='apns',
               UNIAPPX_SDK_ROOT=tmp, NUWAX_IOS_STANDALONE='1')
    def run(**flags):
        return subprocess.run(['bash', script], env={**env, **flags}, text=True, capture_output=True)
    for flag, config, host in [('0','Debug','tester'), ('1','Release','perf')]:
        result = run(NUWAX_IOS_PERF=flag)
        assert result.returncode == 42, result.stderr
        assert '-configuration '+config+' ' in result.stdout
        assert 'ios-host-'+host+'-derived' in result.stdout
        assert 'CODE_SIGN_IDENTITY=Apple Development' in result.stdout
    mixed = run(NUWAX_IOS_PERF='1', NUWAX_IOS_FORMAL='1')
    assert mixed.returncode == 1 and '性能包不能混用' in mixed.stderr
`]);
});
