import ast
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import build_script_registry
from build_script_registry import build_registry


class LoginArchitectureTests(unittest.TestCase):
    def test_registry_excludes_local_ignored_debug_scripts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            scripts = root/'runtime'/'scripts'
            scripts.mkdir(parents=True)
            (root/'server').mkdir()
            (root/'server'/'entry.ts').write_text("const script = 'entry.py'", encoding='utf-8')
            for name in ('entry.py', 'debug_fixture.py', 'fixture_debug.py',
                         'probe_fixture.py', 'render_index.py', 'probe_union_list_target.py'):
                (scripts/name).write_text('def main(): pass\n', encoding='utf-8')
            with patch.object(build_script_registry, '__file__', str(scripts/'build_script_registry.py')):
                registry = build_registry()
            self.assertEqual(set(registry['scripts']), {'entry.py', 'probe_union_list_target.py'})

    def test_all_credential_tasks_keep_automatic_default_and_manual_handler_is_explicit(self):
        registry = build_registry()
        self.assertEqual(registry['migrationExceptions'], {})
        def reachable(start):
            seen, todo = set(), [start]
            while todo:
                name = todo.pop()
                if name in seen:
                    continue
                seen.add(name)
                todo.extend(registry['scripts'][name]['dependencies'])
            return seen
        for entry in ('login_gateway.py', 'refresh_login_material_from_credentials.py',
                      'login_and_collect_cross_region.py', 'daily_update_cross_regions.py',
                      'collect_full_union_pool.py', 'collect_full_member_pool.py',
                      'collect_jiuyou_admin_groups.py', 'collect_jiuyou_all_groups.py',
                      'collect_guixu_admin.py', 'collect_guild_overview.py',
                      'collect_rating_account.py', 'collect_manual_rating_account.py',
                      'collect_manual_rating_backfill.py'):
            with self.subTest(entry=entry):
                graph = reachable(entry)
                self.assertTrue({'channel_login.py', 'automatic_captcha.py', 'auto_captcha_process.py',
                                 'auto_captcha_worker.py', 'auto_captcha/browser.py',
                                 'auto_captcha/model.py'} <= graph, sorted(graph))
                self.assertNotIn('tencent_captcha.py', graph)
        channel = (Path(__file__).resolve().parent/'channel_login.py').read_text(encoding='utf-8')
        self.assertNotIn('ProtocolSolver', channel)
        self.assertIn("manual_requested = captcha_handler is None and os.environ.get('XDDQ_CAPTCHA_MODE') == 'manual'", channel)
        self.assertIn('automatic = selected_handler is None and not manual_requested', channel)
        tree = ast.parse(channel)
        manual_calls = [node for node in ast.walk(tree) if isinstance(node, ast.Call)
                        and isinstance(node.func, ast.Attribute) and node.func.attr == 'handler_from_env'
                        and isinstance(node.func.value, ast.Name) and node.func.value.id == 'manual_captcha']
        self.assertEqual(len(manual_calls), 1)
        self.assertTrue(any(isinstance(node, ast.If) and isinstance(node.test, ast.Name)
                            and node.test.id == 'manual_requested' and manual_calls[0] in list(ast.walk(node))
                            for node in ast.walk(tree)))
        self.assertNotIn('settings_from_env', channel)

    def test_script_registry_is_current_and_all_server_references_exist(self):
        root = Path(__file__).resolve().parent
        self.assertEqual(json.loads((root/'script_registry.json').read_text(encoding='utf-8')), build_registry(),
                         'Update the registry after reviewing new script entry points/dependencies')

    def test_no_new_direct_authentication_implementation_outside_boundaries(self):
        allowed = {'channel_login.py', 'refresh_login_material_from_credentials.py', 'login_gateway.py',
                   'game_session.py', 'capture_mumu_login_material.py'}
        for path in Path(__file__).resolve().parent.glob('*.py'):
            if path.name.startswith('test_') or path.name in allowed: continue
            tree = ast.parse(path.read_text(encoding='utf-8-sig'))
            forbidden = {'channel_login', 'post_channel_login', 'post_player_login', '_refresh_account_login_material_impl'}
            direct_aliases = {alias.asname or alias.name
                for node in ast.walk(tree) if isinstance(node, ast.ImportFrom)
                for alias in node.names if alias.name in forbidden}
            for node in ast.walk(tree):
                if isinstance(node, ast.Call):
                    target = node.func.attr if isinstance(node.func, ast.Attribute) else node.func.id if isinstance(node.func, ast.Name) else ''
                    self.assertNotIn(target, forbidden | direct_aliases,
                                     f'{path.name}:{node.lineno} bypasses login_gateway')

    def test_legacy_pool_and_mumu_facades_delegate_and_guixu_does_not_monkeypatch(self):
        root = Path(__file__).resolve().parent
        for name, fn, target in [('refresh_login_material_from_credentials.py', 'refresh_account_login_material', 'run_pool_refresh'),
                                 ('capture_mumu_login_material.py', 'capture', 'capture_current')]:
            tree = ast.parse((root/name).read_text(encoding='utf-8'))
            facade = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == fn][-1]
            self.assertTrue(any(isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == target for n in ast.walk(facade)))
        tree = ast.parse((root/'direct_guixu_ws.py').read_text(encoding='utf-8'))
        self.assertFalse(any(isinstance(n, ast.Attribute) and n.attr == 'candidate_server_ids'
                             and isinstance(n.ctx, ast.Store) for n in ast.walk(tree)))


if __name__ == '__main__': unittest.main()
