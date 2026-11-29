"""Envío de correo. Con DRY_RUN=true (por defecto) NO sale nada: solo se registra."""

from __future__ import annotations

import logging
import smtplib
from email.message import EmailMessage
from pathlib import Path

from .settings import get_settings

log = logging.getLogger(__name__)

# Bandeja de salida en memoria para inspección en dry-run / tests
OUTBOX: list[dict] = []


def send_email(to: str, subject: str, body: str, attachments: list[str] | None = None) -> None:
    s = get_settings()
    OUTBOX.append({"to": to, "subject": subject, "body": body, "attachments": attachments or []})
    if s.dry_run:
        log.info("[DRY-RUN] email a %s: %s", to, subject)
        return
    msg = EmailMessage()
    msg["From"] = s.mail_from
    msg["To"] = to
    msg["Subject"] = subject
    msg["List-Unsubscribe"] = f"<{s.public_base_url.rstrip('/')}/baja?email={to}>"
    msg.set_content(body)
    for path in attachments or []:
        p = Path(path)
        msg.add_attachment(p.read_bytes(), maintype="application", subtype="pdf", filename=p.name)
    with smtplib.SMTP(s.smtp_host, s.smtp_port, timeout=30) as smtp:
        smtp.starttls()
        if s.smtp_user:
            smtp.login(s.smtp_user, s.smtp_password)
        smtp.send_message(msg)
