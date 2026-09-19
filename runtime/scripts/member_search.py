"""Parameterized personal-server and numeric filters over each player's latest record."""
from decimal import Decimal, InvalidOperation, localcontext
import re
from functools import lru_cache

FIELDS = ('power', 'level', 'damage_buff', 'damage_reduction', 'strong_spirit',
          'weak_spirit', 'strong_heal', 'weak_heal')
OPS = {'gt': '>', 'gte': '>=', 'lt': '<', 'lte': '<=', 'eq': '=', 'between': None}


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


def search_members(conn, query, filters, *, limit=50, offset=0, excluded_unions=()):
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
    base = '''with latest_legacy as (
        select h.*, row_number() over (partition by h.player_id order by h.recorded_at desc, h.rowid desc) as latest_rank
        from member_attr_history h
        where not exists (select 1 from member_daily_history d where d.player_id=h.player_id)
      ), latest_days as (
        select player_id, max(recorded_day) as day from member_daily_history group by player_id
      ), source as (
        select d.*, a.damage_buff as latest_buff, a.damage_reduction as latest_reduction,
          a.strong_heal, a.weak_heal, a.strong_spirit, a.weak_spirit,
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
          strong_heal, weak_heal, strong_spirit, weak_spirit,
          coalesce(latest_universe_level, universe_level) as universe_level,
          coalesce(latest_universe_puzzle_level, universe_puzzle_level) as universe_puzzle_level,
          coalesce(latest_divine_spinal_level, divine_spinal_level) as divine_spinal_level,
          attrs_updated_at from source
        union all
        select h.region_id, h.union_id, h.player_id, h.server_id, h.player_name, h.union_name,
          h.fight_power, h.realm_id, h.position, h.rate, h.recorded_at,
          h.damage_buff, h.damage_reduction, h.strong_heal, h.weak_heal, h.strong_spirit, h.weak_spirit,
          h.universe_level, h.universe_puzzle_level, h.divine_spinal_level,
          h.recorded_at as attrs_updated_at
        from latest_legacy h where h.latest_rank=1
      ) '''
    identity_where = ' where ' + ' and '.join(f'({clause})' for clause in clauses[:identity_count]) if identity_count else ''
    base += ', candidates as materialized (select * from members' + identity_where + ') '
    conditions_sql = clauses[identity_count:]
    where = ' where ' + ' and '.join(f'({clause})' for clause in conditions_sql) if conditions_sql else ''
    total = conn.execute(base + 'select count(*) from candidates' + where, params).fetchone()[0]
    column = columns[sort]
    order = f'{column} collate nocase {direction}' if sort == 'name' else f'decimal_valid({column}) desc, cast({column} as text) collate decimal_order {direction}'
    rows = conn.execute(base + 'select * from candidates' + where + f' order by {order}, player_id asc limit ? offset ?',
                        [*params, max(1, min(int(limit), 50)), max(0, int(offset))]).fetchall()
    return {'rows': [dict(row) for row in rows], 'total': total}
