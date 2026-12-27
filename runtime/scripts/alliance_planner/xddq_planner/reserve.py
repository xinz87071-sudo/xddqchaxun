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


def settle(pending, team, next_holds):
    """After the grade and admissions, pay only members who stop holding."""
    remaining, paid = {}, {}
    for mid, gap in pending.items():
        if mid not in team or mid in next_holds:
            remaining[mid] = gap
        else:
            amount = gap * RECOVERY_PERCENT // 100
            if amount:
                paid[mid] = str(amount)
    return remaining, paid


def after(powers, paid):
    if not paid:
        return powers
    return {**powers, **{mid: str(int(powers[mid]) + int(value)) for mid, value in paid.items()}}
