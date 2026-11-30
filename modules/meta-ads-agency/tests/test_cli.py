"""Tests de la CLI unificada y de los scripts como los usaría una persona (subprocess)."""
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

from common import EXAMPLE_SPEC, ROOT

CLI = [sys.executable, str(ROOT / "scripts" / "metaads.py")]
ENV = {**os.environ, "META_ACCESS_TOKEN": "", "PYTHONIOENCODING": "utf-8"}


def run(*args, cwd=ROOT):
    return subprocess.run([*CLI, *args], capture_output=True, text=True, cwd=cwd, env=ENV, timeout=120)


class CliTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_help_and_unknown(self):
        self.assertEqual(run().returncode, 0)
        self.assertIn("serve", run("--help").stdout)
        self.assertEqual(run("bogus").returncode, 2)

    def test_demo(self):
        r = run("demo", "--out", str(self.d))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("PAUSAR=2", r.stdout)
        self.assertEqual(len(list(self.d.glob("command-center_*.html"))), 1)
        self.assertEqual(len(list(self.d.glob("resumen_*.md"))), 1)
        a = json.loads(next(self.d.glob("analysis_*.json")).read_text())
        self.assertEqual(a["period"]["until"], "2026-11-28")

    def test_report_csv_and_errors(self):
        csv = self.d / "export.csv"
        csv.write_text("Campaign name,Ad name,Amount spent (EUR),Impressions,Reach,Link clicks,Purchases\n"
                       "C,A,100,10000,5000,150,5\n", encoding="utf-8")
        r = run("report", "--input", str(csv), "--out", str(self.d))
        self.assertEqual(r.returncode, 0, r.stderr)
        bad = run("report", "--input", str(self.d / "nope.json"), "--out", str(self.d))
        self.assertEqual(bad.returncode, 2)
        self.assertIn("No existe", bad.stderr)
        self.assertNotIn("Traceback", bad.stderr)
        junk = self.d / "junk.json"
        junk.write_text("{oops", encoding="utf-8")
        r = run("report", "--input", str(junk))
        self.assertEqual(r.returncode, 2)
        self.assertNotIn("Traceback", r.stderr)

    def test_validate(self):
        self.assertEqual(run("validate", str(ROOT / "templates" / "ejemplo-campaign-spec.json")).returncode, 0)
        bad = json.loads(json.dumps(EXAMPLE_SPEC))
        bad["campaign"]["status"] = "ACTIVE"
        p = self.d / "bad.json"
        p.write_text(json.dumps(bad), encoding="utf-8")
        r = run("validate", str(p), "--json")
        self.assertEqual(r.returncode, 1)
        self.assertEqual(json.loads(r.stdout)["verdict"], "BLOQUEADO")

    def test_plan_writes_specs(self):
        brief = self.d / "brief.json"
        brief.write_text(json.dumps({"aov": 60, "gross_margin": 0.6, "daily_budget": 400, "has_history": True,
                                     "product": "Prod", "link": "https://x.com"}), encoding="utf-8")
        r = run("plan", str(brief), "--out", str(self.d / "specs"))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(len(list((self.d / "specs").glob("*.json"))), 2)
        brief.write_text("{}", encoding="utf-8")
        self.assertEqual(run("plan", str(brief)).returncode, 2)

    def test_create_dry_run_needs_no_token(self):
        r = run("create", str(ROOT / "templates" / "ejemplo-campaign-spec.json"), "--out", str(self.d))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('"mode": "DRY_RUN"', r.stdout)
        r = run("create", str(ROOT / "templates" / "ejemplo-campaign-spec.json"), "--execute", "--out", str(self.d))
        self.assertEqual(r.returncode, 2)            # sin token no hay ejecución real
        self.assertIn("META_ACCESS_TOKEN", r.stderr)

    def test_fetch_without_token(self):
        r = run("fetch", "--account", "act_1", "--last", "7")
        self.assertEqual(r.returncode, 2)
        self.assertIn("META_ACCESS_TOKEN", r.stderr)

    def test_doctor(self):
        r = run("doctor")
        self.assertIn("decision_rules.json válido", r.stdout)
        self.assertIn(r.returncode, (0, 1))

    def test_serve_starts_and_answers(self):
        p = subprocess.Popen([*CLI, "serve", "--port", "0"], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             text=True, env=ENV, cwd=ROOT)
        try:
            line = ""
            deadline = time.time() + 20
            while time.time() < deadline and "http://" not in line:
                line = p.stdout.readline()
            m = re.search(r"http://127\.0\.0\.1:(\d+)", line)
            self.assertTrue(m, line)
            with urllib.request.urlopen(f"http://127.0.0.1:{m.group(1)}/api/status", timeout=10) as resp:
                self.assertTrue(json.loads(resp.read())["rules_ok"])
        finally:
            p.terminate()
            p.wait(timeout=10)
            p.stdout.close()
            p.stderr.close()


if __name__ == "__main__":
    unittest.main()
