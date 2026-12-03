#!/usr/bin/env python3
"""Prepare an independent Android QA project for HBuilderX cloud packaging."""
import argparse
import json
import shutil
import subprocess
from pathlib import Path

qa = Path(__file__).resolve().parent
repo = qa.parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("destination", type=Path, help="new project directory outside the repository")
args = parser.parse_args()
dest = args.destination.expanduser().resolve()
if dest.exists() or dest.is_relative_to(repo):
    parser.error("请指定仓库外尚不存在的目录")
offline = repo / "static/app/offline-h5"
if not (offline / "offline-h5-resources.json").exists():
    parser.error("请先在业务仓执行 pnpm offline-h5:prepare")
voip = repo / "static/app/voip"
if not (voip / "media.js").exists():
    parser.error("请先执行 node scripts/prepare-voip-media.mjs")
client = """AndroidManifest.xml App.uvue main.uts manifest.json pages.json package.json
platformConfig.json vite.config.mjs uni.scss index.html components constants features hooks pages
servers static styles subpackages types uni_modules utils""".split()
paths = subprocess.check_output(["git", "ls-files", "-z", "--", *client], cwd=repo).split(b"\0")
dest.mkdir(parents=True)
for raw in filter(None, paths):
    path = Path(raw.decode())
    if "uniCloud" in path.parts or path.parts[:2] in {
        ("uni_modules", "uni-stat"), ("uni_modules", "nuwax-bugly"),
    }:
        continue
    target = dest / path
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(repo / path, target)
shutil.copytree(voip, dest / "static/app/voip", dirs_exist_ok=True)
shutil.copytree(offline, dest / "static/app/offline-h5", dirs_exist_ok=True)
shutil.copytree(qa / "cloud-plugin", dest / "uni_modules/nuwax-local-crash")

def replace_once(path, old, new):
    file = dest / path
    source = file.read_text()
    if source.count(old) != 1:
        raise ValueError(f"验证工程配置与业务源码不匹配: {path}")
    file.write_text(source.replace(old, new))

manifest = dest / "manifest.json"
config = json.loads(manifest.read_text())
config.update(name="Nuwax 三星验证", appid="__UNI__D0EE411")
config["app-android"]["distribute"].update(packagename="com.nuwax.qa.samsungcrash", schemes="nuwax-crash-qa")
config["uniStatistics"] = {"enable": False}
manifest.write_text(json.dumps(config, ensure_ascii=False, indent=2) + "\n")
replace_once("constants/config.uts", 'DEFAULT_API_BASE_URL = "https://agent.nuwax.com";',
             'DEFAULT_API_BASE_URL = TEST_PUSH_API_ORIGIN;')
# The source branch also starts Uni Statistics explicitly after privacy consent.
(dest / "utils/androidUniStat.uts").write_text(
    "export function startAndroidUniStat(): void {}\n"
    "export function reportAndroidUniStat(_name: string, _options: any | null = null): void {}\n"
)
(dest / "utils/crashDiagnostics.uts").write_text(
    "export function isCrashDiagnosticsAvailable(): boolean { return false }\n"
    "export function isCrashDiagnosticsAllowed(): boolean { return false }\n"
    "export function setCrashDiagnosticsAllowed(_allowed: boolean): boolean { return false }\n"
    "export function startCrashDiagnostics(): void {}\n"
)
(dest / "utils/crashDiagnosticsNative.uts").unlink()
about = "subpackages/pages/about-nuwax/about-nuwax.uvue"
replace_once(about, '<script setup lang="uts">', '<script setup lang="uts">\n'
             '  import { openLocalCrashReports } from "@/uni_modules/nuwax-local-crash";\n'
             '  const handleCrashReports = () => { openLocalCrashReports(); };')
replace_once(about, '<!-- 隐私协议 -->', '<view class="row-item" @click="handleCrashReports">'
             '<text class="row-title">本地崩溃日志</text></view>\n      <!-- 隐私协议 -->')
print(dest)
