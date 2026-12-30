"""Explicit, approved local policies; never promotes daily-growth candidates.

Exact calendar-day factors and four rank prefixes need their own validation.
The existing 1/7/14/28-day candidate files do NOT satisfy this contract.
"""
from bisect import bisect_left, bisect_right
from datetime import date, datetime, timedelta, timezone
from fractions import Fraction
import re


def power_int(value):
    if not isinstance(value, str) or not re.fullmatch(r'0|[1-9][0-9]{0,79}', value):
        raise ValueError('planner_invalid_power')
    return int(value)


def personal_prediction(base, power, bps, days):
    return (base + power + power * bps * days // 300000) // 2


def approved_personal(bundle, approved_day):
    """Only an explicitly enabled report inside the approved hash-bound bundle.
    Two consecutive full calendar months, each improving on the same cases.
    """
    config = bundle.get('personalGrowth')
    if not isinstance(config, dict) or config.get('enabled') is not True:
        return False
    from planner_local_data import digest
    try:
        if (config['kind'] != 'personal-half-v1' or config['growthSha256'] != digest(bundle['growth']['bands'])
                or not isinstance(config['periods'], list) or len(config['periods']) < 2):
            return False
        previous = None
        for row in config['periods']:
            left, right = date.fromisoformat(row['start']), date.fromisoformat(row['end'])
            if (left.day != 1 or left <= date.fromisoformat(bundle['validation']['testEnd'])
                    or (previous and left != previous) or right > approved_day
                    or right != (left + timedelta(days=32)).replace(day=1)
                    or any(type(row[k]) is not int for k in ('samples','baselinePpm','personalPpm'))
                    or row['samples'] < 100 or not 0 <= row['personalPpm'] < row['baselinePpm']):
                return False
            previous = right
        return True
    except (KeyError, ValueError, TypeError, OverflowError):
        return False


class LocalPolicies:
    def __init__(self, bundle, as_of_day, scope_key, hold_percent):
        try:
            if (type(bundle['schemaVersion']) is not int or bundle['schemaVersion'] != 1 or bundle['status'] != 'validated'
                    or bundle['enabled'] is not True or bundle['eligibleForPlanner'] is not True
                    or bundle['source'] != 'site-only' or not isinstance(bundle['scopeKeys'], list)
                    or not ('*' in bundle['scopeKeys'] or scope_key in bundle['scopeKeys'])
                    or not all(isinstance(x, str) and 1 <= len(x) <= 80 for x in bundle['scopeKeys'])
                    or not re.fullmatch(r'[A-Za-z0-9_.-]{1,80}', bundle['version'])
                    or bundle['approval']['confirmed'] is not True):
                raise ValueError('planner_models_unavailable')
            day = date.fromisoformat(as_of_day)
            validation = bundle['validation']
            if not (date.fromisoformat(validation['trainEnd']) < date.fromisoformat(validation['testStart'])
                    <= date.fromisoformat(validation['testEnd']) < day):
                raise ValueError('planner_models_unavailable')
            if not re.fullmatch('[a-f0-9]{64}', validation['reportSha256']):
                raise ValueError('planner_models_unavailable')
            approved = datetime.fromisoformat(bundle['approval']['at'])
            if approved.tzinfo is None:
                raise ValueError('planner_models_unavailable')
            approved_day = approved.astimezone(timezone(timedelta(hours=8))).date()
            if approved_day > day or approved_day < date.fromisoformat(validation['testEnd']):
                raise ValueError('planner_models_unavailable')
            if type(hold_percent) not in (int, float) or not 0 <= hold_percent <= 100:
                raise ValueError('planner_invalid_input')
            self.hold_percent = Fraction(str(hold_percent))
            self.personal = approved_personal(bundle, approved_day)
            self.version = bundle['version']
            rules = bundle['rules']
            self.base = rules['baseQuotas']
            if (not isinstance(self.base, list) or len(self.base) != 4
                    or any(type(x) is not int or not 0 <= x <= 200 for x in self.base)
                    or not 1 <= sum(self.base) <= 200 or rules['cloudRetirement'] is not True
                    or rules['settlement'] != 'month-first' or not isinstance(rules['version'], str)
                    or not re.fullmatch(r'[A-Za-z0-9_.-]{1,80}', rules['version'])):
                raise ValueError('planner_rule_unavailable')
            growth = bundle['growth']
            if growth['kind'] != 'exact-day-power-bands-v1' or not 1 <= len(growth['bands']) <= 100:
                raise ValueError('planner_growth_unavailable')
            self.bands = []
            for band in growth['bands']:
                lower, upper = power_int(band['lower']), power_int(band['upper'])
                if lower >= upper or (self.bands and lower < self.bands[-1][1]):
                    raise ValueError('planner_growth_unavailable')
                factors = {}
                for days, factor in band['factors'].items():
                    if not re.fullmatch(r'[1-9][0-9]?', days) or not 1 <= int(days) <= 62:
                        raise ValueError('planner_growth_unavailable')
                    if not isinstance(factor, str) or not re.fullmatch(r'[0-9]+(?:\.[0-9]{1,12})?', factor):
                        raise ValueError('planner_growth_unavailable')
                    ratio = Fraction(factor)
                    # This core assumes nondecreasing powers. Reject, never clamp
                    # real declines into invented nonnegative training labels.
                    if not 1 <= ratio <= 100:
                        raise ValueError('planner_growth_decline_unsupported')
                    factors[int(days)] = ratio
                if not factors:
                    raise ValueError('planner_growth_unavailable')
                self.bands.append((lower, upper, factors))
            rating = bundle['rating']
            self.prefixes = rating['prefixes']
            if (rating['kind'] != 'explicit-rank-prefixes-v1' or not isinstance(self.prefixes, list)
                    or len(self.prefixes) != 4 or any(type(x) is not int or x < 0 for x in self.prefixes)
                    or self.prefixes != sorted(self.prefixes)):
                raise ValueError('planner_rating_unavailable')
        except (KeyError, TypeError, OverflowError, AttributeError):
            raise ValueError('planner_models_unavailable') from None

    def hold(self, power, days):
        p = power_int(power)
        if type(days) is not int or days < 0:
            raise ValueError('planner_invalid_days')
        ratio = 1 + self.hold_percent * days / 3000
        return str(p * ratio.numerator // ratio.denominator)

    def grow(self, power, days):
        p = power_int(power)
        if type(days) is not int or days < 0:
            raise ValueError('planner_invalid_days')
        if days == 0:
            return power
        for lower, upper, factors in self.bands:
            if lower <= p < upper:
                if days not in factors:
                    break
                factor = factors[days]
                return str(p * factor.numerator // factor.denominator)
        raise ValueError('planner_growth_outside_validated_support')

    def forecast(self, members, *, prefixes=None):
        prefixes = self.prefixes if prefixes is None else prefixes
        values = [(m['id'], power_int(m['power'])) for m in members]
        if len({mid for mid, _ in values}) != len(values):
            raise ValueError('planner_duplicate_member')
        grades, ties, slots_by_member = {}, {}, {}
        ordered = sorted(power for _, power in values)
        for mid, power in values:
            low = 1 + len(ordered) - bisect_right(ordered, power)
            high = len(ordered) - bisect_left(ordered, power)
            possible = {4 - sum(rank > prefix for prefix in prefixes) for rank in (low, high)}
            # A tie may span multiple boundaries, not just its two endpoints.
            possible.update(4 - sum((prefix + 1) > p for p in prefixes)
                            for prefix in prefixes if low <= prefix + 1 <= high)
            grades[mid] = sorted(possible)
            if len(possible) > 1 and low not in ties:
                # Joint capacity of the tied rank interval; no ID-based tiebreak.
                bounds = [0, *prefixes, len(ordered)]
                ties[low] = [max(0, min(high, b) - max(low - 1, a))
                             for a, b in zip(bounds, bounds[1:])]
            if low in ties:
                slots_by_member[mid] = (low, ties[low])
        return {'byMember': grades, 'tieSlots': slots_by_member,
                'line': {'kind': 'local-explicit-rank-prefixes', 'version': self.version}}
