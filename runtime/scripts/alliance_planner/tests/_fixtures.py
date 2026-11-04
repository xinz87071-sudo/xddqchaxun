"""测试用合成数据。

数据刻意做得很小，但保留了真实接口的字段形状：
本盟 5 人、合区参考池 50 人、至尊线按候选池前 4% 计算。
"""

from __future__ import annotations

import sys
from pathlib import Path

SRC = Path(__file__).resolve().parents[1]
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

DAY = "2026-11-01"
RATING = "2026-11-01"


def make_case():
    outsiders = [
        2000, 1900, 1200, 1175, 1150, 1125, 1100, 1075, 1050, 1025,
        1000, 975, 950, 925, 900, 875, 850, 825, 800, 775, 750, 725,
        700, 675, 650, 625, 600, 575, 550, 525, 500, 475, 450, 425,
        400, 375, 350, 325, 300, 275, 250, 225, 200, 175, 150,
    ]
    own = [
        ("own_a", "甲", 1500),
        ("own_b", "乙", 1400),
        ("own_c", "丙", 1300),
        ("own_d", "丁", 40),
        ("own_e", "戊", 30),
    ]
    rows = [(f"out_{i:02d}", f"外{i}", p) for i, p in enumerate(outsiders)]
    rows += own
    rows.sort(key=lambda x: x[2], reverse=True)

    # 50 人参考池，前 4% 为至尊；其余按 11 巅峰、15 精锐、15 逍遥。
    quota = len(rows) * 4 // 100
    rates: dict[str, int] = {}
    for i, (mid, _name, _power) in enumerate(rows):
        rank = i + 1
        if rank <= quota:
            rate = 4
        elif rank <= quota + 11:
            rate = 3
        elif rank <= quota + 11 + 15:
            rate = 2
        elif rank <= quota + 11 + 15 + 15:
            rate = 1
        else:
            rate = 0
        rates[mid] = rate

    region_members = [
        {"id": mid, "name": name, "power": str(power), "rate": rates[mid],
         "guild": "测试盟" if mid.startswith("own") else "外盟"}
        for mid, name, power in rows
    ]
    pool = {
        "memberCount": len(rows),
        "topMembers": [{"id": mid, "power": str(power)} for mid, _name, power in rows],
    }
    model_ref = {
        "id": "calibrated",
        "pool": pool,
        "parameter": {"kind": "proportion", "numerator": "4", "denominator": "100"},
    }
    overview = {
        "date": DAY,
        "days": 30,
        "guild": {"id": "wy_g_test", "name": "测试盟", "server": "测试服", "total": len(own)},
        "members": [
            {"id": mid, "name": name, "power": str(power), "changes": {}}
            for mid, name, power in own
        ],
    }
    context = {
        "day": DAY,
        "ratings": {
            "ready": True,
            "missing": False,
            "ratingDate": RATING,
            "members": [{"id": mid, "rate": rates[mid]} for mid, _name, _power in rows],
        },
    }
    region = {
        "catalogDay": DAY,
        "ratingDate": RATING,
        "defaultModel": "calibrated",
        "candidateModels": [model_ref],
        "members": region_members,
    }
    cohorts = {
        "day": DAY,
        "sampleMinimum": 1,
        "bands": [
            {"lower": "0", "upper": "100", "effectiveDailyGain": "0", "effectiveSamples": 10},
            {"lower": "100", "upper": "1800", "effectiveDailyGain": "100", "effectiveSamples": 10},
            {"lower": "1800", "upper": None, "effectiveDailyGain": "0", "effectiveSamples": 10},
        ],
    }
    return {
        "overview": overview,
        "context": context,
        "region": region,
        "cohorts": cohorts,
        "capacity": 65,
        "current": [2, 3, 5, 5],
        "memberGrowth": {
            "own_a": {"mode": "manual", "percent": 100},
            "own_b": {"mode": "manual", "percent": 10},
            "own_c": {"mode": "manual", "percent": 5},
        },
        "lockedIds": [],
        "specialGrowth": [],
        "arrivals": [0, 4, 0, 0, 0],
        "named": [],
        "growthOverride": None,
        "lineGrowth": None,
        "targetGrowthOverride": None,
    }


def case_one_peak_target():
    p = make_case()
    p["arrivals"] = [0, 1, 0, 0, 0]
    return p
