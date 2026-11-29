"""Configuración central (variables de entorno + YAML de catálogo y políticas)."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Base de datos: SQLite en local, Postgres/Supabase en producción.
    database_url: str = f"sqlite:///{ROOT / 'agency.db'}"

    # Claude
    anthropic_model: str = "claude-opus-5-5"
    llm_enabled: bool = True  # False -> FakeLLM (desarrollo sin coste)

    # Seguridad del panel y webhooks
    api_key: str = "change-me-api-key"          # cabecera X-API-Key (n8n -> app)
    admin_user: str = "admin"
    admin_password: str = "change-me"
    optout_secret: str = "change-me-optout-secret"
    public_base_url: str = "http://localhost:8000"

    # Email saliente
    dry_run: bool = True  # True -> no se envía nada, solo se registra
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    mail_from: str = "Agencia <hola@tu-dominio-outbound.com>"
    company_legal_footer: str = (
        "Tu Agencia S.L. · CIF B00000000 · Calle Ejemplo 1, Madrid. "
        "Le escribimos por su actividad profesional (interés legítimo, art. 6.1.f RGPD)."
    )
    check_mx: bool = False  # validar dominio MX antes de enviar (activar en producción)

    # Rutas
    catalog_path: Path = ROOT / "config" / "catalog.yaml"
    policies_path: Path = ROOT / "config" / "policies.yaml"
    pdf_dir: Path = ROOT / "data" / "quotes"


@lru_cache
def get_settings() -> Settings:
    return Settings()
