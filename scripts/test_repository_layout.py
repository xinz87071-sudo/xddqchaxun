import pathlib
import unittest

from private_accounts_workbook import DEFAULT_REGIONS_FILE
from refresh_login_material_from_credentials import REGIONS_FILE


ROOT = pathlib.Path(__file__).resolve().parents[1]


class RepositoryLayoutTests(unittest.TestCase):
    def test_python_defaults_use_repository_region_config(self):
        expected = ROOT / 'config' / 'regions.json'
        self.assertEqual(DEFAULT_REGIONS_FILE, expected)
        self.assertEqual(REGIONS_FILE, expected)
        self.assertTrue(expected.exists())

    def test_vite_defaults_use_repository_root(self):
        vite_config = (ROOT / 'web' / 'vite.config.ts').read_text(encoding='utf-8')
        self.assertNotIn('D:\\桌面\\xddq妖盟网页', vite_config)
        self.assertIn('XDDQ_PROJECT_ROOT', vite_config)


if __name__ == '__main__':
    unittest.main()
