#!/usr/bin/env python3
"""Check a final www directory or APK/AAB/IPA/HAP for the complete local map."""
import argparse
import sys
import zipfile
from pathlib import Path

FILES = (
    'static/im-location.html',
    'static/uni.webview.1.5.5.js',
    'static/app/im-location/map.js',
    'static/app/im-location/vue.runtime.global.prod.js',
    'static/app/im-location/vue.LICENSE',
)


def verify(path: Path) -> None:
    if path.is_dir():
        missing = [name for name in FILES if not (path / name).is_file() or (path / name).stat().st_size == 0]
        if missing:
            raise ValueError('缺少或为空: ' + ', '.join(missing))
        return
    with zipfile.ZipFile(path) as archive:
        entries = {item.filename: item.file_size for item in archive.infolist() if not item.is_dir()}
        roots = [name[:-len(FILES[0])] for name, size in entries.items()
                 if size > 0 and name.endswith('/www/' + FILES[0])]
        if len(roots) != 1:
            raise ValueError('未找到唯一的应用 www 地图入口')
        missing = [name for name in FILES if entries.get(roots[0] + name, 0) == 0]
        if missing:
            raise ValueError('缺少或为空: ' + ', '.join(missing))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('path', type=Path, nargs='+')
    args = parser.parse_args()
    for path in args.path:
        try:
            verify(path)
        except (OSError, ValueError, zipfile.BadZipFile) as error:
            print(f'[im-location] {path}: {error}', file=sys.stderr)
            return 1
        print(f'[im-location] 地图资源完整: {path}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
