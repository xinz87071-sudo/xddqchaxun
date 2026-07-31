# -*- coding: utf-8 -*-
from __future__ import annotations
import importlib.util
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "outputs"
INDEX = ROOT / "index.html"


def load_render_index():
    path = ROOT / "scripts" / "render_index.py"
    spec = importlib.util.spec_from_file_location("render_index", path)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


def test_top3_plane_data_exists():
    p = OUT / "cross_top3_union_member_attrs_latest.json"
    assert p.exists(), f"missing {p}"
    data = json.loads(p.read_text(encoding="utf-8"))
    assert data.get("topN") == 3
    assert len(data.get("topUnions") or []) == 3
    assert data.get("crossServerCount") == 32
    assert data.get("memberCount") == 183
    assert data.get("okCount") == 183
    names = [u.get("union_name") for u in data.get("topUnions", [])]
    assert "❤️‍🔥浮生梦" in names
    assert "❤️‍🔥青云渡" in names
    assert "❤️‍🔥忘忧川" in names


def test_render_index_is_query_and_ranking_only():
    mod = load_render_index()
    mod.main()
    html = INDEX.read_text(encoding="utf-8")
    required = [
        "本位面妖盟排行查询",
        "常规妖盟总战力前三",
        "union-card",
        "点击查看全妖盟成员属性",
        "data-union",
        "selectUnion",
        "memberTable",
        "全部三个妖盟",
        "❤️‍🔥浮生梦",
        "❤️‍🔥青云渡",
        "❤️‍🔥忘忧川",
    ]
    for s in required:
        assert s in html, s
    forbidden = [
        "网站框架",
        "联盟版图框架",
        "本位面山头/区服表",
        "蜀山成员战力与属性",
        "先搭好网站框架",
        "其它模块保留位置",
        "官方榜单快照",
        "全服官网数据",
    ]
    for s in forbidden:
        assert s not in html, s


def main():
    tests = [test_top3_plane_data_exists, test_render_index_is_query_and_ranking_only]
    for t in tests:
        t()
        print(f"PASS {t.__name__}")


if __name__ == "__main__":
    main()
