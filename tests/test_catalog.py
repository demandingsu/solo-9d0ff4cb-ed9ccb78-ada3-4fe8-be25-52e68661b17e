"""候选目录（浏览器孔况重排的数据基础）测试。

覆盖：
- analyze() 产出的精简目录与全量笛卡尔积在“任意孔况掩码”下选出的方案一致
  （精简只按并集掩码归并代表，且强制保留原始联排作为锚点）；
- 目录契约：每个方案都是两档合法掩码对、originalId 指向服务端首联排；
- 平局锚点规则确实能在 (新增孔数, 使用点数) 平局时选回原始联排；
- 16 挂点 / 4+4 画的最大规模下目录体积有界。
"""

import json
import random

import pytest

from app.optimizer import MAX_POINTS, PlanError, Point, _enum_arrangements, _prepare, analyze


def _legal_masks(wall_width, xs, widths, pins=None):
    pts = [Point(str(i), float(x), False) for i, x in enumerate(xs)]
    pins = pins or [""] * len(widths)
    paintings = [type("P", (), {"width": float(w), "pin": p})() for w, p in zip(widths, pins)]
    try:
        arrangements = _enum_arrangements(paintings, pts, wall_width)
    except PlanError:
        return set()  # 指定挂点不存在/越界同样意味着该档无合法排法
    return {mask for mask, _ in arrangements}


def _oracle_choose_full_ordered(ordered_pairs, existing, original_pair):
    """按优化器 DFS 配对顺序扫描的独立选择器。

    排序键与浏览器一致：(新增, 使用, 原始锚点, 并集掩码)；
    键完全相同（同一并集的不同拆分配对）时保留枚举顺序中的第一个，
    这正是服务端精简目录为每个并集保留的代表方案。
    """
    best_pair = None
    best_key = None
    for pair in ordered_pairs:
        ma, mb = pair
        used = ma | mb
        key = (
            (used & ~existing).bit_count(),
            used.bit_count(),
            0 if pair == original_pair else 1,
            used,
        )
        if best_key is None or key < best_key:
            best_key, best_pair = key, pair
    return best_pair


def _catalog_choose(catalog, existing):
    """用与 rerank.js 相同的规则在精简目录上选择（Python 镜像，独立写法）。"""
    plans = catalog["plans"]
    original_id = catalog["originalId"]
    best_i = None
    best_key = None
    for i, (a, b) in enumerate(plans):
        used = a | b
        key = (
            (used & ~existing).bit_count(),
            used.bit_count(),
            0 if i == original_id else 1,
            used,
            i,
        )
        if best_key is None or key < best_key:
            best_key, best_i = key, i
    return tuple(plans[best_i])


@pytest.mark.parametrize("trial", range(40))
def test_reduced_catalog_matches_full_for_every_hole_mask(trial):
    rng = random.Random(1000 + trial)
    wall = rng.choice([100, 160, 220])
    npts = rng.randint(1, 9)
    xs = sorted(rng.sample(range(5, wall, 5), npts))
    if len(xs) < npts:  # 极端小墙时保证不重复
        xs = list(range(10, 10 * npts + 1, 10))
        wall = max(wall, xs[-1] + 10)
    shows = []
    width_sets = []
    for _ in range(2):
        n = rng.randint(0, 4)
        widths = [float(rng.choice([10, 20, 30, 40, 60])) for _ in range(n)]
        pins = []
        if rng.random() < 0.3 and n and npts:
            pins = [str(rng.randrange(npts)) for _ in range(n)]
        else:
            pins = [""] * n
        shows.append({"name": "S", "paintings": [
            {"width": w, "pin": p} for w, p in zip(widths, pins)]})
        width_sets.append((widths, pins))

    points = [{"id": str(i), "x": float(x), "has_hole": rng.random() < 0.4}
              for i, x in enumerate(xs)]
    try:
        pkg = analyze(wall, points, shows)
    except PlanError:
        # 随机构造可能无解（宽画 + 密点）；两侧枚举都应判定排不下
        for (widths, pins) in width_sets:
            if not _legal_masks(wall, xs, widths, pins):
                return
        pytest.fail("analyze 判定无解但独立枚举找到合法排法")
    catalog = pkg["catalog"]

    # 用同一套枚举器按 DFS 首次发现顺序重建全量配对（测试侧独立组装与选择）
    _pts, per_show, _existing = _prepare(wall, points, shows)
    ordered_masks_a = list(per_show[0][2].keys())
    ordered_masks_b = list(per_show[1][2].keys())
    legal_sets = [set(ordered_masks_a), set(ordered_masks_b)]
    ordered_pairs = [(ma, mb) for ma in ordered_masks_a for mb in ordered_masks_b]

    original_pair = tuple(catalog["plans"][catalog["originalId"]])
    assert original_pair in ordered_pairs

    # 目录里的每个方案都必须是合法掩码对
    for a, b in catalog["plans"]:
        assert a in legal_sets[0] and b in legal_sets[1]
    # 每个并集掩码在精简目录中至多出现一次
    unions = [a | b for a, b in catalog["plans"]]
    assert len(unions) == len(set(unions))
    assert catalog["pairCount"] == len(ordered_pairs)
    assert catalog["unionCount"] == len(catalog["plans"])

    # 穷举所有孔况掩码（npts <= 9 -> 最多 512），验证精简选择与全量选择一致
    for existing in range(1 << npts):
        full_winner = _oracle_choose_full_ordered(ordered_pairs, existing, original_pair)
        reduced_winner = _catalog_choose(catalog, existing)
        assert reduced_winner == full_winner, (
            trial, existing, full_winner, reduced_winner)


def test_original_id_matches_server_view():
    xs = [60, 160, 260, 360, 480, 580, 680, 780, 900, 1000, 1100, 1200, 1320, 1420, 1500, 1560]
    holes = {0, 4, 9, 13}
    points = [{"id": str(i), "x": float(x), "has_hole": i in holes} for i, x in enumerate(xs)]
    shows = [
        {"name": "首展·山海", "paintings": [{"width": w, "pin": ""} for w in (140, 100, 160, 120)]},
        {"name": "次展·花鸟", "paintings": [{"width": w, "pin": ""} for w in (90, 130, 110, 150)]},
    ]
    pkg = analyze(1600, points, shows)
    view, cat = pkg["view"], pkg["catalog"]
    a, b = cat["plans"][cat["originalId"]]
    # 服务端视图中每档挂画的挂点序号序列必须等于原始方案掩码的置位下标
    for si, mask in enumerate((a, b)):
        indices = [i for i in range(len(xs)) if mask & (1 << i)]
        view_indices = [p["point_index"] for p in view["shows"][si]["paintings"]]
        assert view_indices == indices
    assert view["new_hole_count"] == 1
    assert view["used_count"] == 4


def test_tie_anchor_keeps_original_positions():
    # 与浏览器实测同一数据集：取消第 5 号点（下标 4）的已有孔后，
    # 原始方案 O 与另一方案在 (新增孔=2, 使用点=4) 上平局，
    # 无锚点的稳定掩码会选 U=8714 的方案，而需求要求选回 O(U=8722)。
    xs = [60, 160, 260, 360, 480, 580, 680, 780, 900, 1000, 1100, 1200, 1320, 1420, 1500, 1560]
    holes = {0, 4, 9, 13}
    points = [{"id": str(i), "x": float(x), "has_hole": i in holes} for i, x in enumerate(xs)]
    shows = [
        {"name": "A", "paintings": [{"width": w, "pin": ""} for w in (140, 100, 160, 120)]},
        {"name": "B", "paintings": [{"width": w, "pin": ""} for w in (90, 130, 110, 150)]},
    ]
    cat = analyze(1600, points, shows)["catalog"]
    original_id = cat["originalId"]
    original_pair = tuple(cat["plans"][original_id])
    assert original_pair == (8722, 8722)

    # E = 初始孔况去掉下标 4（第 5 号点取消勾选）
    e_tie = cat["existingMask"] ^ (1 << 4)

    anchored = _catalog_choose(cat, e_tie)
    assert anchored == original_pair

    # 不使用原始锚点时，稳定最小掩码选出的是另一个方案
    plans = cat["plans"]

    def no_anchor_choice(existing):
        def key(i):
            a, b = plans[i]
            u = a | b
            return ((u & ~existing).bit_count(), u.bit_count(), u, i)
        return tuple(plans[min(range(len(plans)), key=key)])

    assert no_anchor_choice(e_tie) != original_pair


def test_max_scale_catalog_is_bounded():
    # 最坏组合数形态：16 点、两档各 4 幅、画很窄 -> 全量配对超过 300 万，
    # 精简目录仍必须小到可以直接内嵌页面。
    xs = [10 + i * 90 for i in range(MAX_POINTS)]
    points = [{"id": str(i), "x": float(x), "has_hole": False} for i, x in enumerate(xs)]
    shows = [
        {"name": "A", "paintings": [{"width": 1.0, "pin": ""} for _ in range(4)]},
        {"name": "B", "paintings": [{"width": 1.0, "pin": ""} for _ in range(4)]},
    ]
    pkg = analyze(xs[-1] + 10, points, shows)
    cat = pkg["catalog"]
    assert cat["pairCount"] == 1820 * 1820
    assert len(cat["plans"]) <= 1 << MAX_POINTS
    encoded = json.dumps(cat, ensure_ascii=False)
    assert len(encoded.encode("utf-8")) < 2_000_000
    # Python 镜像选择器的粗性能检查（浏览器内由 JS 完成，量级相同）
    import time
    t0 = time.perf_counter()
    for e in range(32):
        _catalog_choose(cat, e)
    assert time.perf_counter() - t0 < 3.0
