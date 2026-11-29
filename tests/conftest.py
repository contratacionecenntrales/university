import copy

import pytest

from agency import db, mailer, policy, settings
from agency.fake_responses import demo_fake_llm
from agency.llm import set_llm


@pytest.fixture(autouse=True)
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'test.db'}")
    monkeypatch.setenv("PDF_DIR", str(tmp_path / "pdf"))
    monkeypatch.setenv("DRY_RUN", "true")
    monkeypatch.setenv("API_KEY", "test-key")
    monkeypatch.setenv("ADMIN_USER", "admin")
    monkeypatch.setenv("ADMIN_PASSWORD", "pw")
    settings.get_settings.cache_clear()
    db.init_engine()
    mailer.OUTBOX.clear()
    fake = demo_fake_llm()
    set_llm(fake)
    yield fake
    set_llm(None)
    settings.get_settings.cache_clear()


@pytest.fixture
def phase(monkeypatch):
    """Permite fijar la fase del motor de políticas en un test: phase(2)."""
    base = copy.deepcopy(policy.load_policies())

    def _set(n: int, **limit_overrides):
        p = copy.deepcopy(base)
        p["phase"] = n
        p["limits"].update(limit_overrides)
        monkeypatch.setattr(policy, "load_policies", lambda path=None: p)

    return _set


@pytest.fixture
def session():
    with db.session_scope() as s:
        yield s
