"""一次导出本地打包资源，生成可独立安装的 Release 性能包。"""
import argparse
import fcntl
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from check_sdk import MANIFEST, ROOT, check_export

OUT = ROOT / "out/perf-packages"


def stamp(file):
    try:
        stat = file.stat()
        return stat.st_ino, stat.st_mtime_ns, stat.st_ctime_ns
    except FileNotFoundError:
        return None


def package(target, serial, plan):
    platforms = ("android", "ios") if target == "both" else (target,)
    publish = "app" if target == "both" else f"app-{target}"
    export = ["bash", "scripts/hx-cli.sh", "publish", publish, "--type", "appResource", "--project", str(ROOT)]
    if target == "android":
        export = ["bash", "scripts/packaging/export_local.sh", "android"]
    version = subprocess.check_output(["node", "scripts/resolve-package-profile.mjs", "locked-sdk"],
                                      cwd=ROOT, text=True).strip()
    print(f"SDK {version} · {' '.join(export)}", flush=True)
    print(("串行" if serial else "并行") if target == "both" else "单端", *platforms, "Release", flush=True)
    if plan:
        return 0
    if target != "android" and (ROOT / ".git").is_file():
        raise SystemExit("请在已导入 HBuilderX 的主工程执行，临时 worktree 仅支持 Android 单端构建或 --plan")
    OUT.mkdir(parents=True, exist_ok=True)
    with (OUT / ".lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("该工程已有性能打包任务运行中") from None
        return build(platforms, export, version, serial)


def build(platforms, export, version, serial):
    folder = Path(tempfile.mkdtemp(prefix=time.strftime("%Y%m%d-%H%M%S-"), dir=OUT))
    print(f"本轮输出 {folder}", flush=True)
    reports = {}
    summary = dict(commit=subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
                   sdk=version, stages=reports)
    work = OUT / "work/android"
    resources = OUT / "work/hx/resources" if platforms == ("android",) else ROOT / "unpackage/resources"
    jobs = {
        "android": ("android/build_store_release.sh", "*.apk", dict(
            NUWAX_ANDROID_PERF="1", NUWAX_ANDROID_PERF_RESOURCES=str(resources / "app-android"),
            SKIP_APP_RESOURCE="1", ANDROID_RELEASE_FORMATS="apk",
            ANDROID_RELEASE_OUTPUT_DIR=str(folder), ANDROID_ESP_WORK=str(work),
            ANDROID_ESP_PROJECT=str(work / "project"))),
        "ios": ("ios/package-ios.sh", "Nuwax-iOS-Perf-*.ipa", dict(
            NUWAX_IOS_PERF="1", NUWAX_IOS_PERF_OUTPUT_DIR=str(folder))),
    }

    def stage(name):
        start = time.monotonic()
        report = reports[name] = {"ok": False}
        try:
            if name == "export":
                files = [resources / f"app-{p}" / MANIFEST for p in platforms]
                before = {f: stamp(f) for f in files}
                subprocess.run(export, cwd=ROOT, check=True)
                for file in files:
                    if not file.is_file() or before[file] == stamp(file):
                        raise ValueError(f"本轮未更新 {file}")
                    check_export(file.read_bytes(), version)
            else:
                script, pattern, flags = jobs[name]
                subprocess.run(["bash", f"scripts/packaging/{script}"], cwd=ROOT, check=True,
                               env={**os.environ, **flags})
                outputs = [p for p in folder.glob(pattern) if not p.is_symlink() and p.is_file()]
                if len(outputs) != 1 or not outputs[0].stat().st_size:
                    raise ValueError(f"本轮缺少唯一有效的 {name} 产物")
                artifact = outputs[0]
                report.update(artifact=artifact.name, bytes=artifact.stat().st_size)
            report["ok"] = True
        except (OSError, subprocess.CalledProcessError, ValueError, KeyError, TypeError) as error:
            print(f"{name} 失败，{error}", flush=True)
        finally:
            report["seconds"] = round(time.monotonic() - start, 2)
        return report["ok"]

    started = time.monotonic()
    try:
        if stage("export"):
            with ThreadPoolExecutor(max_workers=1 if serial else len(platforms)) as pool:
                results = list(pool.map(stage, platforms))
                if all(results):
                    return 0
        return 1
    finally:
        summary["totalSeconds"] = round(time.monotonic() - started, 2)
        (folder / "timings.json").write_text(json.dumps(summary, indent=2) + "\n")
        print(json.dumps(summary, ensure_ascii=False), flush=True)
        if os.environ.get("NUWAX_OUT_SKIP_AUTO_CLEAN") != "1":
            keep = max(1, int(os.environ.get("NUWAX_OUT_KEEP_PACKAGES") or "2"))
            runs = sorted(
                (p for p in OUT.iterdir() if p.is_dir() and re.match(r"^\d{8}-\d{6}-", p.name) and p != folder),
                key=lambda p: (p.stat().st_mtime, p.name),
                reverse=True,
            )
            for old in runs[max(0, keep - 1):]:
                shutil.rmtree(old, ignore_errors=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=("android", "ios", "both"))
    parser.add_argument("--serial", action="store_true", help="内存紧张时串行运行 Gradle 和 Xcode")
    parser.add_argument("--plan", action="store_true", help="仅显示计划，不运行 HBuilderX 或原生构建")
    args = parser.parse_args()
    raise SystemExit(package(args.target, args.serial, args.plan))
