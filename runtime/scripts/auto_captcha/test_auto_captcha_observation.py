"""Offline file-only tests for the opt-in, secret-free observation recorder."""
from __future__ import annotations

import builtins
import contextlib
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
from tempfile import TemporaryDirectory
import threading
import unittest
from unittest import mock

try:
    from . import observation
except ImportError:
    observation = None


def geometry():
    return {
        'outer': {
            'frame': {'x': 20, 'y': 10, 'width': 100, 'height': 100},
            'viewport': {'width': 200, 'height': 120},
        },
        'inner': {
            'viewport': {'width': 100, 'height': 100},
            'background': {'x': 10, 'y': 20, 'width': 70, 'height': 30},
            'handle': {'x': 10, 'y': 70, 'width': 10, 'height': 10},
            'watermark': {'x': 20, 'y': 60, 'width': 20, 'height': 10},
            'candidates': [
                {'is_handle': True, 'rect': {'x': 10, 'y': 70, 'width': 10, 'height': 10}},
            ],
        },
    }


def snapshot_payload():
    inner = geometry()['inner']
    return {'handle': inner['handle'], 'background': inner['background'],
            'candidates': inner['candidates'], 'hit_handle': True}


class ObservationTests(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(observation, 'one-shot observation module is not implemented')
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'runtime'
        self.output = self.root / 'outputs' / 'automatic_captcha'

    def arm(self, content=None):
        self.output.mkdir(parents=True, exist_ok=True)
        marker = self.output / 'observe-next.json'
        marker.write_text(content if content is not None else
                          '{"version":1,"expiresAtUnix":1010}', encoding='utf-8')
        return marker

    def claim(self):
        self.arm()
        result = observation.claim_observation(runtime_root=self.root, now=1000)
        self.assertIsNotNone(result)
        return result

    def read_output(self):
        return json.loads((self.output / 'observe-last.json').read_text(encoding='utf-8'))

    def test_disabled_claim_does_not_create_directories_or_write(self):
        self.assertIsNone(observation.claim_observation(runtime_root=self.root, now=1000))
        self.assertFalse(self.root.exists())

    def test_default_root_is_runtime_and_missing_marker_has_no_write(self):
        with mock.patch.object(observation, '__file__', str(self.root / 'scripts' / 'auto_captcha' / 'observation.py')):
            self.assertIsNone(observation.claim_observation(now=1000))
        self.assertFalse(self.root.exists())

    def test_claim_is_consumed_once_and_claimed_file_is_cleaned(self):
        record = self.claim()
        self.assertIsNone(observation.claim_observation(runtime_root=self.root, now=1000))
        self.assertEqual(list(self.output.iterdir()), [])
        record.finish('unknown')
        self.assertEqual([p.name for p in self.output.iterdir()], ['observe-last.json'])

    def test_two_concurrent_claimants_have_one_winner(self):
        self.arm()
        barrier = threading.Barrier(2)
        def attempt():
            barrier.wait()
            return observation.claim_observation(runtime_root=self.root, now=1000)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: attempt(), range(2)))
        self.assertEqual(sum(item is not None for item in results), 1)
        self.assertEqual(list(self.output.iterdir()), [])

    def test_strict_marker_schema_expiry_size_and_real_number_rules(self):
        invalid = [
            '', '[]', '{}', '{"version":true,"expiresAtUnix":1010}',
            '{"version":1.0,"expiresAtUnix":1010}',
            '{"version":1,"expiresAtUnix":true}',
            '{"version":1,"expiresAtUnix":NaN}',
            '{"version":1,"expiresAtUnix":Infinity}',
            '{"version":1,"expiresAtUnix":1000}',
            '{"version":1,"expiresAtUnix":999}',
            '{"version":1,"expiresAtUnix":4601}',
            '{"version":1,"expiresAtUnix":"1010"}',
            '{"version":1,"expiresAtUnix":1010,"ticket":"secret"}',
            '{"version":1,"version":1,"expiresAtUnix":1010}',
            '{"version":1,"expiresAtUnix":1010}' + ' ' * 256,
        ]
        for content in invalid:
            with self.subTest(content=content[:80]):
                self.arm(content)
                self.assertIsNone(observation.claim_observation(runtime_root=self.root, now=1000))
                self.assertEqual(list(self.output.iterdir()), [])
        self.arm('{"version":1,"expiresAtUnix":4600}')
        self.assertIsNotNone(observation.claim_observation(runtime_root=self.root, now=1000))

    def test_invalid_now_does_not_consume_marker(self):
        marker = self.arm()
        for now in (True, float('nan'), float('inf'), '1000'):
            self.assertIsNone(observation.claim_observation(runtime_root=self.root, now=now))
            self.assertTrue(marker.exists())

    def test_symlink_marker_is_never_followed(self):
        self.output.mkdir(parents=True)
        target = self.root / 'secret.json'
        target.write_text('{"version":1,"expiresAtUnix":1010}', encoding='utf-8')
        marker = self.output / 'observe-next.json'
        try:
            marker.symlink_to(target)
        except (OSError, NotImplementedError):
            self.skipTest('host does not permit symlink creation')
        with mock.patch.object(observation.os, 'open', wraps=os.open) as opened:
            self.assertIsNone(observation.claim_observation(runtime_root=self.root, now=1000))
        self.assertEqual(opened.call_count, 0)
        self.assertEqual(target.read_text(encoding='utf-8'), '{"version":1,"expiresAtUnix":1010}')
        self.assertFalse((self.output / 'observe-last.json').exists())

    def test_plan_and_snapshots_drop_secrets_and_do_not_retain_inputs(self):
        record = self.claim()
        source = geometry()
        source['fingerprint'] = 'SECRET_FINGERPRINT'
        source['outer']['url'] = 'SECRET_URL'
        source['inner']['background_fingerprint'] = 'SECRET_BACKGROUND'
        source['inner']['handle']['text'] = 'SECRET_TEXT'
        source['inner']['candidates'][0]['ticket'] = 'SECRET_TICKET'
        record.record_plan((35, 85), (80, 85), source, gap_score=.9, piece_score=.95)
        payload = snapshot_payload()
        payload.update({'proof': 'SECRET_PROOF', 'randstr': 'SECRET_RANDSTR',
                        'account': 'SECRET_ACCOUNT', 'attemptId': 'SECRET_ATTEMPT'})
        record.snapshot('before_drag', payload)
        source['inner']['handle']['x'] = 99
        payload['handle']['x'] = 98
        record.finish('success', verify_code=12, callback_called=True, proof_present=True)
        raw = (self.output / 'observe-last.json').read_text(encoding='utf-8')
        self.assertNotIn('SECRET', raw)
        data = self.read_output()
        self.assertEqual(data['version'], 1)
        self.assertEqual(data['observedAtUnix'], 1000)
        self.assertEqual(data['plan']['start'], {'x': 35.0, 'y': 85.0})
        self.assertEqual(data['plan']['end'], {'x': 80.0, 'y': 85.0})
        self.assertEqual(data['plan']['geometry']['inner']['handle']['x'], 10)
        self.assertEqual(data['snapshots'][0]['handle']['x'], 10)
        self.assertEqual(data['snapshots'][0]['hit_handle'], True)
        self.assertEqual(data['outcome'], 'success')
        self.assertEqual(data['verifyCode'], 12)
        self.assertEqual(data['callbackCalled'], True)
        self.assertEqual(data['proofPresent'], True)

    def test_candidates_and_snapshots_are_bounded_and_stages_unique(self):
        record = self.claim()
        source = geometry()
        source['inner']['candidates'] *= 100
        record.record_plan((35, 85), (80, 85), source)
        payload = snapshot_payload()
        payload['candidates'] *= 100
        for stage in ['before_drag', 'before_drag', 'before_release', 'after_release', 'SECRET_STAGE']:
            record.snapshot(stage, payload)
        record.finish('unknown')
        data = self.read_output()
        self.assertEqual(len(data['plan']['geometry']['inner']['candidates']), 16)
        self.assertEqual([item['stage'] for item in data['snapshots']],
                         ['before_drag', 'before_release', 'after_release'])
        self.assertTrue(all(len(item['candidates']) == 16 for item in data['snapshots']))
        self.assertLessEqual((self.output / 'observe-last.json').stat().st_size, 16384)

    def test_unavailable_snapshot_is_fixed_and_unknown_fields_are_discarded(self):
        record = self.claim()
        record.snapshot('before_drag', {'available': False, 'text': 'SECRET_TEXT'})
        record.finish('unknown')
        self.assertEqual(self.read_output()['snapshots'],
                         [{'stage': 'before_drag', 'available': False}])

    def test_nonfinite_bool_out_of_bounds_and_oversized_values_never_serialize(self):
        bad_values = [True, float('nan'), float('inf'), -1, 10 ** 1000, 'SECRET_VALUE']
        for bad in bad_values:
            with self.subTest(value=type(bad).__name__):
                record = self.claim()
                source = geometry()
                source['inner']['handle']['x'] = bad
                record.record_plan((35, 85), (80, 85), source, gap_score=bad, piece_score=bad)
                payload = snapshot_payload()
                payload['handle']['width'] = bad
                record.snapshot('before_drag', payload)
                record.finish('SECRET_OUTCOME', verify_code=bad,
                              callback_called='SECRET_BOOL', proof_present='SECRET_BOOL')
                raw = (self.output / 'observe-last.json').read_text(encoding='utf-8')
                data = self.read_output()
                self.assertNotIn('SECRET', raw)
                self.assertNotIn('NaN', raw)
                self.assertNotIn('Infinity', raw)
                self.assertNotIn('plan', data)
                self.assertEqual(data['snapshots'], [])
                self.assertEqual(data['outcome'], 'unknown')
                self.assertNotIn('verifyCode', data)
                self.assertEqual(data['callbackCalled'], False)
                self.assertEqual(data['proofPresent'], False)

    def test_invalid_points_scores_and_candidates_are_omitted_safely(self):
        record = self.claim()
        record.record_plan((True, 85), (80, 85), geometry())
        record.record_plan((35, 85), (201, 85), geometry())
        record.record_plan((35, 85), (80, 85), geometry(), gap_score=float('nan'), piece_score=True)
        payload = snapshot_payload()
        payload['candidates'] += [{'is_handle': 'SECRET', 'rect': geometry()['inner']['handle']},
                                  {'is_handle': False, 'rect': {'x': True}}]
        record.snapshot('before_drag', payload)
        record.finish('unknown')
        data = self.read_output()
        self.assertNotIn('gapScore', data['plan'])
        self.assertNotIn('pieceScore', data['plan'])
        self.assertEqual(len(data['snapshots'][0]['candidates']), 1)

    def test_fixed_outcomes_and_strict_verify_codes(self):
        for outcome, code, want_code in [
            ('sdk_rejected', 999999, 999999), ('success', 1, 1),
            ('SECRET', True, None), ('SECRET', 1.0, None),
            ('unknown', 0, None), ('unknown', 1000000, None),
        ]:
            with self.subTest(outcome=outcome, code=code):
                record = self.claim()
                record.finish(outcome, verify_code=code)
                data = self.read_output()
                self.assertEqual(data['outcome'], 'unknown' if outcome == 'SECRET' else outcome)
                self.assertEqual(data.get('verifyCode'), want_code)

    def test_finish_writes_only_once_and_after_finish_calls_are_noops(self):
        record = self.claim()
        record.finish('success')
        original = (self.output / 'observe-last.json').read_bytes()
        record.record_plan((35, 85), (80, 85), geometry())
        record.snapshot('before_drag', snapshot_payload())
        record.finish('sdk_rejected', verify_code=12)
        self.assertEqual((self.output / 'observe-last.json').read_bytes(), original)

    def test_claim_and_write_failures_are_quiet_and_do_not_throw(self):
        self.arm()
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            with mock.patch.object(observation.os, 'rename', side_effect=PermissionError('SECRET_ERROR')):
                self.assertIsNone(observation.claim_observation(runtime_root=self.root, now=1000))
            record = observation.claim_observation(runtime_root=self.root, now=1000)
            self.assertIsNotNone(record)
            with mock.patch.object(observation.os, 'replace', side_effect=PermissionError('SECRET_ERROR')):
                record.finish('unknown')
            record.finish('success')
        self.assertEqual(stdout.getvalue(), '')
        self.assertEqual(stderr.getvalue(), '')
        self.assertEqual(list(self.output.iterdir()), [])

    def test_failed_rename_does_not_remove_an_unowned_claimed_path(self):
        self.arm()
        existing = self.output / ('.observe-next.' + 'a' * 32 + '.claimed')
        existing.write_bytes(b'existing file')
        with mock.patch.object(observation.secrets, 'token_hex', return_value='a' * 32), \
             mock.patch.object(observation.os, 'rename', side_effect=PermissionError):
            self.assertIsNone(observation.claim_observation(runtime_root=self.root, now=1000))
        self.assertTrue(existing.exists(), 'failed claim removed a file it did not own')
        self.assertEqual(existing.read_bytes(), b'existing file')

    def test_output_temp_is_created_private_and_atomic_replace_is_used(self):
        record = self.claim()
        real_open, real_replace = os.open, os.replace
        modes, replacement = [], []
        def capture_open(path, flags, mode=0o777, **kwargs):
            if flags & os.O_CREAT:
                modes.append(mode)
                self.assertTrue(flags & os.O_EXCL)
            return real_open(path, flags, mode, **kwargs)
        def capture_replace(source, destination):
            source = Path(source)
            self.assertEqual(source.parent, self.output)
            self.assertEqual(Path(destination), self.output / 'observe-last.json')
            if os.name != 'nt':
                self.assertEqual(stat.S_IMODE(source.stat().st_mode), 0o600)
            replacement.append((source, destination))
            return real_replace(source, destination)
        with mock.patch.object(observation.os, 'open', side_effect=capture_open), \
             mock.patch.object(observation.os, 'replace', side_effect=capture_replace):
            record.finish('success')
        self.assertEqual(modes, [0o600])
        self.assertEqual(len(replacement), 1)
        self.assertEqual([p.name for p in self.output.iterdir()], ['observe-last.json'])

    def test_import_does_not_load_browser_model_or_network_process_dependencies(self):
        forbidden = {'playwright', 'cv2', 'numpy', 'subprocess', 'socket', '_socket',
                     'requests', 'urllib', 'http', 'ssl', 'browser', 'model'}
        real_import = builtins.__import__
        def guarded_import(name, *args, **kwargs):
            if name.split('.')[0] in forbidden:
                raise AssertionError('forbidden offline import')
            return real_import(name, *args, **kwargs)
        spec = importlib.util.spec_from_file_location(
            observation.__package__ + '._observation_offline_probe', observation.__file__)
        probe = importlib.util.module_from_spec(spec)
        with mock.patch('builtins.__import__', side_effect=guarded_import):
            spec.loader.exec_module(probe)
            self.assertIsNone(probe.claim_observation(runtime_root=self.root, now=1000))
        self.assertFalse(self.root.exists())


if __name__ == '__main__':
    unittest.main()
