"""联排页孔况重排的 Web 契约测试：

- 成功联排页内嵌候选目录 JSON 与 rerank.js / app.js；
- 刷新（GET /）凭会话输入快照重建目录，孔况重排仍可用；
- /?clear=1 与排不下的提交都会撤掉结果，页面不输出目录；
- 静态重排核心可访问。
"""

import json
import re

import pytest

from app.app import SAMPLE_DATA, create_app

# 与 tests/e2e/browser_check.mjs、/tmp 实测同一组 16 挂点 / 两档各 4 幅数据
WALL = 1600
XS = [60, 160, 260, 360, 480, 580, 680, 780, 900, 1000, 1100, 1200, 1320, 1420, 1500, 1560]
HOLE_ROWS = {0, 4, 9, 13}  # 第 1、5、10、14 号点初始已有孔
WIDTHS_A = [140, 100, 160, 120]
WIDTHS_B = [90, 130, 110, 150]


@pytest.fixture()
def client():
    app = create_app()
    app.config["TESTING"] = True
    return app.test_client()


def scenario_form(**overrides):
    data = {"wall_width": str(WALL), "show_name_0": "首展·山海", "show_name_1": "次展·花鸟"}
    for i, x in enumerate(XS):
        data[f"point_x_{i}"] = str(x)
        if i in HOLE_ROWS:
            data[f"point_hole_{i}"] = "on"
    for pi, w in enumerate(WIDTHS_A):
        data[f"paint_width_0_{pi}"] = str(w)
    for pi, w in enumerate(WIDTHS_B):
        data[f"paint_width_1_{pi}"] = str(w)
    data.update(overrides)
    return data


CAT_RE = re.compile(r'<script id="plan-data" type="application/json">(.*?)</script>', re.S)


def extract_catalog(body: str):
    m = CAT_RE.search(body)
    assert m, "页面缺少 #plan-data 候选目录"
    return json.loads(m.group(1))


def test_success_page_embeds_catalog_and_client_assets(client):
    resp = client.post("/", data=scenario_form())
    assert resp.status_code == 200
    body = resp.data.decode()
    assert "联排完成" in body
    assert 'id="result-section"' in body
    assert 'id="hole-checklist"' in body
    assert 'id="stale-banner"' in body
    assert 'id="reset-holes"' in body
    assert 'src="/static/rerank.js"' in body
    assert 'src="/static/app.js"' in body

    cat = extract_catalog(body)
    assert cat["wallWidth"] == WALL
    assert cat["pointCount"] == 16
    assert len(cat["points"]) == 16
    assert cat["existingMask"] == sum(1 << i for i in HOLE_ROWS)
    assert len(cat["plans"]) == cat["unionCount"]
    assert 0 <= cat["originalId"] < len(cat["plans"])
    for plan in cat["plans"]:
        assert len(plan) == 2 and all(isinstance(m, int) for m in plan)
    # 初始服务端联排就是目录中的原始锚点方案
    a, b = cat["plans"][cat["originalId"]]
    assert a == 8722 and b == 8722
    # 服务端渲染的汇总与原始方案一致：新增 1、复用 3、使用 4
    assert "新增孔 1 个" in body
    assert "复用已有孔 3 个" in body
    assert "合计使用挂点 4 个" in body


def test_static_rerank_core_served(client):
    resp = client.get("/static/rerank.js")
    assert resp.status_code == 200
    assert "choosePlan" in resp.get_data(as_text=True)
    resp = client.get("/static/app.js")
    assert resp.status_code == 200
    assert "markStale" in resp.get_data(as_text=True)
    assert "plan-data" in resp.get_data(as_text=True)


def test_get_refresh_rebuilds_catalog_from_session(client):
    client.post("/", data=scenario_form())
    resp = client.get("/")
    assert resp.status_code == 200
    cat = extract_catalog(resp.data.decode())
    assert cat["originalId"] == 5765
    assert cat["plans"][cat["originalId"]] == [8722, 8722]


def test_session_cookie_stays_bounded_for_max_scenario(client):
    # 会话只存输入快照；16 挂点 / 4+4 画时 Cookie 必须远低于浏览器 4KB 上限
    resp = client.post("/", data=scenario_form())
    session_headers = [c for c in resp.headers.get_all("Set-Cookie") if c.startswith("session=")]
    assert session_headers, "应下发 session Cookie"
    value = session_headers[0].split("=", 1)[1].split(";", 1)[0]
    assert len(value) < 3000, len(value)


def test_clear_link_removes_result_and_catalog(client):
    client.post("/", data=scenario_form())
    resp = client.get("/?clear=1")
    body = resp.data.decode()
    assert resp.status_code == 200
    assert 'id="result-section"' not in body
    assert 'id="plan-data"' not in body
    with client.session_transaction() as sess:
        assert "plan" not in sess
        assert "last_input" not in sess


def test_impossible_submission_drops_catalog_and_session(client):
    client.post("/", data=scenario_form())
    with client.session_transaction() as sess:
        assert "last_input" in sess

    bad = scenario_form(**{f"paint_width_0_{pi}": "500" for pi in range(4)})
    resp = client.post("/", data=bad)
    body = resp.data.decode()
    assert resp.status_code == 200
    assert "排不下" in body
    assert "已撤掉上次施工结果" in body
    assert "首展·山海" in body  # 原因中带档名
    assert 'id="result-section"' not in body
    assert 'id="plan-data"' not in body
    assert 'id="punch-body"' not in body

    with client.session_transaction() as sess:
        assert "plan" not in sess
        assert "last_input" not in sess

    # 再 GET 首页也不应恢复旧单
    resp = client.get("/")
    body = resp.data.decode()
    assert 'id="result-section"' not in body
    assert "打孔单" not in body


def test_sample_then_submit_still_embeds_catalog(client):
    resp = client.get("/?sample=1")
    assert resp.status_code == 200
    sample = SAMPLE_DATA
    data = {"wall_width": str(sample["wall_width"]),
            "show_name_0": "首展", "show_name_1": "次展"}
    for i, p in enumerate(sample["points"]):
        data[f"point_x_{i}"] = str(p["x"])
        if p["has_hole"]:
            data[f"point_hole_{i}"] = "on"
    for si, sh in enumerate(sample["shows"]):
        for pi, p in enumerate(sh["paintings"]):
            data[f"paint_width_{si}_{pi}"] = str(p["width"])
            if p["pin"]:
                data[f"paint_pin_{si}_{pi}"] = p["pin"]
    resp = client.post("/", data=data)
    assert resp.status_code == 200
    cat = extract_catalog(resp.data.decode())
    assert cat["pointCount"] == 6
    assert cat["shows"][1]["widths"][1] == 90
