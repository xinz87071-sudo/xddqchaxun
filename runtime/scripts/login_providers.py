"""Task-scoped login provider selection. Unknown values fail closed.

* ``legacy`` keeps the historical 37 SDK credential login (channel_login.py).
* ``ni`` runs the NI login chain taken from the reference ``ni`` project
  (AuthServiceImpl.allLogin / loginByToken): saved channel authorization first,
  one full channel login only when needed (ni_login.py).

The provider is fixed once when a login task starts and never switched
mid-task. There is no environment override: the per-account setting in the
account catalogue is the single persisted source of truth; an explicit
CLI/keyword argument is a single-task override for tests or operators.
"""
from __future__ import annotations

from typing import Any

PROVIDERS = ('legacy', 'ni')
DEFAULT_PROVIDER = 'ni'


class LoginProviderConfigError(ValueError):
    """Unknown login provider value. Fail closed instead of guessing."""

    def __init__(self, value: Any):
        self.value = value
        super().__init__('未知的登录方式配置')


def normalize_login_provider(value: Any) -> str:
    """Return '' for "not specified", a valid provider name, or raise."""
    if value is None:
        return ''
    text = str(value).strip().lower()
    if not text:
        return ''
    if text not in PROVIDERS:
        raise LoginProviderConfigError(value)
    return text


def resolve_login_provider(explicit: Any = None, configured: Any = None) -> str:
    """Resolve the provider fixed for one task.

    ``explicit`` (CLI/single-task override) wins over the account's persisted
    ``loginMethod``; both are validated. Missing values default to NI.
    """
    for value in (explicit, configured):
        provider = normalize_login_provider(value)
        if provider:
            return provider
    return DEFAULT_PROVIDER
