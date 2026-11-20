import asyncio
import csv
import io
import json
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock, patch
import collect_latest_power_admin as tool
from login_diagnostics import LoginStageError


class CollectorDeadline:
    """Drive the collector's clock and overall wait without changing asyncio timers."""

    limit = 10

    def __init__(self, expire_when):
        self.elapsed = 0
        self.expire_when = expire_when
        self.waits = []

    def __getattr__(self, name):
        return getattr(asyncio, name)

    def get_running_loop(self):
        return self

    def time(self):
        return self.elapsed

    async def wait(self, tasks, *, timeout, return_when):
        self.waits.append((timeout, return_when))
        await asyncio.wait_for(self.expire_when.wait(), 2)
        self.elapsed = self.limit
        return set(), set(tasks)


class PowerTests(unittest.IsolatedAsyncioTestCase):
    def test_exact_official_identity_and_unsigned_integer(self):
        rows = [{'baseData': {'unionId': 3110010001}, 'fightValue': '900719925474099312345'}]
        self.assertEqual(tool.official_power('3110010001', rows), '900719925474099312345')
        self.assertIsNone(tool.official_power('3110010002', rows))
        for value in ['-1', 'NaN', '1.5', '', True, 1.1]:
            self.assertIsNone(tool.unsigned_power(value))

    def test_detail_requires_same_identity_complete_unique_members_and_valid_power(self):
        decoded = {'ret': 0, 'otherUnionData': {'baseData': {'unionId': 11040300001, 'memberNum': 2}}, 'memberList': [
            {'playerData': {'playerId': 1, 'fightValue': '900719925474099312345'}},
            {'playerData': {'playerId': 2, 'fightValue': '1'}},
        ]}
        self.assertEqual(tool.detail_power('11040300001', decoded), '900719925474099312346')
        self.assertIsNone(tool.detail_power('3110010001', decoded))
        decoded['memberList'].pop()
        self.assertIsNone(tool.detail_power('11040300001', decoded))
        decoded['memberList'] *= 2
        self.assertIsNone(tool.detail_power('11040300001', decoded))

    async def test_no_json_has_no_login_fallback_and_leaves_every_target(self):
        targets = [{'unionId': '3110010001', 'unionName': '甲', 'serverId': 311001}]
        with tempfile.TemporaryDirectory() as root:
            with patch.object(tool.base.websockets, 'connect') as connect:
                result = await tool.collect(targets, pathlib.Path(root), lambda rows: None)
                connect.assert_not_called()
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]['error'], 'no_usable_json')
        self.assertIsNone(result[0]['power'])

    async def test_connection_uses_shared_strict_handshake_and_closes_rejection(self):
        class Socket:
            closed = False
            async def send(self, frame): pass
            async def recv(self): return tool.base.build_packet(tool.base.R_PLAYER_LOGIN, 1, tool.base.enc_int(1, 30))
            async def close(self): self.closed = True
        socket = Socket()
        candidate = {'login': {'wsAddress': 'wss://fixture.invalid', 'playerId': 1, 'token': 'fixture'}}
        async def connect(*args, **kwargs): return socket
        with patch.object(tool.base.websockets, 'connect', side_effect=connect):
            with self.assertRaisesRegex(Exception, 'ret=30'): await tool.connect(candidate)
        self.assertTrue(socket.closed)

    async def test_unparseable_frame_before_valid_login_does_not_lose_exact_power_csv(self):
        base = tool.base
        target = {'unionId': '3110010001', 'unionName': '甲', 'serverId': 311001}
        candidate = {'keys': ['player:fixture'], 'login': {
            'wsAddress': 'wss://fixture.invalid', 'playerId': 1, 'token': 'fixture',
        }}
        exact_power = '900719925474099312345'
        rank_entry = base.enc_msg(1, base.enc_int(1, int(target['unionId']))) + base.enc_str(4, exact_power)
        replies = [
            b'\x00',  # Too short to be a complete packet; not a login reply.
            base.build_packet(base.R_PLAYER_LOGIN, 1, base.enc_int(1, 0)),
            base.build_packet(tool.cross.R_UNION_LIST, 1, base.enc_int(1, 0) + base.enc_msg(2, rank_entry)),
        ]
        sockets = []
        async def connect(*args, **kwargs):
            socket = AsyncMock(recv=AsyncMock(side_effect=replies), send=AsyncMock(), close=AsyncMock())
            sockets.append(socket)
            return socket
        with tempfile.TemporaryDirectory() as root:
            with patch.object(tool, 'load_accounts', return_value=[candidate]), \
                 patch.object(base.websockets, 'connect', new=AsyncMock(side_effect=connect)) as websocket_connect:
                rows = await tool.collect([target], pathlib.Path(root), lambda rows: None, concurrency=1)
        self.assertTrue(rows[0]['ok'], rows[0]['error'])
        self.assertEqual(rows[0]['method'], 'official_rank')
        csv_rows = list(csv.DictReader(io.StringIO(tool.csv_text(rows))))
        self.assertEqual([(row['妖盟编号'], row['精确战力']) for row in csv_rows], [(target['unionId'], exact_power)])
        websocket_connect.assert_awaited_once()
        ws = sockets[0]
        self.assertEqual([next(base.split_packets(call.args[0]))[0] for call in ws.send.await_args_list],
                         [base.S_PLAYER_LOGIN, tool.cross.S_UNION_LIST])
        ws.close.assert_awaited_once()

    async def test_unparseable_frame_does_not_mask_explicit_login_rejection(self):
        base = tool.base
        candidate = {'login': {'wsAddress': 'wss://fixture.invalid', 'playerId': 1, 'token': 'fixture'}}
        with patch.object(base.websockets, 'connect', new_callable=AsyncMock) as connect:
            ws = connect.return_value
            ws.recv = AsyncMock(side_effect=[b'\x00', base.build_packet(base.R_PLAYER_LOGIN, 1, base.enc_int(1, 30))])
            ws.send = AsyncMock()
            ws.close = AsyncMock()
            with self.assertRaises(LoginStageError) as failed:
                await tool.connect(candidate)
        self.assertEqual((failed.exception.phase, failed.exception.status, failed.exception.numeric_code),
                         ('wss_login', 'expired', 30))
        ws.send.assert_awaited_once()
        self.assertEqual(next(base.split_packets(ws.send.await_args.args[0]))[0], base.S_PLAYER_LOGIN)
        ws.close.assert_awaited_once()

    async def test_unparseable_frame_without_login_ack_is_invalid_response(self):
        base = tool.base
        candidate = {'login': {'wsAddress': 'wss://fixture.invalid', 'playerId': 1, 'token': 'fixture'}}
        with patch.object(base.websockets, 'connect', new_callable=AsyncMock) as connect:
            ws = connect.return_value
            ws.recv = AsyncMock(side_effect=[b'\x00', asyncio.TimeoutError])
            ws.send = AsyncMock()
            ws.close = AsyncMock()
            with self.assertRaises(LoginStageError) as failed:
                await tool.connect(candidate)
        self.assertEqual((failed.exception.phase, failed.exception.status, failed.exception.numeric_code),
                         ('wss_login', 'invalid_response', None))
        self.assertEqual(ws.recv.await_count, 2)
        ws.send.assert_awaited_once()
        ws.close.assert_awaited_once()

    async def test_bounded_login_receiver_timeout_reports_no_response_and_closes_socket(self):
        class Socket:
            closed = False
            async def send(self, frame): pass
            async def recv(self): raise asyncio.TimeoutError
            async def close(self): self.closed = True
        socket = Socket()
        candidate = {'login': {'wsAddress': 'wss://fixture.invalid', 'playerId': 1, 'token': 'fixture'}}
        async def connect(*args, **kwargs): return socket
        with patch.object(tool.base.websockets, 'connect', side_effect=connect):
            with self.assertRaises(LoginStageError) as failed:
                await tool.connect(candidate)
        self.assertEqual((failed.exception.phase, failed.exception.status), ('wss_login', 'no_response'))
        self.assertEqual(tool.failure_code(failed.exception, 'login_failed'), 'login_failed')
        self.assertTrue(socket.closed)

    async def test_protocol_roundtrip_official_and_complete_fallback_with_seven_digit_server(self):
        class Socket:
            def __init__(self, responses): self.responses = iter(responses); self.sent = []
            async def send(self, frame): self.sent.append(frame)
            async def recv(self): return next(self.responses)
        base = tool.base
        target = {'unionId': '11040300001', 'unionName': '乙', 'serverId': 1104030}
        official_union = base.enc_msg(1, base.enc_int(1, int(target['unionId']))) + base.enc_str(4, '900719925474099312345')
        ranked = Socket([base.build_packet(tool.cross.R_UNION_LIST, 1, base.enc_int(1, 0) + base.enc_msg(2, official_union))])
        self.assertEqual(await tool.query(ranked, 1, target), ('900719925474099312345', 'official_rank'))
        self.assertEqual([packet[0] for packet in base.split_packets(ranked.sent[0])], [22103])
        union = base.enc_msg(1, base.enc_int(1, int(target['unionId'])) + base.enc_int(8, 1))
        member = base.enc_msg(1, base.enc_int(1, 42) + base.enc_str(5, '123456789012345'))
        # Player fightValue is field 5 in the shared decoder; assert the real
        # protocol decoder, not a hand-written replacement, supplies the value.
        detail = base.enc_int(1, 0) + base.enc_msg(2, union) + base.enc_msg(3, member)
        fallback = Socket([base.build_packet(tool.cross.R_UNION_LIST, 1, base.enc_int(1, 0)), base.build_packet(base.R_UNION_DETAIL, 1, detail)])
        self.assertEqual(await tool.query(fallback, 1, target), ('123456789012345', 'member_detail_sum'))
        packet = list(base.split_packets(fallback.sent[1]))[0]
        self.assertEqual(packet[0], 22106)
        self.assertEqual({field.no: field.value for field in base.read_fields(packet[2])}[2], 1104030)

    async def test_accounts_are_concurrent_but_shared_lease_blocks_other_tasks(self):
        targets = [{'unionId': str(3110010001 + i), 'unionName': str(i), 'serverId': 311001} for i in range(6)]
        active, maximum, closed = 0, 0, []
        class Connection:
            async def close(self): closed.append(self)
        async def connect(candidate): return Connection()
        async def query(ws, player, target):
            nonlocal active, maximum
            active += 1; maximum = max(maximum, active)
            await asyncio.sleep(.01)
            active -= 1
            return '1', 'official_rank'
        with tempfile.TemporaryDirectory() as root:
            candidates = [{'id': str(i), 'keys': ['player:' + str(i)], 'login': {'playerId': i}} for i in range(3)]
            held = tool.AccountLease(candidates[0]['keys'], root=pathlib.Path(root) / 'locks' / 'account-task-locks').acquire()
            try:
                with patch.object(tool, 'load_accounts', return_value=candidates), patch.object(tool, 'connect', side_effect=connect), patch.object(tool, 'query', side_effect=query):
                    result = await tool.collect(targets, pathlib.Path(root), lambda rows: None)
            finally: held.release()
            self.assertEqual(len(result), 6)
            self.assertTrue(all(row['ok'] for row in result))
            self.assertGreaterEqual(maximum, 2)
            self.assertEqual(len(closed), 2)

    async def test_login_rejection_or_query_error_never_drops_dequeued_target(self):
        class Connection:
            async def close(self): pass
        targets = [{'unionId': str(3110010001 + i), 'unionName': str(i), 'serverId': 311001} for i in range(4)]
        candidate = {'keys': ['player:fixture'], 'login': {'playerId': 1}}
        with tempfile.TemporaryDirectory() as root:
            for operation in ('connect', 'query'):
                with patch.object(tool, 'load_accounts', return_value=[candidate]), patch.object(tool, 'connect', side_effect=RuntimeError('token=fixture') if operation == 'connect' else None, return_value=Connection()), patch.object(tool, 'query', side_effect=RuntimeError('token=fixture')):
                    result = await tool.collect(targets, pathlib.Path(root), lambda rows: None)
                self.assertEqual(len(result), len(targets))
                self.assertTrue(all(not row['ok'] for row in result))
                self.assertNotIn('fixture', json.dumps(result))

    async def test_receive_has_bounded_frames_and_no_raw_capture(self):
        class Socket:
            async def recv(self): return tool.base.build_packet(999, 1, b'')
        with self.assertRaises(tool.CollectionFailure): await tool.receive(Socket(), 2103)

    def test_unknown_numeric_rejection_is_not_mislabeled_as_risk_control(self):
        with self.assertRaises(tool.CollectionFailure) as context: tool.check_ret({'ret': 9505}, 'query_failed')
        self.assertEqual(context.exception.code, 'query_failed')
        self.assertEqual(tool.failure_code(RuntimeError('anti_abuse'), 'login_failed'), 'anti_abuse')

    async def test_connect_failure_and_risk_stop_leave_all_rows_and_release_connections(self):
        targets = [{'unionId': str(3110010001 + i), 'unionName': str(i), 'serverId': 311001} for i in range(3)]
        class Connection:
            closed = False
            async def close(self): self.closed = True
        ws = Connection()
        candidate = {'id': 'fixture', 'path': pathlib.Path('fixture.json'), 'login': {'playerId': 31100100001}, 'keys': ['player:fixture']}
        with tempfile.TemporaryDirectory() as root:
            with patch.object(tool, 'load_accounts', return_value=[candidate]), patch.object(tool, 'connect', return_value=ws), patch.object(tool, 'query', side_effect=tool.CollectionFailure('anti_abuse')):
                result = await tool.collect(targets, pathlib.Path(root), lambda rows: None)
        self.assertEqual(len(result), 3)
        self.assertTrue(all(not row['ok'] for row in result))
        self.assertTrue(ws.closed)

    def test_csv_injection_and_large_integer_are_preserved(self):
        rows = [{'unionId': '3110010001', 'unionName': '=cmd()', 'power': '900719925474099312345', 'ok': True, 'method': 'official_rank', 'error': '', 'collectedAt': '2026-11-06T00:00:00Z'}]
        text = tool.csv_text(rows)
        parsed = list(csv.reader(io.StringIO(text)))
        self.assertEqual(parsed[1][2], "'=cmd()")
        self.assertIn('900719925474099312345', parsed[1])
        self.assertEqual(parsed[0], ['采集时间', '妖盟编号', '妖盟名称', '精确战力', '战力（万亿）'])
        self.assertEqual(len(parsed[1]), 5)
        failed = tool.failure({'unionId': '3110010002', 'unionName': '失败盟', 'serverId': 311001}, 'query_timeout')
        failure_csv = list(csv.reader(io.StringIO(tool.csv_text([failed]))))
        self.assertEqual(failure_csv[1][1:], ['3110010002', '失败盟', '', ''])
        self.assertEqual(failed['error'], 'query_timeout')

    async def test_configured_concurrency_default_and_pool_or_target_bounds(self):
        for configured, account_count, target_count, expected in [(None, 12, 12, 8), (1, 5, 6, 1), (12, 12, 15, 12), (50, 3, 6, 3), (50, 10, 2, 2)]:
            with self.subTest(concurrency=configured, accounts=account_count, targets=target_count):
                targets = [{'unionId': str(3110010001 + i), 'unionName': str(i), 'serverId': 311001} for i in range(target_count)]
                candidates = [{'keys': ['player:' + str(i)], 'login': {'playerId': i}} for i in range(account_count)]
                reached, release = asyncio.Event(), asyncio.Event()
                active, maximum, connected = 0, 0, 0
                class Connection:
                    async def close(self): pass
                async def connect(candidate):
                    nonlocal connected
                    connected += 1
                    return Connection()
                async def query(ws, player, target):
                    nonlocal active, maximum
                    active += 1
                    maximum = max(maximum, active)
                    if active == expected: reached.set()
                    try:
                        await release.wait()
                        return '1', 'official_rank'
                    finally: active -= 1
                with tempfile.TemporaryDirectory() as root:
                    with patch.object(tool, 'load_accounts', return_value=candidates), patch.object(tool, 'connect', side_effect=connect), patch.object(tool, 'query', side_effect=query):
                        kwargs = {} if configured is None else {'concurrency': configured}
                        task = asyncio.create_task(tool.collect(targets, pathlib.Path(root), lambda rows: None, **kwargs))
                        try:
                            await asyncio.wait_for(reached.wait(), 2)
                            self.assertEqual(maximum, expected)
                            self.assertEqual(connected, expected)
                            release.set()
                            result = await asyncio.wait_for(task, 2)
                            self.assertEqual(len(result), target_count)
                            self.assertTrue(all(row['ok'] for row in result))
                            self.assertLessEqual(maximum, expected)
                        finally:
                            release.set()
                            if not task.done(): task.cancel()
                            await asyncio.gather(task, return_exceptions=True)

    async def test_invalid_concurrency_is_rejected_before_loading_account_material(self):
        for value in [0, -1, 1.5, '2', True, None, 2**53]:
            with self.subTest(value=value), patch.object(tool, 'load_accounts', side_effect=AssertionError('must not load materials')):
                with self.assertRaises(ValueError):
                    await tool.collect([], pathlib.Path('.'), lambda rows: None, concurrency=value)

    async def test_only_failed_targets_get_three_extra_attempts_on_fresh_connections(self):
        # Removing the bounded retry loop must break recovery and attempt counts.
        for failures in (1, 3, 4):
            with self.subTest(failures=failures), tempfile.TemporaryDirectory() as directory:
                root = pathlib.Path(directory)
                targets = [{'unionId': str(3110010001 + i), 'unionName': str(i), 'serverId': 311001} for i in range(2)]
                candidate = {'keys': ['player:retry-fixture'], 'login': {'playerId': 1}}
                attempts, sockets, failed_sockets, checkpoints = {}, [], [], []
                class Connection:
                    closed = False
                    async def close(self): self.closed = True
                async def connect(account):
                    self.assertTrue(all(ws.closed for ws in sockets))
                    ws = Connection(); sockets.append(ws)
                    return ws
                async def query(ws, player, target):
                    identity = target['unionId']
                    attempts[identity] = attempts.get(identity, 0) + 1
                    self.assertNotIn(ws, failed_sockets)
                    if identity == '3110010001' and attempts[identity] <= failures:
                        failed_sockets.append(ws)
                        raise tool.CollectionFailure('query_timeout')
                    return '123456789012345', 'official_rank'
                with patch.object(tool, 'load_accounts', return_value=[candidate]), patch.object(tool, 'connect', side_effect=connect), patch.object(tool, 'query', side_effect=query):
                    rows = await tool.collect(targets, root, lambda rows: checkpoints.append([dict(row) for row in rows]), concurrency=1)
                self.assertEqual(attempts, {'3110010001': min(failures + 1, 4), '3110010002': 1})
                self.assertEqual([row['unionId'] for row in rows], ['3110010001', '3110010002'])
                self.assertEqual(rows[0]['ok'], failures < 4)
                self.assertTrue(rows[1]['ok'])
                self.assertTrue(all(ws.closed for ws in sockets))
                self.assertFalse(any(row.get('retryPending') for row in rows))
                self.assertEqual(checkpoints[-1], rows)
                for checkpoint in checkpoints:
                    self.assertEqual(len(checkpoint), len({row['unionId'] for row in checkpoint}))
                lease = tool.AccountLease(candidate['keys'], root=root / 'locks' / 'account-task-locks').acquire()
                lease.release()
                parsed = list(csv.reader(io.StringIO(tool.csv_text(rows))))
                self.assertEqual(len(parsed), 3)
                self.assertTrue(all(len(row) == 5 for row in parsed))
                if failures == 4:
                    self.assertEqual(rows[0]['error'], 'query_timeout')
                    self.assertEqual(parsed[1][3:], ['', ''])

    async def test_retry_connections_keep_configured_concurrency_and_shared_account_lease(self):
        targets = [{'unionId': str(3110010001 + i), 'unionName': str(i), 'serverId': 311001} for i in range(6)]
        candidates = [{'keys': ['player:' + str(i)], 'login': {'playerId': i}} for i in range(3)]
        active_players, attempts, sockets = set(), {}, []
        maximum = 0
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            class Connection:
                def __init__(self, player): self.player = player; self.closed = False
                async def close(self):
                    self.closed = True
                    active_players.remove(self.player)
            async def connect(candidate):
                nonlocal maximum
                player = candidate['login']['playerId']
                self.assertNotIn(player, active_players)
                with self.assertRaises(tool.AccountBusy):
                    tool.AccountLease(candidate['keys'], root=root / 'locks' / 'account-task-locks').acquire()
                active_players.add(player); maximum = max(maximum, len(active_players))
                ws = Connection(player); sockets.append(ws)
                return ws
            async def query(ws, player, target):
                identity = target['unionId']; attempts[identity] = attempts.get(identity, 0) + 1
                await asyncio.sleep(.005)
                if attempts[identity] == 1: raise tool.CollectionFailure('query_failed')
                return '1', 'official_rank'
            with patch.object(tool, 'load_accounts', return_value=candidates), patch.object(tool, 'connect', side_effect=connect), patch.object(tool, 'query', side_effect=query):
                rows = await tool.collect(targets, root, lambda rows: None, concurrency=2)
            self.assertTrue(all(row['ok'] for row in rows))
            self.assertEqual(list(attempts.values()), [2] * 6)
            self.assertEqual(maximum, 2)
            self.assertFalse(active_players)
            self.assertTrue(all(ws.closed for ws in sockets))

    async def test_existing_json_login_failure_gets_at_most_four_connection_attempts(self):
        targets = [{'unionId': '3110010001', 'unionName': '甲', 'serverId': 311001}]
        candidate = {'keys': ['player:retry-login'], 'login': {'playerId': 1}}
        for failures in (3, 4):
            with self.subTest(failures=failures), tempfile.TemporaryDirectory() as directory:
                connections = 0
                class Connection:
                    async def close(self): pass
                async def connect(account):
                    nonlocal connections
                    connections += 1
                    if connections <= failures: raise RuntimeError('rejected')
                    return Connection()
                with patch.object(tool, 'load_accounts', return_value=[candidate]) as load, patch.object(tool, 'connect', side_effect=connect), patch.object(tool, 'query', return_value=('1', 'official_rank')) as query:
                    rows = await tool.collect(targets, pathlib.Path(directory), lambda rows: None)
                self.assertEqual(connections, 4)
                self.assertEqual(load.call_count, 1)
                self.assertEqual(query.call_count, 1 if failures == 3 else 0)
                self.assertEqual(rows[0]['ok'], failures == 3)
                if failures == 4: self.assertEqual(rows[0]['error'], 'login_failed')

    async def test_explicit_risk_stops_all_retries_and_preserves_every_target(self):
        targets = [{'unionId': str(3110010001 + i), 'unionName': str(i), 'serverId': 311001} for i in range(3)]
        candidate = {'keys': ['player:retry-risk'], 'login': {'playerId': 1}}
        for operation in ('connect', 'query'):
            with self.subTest(operation=operation), tempfile.TemporaryDirectory() as directory:
                class Connection:
                    closed = False
                    async def close(self): self.closed = True
                ws = Connection()
                with patch.object(tool, 'load_accounts', return_value=[candidate]), patch.object(tool, 'connect', side_effect=RuntimeError('captcha') if operation == 'connect' else None, return_value=ws) as connect, patch.object(tool, 'query', side_effect=tool.CollectionFailure('anti_abuse')) as query:
                    rows = await tool.collect(targets, pathlib.Path(directory), lambda rows: None)
                self.assertEqual(connect.call_count, 1)
                self.assertEqual(query.call_count, 0 if operation == 'connect' else 1)
                self.assertEqual([row['error'] for row in rows], ['anti_abuse'] * 3)
                self.assertFalse(any(row.get('retryPending') for row in rows))
                if operation == 'query': self.assertTrue(ws.closed)

    async def test_all_retries_share_one_deadline_and_release_connections(self):
        targets = [{'unionId': '3110010001', 'unionName': '甲', 'serverId': 311001}]
        candidate = {'keys': ['player:retry-deadline'], 'login': {'playerId': 1}}
        sockets, checkpoints, query_times = [], [], []
        reached_second_query = asyncio.Event()
        deadline = CollectorDeadline(reached_second_query)
        class Connection:
            closed = False
            async def close(self): self.closed = True
        async def connect(account):
            ws = Connection(); sockets.append(ws); return ws
        async def query(ws, player, target):
            query_times.append(deadline.time())
            if len(query_times) == 1:
                deadline.elapsed = 6
                raise tool.CollectionFailure('query_timeout')
            deadline.elapsed = 9
            reached_second_query.set()
            await asyncio.Event().wait()
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            with patch.object(tool, 'TOTAL_TIMEOUT', deadline.limit), patch.object(tool, 'asyncio', deadline), patch.object(tool, 'load_accounts', return_value=[candidate]), patch.object(tool, 'connect', side_effect=connect), patch.object(tool, 'query', side_effect=query):
                rows = await asyncio.wait_for(tool.collect(targets, root, lambda rows: checkpoints.append([dict(row) for row in rows])), 2)
            self.assertEqual(deadline.waits, [(10, asyncio.FIRST_COMPLETED)])
            self.assertEqual(query_times, [0, 6])
            self.assertEqual(rows[0]['error'], 'timeout')
            self.assertEqual(checkpoints[-1], rows)
            self.assertEqual(len(sockets), 2)
            self.assertTrue(all(ws.closed for ws in sockets))
            lease = tool.AccountLease(candidate['keys'], root=root / 'locks' / 'account-task-locks').acquire(); lease.release()

    async def test_deadline_during_socket_cleanup_finishes_close_before_releasing_lease(self):
        targets = [{'unionId': '3110010001', 'unionName': '甲', 'serverId': 311001}]
        candidate = {'keys': ['player:retry-slow-close'], 'login': {'playerId': 1}}
        close_started = asyncio.Event()
        close_wait_resumed = asyncio.Event()
        deadline = CollectorDeadline(close_started)
        def shield(task):
            if close_started.is_set():
                # Only let close() complete after the worker was cancelled at
                # the deadline and entered its shielded cleanup wait again.
                close_wait_resumed.set()
            return asyncio.shield(task)
        deadline.shield = shield
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            class Connection:
                closed = False
                async def close(socket):
                    close_started.set()
                    await close_wait_resumed.wait()
                    with self.assertRaises(tool.AccountBusy):
                        tool.AccountLease(candidate['keys'], root=root / 'locks' / 'account-task-locks').acquire()
                    socket.closed = True
            ws = Connection()
            with patch.object(tool, 'TOTAL_TIMEOUT', deadline.limit), patch.object(tool, 'asyncio', deadline), patch.object(tool, 'load_accounts', return_value=[candidate]), patch.object(tool, 'connect', return_value=ws) as connect, patch.object(tool, 'query', side_effect=tool.CollectionFailure('query_failed')):
                rows = await asyncio.wait_for(tool.collect(targets, root, lambda rows: None), 2)
            self.assertEqual(deadline.waits, [(10, asyncio.FIRST_COMPLETED)])
            self.assertTrue(close_wait_resumed.is_set())
            self.assertTrue(ws.closed)
            self.assertEqual(connect.call_count, 1)
            self.assertEqual(rows[0]['error'], 'timeout')
            lease = tool.AccountLease(candidate['keys'], root=root / 'locks' / 'account-task-locks').acquire(); lease.release()

    async def test_cancellation_during_retry_flushes_all_rows_without_starting_another_attempt(self):
        targets = [{'unionId': str(3110010001 + i), 'unionName': str(i), 'serverId': 311001} for i in range(2)]
        candidate = {'keys': ['player:retry-cancel'], 'login': {'playerId': 1}}
        reached, attempts, sockets, checkpoints = asyncio.Event(), {}, [], []
        class Connection:
            closed = False
            async def close(self): self.closed = True
        async def connect(account):
            ws = Connection(); sockets.append(ws); return ws
        async def query(ws, player, target):
            identity = target['unionId']; attempts[identity] = attempts.get(identity, 0) + 1
            if identity == '3110010002': return '1', 'official_rank'
            if attempts[identity] == 1: raise tool.CollectionFailure('query_failed')
            reached.set()
            await asyncio.Event().wait()
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            with patch.object(tool, 'load_accounts', return_value=[candidate]), patch.object(tool, 'connect', side_effect=connect), patch.object(tool, 'query', side_effect=query):
                task = asyncio.create_task(tool.collect(targets, root, lambda rows: checkpoints.append([dict(row) for row in rows])))
                try:
                    await asyncio.wait_for(reached.wait(), 2)
                    task.cancel()
                    with self.assertRaises(asyncio.CancelledError): await task
                finally:
                    if not task.done(): task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
            self.assertEqual(attempts, {'3110010001': 2, '3110010002': 1})
            self.assertTrue(all(ws.closed for ws in sockets))
            self.assertEqual(len(checkpoints[-1]), 2)
            self.assertEqual(checkpoints[-1][0]['error'], 'stopped')
            self.assertTrue(checkpoints[-1][1]['ok'])
            lease = tool.AccountLease(candidate['keys'], root=root / 'locks' / 'account-task-locks').acquire(); lease.release()

    def test_retry_checkpoint_does_not_report_pending_retry_as_completed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            targets = [{'unionId': str(3110010001 + i), 'unionName': str(i), 'serverId': 311001} for i in range(2)]
            (root / 'input.json').write_text(json.dumps({'targets': targets, 'concurrency': 1}), encoding='utf8')
            candidate = {'keys': ['player:retry-progress'], 'login': {'playerId': 1}}
            attempts, observed, observed_rows, activity = {}, [], [], []
            class Connection:
                async def close(self): pass
            async def query(ws, player, target):
                identity = target['unionId']; attempts[identity] = attempts.get(identity, 0) + 1
                if identity == '3110010001':
                    if attempts[identity] > 1:
                        observed_rows.append(json.loads((root / 'results.json').read_text(encoding='utf8')))
                        observed.append(json.loads((root / 'progress.json').read_text(encoding='utf8')))
                        activity_file = root / 'activity.json'
                        if activity_file.is_file():
                            activity.append(json.loads(activity_file.read_text(encoding='utf8')))
                    raise tool.CollectionFailure('query_failed')
                return '1', 'official_rank'
            with patch.object(sys, 'argv', ['collector', '--job-dir', directory, '--runtime-root', directory]), patch.object(tool, 'ACTIVITY_MIN_WRITE_INTERVAL', 0), patch.object(tool, 'load_accounts', return_value=[candidate]), patch.object(tool, 'connect', return_value=Connection()), patch.object(tool, 'query', side_effect=query):
                tool.main()
            self.assertEqual(observed, [{'completed': 1, 'succeeded': 1, 'failed': 0}] * 3)
            for checkpoint in observed_rows:
                self.assertTrue(checkpoint[0]['retryPending'])
                self.assertEqual(checkpoint[0]['error'], 'query_failed')
            self.assertEqual(json.loads((root / 'progress.json').read_text(encoding='utf8')), {'completed': 2, 'succeeded': 1, 'failed': 1})
            rows = json.loads((root / 'results.json').read_text(encoding='utf8'))
            self.assertEqual(len(rows), 2)
            self.assertFalse(any(row.get('retryPending') for row in rows))
            self.assertEqual(len(list(csv.reader(io.StringIO((root / 'result.csv').read_text(encoding='utf-8-sig'))))), 3)
            self.assertEqual([(row['stage'], row['round'], row['retryPending']) for row in activity],
                             [('querying', 2, 1), ('querying', 3, 1), ('querying', 4, 1)])
            final = json.loads((root / 'activity.json').read_text(encoding='utf8'))
            self.assertEqual((final['stage'], final['round'], final['retryPending']), ('finishing', 4, 0))
            self.assertEqual(final['failures'], {'connect': 0, 'loginTimeout': 0, 'loginRejected': 0, 'other': 0})

    async def test_activity_coalesces_replacement_socket_transitions_and_surfaces_stable_phase(self):
        targets = [{'unionId': str(3110010001 + i), 'unionName': str(i), 'serverId': 311001} for i in range(8)]
        candidate = {'keys': ['player:activity-phase-fixture'], 'login': {'playerId': 1}}
        stable_query = asyncio.Event()
        visible_query = asyncio.Event()
        observed = []
        loop = asyncio.get_running_loop()
        def activity(row):
            if row['round'] == 1:
                observed.append((row['stage'], loop.time()))
                if stable_query.is_set() and row['stage'] == 'querying':
                    visible_query.set()
        class Connection:
            async def close(self): pass
        async def query(ws, player, target):
            if target is not targets[-1]:
                raise tool.CollectionFailure('query_failed')
            if stable_query.is_set():
                return '1', 'official_rank'
            stable_query.set()
            # No immediate callbacks are needed; the latest phase is still
            # published well before the next normal heartbeat.
            await asyncio.wait_for(visible_query.wait(), 2)
            return '1', 'official_rank'
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(tool, 'ACTIVITY_MIN_WRITE_INTERVAL', .15), patch.object(tool, 'load_accounts', return_value=[candidate]), patch.object(tool, 'connect', return_value=Connection()), patch.object(tool, 'query', side_effect=query):
                rows = await tool.collect(targets, pathlib.Path(directory), lambda rows: None, activity=activity)
        self.assertTrue(rows[-1]['ok'])
        self.assertEqual(observed[0][0], 'connecting')
        self.assertEqual(observed[-1][0], 'querying')
        # call_at may fire one event-loop clock tick early on Windows.
        self.assertTrue(all(end - start >= .12 for (_, start), (_, end) in zip(observed, observed[1:])))
        self.assertTrue(visible_query.is_set())

    def test_activity_counts_only_structured_connection_attempt_failures_and_keeps_progress_contract(self):
        targets = [{'unionId': str(3110010001 + i), 'unionName': str(i), 'serverId': 311001} for i in range(3)]
        cases = [
            LoginStageError('wss_connect', 'rejected', message='wss://private.invalid', http_status=401),
            LoginStageError('wss_login', 'no_response'),
            LoginStageError('wss_login', 'rejected', 14321),
            LoginStageError('wss_login', 'expired', 30),
            LoginStageError('wss_login', 'rejected', 0),
            LoginStageError('wss_login', 'expired'),
            LoginStageError('wss_login', 'invalid_response'),
            RuntimeError('wss_login rejected ret=14321 private-material-marker'),
        ]
        candidates = [{'keys': [f'player:fixture-{i}'], 'login': {'playerId': i}} for i in range(len(cases))]
        observed = []
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / 'input.json').write_text(json.dumps({'targets': targets, 'concurrency': 1}), encoding='utf8')
            activity_file = root / 'activity.json'
            def load(root):
                if activity_file.is_file():
                    observed.append(json.loads(activity_file.read_text(encoding='utf8')))
                return candidates
            async def connect(candidate):
                if candidate is candidates[0] and activity_file.is_file():
                    observed.append(json.loads(activity_file.read_text(encoding='utf8')))
                raise cases[candidate['login']['playerId']]
            with patch.object(sys, 'argv', ['collector', '--job-dir', directory, '--runtime-root', directory]), patch.object(tool, 'load_accounts', side_effect=load), patch.object(tool, 'connect', side_effect=connect):
                tool.main()
            self.assertEqual([(row['stage'], row['round'], row['retryPending']) for row in observed],
                             [('loading_accounts', 0, 0), ('connecting', 1, 0), ('connecting', 2, 3),
                              ('connecting', 3, 3), ('connecting', 4, 3)])
            self.assertEqual(observed[2]['failures'], {'connect': 1, 'loginTimeout': 1, 'loginRejected': 2, 'other': 4})
            content = activity_file.read_text(encoding='utf8')
            self.assertNotRegex(content, r'private|ret=')
            final = json.loads(content)
            updated_at = final.pop('updatedAt')
            self.assertRegex(updated_at, r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$')
            self.assertEqual(final, {
                'stage': 'finishing', 'round': 4, 'roundTotal': 4, 'retryPending': 0,
                'failures': {'connect': 4, 'loginTimeout': 4, 'loginRejected': 8, 'other': 16},
            })
            self.assertEqual(json.loads((root / 'progress.json').read_text(encoding='utf8')),
                             {'completed': 3, 'succeeded': 0, 'failed': 3})
            rows = json.loads((root / 'results.json').read_text(encoding='utf8'))
            self.assertEqual([row['error'] for row in rows], ['login_failed'] * 3)
            self.assertFalse(any('retryPending' in row for row in rows))
            self.assertEqual(list(root.glob('.activity.json.*.tmp')), [])

    async def test_heartbeat_during_connection_does_not_checkpoint_results_and_stops_on_cancel(self):
        targets = [{'unionId': '3110010001', 'unionName': '甲', 'serverId': 311001}]
        candidate = {'keys': ['player:heartbeat-fixture'], 'login': {'playerId': 1}}
        waiting_for_connect = asyncio.Event()
        heartbeat_seen = asyncio.Event()
        observed, checkpoints = [], []
        def activity(row):
            observed.append(row)
            if waiting_for_connect.is_set() and row['stage'] == 'connecting':
                heartbeat_seen.set()
        async def connect(account):
            waiting_for_connect.set()
            await asyncio.Event().wait()
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            with patch.object(tool, 'ACTIVITY_HEARTBEAT_INTERVAL', .02), patch.object(tool, 'load_accounts', return_value=[candidate]), patch.object(tool, 'connect', side_effect=connect):
                task = asyncio.create_task(tool.collect(targets, root, checkpoints.append, activity=activity))
                try:
                    await asyncio.wait_for(heartbeat_seen.wait(), 2)
                    connecting = [row for row in observed if row['stage'] == 'connecting']
                    self.assertGreaterEqual(len(connecting), 2)
                    self.assertGreater(connecting[-1]['updatedAt'], connecting[0]['updatedAt'])
                    self.assertFalse(checkpoints)
                    task.cancel()
                    with self.assertRaises(asyncio.CancelledError):
                        await task
                    self.assertEqual(observed[-1]['stage'], 'finishing')
                    self.assertEqual(observed[-1]['failures'], {'connect': 0, 'loginTimeout': 0, 'loginRejected': 0, 'other': 0})
                    self.assertEqual(checkpoints[-1][0]['error'], 'stopped')
                    writes = len(observed)
                    await asyncio.sleep(.05)
                    self.assertEqual(len(observed), writes)
                finally:
                    if not task.done(): task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
            lease = tool.AccountLease(candidate['keys'], root=root / 'locks' / 'account-task-locks').acquire()
            lease.release()

    def test_activity_write_failure_does_not_hide_ordinary_results_or_csv(self):
        targets = [{'unionId': '3110010001', 'unionName': '甲', 'serverId': 311001}]
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / 'input.json').write_text(json.dumps({'targets': targets}), encoding='utf8')
            write = tool.atomic_write
            attempted = []
            def atomic_write(file, text):
                if file.name == 'activity.json':
                    attempted.append(json.loads(text)['stage'])
                    raise OSError('activity write failed')
                write(file, text)
            with patch.object(sys, 'argv', ['collector', '--job-dir', directory, '--runtime-root', directory]), patch.object(tool, 'load_accounts', return_value=[]), patch.object(tool, 'atomic_write', side_effect=atomic_write):
                tool.main()
            self.assertEqual(attempted, ['loading_accounts', 'finishing'])
            self.assertEqual(json.loads((root / 'results.json').read_text(encoding='utf8'))[0]['error'], 'no_usable_json')
            self.assertTrue((root / 'result.csv').is_file())

    def test_main_passes_snapshot_concurrency_to_collection_and_saves_five_columns(self):
        selected = []
        async def collect(targets, root, progress, *, concurrency=8, activity=None):
            selected.append(concurrency)
            rows = [tool.failure(target, 'no_usable_json') for target in targets]
            progress(rows)
            return rows
        with tempfile.TemporaryDirectory() as root:
            directory = pathlib.Path(root)
            (directory / 'input.json').write_text(json.dumps({'targets': [{'unionId': '3110010001', 'unionName': '甲', 'serverId': 311001}], 'concurrency': 12}), encoding='utf8')
            with patch.object(sys, 'argv', ['collector', '--job-dir', root, '--runtime-root', root]), patch.object(tool, 'collect', side_effect=collect):
                tool.main()
            self.assertEqual(selected, [12])
            parsed = list(csv.reader(io.StringIO((directory / 'result.csv').read_text(encoding='utf-8-sig'))))
            self.assertEqual(len(parsed[0]), 5)
            self.assertEqual(len(parsed[1]), 5)
            self.assertEqual(json.loads((directory / 'results.json').read_text(encoding='utf8'))[0]['error'], 'no_usable_json')

    def test_non_rating_account_is_eligible_and_duplicate_material_not_reused(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / 'secrets' / 'login_materials').mkdir(parents=True)
            file = root / 'secrets' / 'login_materials' / 'fixture.json'
            file.write_text(json.dumps({'results': [{'parsed': {'ret': 0, 'playerId': 31100100001, 'token': 'fixture', 'wsAddress': 'wss://fixture.invalid'}}]}), encoding='utf8')
            accounts = [{'id': str(i), 'ratingAccount': False, 'loginMaterialPath': str(file)} for i in range(2)]
            (root / 'secrets' / 'cross_accounts.local.json').write_text(json.dumps(accounts), encoding='utf8')
            self.assertEqual(len(tool.load_accounts(root)), 1)


if __name__ == '__main__':
    unittest.main()
