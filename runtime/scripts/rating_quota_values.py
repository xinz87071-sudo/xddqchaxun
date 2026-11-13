"""Pure validation of observed guild rating caps and their JSON evidence."""
import datetime as dt
import re


SHANGHAI = dt.timezone(dt.timedelta(hours=8))


def integer(value, minimum=0):
    return isinstance(value, int) and not isinstance(value, bool) and value >= minimum


def timestamp(value):
    if not isinstance(value, str):
        raise ValueError('planner_invalid_input')
    result = dt.datetime.fromisoformat(value)
    return result.replace(tzinfo=SHANGHAI) if result.tzinfo is None else result.astimezone(SHANGHAI)


def quota_integer(value):
    if isinstance(value, str) and re.fullmatch('[0-9]+', value):
        value = int(value)
    return value if integer(value) and value <= 200 else None


def collected_grade_values(row):
    """limit is the editable configured maxNum, never occupied num or origin."""
    grades = row.get('grade_list')
    if not isinstance(grades, list) or len(grades) != 4:
        return None
    normalized = {}
    for grade in grades:
        if not isinstance(grade, dict):
            return None
        rate, limit, current = (quota_integer(grade.get(k)) for k in ('rate', 'limit', 'current'))
        if rate not in (4, 3, 2, 1) or rate in normalized or limit is None or current is None:
            return None
        normalized[rate] = (limit, current)
    member_count = quota_integer(row.get('member_count'))
    if member_count is None or sum(pair[1] for pair in normalized.values()) > member_count:
        return None
    return ([normalized[rate][0] for rate in (4, 3, 2, 1)],
            [normalized[rate][1] for rate in (4, 3, 2, 1)])


def strict_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('planner_invalid_input')
        result[key] = value
    return result


def reject_constant(value):
    raise ValueError('planner_invalid_input')
