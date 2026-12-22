"""Parameterized personal-server and numeric filters over each player's latest record."""
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, localcontext
import re
from uuid import uuid4
from functools import lru_cache

from rating_merge_epochs import rating_validity_sql

FIELDS = ('power', 'level', 'damage_buff', 'damage_reduction', 'strong_spirit',
          'weak_spirit', 'strong_heal', 'weak_heal')
OPS = {'gt': '>', 'gte': '>=', 'lt': '<', 'lte': '<=', 'eq': '=', 'between': None}
COMBAT_COLUMNS = ('parry', 'reduce_parry', 'breaking_armor', 'reduce_breaking_armor')
RATING_MONTH_RE = re.compile(r'^(\d{4})-(\d{2})$')
BEIJING_TZ = timezone(timedelta(hours=8))


def _rating_month_bounds(rating_month):
    value = str(rating_month or datetime.now(BEIJING_TZ).strftime('%Y-%m')).strip()
    match = RATING_MONTH_RE.fullmatch(value)
    if not match:
        raise ValueError('评级月份无效')
    year, month = int(match.group(1)), int(match.group(2))
    if year < 1 or month < 1 or month > 12:
        raise ValueError('评级月份无效')
    next_year = year + (1 if month == 12 else 0)
    next_month = 1 if month == 12 else month + 1
    return value, f'{value}-01', f'{next_year:04d}-{next_month:02d}-01'


def _table_names(conn):
    return {str(row[0]) for row in conn.execute("select name from sqlite_master where type='table'")}


def _rating_sql(conn, tables, rating_month):
    """Return SQL for a current member row's visible rating.

    A merge invalidation only changes the legacy daily-rate fallback for that
    region/server and rating month. Fresh monthly snapshots or observations
    are independently checked against their success timestamps; daily
    recorded_at cannot make a carried-forward rate fresh.
    """
    month, month_start, month_end = _rating_month_bounds(rating_month)
    applicable_markers = any(
        table in tables and conn.execute(
            f'select 1 from {table} where invalidated_at < ? limit 1', (month_end,),
        ).fetchone() is not None
        for table in ('rating_merge_invalidations', 'rating_merge_server_invalidations')
    )
    if not applicable_markers:
        return 'c.rate'
    server_expr = 'c.server_id'
    has_cutoff = f"not ({rating_validity_sql(conn, 'c.region_id', 'null', month, server_expr)})"
    evidence = []
    if 'member_monthly_ratings' in tables:
        monthly_validity = rating_validity_sql(
            conn, 'fresh_monthly.region_id', 'fresh_monthly.first_success_at', month, server_expr,
        )
        evidence.append(f'''(
            select cast(fresh_monthly.rate as text)
            from member_monthly_ratings fresh_monthly
            where fresh_monthly.rating_month = '{month}'
              and fresh_monthly.region_id = c.region_id
              and fresh_monthly.union_id = c.union_id
              and fresh_monthly.player_id = c.player_id
              and typeof(fresh_monthly.rate) = 'integer'
              and fresh_monthly.rate between 0 and 4
              and ({monthly_validity})
            order by fresh_monthly.first_success_at asc
            limit 1
        )''')
    if 'member_rating_observations' in tables:
        observation_validity = rating_validity_sql(
            conn, 'fresh_observation.region_id', 'fresh_observation.recorded_at', month, server_expr,
        )
        evidence.append(f'''(
            select cast(fresh_observation.rate as text)
            from member_rating_observations fresh_observation
            where fresh_observation.region_id = c.region_id
              and fresh_observation.union_id = c.union_id
              and fresh_observation.player_id = c.player_id
              and fresh_observation.recorded_at >= '{month_start}'
              and fresh_observation.recorded_at < '{month_end}'
              and typeof(fresh_observation.rate) = 'integer'
              and fresh_observation.rate between 0 and 4
              and ({observation_validity})
            order by fresh_observation.recorded_at asc, fresh_observation.rowid asc
            limit 1
        )''')
    fresh_rate = f"coalesce({', '.join(evidence)}, null)" if evidence else 'null'
    return f'case when {has_cutoff} then {fresh_rate} else c.rate end'


@lru_cache(maxsize=65536)
def decimal_value(value):
    text = str(value if value is not None else '').strip()
    if not re.fullmatch(r'\d{1,30}(?:\.\d{1,12})?', text):
        return None
    try:
        result = Decimal(text)
        return result if result.is_finite() else None
    except InvalidOperation:
        return None


def compare_decimal(a, b):
    left, right = decimal_value(a), decimal_value(b)
    return None if left is None or right is None else (left > right) - (left < right)


def _current_members_cte(conn, tables, available_columns):
    """Build the member source from the one-row-per-player current tables.

    ``member_union_status`` keeps one row per player/union (including departed
    rows) and covers every player that ``member_daily_history`` has, while
    ``member_daily_history`` holds one row per player per day (tens of
    millions).  Searching the current tables avoids rebuilding the latest-day
    snapshot over the whole daily history on every request.  Returns None when
    an older database does not have these tables/columns or they are empty, so
    the caller keeps the original daily-history query.
    """
    if 'member_union_status' not in tables or 'member_latest_attributes' not in tables:
        return None
    status_columns = {row[1] for row in conn.execute('pragma table_info(member_union_status)')}
    required = {
        'region_id', 'union_id', 'player_id', 'server_id', 'player_name', 'union_name',
        'last_power', 'realm_id', 'position', 'rate', 'last_seen_at', 'departed_at',
    }
    if not required <= status_columns:
        return None
    if conn.execute('select 1 from member_union_status limit 1').fetchone() is None:
        return None
    attr_columns = available_columns['member_latest_attributes']

    def attr(column):
        return f'a.{column}' if column in attr_columns else 'null'

    attr_select = ', '.join(
        f'{attr(column)} as {column}'
        for column in ('damage_buff', 'damage_reduction', 'strong_heal', 'weak_heal',
                       'strong_spirit', 'weak_spirit', 'parry', 'reduce_parry',
                       'breaking_armor', 'reduce_breaking_armor', 'universe_level',
                       'universe_puzzle_level', 'divine_spinal_level')
    )
    legacy_cte = ''
    legacy_union = ''
    if 'member_attr_history' in tables:
        legacy_cte = ''', legacy_latest as (
        select h.rowid as legacy_id, h.player_id,
          row_number() over (
            partition by h.player_id order by h.recorded_at desc, h.rowid desc
          ) as legacy_rank
        from member_attr_history h
        where not exists (select 1 from member_union_status s where s.player_id = h.player_id)
      )'''
        legacy_columns = available_columns.get('member_attr_history', set())
        legacy_combat = ', '.join(
            f'h.{column}' if column in legacy_columns else f'null as {column}'
            for column in COMBAT_COLUMNS
        )
        legacy_union = f'''
        union all
        select h.region_id, h.union_id, h.player_id, h.server_id, h.player_name, h.union_name,
          h.fight_power, h.realm_id, h.position, h.rate, h.recorded_at,
          h.damage_buff, h.damage_reduction, h.strong_heal, h.weak_heal,
          h.strong_spirit, h.weak_spirit, {legacy_combat},
          h.universe_level, h.universe_puzzle_level, h.divine_spinal_level,
          h.recorded_at as attrs_updated_at, null as daily_key, l.legacy_id
        from legacy_latest l join member_attr_history h on h.rowid = l.legacy_id
        where l.legacy_rank = 1'''
    return f'''with latest_status as (
        select region_id, union_id, player_id, server_id, player_name, union_name,
          last_power, realm_id, position, rate, last_seen_at, departed_at,
          row_number() over (
            partition by player_id
            order by last_seen_at desc,
                     case when departed_at is null then 0 else 1 end,
                     region_id asc, union_id asc
          ) as player_rank
        from member_union_status
      ){legacy_cte}, members as (
        select s.region_id, s.union_id, s.player_id, s.server_id, s.player_name, s.union_name,
          s.last_power as fight_power, s.realm_id, s.position, s.rate,
          s.last_seen_at as recorded_at,
          {attr_select},
          {attr('updated_at')} as attrs_updated_at,
          null as daily_key, null as legacy_id
        from latest_status s
        left join member_latest_attributes a on a.player_id = s.player_id
        where s.player_rank = 1{legacy_union}
      ) '''


def iter_search_members(conn, query, filters, *, limit=50, offset=0, excluded_unions=(), batch_size=20, rating_month=None,
                        prefer_current_members=True):
    if not isinstance(filters, dict):
        raise ValueError('筛选条件格式错误')
    conditions = filters.get('conditions', [])
    servers = filters.get('servers', [])
    unions = filters.get('unions', [])
    if not isinstance(conditions, list) or len(conditions) > 16:
        raise ValueError('最多添加16项条件')
    if not isinstance(servers, list) or len(servers) > 20000 or any(type(s) is not int or s < 1 for s in servers):
        raise ValueError('区服条件无效')
    if not isinstance(unions, list) or len(unions) > 100 or any(not isinstance(s, str) or len(s) > 64 for s in unions):
        raise ValueError('妖盟条件无效')
    sort = filters.get('sort', 'power')
    direction = filters.get('direction', 'desc')
    if sort == 'default':
        sort, direction = 'power', 'desc'
    if sort not in (*FIELDS, 'name') or direction not in ('asc', 'desc'):
        raise ValueError('排序条件无效')

    conn.create_function('decimal_cmp', 2, compare_decimal, deterministic=True)
    conn.create_function('decimal_valid', 1, lambda x: int(decimal_value(x) is not None), deterministic=True)
    conn.create_collation('decimal_order', lambda a, b: compare_decimal(a, b) or 0)
    columns = {'power': 'fight_power', 'level': 'realm_id', **{f: f for f in FIELDS[2:]}, 'name': 'player_name'}
    clauses, params = [], []
    keyword = str(query or '').strip()
    if keyword:
        pattern = '%' + keyword.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_') + '%'
        clauses.append("(player_name like ? escape '\\' or player_id like ? escape '\\' or union_name like ? escape '\\' or cast(server_id as text) = ?)")
        params.extend([pattern, pattern, pattern, keyword])
    for values, column, negate in [(servers, 'server_id', False), (unions, 'union_id', False), (excluded_unions, 'union_id', True)]:
        if values:
            clauses.append(f"{column} {'not in' if negate else 'in'} ({','.join('?' for _ in values)})")
            params.extend(values)
    identity_count = len(clauses)
    for condition in conditions:
        if not isinstance(condition, dict) or condition.get('field') not in FIELDS or condition.get('op') not in OPS:
            raise ValueError('筛选字段或比较方式无效')
        field, op = condition['field'], condition['op']
        value = decimal_value(condition.get('value'))
        upper = decimal_value(condition.get('max')) if op == 'between' else value
        if value is None or upper is None or upper < value:
            raise ValueError('请输入有效的非负数值，区间上限不能小于下限')
        scale = Decimal(10**12 if field == 'power' else 1 if field == 'level' else 10)
        with localcontext() as context:
            context.prec = 64
            lower_raw, upper_raw = format(value * scale, 'f'), format(upper * scale, 'f')
        if op == 'between':
            clauses.append(f'decimal_cmp({columns[field]}, ?) >= 0 and decimal_cmp({columns[field]}, ?) <= 0')
            params.extend([lower_raw, upper_raw])
        else:
            clauses.append(f'decimal_cmp({columns[field]}, ?) {OPS[op]} 0')
            params.append(lower_raw)

    # Select the latest identity before filtering so a former server/guild cannot match.
    # Search uses a read-only connection and deliberately does not migrate the
    # source DB. Treat new nullable attributes as missing on an older schema.
    available_columns = {
        table: {row[1] for row in conn.execute(f'pragma table_info({table})')}
        for table in ('member_daily_history', 'member_latest_attributes', 'member_attr_history')
    }
    optional_columns = ('strong_heal', 'weak_heal', 'strong_spirit', 'weak_spirit', *COMBAT_COLUMNS)
    daily_missing = ''.join(
        f', null as {column}' for column in optional_columns
        if column not in available_columns['member_daily_history']
    )
    latest_attributes = ', '.join(
        f"{'a.' + column if column in available_columns['member_latest_attributes'] else 'null'} as latest_{column}"
        for column in optional_columns
    )
    legacy_combat = ', '.join(
        'h.' + column if column in available_columns['member_attr_history'] else 'null'
        for column in COMBAT_COLUMNS
    )
    tables = _table_names(conn)
    base = (
        _current_members_cte(conn, tables, available_columns)
        if prefer_current_members else None
    )
    if base is None:
        base = f'''with latest_legacy as (
        select h.rowid as legacy_id, row_number() over (partition by h.player_id order by h.recorded_at desc, h.rowid desc) as latest_rank
        from member_attr_history h
        where not exists (select 1 from member_daily_history d where d.player_id=h.player_id)
      ), latest_days as (
        select player_id, max(recorded_day) as day from member_daily_history group by player_id
      ), source as (
        select d.*{daily_missing}, a.damage_buff as latest_buff, a.damage_reduction as latest_reduction,
          {latest_attributes},
          a.universe_level as latest_universe_level,
          a.universe_puzzle_level as latest_universe_puzzle_level,
          a.divine_spinal_level as latest_divine_spinal_level,
          a.updated_at as attrs_updated_at
        from latest_days l join member_daily_history d on d.player_id=l.player_id and d.recorded_day=l.day
        left join member_latest_attributes a on a.player_id=d.player_id
      ), members as (
        select region_id, union_id, player_id, server_id, player_name, union_name, fight_power, realm_id,
          position, rate, recorded_at, coalesce(nullif(latest_buff, ''), damage_buff) as damage_buff,
          coalesce(nullif(latest_reduction, ''), damage_reduction) as damage_reduction,
          coalesce(nullif(latest_strong_heal, ''), strong_heal) as strong_heal,
          coalesce(nullif(latest_weak_heal, ''), weak_heal) as weak_heal,
          coalesce(nullif(latest_strong_spirit, ''), strong_spirit) as strong_spirit,
          coalesce(nullif(latest_weak_spirit, ''), weak_spirit) as weak_spirit,
          coalesce(nullif(latest_parry, ''), parry) as parry,
          coalesce(nullif(latest_reduce_parry, ''), reduce_parry) as reduce_parry,
          coalesce(nullif(latest_breaking_armor, ''), breaking_armor) as breaking_armor,
          coalesce(nullif(latest_reduce_breaking_armor, ''), reduce_breaking_armor) as reduce_breaking_armor,
          coalesce(latest_universe_level, universe_level) as universe_level,
          coalesce(latest_universe_puzzle_level, universe_puzzle_level) as universe_puzzle_level,
          coalesce(latest_divine_spinal_level, divine_spinal_level) as divine_spinal_level,
          attrs_updated_at, recorded_day as daily_key, null as legacy_id
        from source
        union all
        select h.region_id, h.union_id, h.player_id, h.server_id, h.player_name, h.union_name,
          h.fight_power, h.realm_id, h.position, h.rate, h.recorded_at,
          h.damage_buff, h.damage_reduction, h.strong_heal, h.weak_heal, h.strong_spirit, h.weak_spirit,
          {legacy_combat},
          h.universe_level, h.universe_puzzle_level, h.divine_spinal_level,
          h.recorded_at as attrs_updated_at, null, l.legacy_id
        from latest_legacy l join member_attr_history h on h.rowid=l.legacy_id where l.latest_rank=1
      ) '''
    identity_where = ' where ' + ' and '.join(f'({clause})' for clause in clauses[:identity_count]) if identity_count else ''
    base += ', candidates as materialized (select * from members' + identity_where + ') '
    visible_rate = _rating_sql(conn, tables, rating_month)
    if visible_rate != 'c.rate':
        base += f''', rated_candidates as materialized (
        select c.region_id, c.union_id, c.player_id, c.server_id, c.player_name,
          c.union_name, c.fight_power, c.realm_id, c.position, {visible_rate} as rate,
          c.recorded_at, c.damage_buff, c.damage_reduction, c.strong_heal,
          c.weak_heal, c.strong_spirit, c.weak_spirit, c.parry, c.reduce_parry,
          c.breaking_armor, c.reduce_breaking_armor, c.universe_level,
          c.universe_puzzle_level, c.divine_spinal_level, c.attrs_updated_at,
          c.daily_key, c.legacy_id
        from candidates c
      ) '''
    conditions_sql = clauses[identity_count:]
    where = ' where ' + ' and '.join(f'({clause})' for clause in conditions_sql) if conditions_sql else ''
    column = columns[sort]
    order = f'{column} collate nocase {direction}' if sort == 'name' else f'decimal_valid({column}) desc, cast({column} as text) collate decimal_order {direction}'
    # Build the filtered latest identities ONCE in this connection's TEMP DB.
    # The old page/count pair ran the entire history CTE twice.  TEMP works on
    # a mode=ro connection without changing the source history database.
    table = 'search_candidates_' + uuid4().hex
    candidate_table = 'rated_candidates' if visible_rate != 'c.rate' else 'candidates'
    conn.execute(f'create temp table {table} as ' + base + f'select * from {candidate_table}' + where, params)
    cursor = None
    try:
        # Resolve the large JSON payload only for the requested page, never for
        # the entire filtered population in the materialized sort/count tables.
        def extra(source, condition):
            if 'extra_attributes' not in available_columns[source]:
                return 'null'
            return f'(select extra_attributes from {source} e where e.player_id=p.player_id {condition})'

        latest = extra('member_latest_attributes', '')
        daily = extra('member_daily_history', 'and e.recorded_day=p.daily_key')
        legacy = extra('member_attr_history', 'and e.rowid=p.legacy_id')
        cursor = conn.execute(f'''
            with page as materialized (
              select * from {table} order by {order}, player_id asc limit ? offset ?
            )
            select p.*, case when p.legacy_id is not null then {legacy}
                   else coalesce(nullif({latest}, ''), {daily}) end as extra_attributes
            from page p order by {order}, player_id asc
        ''', [max(1, min(int(limit), 50)), max(0, int(offset))])
        # The page arrives before the total; global decimal sorting and latest
        # identity selection happen before slicing, not separately per batch.
        while True:
            rows = cursor.fetchmany(max(1, min(int(batch_size), 50)))
            if not rows:
                break
            yield {'type': 'members', 'rows': [
                {key: row[key] for key in row.keys() if key not in ('daily_key', 'legacy_id')}
                for row in rows
            ]}
        total = conn.execute(f'select count(*) from {table}').fetchone()[0]
        yield {'type': 'member-total', 'total': total}
    finally:
        if cursor is not None:
            cursor.close()
        conn.execute(f'drop table if exists {table}')


def search_members(conn, query, filters, *, limit=50, offset=0, excluded_unions=(), rating_month=None,
                   prefer_current_members=True):
    rows, total = [], 0
    for batch in iter_search_members(conn, query, filters, limit=limit, offset=offset,
                                     excluded_unions=excluded_unions, rating_month=rating_month,
                                     prefer_current_members=prefer_current_members):
        if batch['type'] == 'members':
            rows.extend(batch['rows'])
        else:
            total = batch['total']
    return {'rows': rows, 'total': total}
