"""Utilidades compartidas por los tests."""
from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))
if str(ROOT / "tests") not in sys.path:
    sys.path.insert(0, str(ROOT / "tests"))

EXAMPLE_SPEC = json.loads((ROOT / "templates" / "ejemplo-campaign-spec.json").read_text(encoding="utf-8"))


def spec_with_assets() -> dict:
    """Spec de ejemplo con IDs y assets ficticios para poder crear todo (contra el servidor falso)."""
    s = copy.deepcopy(EXAMPLE_SPEC)
    s["account_id"] = "act_1"
    s["page_id"] = "111"
    for i, c in enumerate(s["creatives"]):
        if c["format"].startswith("VIDEO") or c["format"] == "UGC":
            c["video_id"] = f"v{i}"
            c["image_url"] = "https://ejemplo.com/thumb.jpg"
        else:
            c["image_hash"] = f"h{i}"
    return s
