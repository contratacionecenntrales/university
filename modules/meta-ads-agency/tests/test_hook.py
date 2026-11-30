import json
import os
import subprocess
import sys
import unittest

from common import ROOT

HOOK = ROOT / ".claude" / "hooks" / "guard_meta_spend.py"


def run(tool_name, tool_input, env=None, raw=None):
    payload = raw if raw is not None else json.dumps({"tool_name": tool_name, "tool_input": tool_input})
    out = subprocess.run([sys.executable, str(HOOK)], input=payload, capture_output=True, text=True, check=True,
                         env={**os.environ, **(env or {})}).stdout
    return json.loads(out)["hookSpecificOutput"]["permissionDecision"] if out.strip() else "allow"


class HookTests(unittest.TestCase):
    def test_denies_activation(self):
        cases = [
            ("mcp__meta-ads__update_campaign", {"campaign_id": "1", "status": "ACTIVE"}),
            ("mcp__meta-ads__create_ad", {"ad": {"status": "ACTIVE"}}),
            ("mcp__meta-ads__publish_campaign", {"id": "1"}),
            ("mcp__meta-ads__resumeAdSet", {"id": "1"}),
            ("mcp__meta-ads__update", {"payload": '{"status": "ACTIVE"}'}),
            ("mcp__meta-ads__bulk_update", {"items": [{"id": "1", "configured_status": "active"}]}),
            ("mcp__meta_ads__set_status", {"id": "1", "status": ["ACTIVE"]}),
            ("mcp__meta-ads__preview_and_publish", {"id": "1"}),
        ]
        for name, inp in cases:
            self.assertEqual(run(name, inp), "deny", name)

    def test_allows_reads_even_with_status_filters(self):
        for name, inp in [("mcp__meta-ads__get_insights", {"level": "ad"}),
                          ("mcp__meta-ads__get_ad_set", {"id": "1"}),
                          ("mcp__meta-ads__list_ads", {"effective_status": ["ACTIVE"]}),
                          ("mcp__meta-ads__get_ads", {"filtering": [{"field": "effective_status", "value": "ACTIVE"}]}),
                          ("mcp__meta-ads__getAdAccounts", {}),
                          ("mcp__meta-ads__reach_estimate", {"targeting": {}})]:
            self.assertEqual(run(name, inp), "allow", name)

    def test_allows_paused_writes(self):
        self.assertEqual(run("mcp__meta-ads__create_campaign", {"name": "x", "status": "PAUSED"}), "allow")
        self.assertEqual(run("mcp__meta-ads__update_ad", {"id": "1", "status": "PAUSED"}), "allow")
        self.assertEqual(run("mcp__meta-ads__create_ad", {"ads": [{"status": "PAUSED"}, {"status": "PAUSED"}]}), "allow")

    def test_asks_for_spend_changes_and_ambiguous(self):
        self.assertEqual(run("mcp__meta-ads__update_adset", {"id": "1", "daily_budget": 9000}), "ask")
        self.assertEqual(run("mcp__meta-ads__create_campaign", {"name": "x"}), "ask")
        self.assertEqual(run("mcp__meta-ads__create_adset", {"status": "PAUSED", "daily_budget": 4000}), "ask")
        self.assertEqual(run("mcp__meta-ads__delete_ad", {"id": "1"}), "ask")
        self.assertEqual(run("mcp__meta-ads__do_something", {"id": "1"}), "ask")

    def test_supervised_override_turns_deny_into_ask(self):
        self.assertEqual(run("mcp__meta-ads__update_campaign", {"status": "ACTIVE"}, {"META_ALLOW_ACTIVATION": "1"}), "ask")

    def test_bash_guards(self):
        b = lambda c: run("Bash", {"command": c})  # noqa: E731
        self.assertEqual(b("python3 scripts/create_from_spec.py s.json --execute"), "ask")
        self.assertEqual(b("python3 scripts/metaads.py create s.json --execute"), "ask")
        self.assertEqual(b("python3 scripts/metaads.py create s.json"), "allow")
        self.assertEqual(b("curl -X POST graph.facebook.com/v24.0/123 -d status=ACTIVE"), "deny")
        self.assertEqual(b("curl -X POST https://graph.facebook.com/v24.0/act_1/campaigns -d name=x"), "ask")
        self.assertEqual(b("curl -H 'X-CSRF-Token: t' -d '{\"execute\": true}' localhost:8765/api/create"), "deny")
        self.assertEqual(b("export META_ALLOW_ACTIVATION=1"), "deny")
        self.assertEqual(b("ls -la"), "allow")

    def test_other_tools_and_garbage(self):
        self.assertEqual(run("Read", {"file_path": "x"}), "allow")
        self.assertEqual(run(None, None, raw="not json"), "allow")
        self.assertEqual(run(None, None, raw='{"tool_name": "mcp__meta-ads__x", broken'), "ask")
        self.assertEqual(run(None, None, raw="[]"), "allow")


if __name__ == "__main__":
    unittest.main()
