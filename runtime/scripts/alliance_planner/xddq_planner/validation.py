"""Shared fail-closed snapshot guards for every admission path."""
from datetime import date


def valid_grade(value):
    return type(value) is int and 0 <= value <= 4


def checked_ratings(overview, context):
    ratings = context.get('ratings') or {}
    day, rating_day = overview.get('date'), ratings.get('ratingDate')
    try:
        parsed, settled = date.fromisoformat(day), date.fromisoformat(rating_day)
    except (ValueError, TypeError):
        raise ValueError('名册与评级日期无效') from None
    if (context.get('day') != day or ratings.get('ready') is not True
            or ratings.get('missing') is not False or settled.day != 1
            or settled > parsed or rating_day[:7] != day[:7]):
        raise ValueError('这个妖盟的本月评级尚不完整')
    members = overview.get('members')
    total = (overview.get('guild') or {}).get('total')
    if (not isinstance(members, list) or type(total) is not int or total != len(members)
            or any(not isinstance(m, dict) or not isinstance(m.get('id'), str) or not m['id'] for m in members)
            or len({m['id'] for m in members}) != len(members)):
        raise ValueError('妖盟完整名册暂不可用')
    rows = ratings.get('members')
    if not isinstance(rows, list):
        raise ValueError('评级名单尚不完整')
    rates = {}
    for row in rows:
        if (not isinstance(row, dict) or not isinstance(row.get('id'), str) or not row['id']
                or row['id'] in rates or not valid_grade(row.get('rate'))):
            raise ValueError('评级名单重复或存在无效评级')
        rates[row['id']] = row['rate']
    if any(m['id'] not in rates for m in members):
        raise ValueError('本盟成员评级尚不完整')
    return rates
