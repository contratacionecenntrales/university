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
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.security import HTTPBasic, HTTPBasicCredentials
from fastapi.templating import Jinja2Templates
from pydantic import BaseModel

from .. import brain, meta_ads, office, state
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
templates.env.globals["public_payload"] = meta_ads.public_payload  # resumen legible (el spec de Meta Ads es enorme)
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
        if office.is_paused(s, "scraper"):
            raise HTTPException(423, "Investigador en pausa: reintenta más tarde")
        return prospector.ingest(s, payload.leads, payload.source, payload.campaign)


@app.post("/api/jarvis/tick", dependencies=[Depends(require_api_key)])
def tick():
    try:
        with office.lease("tick"):
            with session_scope() as s:
                return jarvis.tick(s)
    except office.LockBusy as e:
        return JSONResponse({"skipped": str(e)}, status_code=409)


@app.post("/api/jarvis/daily-review", dependencies=[Depends(require_api_key)])
def daily_review():
    try:
        with office.lease("daily_review", seconds=1800):
            with session_scope() as s:
                return jarvis.daily_review(s).model_dump()
    except office.LockBusy as e:
        return JSONResponse({"skipped": str(e)}, status_code=409)
    except (LLMBudgetExceeded, LLMRefusal, RuntimeError) as e:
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

# ---------------------------------------------------------------- Meta Ads (modules/meta-ads-agency)
# Leer, analizar, planificar y validar es autónomo. Crear campañas solo encola una aprobación humana
# (y aun aprobada, todo nace en PAUSED). No hay endpoint para activar ni para subir presupuestos.

class MetaAnalyzeIn(BaseModel):
    current: list[dict] | str | None = None
    previous: list[dict] | str | None = None
    daily: list[dict] | str | None = None
    breakdown: list[dict] | str | None = None
    last_days: int = 7


class MetaOfferIn(BaseModel):
    offer: dict
    hooks: int = 10


class MetaBriefIn(BaseModel):
    brief: dict


class MetaSpecIn(BaseModel):
    spec: dict


class MetaCampaignIn(BaseModel):
    brief: dict | None = None
    spec: dict | None = None
    requested_by: str = "jarvis"


class MetaAutopilotIn(BaseModel):
    execute: bool = False
    last_days: int = 7


def _meta(fn):
    try:
        return fn()
    except meta_ads.MetaAdsError as e:
        raise HTTPException(422, str(e)) from None


@app.get("/healthz")
def healthz():
    """Comprobación de salud para Docker (sin datos)."""
    return {"ok": True}


@app.get("/api/meta-ads/health", dependencies=[Depends(require_api_key)])
def meta_health():
    return {"ok": True, "module": meta_ads.MODULE_DIR.exists()}


class MetaTenantIn(BaseModel):
    account: dict
    current: list[dict] | str | None = None
    previous: list[dict] | str | None = None
    daily: list[dict] | str | None = None
    breakdown: list[dict] | str | None = None
    last_days: int = 7
    brief: dict | None = None
    spec: dict | None = None
    spec_hash: str | None = None
    approved_by: str | None = None


def _tenant(payload: MetaTenantIn, token: str) -> meta_ads.Tenant:
    return meta_ads.Tenant(payload.account, token)


@app.post("/api/meta-ads/t/analyze", dependencies=[Depends(require_api_key)])
def meta_t_analyze(payload: MetaTenantIn, x_meta_token: str = Header(default="")):
    rows = payload.model_dump(include={"current", "previous", "daily", "breakdown", "last_days"}, exclude_none=True)
    return _meta(lambda: meta_ads.tenant_analyze(_tenant(payload, x_meta_token), rows))


@app.post("/api/meta-ads/t/plan-campaign", dependencies=[Depends(require_api_key)])
def meta_t_plan(payload: MetaTenantIn, x_meta_token: str = Header(default="")):
    return _meta(lambda: meta_ads.tenant_plan_campaign(_tenant(payload, x_meta_token), payload.brief or {}))


@app.post("/api/meta-ads/t/create", dependencies=[Depends(require_api_key)])
def meta_t_create(payload: MetaTenantIn, x_meta_token: str = Header(default="")):
    if not payload.spec or not payload.spec_hash:
        raise HTTPException(422, "Faltan spec y spec_hash")
    return _meta(lambda: meta_ads.tenant_create(_tenant(payload, x_meta_token), payload.spec, payload.spec_hash,
                                                (payload.approved_by or "")[:120]))


@app.get("/api/meta-ads/status", dependencies=[Depends(require_api_key)])
def meta_status():
    with session_scope() as s:
        return _meta(lambda: meta_ads.status(s))


@app.post("/api/meta-ads/analyze", dependencies=[Depends(require_api_key)])
def meta_analyze(payload: MetaAnalyzeIn):
    with session_scope() as s:
        return _meta(lambda: meta_ads.analyze(s, payload.model_dump(exclude_none=True)))


@app.post("/api/meta-ads/offer", dependencies=[Depends(require_api_key)])
def meta_offer(payload: MetaOfferIn):
    return _meta(lambda: meta_ads.offer_lab(payload.offer, payload.hooks))


@app.post("/api/meta-ads/plan", dependencies=[Depends(require_api_key)])
def meta_plan(payload: MetaBriefIn):
    return _meta(lambda: meta_ads.plan(payload.brief))


@app.post("/api/meta-ads/validate", dependencies=[Depends(require_api_key)])
def meta_validate(payload: MetaSpecIn):
    return _meta(lambda: meta_ads.validate(payload.spec))


@app.post("/api/meta-ads/campaign-request", dependencies=[Depends(require_api_key)])
def meta_campaign_request(payload: MetaCampaignIn):
    with session_scope() as s:
        return _meta(lambda: meta_ads.request_campaign(s, brief=payload.brief, spec=payload.spec,
                                                       requested_by=payload.requested_by[:60]))


@app.post("/api/meta-ads/autopilot", dependencies=[Depends(require_api_key)])
def meta_autopilot(payload: MetaAutopilotIn):
    with session_scope() as s:
        return _meta(lambda: meta_ads.autopilot(s, payload.execute, payload.last_days))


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
        except meta_ads.MetaAdsError as e:  # no se creó nada: la aprobación sigue pendiente
            raise HTTPException(422, str(e))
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


# ---------------------------------------------------------------- oficina virtual

@app.get("/oficina", response_class=HTMLResponse)
def office_page(request: Request, user: str = Depends(require_admin)):
    return templates.TemplateResponse(request, "office.html", {"user": user})


def _decisions(s) -> list[dict]:
    return [{"id": a.id, "action": a.action, "owner": office.approval_owner(a.action), "reason": a.reason,
             "payload": meta_ads.public_payload(a), "entity_type": a.entity_type, "entity_id": a.entity_id,
             "created_at": a.created_at.isoformat() + "Z"}
            for a in s.query(Approval).filter_by(status="pending").order_by(Approval.id.desc()).limit(50)]


@app.get("/office/state")
def office_state(user: str = Depends(require_admin)):
    with session_scope() as s:
        m = jarvis.metrics(s)
        return {
            "zones": [z.__dict__ for z in office.ZONES],
            "agents": office.office_state(s),
            "decisions": _decisions(s),
            "kpis": {k: m[k] for k in ("emails_sent_today", "reply_rate_7d_pct", "bounce_rate_7d_pct",
                                       "complaint_rate_7d_pct", "pipeline_open_eur", "won_first_year_eur",
                                       "llm_spend_today_usd", "llm_budget_left_usd", "pending_approvals")},
            "leads_by_state": m["leads_by_state"],
            "brain_count": len(brain.entries_for(s, "*")),
        }


@app.get("/office/agents/{slug}")
def office_agent(slug: str, user: str = Depends(require_admin)):
    if slug not in office.BY_SLUG:
        raise HTTPException(404)
    with session_scope() as s:
        row = next(x for x in office.office_state(s) if x["slug"] == slug)
        return {
            **row,
            "log": office.agent_log(s, slug),
            "rules": [{"id": e.id, "kind": e.kind, "kind_label": brain.KIND_LABEL.get(e.kind, e.kind),
                       "title": e.title, "content": e.content, "inherited": "*" in e.scope}
                      for e in brain.entries_for(s, slug)],
            "decisions": [d for d in _decisions(s) if d["owner"] == slug],
        }


class PauseIn(BaseModel):
    paused: bool
    reason: str | None = None


@app.post("/office/agents/{slug}/pause")
def office_pause(slug: str, payload: PauseIn, user: str = Depends(require_admin)):
    with session_scope() as s:
        try:
            office.set_paused(s, slug, payload.paused, by=user, reason=payload.reason or "Pausa manual")
        except ValueError as e:
            raise HTTPException(400, str(e))
        if not payload.paused:  # resolver avisos de "reanudar" pendientes de este agente
            for ap in s.query(Approval).filter_by(action="resume_agent", status="pending").all():
                if (ap.payload or {}).get("slug") == slug:
                    decide(s, ap, True, user)
    return {"ok": True}


class AgentChatIn(BaseModel):
    message: str
    save_as_rule: bool = False


@app.post("/office/agents/{slug}/chat")
def office_agent_chat(slug: str, payload: AgentChatIn, user: str = Depends(require_admin)):
    with session_scope() as s:
        try:
            return {"answer": jarvis.agent_chat(s, slug, payload.message, user, payload.save_as_rule)}
        except ValueError as e:
            raise HTTPException(404, str(e))
        except (LLMBudgetExceeded, LLMRefusal) as e:
            return {"answer": f"No puedo responder ahora: {e}"}


class DecisionIn(BaseModel):
    approve: bool


@app.post("/office/decisions/{approval_id}")
def office_decision(approval_id: int, payload: DecisionIn, user: str = Depends(require_admin)):
    with session_scope() as s:
        ap = s.get(Approval, approval_id)
        if not ap:
            raise HTTPException(404)
        try:
            decide(s, ap, payload.approve, user)
        except ApprovalError as e:
            raise HTTPException(409, str(e))
        except meta_ads.MetaAdsError as e:  # no se creó nada: la aprobación sigue pendiente
            raise HTTPException(422, str(e))
    return {"ok": True}


@app.get("/office/brain")
def brain_list(user: str = Depends(require_admin)):
    with session_scope() as s:
        brain.ensure_seed(s)
        from ..models import BrainEntry

        return [{"id": e.id, "kind": e.kind, "kind_label": brain.KIND_LABEL.get(e.kind, e.kind), "title": e.title,
                 "content": e.content, "scope": e.scope, "active": e.active, "author": e.author}
                for e in s.query(BrainEntry).order_by(BrainEntry.kind, BrainEntry.id).all()]


class BrainIn(BaseModel):
    kind: str
    title: str
    content: str
    scope: list[str] | None = None


@app.post("/office/brain")
def brain_add(payload: BrainIn, user: str = Depends(require_admin)):
    with session_scope() as s:
        try:
            e = brain.add(s, kind=payload.kind, title=payload.title, content=payload.content,
                          scope=payload.scope, author=user)
        except ValueError as err:
            raise HTTPException(400, str(err))
        return {"id": e.id}


class BrainToggleIn(BaseModel):
    active: bool


@app.post("/office/brain/{entry_id}/active")
def brain_toggle(entry_id: int, payload: BrainToggleIn, user: str = Depends(require_admin)):
    with session_scope() as s:
        from ..models import BrainEntry

        e = s.get(BrainEntry, entry_id)
        if not e:
            raise HTTPException(404)
        e.active = payload.active
    return {"ok": True}
