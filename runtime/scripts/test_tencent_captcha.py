import hashlib
import gzip
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import urllib.request
import urllib.parse
import zlib
import tencent_captcha as captcha

from login_diagnostics import LoginStageError
from tencent_captcha import (
    API, AttemptGate, CaptchaProof, CaptchaRedirectGuard, ProtocolSolver, Settings,
    asset_url, locate_piece, parse_challenge, parse_jsonp, proof_from_response,
    run_tdc, settings_from_env, solve_pow,
)


def layout():
    return {'sess': 'fixture-session', 'data': {
        'dyn_show_info': {'bg_elem_cfg': {'img_url': '/cap_union_new_getcapbysig?img_index=1'},
                         'sprite_url': '/cap_union_new_getcapbysig?img_index=0',
                         'fg_elem_list': [{'id': 1, 'sprite_pos': [10, 12], 'size_2d': [44, 44],
                                          'init_pos': [8, 35], 'move_cfg': {
                                              'move_factor': [1, 0], 'data_type': ['DynAnswerType_POS']}}]},
        'comm_captcha_cfg': {'tdc_path': '/tdc.js?fixture=1', 'pow_cfg': {}}}}


class ParsingTests(unittest.TestCase):
    def test_json_and_jsonp_but_not_executable_wrappers(self):
        self.assertEqual(parse_jsonp('_aq_abc({"a":1});'), {'a': 1})
        self.assertEqual(parse_jsonp('{"a":1}'), {'a': 1})
        for text in ('[]', 'alert(1);cb({})', '{};bad()', 'cb([])', 'not json'):
            with self.subTest(text=text), self.assertRaises(LoginStageError):
                parse_jsonp(text)

    def test_asset_allowlist_and_no_credentials_or_fragments(self):
        self.assertEqual(asset_url('/tdc.js?fixture=1'), API + '/tdc.js?fixture=1')
        for url in ('', None, 'http://turing.captcha.qcloud.com/a', 'https://evil.invalid/a',
                    '//evil.invalid/a', 'https://user@turing.captcha.qcloud.com/a',
                    'https://turing.captcha.qcloud.com:444/a', 'https://turing.captcha.qcloud.com/a#x'):
            with self.subTest(url=url), self.assertRaises(LoginStageError):
                asset_url(url)

    def test_redirect_is_rejected_before_follow(self):
        request = urllib.request.Request(API + '/tdc.js')
        request._xddq_captcha_request = True
        with self.assertRaises(LoginStageError):
            CaptchaRedirectGuard().redirect_request(request, None, 302, '', {}, 'https://evil.invalid/collect')
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        opener.add_handler(CaptchaRedirectGuard())
        with self.assertRaises(LoginStageError):
            opener.error('http', request, io.BytesIO(b''), 302, 'Found', {'location': 'https://evil.invalid/collect'})
        # Channel redirects are not accidentally forced onto the captcha allowlist.
        request = urllib.request.Request('https://mysdk.37.com/index.php')
        result = CaptchaRedirectGuard().redirect_request(request, None, 302, '', {}, 'https://h5.37.com/')
        self.assertIsNone(result)  # urllib's default handler owns ordinary redirects.

    def test_only_supported_dynamic_slide_shape_is_accepted(self):
        result = parse_challenge(layout())
        self.assertEqual((result.piece_id, result.initial_pos, result.size), (1, (8, 35), (44, 44)))
        for mutate in (
            lambda x: x.update(sess=''),
            lambda x: x['data']['dyn_show_info'].update(fg_elem_list=None),
            lambda x: x['data']['dyn_show_info'].update(sprite_url='https://evil.invalid/a'),
            lambda x: x['data']['dyn_show_info']['fg_elem_list'][0]['move_cfg'].update(move_factor=[0, 1]),
            lambda x: x['data']['dyn_show_info']['fg_elem_list'][0].update(size_2d=[0, 40]),
        ):
            value = layout(); mutate(value)
            with self.assertRaises(LoginStageError):
                parse_challenge(value)

    def test_track_limit_is_parsed_without_evaluation(self):
        value = layout()
        value['data']['dyn_show_info']['fg_elem_list'][0]['move_cfg']['track_limit'] = 'x>=50&&x<=552'
        self.assertEqual(parse_challenge(value).track_bounds, (50, 552))
        value['data']['dyn_show_info']['fg_elem_list'][0]['move_cfg']['track_limit'] = 'x>=0;process.exit()'
        with self.assertRaises(LoginStageError): parse_challenge(value)


class ProofTests(unittest.TestCase):
    def test_normal_success_accepts_string_or_integer_zero(self):
        for code in ('0', 0):
            proof = proof_from_response({'errorCode': code, 'ticket': 'fixture-ticket', 'randstr': '@fixture'}, '123456', 'attempt')
            self.assertNotIn('fixture-ticket', repr(proof))
            self.assertEqual(proof.consume('attempt', '123456')['img_ticket'], 'fixture-ticket')

    def test_empty_fallback_missing_code_and_boolean_are_not_success(self):
        for value in (
            {'errorCode': '0', 'ticket': 'trerror_fixture', 'randstr': 'fixture'},
            {'errorCode': '0', 'ticket': 'fixture-ticket', 'randstr': ''},
            {'errorCode': False, 'ticket': 'fixture-ticket', 'randstr': 'fixture'},
            {'ticket': 'fixture-ticket', 'randstr': 'fixture'},
        ):
            with self.assertRaises(LoginStageError):
                proof_from_response(value, '123456', 'attempt')

    def test_attempt_appid_expiry_and_single_use(self):
        for attempt, appid, now in [('other', '123456', 101), ('a', '654321', 101),
                                    ('a', '123456', 340), ('a', '123456', 99)]:
            proof = CaptchaProof('123456', 'fixture-ticket', 'fixture', 'a', created=100)
            with self.assertRaises(LoginStageError):
                proof.consume(attempt, appid, now=now)
        proof = CaptchaProof('123456', 'fixture-ticket', 'fixture', 'a', created=100)
        proof.consume('a', '123456', now=101)
        with self.assertRaises(LoginStageError):
            proof.consume('a', '123456', now=102)

    def test_provider_rejection_does_not_echo_raw_material(self):
        for code, status in [('12', 'rejected'), ('9', 'rejected')]:
            with self.assertRaises(LoginStageError) as exc:
                proof_from_response({'errorCode': code, 'ticket': 'PRIVATE', 'randstr': 'PRIVATE',
                                     'errMessage': 'token=PRIVATE'}, '123456', 'attempt')
            self.assertEqual(exc.exception.status, status)
            self.assertNotIn('PRIVATE', str(exc.exception))
        with self.assertRaises(LoginStageError) as exc:
            proof_from_response({'errorCode': '12', 'errMessage': '操作频繁，请稍后再试'}, '123456', 'attempt')
        self.assertEqual(exc.exception.status, 'risk_control')


class LocalGateTests(unittest.TestCase):
    def test_reservation_and_cooldown_persist_without_identities(self):
        with tempfile.TemporaryDirectory() as tmp:
            clock = [1000.0]
            gate = AttemptGate(Path(tmp), lambda: clock[0])
            with gate.reserve(Settings()):
                pass
            with self.assertRaises(LoginStageError) as exc:
                with gate.reserve(Settings()):
                    self.fail('must not reserve twice')
            self.assertEqual(exc.exception.status, 'captcha_required')
            state = json.loads((Path(tmp) / 'gate.json').read_text())
            self.assertEqual(set(state), {'version', 'nextAllowedAt'})
            clock[0] = 1061
            with self.assertRaises(LoginStageError):
                with gate.reserve(Settings()):
                    raise LoginStageError('captcha', 'risk_control', 12)
            self.assertEqual(json.loads((Path(tmp) / 'gate.json').read_text())['nextAllowedAt'], 2261)

    def test_busy_and_corrupt_state_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            gate = AttemptGate(Path(tmp))
            with gate.reserve(Settings()):
                with self.assertRaises(LoginStageError):
                    with gate.reserve(Settings()):
                        self.fail('nested gate')
            (Path(tmp) / 'gate.json').write_text('[]')
            with self.assertRaises(LoginStageError) as exc:
                with gate.reserve(Settings()):
                    self.fail('corrupt state')
            self.assertEqual(exc.exception.status, 'storage_error')


class AlgorithmTests(unittest.TestCase):
    def test_pow_is_bounded_and_uses_real_computation(self):
        result = solve_pow({'prefix': 'fixture:', 'md5': hashlib.md5(b'fixture:10').hexdigest()}, max_iterations=11)
        self.assertEqual(result['pow_answer'], 'fixture:10')
        self.assertGreaterEqual(int(result['pow_calc_time']), 0)
        self.assertEqual(solve_pow({}), {})
        with self.assertRaises(LoginStageError):
            solve_pow({'prefix': 'fixture:', 'md5': hashlib.md5(b'fixture:10').hexdigest()}, max_iterations=5)
        with self.assertRaises(LoginStageError):
            solve_pow({'prefix': 'fixture:', 'md5': 'bad'})

    @staticmethod
    def images(duplicate=False):
        import numpy as np
        from PIL import Image
        random = np.random.default_rng(12)
        original = random.integers(30, 230, size=(120, 260, 3), dtype=np.uint8)
        patch_image = original[35:79, 173:217].copy()
        sprite = np.zeros((70, 70, 4), dtype=np.uint8)
        sprite[12:56, 10:54, :3] = patch_image
        sprite[12:56, 10:54, 3] = 255
        bg = original.copy()
        bg[35:79, 173:217] = (patch_image * 0.65).astype(np.uint8)
        if duplicate:
            bg[35:79, 80:124] = bg[35:79, 173:217]
        out = []
        for array in (bg, sprite):
            buf = io.BytesIO(); Image.fromarray(array).save(buf, format='PNG'); out.append(buf.getvalue())
        return out

    def test_image_location_on_synthetic_fixture(self):
        bg, sprite = self.images()
        self.assertEqual(locate_piece(bg, sprite, parse_challenge(layout())), (173, 35))

    def test_ambiguous_and_invalid_images_are_not_submitted(self):
        bg, sprite = self.images(duplicate=True)
        with self.assertRaises(LoginStageError):
            locate_piece(bg, sprite, parse_challenge(layout()))
        with self.assertRaises(LoginStageError):
            locate_piece(b'not an image', b'not an image', parse_challenge(layout()))

    def test_v2_keeps_v1_success_and_does_not_run_fallback(self):
        bg, sprite = self.images()
        with patch('tencent_captcha._scan_slide', wraps=captcha._scan_slide) as scan:
            self.assertEqual(captcha.locate_piece_v2(bg, sprite, parse_challenge(layout())), (173, 35))
            self.assertEqual(scan.call_count, 1)
        self.assertIs(ProtocolSolver(Settings()).image_solver, captcha.locate_piece_v2)

    def test_v2_requires_both_scores_margins_and_x_agreement(self):
        bg, sprite = self.images()
        cases = [
            ((.746, .564, 173, 36), (.637, .414, 173, 33), True),
            ((.67, .40, 173, 35), (.64, .40, 173, 35), False),
            ((.74, .67, 173, 35), (.64, .40, 173, 35), False),
            ((.74, .50, 173, 35), (.54, .30, 173, 35), False),
            ((.74, .50, 173, 35), (.64, .55, 173, 35), False),
            ((.74, .50, 173, 35), (.64, .40, 178, 35), False),
            ((float('nan'), .50, 173, 35), (.64, .40, 173, 35), False),
        ]
        for gray, gradient, accepted in cases:
            with self.subTest(gray=gray, gradient=gradient), \
                 patch('tencent_captcha.locate_piece', side_effect=captcha.ImageConfidenceError()), \
                 patch('tencent_captcha._scan_slide', side_effect=[gray, gradient]):
                if accepted:
                    # Scanning Y is alignment tolerance; the answer keeps initial Y.
                    self.assertEqual(captcha.locate_piece_v2(bg, sprite, parse_challenge(layout())), (173, 35))
                else:
                    with self.assertRaises(LoginStageError):
                        captcha.locate_piece_v2(bg, sprite, parse_challenge(layout()))

    def test_v2_does_not_retry_bad_images_ambiguous_texture_or_dependency_failures(self):
        for blobs in (self.images(duplicate=True), [b'bad image', b'bad image']):
            with patch('tencent_captcha._scan_slide', wraps=captcha._scan_slide) as scan, \
                 self.assertRaises(LoginStageError):
                captcha.locate_piece_v2(*blobs, parse_challenge(layout()))
            self.assertLessEqual(scan.call_count, 1)
        with patch('tencent_captcha.locate_piece', side_effect=LoginStageError('captcha', 'failed')), \
             self.assertRaises(LoginStageError):
            captcha.locate_piece_v2(b'bad', b'bad', parse_challenge(layout()))

    def test_v2_does_not_accept_match_outside_track_bounds(self):
        bg, sprite = self.images()
        value = layout()
        value['data']['dyn_show_info']['fg_elem_list'][0]['move_cfg']['track_limit'] = 'x>=10&&x<=120'
        with self.assertRaises(LoginStageError):
            captcha.locate_piece_v2(bg, sprite, parse_challenge(value))


class FakeResponse:
    def __init__(self, data, url, headers=None):
        self.data, self.url, self.status = data, url, 200
        self.headers = headers or {}
    def __enter__(self): return self
    def __exit__(self, *_args): pass
    def read(self, limit): return self.data[:limit]
    def geturl(self): return self.url


class FakeOpener:
    def __init__(self, verdict): self.requests, self.verdict = [], verdict
    def open(self, request, timeout):
        self.requests.append(request)
        path = urllib.parse.urlsplit(request.full_url).path
        if path == '/TCaptcha.js': data = b'var frame="/tcaptcha-frame.fixture123.js"'
        elif path == '/cap_union_prehandle': data = json.dumps(layout()).encode()
        elif path == '/cap_union_new_verify': data = json.dumps(self.verdict).encode()
        elif path == '/tdc.js': data = b'fixture source, never executed'
        else: data = b'fixture image, handled by fake solver'
        return FakeResponse(data, request.full_url)


class ProtocolFlowTests(unittest.TestCase):
    def test_v2_fallback_uses_same_images_one_challenge_and_one_verify_without_resetting_gate(self):
        background, sprite = AlgorithmTests.images()
        class ImageOpener(FakeOpener):
            def open(self, request, timeout):
                response = super().open(request, timeout)
                if '/cap_union_new_getcapbysig?' in request.full_url:
                    response.data = background if 'img_index=1' in request.full_url else sprite
                return response
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            opener = ImageOpener({'errorCode': '0', 'ticket': 'fixture-ticket', 'randstr': 'fixture'})
            solver = ProtocolSolver(Settings(), opener=opener, gate=AttemptGate(directory, lambda: 1000),
                                    tdc_runner=lambda *_a, **_kw: {'collect': 'fixture-collection', 'eks': 'fixture-key'})
            with patch('tencent_captcha.locate_piece', side_effect=captcha.ImageConfidenceError()), \
                 patch('tencent_captcha._scan_slide', side_effect=[(.746, .564, 173, 36), (.637, .414, 173, 33)]):
                self.assertIsInstance(solver.solve('fixture-attempt', {}), CaptchaProof)
            paths = [urllib.parse.urlsplit(x.full_url).path for x in opener.requests]
            self.assertEqual(paths.count('/cap_union_prehandle'), 1)
            self.assertEqual(paths.count('/cap_union_new_verify'), 1)
            self.assertFalse(any('getsig' in x for x in paths))
            self.assertEqual(json.loads((directory / 'gate.json').read_text())['nextAllowedAt'], 1060)

    def fetch(self, data, headers=None, limit=2048):
        opener = type('FixtureOpener', (), {
            'open': lambda *_args, **_kwargs: FakeResponse(data, API + '/tdc.js', headers),
        })()
        return ProtocolSolver(Settings(), opener=opener).request(API + '/tdc.js', user_agent='fixture', limit=limit)

    def test_http_decodes_gzip_magic_and_both_deflate_formats(self):
        data = b'fixture script; ' * 10
        raw = zlib.compressobj(wbits=-zlib.MAX_WBITS)
        raw_data = raw.compress(data) + raw.flush()
        for blob, headers in (
            (data, {}), (gzip.compress(data), {'Content-Encoding': 'gzip'}),
            (gzip.compress(data), {}), (gzip.compress(data), {'Content-Encoding': 'x-gzip'}),
            (zlib.compress(data), {'Content-Encoding': 'deflate'}),
            (raw_data, {'Content-Encoding': 'deflate'}),
        ):
            with self.subTest(headers=headers):
                self.assertEqual(self.fetch(blob, headers), data)

    def test_http_rejects_bad_truncated_trailing_or_unsupported_encoding(self):
        for blob, headers in (
            (b'bad gzip', {'Content-Encoding': 'gzip'}),
            (gzip.compress(b'fixture')[:-5], {'Content-Encoding': 'gzip'}),
            (zlib.compress(b'fixture')[:-2], {'Content-Encoding': 'deflate'}),
            (b'bad deflate', {'Content-Encoding': 'deflate'}),
            (gzip.compress(b'fixture') + b'trailing', {'Content-Encoding': 'gzip'}),
            (b'fixture', {'Content-Encoding': 'br'}),
        ):
            with self.subTest(headers=headers), self.assertRaises(LoginStageError) as ctx:
                self.fetch(blob, headers)
            self.assertEqual(ctx.exception.status, 'invalid_response')
            self.assertEqual(ctx.exception.substage, 'asset_fetch')

    def test_http_bounds_both_wire_size_and_decompression_before_allocation(self):
        for blob, headers in ((b'x' * 2049, {}), (gzip.compress(b'A' * 1_000_000), {'Content-Encoding': 'gzip'})):
            with patch('gzip.decompress', side_effect=AssertionError('unbounded decompression')), \
                 patch('zlib.decompress', side_effect=AssertionError('unbounded decompression')), \
                 self.assertRaises(LoginStageError) as ctx:
                self.fetch(blob, headers)
            self.assertEqual(ctx.exception.status, 'invalid_response')

    def test_substages_cover_unexpected_decode_image_and_tdc_errors_without_raw_text(self):
        cases = ('challenge_init', 'image_locate', 'tdc_execute')
        for substage in cases:
            with self.subTest(substage=substage), tempfile.TemporaryDirectory() as tmp:
                opener = FakeOpener({})
                solver = self.solver(opener, Path(tmp))
                if substage == 'challenge_init':
                    def broken(*_args, **_kwargs):
                        raise UnicodeError('PRIVATE')
                    solver.request = broken
                else:
                    def broken(*_args, **_kwargs):
                        raise RuntimeError('PRIVATE')
                    if substage == 'image_locate': solver.image_solver = broken
                    else: solver.tdc_runner = broken
                with self.assertRaises(LoginStageError) as ctx:
                    solver.solve('fixture-attempt', {})
                self.assertEqual(ctx.exception.substage, substage)
                self.assertNotIn('PRIVATE', str(ctx.exception))
                self.assertFalse(any('/cap_union_new_verify' in req.full_url for req in opener.requests))

    def test_out_of_tree_node_paths_are_explicit_and_not_exported_to_child(self):
        from tencent_captcha import _node_command
        with patch('tencent_captcha.shutil.which', return_value='/fixture/node'), \
             patch.dict('os.environ', {'XDDQ_CAPTCHA_ROOT': str(Path('/fixture/repo').resolve()),
                                      'XDDQ_CAPTCHA_RUNNER': str(Path('/fixture/runner.cjs').resolve())}):
            command, env, cwd = _node_command('node')
            self.assertEqual(cwd, Path('/fixture/runner.cjs').resolve().parent)
            self.assertIn(f'--allow-fs-read={Path("/fixture/repo").resolve() / "node_modules"}', command)
            self.assertEqual(command[-1], str(Path('/fixture/runner.cjs').resolve()))
            self.assertNotIn('XDDQ_CAPTCHA_ROOT', env)
            self.assertNotIn('XDDQ_CAPTCHA_RUNNER', env)
            self.assertEqual(env['NODE_PATH'], str(Path('/fixture/repo').resolve()/'node_modules'))

    def test_persistent_runner_uses_current_release_dependencies_without_game_requests(self):
        from tencent_captcha import _node_command
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);script=root/'runtime'/'scripts'/'tencent_captcha.py'
            current=root/'current';current.mkdir();(current/'package.json').write_text('{}')
            with patch('tencent_captcha.__file__',str(script)), \
                 patch('tencent_captcha.shutil.which',return_value='/fixture/node'), \
                 patch.dict('os.environ',{},clear=True):
                command,env,_cwd=_node_command('node')
            self.assertEqual(env['NODE_PATH'],str(current.resolve()/'node_modules'))
            self.assertIn(f'--allow-fs-read={current.resolve()/"node_modules"}',command)

    def solver(self, opener, directory):
        return ProtocolSolver(Settings(), opener=opener, gate=AttemptGate(directory),
                              image_solver=lambda *_args: (173, 35),
                              tdc_runner=lambda *_args, **_kw: {'collect': 'fixture-collection', 'eks': 'fixture-key',
                                                                'tlg': '999999', 'tkid': 'fixture-tkid'})

    def test_one_prehandle_and_verify_without_browser_or_live_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            opener = FakeOpener({'errorCode': '0', 'ticket': 'fixture-ticket', 'randstr': '@fixture'})
            proof = self.solver(opener, Path(tmp)).solve('attempt', {})
            self.assertIsInstance(proof, CaptchaProof)
            paths = [urllib.parse.urlsplit(x.full_url).path for x in opener.requests]
            self.assertEqual(paths.count('/cap_union_prehandle'), 1)
            self.assertEqual(paths.count('/cap_union_new_verify'), 1)
            body = urllib.parse.parse_qs(opener.requests[-1].data.decode())
            self.assertEqual(body['tlg'], [str(len('fixture-collection'))])
            self.assertEqual(body['tkid'], ['fixture-tkid'])

    def test_rejection_never_refreshes_or_submits_again(self):
        with tempfile.TemporaryDirectory() as tmp:
            opener = FakeOpener({'errorCode': '12', 'ticket': '', 'randstr': ''})
            solver = self.solver(opener, Path(tmp))
            with self.assertRaises(LoginStageError): solver.solve('attempt', {})
            count = len(opener.requests)
            with self.assertRaises(LoginStageError): solver.solve('another', {})
            self.assertEqual(len(opener.requests), count)
            self.assertFalse(any('/cap_union_new_getsig' in x.full_url for x in opener.requests))

    def test_cancelled_before_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            opener = FakeOpener({})
            with self.assertRaises(LoginStageError):
                self.solver(opener, Path(tmp)).solve('attempt', {}, cancelled=lambda: True)
            self.assertEqual(opener.requests, [])

    def test_runtime_preflight_failure_does_not_fetch_challenge(self):
        with tempfile.TemporaryDirectory() as tmp:
            opener = FakeOpener({})
            solver = ProtocolSolver(Settings(), opener=opener, gate=AttemptGate(Path(tmp)))
            with patch('tencent_captcha.check_tdc_runtime', side_effect=LoginStageError('captcha', 'failed')), \
                 self.assertRaises(LoginStageError):
                solver.solve('attempt', {})
            self.assertEqual(opener.requests, [])

    def test_off_is_default_and_unknown_mode_is_rejected(self):
        self.assertIsNone(settings_from_env({}))
        self.assertIsNotNone(settings_from_env({'XDDQ_CAPTCHA_MODE': 'protocol'}))
        with self.assertRaises(LoginStageError): settings_from_env({'XDDQ_CAPTCHA_MODE': 'browser'})

    def test_tdc_child_environment_is_scrubbed_and_output_validated(self):
        payload = {'ok': True, 'collect': 'fixture-collection', 'eks': 'fixture-key', 'tkid': 'fixture-tkid'}
        result = subprocess.CompletedProcess([], 0, json.dumps(payload).encode(), b'')
        with patch('tencent_captcha.shutil.which', return_value='/fixture/node'), \
             patch('tencent_captcha.subprocess.run', return_value=result) as run, \
             patch.dict('os.environ', {'SECRET_TOKEN': 'PRIVATE', 'NODE_OPTIONS': 'PRIVATE'}):
            out = run_tdc('fixture', iframe_url=API + '/template/drag_ele.html', user_agent='fixture',
                          context={}, target=(100, 35), initial=(8, 35))
            self.assertEqual(out['tlg'], str(len('fixture-collection')))
            self.assertNotIn('SECRET_TOKEN', run.call_args.kwargs['env'])
            self.assertNotIn('NODE_OPTIONS', run.call_args.kwargs['env'])
            self.assertIn('--permission', run.call_args.args[0])
        result.stdout = b'{"ok":false,"error":"PRIVATE"}'
        with patch('tencent_captcha.shutil.which', return_value='/fixture/node'), \
             patch('tencent_captcha.subprocess.run', return_value=result), self.assertRaises(LoginStageError) as exc:
            run_tdc('fixture', iframe_url=API + '/template/drag_ele.html', user_agent='fixture',
                    context={}, target=(100, 35), initial=(8, 35))
        self.assertNotIn('PRIVATE', str(exc.exception))


if __name__ == '__main__': unittest.main()
