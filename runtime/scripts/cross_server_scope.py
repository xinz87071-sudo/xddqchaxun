"""Check account identity without treating a legacy window as merge progress."""
from __future__ import annotations

from typing import Any, Iterable


def validate_cross_server_scope(
    server_ids: Iterable[int],
    start: Any = None,
    end: Any = None,
    *,
    source_server_id: int | None = None,
) -> None:
    """The direct response defines the current scope; the range binds its source.

    Older account rows can cover several independently running groups. Requiring
    every ID in that window would reject valid 1/4/8/16-server observations.
    When the source is known, even another group inside the window must fail.
    """
    captured = set(server_ids)
    if not captured:
        raise RuntimeError('跨区服务器列表为空')
    has_range = not (start in (None, '', 0, '0') and end in (None, '', 0, '0'))
    if has_range:
        try:
            first, last = int(start), int(end)
        except (TypeError, ValueError):
            raise RuntimeError('账号预期服段无效') from None
        if first <= 0 or last < first:
            raise RuntimeError('账号预期服段无效')
        if source_server_id is not None and not first <= source_server_id <= last:
            raise RuntimeError('账号源服与配置服段不匹配')
        if not any(first <= server_id <= last for server_id in captured):
            raise RuntimeError('跨区服务器列表与账号归属服段不匹配')
    if source_server_id is not None and source_server_id not in captured:
        raise RuntimeError(f'跨区服务器列表与账号源服不匹配；未包含源服 {source_server_id}')
