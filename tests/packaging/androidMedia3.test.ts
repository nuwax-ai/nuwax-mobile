import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("restores stripped 5.34 players once and preserves other SDK versions", () => {
  const output = execFileSync(/* @test-inputs scripts/packaging/android/configure_app.py scripts/local_base_paths.py manifest.json */ "python3", ["-c", `
import json, os, runpy, tempfile
from pathlib import Path
with tempfile.TemporaryDirectory() as root:
    def configure(sdk, deps):
        project = Path(root) / ("Android-uni-app-x-SDK@15179-" + sdk) / "uniappxnativepackage"
        os.environ["ANDROID_ESP_PROJECT"] = str(project)
        configure_deps = runpy.run_path("scripts/packaging/android/configure_app.py")["configure_remote_deps"]
        gradle = project / "app/build.gradle"
        gradle.parent.mkdir(parents=True)
        gradle.write_text("dependencies {\\n" + deps + "}\\n")
        configure_deps(gradle)
        configure_deps(gradle)
        return sorted(line.strip() for line in gradle.read_text().splitlines() if "androidx.media3:" in line)
    print(json.dumps([configure("5.34", ""), configure("5.35", 'implementation "androidx.media3:media3-exoplayer:1.9.0"\\n')]))
`], { encoding: "utf8", env: { ...process.env, DCLOUD_APPKEY: "test" } });
  const [restored, preserved] = JSON.parse(output.trim().split("\n").pop()!);
  expect(restored).toEqual([
    'implementation "androidx.media3:media3-exoplayer-hls:1.8.0"',
    'implementation "androidx.media3:media3-exoplayer:1.8.0"',
  ]);
  expect(preserved).toEqual(['implementation "androidx.media3:media3-exoplayer:1.9.0"']);
});

it("refreshes the isolated SDK modules and rejects a stale cache when a removed component is required", () => {
  execFileSync(/* @test-inputs scripts/packaging/android/configure_app.py */ "python3", ["-c", `
import os, runpy, tempfile
from pathlib import Path
with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    project = root/'out/perf-packages/work/android/Android-uni-app-x-SDK@15179-5.34/uniappxnativepackage'
    gradle = project/'app/build.gradle'
    gradle.parent.mkdir(parents=True)
    original = """exclude: ['**/uni-live-pusher-release.aar', '**/uni-canvas-component-release.aar', '**/uni-facialVerify-*.aar']
    'io.dcloud.canvas.CanvasComponent' +
    'DCloudUniAd.AdComponent' +
    'DCloudUniVerify.UniVerifyExtApiPagesRegister' +
    'DCloudUniLivePlayer.UniLivePlayerExtApiComponentsRegister' +
    implementation "com.qiniu:qplayer2-core:1.5.0"
    implementation "com.google.mlkit:barcode-scanning:17.2.0"
    implementation "androidx.media3:media3-exoplayer:1.8.0"
"""
    gradle.write_text(original)
    os.environ.update(ANDROID_ESP_PROJECT=str(project), APP_RESOURCES_DIR=temp, NUWAX_ANDROID_PERF='0')
    ns = runpy.run_path("scripts/packaging/android/configure_app.py")
    ns["configure_perf_modules"].__globals__['PROJECT_ROOT'] = root
    def configure():
        ns['patch_sdk_libs_excludes'](gradle)
        ns['configure_perf_modules']()
    configure()
    assert gradle.read_text() == original
    os.environ['NUWAX_ANDROID_PERF'] = '1'
    configure()
    configure()
    result = gradle.read_text()
    assert 'qplayer' not in result and 'DCloudUniLivePlayer' not in result
    assert 'DCloudUniAd' not in result and 'ms-sdk_' in result and 'wind-common' in result
    assert 'uni-canvas-component-release' not in result and 'io.dcloud.canvas.CanvasComponent' in result
    assert result.count('uni-live-player-release.aar') == 1 and 'media3-exoplayer' in result
    assert result.count('barcode-scanning:17.3.0') == 1 and 'barcode-scanning:17.2.0' not in result
    assert result.count('sdk-prod-channel-getui:3.3.7.58976') == 1
    assert 'APSecuritySDK-DeepSec-' in result and 'uni-payment-alipay' not in result
    assert 'DCloudUniVerify' not in result and 'uni-verify-release' in result and 'GY-*.aar' in result
    for api in ['createLivePlayerContext()', 'facialRecognitionVerify()', 'getUniverifyManager()']:
        (root/'page.kt').write_text(api)
        try: configure()
        except SystemExit: pass
        else: raise AssertionError('removed a required module')
`], { env: { ...process.env, DCLOUD_APPKEY: "test" }, stdio: "pipe" });
});
