import unittest
import asyncio
import json
import sqlite3
import tempfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import direct_cross_top_unions_ws as cross_module
from direct_cross_top_unions_ws import (
    attach_attr,
    collect_member_attrs_with_worker_pool,
    decode_other_union,
    decode_union_grade,
    member_attr_completion_error,
    request_member_attr_with_retries,
    request_union_detail_cross,
)


class DirectCrossTopUnionsTests(unittest.IsolatedAsyncioTestCase):
    async def test_cross_server_wire_response_accepts_omitted_default_success_code(self):
        # Live 1651 responses omit field 1 when ret is the protobuf default 0.
        # Keep the real decoder and validation boundary, not a decoded mock.
        payload = b''.join(cross_module.base.enc_int(2, sid) for sid in (3114529, 3114530))
        socket = SimpleNamespace(send=AsyncMock())
        with patch.object(cross_module.base, 'recv_until', new=AsyncMock(
            return_value=(1651, payload, [(1651, 123456789, len(payload))]),
        )):
            response = await cross_module.request_cross_servers(socket, 123456789, 5, [])
        self.assertEqual(response, {'ret': 0, 'serverList': [3114529, 3114530]})

    async def test_cross_server_wire_errors_remain_rejected(self):
        cases = (
            (cross_module.base.enc_int(1, 1601) + cross_module.base.enc_int(2, 3114529), RuntimeError),
            (b'', RuntimeError),
            (cross_module.base.enc_int(1, 0), RuntimeError),
            # An invalid ret encoding is not the same as an absent default.
            (cross_module.base.enc_msg(1, b'bad') + cross_module.base.enc_int(2, 3114529), cross_module.base.ProtoError),
        )
        for payload, error_type in cases:
            with self.subTest(payload=payload.hex()):
                socket = SimpleNamespace(send=AsyncMock())
                with patch.object(cross_module.base, 'recv_until', new=AsyncMock(
                    return_value=(1651, payload, [(1651, 123456789, len(payload))]),
                )):
                    with self.assertRaises(error_type):
                        await cross_module.request_cross_servers(socket, 123456789, 5, [])

    async def test_beijing_timestamp_is_stable_for_a_utc_host_fixture(self):
        utc_host_instant = datetime(2026, 8, 10, 12, 34, 56, tzinfo=timezone.utc)
        self.assertEqual(
            cross_module.beijing_timestamp(utc_host_instant),
            '2026-08-10 20:34:56',
        )

        # A UTC host's local naive time would remain 12:34:56; the ledger
        # writer must instead persist the explicit Asia/Shanghai wall time.
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / 'history.sqlite3'
            args = SimpleNamespace(
                rating_region_id=407,
                rating_db_path=str(db_path),
                expected_server_start=None,
                expected_server_end=None,
                output_dir=tmp,
            )
            with patch.object(cross_module, 'beijing_timestamp', return_value='2026-08-10 20:34:56'):
                cross_module.record_rating_cross_servers_if_enabled(
                    args, {'ret': 0, 'serverList': [311001, 311002]},
                )
            conn = sqlite3.connect(db_path)
            self.assertEqual(
                conn.execute('select observed_at from rating_merge_region_baselines where region_id=407').fetchone()[0],
                '2026-08-10 20:34:56',
            )
            conn.close()

    async def test_cross_server_response_requires_ret_zero_and_canonical_nonempty_ids(self):
        self.assertEqual(
            cross_module.validate_cross_servers_response({
                'ret': 0,
                'serverList': [311002, '311001', 311002],
            }),
            {'ret': 0, 'serverList': [311001, 311002]},
        )
        with self.assertRaisesRegex(RuntimeError, '失败'):
            cross_module.validate_cross_servers_response({'ret': 1, 'serverList': [311001]})
        with self.assertRaisesRegex(RuntimeError, '为空'):
            cross_module.validate_cross_servers_response({'ret': 0, 'serverList': []})
        with self.assertRaisesRegex(RuntimeError, '无效区服'):
            cross_module.validate_cross_servers_response({'ret': 0, 'serverList': [True]})

    async def test_explicit_wrapper_ledger_writes_once_and_checks_expected_scope(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / 'history.sqlite3'
            args = SimpleNamespace(
                rating_region_id=408,
                rating_db_path=str(db_path),
                expected_server_start=311001,
                expected_server_end=311016,
                output_dir=tmp,
            )
            result = cross_module.record_rating_cross_servers_if_enabled(
                args,
                {'ret': 0, 'serverList': list(range(311001, 311033))},
            )
            self.assertEqual(result['status'], 'baseline')
            conn = sqlite3.connect(db_path)
            self.assertEqual(
                conn.execute('select region_id, merge_size from rating_merge_region_baselines').fetchone(),
                (408, 32),
            )
            conn.close()
            with self.assertRaisesRegex(RuntimeError, '不匹配'):
                cross_module.record_rating_cross_servers_if_enabled(
                    args,
                    {'ret': 0, 'serverList': list(range(311017, 311049))},
                )

    async def test_ledger_commits_before_a_later_union_request_fails(self):
        class FakeWs:
            async def close(self):
                return None

        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / 'history.sqlite3'
            args = SimpleNamespace(
                selected_types='',
                top_n=3,
                output_dir=tmp,
                union_timeout=1,
                rating_region_id=409,
                rating_db_path=str(db_path),
                expected_server_start=3120481,
                expected_server_end=3120512,
                allow_partial_attrs=False,
            )

            async def fail_union(*_args, **_kwargs):
                raise RuntimeError('simulated later member-stage failure')

            with (
                patch.object(cross_module.attrs_mod, 'parse_selected_types', return_value={}),
                patch.object(cross_module.base, 'load_server_name_map', return_value={}),
                patch.object(cross_module, 'ws_connect_and_login', new=AsyncMock(return_value=(FakeWs(), 3120501782051, 'wss://fixture', {'ret': 0}, []))),
                patch.object(cross_module, 'request_cross_servers', new=AsyncMock(return_value={
                    'ret': 0, 'serverList': [3120501],
                })),
                patch.object(cross_module, 'request_union_list', side_effect=fail_union),
            ):
                with self.assertRaisesRegex(RuntimeError, 'later member-stage'):
                    await cross_module.run(args)

            conn = sqlite3.connect(db_path)
            self.assertEqual(
                conn.execute('select region_id, merge_size from rating_merge_region_baselines').fetchone(),
                (409, 1),
            )
            conn.close()

    async def test_standalone_without_explicit_rating_arguments_does_not_open_database(self):
        args = SimpleNamespace(output_dir='')
        self.assertIsNone(cross_module.record_rating_cross_servers_if_enabled(
            args,
            {'ret': 0, 'serverList': [311001]},
        ))

    async def test_live_scope_uses_observed_merge_progress_instead_of_legacy_32_server_window(self):
        for server_ids in (
            [3120501], list(range(3120501, 3120505)), list(range(3120497, 3120505)),
            list(range(3120497, 3120513)), list(range(3120481, 3120513)),
            list(range(3120481, 3120545)), [3120497, 3120501, 3120506],
        ):
            with self.subTest(server_ids=server_ids), tempfile.TemporaryDirectory() as tmp:
                db_path = Path(tmp) / 'history.sqlite3'
                args = SimpleNamespace(
                    rating_region_id=911,
                    rating_db_path=str(db_path),
                    expected_server_start=3120481,
                    expected_server_end=3120512,
                    output_dir=tmp,
                )
                result = cross_module.record_rating_cross_servers_if_enabled(
                    args, {'ret': 0, 'serverList': server_ids},
                    login_player_id=3120501782051,
                )
                self.assertEqual(result['serverIds'], server_ids)
                with closing(sqlite3.connect(db_path)) as conn:
                    stored = conn.execute('select server_ids_json, merge_size from rating_merge_region_baselines').fetchone()
                self.assertEqual(json.loads(stored[0]), server_ids)
                self.assertEqual(stored[1], len(server_ids))

    async def test_scope_excluding_authenticated_source_never_creates_a_ledger(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / 'history.sqlite3'
            args = SimpleNamespace(
                rating_region_id=911, rating_db_path=str(db_path),
                expected_server_start=3120481, expected_server_end=3120512, output_dir=tmp,
            )
            with self.assertRaisesRegex(RuntimeError, '源服'):
                cross_module.record_rating_cross_servers_if_enabled(
                    args, {'ret': 0, 'serverList': [3120506]},
                    login_player_id=3120501782051,
                )
            self.assertFalse(db_path.exists())

    async def test_account_without_legacy_range_still_requires_authenticated_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / 'history.sqlite3'
            args = SimpleNamespace(rating_region_id=911, rating_db_path=str(db_path), output_dir=tmp)
            with self.assertRaisesRegex(RuntimeError, '源服'):
                cross_module.record_rating_cross_servers_if_enabled(
                    args, {'ret': 0, 'serverList': [3120506]}, login_player_id=3120501782051,
                )
            self.assertFalse(db_path.exists())

    async def test_authenticated_source_supports_six_and_seven_digits_without_a_legacy_window(self):
        for source, player in ((311169, 31116927267), (3120501, 3120501782051)):
            with self.subTest(source=source), tempfile.TemporaryDirectory() as tmp:
                args = SimpleNamespace(rating_region_id=911, rating_db_path=str(Path(tmp) / 'history.sqlite3'), output_dir=tmp)
                result = cross_module.record_rating_cross_servers_if_enabled(
                    args, {'ret': 0, 'serverList': [source]},
                    login_player_id=player, route_server_id=source,
                )
                self.assertEqual(result['serverIds'], [source])

    async def test_route_server_can_differ_from_the_authenticated_player_home(self):
        with tempfile.TemporaryDirectory() as tmp:
            args = SimpleNamespace(rating_region_id=911, rating_db_path=str(Path(tmp) / 'history.sqlite3'), output_dir=tmp)
            result = cross_module.record_rating_cross_servers_if_enabled(
                args, {'ret': 0, 'serverList': [3120501, 3120502]},
                login_player_id=3120502123456, route_server_id=3120501,
            )
            self.assertEqual(result['serverIds'], [3120501, 3120502])



    async def test_cross_union_detail_uses_22106_and_decodes_2106(self):
        class FakeWs:
            def __init__(self):
                self.sent = []

            async def send(self, packet):
                self.sent.append(packet)

        async def fake_recv_until(ws, expected, timeout, raw_frames):
            self.assertEqual(expected, [2106])
            return 2106, b'payload', [2106]

        ws = FakeWs()
        with (
            patch.object(cross_module.base, 'recv_until', fake_recv_until),
            patch.object(cross_module.base, 'decode_rsp_union_detail', return_value={'ret': 0, 'memberList': []}),
        ):
            result = await request_union_detail_cross(ws, 123, 456, 789, 5, [])

        self.assertEqual(result, {'ret': 0, 'memberList': []})
        self.assertEqual(len(ws.sent), 1)
        self.assertEqual(int.from_bytes(ws.sent[0][6:10], 'big'), 22106)

    async def test_attach_attr_includes_optional_world_and_spinal_levels(self):
        row = attach_attr(
            {'playerId': 1, 'serverId': 2},
            {},
            {
                'ret': 0,
                'playerDetailDataMsg': {
                    'universe_level': 12,
                    'universe_puzzle_level': 0,
                    'divine_spinal_level': 4,
                },
            },
        )

        self.assertEqual(row.get('universe_level'), 12)
        self.assertEqual(row.get('universe_puzzle_level'), 0)
        self.assertEqual(row.get('divine_spinal_level'), 4)

    async def test_attach_attr_exports_new_raw_values_and_nulls_without_percent_formatting(self):
        selected_types = cross_module.attrs_mod.parse_selected_types('')
        row = attach_attr(
            {'playerId': 1, 'serverId': 2},
            selected_types,
            {
                'ret': 0,
                'playerDetailDataMsg': {
                    'playerAttributeDataList': [
                        {'type': 21, 'value': '123'},
                        {'type': 35, 'value': '0'},
                        {'type': 37, 'value': '0.125'},
                        {'type': 38, 'value': '999999999999999999999'},
                    ],
                },
            },
        )

        self.assertTrue(row['ok'])
        self.assertEqual(row['selected']['增伤'], '12.3%')
        self.assertEqual(row['selected']['格挡'], '0')
        self.assertIsNone(row['selected']['抗格挡'])
        self.assertEqual(row['selected']['破甲'], '0.125')
        self.assertEqual(row['selected']['抗破甲'], '999999999999999999999')
        self.assertIsNone(row['selectedRaw']['抗格挡'])

        flat = cross_module.flatten_result(
            [{'union': {}, 'memberResults': [row]}],
            selected_types,
        )[0]
        self.assertEqual(flat['格挡'], '0')
        self.assertEqual(flat['破甲'], '0.125')
        self.assertIsNone(flat['抗格挡'])

        missing_response = attach_attr({'playerId': 1}, selected_types, None, 'timeout')
        self.assertIsNone(missing_response['selected']['抗格挡'])
        self.assertIsNone(missing_response['selected']['格挡'])

    async def test_decodes_game_grade_limit_record(self):
        decoded = decode_union_grade(bytes([
            0x08, 0x04,  # rate=4 (至尊)
            0x10, 0x06,  # current=6
            0x18, 0x01,  # limit=1
        ]))

        self.assertEqual(decoded, {'rate': 4, 'current': 6, 'limit': 1})

    async def test_keeps_decoded_game_grade_limits_on_the_union_record(self):
        decoded = decode_other_union(bytes([
            0x2A, 0x06,  # OtherUnionData.gradeList, length=6
            0x08, 0x04,  # rate=4
            0x10, 0x06,  # current=6
            0x18, 0x01,  # limit=1
        ]))

        self.assertEqual(decoded['gradeList'], [{'rate': 4, 'current': 6, 'limit': 1}])

    async def test_member_attr_completion_error_reports_partial_union_attrs(self):
        artifact = {
            'unions': [
                {
                    'union': {'union_rank': 1, 'union_name': '无极'},
                    'memberCount': 3,
                    'okCount': 2,
                    'memberResults': [
                        {'ok': True},
                        {'ok': False, 'error': 'ConnectionClosedError: no close frame received or sent'},
                        {'ok': True},
                    ],
                },
            ],
            'memberCount': 3,
            'okCount': 2,
        }

        message = member_attr_completion_error(artifact)

        self.assertIn('成员属性不完整', message)
        self.assertIn('无极', message)
        self.assertIn('2/3', message)
        self.assertIn('ConnectionClosedError', message)

    async def test_member_attr_request_retries_once_after_timeout(self):
        attempts = []

        async def fake_requester(ws, login_player_id, member, timeout, raw_frames):
            attempts.append(member['playerId'])
            if len(attempts) == 1:
                return None, 'timeout seen=[]'
            return {'ret': 0, 'playerDetailDataMsg': {}}, ''

        rsp, err, used_attempts = await request_member_attr_with_retries(
            None,
            123,
            {'playerId': 456, 'serverId': 789},
            10,
            [],
            retries=1,
            retry_sleep=0,
            requester=fake_requester,
        )

        self.assertEqual(used_attempts, 2)
        self.assertEqual(len(attempts), 2)
        self.assertEqual(rsp, {'ret': 0, 'playerDetailDataMsg': {}})
        self.assertEqual(err, '')

    async def test_member_attr_request_does_not_retry_success(self):
        attempts = []

        async def fake_requester(ws, login_player_id, member, timeout, raw_frames):
            attempts.append(member['playerId'])
            return {'ret': 0, 'playerDetailDataMsg': {}}, ''

        rsp, err, used_attempts = await request_member_attr_with_retries(
            None,
            123,
            {'playerId': 456, 'serverId': 789},
            10,
            [],
            retries=1,
            retry_sleep=0,
            requester=fake_requester,
        )

        self.assertEqual(used_attempts, 1)
        self.assertEqual(len(attempts), 1)
        self.assertEqual(rsp, {'ret': 0, 'playerDetailDataMsg': {}})
        self.assertEqual(err, '')

    async def test_worker_pool_limits_concurrency_to_three_and_preserves_order(self):
        active = 0
        max_active = 0
        lock = asyncio.Lock()

        async def fake_requester(member):
            nonlocal active, max_active
            async with lock:
                active += 1
                max_active = max(max_active, active)
            await asyncio.sleep(0.02)
            async with lock:
                active -= 1
            return {'ret': 0, 'playerDetailDataMsg': {}}, '', 1

        requesters = [fake_requester, fake_requester, fake_requester]
        members = [
            {'name': f'成员{i}', 'playerId': i, 'serverId': 100 + i}
            for i in range(1, 8)
        ]

        rows = await collect_member_attrs_with_worker_pool(
            members,
            {},
            requesters=requesters,
            sleep=0,
        )

        self.assertEqual(max_active, 3)
        self.assertEqual([row['member']['playerId'] for row in rows], list(range(1, 8)))
        self.assertTrue(all(row['ok'] for row in rows))


if __name__ == '__main__':
    unittest.main()
