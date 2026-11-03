import unittest
from planner_test_support import planner_fixture


class PlannerFixtureTests(unittest.TestCase):
    def test_fixture_is_disposable_and_not_real_runtime(self):
        with planner_fixture() as fixture:
            root = fixture.db_path.parent
            self.assertTrue(fixture.db_path.is_file())
            self.assertEqual(fixture.scope['catalogVersion'], 'synthetic-catalog-v1')
            self.assertNotIn('问鼎台5199', str(root))
        self.assertFalse(root.exists())
