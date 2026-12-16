import unittest
import json
import gzip
import asyncio
import pathlib
import tempfile
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from collect_full_member_pool import (
    CollectionDayExpired,
    apply_attribute_response,
    assert_collection_day,
    collect_attribute_shard,
    empty_level_observation,
    load_pending_level_plan,
    merge_level_observation,
    normalize_member,
    rating_probe_candidates,
    rating_probe_pool_size,
    summarize_rate_observation,
)
import collect_full_union_pool as union_pool
import collect_full_member_pool as member_pool


class FullMemberPoolRatingTests(unittest.TestCase):
    SOURCE = {
        "region_id": 408,
        "region_label": "金星5-泰威16",
        "union_id": "4081",
        "alliance_name": "无极",
    }

    @staticmethod
    def member_response(rate=None):
        response = {
            "playerData": {
                "playerId": 1001,
                "serverId": 311190,
                "nickName": "甲",
                "fightValue": "100",
                "realmsId": 10,
            },
            "position": 1,
        }
        if rate is not None:
            response["rate"] = rate
        return response

    def test_collection_stops_when_china_day_changes(self):
        with patch('collect_full_member_pool.now_iso', return_value='2026-08-09T00:00:01+08:00'):
            with self.assertRaises(CollectionDayExpired):
                assert_collection_day('2026-08-08')

    def test_union_server_id_preserves_both_union_id_lengths(self):
        self.assertEqual(union_pool.server_id_from_union_id("3118815687"), 311881)
        self.assertEqual(union_pool.server_id_from_union_id("31186752806"), 3118675)

    def test_member_detail_preserves_a_valid_game_rating(self):
        row = normalize_member(self.SOURCE, self.member_response(rate=4))

        self.assertIsNotNone(row)
        self.assertEqual(row["rate"], 4)

    def test_member_detail_accepts_zero_and_strict_zero_string_but_not_boolean_or_fraction(self):
        zero = normalize_member(self.SOURCE, self.member_response(rate=0))
        zero_string = normalize_member(self.SOURCE, self.member_response(rate="0"))
        boolean = normalize_member(self.SOURCE, self.member_response(rate=False))
        fraction = normalize_member(self.SOURCE, self.member_response(rate=4.5))

        self.assertEqual(zero["rate"], 0)
        self.assertEqual(zero_string["rate"], 0)
        self.assertEqual(zero_string["rate_source"], "game")
        self.assertIsNone(boolean["rate"])
        self.assertEqual(boolean["rate_source"], "invalid")
        self.assertIsNone(fraction["rate"])
        self.assertEqual(fraction["rate_source"], "invalid")

    def test_member_detail_keeps_missing_or_out_of_range_rating_empty(self):
        missing = normalize_member(self.SOURCE, self.member_response())
        invalid = normalize_member(self.SOURCE, self.member_response(rate=5))

        self.assertIsNotNone(missing)
        self.assertIsNotNone(invalid)
        self.assertIsNone(missing["rate"])
        self.assertIsNone(invalid["rate"])
        self.assertEqual(missing["rate_source"], "missing")
        self.assertEqual(invalid["rate_source"], "invalid")

    def test_rate_summary_distinguishes_game_values_from_historical_retention(self):
        members = [
            {"region_id": 408, "union_id": "4081", "player_id": "1001", "rate": 4, "rate_source": "game"},
            {"region_id": 408, "union_id": "4081", "player_id": "1002", "rate": None, "rate_source": "missing"},
            {"region_id": 408, "union_id": "4081", "player_id": "1003", "rate": None, "rate_source": "invalid"},
        ]

        summary = summarize_rate_observation(members, {(408, "4081", "1002")})

        self.assertEqual(summary, {
            "memberTotal": 3,
            "gameRateValid": 1,
            "gameRateMissing": 1,
            "gameRateInvalid": 1,
            "historicalRateRetained": 1,
            "rateUnavailable": 1,
        })

    def test_rating_probe_allows_at_most_three_unions(self):
        self.assertEqual(rating_probe_pool_size(1), 1)
        self.assertEqual(rating_probe_pool_size(3), 3)
        with self.assertRaises(ValueError):
            rating_probe_pool_size(0)
        with self.assertRaises(ValueError):
            rating_probe_pool_size(4)

    def test_rating_probe_uses_no_more_candidates_than_targets(self):
        self.assertEqual(rating_probe_candidates(["a", "b", "c", "d"], 1), ["a"])
        self.assertEqual(rating_probe_candidates(["a", "b", "c", "d"], 3), ["a", "b", "c"])

    def test_attribute_response_keeps_optional_world_levels_out_of_attrs_ok(self):
        member = {}
        response = {
            'ret': 0,
            'playerDetailDataMsg': {
                'playerAttributeDataList': [
                    {'type': attr_type, 'value': str(attr_type * 10)}
                    for attr_type in (21, 22, 25, 26, 27, 28)
                ],
                'universe_level': 18,
                'universe_puzzle_level': 0,
                'divine_spinal_level': 7,
            },
        }

        self.assertTrue(apply_attribute_response(member, response))
        self.assertTrue(member['attrs_ok'])
        self.assertEqual(member.get('universe_level'), 18)
        self.assertEqual(member.get('universe_puzzle_level'), 0)
        self.assertEqual(member.get('divine_spinal_level'), 7)

        without_levels = {}
        self.assertTrue(apply_attribute_response(without_levels, {
            'ret': 0,
            'playerDetailDataMsg': {
                'playerAttributeDataList': response['playerDetailDataMsg']['playerAttributeDataList'],
            },
        }))
        self.assertTrue(without_levels['attrs_ok'])
        self.assertIsNone(without_levels.get('universe_level'))
        self.assertIsNone(without_levels.get('universe_puzzle_level'))
        self.assertIsNone(without_levels.get('divine_spinal_level'))

    def test_extended_attributes_preserve_zero_and_large_values_but_not_missing_fields(self):
        from collect_full_member_pool import ATTR_COLUMNS, attrs, history_db
        self.assertEqual(history_db.EXTRA_ATTRIBUTE_LABELS, set(attrs.DEFAULT_SELECTED_TYPES) - set(ATTR_COLUMNS))
        member = {}
        core = [{'type': t, 'value': '100'} for t in (21, 22, 25, 26, 27, 28)]
        def apply(values):
            return apply_attribute_response(member, {
                'ret': 0, 'playerDetailDataMsg': {'playerAttributeDataList': core + values},
            })

        self.assertTrue(apply([
            {'type': 1, 'value': 987654321098765432109876543210},
            {'type': 8, 'value': 0}, {'type': 9, 'value': None}, {'type': 47, 'value': 444},
        ]))
        self.assertEqual(json.loads(member['extra_attributes']), {'攻击': '987654321098765432109876543210', '反击': '0'})
        self.assertTrue(apply([]))
        self.assertIsNone(member.get('extra_attributes'))
        self.assertTrue(apply([{'type': 9, 'value': 1}]))
        self.assertFalse(apply_attribute_response(member, None))
        self.assertIsNone(member.get('extra_attributes'))

    def test_all_58_attributes_round_trip_a_complete_gzip_artifact(self):
        from collect_full_member_pool import ATTR_COLUMNS, attrs, history_db
        member = {'player_id': 'p1', 'region_id': 1, 'union_id': 'u1', 'fight_power': '1000'}
        values = [{'type': number, 'value': str(100 * number + 1)} for number in attrs.DEFAULT_SELECTED_TYPES.values()]
        self.assertTrue(apply_attribute_response(member, {'ret': 0, 'playerDetailDataMsg': {'playerAttributeDataList': values}}))
        with tempfile.TemporaryDirectory() as root:
            path = pathlib.Path(root, 'members.json.gz')
            db = pathlib.Path(root, 'history.sqlite3')
            with gzip.open(path, 'wt', encoding='utf-8') as stream:
                json.dump({
                    'status': 'complete', 'completedAt': '2026-12-16 08:00:00', 'members': [member],
                    'memberTotal': 1, 'attributeSuccess': 1, 'attributeFailed': 0,
                    'unionTotal': 1, 'unionSuccess': 1, 'unionFailed': 0,
                }, stream)
            history_db.import_full_member_pool_artifact(path, db_path=db)
            result, = history_db.query_current_union_members(1, 'u1', db_path=db)
            labels = {label: result[column] for label, column in ATTR_COLUMNS.items()}
            labels.update(json.loads(result['extra_attributes']))
            self.assertEqual(labels, {label: str(100 * number + 1) for label, number in attrs.DEFAULT_SELECTED_TYPES.items()})

    def test_new_raw_attributes_are_optional_but_old_six_remain_required(self):
        core_attributes = [
            {'type': attr_type, 'value': '0' if attr_type == 21 else str(attr_type)}
            for attr_type in (21, 22, 25, 26, 27, 28)
        ]
        with_new_attributes = {}
        response_with_new = {
            'ret': 0,
            'playerDetailDataMsg': {
                'playerAttributeDataList': core_attributes + [
                    {'type': 35, 'value': '0'},
                    {'type': 36, 'value': '0.75'},
                    {'type': 37, 'value': '12345678901234567890'},
                    {'type': 38, 'value': '98765432109876543210'},
                ],
            },
        }
        self.assertTrue(apply_attribute_response(with_new_attributes, response_with_new))
        self.assertEqual(with_new_attributes['parry'], '0')
        self.assertEqual(with_new_attributes['reduce_parry'], '0.75')
        self.assertEqual(with_new_attributes['breaking_armor'], '12345678901234567890')
        self.assertEqual(with_new_attributes['reduce_breaking_armor'], '98765432109876543210')

        without_new_attributes = {}
        response_without_new = {
            'ret': 0,
            'playerDetailDataMsg': {'playerAttributeDataList': core_attributes},
        }
        self.assertTrue(apply_attribute_response(without_new_attributes, response_without_new))
        self.assertTrue(without_new_attributes['attrs_ok'])
        self.assertEqual(without_new_attributes['attr_error'], '')
        for key in ('parry', 'reduce_parry', 'breaking_armor', 'reduce_breaking_armor'):
            self.assertIsNone(without_new_attributes[key])

        missing_core = {}
        response_missing_core = {
            'ret': 0,
            'playerDetailDataMsg': {
                'playerAttributeDataList': [a for a in core_attributes if a['type'] != 28],
            },
        }
        self.assertFalse(apply_attribute_response(missing_core, response_missing_core))
        self.assertFalse(missing_core['attrs_ok'])
        self.assertEqual(missing_core['attr_error'], 'missing: 弱灵')

    def test_pending_level_plan_selects_only_today_null_levels_and_preserves_zero(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(member_pool.history_db.connect_db(db_path)) as conn:
                conn.executemany(
                    '''
                    insert into member_union_status (
                      region_id, union_id, player_id, server_id, player_name,
                      union_name, last_power, realm_id, position, rate,
                      first_seen_at, last_seen_at, departed_at
                    ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null)
                    ''',
                    [
                        (408, '4081', '1001', 311190, '甲', '无极', '100', 10, '1', '4', '2026-09-19 02:00:00', '2026-09-19 02:00:00'),
                        (408, '4081', '1002', 311190, '乙', '无极', '90', 10, '2', '3', '2026-09-19 02:00:00', '2026-09-19 02:00:00'),
                        (408, '4081', '1003', 311190, '丙', '无极', '80', 10, '3', '2', '2026-09-18 02:00:00', '2026-09-18 02:00:00'),
                    ],
                )
                conn.executemany(
                    '''
                    insert into member_daily_history (
                      player_id, recorded_day, recorded_at, region_id, union_id,
                      server_id, player_name, union_name, fight_power, realm_id,
                      position, rate, universe_level, divine_spinal_level
                    ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ''',
                    [
                        ('1001', '2026-09-19', '2026-09-19 02:00:00', 408, '4081', 311190, '甲', '无极', '100', 10, '1', '4', None, 7),
                        ('1002', '2026-09-19', '2026-09-19 02:00:00', 408, '4081', 311190, '乙', '无极', '90', 10, '2', '3', 0, 0),
                        ('1003', '2026-09-18', '2026-09-18 02:00:00', 408, '4081', 311190, '丙', '无极', '80', 10, '3', '2', None, None),
                    ],
                )
                conn.commit()

            rows = load_pending_level_plan([self.SOURCE], db_path, '2026-09-19')

            self.assertEqual([row['player_id'] for row in rows], ['1001'])
            self.assertEqual(rows[0]['universe_level'], None)
            self.assertEqual(rows[0]['divine_spinal_level'], 7)

    def test_level_observation_is_aggregate_only_and_counts_missing_success_fields(self):
        summary = empty_level_observation()
        member = {}
        response = {
            'ret': 0,
            'playerDetailDataMsg': {
                'playerAttributeDataList': [
                    {'type': attr_type, 'value': '1'}
                    for attr_type in (21, 22, 25, 26, 27, 28)
                ],
                'universe_level': 0,
                'divine_spinal_level': None,
                'levelDiagnostics': {
                    'field20Present': True,
                    'field24ListPresent': True,
                    'spinalMappingHit': False,
                },
            },
        }

        apply_attribute_response(member, response)
        merge_level_observation(summary, member.pop('_level_observation'))

        self.assertEqual(summary['detailResponseSuccess'], 1)
        self.assertEqual(summary['field20Present'], 1)
        self.assertEqual(summary['field24ListPresent'], 1)
        self.assertEqual(summary['spinalMappingHit'], 0)
        self.assertEqual(summary['field24ListWithoutSpinalMapping'], 1)
        self.assertEqual(summary['universeReturned'], 1)
        self.assertEqual(summary['universeMissing'], 0)
        self.assertEqual(summary['divineSpinalReturned'], 0)
        self.assertEqual(summary['divineSpinalMissing'], 1)
        self.assertFalse(any(key.lower() in {'playerid', 'token', 'cookie', 'password'} for key in summary))

    def test_empty_new_attribute_values_are_missing_not_zero(self):
        member = {'player_id': '1001', 'server_id': 311190}
        response = {'ret': 0, 'playerDetailDataMsg': {'playerAttributeDataList': [
            *({'type': tp, 'value': '1'} for tp in (21, 22, 25, 26, 27, 28)),
            {'type': 35, 'value': ''}, {'type': 36}, {'type': 37, 'value': '0'},
        ]}}
        self.assertTrue(apply_attribute_response(member, response, ''))
        self.assertIsNone(member['parry'])
        self.assertIsNone(member['reduce_parry'])
        self.assertEqual(member['breaking_armor'], '0')
        self.assertIsNone(member['reduce_breaking_armor'])

    def test_successful_detail_without_new_attrs_or_levels_is_not_retried_in_the_same_run(self):
        member = {'player_id': '1001', 'server_id': 311190}
        response = {
            'ret': 0,
            'playerDetailDataMsg': {
                'playerAttributeDataList': [
                    {'type': attr_type, 'value': '1'}
                    for attr_type in (21, 22, 25, 26, 27, 28)
                ],
                'levelDiagnostics': {
                    'field20Present': False,
                    'field24ListPresent': False,
                    'spinalMappingHit': False,
                },
            },
        }

        class Progress:
            def __init__(self):
                self.rows = []

            async def member(self, _session, success, observation):
                self.rows.append((success, observation))

        progress = Progress()
        sessions = [SimpleNamespace()]
        with (
            patch('collect_full_member_pool.request_attribute_batch', new=AsyncMock(return_value=[(response, '')])) as request_batch,
            patch('collect_full_member_pool.retry_attribute_member', new=AsyncMock()) as retry_member,
            patch('collect_full_member_pool.assert_collection_day'),
        ):
            asyncio.run(collect_attribute_shard(
                0,
                sessions,
                [member],
                progress,
                timeout=1,
                batch_size=1,
                batch_sleep=0,
                retry_sleep=0,
                coordinator=SimpleNamespace(),
                collection_day='2026-09-19',
            ))

        request_batch.assert_awaited_once()
        retry_member.assert_not_awaited()
        self.assertEqual(len(progress.rows), 1)
        self.assertTrue(progress.rows[0][0])
        self.assertTrue(member['attrs_ok'])
        for key in ('parry', 'reduce_parry', 'breaking_armor', 'reduce_breaking_armor'):
            self.assertIsNone(member[key])
        self.assertEqual(progress.rows[0][1]['universeMissing'], 1)
        self.assertEqual(progress.rows[0][1]['divineSpinalMissing'], 1)


if __name__ == "__main__":
    unittest.main()
