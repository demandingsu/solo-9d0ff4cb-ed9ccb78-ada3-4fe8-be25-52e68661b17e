"""画展联排打孔规划 —— Flask 入口。

服务端只在“提交/重新联排”时枚举两档合法排法并生成候选目录；
联排页上勾选/取消「已有孔」完全由浏览器基于该目录即时重排，
不再请求服务端。会话中只保存小规模的输入快照，便于刷新后重建目录；
排不下时立即清除旧结果与输入快照，任何孔况勾选都无法带回旧单。
"""

from __future__ import annotations

import os
import re

from flask import Flask, flash, render_template, request, session

from .optimizer import MAX_PAINTINGS, MAX_POINTS, PlanError, analyze

POINT_X_RE = re.compile(r"^point_x_(\d+)$")
PAINT_RE = re.compile(r"^paint_width_([01])_(\d+)$")


def _parse_float(raw, field_name):
    try:
        return float(str(raw).strip())
    except (TypeError, ValueError):
        raise PlanError(f"{field_name}需要填写数字")


def parse_form(form):
    """把网页表单解析成 solve() 所需结构，并回传一份用于回填表单的数据。"""
    wall_width = _parse_float(form.get("wall_width"), "墙宽")
    if wall_width <= 0:
        raise PlanError("墙宽必须为正数")

    point_rows = sorted(int(m.group(1)) for key in form.keys() if (m := POINT_X_RE.match(key)))
    if len(point_rows) > MAX_POINTS:
        raise PlanError(f"挂点最多 {MAX_POINTS} 个")

    points = []
    seen_x = set()
    for row in point_rows:
        raw_x = form.get(f"point_x_{row}", "").strip()
        if raw_x == "":
            continue  # 空行直接忽略
        x = _parse_float(raw_x, f"第 {len(points) + 1} 个挂点的位置")
        if x < 0 or x > wall_width:
            raise PlanError(f"挂点位置 {x:g} 超出墙面 [0, {wall_width:g}]")
        if x in seen_x:
            raise PlanError(f"挂点位置 {x:g} 重复，同一位置只能有一个挂点")
        seen_x.add(x)
        points.append(
            {
                "id": str(len(points)),
                "x": x,
                "has_hole": bool(form.get(f"point_hole_{row}")),
            }
        )
    if not points:
        raise PlanError("至少需要 1 个挂点")

    shows = []
    echo_shows = []
    paint_rows = sorted(
        (int(s), int(n))
        for key in form.keys()
        if (m := PAINT_RE.match(key))
        for s, n in [(int(m.group(1)), int(m.group(2)))]
    )
    for show_idx in (0, 1):
        name = (form.get(f"show_name_{show_idx}") or f"第 {show_idx + 1} 档").strip()
        paintings = []
        echo_paintings = []
        rows = [n for s, n in paint_rows if s == show_idx]
        for n in rows:
            raw_width = form.get(f"paint_width_{show_idx}_{n}", "").strip()
            if raw_width == "":
                echo_paintings.append({"width": "", "pin": ""})
                continue
            width = _parse_float(raw_width, f"{name}第 {len(paintings) + 1} 幅画的宽度")
            if width <= 0:
                raise PlanError(f"{name}第 {len(paintings) + 1} 幅画的宽度必须为正数")
            if len(paintings) >= MAX_PAINTINGS:
                raise PlanError(f"{name}最多录入 {MAX_PAINTINGS} 幅画")
            pin = form.get(f"paint_pin_{show_idx}_{n}", "").strip()
            paintings.append({"width": width, "pin": pin})
            echo_paintings.append({"width": width, "pin": pin})
        shows.append({"name": name, "paintings": paintings})
        echo_shows.append({"name": name, "paintings": echo_paintings})

    echo = {"wall_width": wall_width, "points": points, "shows": echo_shows}
    clean_input = {"wall_width": wall_width, "points": points, "shows": shows}
    return wall_width, points, shows, echo, clean_input


def create_app():
    app = Flask(__name__)
    app.secret_key = os.environ.get("SECRET_KEY", "dev-secret-key-change-me")

    def _render_index(plan, echo, catalog, sample=None):
        return render_template(
            "index.html", plan=plan, echo=echo, catalog=catalog, sample=sample
        )

    @app.route("/", methods=["GET", "POST"])
    def index():
        if request.method == "POST":
            echo = None
            try:
                wall_width, points, shows, echo, clean_input = parse_form(request.form)
                package = analyze(wall_width, points, shows)
                plan = package["view"]
                catalog = package["catalog"]
                # 会话只存小规模输入快照与表单回填数据（不存完整结果/目录，
                # 避免 16 挂点大场景下 Cookie 超过浏览器 4KB 上限）；
                # 刷新页面时用 last_input 重建结果与候选目录，孔况重排仍可用。
                session["last_input"] = clean_input
                session["echo"] = echo
                flash(
                    f"联排完成：新增孔 {plan['new_hole_count']} 个，"
                    f"复用已有孔 {plan['reused_hole_count']} 个。"
                    "核对墙上孔况时直接勾选/取消「已有孔」，结果即时重排。",
                    "ok",
                )
                return _render_index(plan, echo, catalog)
            except PlanError as exc:
                # 先撤掉旧施工结果与输入快照：排不出就不保留任何旧方案，
                # 页面也不输出候选目录，勾孔况不可能带回旧单。
                session.pop("last_input", None)
                flash(f"排不下，已撤掉上次施工结果：{exc}", "error")
                return _render_index(None, echo, None)

        # GET /?clear=1 —— 「清空表单」：连会话里的上次结果一起清掉
        if request.args.get("clear") == "1":
            session.pop("last_input", None)
            session.pop("echo", None)
            return _render_index(None, None, None)

        # GET /?sample=1 —— 填入示例数据（与旧结果不匹配，撤掉旧联排）
        if request.args.get("sample") == "1":
            session.pop("last_input", None)
            return _render_index(None, SAMPLE_DATA, None, sample=SAMPLE_DATA)

        # 普通 GET（含联排后刷新）：用会话快照重建完整页面与候选目录
        echo = session.pop("echo", None)
        catalog = None
        plan = None
        last_input = session.get("last_input")
        if last_input:
            try:
                package = analyze(
                    last_input["wall_width"],
                    last_input["points"],
                    last_input["shows"],
                )
                plan = package["view"]
                catalog = package["catalog"]
            except PlanError:
                session.pop("last_input", None)
                plan = None
        return _render_index(plan, echo, catalog)

    return app


SAMPLE_DATA = {
    "wall_width": 400,
    "points": [
        {"id": "0", "x": 40, "has_hole": False},
        {"id": "1", "x": 90, "has_hole": True},
        {"id": "2", "x": 150, "has_hole": False},
        {"id": "3", "x": 210, "has_hole": True},
        {"id": "4", "x": 280, "has_hole": False},
        {"id": "5", "x": 350, "has_hole": False},
    ],
    "shows": [
        {
            "name": "首展·山水",
            "paintings": [
                {"width": 80, "pin": ""},
                {"width": 60, "pin": ""},
                {"width": 100, "pin": ""},
            ],
        },
        {
            "name": "次展·花鸟",
            "paintings": [
                {"width": 70, "pin": ""},
                {"width": 90, "pin": "3"},
                {"width": 50, "pin": ""},
            ],
        },
    ],
}
