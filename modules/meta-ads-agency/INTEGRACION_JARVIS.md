# Integración en Jarvis — Agencia de Meta Ads con Claude

> **Para el agente que construye la plataforma.** Este paquete es una agencia de performance de Meta Ads completa
> y probada (140+ tests). Aquí tienes cómo incrustarla. Léelo entero antes de integrar: la sección
> **Contrato de seguridad** es obligatoria.

## 1. Qué es
| Capacidad | Autónoma | Requiere persona |
|---|---|---|
| Leer cuentas e insights (MCP oficial de Meta, Marketing API o CSV de Ads Manager) | ✅ | |
| Análisis: KPIs, decisiones por anuncio, fatiga, alertas, métricas avanzadas (POAS, embudo, significancia, elasticidad, desgloses) | ✅ | |
| Estrategia: unidad económica, evento, arquitectura de campañas | ✅ | |
| Copies y ángulos creativos (lo hace el modelo con el system prompt) | ✅ | |
| Auditoría de políticas, presupuesto y coherencia | ✅ | |
| Dry-run de creación (no envía nada) | ✅ | |
| Oferta y leads con los marcos públicos de Alex Hormozi (Ecuación de Valor, Grand Slam, imán de leads, hooks) | ✅ | |
| Campañas de leads con formulario instantáneo + calidad de leads con datos del CRM | ✅ | |
| **Autopiloto diario: pausar perdedores** (salvaguardas) | ✅ si `account.autopilot.auto_pause` | Activarlo es decisión humana |
| **Autopiloto: crear en PAUSA nuevos hooks** sobre el asset ganador/fatigado | ✅ si `auto_create_iterations` | Activar los anuncios |
| **Crear en Meta** (todo en PAUSED, verificado) | | ✅ aprobación en la UI de la plataforma |
| **Activar campañas / subir presupuestos** | | ✅ una persona en Ads Manager (no existe herramienta para ello) |

Solo Python ≥ 3.10, **sin dependencias** (librería estándar). El SDK `anthropic` solo si usas el ejemplo de bucle.

## 2. Contenido del paquete
```
INTEGRACION_JARVIS.md        ← este documento
integration/
  jarvis_adapter.py          ← clase MetaAdsTools: herramientas listas para tool use
  tools.json                 ← definiciones de herramientas (formato API de Claude)
  SYSTEM_PROMPT.md           ← cerebro de la agencia para inyectar como system prompt
scripts/meta_ads/            ← motor (métricas, reglas, planner, auditor, cliente API, informes, app web)
scripts/metaads.py           ← CLI (doctor, serve, demo, report, fetch, plan, validate, create)
.claude/                     ← agentes, comandos y hook para usarlo dentro de Claude Code
config/                      ← decision_rules.json (umbrales y benchmarks) · account.example.json · env.example
templates/ docs/ workflows/  ← plantillas de agencia, documentación y procedimientos
tests/                       ← 140+ tests (incluye servidor simulado de la Graph API)
data/sample/                 ← datos FICTICIOS para demo
```

## 3. Tres formas de integrarlo (elige una o combínalas)

### A) Herramientas para tu orquestador con la API de Claude (recomendada)
```python
from integration.jarvis_adapter import MetaAdsTools

def aprobacion_humana(req: dict) -> bool:
    # Implementado por JARVIS: muestra `req` (campaña, presupuesto, anuncios, auditoría) en tu UI
    # y devuelve True SOLO si una persona real confirma. Nunca dejes que el modelo lo decida.
    return mi_ui.pedir_confirmacion(req, frase="CREAR EN PAUSA")

agencia = MetaAdsTools(approval_callback=aprobacion_humana,
                       account={"ad_account_id": "act_123", "currency": "EUR", "conversion_event": "purchase",
                                "gross_margin": 0.6, "kpi": {"type": "CPA", "target_cpa": 25}})

system_prompt = open("integration/SYSTEM_PROMPT.md", encoding="utf-8").read()
tools = agencia.schemas()                 # → tools=[...] en client.messages.create(...)
resultado = agencia.call(block.name, block.input)   # por cada bloque tool_use → tool_result (json.dumps)
```
Bucle completo de referencia: `run_claude_tool_loop_example()` en `integration/jarvis_adapter.py`.

Herramientas:
| Nombre | Hace | Escribe en Meta |
|---|---|---|
| `meta_ads_get_rules` | Reglas de oro y umbrales | No |
| `meta_ads_doctor` | Estado: token, cuenta, aprobación configurada | No |
| `meta_ads_offer_lab` | Oferta → Ecuación de Valor, Grand Slam, nombres, imanes de leads, hooks | No |
| `meta_ads_plan` | Brief (+ `offer`, leads con formulario) → economía + arquitectura + specs PAUSED con copies | No |
| `meta_ads_validate_spec` | Auditoría → APROBADO / CON CAMBIOS / BLOQUEADO | No |
| `meta_ads_analyze` | Datos reales (filas MCP/API o CSV) → decisiones + alertas + métricas avanzadas + dashboard HTML | No |
| `meta_ads_fetch_and_analyze` | Descarga por Marketing API (token) y analiza | No |
| `meta_ads_create_paused` | Dry-run; con `execute=true` → `approval_callback` → crea todo en PAUSED y verifica | Solo con aprobación |
| `meta_ads_autopilot` | Ciclo diario: medir → pausar perdedores → crear hooks nuevos EN PAUSA → proponer escalados | Solo lo que permita `account.autopilot` (pausas y creaciones en pausa) |

**Programar el autopiloto en Jarvis:** una llamada diaria a `meta_ads_autopilot` con `execute=true` (o `metaads
autopilot --execute` por cron). La sección `autopilot` de la cuenta la configura una persona; no expongas al modelo
ninguna herramienta para modificarla.

`call()` nunca lanza excepciones: devuelve `{"ok": false, "error": "..."}` para que el modelo corrija.

**Datos de Meta:** si Jarvis tiene el MCP oficial (`https://mcp.facebook.com/ads`), deja que el modelo lea insights
con él y pase las filas a `meta_ads_analyze`. Campos recomendados y desgloses: `.claude/agents/meta-analyst.md`.
Sin MCP: `META_ACCESS_TOKEN` (ads_read; ads_management solo para crear) en el entorno → `meta_ads_fetch_and_analyze`.

### B) Como servicio HTTP (app web incluida)
`python3 scripts/metaads.py serve --host 127.0.0.1 --port 8765` → API JSON (`/api/report`, `/api/plan`,
`/api/validate`, `/api/create`, `/api/analysis/<informe>`, `/api/status`) + interfaz completa. POST requiere la
cabecera `X-CSRF-Token` (está en la página `/`) y `Content-Type: application/json`. Solo localhost por diseño; si la
expones, ponla detrás de la autenticación de Jarvis. Detalle: `docs/app-web.md`.

### C) Dentro de Claude Code
Abre el repo con Claude Code: `CLAUDE.md`, los 4 subagentes (`.claude/agents/`), los comandos `/crear-campana`,
`/auditoria`, `/command-center` y el hook de seguridad funcionan tal cual. Conexión MCP: `docs/setup-meta-mcp.md`.

## 4. Contrato de seguridad (obligatorio)
1. **No borres ni puentees `approval_callback`.** Debe depender de una acción humana en la UI de Jarvis (botón +
   frase), nunca de texto generado por el modelo ni de una variable fija a `True`.
2. **La sección `account.autopilot` es configuración humana**: no la generes ni la cambies desde el modelo.
3. **No añadas herramientas de activación** ni de cambio de presupuesto/puja sobre objetos existentes. Si algún día se
   necesitan, deben pasar por el mismo tipo de aprobación humana por acción.
4. **No uses `run_claude_tool_loop_example` en producción tal cual**: su aprobación por `input()` es solo para pruebas.
5. Mantén `meta_ads_validate_spec` antes de crear (el adaptador ya lo fuerza: un spec con errores devuelve BLOQUEADO).
6. Tokens solo en variables de entorno o gestor de secretos; nunca en `account` ni en prompts.
7. Si conectas el MCP oficial de Meta directamente al modelo en Jarvis, replica la lógica de
   `.claude/hooks/guard_meta_spend.py` en tu capa de ejecución de herramientas: denegar `status: ACTIVE` /
   publish / resume y pedir confirmación ante presupuestos o pujas. (Puedes importar `classify()` de ese archivo.)

## 5. Configuración
- `config/account.json` (o el dict `account` del adaptador): `ad_account_id`, `currency`, `conversion_event`,
  `gross_margin` (habilita POAS), `kpi.type` + `target_cpa`/`target_roas`, `budget.max_daily_account` /
  `max_daily_per_adset` (topes que el auditor hace cumplir).
- `config/decision_rules.json`: umbrales de pausar/escalar/iterar/fatiga y benchmarks del embudo (por cuenta con
  `decision_rules_overrides`).
- Versión de Graph API: `META_API_VERSION` (por defecto v24.0; confirma la vigente en Meta).

## 6. Verificar la integración
```bash
python3 -m unittest discover -s tests          # 140+ tests, deben pasar
python3 scripts/metaads.py doctor              # estado del entorno
python3 scripts/metaads.py demo                # dashboard con datos ficticios
python3 -c "from integration.jarvis_adapter import MetaAdsTools; import json; \
  t=MetaAdsTools(); print(json.dumps(t.call('meta_ads_doctor', {}), indent=2, ensure_ascii=False))"
```

## 7. Limitaciones conocidas
- No se ha probado contra una cuenta real de Meta en este entorno (la integración se prueba contra un servidor que
  imita la Graph API). Primera ejecución real: empezar con `meta_ads_create_paused` en dry-run y un usuario con rol
  Analista para lectura.
- Los carruseles no se crean por la Marketing API del paquete (el auditor lo avisa): créalos vía MCP o Ads Manager.
- Los benchmarks del embudo son orientativos de ecommerce: ajústalos por cuenta.
