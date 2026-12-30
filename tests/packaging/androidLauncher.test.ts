import { execFileSync } from "node:child_process";
import { it } from "vitest";

it("离线宿主首次配置、复用旧跳板和更换包名时均使用同一业务入口", () => {
  execFileSync(/* @test-inputs scripts/packaging/android/configure_app.py scripts/packaging/android/MainActivity.kt scripts/packaging/android/ConversationPageRestore.java scripts/local_base_paths.py manifest.json */ "python3", ["-c", `
import os, runpy, tempfile
from pathlib import Path
with tempfile.TemporaryDirectory() as tmp:
    os.environ["ANDROID_ESP_PROJECT"] = tmp
    sources = Path(tmp) / "app/src/main/java"
    template = Path("scripts/packaging/android/MainActivity.kt").read_text()
    restore = Path("scripts/packaging/android/ConversationPageRestore.java").read_text()
    old = sources / "com/example/uniappx_native_package/MainActivity.kt"
    old.parent.mkdir(parents=True)
    old.write_text("package com.example.uniappx_native_package")
    for bundle in ("com.nuwax.app", "com.nuwax.app", "com.nuwax.qa.localcrash"):
        os.environ["ANDROID_BUNDLE_ID"] = bundle
        configure = runpy.run_path("scripts/packaging/android/configure_app.py")["relocate_main_activity"]
        configured = sources.joinpath(*bundle.split("."), "MainActivity.kt")
        if configured.exists():
            configured.write_text("package com.nuwax.app\\n// old launcher")
        configure()
        configure()
        assert list(sources.rglob("MainActivity.kt")) == [configured]
        helper = configured.with_name("ConversationPageRestore.java")
        assert list(sources.rglob("ConversationPageRestore.java")) == [helper]
        assert helper.read_text() == restore.replace("package com.nuwax.app;", "package " + bundle + ";", 1)
        assert configured.read_text() == template.replace("package com.nuwax.app", "package " + bundle, 1)
`], { env: { ...process.env, DCLOUD_APPKEY: "fixture" } });
});
