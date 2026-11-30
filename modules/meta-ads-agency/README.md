# Sistema Experto Agéntico de Meta Ads

Agencia de performance de Meta Ads (Facebook + Instagram) operada por Claude Code, conectada al
**MCP oficial de Meta** (`https://mcp.facebook.com/ads`) con fallback a la **Marketing API**, más una
**app web local** (Command Center) y una **CLI**. Analítica, disciplinada con el presupuesto y con
**Human-in-the-Loop**: todo nace en `PAUSED`, nada se activa solo.

## Inicio rápido
```bash
python3 scripts/metaads.py doctor                 # diagnóstico de instalación
cp config/account.example.json config/account.json   # act_ID, píxel, evento, KPI, topes de presupuesto
python3 scripts/metaads.py serve --open           # app web en http://127.0.0.1:8765
python3 scripts/metaads.py demo                   # dashboard con datos ficticios
python3 -m unittest discover -s tests             # 140+ tests
```
En Claude Code (con el MCP conectado, ver `docs/setup-meta-mcp.md`): `/crear-campana`, `/auditoria`, `/command-center`.

## Qué incluye
| Capa | Componentes |
|---|---|
| **Agentes** (`.claude/agents/`) | Estratega · Creativo/Copywriter · Analista · Auditor · Oferta y Leads (marcos de Hormozi) |
| **Autopiloto diario** (`metaads autopilot`) | Mide, pausa perdedores, crea en pausa nuevos hooks sobre el asset ganador, propone escalados |
| **Leads** | Formulario instantáneo, oferta Grand Slam, imán de leads, calidad de leads con el CRM (`--crm`) |
| **Workflows** (`workflows/`, `.claude/commands/`) | A crear campaña en PAUSA · B auditoría · C command center · D autopiloto |
| **App web** (`metaads serve`) | Panel con dashboard, planificador, validar y crear con confirmación, configuración |
| **CLI** (`scripts/metaads.py`) | `doctor` `serve` `demo` `report` `fetch` `plan` `validate` `create` `sample` |
| **Motor** (`scripts/meta_ads/`) | métricas, importación CSV, reglas de decisión, planificador, auditor, cliente API, reporting |
| **Plantillas** (`templates/`) | brief, matriz de testing creativo, criterios de decisión, checklist, schema + ejemplo de spec |
| **Seguridad** | hook PreToolUse, validador, cliente que fuerza PAUSED, frase de confirmación en la app |

## CLI
```bash
python3 scripts/metaads.py fetch --list-accounts
python3 scripts/metaads.py fetch --account act_123 --last 7 --compare --daily --with-status
python3 scripts/metaads.py report --input data/raw/<actual>.json --compare data/raw/<anterior>.json
python3 scripts/metaads.py report --input export_ads_manager.csv          # CSV ES/EN de Ads Manager
python3 scripts/metaads.py plan brief.json --out specs/                   # estrategia + specs PAUSED
python3 scripts/metaads.py validate specs/mi_campana.json
python3 scripts/metaads.py create specs/mi_campana.json                   # dry-run
python3 scripts/metaads.py create specs/mi_campana.json --execute         # crea en PAUSED (pide confirmación)
```
Ejemplo de `brief.json` para `plan`:
```json
{"business_type": "sales", "product": "Soporte lumbar", "link": "https://tienda.com/p", "country": "ES",
 "currency": "EUR", "aov": 60, "gross_margin": 0.6, "daily_budget": 120, "has_history": false,
 "concepts": ["DOLOR", "MECANISMO", "PRUEBA_SOCIAL"]}
```

## Seguridad (defensa en profundidad)
1. **Instrucciones** — `CLAUDE.md` y agentes: PAUSED por defecto, resumen y aprobación explícita.
2. **Validador** — bloquea cualquier `status ≠ PAUSED`, presupuesto > aprobado o > topes de cuenta, copies PENDIENTE.
3. **Cliente API** — fuerza `PAUSED`, no tiene métodos de activación ni de cambio de presupuesto, dry-run por defecto,
   verifica el estado tras crear.
4. **Hook** — Claude Code no puede llamar al MCP con `ACTIVE` ni publicar; cambios de presupuesto piden confirmación.
5. **App** — creación real solo con la frase `CREAR EN PAUSA`; CSRF, solo localhost.

## Integrar en otra plataforma (Jarvis, orquestadores con la API de Claude)
Ver **`INTEGRACION_JARVIS.md`**: herramientas listas para *tool use* (`integration/tools.json` +
`integration/jarvis_adapter.py`), system prompt de la agencia (`integration/SYSTEM_PROMPT.md`) y contrato de seguridad
(la creación real solo con aprobación humana gestionada por la plataforma).

## Documentación
`docs/setup-meta-mcp.md` (conectar el MCP) · `docs/app-web.md` · `docs/arquitectura.md` ·
`docs/fallback-marketing-api.md` · `docs/metricas.md`
