import hashlib
import json
import pathlib
import re
import tempfile
import unittest

from device_profiles import (
    ensure_device_profile,
    generate_virtual_sdk_profile,
    load_device_profiles,
)


class DeviceProfilesTests(unittest.TestCase):
    def test_virtual_sdk_profile_is_stable_and_37sdk_shaped(self):
        template = {
            'package_version': '3.9.00',
            'package_version_code': '10492',
            'sdk_version': '4.9.16',
            'phone_model': 'SM-A156E',
        }

        first = generate_virtual_sdk_profile('sdk-cross-408', seed='cross-408:acct-a', template=template)
        second = generate_virtual_sdk_profile('sdk-cross-408', seed='cross-408:acct-a', template=template)
        other = generate_virtual_sdk_profile('sdk-cross-409', seed='cross-409:acct-b', template=template)

        self.assertEqual(first, second)
        self.assertNotEqual(first['client_id'], other['client_id'])
        self.assertRegex(first['client_id'], r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
        self.assertTrue(first['device_code'].startswith('GUID'))
        self.assertRegex(first['android_id'], r'^[0-9a-f]{16}$')
        self.assertEqual(first['ue_androidid'], first['android_id'])
        self.assertEqual(first['androidid_md5'], hashlib.md5(first['android_id'].encode()).hexdigest())
        self.assertRegex(first['activation_time'], r'^\d{10}$')
        self.assertEqual(first['customUserId'], first['client_id'])
        self.assertEqual(first['gxid'], first['device_code'])
        self.assertEqual(first['first_launch_time'], first['activation_time'])
        self.assertEqual(first['package_version'], '3.9.00')
        self.assertEqual(first['phone_model'], 'SM-A156E')

    def test_ensure_device_profile_persists_existing_profile_without_regenerating(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'device_profiles.private.json'

            created = ensure_device_profile(path, 'sdk-cross-408', seed='cross-408:acct-a')
            loaded_after_create = load_device_profiles(path)
            reused = ensure_device_profile(path, 'sdk-cross-408', seed='different-seed')
            loaded_after_reuse = json.loads(path.read_text(encoding='utf-8'))

            self.assertEqual(created, reused)
            self.assertIn('sdk-cross-408', loaded_after_create)
            self.assertEqual(loaded_after_create, load_device_profiles(path))
            self.assertEqual(loaded_after_reuse['version'], 1)
            self.assertEqual(loaded_after_reuse['profiles']['sdk-cross-408']['client_id'], created['client_id'])


if __name__ == '__main__':
    unittest.main()
