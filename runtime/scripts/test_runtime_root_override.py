import importlib
import json
import os
import pathlib
import tempfile
import unittest


class RuntimeRootOverrideTests(unittest.TestCase):
    def test_refresh_defaults_use_persistent_runtime_root(self):
        """Prevent refresh progress and login JSON from targeting a release directory."""
        scripts_dir = pathlib.Path(__file__).resolve().parent
        original_path = list(os.sys.path)
        original_runtime_root = os.environ.get('XDDQ_RUNTIME_ROOT')
        os.sys.path.insert(0, str(scripts_dir))

        try:
            with tempfile.TemporaryDirectory() as temp_dir:
                runtime_root = pathlib.Path(temp_dir) / 'persistent-runtime'
                secrets_dir = runtime_root / 'secrets'
                secrets_dir.mkdir(parents=True)
                (secrets_dir / 'cross_accounts.local.json').write_text(
                    json.dumps([{'id': 'cross-runtime-root', 'regionId': 408}]),
                    encoding='utf-8',
                )
                (secrets_dir / 'channel_sdk_context.local.json').write_text(
                    json.dumps({'client_id': 'runtime-root-client'}),
                    encoding='utf-8',
                )

                os.environ['XDDQ_RUNTIME_ROOT'] = str(runtime_root)
                import channel_login
                import device_profiles
                import game_session
                import refresh_login_material_from_credentials as refresh

                channel_login = importlib.reload(channel_login)
                device_profiles = importlib.reload(device_profiles)
                game_session = importlib.reload(game_session)
                refresh = importlib.reload(refresh)

                self.assertEqual(refresh.read_accounts(), [{'id': 'cross-runtime-root', 'regionId': 408}])
                self.assertEqual(
                    channel_login.load_sdk_context(allow_mumu=False)['client_id'],
                    'runtime-root-client',
                )
                self.assertEqual(refresh.JOBS_DIR, runtime_root / 'outputs' / 'collection_jobs')
                self.assertEqual(game_session.DEFAULT_OUTPUT_DIR, runtime_root / 'secrets' / 'login_materials')
                self.assertEqual(device_profiles.DEFAULT_DEVICE_PROFILES_PATH, runtime_root / 'secrets' / 'device_profiles.private.json')
        finally:
            if original_runtime_root is None:
                os.environ.pop('XDDQ_RUNTIME_ROOT', None)
            else:
                os.environ['XDDQ_RUNTIME_ROOT'] = original_runtime_root
            os.sys.path[:] = original_path


if __name__ == '__main__':
    unittest.main()
