import asyncio
import json
import pathlib
import sqlite3
import tempfile
import unittest
from contextlib import closing
from unittest.mock import AsyncMock, patch

import collect_full_union_pool as collector


class SessionRatingTopologyTests(unittest.IsolatedAsyncioTestCase):
    def session(
        self, *, account_id: str = "fixture", region_id: int = 401
    ) -> collector.Session:
        candidate = collector.Candidate(
            account_id=account_id,
            region_id=region_id,
            login_path=pathlib.Path("fixture-login.json"),
            player_id=123456789,
            ws_url="wss://fixture.invalid",
            token="fixture-token",
            modified_at=0,
        )
        return collector.Session(candidate=candidate, websocket=object())

    async def test_direct_16_to_32_server_upgrade_records_exact_seven_digit_ids_and_cutoffs(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / "history.sqlite3"
            first = self.session(region_id=401)
            second = self.session(account_id="same-config-different-session", region_id=402)
            old_scope = list(range(3120001, 3120017))
            new_scope = list(range(3120001, 3120033))
            request = AsyncMock(side_effect=[
                {"ret": 0, "serverList": old_scope},
                {"ret": 0, "serverList": new_scope},
            ])
            with (
                patch.object(collector.cross, "request_cross_servers", new=request),
                patch.object(
                    collector.cross,
                    "beijing_timestamp",
                    side_effect=["2026-10-07 08:00:00", "2026-10-08 08:00:00"],
                ),
            ):
                baseline = await collector.record_session_rating_topology(
                    first, db_path=db_path, timeout=5,
                )
                upgraded = await collector.record_session_rating_topology(
                    second,
                    db_path=db_path,
                    timeout=5,
                    source_path="manual-rating-backfill#201651",
                )

                # A later member-stage failure must not roll back either direct
                # observation; the helper has committed before returning.
                with self.assertRaisesRegex(RuntimeError, "member-stage failure"):
                    raise RuntimeError("simulated member-stage failure")

            self.assertEqual(baseline["status"], "baseline")
            self.assertTrue(baseline["confirmed"])
            self.assertEqual(upgraded["status"], "upgrade")
            self.assertTrue(upgraded["recorded"])
            self.assertEqual(upgraded["regionId"], 402)
            self.assertEqual(upgraded["serverCount"], 32)
            self.assertEqual(upgraded["serverIds"], new_scope)
            self.assertEqual(request.await_count, 2)
            self.assertTrue(all(call.args[1] == 123456789 for call in request.await_args_list))

            with closing(sqlite3.connect(db_path)) as conn:
                event = conn.execute(
                    """
                    select region_id, old_server_ids_json, new_server_ids_json, merge_size
                    from rating_merge_events
                    """
                ).fetchone()
                cutoff = conn.execute(
                    "select invalidated_at from rating_merge_invalidations where region_id=401"
                ).fetchone()
                queried_cutoff = collector.history_db.get_rating_cutoff(
                    conn, 401, "2026-10", server_id=3120001,
                )
                baseline_sources = conn.execute(
                    "select region_id, source_path from rating_merge_region_baselines order by region_id"
                ).fetchall()
            self.assertEqual(baseline_sources, [
                (401, "manual-rating-backfill#201651#included-by-event"),
                (402, "manual-rating-backfill#201651"),
            ])
            self.assertEqual(event, (402, json.dumps(old_scope, separators=(",", ":")),
                                     json.dumps(new_scope, separators=(",", ":")), 32))
            self.assertEqual(cutoff, ("2026-10-08 08:00:00",))
            self.assertEqual(queried_cutoff, "2026-10-08 08:00:00")

    async def test_nonzero_and_empty_responses_are_not_recorded_or_raised(self):
        invalid_responses = (
            {"ret": 1, "serverList": [3120001]},
            {"ret": 0, "serverList": []},
        )
        for index, response in enumerate(invalid_responses):
            with self.subTest(response=response), tempfile.TemporaryDirectory() as tmp:
                db_path = pathlib.Path(tmp) / "history.sqlite3"
                session = self.session(region_id=410 + index)
                with patch.object(
                    collector.cross,
                    "request_cross_servers",
                    new=AsyncMock(return_value=response),
                ):
                    result = await collector.record_session_rating_topology(
                        session, db_path=db_path, timeout=5,
                    )

                self.assertFalse(result["confirmed"])
                self.assertEqual(result["status"], "request_failed")
                with closing(sqlite3.connect(db_path)) as conn:
                    table = conn.execute(
                        "select 1 from sqlite_master where type='table' "
                        "and name='rating_merge_region_baselines'"
                    ).fetchone()
                self.assertIsNone(table)

    async def test_session_object_is_the_once_only_cache_key_and_reconnect_can_reobserve(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / "history.sqlite3"
            first = self.session(account_id="shared-account", region_id=420)
            reconnected = self.session(account_id="shared-account", region_id=420)
            request = AsyncMock(return_value={"ret": 0, "serverList": [3120001, 3120002]})
            with (
                patch.object(collector.cross, "request_cross_servers", new=request),
                patch.object(
                    collector.cross,
                    "beijing_timestamp",
                    side_effect=["2026-10-08 10:00:00", "2026-10-08 10:01:00"],
                ),
            ):
                first_result, concurrent_duplicate_result = await asyncio.gather(
                    collector.record_session_rating_topology(
                        first, db_path=db_path, timeout=5,
                    ),
                    collector.record_session_rating_topology(
                        first, db_path=db_path, timeout=5,
                    ),
                )
                duplicate_result = await collector.record_session_rating_topology(
                    first, db_path=db_path, timeout=5,
                )
                reconnect_result = await collector.record_session_rating_topology(
                    reconnected, db_path=db_path, timeout=5,
                )

            self.assertTrue(first_result["confirmed"])
            self.assertTrue(concurrent_duplicate_result["alreadyAttempted"])
            self.assertTrue(duplicate_result["alreadyAttempted"])
            self.assertTrue(reconnect_result["confirmed"])
            self.assertEqual(request.await_count, 2)
            self.assertEqual(reconnect_result["status"], "same_topology")

    async def test_home_region_is_used_not_an_attached_target_region_alias(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / "history.sqlite3"
            session = self.session(region_id=430)
            session.target_region_id = 999
            with (
                patch.object(
                    collector.cross,
                    "request_cross_servers",
                    new=AsyncMock(return_value={"ret": 0, "serverList": [3120001]}),
                ),
                patch.object(
                    collector.cross,
                    "beijing_timestamp",
                    return_value="2026-10-08 11:00:00",
                ),
            ):
                result = await collector.record_session_rating_topology(
                    session, db_path=db_path, timeout=5,
                )

            self.assertEqual(result["regionId"], 430)
            with closing(sqlite3.connect(db_path)) as conn:
                regions = conn.execute(
                    "select region_id from rating_merge_region_baselines order by region_id"
                ).fetchall()
            self.assertEqual(regions, [(430,)])


if __name__ == "__main__":
    unittest.main()
