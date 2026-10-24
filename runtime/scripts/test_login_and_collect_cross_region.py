"""The legacy web route must use gateway refresh, never ADB password login."""
import ast
from pathlib import Path
import unittest
from unittest.mock import patch

import login_and_collect_cross_region as mod


class LoginAndCollectTests(unittest.TestCase):
    def invoke(self, refreshed, *, failure=None, server_id=None):
        writes=[]
        with patch.object(mod.collect_cross_region,"find_account",return_value=({"id":"fixture","regionId":19},19)), \
             patch.object(mod.collect_cross_region,"write_job",side_effect=lambda job_id,data:writes.append((job_id,dict(data)))), \
             patch.object(mod,"refresh_pool",return_value=refreshed,side_effect=failure) as refresh, \
             patch.object(mod.collect_cross_region,"collect_existing_login_material",
                          return_value={"id":"fixture-job","status":"success"}) as collect:
            result=mod.login_and_collect("fixture","fixture-job",adb_path="must-not-use",serial="must-not-use",server_id=server_id)
        return result,writes,refresh,collect

    def test_route_uses_exact_account_gateway_then_existing_json_no_mumu(self):
        result,writes,refresh,collect=self.invoke({"ok":True})
        self.assertEqual(result["status"],"success")
        self.assertEqual(refresh.call_args.args,("fixture",))
        self.assertFalse(refresh.call_args.kwargs["allow_mumu_context"])
        self.assertNotEqual(refresh.call_args.kwargs["job_id"],"fixture-job")
        collect.assert_called_once_with("fixture","fixture-job")
        self.assertTrue(all(data["status"]=="running" for _,data in writes))
    def test_failed_refresh_never_collects_or_reuses_old_json(self):
        result,writes,_,collect=self.invoke({"ok":False,"error":"synthetic server data",
            "loginDiagnostics":{"version":1,"stages":{}}})
        self.assertEqual(result["status"],"failed")
        collect.assert_not_called()
        self.assertNotIn("synthetic server data",str(result))

    def test_explicit_server_selection_is_forwarded_without_guessing(self):
        result,_,refresh,_=self.invoke({"ok":True},server_id=123456)
        self.assertEqual(result["status"],"success")
        self.assertEqual(refresh.call_args.kwargs["explicit_server_id"],123456)
    def test_server_selection_remains_explicit_instead_of_guessing(self):
        result,_,_,collect=self.invoke({"ok":False,"errorCode":"server_selection_required",
                                       "serverCandidates":[123456,123457]})
        self.assertEqual(result["errorCode"],"server_selection_required")
        self.assertEqual(result["serverCandidates"],[123456,123457])
        collect.assert_not_called()
    def test_unexpected_failure_never_echoes_credentials_or_ticket(self):
        result,_,_,collect=self.invoke({},failure=RuntimeError("password=SECRET ticket=SECRET"))
        self.assertEqual(result["status"],"failed")
        self.assertNotIn("SECRET",mod.redact(result))
        collect.assert_not_called()
    def test_no_adb_authentication_implementation_is_left_in_web_entry(self):
        source=Path(mod.__file__).read_text(encoding="utf-8")
        tree=ast.parse(source)
        functions={node.name for node in tree.body if isinstance(node,ast.FunctionDef)}
        self.assertFalse({"auto_login","input_text","stop_game_process","read_private_credentials"} & functions)
        self.assertNotIn("from scripts",source)
        self.assertNotIn("手动完成验证",source)


if __name__=="__main__":
    unittest.main()
