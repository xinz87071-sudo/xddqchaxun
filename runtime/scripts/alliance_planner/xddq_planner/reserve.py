"""Site-only deferred growth. Settlement power never includes a same-day payout."""
from .growth import step_power

RECOVERY_PERCENT = 90


def accrue(cohorts, pending, opening, closing, held, days):
    """Store the undiscounted gap in integers until payout, not a second power.

    Continue the normal-growth projection while held. Credit only new missed
    growth. Never multiply a carried balance by the recovery rate a second
    time, and never credit a negative gap. Outside a hold the balance is flat.
    """
    if not cohorts.get('reserveRecoveryPercent') or not held:
        return pending
    result = pending.copy()
    for mid in held:
        carried = pending.get(mid, 0)
        natural = step_power(str(int(opening[mid]) + carried), days, cohorts=cohorts, member_id=mid)
        gap = int(natural) - int(closing[mid])
        if gap > carried:
            result[mid] = gap
    return result


def available(pending, team):
    return {mid: str(gap * RECOVERY_PERCENT // 100) for mid, gap in pending.items()
            if mid in team and gap * RECOVERY_PERCENT >= 100}


def settle(pending, team, next_holds, percent=None):
    """A date override applies after grading and admissions, even if holding continues.

    Store the unredeemed gross gap. Inverting the floor keeps the recoverable
    integer balance exact across partial payouts; never discount it again.
    """
    remaining, paid = {}, {}
    for mid, gap in pending.items():
        if mid not in team or (percent is None and mid in next_holds) or percent == 0:
            remaining[mid] = gap
        else:
            credit = gap * RECOVERY_PERCENT // 100
            amount = credit if percent is None else credit * percent // 100
            if amount:
                paid[mid] = str(amount)
            if credit > amount:
                remaining[mid] = ((credit - amount)*100 + RECOVERY_PERCENT - 1) // RECOVERY_PERCENT if amount else gap
    return remaining, paid


def after(powers, paid):
    if not paid:
        return powers
    return {**powers, **{mid: str(int(powers[mid]) + int(value)) for mid, value in paid.items()}}
