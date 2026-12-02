#!/usr/bin/env python3
"""Capture local HarmonyOS evidence for an APMS crash or freeze investigation."""

import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
from datetime import datetime
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DEVECO_HDC = Path("/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains/hdc")
FAULT_LOGS = "/data/log/faultlog/faultlogger"
APMS_REPORT = re.compile(r"\bC04707\b.*\breport\s+(?:success|error)\b", re.IGNORECASE)


def run_hdc(command, *args):
    result = subprocess.run([*command, *args], capture_output=True, text=True, errors="replace", timeout=30)
    output = result.stdout.strip()
    if result.returncode or output.startswith("[Fail]") or result.stderr.strip():
        raise RuntimeError(result.stderr.strip() or output or f"hdc exit {result.returncode}")
    return output


def select_device(hdc, requested):
    targets = run_hdc([hdc], "list", "targets").splitlines()
    targets = [target.strip() for target in targets if target.strip() not in ("", "[Empty]")]
    if requested:
        if requested not in targets:
            raise RuntimeError(f"指定设备未在线：{requested}")
        return requested
    if not targets:
        raise RuntimeError("未发现已连接的鸿蒙设备")
    if len(targets) > 1:
        raise RuntimeError("有多台设备在线，请用 --device 指定 hdc list targets 返回的设备")
    return targets[0]


def write_lines(destination, lines):
    destination.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")


def read_hilog(command, lines, *filters):
    # --tail 已经是一次性读取。部分 HarmonyOS 版本拒绝将它与 --exit 组合。
    logs = run_hdc(command, "shell", "hilog", "-z", str(lines), *filters).splitlines()
    if logs and "[CODE:" in logs[0] and not re.match(r"^\d{2}-\d{2} ", logs[0]):
        raise RuntimeError(logs[0])
    return logs


def capture(command, bundle, lines, out, full_hilog, app_pid):
    report = {"bundle": bundle, "host_time": datetime.now().astimezone().isoformat(timespec="seconds"), "warnings": []}
    warnings = report["warnings"]
    try:
        hilog = read_hilog(command, lines)
        bundle_pattern = re.compile(rf"(?<![\w.]){re.escape(bundle)}(?![\w.])")
        app_lines = [line for line in hilog if bundle_pattern.search(line)]
        apms_lines = [line for line in hilog if APMS_REPORT.search(line)]
        write_lines(out / "app-hilog.txt", app_lines)
        write_lines(out / "apms-report.txt", apms_lines)
        if full_hilog:
            write_lines(out / "full-hilog.txt", hilog)
        report.update(hilog_lines=len(hilog), app_hilog_lines=len(app_lines), apms_report_lines=len(apms_lines))
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        warnings.append(f"HiLog：{error}")

    try:
        pid = str(app_pid) if app_pid is not None else run_hdc(command, "shell", "pidof", "-s", bundle)
        if pid and not re.fullmatch(r"[1-9][0-9]*", pid):
            raise RuntimeError("设备未返回有效的进程号")
        uniapp_logs = read_hilog(command, lines, "-T", "JSAPP", "-P", pid) if pid else []
        write_lines(out / "uniapp-hilog.txt", uniapp_logs)
        report.update(uniapp_hilog_pid=int(pid) if pid else None, uniapp_hilog_lines=len(uniapp_logs))
        if not pid:
            warnings.append("uni-app 日志：应用进程已退出，可用 --app-pid 指定复现时记录的进程号")
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        warnings.append(f"uni-app 日志：{error}")

    for key, shell_args in (
        ("device_time", ("date", "+%Y-%m-%dT%H:%M:%S%z")),
        ("device_model", ("param", "get", "const.product.model")),
        ("system_version", ("param", "get", "const.product.software.version")),
    ):
        try:
            report[key] = run_hdc(command, "shell", *shell_args)
        except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
            warnings.append(f"{key}：{error}")

    try:
        installed = run_hdc(command, "shell", "bm", "dump", "-n", bundle)
        info, _ = json.JSONDecoder().raw_decode(installed[installed.index("{"):])
        if info.get("name") != bundle:
            raise ValueError("返回的包名与采集目标不一致")
        report.update(version_name=info.get("versionName"), version_code=info.get("versionCode"))
    except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as error:
        warnings.append(f"应用版本：{error}")

    report["freeze_files"] = []
    freeze_name = re.compile(rf"appfreeze-{re.escape(bundle)}(?::[\w.-]+)?-\d+-(\d+)\.log", re.ASCII)
    try:
        filenames = run_hdc(command, "shell", "ls", "-1", FAULT_LOGS).splitlines()
        matches = [match for name in filenames if (match := freeze_name.fullmatch(name.strip()))]
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        warnings.append(f"AppFreeze 列表：{error}")
        matches = []
    for match in sorted(matches, key=lambda item: int(item[1]), reverse=True)[:3]:
        filename = match[0]
        destination = out / filename
        try:
            run_hdc(command, "file", "recv", f"{FAULT_LOGS}/{filename}", str(destination))
            if destination.is_file() and destination.stat().st_size:
                report["freeze_files"].append(filename)
            else:
                warnings.append(f"AppFreeze 文件为空或未收到：{filename}")
        except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
            warnings.append(f"AppFreeze {filename}：{error}")

    (out / "summary.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for warning in warnings:
        print(f"提示：{warning}")
    return "hilog_lines" in report or bool(report.get("uniapp_hilog_lines") or report["freeze_files"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", help="hdc list targets 返回的设备")
    parser.add_argument("--bundle", default="com.nuwax.apphm", help="应用包名，默认 com.nuwax.apphm")
    parser.add_argument("--lines", type=int, default=12000, help="读取最近的 HiLog 行数，默认 12000")
    parser.add_argument("--app-pid", type=int, help="复现时记录的应用进程号，默认查询当前运行的进程")
    parser.add_argument("--full-hilog", action="store_true", help="同时保存尾部原始 HiLog，可能包含其他应用日志")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "unpackage/diagnostics/harmony-apms", help="采集目录的父目录")
    parser.add_argument("--hdc", default=os.environ.get("HDC") or shutil.which("hdc") or str(DEVECO_HDC))
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+", args.bundle):
        parser.error("--bundle 需要有效的应用包名")
    if not 1 <= args.lines <= 50000:
        parser.error("--lines 需要在 1 至 50000 之间")
    if args.app_pid is not None and args.app_pid < 1:
        parser.error("--app-pid 需要正整数进程号")
    try:
        device = select_device(args.hdc, args.device)
        args.output_dir.mkdir(parents=True, exist_ok=True)
        out = Path(tempfile.mkdtemp(prefix=datetime.now().strftime("%Y%m%d-%H%M%S-"), dir=args.output_dir.resolve()))
        collected = capture([args.hdc, "-t", device], args.bundle, args.lines, out, args.full_hilog, args.app_pid)
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f"采集失败：{error}\n")
    print(f"采集目录：{out}")
    return 0 if collected else 1


if __name__ == "__main__":
    raise SystemExit(main())
