import json
import os
import pathlib
import tempfile
import unittest
from unittest.mock import patch

from jiuyou_existing_login_json import (
    ExistingLoginMaterialError,
    MAX_LOGIN_JSON_BYTES,
    resolve_existing_login_material,
    validate_login_material,
)


PLAYER_ID = 3111907704
SERVER_ID = 311190


def _parsed(*, player_id=PLAYER_ID, token="fixture-token", ws_address="wss://fixture.invalid/ws",
            ret=0, **extra):
    return {
        "ret": ret,
        "playerId": player_id,
        "token": token,
        "wsAddress": ws_address,
        **extra,
    }


def _artifact(*results, server_id=SERVER_ID, region_id=999):
    return {
        "capturedAt": "2026-10-09T00:00:00Z",
        "source": "offline-test",
        "regionId": region_id,
        "serverId": server_id,
        "results": list(results),
    }


class ExistingLoginMaterialTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.temp.name)
        self.secrets = self.root / "secrets"
        self.login_materials = self.secrets / "login_materials"
        self.login_materials.mkdir(parents=True)
        self.accounts_file = self.secrets / "cross_accounts.local.json"
        self.account = {
            "id": "cross-408-fixture",
            "regionId": 408,
            "serverId": SERVER_ID,
            "playerId": PLAYER_ID,
            "tokenStatus": "error",
            "loginMaterialPath": "login_materials/current.secrets.json",
        }

    def tearDown(self):
        self.temp.cleanup()

    def _write_material(self, value, name="current.secrets.json"):
        path = self.login_materials / name
        path.write_text(json.dumps(value), encoding="utf-8")
        return path

    def _write_accounts(self, *rows):
        self.accounts_file.write_text(json.dumps(list(rows)), encoding="utf-8")

    def _valid_artifact(self, **parsed_fields):
        return _artifact({"parsed": _parsed(**parsed_fields)})

    def test_complete_fixture_resolves_path_and_error_or_expired_status_is_not_a_block(self):
        expected = self._write_material(self._valid_artifact())
        for status in ("error", "expired"):
            with self.subTest(status=status):
                self._write_accounts({**self.account, "tokenStatus": status})
                actual = resolve_existing_login_material(
                    self.account["id"], accounts_file=self.accounts_file,
                )
                self.assertEqual(actual, expected.resolve())

    def test_first_usable_wrong_player_is_selected_and_later_match_is_not_fallback(self):
        first = {"parsed": _parsed(player_id=3111901234)}
        second = {"parsed": _parsed(player_id=PLAYER_ID)}
        path = self._write_material(_artifact(first, second))

        with self.assertRaises(ExistingLoginMaterialError) as caught:
            validate_login_material(path, self.account, secrets_root=self.secrets)

        self.assertEqual(caught.exception.reason_code, "login_material_account_mismatch")

    def test_runtime_player_id_must_match_selected_player(self):
        path = self._write_material(self._valid_artifact(player_id=3111901234))

        with self.assertRaises(ExistingLoginMaterialError) as caught:
            validate_login_material(path, self.account, secrets_root=self.secrets)

        self.assertEqual(caught.exception.reason_code, "login_material_account_mismatch")

    def test_runtime_and_artifact_server_binding_and_range_are_checked(self):
        wrong_server = self._write_material(self._valid_artifact(), "wrong-server.secrets.json")
        with self.assertRaises(ExistingLoginMaterialError) as caught:
            validate_login_material(
                wrong_server,
                {**self.account, "serverId": 311191},
                secrets_root=self.secrets,
            )
        self.assertEqual(caught.exception.reason_code, "login_material_account_mismatch")

        plus_server_string = self._write_material(
            _artifact({"parsed": _parsed()}, server_id="+311190"),
            "plus-server.secrets.json",
        )
        with self.assertRaises(ExistingLoginMaterialError) as caught:
            validate_login_material(plus_server_string, {}, secrets_root=self.secrets)
        self.assertEqual(caught.exception.reason_code, "login_material_account_mismatch")

        overlong_server_string = self._write_material(
            _artifact({"parsed": _parsed()}, server_id="000310001"),
            "overlong-server.secrets.json",
        )
        with self.assertRaises(ExistingLoginMaterialError) as caught:
            validate_login_material(overlong_server_string, {}, secrets_root=self.secrets)
        self.assertEqual(caught.exception.reason_code, "login_material_account_mismatch")

        # With no fixed serverId, the helper's ordered prefix/range rule accepts
        # the seven-digit prefix when it is the maintained range match.
        seven_digit_server = 3111907
        seven_digit_player = 31119071234
        path = self._write_material(
            _artifact({"parsed": _parsed(player_id=seven_digit_player)}, server_id=seven_digit_server),
            "range-match.secrets.json",
        )
        account = {
            "id": "cross-range-fixture",
            "serverStart": seven_digit_server,
            "serverEnd": seven_digit_server,
        }
        self.assertEqual(
            validate_login_material(path, account, secrets_root=self.secrets),
            path.resolve(),
        )

        with self.assertRaises(ExistingLoginMaterialError) as caught:
            validate_login_material(
                path,
                {**account, "serverStart": 3111908, "serverEnd": 3111910},
                secrets_root=self.secrets,
            )
        self.assertEqual(caught.exception.reason_code, "login_material_account_mismatch")

    def test_player_id_must_be_positive_safe_integer_and_token_ws_must_be_strings(self):
        for bad_player in (0, -1, 1 << 53, True, "not-an-id", "+3111907704"):
            with self.subTest(player_id=bad_player):
                path = self._write_material(self._valid_artifact(player_id=bad_player))
                with self.assertRaises(ExistingLoginMaterialError) as caught:
                    validate_login_material(path, {}, secrets_root=self.secrets)
                self.assertEqual(caught.exception.reason_code, "invalid_login_material")

        for fields in (
            {"token": "  "},
            {"token": 3},
            {"ws_address": "  "},
            {"ws_address": 4},
            {"createPlayer": True},
            {"createPlayer": "true"},
        ):
            with self.subTest(fields=fields):
                path = self._write_material(self._valid_artifact(**fields))
                with self.assertRaises(ExistingLoginMaterialError) as caught:
                    validate_login_material(path, {}, secrets_root=self.secrets)
                self.assertEqual(caught.exception.reason_code, "invalid_login_material")

    def test_first_candidate_requires_numeric_non_boolean_zero_ret(self):
        path = self._write_material(_artifact(
            {"parsed": _parsed(ret=False)},
            {"parsed": _parsed(player_id=3111901234)},
        ))
        with self.assertRaises(ExistingLoginMaterialError) as caught:
            validate_login_material(path, self.account, secrets_root=self.secrets)
        self.assertEqual(caught.exception.reason_code, "login_material_account_mismatch")

    def test_missing_disabled_duplicate_and_malformed_runtime_accounts_fail_closed(self):
        self._write_accounts({**self.account, "loginMaterialPath": ""})
        with self.assertRaises(ExistingLoginMaterialError) as caught:
            resolve_existing_login_material(self.account["id"], accounts_file=self.accounts_file)
        self.assertEqual(caught.exception.reason_code, "missing_login_material")

        self._write_accounts({**self.account, "tokenStatus": "disabled"})
        with self.assertRaises(ExistingLoginMaterialError) as caught:
            resolve_existing_login_material(self.account["id"], accounts_file=self.accounts_file)
        self.assertEqual(caught.exception.reason_code, "login_material_account_mismatch")

        self._write_accounts(self.account, self.account)
        with self.assertRaises(ExistingLoginMaterialError) as caught:
            resolve_existing_login_material(self.account["id"], accounts_file=self.accounts_file)
        self.assertEqual(caught.exception.reason_code, "login_material_account_mismatch")

        self._write_accounts(self.account)
        self.accounts_file.write_text("not json", encoding="utf-8")
        with self.assertRaises(ExistingLoginMaterialError) as caught:
            resolve_existing_login_material(self.account["id"], accounts_file=self.accounts_file)
        self.assertEqual(caught.exception.reason_code, "login_material_account_mismatch")

    def test_missing_invalid_and_outside_paths_are_classified_without_path_echo(self):
        with self.assertRaises(ExistingLoginMaterialError) as caught:
            validate_login_material(
                self.login_materials / "missing.json", self.account, secrets_root=self.secrets,
            )
        self.assertEqual(caught.exception.reason_code, "missing_login_material")
        self.assertNotIn(str(self.secrets), str(caught.exception))

        invalid = self.login_materials / "invalid.json"
        invalid.write_text("[]", encoding="utf-8")
        with self.assertRaises(ExistingLoginMaterialError) as caught:
            validate_login_material(invalid, self.account, secrets_root=self.secrets)
        self.assertEqual(caught.exception.reason_code, "invalid_login_material")

        with self.assertRaises(ExistingLoginMaterialError) as caught:
            validate_login_material(
                self.secrets / "elsewhere.json", self.account, secrets_root=self.secrets,
            )
        self.assertEqual(caught.exception.reason_code, "login_material_outside_root")

    def test_symlink_escaping_login_materials_is_rejected(self):
        outside = self.root / "outside.json"
        outside.write_text(json.dumps(self._valid_artifact()), encoding="utf-8")
        link = self.login_materials / "escape.json"
        try:
            os.symlink(outside, link)
        except (OSError, NotImplementedError) as exc:
            self.skipTest(f"symlink creation is unavailable: {type(exc).__name__}")

        with self.assertRaises(ExistingLoginMaterialError) as caught:
            validate_login_material(link, self.account, secrets_root=self.secrets)
        self.assertEqual(caught.exception.reason_code, "login_material_outside_root")

    def test_symlinked_login_materials_root_cannot_redefine_allowed_root(self):
        outside_root = self.root / "other-login-materials"
        self.login_materials.rename(outside_root)
        try:
            os.symlink(outside_root, self.login_materials, target_is_directory=True)
        except (OSError, NotImplementedError) as exc:
            self.skipTest(f"directory symlink creation is unavailable: {type(exc).__name__}")
        outside = outside_root / "current.secrets.json"
        outside.write_text(json.dumps(self._valid_artifact()), encoding="utf-8")

        with self.assertRaises(ExistingLoginMaterialError) as caught:
            validate_login_material(
                self.login_materials / outside.name,
                self.account,
                secrets_root=self.secrets,
            )
        self.assertEqual(caught.exception.reason_code, "login_material_outside_root")

    def test_symlinked_login_materials_root_escape_is_rejected_without_os_symlink_support(self):
        outside_root = self.root / "simulated-link-target"
        outside_root.mkdir()
        outside_file = outside_root / "current.secrets.json"
        outside_file.write_text(json.dumps(self._valid_artifact()), encoding="utf-8")
        expected_root = pathlib.Path(os.path.abspath(str(self.login_materials)))
        expected_file = pathlib.Path(os.path.abspath(str(self.login_materials / outside_file.name)))
        original_resolve = pathlib.Path.resolve

        def resolve_with_root_symlink(path, strict=False):
            candidate = pathlib.Path(os.path.abspath(str(path)))
            if candidate == expected_root:
                return outside_root
            if candidate == expected_file:
                return outside_file
            return original_resolve(path, strict=strict)

        with patch.object(pathlib.Path, "resolve", resolve_with_root_symlink):
            with self.assertRaises(ExistingLoginMaterialError) as caught:
                validate_login_material(
                    self.login_materials / outside_file.name,
                    self.account,
                    secrets_root=self.secrets,
                )
        self.assertEqual(caught.exception.reason_code, "login_material_outside_root")

    def test_four_mib_boundary_is_inclusive_and_one_byte_over_is_rejected(self):
        base = json.dumps(self._valid_artifact(), separators=(",", ":")).encode("utf-8")
        prefix = b',"padding":"'
        suffix = b'"}'

        def padded_payload(total_size):
            padding_size = total_size - (len(base) - 1) - len(prefix) - len(suffix)
            self.assertGreaterEqual(padding_size, 0)
            return base[:-1] + prefix + (b"x" * padding_size) + suffix

        exact = self.login_materials / "exact-limit.json"
        exact.write_bytes(padded_payload(MAX_LOGIN_JSON_BYTES))
        self.assertEqual(exact.stat().st_size, MAX_LOGIN_JSON_BYTES)
        self.assertEqual(
            validate_login_material(exact, self.account, secrets_root=self.secrets),
            exact.resolve(),
        )

        oversized = self.login_materials / "too-large.json"
        oversized.write_bytes(padded_payload(MAX_LOGIN_JSON_BYTES + 1))
        with self.assertRaises(ExistingLoginMaterialError) as caught:
            validate_login_material(oversized, self.account, secrets_root=self.secrets)
        self.assertEqual(caught.exception.reason_code, "invalid_login_material")

    def test_utf8_bom_and_minimal_configured_pointer_are_allowed(self):
        path = self.login_materials / "bom.json"
        path.write_bytes(b"\xef\xbb\xbf" + json.dumps({
            "results": [{"parsed": _parsed(player_id=123456)}],
        }).encode("utf-8"))

        self.assertEqual(
            validate_login_material(path, {"id": "cross-minimal"}, secrets_root=self.secrets),
            path.resolve(),
        )


if __name__ == "__main__":
    unittest.main()
