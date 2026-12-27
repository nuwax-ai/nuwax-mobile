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
