#!/usr/bin/env python3
"""把单个或多个 SVG 图标转换成 iconfont 字形。

为什么需要：鸿蒙端 `<image>` 在首帧 / 弹层 / 滚动等时机不补绘，背景图 `bg-image url()`
也会被丢弃，图标统一走 iconfont 字形（`<svg-icon>` / `<text>`）最稳。本脚本把单色
SVG（实心路径、描边线稿、圆 / 矩形 / 圆角矩形 / 椭圆 / 弧线）转成 TrueType 轮廓，
追加到 `static/iconfont/iconfont.ttf`，并同步更新 `iconfont.css` 与
`constants/iconfont.constants.uts` 的码位映射。

用法（在仓库根目录或任意目录执行均可）：

  # 单个 SVG（可用 --name 指定图标名，默认取文件名）
  python3 scripts/svg-to-iconfont.py static/icons/qr-new.svg
  python3 scripts/svg-to-iconfont.py static/icons/qr-new.svg --name qr

  # 多个 SVG / 整个目录（目录默认只扫顶层 *.svg，加 -r 递归）
  python3 scripts/svg-to-iconfont.py static/icons/team.svg static/icons/pin.svg
  python3 scripts/svg-to-iconfont.py static/icons/dock
  python3 scripts/svg-to-iconfont.py -r static/icons

  # 只预览转换结果，不改任何文件
  python3 scripts/svg-to-iconfont.py --dry-run static/icons/qr-new.svg

  # 指定码位（仅单个图标；缺省自动取当前占用码位之后的下一个 PUA 码位）
  python3 scripts/svg-to-iconfont.py static/icons/qr-new.svg --unicode E900

  # 只更新 ttf，不动 css / constants
  python3 scripts/svg-to-iconfont.py --no-meta static/icons/team.svg

  # 统一线宽（默认 1.8，按 24 单位设计网格折算，即 1.8/24 em）；
  # 传 0 则保留各 SVG 原始 stroke-width
  python3 scripts/svg-to-iconfont.py --stroke-width 1.8 static/icons/team.svg
  python3 scripts/svg-to-iconfont.py --stroke-width 0 static/icons/team.svg

约定：
- 图标名统一为 `icon-<slug>`（文件名去掉 `.svg`，下划线 / 空格转短横线并小写；
  已有 `icon-` 前缀不重复添加）。同名的已有图标会复用原码位并替换字形（幂等）。
- 字形画布沿用现有 iconfont：视口按长边等比缩放到 1024 em，墨迹中心落在
  ascent / descent 中线（现有字体为 y=384），与既有字形视觉一致。
- 字形不含颜色：SVG 里的 fill / stroke 只用于判断是否多色，最终颜色在代码里由
  `<svg-icon color="...">`（或文本 CSS `color`）控制。
- 线宽默认统一为 24 网格下的 1.8（`--stroke-width` 可改，0 = 保留原值），使不同
  来源的图标笔画粗细一致；同时带 fill + stroke 的装饰描边（如 refresh_meeting 的
  箭头倒角）保持原始线宽，避免被加粗变形。
- 多色 SVG（显式使用了多个填充 / 描边色）默认跳过并报错；确认要压成单色字形时加
  `--allow-multicolor`（所有形状合并为同一个字形，颜色由调用方 `color` 控制）。

依赖：Python 3.9+、fontTools、pyclipper：

  python3 -m pip install --user fonttools pyclipper
"""

import argparse
import math
import os
import re
import sys
import xml.etree.ElementTree as ET

try:
    import pyclipper
    from fontTools.ttLib import TTFont
    from fontTools.pens.ttGlyphPen import TTGlyphPen
except ImportError as exc:  # pragma: no cover - 依赖缺失时给出可执行提示
    sys.stderr.write(
        "缺少依赖：%s\n请先安装：python3 -m pip install --user fonttools pyclipper\n" % exc
    )
    sys.exit(2)

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_TTF = os.path.join(REPO_ROOT, "static/iconfont/iconfont.ttf")
DEFAULT_CSS = os.path.join(REPO_ROOT, "static/iconfont/iconfont.css")
DEFAULT_CONSTANTS = os.path.join(REPO_ROOT, "constants/iconfont.constants.uts")

# PUA（Private Use Area）码位范围
PUA_START = 0xE000
PUA_END = 0xF8FF
FLATNESS_FONT_UNITS = 0.3  # 曲线离散容差（字体单位）
KAPPA = 0.5522847498307936  # 三次贝塞尔近似四分之一圆的常数


# ---------------------------------------------------------------------------
# 2D 仿射矩阵：SVG 矩阵 (a b c d e f)，点 (x, y) -> (a*x + c*y + e, b*x + d*y + f)
# ---------------------------------------------------------------------------

IDENTITY = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)


def mat_mul(a, b):
    """矩阵乘法：先应用 a 再应用 b 的 SVG 语义（transform 列表从左到右复合）。"""
    a0, a1, a2, a3, a4, a5 = a
    b0, b1, b2, b3, b4, b5 = b
    return (
        a0 * b0 + a2 * b1,
        a1 * b0 + a3 * b1,
        a0 * b2 + a2 * b3,
        a1 * b2 + a3 * b3,
        a0 * b4 + a2 * b5 + a4,
        a1 * b4 + a3 * b5 + a5,
    )


def apply_mat(m, p):
    x, y = p
    return (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])


NUMBER_RE = re.compile(r"[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?")


def parse_transform(text):
    """解析 SVG transform 属性，支持 matrix / translate / scale / rotate / skewX / skewY。"""
    mat = IDENTITY
    if not text:
        return mat
    for name, args in re.findall(r"(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)", text):
        vals = [float(v) for v in NUMBER_RE.findall(args)]
        if name == "matrix":
            if len(vals) < 6:
                continue
            t = tuple(vals[:6])
        elif name == "translate":
            tx = vals[0]
            ty = vals[1] if len(vals) > 1 else 0.0
            t = (1.0, 0.0, 0.0, 1.0, tx, ty)
        elif name == "scale":
            sx = vals[0]
            sy = vals[1] if len(vals) > 1 else sx
            t = (sx, 0.0, 0.0, sy, 0.0, 0.0)
        elif name == "rotate":
            a = math.radians(vals[0])
            c, s = math.cos(a), math.sin(a)
            if len(vals) >= 3:
                cx, cy = vals[1], vals[2]
                t = mat_mul(
                    mat_mul((1.0, 0.0, 0.0, 1.0, cx, cy), (c, s, -s, c, 0.0, 0.0)),
                    (1.0, 0.0, 0.0, 1.0, -cx, -cy),
                )
            else:
                t = (c, s, -s, c, 0.0, 0.0)
        elif name == "skewX":
            t = (1.0, 0.0, math.tan(math.radians(vals[0])), 1.0, 0.0, 0.0)
        elif name == "skewY":
            t = (1.0, math.tan(math.radians(vals[0])), 0.0, 1.0, 0.0, 0.0)
        else:
            continue
        mat = mat_mul(mat, t)
    return mat


# ---------------------------------------------------------------------------
# SVG path 解析：把 d 转成离散折线子路径（支持 M L H V C S Q T A Z）
# ---------------------------------------------------------------------------


class PathScanner:
    def __init__(self, d):
        self.d = d
        self.i = 0
        self.n = len(d)

    def skip_ws(self):
        while self.i < self.n and self.d[self.i] in " \t\r\n,":
            self.i += 1

    def eof(self):
        self.skip_ws()
        return self.i >= self.n

    def peek_cmd(self):
        self.skip_ws()
        if self.i < self.n and self.d[self.i].isalpha():
            return self.d[self.i]
        return None

    def number(self):
        self.skip_ws()
        m = NUMBER_RE.match(self.d, self.i)
        if not m:
            raise ValueError("path 数字解析失败，位置 %d: %r" % (self.i, self.d[self.i : self.i + 24]))
        self.i = m.end()
        return float(m.group(0))

    def flag(self):
        # 弧线 large-arc / sweep 标志可能紧贴后续数字（如 a1 1 0 011 1），必须按单字符读
        self.skip_ws()
        if self.i < self.n and self.d[self.i] in "01":
            val = self.d[self.i] == "1"
            self.i += 1
            return val
        return self.number() != 0

    def cmd(self):
        self.skip_ws()
        ch = self.d[self.i]
        self.i += 1
        return ch


def flatten_cubic(p0, p1, p2, p3, tol, out, depth=0):
    """递归细分三次贝塞尔直到弦平直度 <= tol，输出末端点（不含起点）。"""
    dx = p3[0] - p0[0]
    dy = p3[1] - p0[1]
    chord = math.hypot(dx, dy)
    if chord < 1e-12:
        flat = max(math.hypot(p1[0] - p0[0], p1[1] - p0[1]), math.hypot(p2[0] - p0[0], p2[1] - p0[1]))
    else:
        d1 = abs((p1[0] - p0[0]) * dy - (p1[1] - p0[1]) * dx) / chord
        d2 = abs((p2[0] - p0[0]) * dy - (p2[1] - p0[1]) * dx) / chord
        flat = max(d1, d2)
    if flat <= tol or depth >= 16:
        out.append(p3)
        return
    p01 = ((p0[0] + p1[0]) / 2.0, (p0[1] + p1[1]) / 2.0)
    p12 = ((p1[0] + p2[0]) / 2.0, (p1[1] + p2[1]) / 2.0)
    p23 = ((p2[0] + p3[0]) / 2.0, (p2[1] + p3[1]) / 2.0)
    p012 = ((p01[0] + p12[0]) / 2.0, (p01[1] + p12[1]) / 2.0)
    p123 = ((p12[0] + p23[0]) / 2.0, (p12[1] + p23[1]) / 2.0)
    p0123 = ((p012[0] + p123[0]) / 2.0, (p012[1] + p123[1]) / 2.0)
    flatten_cubic(p0, p01, p012, p0123, tol, out, depth + 1)
    flatten_cubic(p0123, p123, p23, p3, tol, out, depth + 1)


def flatten_quadratic(p0, p1, p2, tol, out):
    """二次贝塞尔升阶成三次后离散。"""
    c1 = (p0[0] + 2.0 / 3.0 * (p1[0] - p0[0]), p0[1] + 2.0 / 3.0 * (p1[1] - p0[1]))
    c2 = (p2[0] + 2.0 / 3.0 * (p1[0] - p2[0]), p2[1] + 2.0 / 3.0 * (p1[1] - p2[1]))
    flatten_cubic(p0, c1, c2, p2, tol, out)


def arc_to_cubics(p0, rx, ry, rot_deg, large_arc, sweep, p1):
    """按 SVG 规范把端点式椭圆弧转成若干三次贝塞尔段 [(c1, c2, end), ...]。"""
    x1, y1 = p0
    x2, y2 = p1
    if rx == 0 or ry == 0 or (abs(x1 - x2) < 1e-12 and abs(y1 - y2) < 1e-12):
        return [((x1, y1), (x2, y2), (x2, y2))]
    phi = math.radians(rot_deg)
    cosphi, sinphi = math.cos(phi), math.sin(phi)
    dx2 = (x1 - x2) / 2.0
    dy2 = (y1 - y2) / 2.0
    x1p = cosphi * dx2 + sinphi * dy2
    y1p = -sinphi * dx2 + cosphi * dy2
    rx = abs(rx)
    ry = abs(ry)
    lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
    if lam > 1.0:
        s = math.sqrt(lam)
        rx *= s
        ry *= s
    num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
    den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
    coef = math.sqrt(max(0.0, num / den)) if den else 0.0
    if large_arc == sweep:
        coef = -coef
    cxp = coef * rx * y1p / ry
    cyp = -coef * ry * x1p / rx
    cx = cosphi * cxp - sinphi * cyp + (x1 + x2) / 2.0
    cy = sinphi * cxp + cosphi * cyp + (y1 + y2) / 2.0

    def angle(ux, uy, vx, vy):
        d = (ux * vx + uy * vy) / (math.hypot(ux, uy) * math.hypot(vx, vy))
        d = max(-1.0, min(1.0, d))
        a = math.acos(d)
        if ux * vy - uy * vx < 0:
            a = -a
        return a

    theta1 = angle(1.0, 0.0, (x1p - cxp) / rx, (y1p - cyp) / ry)
    dtheta = angle(
        (x1p - cxp) / rx,
        (y1p - cyp) / ry,
        (-x1p - cxp) / rx,
        (-y1p - cyp) / ry,
    )
    if not sweep and dtheta > 0:
        dtheta -= 2 * math.pi
    elif sweep and dtheta < 0:
        dtheta += 2 * math.pi
    nseg = max(1, int(math.ceil(abs(dtheta) / (math.pi / 2.0))))
    dt = dtheta / nseg
    k = 4.0 / 3.0 * math.tan(dt / 4.0)

    def ellipse_point(ct, st):
        ex = rx * ct
        ey = ry * st
        return (cosphi * ex - sinphi * ey + cx, sinphi * ex + cosphi * ey + cy)

    def rotate_vec(vx, vy):
        return (cosphi * vx - sinphi * vy, sinphi * vx + cosphi * vy)

    result = []
    t = theta1
    for _ in range(nseg):
        ct1, st1 = math.cos(t), math.sin(t)
        ct2, st2 = math.cos(t + dt), math.sin(t + dt)
        q0 = ellipse_point(ct1, st1)
        q3 = ellipse_point(ct2, st2)
        d0 = rotate_vec(-rx * st1, ry * ct1)
        d3 = rotate_vec(-rx * st2, ry * ct2)
        c1 = (q0[0] + k * d0[0], q0[1] + k * d0[1])
        c2 = (q3[0] - k * d3[0], q3[1] - k * d3[1])
        result.append((c1, c2, q3))
        t += dt
    return result


def parse_path(d, tol):
    """解析 path d，返回子路径列表 [{'points': [(x, y)...], 'closed': bool}]。"""
    sc = PathScanner(d)
    subpaths = []
    cur = None
    cp = (0.0, 0.0)
    start = (0.0, 0.0)
    last_cmd = None
    last_ctrl = None
    cmd = None

    def flush(closed):
        nonlocal cur
        if cur is not None and len(cur["points"]) > 1:
            cur["closed"] = closed
            subpaths.append(cur)
        cur = None

    def append_points(pts):
        nonlocal cur
        if cur is None:
            cur = {"points": [cp], "closed": False}
        cur["points"].extend(pts)

    while not sc.eof():
        c = sc.peek_cmd()
        if c is not None:
            cmd = sc.cmd()
        elif cmd is None:
            raise ValueError("path 缺少起始命令")
        elif cmd in "Mm":
            # M 后的额外坐标按 L 处理，m 同理
            cmd = "L" if cmd == "M" else "l"
        rel = cmd.islower()
        upper = cmd.upper()

        if upper == "Z":
            flush(True)
            cp = start
            last_ctrl = None
            last_cmd = "Z"
            continue

        if upper == "M":
            x = sc.number()
            y = sc.number()
            if rel:
                x += cp[0]
                y += cp[1]
            flush(False)
            cp = (x, y)
            start = cp
            cur = {"points": [cp], "closed": False}
            last_ctrl = None
        elif upper == "L":
            x = sc.number()
            y = sc.number()
            if rel:
                x += cp[0]
                y += cp[1]
            cp = (x, y)
            append_points([cp])
            last_ctrl = None
        elif upper == "H":
            x = sc.number()
            if rel:
                x += cp[0]
            cp = (x, cp[1])
            append_points([cp])
            last_ctrl = None
        elif upper == "V":
            y = sc.number()
            if rel:
                y += cp[1]
            cp = (cp[0], y)
            append_points([cp])
            last_ctrl = None
        elif upper == "C":
            x1, y1, x2, y2, x, y = [sc.number() for _ in range(6)]
            if rel:
                x1 += cp[0]
                y1 += cp[1]
                x2 += cp[0]
                y2 += cp[1]
                x += cp[0]
                y += cp[1]
            pts = []
            flatten_cubic(cp, (x1, y1), (x2, y2), (x, y), tol, pts)
            append_points(pts)
            last_ctrl = (x2, y2)
            cp = (x, y)
        elif upper == "S":
            x2, y2, x, y = [sc.number() for _ in range(4)]
            if rel:
                x2 += cp[0]
                y2 += cp[1]
                x += cp[0]
                y += cp[1]
            if last_cmd in ("C", "S") and last_ctrl is not None:
                x1 = 2 * cp[0] - last_ctrl[0]
                y1 = 2 * cp[1] - last_ctrl[1]
            else:
                x1, y1 = cp
            pts = []
            flatten_cubic(cp, (x1, y1), (x2, y2), (x, y), tol, pts)
            append_points(pts)
            last_ctrl = (x2, y2)
            cp = (x, y)
        elif upper == "Q":
            x1, y1, x, y = [sc.number() for _ in range(4)]
            if rel:
                x1 += cp[0]
                y1 += cp[1]
                x += cp[0]
                y += cp[1]
            pts = []
            flatten_quadratic(cp, (x1, y1), (x, y), tol, pts)
            append_points(pts)
            last_ctrl = (x1, y1)
            cp = (x, y)
            last_cmd = "Q"
            continue
        elif upper == "T":
            x = sc.number()
            y = sc.number()
            if rel:
                x += cp[0]
                y += cp[1]
            if last_cmd == "Q" and last_ctrl is not None:
                x1 = 2 * cp[0] - last_ctrl[0]
                y1 = 2 * cp[1] - last_ctrl[1]
            else:
                x1, y1 = cp
            pts = []
            flatten_quadratic(cp, (x1, y1), (x, y), tol, pts)
            append_points(pts)
            last_ctrl = (x1, y1)
            cp = (x, y)
            last_cmd = "Q"
            continue
        elif upper == "A":
            rx = sc.number()
            ry = sc.number()
            rot = sc.number()
            large = sc.flag()
            sweep = sc.flag()
            x = sc.number()
            y = sc.number()
            if rel:
                x += cp[0]
                y += cp[1]
            pts = []
            curp = cp
            for c1, c2, p3 in arc_to_cubics(curp, rx, ry, rot, large, sweep, (x, y)):
                flatten_cubic(curp, c1, c2, p3, tol, pts)
                curp = p3
            append_points(pts)
            cp = (x, y)
            last_ctrl = None
        else:
            raise ValueError("不支持的 path 命令：%s" % cmd)

        last_cmd = upper
        if upper not in ("C", "S", "Q", "T"):
            last_ctrl = None

    flush(False)
    return subpaths


# ---------------------------------------------------------------------------
# 基础图形 -> 子路径
# ---------------------------------------------------------------------------


def ellipse_subpath(cx, cy, rx, ry, tol):
    p0 = (cx + rx, cy)
    cur = p0
    pts = [p0]
    segments = [
        ((cx + rx, cy + KAPPA * ry), (cx + KAPPA * rx, cy + ry), (cx, cy + ry)),
        ((cx - KAPPA * rx, cy + ry), (cx - rx, cy + KAPPA * ry), (cx - rx, cy)),
        ((cx - rx, cy - KAPPA * ry), (cx - KAPPA * rx, cy - ry), (cx, cy - ry)),
        ((cx + KAPPA * rx, cy - ry), (cx + rx, cy - KAPPA * ry), (cx + rx, cy)),
    ]
    for c1, c2, p3 in segments:
        flatten_cubic(cur, c1, c2, p3, tol, pts)
        cur = p3
    return {"points": pts, "closed": True}


def rounded_rect_subpath(x, y, w, h, rx, ry, tol):
    rx = min(rx, w / 2.0)
    ry = min(ry, h / 2.0)
    if rx <= 0 or ry <= 0:
        return {"points": [(x, y), (x + w, y), (x + w, y + h), (x, y + h)], "closed": True}
    kx = KAPPA * rx
    ky = KAPPA * ry
    pts = [(x + rx, y), (x + w - rx, y)]
    flatten_cubic((x + w - rx, y), (x + w - rx + kx, y), (x + w, y + ry - ky), (x + w, y + ry), tol, pts)
    pts.append((x + w, y + h - ry))
    flatten_cubic((x + w, y + h - ry), (x + w, y + h - ry + ky), (x + w - rx + kx, y + h), (x + w - rx, y + h), tol, pts)
    pts.append((x + rx, y + h))
    flatten_cubic((x + rx, y + h), (x + rx - kx, y + h), (x, y + h - ry + ky), (x, y + h - ry), tol, pts)
    pts.append((x, y + ry))
    flatten_cubic((x, y + ry), (x, y + ry - ky), (x + rx - kx, y), (x + rx, y), tol, pts)
    return {"points": pts, "closed": True}


def shape_to_subpaths(tag, el, tol):
    def num(name, default=0.0):
        raw = el.get(name)
        return float(raw) if raw is not None else default

    if tag == "path":
        return parse_path(el.get("d", ""), tol)
    if tag == "circle":
        r = num("r")
        return [ellipse_subpath(num("cx"), num("cy"), r, r, tol)] if r > 0 else []
    if tag == "ellipse":
        rx, ry = num("rx"), num("ry")
        return [ellipse_subpath(num("cx"), num("cy"), rx, ry, tol)] if rx > 0 and ry > 0 else []
    if tag == "rect":
        x, y, w, h = num("x"), num("y"), num("width"), num("height")
        if w <= 0 or h <= 0:
            return []
        rx_attr, ry_attr = el.get("rx"), el.get("ry")
        rx = float(rx_attr) if rx_attr is not None else (float(ry_attr) if ry_attr is not None else 0.0)
        ry = float(ry_attr) if ry_attr is not None else rx
        return [rounded_rect_subpath(x, y, w, h, rx, ry, tol)]
    if tag == "line":
        return [{"points": [(num("x1"), num("y1")), (num("x2"), num("y2"))], "closed": False}]
    if tag in ("polyline", "polygon"):
        nums = [float(v) for v in NUMBER_RE.findall(el.get("points", ""))]
        pts = list(zip(nums[0::2], nums[1::2]))
        if len(pts) < 2:
            return []
        return [{"points": pts, "closed": tag == "polygon"}]
    return []


def parse_style(text):
    out = {}
    if not text:
        return out
    for part in text.split(";"):
        if ":" in part:
            key, val = part.split(":", 1)
            out[key.strip()] = val.strip()
    return out


# ---------------------------------------------------------------------------
# 多边形布尔运算（pyclipper）：填充合并 + 描边展开为轮廓
# ---------------------------------------------------------------------------


def signed_area(pts):
    s = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        s += x1 * y2 - x2 * y1
    return s / 2.0


def normalize_polygon(pts):
    out = []
    for p in pts:
        ip = (int(round(p[0])), int(round(p[1])))
        if not out or out[-1] != ip:
            out.append(ip)
    if len(out) > 1 and out[0] == out[-1]:
        out.pop()
    return out


def union_polygons(polys, fill_type="nonzero"):
    if not polys:
        return []
    pc = pyclipper.Pyclipper()
    for poly in polys:
        pc.AddPath(poly, pyclipper.PT_SUBJECT, True)
    rule = pyclipper.PFT_EVENODD if fill_type == "evenodd" else pyclipper.PFT_NONZERO
    return pc.Execute(pyclipper.CT_UNION, rule, pyclipper.PFT_NONZERO) or []


def stroke_to_polygons(stroke_ops):
    """按线宽 / 连接 / 端点样式把描边子路径展开为填充多边形。"""
    if not stroke_ops:
        return []
    buckets = {}
    for op in stroke_ops:
        buckets.setdefault(round(op["delta"], 4), []).append(op)
    result = []
    for delta, ops in buckets.items():
        co = pyclipper.PyclipperOffset(miter_limit=4.0, arc_tolerance=0.25)
        for op in ops:
            join = op["join"]
            # pyclipper 无 bevel 连接类型，退化为 round，视觉差异很小
            jt = pyclipper.JT_ROUND if join in ("round", "bevel") else pyclipper.JT_MITER
            if op["closed"]:
                et = pyclipper.ET_CLOSEDLINE
            else:
                et = {
                    "round": pyclipper.ET_OPENROUND,
                    "square": pyclipper.ET_OPENSQUARE,
                    "butt": pyclipper.ET_OPENBUTT,
                }.get(op["cap"], pyclipper.ET_OPENBUTT)
            co.AddPath(op["pts"], jt, et)
        result.extend(co.Execute(delta))
    return result


# ---------------------------------------------------------------------------
# SVG -> 字体单位轮廓 -> TrueType glyph
# ---------------------------------------------------------------------------


def svg_to_contours(svg_path, upm=1024, center_y=384.0, normalized_stroke_width=1.8):
    """解析 SVG 并返回 (contours, colors)。

    contours: 字体单位（y 向上）的多边形列表，已按 nonzero 合并；
    colors: 显式出现的填充 / 描边颜色集合（用于判断是否多色图标）。
    normalized_stroke_width: 统一线宽，按 24 单位设计网格折算（1.8 = 1.8/24 em）；
        传 None / 0 时保留各元素原始 stroke-width。
    """
    root = ET.parse(svg_path).getroot()

    def local_tag(tag):
        return tag.split("}")[-1]

    vb = root.get("viewBox")
    if vb:
        vals = [float(v) for v in NUMBER_RE.findall(vb)]
        if len(vals) != 4:
            raise ValueError("viewBox 格式不正确：%r" % vb)
        vx, vy, vw, vh = vals
    else:
        vx, vy = 0.0, 0.0
        vw = float(root.get("width", 24))
        vh = float(root.get("height", 24))
    if vw <= 0 or vh <= 0:
        raise ValueError("viewBox 宽高必须大于 0")

    scale = upm / max(vw, vh)
    cx_src = vx + vw / 2.0
    cy_src = vy + vh / 2.0
    tol = FLATNESS_FONT_UNITS / scale

    def to_font(p):
        return (upm / 2.0 + (p[0] - cx_src) * scale, center_y - (p[1] - cy_src) * scale)

    elements = []
    inherited_keys = (
        "fill",
        "fill-rule",
        "stroke",
        "stroke-width",
        "stroke-linecap",
        "stroke-linejoin",
        "stroke-miterlimit",
        "opacity",
        "fill-opacity",
        "stroke-opacity",
    )

    def walk(el, inherited, parent_mat):
        tag = local_tag(el.tag)
        style = dict(inherited)
        for key in inherited_keys:
            if el.get(key) is not None:
                style[key] = el.get(key)
        style.update(parse_style(el.get("style")))
        mat = mat_mul(parent_mat, parse_transform(el.get("transform")))
        if tag in ("svg", "g"):
            for child in el:
                walk(child, style, mat)
        elif tag in ("path", "circle", "ellipse", "rect", "line", "polyline", "polygon"):
            elements.append((tag, el, style, mat))

    walk(root, {}, IDENTITY)

    colors = set()
    fill_polys = []
    evenodd_polys = []
    stroke_ops = []

    for tag, el, style, mat in elements:
        def number_attr(key, default="1"):
            raw = style.get(key)
            try:
                return float(raw) if raw is not None and raw != "" else float(default)
            except ValueError:
                return float(default)

        opacity = number_attr("opacity")
        fill_opacity = number_attr("fill-opacity")
        stroke_opacity = number_attr("stroke-opacity")
        fill = style.get("fill", "#000")
        stroke = style.get("stroke", "none")
        if fill == "none" or fill_opacity <= 0 or opacity <= 0:
            fill = "none"
        if stroke == "none" or stroke_opacity <= 0 or opacity <= 0:
            stroke = "none"
        if fill != "none":
            colors.add(fill)
        if stroke != "none":
            colors.add(stroke)
        if fill == "none" and stroke == "none":
            continue

        subpaths = shape_to_subpaths(tag, el, tol)
        if not subpaths:
            continue
        affine = lambda p, m=mat: to_font(apply_mat(m, p))
        transformed = [
            {"points": [affine(p) for p in sp["points"]], "closed": sp["closed"]} for sp in subpaths
        ]

        if fill != "none":
            rule = style.get("fill-rule", "nonzero")
            target = evenodd_polys if rule == "evenodd" else fill_polys
            for sp in transformed:
                poly = normalize_polygon(sp["points"])
                if len(poly) >= 3:
                    target.append(poly)

        if stroke != "none":
            # stroke-width 不写时按 SVG 规范默认 1；受 transform 缩放影响
            sw_raw = style.get("stroke-width", "1")
            try:
                stroke_width = float(sw_raw)
            except ValueError:
                stroke_width = 1.0
            det = abs(mat[0] * mat[3] - mat[1] * mat[2])
            if normalized_stroke_width and fill == "none":
                # 纯描边图形统一线宽（按 24 网格折算到 em）；带 fill 的装饰描边
                # （如 refresh_meeting 箭头的 0.6 倒角）保留原始宽度避免变形。
                sw_font = (normalized_stroke_width / 24.0) * upm * math.sqrt(det)
            else:
                sw_font = stroke_width * math.sqrt(det) * scale
            cap = style.get("stroke-linecap", "butt")
            join = style.get("stroke-linejoin", "miter")
            for sp in transformed:
                poly = normalize_polygon(sp["points"])
                if len(poly) < 2:
                    continue
                stroke_ops.append(
                    {
                        "pts": poly,
                        "closed": sp["closed"],
                        "delta": sw_font / 2.0,
                        "cap": cap,
                        "join": join,
                    }
                )

    contours = []
    contours.extend(union_polygons(fill_polys, "nonzero"))
    contours.extend(union_polygons(evenodd_polys, "evenodd"))
    contours.extend(stroke_to_polygons(stroke_ops))
    if not contours:
        return [], colors
    return union_polygons(contours, "nonzero"), colors


def _point_in_polygon(point, poly):
    x, y = point
    inside = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def contours_to_glyph(contours):
    """把字体单位多边形转成 TrueType glyph。

    按嵌套深度统一绕向：外轮廓顺时针（面积为负）、孔洞逆时针（面积为正），
    与现有 iconfont.ttf 字形的绕向约定一致。
    """
    polys = []
    for poly in contours:
        pts = [(int(round(x)), int(round(y))) for x, y in poly]
        pts = normalize_polygon(pts)
        if len(pts) >= 3:
            polys.append(pts)
    if not polys:
        raise ValueError("SVG 未解析出任何可见轮廓")

    areas = [signed_area(p) for p in polys]
    infos = []
    for i, poly in enumerate(polys):
        depth = 0
        cx = sum(x for x, _ in poly) / len(poly)
        cy = sum(y for _, y in poly) / len(poly)
        vx, vy = poly[0]
        sample = (vx + (cx - vx) * 0.01, vy + (cy - vy) * 0.01)
        for j, other in enumerate(polys):
            if i == j or abs(areas[j]) <= abs(areas[i]):
                continue
            if _point_in_polygon(sample, other):
                depth += 1
        infos.append((poly, depth))

    pen = TTGlyphPen(None)
    for poly, depth in infos:
        want_negative = depth % 2 == 0
        if (signed_area(poly) < 0) != want_negative:
            poly = list(reversed(poly))
        pen.moveTo(poly[0])
        for pt in poly[1:]:
            pen.lineTo(pt)
        pen.closePath()
    return pen.glyph()


# ---------------------------------------------------------------------------
# iconfont 资产读写：ttf / css / constants
# ---------------------------------------------------------------------------


CSS_CLASS_RE = r"\.%s:before\s*\{\s*content:\s*\"\\([0-9a-fA-F]{4,6})\"\s*;\s*\}"
CONST_MAP_RE = r'\[\s*"%s"\s*,\s*"\\u([0-9a-fA-F]{4,6})"\s*\]'


def read_existing_mapping(css_text, constants_text):
    """读取现有图标名 -> 码位映射（以 constants 为主、css 为补充）。"""
    mapping = {}
    const_re = re.compile(r'\[\s*"([^"]+)"\s*,\s*"\\u([0-9a-fA-F]{4,6})"\s*\]')
    css_re = re.compile(r"\.([A-Za-z0-9_-]+):before\s*\{\s*content:\s*\"\\([0-9a-fA-F]{4,6})\"\s*;\s*\}")
    for text, regex in ((constants_text, const_re), (css_text, css_re)):
        for name, hexcp in regex.findall(text):
            mapping.setdefault(name, int(hexcp, 16))
    return mapping


def serialize_slug(name):
    """规范化图标名：icon-<slug>，slug 小写、下划线/空格转短横线。"""
    raw = os.path.basename(name)
    if raw.lower().endswith(".svg"):
        raw = raw[:-4]
    slug = raw.strip().lower()
    slug = re.sub(r"[\s_]+", "-", slug)
    slug = re.sub(r"[^a-z0-9-]+", "-", slug)
    slug = re.sub(r"-{2,}", "-", slug).strip("-")
    if slug.startswith("icon-"):
        slug = slug[len("icon-") :]
    if not slug:
        raise ValueError("无法从 %r 推导图标名，请使用 --name 指定" % name)
    return "icon-" + slug


def resolve_inputs(inputs, recursive):
    """展开输入（文件 / 目录），返回 [(svg путь, 显式 path 提示)]。"""
    resolved = []
    for item in inputs:
        if os.path.isdir(item):
            if recursive:
                files = []
                for root, _dirs, names in os.walk(item):
                    for name in names:
                        if name.lower().endswith(".svg"):
                            files.append(os.path.join(root, name))
            else:
                files = [
                    os.path.join(item, name)
                    for name in sorted(os.listdir(item))
                    if name.lower().endswith(".svg")
                ]
            if not files:
                raise ValueError("目录中没有 SVG 文件：%s" % item)
            resolved.extend(sorted(files) if recursive else files)
        elif os.path.isfile(item):
            if not item.lower().endswith(".svg"):
                raise ValueError("不是 SVG 文件：%s" % item)
            resolved.append(item)
        else:
            raise ValueError("输入不存在：%s" % item)
    return resolved


def glyph_name_for(icon_name, glyph_order):
    """图标名对应的 TTF glyph 名（已有同名 glyph 时直接复用）。"""
    if icon_name in glyph_order:
        return icon_name
    # 兼容历史字形的无前缀命名（如 add-buddy）
    legacy = icon_name[len("icon-") :] if icon_name.startswith("icon-") else icon_name
    if legacy in glyph_order:
        return legacy
    return icon_name


def next_free_codepoint(used_codepoints, start=None):
    cp = start if start is not None else None
    if cp is None:
        pua_used = [c for c in used_codepoints if PUA_START <= c <= PUA_END]
        cp = (max(pua_used) + 1) if pua_used else PUA_START
    while cp in used_codepoints:
        cp += 1
    if cp > PUA_END:
        raise ValueError("PUA 码位已用尽")
    return cp


def insert_constants_entry(text, icon_name, hexcp):
    if re.search(CONST_MAP_RE % re.escape(icon_name), text):
        return text
    # 更新已有条目的码位（--unicode 覆盖场景）
    existing = re.search(r'(\[\s*"%s"\s*,\s*"\\u)([0-9a-fA-F]{4,6})("\s*\])' % re.escape(icon_name), text)
    if existing:
        return text[: existing.start()] + existing.group(1) + hexcp + existing.group(3) + text[existing.end() :]
    close_idx = text.rfind("]);")
    if close_idx < 0:
        raise ValueError("constants 文件未找到 Map 结尾 ']);'")
    entry = '  ["%s", "\\u%s"],\n' % (icon_name, hexcp)
    return text[:close_idx] + entry + text[close_idx:]


def insert_css_entry(text, icon_name, hexcp, source_label):
    # 已有同名规则时只更新码位
    pattern = re.compile(r"(\.%s:before\s*\{\s*content:\s*\"\\)[0-9a-fA-F]{4,6}(\"\s*;\s*\})" % re.escape(icon_name))
    if pattern.search(text):
        return pattern.sub(lambda m: m.group(1) + hexcp + m.group(2), text, count=1)
    if not text.endswith("\n"):
        text += "\n"
    block = '\n/* 由 scripts/svg-to-iconfont.py 生成：源 %s，字形 U+%s */\n.%s:before {\n  content: "\\%s";\n}\n' % (
        source_label,
        hexcp.upper(),
        icon_name,
        hexcp,
    )
    return text + block


def bump_css_font_version(text):
    """把 @font-face 里的 ?v=N 版本号加一，避免 WebView / 小程序缓存旧字体。"""
    pattern = re.compile(r"(url\('/static/iconfont/iconfont\.ttf\?v=)(\d+)('?\))")
    match = pattern.search(text)
    if not match:
        return text
    new_version = int(match.group(2)) + 1
    return text[: match.start()] + match.group(1) + str(new_version) + match.group(3) + text[match.end() :]


def add_or_replace_glyph(font, codepoint, glyph, glyph_name):
    glyf = font["glyf"]
    order = font.getGlyphOrder()
    if glyph_name not in order:
        order.append(glyph_name)
        font.setGlyphOrder(order)
    glyf[glyph_name] = glyph
    glyph.recalcBounds(glyf)
    lsb = glyph.xMin if glyph.numberOfContours > 0 else 0
    font["hmtx"][glyph_name] = (font["head"].unitsPerEm, lsb)
    for table in font["cmap"].tables:
        if table.isUnicode():
            # 同名图标换码位时清理旧码位指向
            for old_cp, name in list(table.cmap.items()):
                if name == glyph_name and old_cp != codepoint:
                    del table.cmap[old_cp]
            table.cmap[codepoint] = glyph_name


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="把单个或多个 SVG 图标转成 iconfont 字形（更新 ttf / css / constants）",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__.split("用法", 1)[1] if "用法" in __doc__ else None,
    )
    parser.add_argument("inputs", nargs="+", help="SVG 文件或目录（可多个）")
    parser.add_argument("--name", help="图标名（仅单个 SVG 时可用，如 qr 或 icon-qr）")
    parser.add_argument("--unicode", help="指定码位（仅单个 SVG 时可用，如 E900 或 U+E900）")
    parser.add_argument("-r", "--recursive", action="store_true", help="目录输入时递归扫描 *.svg")
    parser.add_argument("--ttf", default=DEFAULT_TTF, help="iconfont.ttf 路径（默认 %(default)s）")
    parser.add_argument("--css", default=DEFAULT_CSS, help="iconfont.css 路径（默认 %(default)s）")
    parser.add_argument(
        "--constants", default=DEFAULT_CONSTANTS, help="iconfont.constants.uts 路径（默认 %(default)s）"
    )
    parser.add_argument(
        "--stroke-width",
        type=float,
        default=1.8,
        help="统一线宽，按 24 单位设计网格折算（默认 1.8，即 1.8/24 em）；0 = 保留 SVG 原始线宽",
    )
    parser.add_argument("--no-meta", action="store_true", help="只改 ttf，不更新 css / constants")
    parser.add_argument("--allow-multicolor", action="store_true", help="允许多色 SVG 压成单色字形")
    parser.add_argument("--dry-run", action="store_true", help="只打印转换结果，不写任何文件")
    args = parser.parse_args(argv)

    try:
        svg_paths = resolve_inputs(args.inputs, args.recursive)
    except ValueError as exc:
        sys.stderr.write("错误：%s\n" % exc)
        return 1

    if args.name and len(svg_paths) != 1:
        sys.stderr.write("错误：--name 只能用于单个 SVG 输入\n")
        return 1
    if args.unicode and len(svg_paths) != 1:
        sys.stderr.write("错误：--unicode 只能用于单个 SVG 输入\n")
        return 1

    if not args.no_meta:
        for path in (args.css, args.constants):
            if not os.path.isfile(path):
                sys.stderr.write("错误：文件不存在：%s\n" % path)
                return 1
    if not os.path.isfile(args.ttf):
        sys.stderr.write("错误：字体文件不存在：%s\n" % args.ttf)
        return 1

    font = TTFont(args.ttf)
    upm = font["head"].unitsPerEm
    ascent = font["hhea"].ascent
    descent = font["hhea"].descent
    center_y = (ascent + descent) / 2.0
    existing_order = set(font.getGlyphOrder())

    css_text = ""
    constants_text = ""
    if not args.no_meta:
        css_text = open(args.css, encoding="utf-8").read()
        constants_text = open(args.constants, encoding="utf-8").read()
    mapping = read_existing_mapping(css_text, constants_text)
    used_codepoints = set()
    for table in font["cmap"].tables:
        if table.isUnicode():
            used_codepoints.update(table.cmap.keys())

    explicit_cp = None
    if args.unicode:
        raw = args.unicode.strip().upper().replace("U+", "").replace("0X", "")
        try:
            explicit_cp = int(raw, 16)
        except ValueError:
            sys.stderr.write("错误：--unicode 需为十六进制码位，如 E900\n")
            return 1
        if not (PUA_START <= explicit_cp <= PUA_END):
            sys.stderr.write("错误：码位需在 PUA 范围 E000–F8FF 内\n")
            return 1

    # 预检查重名 / 码位冲突
    plans = []
    seen_names = {}
    for svg_path in svg_paths:
        icon_name = serialize_slug(args.name if args.name else svg_path)
        if not re.match(r"^icon-[a-z0-9][a-z0-9-]*$", icon_name):
            sys.stderr.write("错误：非法图标名 %r（来自 %s），请用 --name 指定\n" % (icon_name, svg_path))
            return 1
        if icon_name in seen_names:
            sys.stderr.write(
                "错误：图标名冲突 %s（%s 与 %s），请分批执行或用 --name 改名\n"
                % (icon_name, seen_names[icon_name], svg_path)
            )
            return 1
        seen_names[icon_name] = svg_path
        plans.append({"svg": svg_path, "name": icon_name})

    code_used_by_other = {}
    for table in font["cmap"].tables:
        if table.isUnicode():
            for cp, gname in table.cmap.items():
                if cp not in code_used_by_other:
                    code_used_by_other[cp] = gname

    results = []
    failures = []
    added_codepoints = []
    for plan in plans:
        svg_path = plan["svg"]
        icon_name = plan["name"]
        try:
            contours, colors = svg_to_contours(
                svg_path,
                upm=upm,
                center_y=center_y,
                normalized_stroke_width=args.stroke_width if args.stroke_width > 0 else None,
            )
            if len(colors) > 1 and not args.allow_multicolor:
                raise ValueError(
                    "多色 SVG（颜色 %s）不适合单色字形；确认要压成单色请加 --allow-multicolor"
                    % ", ".join(sorted(colors))
                )
            if not contours:
                raise ValueError("未解析出可见轮廓")
            glyph = contours_to_glyph(contours)

            existing_cp = mapping.get(icon_name)
            if explicit_cp is not None:
                # 显式码位不得被其他图标占用
                owner = code_used_by_other.get(explicit_cp)
                owner_icon = next((n for n, cp in mapping.items() if cp == explicit_cp), None)
                if owner is not None and owner_icon != icon_name:
                    raise ValueError("码位 U+%04X 已被 %s 占用" % (explicit_cp, owner_icon or owner))
                codepoint = explicit_cp
            elif existing_cp is not None:
                codepoint = existing_cp
            else:
                codepoint = next_free_codepoint(used_codepoints)
            used_codepoints.add(codepoint)
            code_used_by_other[codepoint] = glyph_name_for(icon_name, existing_order)
            mapping[icon_name] = codepoint

            glyph_name = glyph_name_for(icon_name, existing_order)
            add_or_replace_glyph(font, codepoint, glyph, glyph_name)
            existing_order.add(glyph_name)
            hexcp = "%04x" % codepoint
            bbox = (glyph.xMin, glyph.yMin, glyph.xMax, glyph.yMax)
            results.append(
                {
                    "svg": svg_path,
                    "name": icon_name,
                    "codepoint": hexcp,
                    "replaced": existing_cp is not None,
                    "bbox": bbox,
                }
            )
            added_codepoints.append(codepoint)
        except Exception as exc:
            failures.append((svg_path, str(exc)))

    if failures:
        for svg_path, reason in failures:
            sys.stderr.write("跳过 %s：%s\n" % (svg_path, reason))

    if not results:
        sys.stderr.write("没有可写入的字形\n")
        return 1

    for item in results:
        source_label = os.path.relpath(os.path.abspath(item["svg"]), REPO_ROOT)
        if source_label.startswith(".."):
            source_label = item["svg"]
        status = "替换" if item["replaced"] else "新增"
        print(
            "%s %s → %s (U+%s，bbox=%s)  源 %s"
            % (status, item["name"], item["name"], item["codepoint"].upper(), item["bbox"], source_label)
        )
        if not args.no_meta:
            css_text = insert_css_entry(css_text, item["name"], item["codepoint"], source_label)
            constants_text = insert_constants_entry(constants_text, item["name"], item["codepoint"])

    if args.dry_run:
        print("（--dry-run：未写入任何文件）")
        return 1 if failures else 0

    if not args.no_meta:
        css_text = bump_css_font_version(css_text)
        with open(args.css, "w", encoding="utf-8") as fh:
            fh.write(css_text)
        with open(args.constants, "w", encoding="utf-8") as fh:
            fh.write(constants_text)
    font.save(args.ttf)
    print("已写入 %s（共 %d 个字形）" % (args.ttf, len(results)))
    if not args.no_meta:
        print("已更新 %s 与 %s" % (args.css, args.constants))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
