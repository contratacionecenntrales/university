"""API + panel de mando.

- Endpoints /api/*  -> los llama n8n (cabecera X-API-Key).
- Panel /           -> HTTP Basic (ADMIN_USER / ADMIN_PASSWORD): KPIs, aprobaciones y chat con Jarvis.
- /baja             -> enlace público de baja firmado (obligatorio en cada correo).
"""

from __future__ import annotations

import logging
import secrets
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, Form, Header, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.security import HTTPBasic, HTTPBasicCredentials
from fastapi.templating import Jinja2Templates
from pydantic import BaseModel

from .. import state
from ..agents import commercial, finance, jarvis, operations, prospector
from ..approvals import ApprovalError, decide
from ..db import init_engine, session_scope
from ..guardrails import suppress, verify_optout
from ..llm import LLMBudgetExceeded, LLMRefusal
from ..models import AgentRun, Approval, Invoice, Lead, Quote
from ..pricing import QuoteLineRequest, calculate_quote
from ..settings import get_settings

logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_engine()
    yield


app = FastAPI(title="Agencia IA — Jarvis", lifespan=lifespan)
templates = Jinja2Templates(directory=str(Path(__file__).parent / "templates"))
basic = HTTPBasic()


# ---------------------------------------------------------------- auth

def require_api_key(x_api_key: str = Header(default="")) -> None:
    if not secrets.compare_digest(x_api_key, get_settings().api_key):
        raise HTTPException(401, "API key inválida")


def require_admin(creds: HTTPBasicCredentials = Depends(basic)) -> str:
    s = get_settings()
    ok = secrets.compare_digest(creds.username, s.admin_user) and secrets.compare_digest(creds.password, s.admin_password)
    if not ok:
        raise HTTPException(401, "Credenciales inválidas", headers={"WWW-Authenticate": "Basic"})
    return creds.username


# ---------------------------------------------------------------- API para n8n

class IngestIn(BaseModel):
    source: str
    campaign: str | None = None
    leads: list[prospector.LeadIn]


@app.post("/api/leads/ingest", dependencies=[Depends(require_api_key)])
def ingest(payload: IngestIn):
    with session_scope() as s:
        return prospector.ingest(s, payload.leads, payload.source, payload.campaign)


@app.post("/api/jarvis/tick", dependencies=[Depends(require_api_key)])
def tick():
    with session_scope() as s:
        return jarvis.tick(s)


@app.post("/api/jarvis/daily-review", dependencies=[Depends(require_api_key)])
def daily_review():
    with session_scope() as s:
        try:
            return jarvis.daily_review(s).model_dump()
        except (LLMBudgetExceeded, LLMRefusal) as e:
            raise HTTPException(429, str(e))


class InboundIn(BaseModel):
    from_email: str
    subject: str = ""
    body: str


@app.post("/api/webhooks/inbound-email", dependencies=[Depends(require_api_key)])
def inbound_email(payload: InboundIn):
    with session_scope() as s:
        return commercial.handle_inbound(s, payload.from_email, payload.subject, payload.body)


class BounceIn(BaseModel):
    email: str
    kind: str = "bounce"  # bounce | complaint


@app.post("/api/webhooks/bounce", dependencies=[Depends(require_api_key)])
def bounce(payload: BounceIn):
    with session_scope() as s:
        suppress(s, payload.email, payload.kind)
    return {"ok": True}


@app.post("/api/quotes/{quote_id}/accept", dependencies=[Depends(require_api_key)])
def accept_quote(quote_id: int):
    with session_scope() as s:
        quote = s.get(Quote, quote_id)
        if not quote or quote.status != "sent":
            raise HTTPException(409, "El presupuesto no está en estado 'sent'")
        project = operations.on_quote_accepted(s, quote)
        return {"project_id": project.id, "status": project.status}


@app.post("/api/invoices/{invoice_id}/paid", dependencies=[Depends(require_api_key)])
def invoice_paid(invoice_id: int):
    with session_scope() as s:
        inv = s.get(Invoice, invoice_id)
        if not inv:
            raise HTTPException(404)
        finance.mark_paid(s, inv)
    return {"ok": True}


class QuotePreviewIn(BaseModel):
    items: list[QuoteLineRequest]
    extra_discount_pct: float = 0


@app.post("/api/quotes/preview", dependencies=[Depends(require_api_key)])
def quote_preview(payload: QuotePreviewIn):
    """Calculadora determinista (sin LLM): útil para n8n o para probar tarifas."""
    return calculate_quote(payload.items, payload.extra_discount_pct).model_dump()


@app.get("/api/metrics", dependencies=[Depends(require_api_key)])
def api_metrics():
    with session_scope() as s:
        return jarvis.metrics(s)


# ---------------------------------------------------------------- baja pública

@app.get("/baja", response_class=HTMLResponse)
def optout(email: str, t: str):
    if not verify_optout(email, t):
        raise HTTPException(400, "Enlace no válido")
    with session_scope() as s:
        suppress(s, email, "opt_out")
        lead = s.query(Lead).filter(Lead.email == email.lower()).first()
        if lead and state.BAJA in state.TRANSITIONS.get(lead.state, set()):
            state.transition(s, lead, state.BAJA, actor="lead", note="enlace de baja")
    return "<p>Hemos registrado su baja. No volverá a recibir comunicaciones comerciales.</p>"


# ---------------------------------------------------------------- panel

@app.get("/", response_class=HTMLResponse)
def dashboard(request: Request, user: str = Depends(require_admin)):
    with session_scope() as s:
        ctx = {
            "m": jarvis.metrics(s),
            "approvals": s.query(Approval).filter_by(status="pending").order_by(Approval.id.desc()).limit(50).all(),
            "runs": s.query(AgentRun).order_by(AgentRun.id.desc()).limit(25).all(),
            "leads": s.query(Lead).order_by(Lead.updated_at.desc()).limit(15).all(),
            "user": user,
        }
        return templates.TemplateResponse(request, "dashboard.html", ctx)


@app.post("/approvals/{approval_id}")
def approval_action(approval_id: int, decision: str = Form(...), user: str = Depends(require_admin)):
    with session_scope() as s:
        ap = s.get(Approval, approval_id)
        if not ap:
            raise HTTPException(404)
        try:
            decide(s, ap, decision == "approve", user)
        except ApprovalError as e:
            raise HTTPException(409, str(e))
    return RedirectResponse("/", status_code=303)


class ChatIn(BaseModel):
    question: str


@app.post("/jarvis/chat")
def jarvis_chat(payload: ChatIn, user: str = Depends(require_admin)):
    with session_scope() as s:
        try:
            return {"answer": jarvis.chat(s, payload.question)}
        except (LLMBudgetExceeded, LLMRefusal) as e:
            return {"answer": f"No puedo responder ahora: {e}"}
